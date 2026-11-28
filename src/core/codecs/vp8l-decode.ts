/**
 * WebP lossless (VP8L) decoding: a port of image-webp 0.2.4 (lossless.rs, huffman.rs,
 * lossless_transform.rs), the decoder behind dith v0.8.1's image crate, so every pixel and every
 * rejection matches. Pixels are RGBA bytes (image-webp permutes ARGB to RGBA as it reads), viewed as
 * little-endian u32s for copies.
 *
 * The bit reader mirrors image-webp's 64-bit buffer accounting (loaded is how far its reader has
 * consumed the stream), so a stream that runs out of buffered bits fails exactly where Rust fails.
 */

import { DithError } from "../errors.ts";

function bad(reason: string): never {
  throw new DithError(
    "INVALID_ARGUMENT",
    "invalid argument 'input': not a valid WebP (" + reason + ")",
    "Pass PNG, JPEG, GIF, WebP, BMP or TIFF bytes, or RGBA pixels.",
  );
}

const CODE_LENGTH_CODE_ORDER = Uint8Array.of(17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15);
// prettier-ignore
const DISTANCE_MAP = Int8Array.of(
  0, 1, 1, 0, 1, 1, -1, 1, 0, 2, 2, 0, 1, 2, -1, 2, 2, 1, -2, 1, 2, 2, -2, 2, 0, 3, 3, 0, 1, 3, -1, 3,
  3, 1, -3, 1, 2, 3, -2, 3, 3, 2, -3, 2, 0, 4, 4, 0, 1, 4, -1, 4, 4, 1, -4, 1, 3, 3, -3, 3, 2, 4, -2, 4,
  4, 2, -4, 2, 0, 5, 3, 4, -3, 4, 4, 3, -4, 3, 5, 0, 1, 5, -1, 5, 5, 1, -5, 1, 2, 5, -2, 5, 5, 2, -5, 2,
  4, 4, -4, 4, 3, 5, -3, 5, 5, 3, -5, 3, 0, 6, 6, 0, 1, 6, -1, 6, 6, 1, -6, 1, 2, 6, -2, 6, 6, 2, -6, 2,
  4, 5, -4, 5, 5, 4, -5, 4, 3, 6, -3, 6, 6, 3, -6, 3, 0, 7, 7, 0, 1, 7, -1, 7, 5, 5, -5, 5, 7, 1, -7, 1,
  4, 6, -4, 6, 6, 4, -6, 4, 2, 7, -2, 7, 7, 2, -7, 2, 3, 7, -3, 7, 7, 3, -7, 3, 5, 6, -5, 6, 6, 5, -6, 5,
  8, 0, 4, 7, -4, 7, 7, 4, -7, 4, 8, 1, 8, 2, 6, 6, -6, 6, 8, 3, 5, 7, -5, 7, 7, 5, -7, 5, 8, 4, 6, 7,
  -6, 7, 7, 6, -7, 6, 8, 5, 7, 7, -7, 7, 8, 6, 8, 7,
);
const ALPHABET_SIZE = [256 + 24, 256, 256, 256, 40];
const MAX_TABLE_BITS = 10;

const REV8 = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  let r = 0;
  for (let b = 0; b < 8; b++) r |= ((i >> b) & 1) << (7 - b);
  REV8[i] = r;
}

const subsampleSize = (size: number, bits: number): number => (size + (1 << bits) - 1) >> bits;

/** image-webp's BitReader over one chunk: LSB-first bits, refilled the way its u64 buffer is. */
export class BitReader {
  /** The chunk bytes plus zero padding, so peeks never leave the array. */
  data: Uint8Array;
  /** Chunk length in bytes. */
  end: number;
  /** Bit position of the next unconsumed bit. */
  pos = 0;
  /** Bytes image-webp's reader has moved into its bit buffer, which holds loaded * 8 - pos bits. */
  loaded = 0;

  constructor(src: Uint8Array, start: number, end: number) {
    this.end = Math.max(0, end - start);
    this.data = new Uint8Array(this.end + 8);
    this.data.set(src.subarray(start, start + this.end));
  }

  fill(): void {
    const nbits = this.loaded * 8 - this.pos;
    if (this.end - this.loaded >= 8) {
      this.loaded += (63 - nbits) >> 3;
    } else {
      let n = nbits;
      while (this.loaded < this.end && n < 56) {
        this.loaded++;
        n += 8;
      }
    }
  }

