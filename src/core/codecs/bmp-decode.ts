/**
 * BMP decode, a port of image 0.25.10's codecs/bmp/decoder.rs as image::load_from_memory drives
 * it, converted to RGBA8 the way into_rgba8 does (Rgb8 gains alpha 255).
 *
 * Every header image reads (BITMAPCOREHEADER, BITMAPINFOHEADER, V2, V3, V4, V5), 1/2/4/8-bit
 * palettes, 16/24/32-bit RGB, BI_BITFIELDS, RLE4 and RLE8, top-down and bottom-up. The rules of
 * image's that surprise: only BI_BITFIELDS with a V3+ header and a non-zero alpha mask has alpha
 * (32-bit BI_RGB ignores its fourth byte, even under a V4/V5 header), an all-zero alpha channel
 * stays transparent, palette indices past the palette read black, and pixels RLE skips are black.
 */

import { DithError } from "../errors.ts";
import type { Image } from "../types.ts";

const SUGGESTION = "Pass PNG, JPEG, GIF, WebP, BMP or TIFF bytes, or RGBA pixels.";
/** image's default Limits::max_alloc, which ImageReader::decode reserves the output against. */
const MAX_ALLOC = 512 * 1024 * 1024;
const MAX_WIDTH_HEIGHT = 0xffff;
/** Whether a Uint32Array word's low byte comes first on this host (it does on every engine dith targets). */
const LITTLE_ENDIAN = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1;
/** RGBA 0, 0, 0, 255 as a word in host byte order. */
const OPAQUE_BLACK = new Uint32Array(Uint8Array.of(0, 0, 0, 255).buffer)[0];

function bad(reason: string): never {
  throw new DithError("INVALID_ARGUMENT", "invalid argument 'input': not a valid BMP (" + reason + ")", SUGGESTION);
}

function unsupported(reason: string): never {
  throw new DithError("INVALID_ARGUMENT", "invalid argument 'input': unsupported BMP (" + reason + ")", SUGGESTION);
}

/** image's format guess: the file starts with "BM". */
export function isBmp(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d;
}

/**
 * Bitfield::read's scaling of an n-bit channel to 8 bits, indexed by n (0 is unused). image spells
 * the tables out (and bit tricks for n = 1, 2, 7, 8); its test_bitfield_len proves they all equal
 * round(v / (2^n - 1) * 255).
 */
const SCALE: Uint8Array[] = Array.from({ length: 9 }, (_, n) =>
  Uint8Array.from({ length: 1 << n }, (_, v) => (n ? Math.round((v / ((1 << n) - 1)) * 255) : 0)),
);

/** Bitfield::from_mask: [shift, len], with len capped at 8 by moving the shift up. */
function bitfield(mask: number, maxLen: number): number[] {
  if (mask === 0) return [0, 0];
  let shift = 31 - Math.clz32(mask & -mask);
  const rest = ~(mask >>> shift);
  let len = rest === 0 ? 32 : 31 - Math.clz32(rest & -rest);
  let ones = 0;
  for (let m = mask >>> 0; m; m >>>= 1) ones += m & 1;
  if (len !== ones) bad("non-contiguous bitfield mask");
  if (len + shift > maxLen) bad("invalid bitfield mask");
  if (len > 8) {
    shift += len - 8;
    len = 8;
  }
  return [shift, len];
}

