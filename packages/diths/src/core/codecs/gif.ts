/**
 * GIF, as dith v0.8.1 writes and reads it.
 *
 * Writing is dith's own container and LZW encoder (crates/dith-core/src/gif_lzw.rs): `encodeGifStill`
 * for stills and `lzwCompress` + `writeGif` for the frames animate.rs assembles. Reading follows the
 * two ways dith decodes GIF input: `decodeGif` is `image::load_from_memory` (the first frame, image
 * 0.25.10's GifDecoder over gif 0.14.2) and `decodeGifFrames` is that decoder's `into_frames`
 * (every frame composited with its disposal). Both drive the LZW decoder exactly as the gif crate
 * does, sub-block by sub-block in the 8 KiB slices its BufReader hands over, so malformed files
 * fail or decode as they do in dith.
 */

import { DithError } from "../errors.ts";
import type { Frame, Image } from "../types.ts";
import { LZW_NO_PROGRESS, LZW_OK, LzwDecoder, LzwInvalidCode, lzwCompress, weezlCompress } from "./lzw.ts";
import type { GifIndices, GifLzw } from "./lzw.ts";

export { lzwCompress };
export type { GifIndices, GifLzw };

/** What a decoder does with a frame's area once its delay has passed (Rust's `Disposal`). */
export type GifDisposal = "keep" | "background";

/** One LZW-compressed image of a GIF (Rust's `gif_lzw::Frame`). */
export interface GifFrame {
  left: number;
  top: number;
  width: number;
  height: number;
  /** Display time in hundredths of a second. */
  delay: number;
  disposal: GifDisposal;
  transparent: number | null;
  minCodeSize: number;
  lzw: Uint8Array;
}

function bad(reason: string): never {
  throw new DithError(
    "INVALID_ARGUMENT",
    `invalid argument 'input': not a valid GIF (${reason})`,
    "Pass PNG, JPEG, GIF or WebP bytes, or RGBA pixels.",
  );
}

/** Whether `bytes` start with a GIF signature (what `image::guess_format` checks). */
export function isGif(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  );
}

/** RGBA8 pixels as packed signed words (`r | g << 8 | b << 16 | a << 24` on little-endian hosts). */
function words(data: Uint8Array, n: number): Int32Array {
  return data.byteOffset % 4 === 0 ? new Int32Array(data.buffer, data.byteOffset, n) : new Int32Array(data.slice(0, n * 4).buffer);
}

const INDEX_BITS = 10;
const INDEX_MASK = (1 << INDEX_BITS) - 1;
const INDEX_EMPTY = 0xffff;

/** A direct-mapped cache of recent pixel words and their indices in front of the color lookup. */
const SEEN_SHIFT = 20;
const SEEN_SIZE = 1 << (32 - SEEN_SHIFT);

/**
 * output.rs `ColorIndex`: an open-addressing map from an RGBA color, as the little-endian word of
 * its bytes, to a palette index, for at most 256 colors.
 */
export class ColorIndex {
  /** Keys as signed words, so `r | g << 8 | b << 16 | a << 24` and its unsigned form are one key. */
  readonly keys: Int32Array = new Int32Array(1 << INDEX_BITS);
  readonly values: Uint16Array = new Uint16Array(1 << INDEX_BITS).fill(INDEX_EMPTY);

  /** `ColorIndex::from_palette`: the first 256 colors; a repeated color keeps its last index. */
  static fromPalette(palette: ArrayLike<number>): ColorIndex {
    const index = new ColorIndex();
    const n = Math.min(palette.length, 256);
    for (let i = 0; i < n; i++) index.insert(palette[i], i);
    return index;
  }

  /** The slot holding `key`, or the empty slot it would take. */
  private slot(key: number): number {
    const k = key | 0;
    const keys = this.keys;
    const values = this.values;
    let slot = Math.imul(k, 0x9e3779b1) >>> (32 - INDEX_BITS);
    while (values[slot] !== INDEX_EMPTY && keys[slot] !== k) slot = (slot + 1) & INDEX_MASK;
    return slot;
  }

  /** The index of `key`, or -1. */
  get(key: number): number {
    const value = this.values[this.slot(key)];
    return value === INDEX_EMPTY ? -1 : value;
  }