  /** At least the next 25 bits of the stream (zeros past its end). */
  peek(): number {
    return peek(this.data, this.pos);
  }

  consume(n: number): void {
    if (this.loaded * 8 - this.pos < n) bad("corrupt bitstream");
    this.pos += n;
  }

  readBits(n: number): number {
    if (this.loaded * 8 - this.pos < n) this.fill();
    const v = this.peek() & ((1 << n) - 1);
    this.consume(n);
    return v;
  }
}

/**
 * A canonical Huffman code as image-webp builds it: a primary table of min(max length, 10) bits (so
 * the colour-cache peek sees exactly the codes image-webp's peek_symbol sees), with second-level
 * tables for longer codes. Entries are length << 16 | symbol; a primary entry whose length exceeds
 * bits points at a second-level table: (bits + its bits) << 16 | offset.
 */
interface Huffman {
  table: Int32Array;
  bits: number;
  mask: number;
  single: boolean;
}

function singleNode(symbol: number): Huffman {
  return { table: Int32Array.of(symbol), bits: 0, mask: 0, single: true };
}

function buildHuffman(lengths: Uint16Array): Huffman {
  const hist = new Uint16Array(16);
  let numSymbols = 0;
  let firstSymbol = 0;
  for (let s = lengths.length - 1; s >= 0; s--) {
    const l = lengths[s];
    if (l !== 0) {
      hist[l]++;
      numSymbols++;
      firstSymbol = s;
    }
  }
  if (numSymbols === 0) bad("invalid Huffman code");
  if (numSymbols === 1) return singleNode(firstSymbol);

  let maxLen = 15;
  while (hist[maxLen] === 0) maxLen--;
  const nextCodes = new Uint16Array(16);
  let code = 0;
  for (let l = 1; l <= maxLen; l++) {
    nextCodes[l] = code;
    code = (code + hist[l]) << 1;
  }
  if (code !== 2 << maxLen) bad("invalid Huffman code");

  const bits = Math.min(maxLen, MAX_TABLE_BITS);
  const size = 1 << bits;
  const mask = size - 1;
  // Bit-reversed codes (a code's first bit is read first), then each primary slot's second-level size.
  const reversed = new Uint16Array(lengths.length);
  const subBits = new Uint8Array(size);
  for (let s = 0; s < lengths.length; s++) {
    const l = lengths[s];
    if (l === 0) continue;
    const c = nextCodes[l]++;
    const r = ((REV8[c & 0xff] << 8) | REV8[c >> 8]) >> (16 - l);
    reversed[s] = r;
    if (l > bits) {
      const slot = r & mask;
      if (l - bits > subBits[slot]) subBits[slot] = l - bits;
    }
  }
  let total = size;
  const offsets = new Uint16Array(size);
  for (let slot = 0; slot < size; slot++) {
    if (subBits[slot] === 0) continue;
    offsets[slot] = total;
    total += 1 << subBits[slot];
  }
  const table = new Int32Array(total);
  for (let slot = 0; slot < size; slot++) if (subBits[slot] !== 0) table[slot] = ((bits + subBits[slot]) << 16) | offsets[slot];
  for (let s = 0; s < lengths.length; s++) {
    const l = lengths[s];
    if (l === 0) continue;
    const r = reversed[s];
    const entry = (l << 16) | s;
    if (l <= bits) {
      for (let j = r; j < size; j += 1 << l) table[j] = entry;
    } else {
      const slot = r & mask;
      const base = offsets[slot];
      const end = 1 << subBits[slot];
      for (let j = r >>> bits; j < end; j += 1 << (l - bits)) table[base + j] = entry;
    }
  }
  return { table, bits, mask, single: false };
}

function readSymbol(h: Huffman, br: BitReader): number {
  const v = br.peek();
  let e = h.table[v & h.mask];
  let len = e >>> 16;
  if (len > h.bits) {
    e = h.table[(e & 0xffff) + ((v >>> h.bits) & ((1 << (len - h.bits)) - 1))];
    len = e >>> 16;
  }
  br.consume(len);
  return e & 0xffff;
}