/** Decode a BMP to RGBA8 exactly as image::load_from_memory(bytes)?.into_rgba8() does. */
export function decodeBmp(bytes: Uint8Array): Image {
  const n = bytes.length;
  const need = (end: number) => {
    if (end > n) bad("unexpected end of file");
  };
  const u16 = (p: number) => {
    need(p + 2);
    return bytes[p] | (bytes[p + 1] << 8);
  };
  const u32 = (p: number) => {
    need(p + 4);
    return (bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16) | (bytes[p + 3] << 24)) >>> 0;
  };

  need(2);
  if (!isBmp(bytes)) bad("signature");
  const dataOffset = u32(10);
  const headerSize = u32(14);
  const core = headerSize === 12;
  if (!core && headerSize !== 40 && headerSize !== 52 && headerSize !== 56 && headerSize !== 108 && headerSize !== 124) {
    if (headerSize < 12) bad("bitmap header too small (" + headerSize + " bytes)");
    unsupported("unknown bitmap header type (size=" + headerSize + ")");
  }

  let width: number;
  let height: number;
  let topDown = false;
  let bitCount: number;
  let compression = 0;
  let colorsUsed = 0;
  if (core) {
    width = u16(18);
    height = u16(20);
    if (width === 0 || height === 0) unsupported("image dimensions (" + width + "x" + height + ") are too large");
    if (u16(22) !== 1) bad("more than one plane");
    bitCount = u16(24);
    if (bitCount !== 1 && bitCount !== 4 && bitCount !== 8 && bitCount !== 24) bad("invalid channel bit count for RGB: " + bitCount);
  } else {
    width = u32(18) | 0;
    height = u32(22) | 0;
    if (width < 0) bad("negative width (" + width + ")");
    if (width > MAX_WIDTH_HEIGHT || height > MAX_WIDTH_HEIGHT)
      bad("image too large (one of (" + width + ", " + height + ") > soft limit of " + MAX_WIDTH_HEIGHT + ")");
    if (height === -0x80000000) bad("invalid height");
    if (height < 0) {
      height = -height;
      topDown = true;
    }
    if (width === 0 || height === 0) unsupported("image dimensions (" + width + "x" + height + ") are too large");
    if (u16(26) !== 1) bad("more than one plane");
    bitCount = u16(28);
    compression = u32(30);
    if (topDown && compression !== 0 && compression !== 3) bad("invalid image type " + compression + " for top-down image");
    if (compression === 0) {
      if (bitCount !== 1 && bitCount !== 2 && bitCount !== 4 && bitCount !== 8 && bitCount !== 16 && bitCount !== 24 && bitCount !== 32)
        bad("invalid channel bit count for RGB: " + bitCount);
    } else if (compression === 1) {
      if (bitCount !== 8) bad("invalid channel bit count for RLE8: " + bitCount);
    } else if (compression === 2) {
      if (bitCount !== 4) bad("invalid channel bit count for RLE4: " + bitCount);
    } else if (compression === 3) {
      if (bitCount !== 16 && bitCount !== 32) bad("invalid channel bit count for bitfields: " + bitCount);
    } else if (compression === 4) unsupported("JPEG compression");
    else if (compression === 5) unsupported("PNG compression");
    else if (compression >= 11 && compression <= 13) unsupported("CMYK format");
    else bad("unknown image compression type " + compression);
    need(54);
    colorsUsed = u32(46);
  }

  const palettized = bitCount <= 8;
  let alpha = false;
  // [rShift, rLen, gShift, gLen, bShift, bLen, aShift, aLen]; 16-bit BI_RGB is 5-5-5.
  let fields: number[] | undefined;
  if (compression === 3) {
    const aMask = headerSize >= 56 ? u32(66) : 0;
    fields = [...bitfield(u32(54), bitCount), ...bitfield(u32(58), bitCount), ...bitfield(u32(62), bitCount), ...bitfield(aMask, bitCount)];
    if (fields[1] === 0 || fields[3] === 0 || fields[5] === 0) bad("missing " + bitCount + "-bit bitfield mask");
    alpha = aMask !== 0;
  } else if (bitCount === 16) {
    fields = [10, 5, 5, 5, 0, 5, 0, 0];
  }

  // read_palette always keeps 256 entries, zero past the declared size, so out-of-range indices read
  // black. Entries are RGBA words written through a byte view, so they are right on any host.
  const palette = new Uint32Array(256);
  const paletteBytes = new Uint8Array(palette.buffer);
  for (let i = 3; i < 1024; i += 4) paletteBytes[i] = 255;
  if (palettized) {
    const bytesPerColor = core ? 3 : 4;
    if (colorsUsed > 1 << bitCount) bad("palette size " + colorsUsed + " exceeds maximum size for BMP with bit count of " + bitCount);
    const count = Math.min(colorsUsed === 0 ? 1 << bitCount : colorsUsed, 256);
    const at = 14 + headerSize;
    need(at + count * bytesPerColor);
    for (let i = 0; i < count; i++) {
      const p = at + i * bytesPerColor;
      paletteBytes[i * 4] = bytes[p + 2];
      paletteBytes[i * 4 + 1] = bytes[p + 1];
      paletteBytes[i * 4 + 2] = bytes[p];
    }
  }

  if (width * height * (alpha ? 4 : 3) > MAX_ALLOC) unsupported("memory limit exceeded");
  const out = new Uint8Array(width * height * 4);
  const words = new Uint32Array(out.buffer);

  if (compression === 1 || compression === 2) {
    words.fill(OPAQUE_BLACK);
    decodeRle(bytes, dataOffset, words, width, height, palette, compression === 2);
    return { width, height, data: out };
  }

  const stride = width * 4;
  if (palettized) {
    const rowBytes = Math.floor((bitCount * width + 31) / 32) * 4;
    need(dataOffset + rowBytes * height);
    const mask = (1 << bitCount) - 1;
    const shift = bitCount === 1 ? 3 : bitCount === 2 ? 2 : bitCount === 4 ? 1 : 0;
    const perByte = (1 << shift) - 1;
    for (let r = 0; r < height; r++) {
      const src = dataOffset + r * rowBytes;
      const d = (topDown ? r : height - 1 - r) * width;
      if (bitCount === 8) for (let x = 0; x < width; x++) words[d + x] = palette[bytes[src + x]];
      else
        for (let x = 0; x < width; x++) words[d + x] = palette[(bytes[src + (x >> shift)] >> (8 - bitCount * ((x & perByte) + 1))) & mask];
    }
  } else if (bitCount === 24 || (bitCount === 32 && !fields)) {
    const step = bitCount >> 3;
    const rowBytes = (width * step + 3) & ~3;
    need(dataOffset + rowBytes * height);
    for (let r = 0; r < height; r++) {
      let s = dataOffset + r * rowBytes;
      const row = (topDown ? r : height - 1 - r) * width;
      if (LITTLE_ENDIAN) {
        for (let d = row, end = row + width; d < end; d++, s += step)
          words[d] = bytes[s + 2] | (bytes[s + 1] << 8) | (bytes[s] << 16) | 0xff000000;
      } else {
        for (let d = row * 4, end = d + stride; d < end; d += 4, s += step) {
          out[d] = bytes[s + 2];
          out[d + 1] = bytes[s + 1];
          out[d + 2] = bytes[s];
          out[d + 3] = 255;
        }
      }
    }
  } else {
    const [rs, rl, gs, gl, bs, bl, as, al] = fields!;
    const rm = (1 << rl) - 1;
    const gm = (1 << gl) - 1;
    const bm = (1 << bl) - 1;
    const am = (1 << al) - 1;
    const rt = SCALE[rl];
    const gt = SCALE[gl];
    const bt = SCALE[bl];
    const at = SCALE[al];
    const wide = bitCount === 32;
    const rowBytes = wide ? width * 4 : (width * 2 + 3) & ~3;
    need(dataOffset + rowBytes * height);
    for (let r = 0; r < height; r++) {
      let s = dataOffset + r * rowBytes;
      let d = (topDown ? r : height - 1 - r) * stride;
      for (const end = d + stride; d < end; d += 4) {
        let v: number;
        if (wide) {
          v = (bytes[s] | (bytes[s + 1] << 8) | (bytes[s + 2] << 16) | (bytes[s + 3] << 24)) >>> 0;
          s += 4;
        } else {
          v = bytes[s] | (bytes[s + 1] << 8);
          s += 2;
        }
        out[d] = rt[(v >>> rs) & rm];
        out[d + 1] = gt[(v >>> gs) & gm];
        out[d + 2] = bt[(v >>> bs) & bm];
        out[d + 3] = alpha ? at[(v >>> as) & am] : 255;
      }
    }
  }
  return { width, height, data: out };
}