  insert(key: number, index: number): void {
    const slot = this.slot(key);
    this.keys[slot] = key;
    this.values[slot] = index;
  }
}

/**
 * Encode a still image as a single-frame GIF with an exact color table (gif_lzw.rs
 * `encode_still`): fully transparent pixels become the transparent index and every other pixel is
 * opaque. Returns null when the image needs more than 256 table entries or is larger than GIF
 * allows; dith then falls back to the image crate's quantizing encoder.
 */
export function encodeGifStill(img: Image): Uint8Array | null {
  const { width, height } = img;
  if (!(width > 0 && width <= 0xffff && height > 0 && height <= 0xffff)) return null;
  const n = width * height;
  const pixels = words(img.data, n);
  const palette = new Uint8Array(768);
  const lookup = new ColorIndex();
  const keys = lookup.keys;
  const values = lookup.values;
  let count = 0;
  let transparent: number | null = null;
  const indices = new Uint8Array(n);
  const seenPixel = new Int32Array(SEEN_SIZE);
  const seenIndex = new Int32Array(SEEN_SIZE).fill(-1);
  for (let i = 0; i < n; i++) {
    const px = pixels[i];
    const seen = Math.imul(px, 0x9e3779b1) >>> SEEN_SHIFT;
    let index = seenIndex[seen];
    if (index >= 0 && seenPixel[seen] === px) {
      indices[i] = index;
      continue;
    }
    const clear = px >>> 24 === 0;
    const key = clear ? 0 : px | 0xff000000;
    let slot = Math.imul(key, 0x9e3779b1) >>> (32 - INDEX_BITS);
    while ((index = values[slot]) !== INDEX_EMPTY && keys[slot] !== key) slot = (slot + 1) & INDEX_MASK;
    if (index === INDEX_EMPTY) {
      if (count === 256) return null;
      keys[slot] = key;
      values[slot] = count;
      palette[count * 3] = px & 0xff;
      palette[count * 3 + 1] = (px >>> 8) & 0xff;
      palette[count * 3 + 2] = (px >>> 16) & 0xff;
      if (clear) transparent = count;
      index = count++;
    }
    seenPixel[seen] = px;
    seenIndex[seen] = index;
    indices[i] = index;
  }
  const { minCodeSize, lzw } = lzwCompress({ pixels: indices, optional: new Uint8Array(0), transparent: 0 });
  const frame: GifFrame = { left: 0, top: 0, width, height, delay: 0, disposal: "keep", transparent, minCodeSize, lzw };
  return writeGif(width, height, palette.subarray(0, count * 3), null, [frame]);
}

const NETSCAPE = [0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30];

/**
 * Assemble a GIF file from compressed frames (gif_lzw.rs `write_gif`). `palette` is the global
 * color table as RGB triples; `loops` adds the looping extension (0 repeats forever) and is null
 * for stills.
 */
export function writeGif(
  width: number,
  height: number,
  palette: Uint8Array,
  loops: number | null,
  frames: readonly GifFrame[],
): Uint8Array {
  const colors = Math.max((palette.length / 3) | 0, 2);
  const tableBits = Math.max(32 - Math.clz32(colors - 1), 1);
  const tableBytes = 3 << tableBits;
  let size = 13 + tableBytes + (loops === null ? 0 : 19) + 1;
  for (const frame of frames) {
    const len = frame.lzw.length;
    size += (loops !== null || frame.transparent !== null ? 8 : 0) + 11 + len + Math.ceil(len / 255) + 1;
  }
  const out = new Uint8Array(size);
  out.set([
    0x47,
    0x49,
    0x46,
    0x38,
    0x39,
    0x61,
    width & 0xff,
    width >>> 8,
    height & 0xff,
    height >>> 8,
    (0x80 | ((tableBits - 1) << 4) | (tableBits - 1)) & 0xff,
    0,
    0,
  ]);
  out.set(palette.length > tableBytes ? palette.subarray(0, tableBytes) : palette, 13);
  let o = 13 + tableBytes;
  if (loops !== null) {
    out.set([0x21, 0xff, 11, ...NETSCAPE, 3, 1, loops & 0xff, (loops >>> 8) & 0xff, 0], o);
    o += 19;
  }
  for (const frame of frames) {
    if (loops !== null || frame.transparent !== null) {
      const flags = ((frame.disposal === "background" ? 2 : 1) << 2) | (frame.transparent !== null ? 1 : 0);
      out.set([0x21, 0xf9, 4, flags, frame.delay & 0xff, (frame.delay >>> 8) & 0xff, frame.transparent ?? 0, 0], o);
      o += 8;
    }
    const { left, top, width: w, height: h } = frame;
    out.set([0x2c, left & 0xff, left >>> 8, top & 0xff, top >>> 8, w & 0xff, w >>> 8, h & 0xff, h >>> 8, 0, frame.minCodeSize], o);
    o += 11;
    const lzw = frame.lzw;
    for (let start = 0; start < lzw.length; start += 255) {
      const end = Math.min(start + 255, lzw.length);
      out[o++] = end - start;
      out.set(lzw.subarray(start, end), o);
      o += end - start;
    }
    out[o++] = 0;
  }
  out[o] = 0x3b;
  return out;
}