interface HuffmanInfo {
  xsize: number;
  bits: number;
  mask: number;
  image: Uint16Array | null;
  /** Five codes per group: green (with lengths and cache), red, blue, alpha, distance. */
  groups: Huffman[];
  cacheBits: number;
}

type Transform = { type: 0 | 1; sizeBits: number; data: Uint8Array } | { type: 2 } | { type: 3; tableSize: number; data: Uint8Array };

/** image-webp's LosslessDecoder: one VP8L stream (or an ALPH chunk's implicit-size stream). */
export class LosslessDecoder {
  br: BitReader;
  width = 0;
  height = 0;
  transforms: (Transform | undefined)[] = [undefined, undefined, undefined, undefined];
  order: number[] = [];

  constructor(br: BitReader) {
    this.br = br;
  }

  /** Decode a frame into buf (RGBA, at least width * height * 4 bytes). */
  decodeFrame(width: number, height: number, implicit: boolean, buf: Uint8Array): void {
    const br = this.br;
    if (implicit) {
      this.width = width & 0xffff;
      this.height = height & 0xffff;
    } else {
      const signature = br.readBits(8);
      if (signature !== 0x2f) bad("lossless signature " + signature);
      this.width = br.readBits(14) + 1;
      this.height = br.readBits(14) + 1;
      if (this.width !== width || this.height !== height) bad("inconsistent image sizes");
      br.readBits(1);
      const version = br.readBits(3);
      if (version !== 0) bad("lossless version " + version);
    }

    const transformedWidth = this.readTransforms();
    const transformedSize = transformedWidth * this.height * 4;
    this.decodeImageStream(transformedWidth, this.height, true, buf.subarray(0, transformedSize));

    let imageSize = transformedSize;
    let w = transformedWidth;
    for (let k = this.order.length - 1; k >= 0; k--) {
      const t = this.transforms[this.order[k]]!;
      switch (t.type) {
        case 0:
          applyPredictorTransform(buf.subarray(0, imageSize), w, this.height, t.sizeBits, t.data);
          break;
        case 1:
          applyColorTransform(buf.subarray(0, imageSize), w, t.sizeBits, t.data);
          break;
        case 2:
          applySubtractGreen(buf.subarray(0, imageSize));
          break;
        case 3:
          w = this.width;
          imageSize = w * this.height * 4;
          applyColorIndexing(buf, w, this.height, t.tableSize, t.data);
          break;
      }
    }
  }

  readTransforms(): number {
    const br = this.br;
    let xsize = this.width;
    while (br.readBits(1) === 1) {
      const type = br.readBits(2);
      if (this.transforms[type] !== undefined) bad("invalid transform");
      this.order.push(type);
      let t: Transform;
      if (type === 0 || type === 1) {
        const sizeBits = br.readBits(3) + 2;
        const bw = subsampleSize(xsize, sizeBits);
        const bh = subsampleSize(this.height, sizeBits);
        const data = new Uint8Array(bw * bh * 4);
        this.decodeImageStream(bw, bh, false, data);
        t = { type, sizeBits, data };
      } else if (type === 2) {
        t = { type: 2 };
      } else {
        const tableSize = br.readBits(8) + 1;
        const data = new Uint8Array(tableSize * 4);
        this.decodeImageStream(tableSize, 1, false, data);
        const bits = tableSize <= 2 ? 3 : tableSize <= 4 ? 2 : tableSize <= 16 ? 1 : 0;
        xsize = subsampleSize(xsize, bits);
        for (let i = 4; i < data.length; i++) data[i] += data[i - 4];
        t = { type: 3, tableSize, data };
      }
      this.transforms[type] = t;
    }
    return xsize;
  }

  decodeImageStream(xsize: number, ysize: number, isArgb: boolean, data: Uint8Array): void {
    let cacheBits = 0;
    if (this.br.readBits(1) === 1) {
      cacheBits = this.br.readBits(4);
      if (cacheBits < 1 || cacheBits > 11) bad("color cache bits " + cacheBits);
    }
    const info = this.readHuffmanCodes(isArgb, xsize, ysize, cacheBits);
    this.decodeImageData(xsize, ysize, info, data);
  }