/**
 * read_rle_data over RGBA words. Rows run bottom-up (RLE is never top-down) and the output starts
 * opaque black, which is what image leaves in every pixel the stream skips (end of line, delta, end
 * of bitmap).
 */
function decodeRle(
  bytes: Uint8Array,
  start: number,
  words: Uint32Array,
  width: number,
  height: number,
  palette: Uint32Array,
  rle4: boolean,
): void {
  const n = bytes.length;
  let pos = start;
  let rows = 0;
  while (rows < height) {
    let row = (height - 1 - rows++) * width;
    let px = 0;
    let x = 0;
    for (;;) {
      if (pos + 2 > n) bad("unexpected end of file");
      const control = bytes[pos];
      const arg = bytes[pos + 1];
      pos += 2;
      if (control === 0) {
        if (arg === 0) break;
        if (arg === 1) return;
        if (arg === 2) {
          if (pos + 2 > n) bad("unexpected end of file");
          const dx = bytes[pos];
          const dy = bytes[pos + 1];
          pos += 2;
          if (dy > 0) {
            if (rows + dy > height || x > width) bad("corrupt RLE data");
            rows += dy - 1;
            row = (height - 1 - rows++) * width;
            px = x;
          }
          if (px + dx > width) bad("corrupt RLE data");
          px += dx;
          x += dx;
          continue;
        }
        let len = rle4 ? (arg + 1) >> 1 : arg;
        len += len & 1;
        if (pos + len > n) bad("unexpected end of file");
        if (px + arg > width) bad("corrupt RLE data");
        if (rle4)
          for (let k = 0; k < arg; k++) words[row + px++] = palette[k & 1 ? bytes[pos + (k >> 1)] & 15 : bytes[pos + (k >> 1)] >> 4];
        else for (let k = 0; k < arg; k++) words[row + px++] = palette[bytes[pos + k]];
        pos += len;
        x += arg;
        continue;
      }
      // A pixel run. RLE8 clamps it to the row (imagemagick writes overlong runs); RLE4 fails.
      if (rle4) {
        if (px + control > width) bad("corrupt RLE data");
        const hi = palette[arg >> 4];
        const lo = palette[arg & 15];
        for (let k = 0; k < control; k++) words[row + px++] = k & 1 ? lo : hi;
      } else {
        const end = row + Math.min(width, px + control);
        words.fill(palette[arg], row + px, end);
        px = end - row;
      }
      x += control;
    }
  }
}