/**
 * Colors for a frame with more than 256 of them, where the gif crate runs NeuQuant: at most 256 RGB
 * triples, and the palette index of every pixel of `rgba`. `rgba` arrives as the gif crate hands
 * it over (alpha 255 or 0, every transparent pixel the first transparent pixel's color); `speed` is
 * NeuQuant's sampling factor (1 for stills, 10 for animation frames).
 */
export type GifQuantizer = (rgba: Uint8Array, speed: number) => { palette: Uint8Array; indices: Uint8Array };

/** animate.rs `gif_delay_centis`: a delay in ms as GIF centiseconds, rounded, at least 2. */
export function gifDelayCentis(delayMs: number): number {
  return Math.min(Math.max(Math.floor((delayMs + 5) / 10), 2), 0xffff);
}

/** One frame as the gif crate's encoder takes it: a local palette over the whole canvas. */
interface PaletteFrame {
  palette: Uint8Array;
  indices: Uint8Array;
  transparent: number | null;
  delay: number;
}

/**
 * gif's `Frame::from_rgba_speed` on `pixels` (modified in place): alpha becomes 0 or 255 and every
 * transparent pixel takes the first one's color; up to 256 colors get an exact palette in (r, g, b,
 * a) order, more go to `quantize`.
 */
function frameFromRgba(pixels: Uint8Array, speed: number, quantize: GifQuantizer): Omit<PaletteFrame, "delay"> {
  const n = pixels.length >> 2;
  const px = words(pixels, n);
  let firstClear = -1;
  for (let i = 0; i < n; i++) {
    if (px[i] >>> 24 !== 0) px[i] |= 0xff000000;
    else if (firstClear >= 0) px[i] = px[firstClear];
    else firstClear = i;
  }

  const seen = new ColorIndex();
  const colors: number[] = [];
  let last = ~px[0];
  for (let i = 0; i < n; i++) {
    const p = px[i];
    if (p === last || seen.get(p) >= 0) {
      last = p;
      continue;
    }
    if (colors.length === 256) {
      const { palette, indices } = quantize(pixels, speed);
      return { palette, indices, transparent: firstClear >= 0 ? indices[firstClear] : null };
    }
    seen.insert(p, colors.length);
    colors.push(p);
    last = p;
  }

  const order = Uint32Array.from(
    colors,
    (p) => ((p & 0xff) << 24) | (((p >>> 8) & 0xff) << 16) | (((p >>> 16) & 0xff) << 8) | (p >>> 24),
  ).sort();
  const palette = new Uint8Array(order.length * 3);
  const lookup = new ColorIndex();
  for (let k = 0; k < order.length; k++) {
    const key = order[k];
    palette[k * 3] = key >>> 24;
    palette[k * 3 + 1] = (key >>> 16) & 0xff;
    palette[k * 3 + 2] = (key >>> 8) & 0xff;
    lookup.insert((key >>> 24) | (((key >>> 16) & 0xff) << 8) | (((key >>> 8) & 0xff) << 16) | ((key & 0xff) << 24), k);
  }
  const indices = new Uint8Array(n);
  let lastPx = ~px[0];
  let lastIndex = 0;
  for (let i = 0; i < n; i++) {
    const p = px[i];
    if (p !== lastPx) {
      lastPx = p;
      lastIndex = lookup.get(p);
    }
    indices[i] = lastIndex;
  }
  return { palette, indices, transparent: firstClear >= 0 ? indices[firstClear] : null };
}