  readHuffmanCodes(readMeta: boolean, xsize: number, ysize: number, cacheBits: number): HuffmanInfo {
    const br = this.br;
    let numGroups = 1;
    let bits = 0;
    let hx = 1;
    let image: Uint16Array | null = null;
    if (readMeta && br.readBits(1) === 1) {
      bits = br.readBits(3) + 2;
      hx = subsampleSize(xsize, bits);
      const hy = subsampleSize(ysize, bits);
      const data = new Uint8Array(hx * hy * 4);
      this.decodeImageStream(hx, hy, false, data);
      image = new Uint16Array(hx * hy);
      for (let i = 0; i < image.length; i++) {
        const code = (data[i * 4] << 8) | data[i * 4 + 1];
        if (code >= numGroups) numGroups = code + 1;
        image[i] = code;
      }
    }
    const groups: Huffman[] = [];
    for (let g = 0; g < numGroups; g++) {
      for (let j = 0; j < 5; j++) {
        let alphabet = ALPHABET_SIZE[j];
        if (j === 0 && cacheBits > 0) alphabet += 1 << cacheBits;
        groups.push(this.readHuffmanCode(alphabet));
      }
    }
    return { xsize: hx, bits, mask: bits === 0 ? 0xffff : (1 << bits) - 1, image, groups, cacheBits };
  }

  readHuffmanCode(alphabet: number): Huffman {
    const br = this.br;
    if (br.readBits(1) === 1) {
      const numSymbols = br.readBits(1) + 1;
      const first8 = br.readBits(1);
      const zero = br.readBits(1 + 7 * first8);
      if (zero >= alphabet) bad("corrupt bitstream");
      if (numSymbols === 1) return singleNode(zero);
      const one = br.readBits(8);
      if (one >= alphabet) bad("corrupt bitstream");
      return { table: Int32Array.of((1 << 16) | zero, (1 << 16) | one), bits: 1, mask: 1, single: false };
    }
    const codeLengthLengths = new Uint16Array(19);
    const n = 4 + br.readBits(4);
    for (let i = 0; i < n; i++) codeLengthLengths[CODE_LENGTH_CODE_ORDER[i]] = br.readBits(3);
    return buildHuffman(this.readCodeLengths(codeLengthLengths, alphabet));
  }

  readCodeLengths(codeLengthLengths: Uint16Array, numSymbols: number): Uint16Array {
    const br = this.br;
    const table = buildHuffman(codeLengthLengths);
    let maxSymbol = numSymbols;
    if (br.readBits(1) === 1) {
      const lengthBits = 2 + 2 * br.readBits(3);
      const maxMinusTwo = br.readBits(lengthBits);
      if (maxMinusTwo > numSymbols - 2) bad("corrupt bitstream");
      maxSymbol = 2 + maxMinusTwo;
    }
    const lengths = new Uint16Array(numSymbols);
    let prev = 8;
    let symbol = 0;
    while (symbol < numSymbols) {
      if (maxSymbol === 0) break;
      maxSymbol--;
      br.fill();
      const len = readSymbol(table, br);
      if (len < 16) {
        lengths[symbol++] = len;
        if (len !== 0) prev = len;
        continue;
      }
      const slot = len - 16;
      let repeat = br.readBits(slot === 0 ? 2 : slot === 1 ? 3 : 7) + (slot === 2 ? 11 : 3);
      if (symbol + repeat > numSymbols) bad("corrupt bitstream");
      const value = len === 16 ? prev : 0;
      while (repeat-- > 0) lengths[symbol++] = value;
    }
    return lengths;
  }

  /**
   * decode_image_data, with the bit reader's state in locals: pos is the next bit, loaded * 8 the
   * end of the bits image-webp has buffered (a read past it is a bitstream error, as in Rust).
   */
  decodeImageData(width: number, height: number, info: HuffmanInfo, data: Uint8Array): void {
    const br = this.br;
    const d = br.data;
    const end = br.end;
    let pos = br.pos;
    let loaded = br.loaded;
    const numValues = width * height;
    const px = new Uint32Array(data.buffer, data.byteOffset, numValues);
    const { groups, image, bits, mask, xsize } = info;
    const cache = info.cacheBits > 0 ? new Uint32Array(1 << info.cacheBits) : null;
    const cacheShift = 32 - info.cacheBits;
    let g = bits === 0 ? 0 : image![0] * 5;
    let green = groups[g];
    let red = groups[g + 1];
    let blue = groups[g + 2];
    let alpha = groups[g + 3];
    let distance = groups[g + 4];
    let index = 0;
    let nextBlockStart = 0;
    while (index < numValues) {
      loaded = fill(pos, loaded, end);
      if (index >= nextBlockStart) {
        const x = index % width;
        const y = (index - x) / width;
        nextBlockStart = Math.min(x | mask, width - 1) + y * width + 1;
        g = bits === 0 ? 0 : image![(y >> bits) * xsize + (x >> bits)] * 5;
        green = groups[g];
        red = groups[g + 1];
        blue = groups[g + 2];
        alpha = groups[g + 3];
        distance = groups[g + 4];
        if (green.single && red.single && blue.single && alpha.single) {
          const code = green.table[0];
          if (code < 256) {
            const n = bits === 0 ? numValues : nextBlockStart - index;
            const value = (red.table[0] | (code << 8) | (blue.table[0] << 16) | (alpha.table[0] << 24)) >>> 0;
            px.fill(value, index, index + n);
            if (cache !== null) cache[Math.imul(0x1e35a7bd, argb(value)) >>> cacheShift] = value;
            index += n;
            continue;
          }
        }
      }

      let e = entry(green, d, pos);
      pos += e >>> 16;
      if (pos > loaded * 8) bad("corrupt bitstream");
      const code = e & 0xffff;
      if (code < 256) {
        e = entry(red, d, pos);
        pos += e >>> 16;
        const r = e & 0xffff;
        if (pos > loaded * 8) bad("corrupt bitstream");
        e = entry(blue, d, pos);
        pos += e >>> 16;
        const b = e & 0xffff;
        if (pos > loaded * 8) bad("corrupt bitstream");
        if (loaded * 8 - pos < 15) loaded = fill(pos, loaded, end);
        e = entry(alpha, d, pos);
        pos += e >>> 16;
        if (pos > loaded * 8) bad("corrupt bitstream");
        const value = (r | (code << 8) | (b << 16) | ((e & 0xffff) << 24)) >>> 0;
        px[index++] = value;
        if (cache !== null) cache[Math.imul(0x1e35a7bd, argb(value)) >>> cacheShift] = value;
      } else if (code < 256 + 24) {
        let length = code - 256;
        if (length < 4) {
          length += 1;
        } else {
          const extra = (length - 2) >> 1;
          const v = peek(d, pos) & ((1 << extra) - 1);
          pos += extra;
          if (pos > loaded * 8) bad("corrupt bitstream");
          length = ((2 + (length & 1)) << extra) + v + 1;
        }
        e = entry(distance, d, pos);
        pos += e >>> 16;
        if (pos > loaded * 8) bad("corrupt bitstream");
        let distCode = e & 0xffff;
        if (distCode < 4) {
          distCode += 1;
        } else {
          const extra = (distCode - 2) >> 1;
          const v = peek(d, pos) & ((1 << extra) - 1);
          pos += extra;
          if (pos > loaded * 8) bad("corrupt bitstream");
          distCode = ((2 + (distCode & 1)) << extra) + v + 1;
        }
        let dist: number;
        if (distCode > 120) {
          dist = distCode - 120;
        } else {
          dist = DISTANCE_MAP[(distCode - 1) * 2] + DISTANCE_MAP[(distCode - 1) * 2 + 1] * width;
          if (dist < 1) dist = 1;
        }
        if (index < dist || numValues - index < length) bad("corrupt bitstream");
        if (dist === 1) {
          px.fill(px[index - 1], index, index + length);
        } else {
          if (dist >= length) px.copyWithin(index, index - dist, index - dist + length);
          else for (let i = index; i < index + length; i++) px[i] = px[i - dist];
          if (cache !== null) {
            for (let i = index; i < index + length; i++) {
              const value = px[i];
              cache[Math.imul(0x1e35a7bd, argb(value)) >>> cacheShift] = value;
            }
          }
        }
        index += length;
      } else {
        if (cache === null) bad("corrupt bitstream");
        px[index++] = cache[code - 280];
        if (index < nextBlockStart) {
          // image-webp's peek_symbol: only a primary-table hit counts.
          const p = green.table[peek(d, pos) & green.mask];
          const len = p >>> 16;
          if (len <= green.bits && (p & 0xffff) >= 280) {
            pos += len;
            if (pos > loaded * 8) bad("corrupt bitstream");
            px[index++] = cache[(p & 0xffff) - 280];
          }
        }
      }
    }
    br.pos = pos;
    br.loaded = loaded;
  }
}