/**
 * The gif crate's `Encoder` as dith drives it: an empty global table (written as two black
 * entries), the loop extension unless `loops` is null, then per frame a control extension with
 * background disposal, the full-canvas descriptor with its local palette, and weezl's LZW stream.
 */
function writeGifCrate(width: number, height: number, loops: number | null, frames: readonly PaletteFrame[]): Uint8Array {
  const parts: Uint8Array[] = [];
  const head = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61, width & 0xff, width >>> 8, height & 0xff, height >>> 8, 0x80, 0, 0, 0, 0, 0, 0, 0, 0];
  if (loops !== null) head.push(0x21, 0xff, 11, ...NETSCAPE, 3, 1, loops & 0xff, (loops >>> 8) & 0xff, 0);
  parts.push(Uint8Array.from(head));
  for (const frame of frames) {
    const colors = (frame.palette.length / 3) | 0;
    if (colors > 256)
      throw new DithError(
        "RUNTIME_ERROR",
        "encoding gif output: the image has too many colors",
        "Quantize each frame to at most 256 colors.",
      );
    const tableBits = 31 - Math.clz32(Math.min(Math.max(colors, 2), 255) - 1);
    const flags = (2 << 2) | (frame.transparent !== null ? 1 : 0);
    const desc = [0x21, 0xf9, 4, flags, frame.delay & 0xff, frame.delay >>> 8, frame.transparent ?? 0, 0];
    desc.push(0x2c, 0, 0, 0, 0, width & 0xff, width >>> 8, height & 0xff, height >>> 8, 0x80 | tableBits);
    const table = new Uint8Array(3 << (tableBits + 1));
    table.set(frame.palette.subarray(0, colors * 3));
    let max = 0;
    for (let i = 0; i < frame.indices.length && max < 128; i++) if (frame.indices[i] > max) max = frame.indices[i];
    const minCodeSize = 32 - Math.clz32(Math.max(max + 1, 4) - 1);
    const lzw = weezlCompress(frame.indices, minCodeSize);
    const blocks = new Uint8Array(1 + lzw.length + Math.ceil(lzw.length / 255) + 1);
    let o = 0;
    blocks[o++] = minCodeSize;
    for (let start = 0; start < lzw.length; start += 255) {
      const end = Math.min(start + 255, lzw.length);
      blocks[o++] = end - start;
      blocks.set(lzw.subarray(start, end), o);
      o += end - start;
    }
    parts.push(Uint8Array.from(desc), table, blocks);
  }
  parts.push(Uint8Array.of(0x3b));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function tooLarge(): never {
  throw new DithError(
    "RUNTIME_ERROR",
    "encoding gif output: GIF dimensions exceed 65535 pixels",
    "Resize the image to at most 65535 pixels per side.",
  );
}

/**
 * The GIF dith writes for a still `encodeGifStill` cannot take (output.rs falls back to image's
 * `GifEncoder` at speed 1): one frame with its own palette, exact up to 256 colors, else from
 * `quantize`.
 */
export function encodeGifFallback(img: Image, quantize: GifQuantizer): Uint8Array {
  const { width, height } = img;
  if (width > 0xffff || height > 0xffff) tooLarge();
  const frame = frameFromRgba(img.data.slice(0, width * height * 4), 1, quantize);
  return writeGifCrate(width, height, null, [{ ...frame, delay: 0 }]);
}

/**
 * animate.rs `encode_quantized_gif`: every frame quantized to its own palette (`quantize` at speed
 * 10 above 256 colors) and stored whole, looping `loops` times (0 forever).
 */
export function encodeGifQuantized(frames: readonly Frame[], loops: number, quantize: GifQuantizer): Uint8Array {
  const { width, height } = frames[0].image;
  if (width > 0xffff || height > 0xffff) tooLarge();
  const stored = frames.map((frame) => {
    if (frame.image.width !== width || frame.image.height !== height)
      throw new DithError(
        "RUNTIME_ERROR",
        "encoding gif output: every frame must have the first frame's size",
        "Give all frames one size.",
      );
    return { ...frameFromRgba(frame.image.data.slice(0, width * height * 4), 10, quantize), delay: gifDelayCentis(frame.delayMs) };
  });
  return writeGifCrate(width, height, loops, stored);
}

/** The gif crate's BufReader hands the decoder the file in slices of this size. */
const CHUNK = 8192;

/** image's default `Limits::max_alloc`, which `load_from_memory` applies. */
const MAX_ALLOC = 512 * 1024 * 1024;

const NO_OUTPUT = new Uint8Array(0);

/** A frame's descriptor and control extension (the gif crate's `Frame` without its buffer). */
interface FrameInfo {
  left: number;
  top: number;
  width: number;
  height: number;
  interlaced: boolean;
  /** The local color table, or null for the global one. */
  palette: Uint8Array | null;
  /** The transparent index, or -1. */
  transparent: number;
  delay: number;
  /** 0 any, 1 keep, 2 background, 3 previous. */
  dispose: number;
}

/** The gif crate's StreamingDecoder and Decoder over an in-memory file. */
class GifReader {
  readonly bytes: Uint8Array;
  pos = 0;
  readonly width: number;
  readonly height: number;
  readonly globalPalette: Uint8Array | null;
  /** Control extension fields for the next frame. */
  delay = 0;
  dispose = 1;
  transparent = -1;
  /** Inside a frame's image data, with `left` bytes of the current sub-block to go. */
  inData = false;
  left = 0;
  /** The next block type directly follows the header. */
  first = true;
  done = false;
  readonly lzw: LzwDecoder = new LzwDecoder();

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    const magic = this.need(6);
    if (!isGif(bytes.subarray(magic, magic + 6))) bad("malformed GIF header");
    const d = this.need(7);
    this.width = bytes[d] | (bytes[d + 1] << 8);
    this.height = bytes[d + 2] | (bytes[d + 3] << 8);
    const flags = bytes[d + 4];
    if (flags & 0x80) {
      const size = 3 * (1 << ((flags & 7) + 1));
      const p = this.need(size);
      this.globalPalette = bytes.slice(p, p + size);
    } else {
      this.globalPalette = null;
    }
  }

  /** Claim the next `n` bytes and return their offset. */
  need(n: number): number {
    if (this.pos + n > this.bytes.length) bad("unexpected end of file");
    const at = this.pos;
    this.pos += n;
    return at;
  }

  /** Advance to the next frame's image data (`next_frame_info`); null after the trailer. */
  nextFrame(): FrameInfo | null {
    const bytes = this.bytes;
    if (this.inData) this.skipData();
    for (;;) {
      if (this.done) return null;
      const type = bytes[this.need(1)];
      if (this.first) {
        this.first = false;
        if (type === 0x3b) {
          if (this.pos >= bytes.length) bad("unexpected end of file");
          this.done = true;
          return null;
        }
      }
      if (type === 0x3b) {
        this.done = true;
        return null;
      }
      if (type === 0x21) this.extension();
      else if (type === 0x2c) return this.descriptor();
      else bad("unknown block type encountered");
    }
  }

  private extension(): void {
    const bytes = this.bytes;
    const label = bytes[this.need(1)];
    if (label !== 0x01 && label !== 0xf9 && label !== 0xfe && label !== 0xff) bad("unknown extension block encountered");
    let len = bytes[this.need(1)];
    let data = this.pos;
    let dataLen = 0;
    while (len !== 0) {
      data = this.need(len);
      dataLen = len;
      len = bytes[this.need(1)];
    }
    if (label !== 0xf9) return;
    if (dataLen !== 4) bad("control extension has wrong length");
    const flags = bytes[data];
    const dispose = (flags & 0b11100) >> 2;
    this.dispose = dispose > 3 ? 0 : dispose;
    this.delay = bytes[data + 1] | (bytes[data + 2] << 8);
    this.transparent = flags & 1 ? bytes[data + 3] : -1;
  }

  private descriptor(): FrameInfo {
    const bytes = this.bytes;
    const d = this.need(9);
    const flags = bytes[d + 8];
    let palette: Uint8Array | null = null;
    if (flags & 0x80) {
      const size = 3 * (1 << ((flags & 7) + 1));
      const p = this.need(size);
      palette = bytes.slice(p, p + size);
    }
    const minCodeSize = bytes[this.need(1)];
    this.left = bytes[this.need(1)];
    if (minCodeSize < 1 || minCodeSize > 11) bad("invalid minimal code size");
    this.lzw.reset(minCodeSize);
    this.inData = true;
    if (!palette && !this.globalPalette) bad("no color table available for current frame");
    return {
      left: bytes[d] | (bytes[d + 1] << 8),
      top: bytes[d + 2] | (bytes[d + 3] << 8),
      width: bytes[d + 4] | (bytes[d + 5] << 8),
      height: bytes[d + 6] | (bytes[d + 7] << 8),
      interlaced: (flags & 0x40) !== 0,
      palette,
      transparent: this.transparent,
      delay: this.delay,
      dispose: this.dispose,
    };
  }

  /** The image data ended (`FrameDecoded`): consume the terminator and forget the control extension. */
  private endData(): void {
    this.pos++;
    this.inData = false;
    this.delay = 0;
    this.dispose = 1;
    this.transparent = -1;
  }

  /**
   * Decode into `out[outPos, outEnd)` until some pixels arrive (`decode_next_bytes` into a slice):
   * the number decoded, or 0 when the image data ended.
   */
  private fill(out: Uint8Array, outPos: number, outEnd: number): number {
    const bytes = this.bytes;
    const lzw = this.lzw;
    for (;;) {
      if (this.left > 0) {
        const avail = bytes.length - this.pos;
        if (avail === 0) bad("unexpected end of file");
        const n = Math.min(this.left, CHUNK - (this.pos % CHUNK), avail);
        if (lzw.hasEnded) {
          this.pos += n;
          this.left -= n;
          continue;
        }
        const status = lzw.advance(bytes, this.pos, this.pos + n, out, outPos, outEnd);
        const consumed = status === LZW_NO_PROGRESS ? n : lzw.consumedIn;
        this.pos += consumed;
        this.left -= consumed;
        if (lzw.consumedOut > 0) return lzw.consumedOut;
        continue;
      }
      if (this.pos >= bytes.length) bad("unexpected end of file");
      const b = bytes[this.pos];
      if (b !== 0) {
        this.pos++;
        this.left = b;
        continue;
      }
      const status = lzw.advance(bytes, this.pos, this.pos, out, outPos, outEnd);
      if (lzw.consumedOut > 0) return lzw.consumedOut;
      if (status === LZW_OK) continue;
      this.endData();
      return 0;
    }
  }

  /** Skip the rest of the current image data without decoding it (`OutputBuffer::None`). */
  private skipData(): void {
    const bytes = this.bytes;
    for (;;) {
      if (this.left > 0) {
        if (this.pos + this.left > bytes.length) bad("unexpected end of file");
        this.pos += this.left;
        this.left = 0;
      }
      if (this.pos >= bytes.length) bad("unexpected end of file");
      const b = bytes[this.pos];
      if (b !== 0) {
        this.pos++;
        this.left = b;
        continue;
      }
      if (this.lzw.advance(bytes, this.pos, this.pos, NO_OUTPUT, 0, 0) === LZW_OK) continue;
      this.endData();
      return;
    }
  }

  /** The frame's pixels as RGBA, deinterlaced (`read_into_buffer` with RGBA output). */
  readFrame(info: FrameInfo): Uint8Array {
    const { width: w, height: h } = info;
    const total = w * h;
    const indices = new Uint8Array(total);
    if (!info.interlaced) {
      if (total === 0) bad("odd-sized buffer");
      for (let p = 0; p < total;) {
        const n = this.fill(indices, p, total);
        if (n === 0) bad("image truncated");
        p += n;
      }
    } else {
      for (let row = 0; row < h; row++) {
        if (w === 0) bad("odd-sized buffer");
        const end = (row + 1) * w;
        for (let p = row * w; p < end;) {
          const n = this.fill(indices, p, end);
          if (n === 0) bad("image truncated");
          p += n;
        }
      }
    }

    const palette = info.palette ?? (this.globalPalette as Uint8Array);
    const lut = new Int32Array(256);
    const entries = Math.min((palette.length / 3) | 0, 256);
    for (let i = 0; i < entries; i++) {
      const alpha = i === info.transparent ? 0 : 0xff;
      lut[i] = palette[i * 3] | (palette[i * 3 + 1] << 8) | (palette[i * 3 + 2] << 16) | (alpha << 24);
    }
    const rgba = new Uint8Array(total * 4);
    const out = new Int32Array(rgba.buffer);
    if (!info.interlaced) {
      for (let p = 0; p < total; p++) out[p] = lut[indices[p]];
      return rgba;
    }
    let stored = 0;
    for (const [start, step] of INTERLACE) {
      for (let y = start; y < h; y += step) {
        const src = stored++ * w;
        const dst = y * w;
        for (let x = 0; x < w; x++) out[dst + x] = lut[indices[src + x]];
      }
    }
    return rgba;
  }
}