/** BitReader.peek on raw state: at least the next 25 bits at bit position pos. */
function peek(d: Uint8Array, pos: number): number {
  const i = pos >>> 3;
  return (d[i] | (d[i + 1] << 8) | (d[i + 2] << 16) | (d[i + 3] << 24)) >>> (pos & 7);
}

/** BitReader.fill on raw state: the new number of loaded bytes. */
function fill(pos: number, loaded: number, end: number): number {
  const nbits = loaded * 8 - pos;
  if (end - loaded >= 8) return loaded + ((63 - nbits) >> 3);
  let n = nbits;
  while (loaded < end && n < 56) {
    loaded++;
    n += 8;
  }
  return loaded;
}

/** The table entry (length << 16 | symbol) of the code at bit position pos. */
function entry(h: Huffman, d: Uint8Array, pos: number): number {
  const v = peek(d, pos);
  const e = h.table[v & h.mask];
  const len = e >>> 16;
  if (len <= h.bits) return e;
  return h.table[(e & 0xffff) + ((v >>> h.bits) & ((1 << (len - h.bits)) - 1))];
}

/** Packed RGBA (little-endian) to the ARGB value the colour cache hashes. */
function argb(rgba: number): number {
  return (rgba & 0xff00ff00) | ((rgba & 0xff) << 16) | ((rgba >>> 16) & 0xff);
}

// Per-byte arithmetic on packed pixels: lossless_transform.rs works on each channel independently,
// with wrapping adds and floor averages, so four channels go at once (as libwebp's dsp does).
function addPixels(a: number, b: number): number {
  return (((a & 0x00ff00ff) + (b & 0x00ff00ff)) & 0x00ff00ff) | (((a & 0xff00ff00) + (b & 0xff00ff00)) & 0xff00ff00);
}

function average2(a: number, b: number): number {
  return (((a ^ b) & 0xfefefefe) >>> 1) + (a & b);
}

function applyPredictorTransform(d: Uint8Array, width: number, height: number, sizeBits: number, pred: Uint8Array): void {
  const bw = subsampleSize(width, sizeBits);
  const px = new Uint32Array(d.buffer, d.byteOffset, width * height);
  const w = width;
  const w4 = width * 4;
  px[0] = addPixels(px[0], 0xff000000);
  for (let i = 1; i < w; i++) px[i] = addPixels(px[i], px[i - 1]);
  for (let i = w; i < w * height; i += w) px[i] = addPixels(px[i], px[i - w]);
  for (let y = 1; y < height; y++) {
    const predRow = (y >> sizeBits) * bw;
    for (let bx = 0; bx < bw; bx++) {
      const mode = pred[(predRow + bx) * 4 + 1];
      const start = y * w + Math.max(bx << sizeBits, 1);
      const end = y * w + Math.min((bx + 1) << sizeBits, w);
      switch (mode) {
        case 0:
          for (let i = start; i < end; i++) px[i] = addPixels(px[i], 0xff000000);
          break;
        case 1:
          for (let i = start; i < end; i++) px[i] = addPixels(px[i], px[i - 1]);
          break;
        case 2:
          for (let i = start; i < end; i++) px[i] = addPixels(px[i], px[i - w]);
          break;
        case 3:
          for (let i = start; i < end; i++) px[i] = addPixels(px[i], px[i - w + 1]);
          break;
        case 4:
          for (let i = start; i < end; i++) px[i] = addPixels(px[i], px[i - w - 1]);
          break;
        case 5:
          for (let i = start; i < end; i++) px[i] = addPixels(px[i], average2(average2(px[i - 1], px[i - w + 1]), px[i - w]));
          break;
        case 6:
          for (let i = start; i < end; i++) px[i] = addPixels(px[i], average2(px[i - 1], px[i - w - 1]));
          break;
        case 7:
          for (let i = start; i < end; i++) px[i] = addPixels(px[i], average2(px[i - 1], px[i - w]));
          break;
        case 8:
          for (let i = start; i < end; i++) px[i] = addPixels(px[i], average2(px[i - w - 1], px[i - w]));
          break;
        case 9:
          for (let i = start; i < end; i++) px[i] = addPixels(px[i], average2(px[i - w], px[i - w + 1]));
          break;
        case 10:
          for (let i = start; i < end; i++)
            px[i] = addPixels(px[i], average2(average2(px[i - 1], px[i - w - 1]), average2(px[i - w], px[i - w + 1])));
          break;
        case 11:
          for (let i = start * 4; i < end * 4; i += 4) {
            let predictLeft = 0;
            let predictTop = 0;
            for (let c = 0; c < 4; c++) {
              const tl = d[i + c - w4 - 4];
              predictLeft += Math.abs(d[i + c - w4] - tl);
              predictTop += Math.abs(d[i + c - 4] - tl);
            }
            const k = i >> 2;
            px[k] = addPixels(px[k], predictLeft < predictTop ? px[k - 1] : px[k - w]);
          }
          break;
        case 12:
          for (let i = start * 4; i < end * 4; i++) {
            const v = d[i - 4] + d[i - w4] - d[i - w4 - 4];
            d[i] += v < 0 ? 0 : v > 255 ? 255 : v;
          }
          break;
        case 13:
          for (let i = start * 4; i < end * 4; i++) {
            const a = (d[i - 4] + d[i - w4]) >> 1;
            const v = a + (((a - d[i - w4 - 4]) / 2) | 0);
            d[i] += v < 0 ? 0 : v > 255 ? 255 : v;
          }
          break;
      }
    }
  }
}