/** The four interlace passes as (first row, row step). */
const INTERLACE = [
  [0, 8],
  [4, 8],
  [2, 4],
  [1, 2],
];

function gifError(err: unknown): never {
  if (err instanceof LzwInvalidCode) bad("invalid code in LZW stream");
  throw err;
}

/**
 * Decode the first frame of a GIF as dith's still input does (`image::load_from_memory` then
 * `into_rgba8`): the frame at its offset on a transparent black screen, transparent pixels keeping
 * their palette color with alpha 0.
 */
export function decodeGif(bytes: Uint8Array): Image {
  try {
    const reader = new GifReader(bytes);
    const { width, height } = reader;
    const total = width * height * 4;
    if (total > MAX_ALLOC) bad("the image exceeds the 512 MiB decoding limit");
    const info = reader.nextFrame();
    if (!info) bad("no image data");
    const covers = info.left === 0 && info.width === width && info.top + info.height <= height;
    if (!covers && total + info.width * info.height * 4 > MAX_ALLOC) bad("the image exceeds the 512 MiB decoding limit");
    const frame = reader.readFrame(info);
    if (info.left === 0 && info.top === 0 && info.width === width && info.height === height) return { width, height, data: frame };
    const data = new Uint8Array(total);
    const x0 = Math.min(info.left, width);
    const x1 = Math.min(info.left + info.width, width);
    const y1 = Math.min(info.top + info.height, height);
    for (let y = info.top; y < y1; y++) {
      const src = ((y - info.top) * info.width + (x0 - info.left)) * 4;
      data.set(frame.subarray(src, src + (x1 - x0) * 4), (y * width + x0) * 4);
    }
    return { width, height, data };
  } catch (err) {
    return gifError(err);
  }
}

/**
 * Decode every frame of a GIF as dith's animation input does (image's GifDecoder `into_frames`):
 * each frame composited over the canvas its predecessors left (keep, background and previous
 * disposal), with the delay image reports (hundredths of a second times 10). dith's
 * `convert_image_frames` then raises delays under 20 ms to 100 ms and applies --fps and
 * --max-frames; that is the caller's.
 */
export function decodeGifFrames(bytes: Uint8Array): Frame[] {
  try {
    const reader = new GifReader(bytes);
    const { width, height } = reader;
    const n = width * height;
    const canvas = new Int32Array(n);
    const frames: Frame[] = [];
    for (;;) {
      const info = reader.nextFrame();
      if (!info) return frames;
      const frame = reader.readFrame(info);
      const src = new Int32Array(frame.buffer);
      const { left, top, width: fw, height: fh, dispose } = info;
      let data = frame;
      if (left === 0 && top === 0 && fw === width && fh === height) {
        for (let i = 0; i < n; i++) {
          let px = src[i];
          if (px >>> 24 === 0) px = src[i] = canvas[i];
          if (dispose <= 1) canvas[i] = px;
          else if (dispose === 2) canvas[i] = 0;
        }
      } else {
        data = new Uint8Array(n * 4);
        const out = new Int32Array(data.buffer);
        out.set(canvas);
        const x0 = Math.min(left, width);
        const x1 = Math.min(left + fw, width);
        const y1 = Math.min(top + fh, height);
        for (let y = top; y < y1; y++) {
          const s = (y - top) * fw - left;
          const row = y * width;
          for (let x = x0; x < x1; x++) {
            const i = row + x;
            let px = src[s + x];
            if (px >>> 24 === 0) px = canvas[i];
            out[i] = px;
            if (dispose <= 1) canvas[i] = px;
            else if (dispose === 2) canvas[i] = 0;
          }
        }
      }
      frames.push({ image: { width, height, data }, delayMs: info.delay * 10 });
    }
  } catch (err) {
    return gifError(err);
  }
}