function applyColorTransform(d: Uint8Array, width: number, sizeBits: number, tf: Uint8Array): void {
  const bw = subsampleSize(width, sizeBits);
  const px = new Uint32Array(d.buffer, d.byteOffset, d.length >> 2);
  const rows = px.length / width;
  for (let y = 0; y < rows; y++) {
    const tfRow = (y >> sizeBits) * bw * 4;
    const rowEnd = (y + 1) * width;
    for (let bx = 0; bx < bw; bx++) {
      const t = tfRow + bx * 4;
      const redToBlue = (tf[t] << 24) >> 24;
      const greenToBlue = (tf[t + 1] << 24) >> 24;
      const greenToRed = (tf[t + 2] << 24) >> 24;
      const start = y * width + (bx << sizeBits);
      const end = Math.min(start + (1 << sizeBits), rowEnd);
      for (let i = start; i < end; i++) {
        const p = px[i];
        const green = (p << 16) >> 24;
        const red = ((p & 0xff) + ((greenToRed * green) >> 5)) & 0xff;
        const blue = ((p >>> 16) + ((greenToBlue * green) >> 5) + ((redToBlue * ((red << 24) >> 24)) >> 5)) & 0xff;
        px[i] = (p & 0xff00ff00) | red | (blue << 16);
      }
    }
  }
}

function applySubtractGreen(d: Uint8Array): void {
  const px = new Uint32Array(d.buffer, d.byteOffset, d.length >> 2);
  for (let i = 0; i < px.length; i++) {
    const p = px[i];
    const g = (p >>> 8) & 0xff;
    px[i] = (p & 0xff00ff00) | (((p & 0x00ff00ff) + (g | (g << 16))) & 0x00ff00ff);
  }
}

function applyColorIndexing(d: Uint8Array, width: number, height: number, tableSize: number, tableData: Uint8Array): void {
  const table = new Uint32Array(256);
  table.set(new Uint32Array(tableData.buffer, tableData.byteOffset, tableSize));
  const px = new Uint32Array(d.buffer, d.byteOffset, width * height);
  if (tableSize > 16) {
    for (let i = 0; i < px.length; i++) px[i] = table[(px[i] >>> 8) & 0xff];
    return;
  }
  const wbits = tableSize <= 2 ? 3 : tableSize <= 4 ? 2 : 1;
  const perByte = 1 << wbits;
  const entryBits = 8 >> wbits;
  const entryMask = (1 << entryBits) - 1;
  const packedWidth = Math.ceil(width / perByte);
  const row = new Uint8Array(packedWidth);
  for (let y = height - 1; y >= 0; y--) {
    const src = y * packedWidth;
    for (let i = 0; i < packedWidth; i++) row[i] = (px[src + i] >>> 8) & 0xff;
    const dst = y * width;
    for (let x = 0; x < width; x++) px[dst + x] = table[(row[x >> wbits] >> ((x & (perByte - 1)) * entryBits)) & entryMask];
  }
}
