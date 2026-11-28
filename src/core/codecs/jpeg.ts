/**
 * JPEG encode, byte-identical with dith v0.8.1: output.rs drops alpha (DynamicImage::to_rgb8 copies
 * R, G and B, it does not composite) and writes the RGB image with image 0.25.10's JpegEncoder at
 * its default quality 75: JFIF APP0, 4:4:4 YCbCr, the Annex K tables scaled the libjpeg way, the
 * jfdctint FDCT and f32 quantization. With export.optimize the stream goes through
 * output.rs jpeg_with_optimal_huffman, which rebuilds the Huffman tables from the stream's own
 * symbol counts (and drops colourless chroma to one grayscale component) when that is smaller.
 */

import { DithError } from "../errors.ts";
import type { Image } from "../types.ts";
import {
  STD_CHROMA_AC,
  STD_CHROMA_DC,
  STD_CHROMA_QTABLE,
  STD_LUMA_AC,
  STD_LUMA_DC,
  STD_LUMA_QTABLE,
  UNZIGZAG,
  type HuffmanSpec,
} from "./jpeg-tables.ts";

/** image's JpegEncoder::new quality. */
const QUALITY = 75;

/** A growable byte buffer. */
class Bytes {
  buf: Uint8Array;
  len = 0;
  constructor(capacity: number) {
    this.buf = new Uint8Array(Math.max(capacity, 64));
  }
  /** Make room for n more bytes. */
  reserve(n: number): void {
    if (this.len + n > this.buf.length) this.grow(n);
  }
  private grow(extra: number): void {
    const next = new Uint8Array(Math.max(this.buf.length * 2, this.len + extra));
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }
  append(bytes: ArrayLike<number>): void {
    if (this.len + bytes.length > this.buf.length) this.grow(bytes.length);
    this.buf.set(bytes, this.len);
    this.len += bytes.length;
  }
  /** write_segment: marker, big-endian length including itself, payload. */
  segment(marker: number, payload: ArrayLike<number>): void {
    const n = payload.length + 2;
    this.append([0xff, marker, n >> 8, n & 255]);
    this.append(payload);
  }
  bytes(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}

/** build_huff_lut_const: per symbol, code length in the high byte and code in the low 16 bits. */
function huffLut(spec: HuffmanSpec): Uint32Array {
  const lut = new Uint32Array(256).fill(17 << 16);
  const huffsize = new Uint8Array(256);
  const huffcode = new Uint16Array(256);
  let k = 0;
  for (let i = 0; i < 16; i++) for (let j = 0; j < spec.counts[i]; j++) huffsize[k++] = i + 1;
  huffsize[k] = 0;
  k = 0;
  let code = 0;
  let size = huffsize[0];
  while (huffsize[k] !== 0) {
    huffcode[k] = code;
    code = (code + 1) & 0xffff;
    k++;
    if (huffsize[k] === size) continue;
    const diff = (huffsize[k] - size) & 255;
    code = diff < 16 ? (code << diff) & 0xffff : 0;
    size = (size + diff) & 255;
  }
  for (let i = 0; i < spec.symbols.length; i++) lut[spec.symbols[i]] = (huffsize[i] << 16) | huffcode[i];
  return lut;
}

const LUMA_DC = huffLut(STD_LUMA_DC);
const LUMA_AC = huffLut(STD_LUMA_AC);
const CHROMA_DC = huffLut(STD_CHROMA_DC);
const CHROMA_AC = huffLut(STD_CHROMA_AC);

/** The libjpeg quality scaling of JpegEncoder::new_with_quality. */
function scaledTable(base: Uint8Array): Uint8Array {
  const scale = QUALITY < 50 ? Math.floor(5000 / QUALITY) : 200 - QUALITY * 2;
  return base.map((v) => Math.min(255, Math.max(1, Math.floor((v * scale + 50) / 100))));
}

const LUMA_Q = scaledTable(STD_LUMA_QTABLE);
const CHROMA_Q = scaledTable(STD_CHROMA_QTABLE);
const LUMA_QZ = quantTable(LUMA_Q);
const CHROMA_QZ = quantTable(CHROMA_Q);

/** rgb_to_ycbcr's fixed-point products, one table per channel and term. */
const Y_R = new Int32Array(256);
const Y_G = new Int32Array(256);
const Y_B = new Int32Array(256);
const CB_R = new Int32Array(256);
const CB_G = new Int32Array(256);
const CR_G = new Int32Array(256);
const CR_B = new Int32Array(256);
for (let v = 0; v < 256; v++) {
  Y_R[v] = 19595 * v;
  Y_G[v] = 38469 * v;
  Y_B[v] = 7471 * v + 32767;
  CB_R[v] = -11059 * v;
  CB_G[v] = -21709 * v;
  CR_G[v] = -27439 * v;
  CR_B[v] = -5329 * v;
}
const UV_BIAS = 128 * 65536 + 32767;

/** transform.rs fdct (jfdctint): coefficients scaled by 8, the odd part's pass-2 fudge as image has it. */
function fdct(s: Uint8Array, c: Int32Array): void {
  for (let y0 = 0; y0 < 64; y0 += 8) {
    let t0 = s[y0] + s[y0 + 7];
    let t1 = s[y0 + 1] + s[y0 + 6];
    let t2 = s[y0 + 2] + s[y0 + 5];
    let t3 = s[y0 + 3] + s[y0 + 4];
    const t10 = t0 + t3;
    let t12 = t0 - t3;
    const t11 = t1 + t2;
    let t13 = t1 - t2;
    t0 = s[y0] - s[y0 + 7];
    t1 = s[y0 + 1] - s[y0 + 6];
    t2 = s[y0 + 2] - s[y0 + 5];
    t3 = s[y0 + 3] - s[y0 + 4];
    c[y0] = (t10 + t11 - 1024) << 2;
    c[y0 + 4] = (t10 - t11) << 2;
    let z1 = (t12 + t13) * 4433 + 1024;
    c[y0 + 2] = (z1 + t12 * 6270) >> 11;
    c[y0 + 6] = (z1 - t13 * 15137) >> 11;
    t12 = t0 + t2;
    t13 = t1 + t3;
    z1 = (t12 + t13) * 9633 + 1024;
    t12 = t12 * -3196 + z1;
    t13 = t13 * -16069 + z1;
    z1 = (t0 + t3) * -7373;
    t0 = t0 * 12299 + z1 + t12;
    t3 = t3 * 2446 + z1 + t13;
    z1 = (t1 + t2) * -20995;
    t1 = t1 * 25172 + z1 + t13;
    t2 = t2 * 16819 + z1 + t12;
    c[y0 + 1] = t0 >> 11;
    c[y0 + 3] = t1 >> 11;
    c[y0 + 5] = t2 >> 11;
    c[y0 + 7] = t3 >> 11;
  }
  for (let x = 7; x >= 0; x--) {
    let t0 = c[x] + c[x + 56];
    let t1 = c[x + 8] + c[x + 48];
    let t2 = c[x + 16] + c[x + 40];
    let t3 = c[x + 24] + c[x + 32];
    const t10 = t0 + t3 + 2;
    let t12 = t0 - t3;
    const t11 = t1 + t2;
    let t13 = t1 - t2;
    t0 = c[x] - c[x + 56];
    t1 = c[x + 8] - c[x + 48];
    t2 = c[x + 16] - c[x + 40];
    t3 = c[x + 24] - c[x + 32];
    c[x] = (t10 + t11) >> 2;
    c[x + 32] = (t10 - t11) >> 2;
    let z1 = (t12 + t13) * 4433 + 16384;
    c[x + 16] = (z1 + t12 * 6270) >> 15;
    c[x + 48] = (z1 - t13 * 15137) >> 15;
    t12 = t0 + t2;
    t13 = t1 + t3;
    z1 = (t12 + t13) * 9633 + 1024;
    t12 = t12 * -3196 + z1;
    t13 = t13 * -16069 + z1;
    z1 = (t0 + t3) * -7373;
    t0 = t0 * 12299 + z1 + t12;
    t3 = t3 * 2446 + z1 + t13;
    z1 = (t1 + t2) * -20995;
    t1 = t1 * 25172 + z1 + t13;
    t2 = t2 * 16819 + z1 + t12;
    c[x + 8] = t0 >> 15;
    c[x + 24] = t1 >> 15;
    c[x + 40] = t2 >> 15;
    c[x + 56] = t3 >> 15;
  }
}

/**
 * The encoder's quantization ((dct / 8) as f32 / q as f32).round() as i32, as an exact integer
 * computation. For |dct / 8| <= 8192 and q <= 255 the f32 quotient never crosses a half (its error is
 * far below the 1/(2q) gap), so it equals t / q rounded half away from zero, which is
 * floor((2|t| + q) * ceil(2^24 / 2q) / 2^24) in exact f64 arithmetic; verified for every such t and q.
 * The FDCT keeps |t| <= 2048. Tables are kept in zigzag order, the order blocks are written in.
 */
interface QuantTable {
  q: Uint8Array;
  magic: Float64Array;
}

function quantTable(natural: Uint8Array): QuantTable {
  const q = Uint8Array.from(UNZIGZAG, (i) => natural[i]);
  return { q, magic: Float64Array.from(q, (v) => Math.ceil(2 ** 24 / (2 * v)) * 2 ** -24) };
}

/**
 * image's BitWriter: a 32-bit accumulator flushed a byte at a time, 0xFF stuffed with 0x00. It
 * writes into out.buf directly; reserve() makes room for one MCU first (three blocks of at most
 * 64 codes of 16 + 11 bits, doubled for stuffing).
 */
const MCU_BYTES = 3 * Math.ceil((64 * 27 * 2) / 8);

class BitWriter {
  out: Bytes;
  acc = 0;
  nbits = 0;
  constructor(out: Bytes) {
    this.out = out;
  }
  write(bits: number, size: number): void {
    if (size === 0) return;
    let nbits = this.nbits + size;
    let acc = this.acc | (bits << (32 - nbits));
    if (nbits >= 8) {
      const o = this.out;
      const buf = o.buf;
      let len = o.len;
      do {
        const byte = acc >>> 24;
        buf[len++] = byte;
        if (byte === 0xff) buf[len++] = 0;
        nbits -= 8;
        acc <<= 8;
      } while (nbits >= 8);
      o.len = len;
    }
    this.acc = acc;
    this.nbits = nbits;
  }
  huffman(symbol: number, lut: Uint32Array): void {
    const entry = lut[symbol];
    this.write(entry & 0xffff, entry >>> 16);
  }
  /** A Huffman code followed by size extra bits, as one write when they fit the accumulator. */
  private symbol(symbol: number, lut: Uint32Array, extra: number, size: number): void {
    const entry = lut[symbol];
    const codeLength = entry >>> 16;
    if (codeLength + size <= 24) this.write(((entry & 0xffff) << size) | extra, codeLength + size);
    else {
      this.write(entry & 0xffff, codeLength);
      this.write(extra, size);
    }
  }

  /**
   * write_block over a quantized block in zigzag order (zz) whose nonzero AC positions 1..63 are
   * bit 32 - k of maskA (k <= 32) and bit 64 - k of maskB: the same symbols as walking all 63
   * positions, visiting only the nonzero ones. Returns the DC value.
   */
  block(zz: Int32Array, maskA: number, maskB: number, prevDc: number, dc: Uint32Array, ac: Uint32Array): number {
    const dcval = zz[0];
    this.coefficient(dcval - prevDc, 0, dc);
    let last = 0;
    for (let half = 0; half < 2; half++) {
      let mask = half === 0 ? maskA : maskB;
      const base = half === 0 ? 1 : 33;
      while (mask !== 0) {
        const z = Math.clz32(mask);
        mask ^= 0x80000000 >>> z;
        const k = base + z;
        let run = k - last - 1;
        for (; run > 15; run -= 16) this.huffman(0xf0, ac);
        this.coefficient(zz[k], run << 4, ac);
        last = k;
      }
    }
    if (last !== 63) this.huffman(0, ac);
    return dcval;
  }

  /** encode_coefficient: the magnitude category (OR-ed into the run nibble) and its extra bits. */
  private coefficient(v: number, run: number, lut: Uint32Array): void {
    const size = 32 - Math.clz32((v < 0 ? -v : v) & 0xffff);
    this.symbol(run | size, lut, (v < 0 ? v - 1 : v) & ((1 << size) - 1), size);
  }
}

/** encode_rgb's per-MCU work: one 8x8 block of each of Y, Cb and Cr with their DC predictions. */
class ScanEncoder {
  writer: BitWriter;
  out: Bytes;
  yb: Uint8Array = new Uint8Array(64);
  cbb: Uint8Array = new Uint8Array(64);
  crb: Uint8Array = new Uint8Array(64);
  yc: Int32Array = new Int32Array(64);
  cbc: Int32Array = new Int32Array(64);
  crc: Int32Array = new Int32Array(64);
  zz: Int32Array = new Int32Array(64);
  maskA = 0;
  maskB = 0;
  yDc = 0;
  cbDc = 0;
  crDc = 0;
  constructor(out: Bytes) {
    this.out = out;
    this.writer = new BitWriter(out);
  }

  /** copy_blocks_ycbcr (edge pixels repeated), rgb_to_ycbcr, fdct, quantize and write_block x3. */
  mcu(data: Uint8Array, width: number, height: number, x0: number, y0: number): void {
    const yb = this.yb;
    const cbb = this.cbb;
    const crb = this.crb;
    const edge = x0 + 8 > width || y0 + 8 > height;
    for (let dy = 0, i = 0; dy < 8; dy++) {
      const row = (y0 + dy < height ? y0 + dy : height - 1) * width;
      for (let dx = 0; dx < 8; dx++, i++) {
        const s = (row + (edge && x0 + dx >= width ? width - 1 : x0 + dx)) * 4;
        const r = data[s];
        const g = data[s + 1];
        const b = data[s + 2];
        yb[i] = (Y_R[r] + Y_G[g] + Y_B[b]) >> 16;
        cbb[i] = (CB_R[r] + CB_G[g] + 32768 * b + UV_BIAS) >> 16;
        crb[i] = (32768 * r + CR_G[g] + CR_B[b] + UV_BIAS) >> 16;
      }
    }
    this.out.reserve(MCU_BYTES);
    const w = this.writer;
    fdct(yb, this.yc);
    this.quantize(this.yc, LUMA_QZ);
    this.yDc = w.block(this.zz, this.maskA, this.maskB, this.yDc, LUMA_DC, LUMA_AC);
    fdct(cbb, this.cbc);
    this.quantize(this.cbc, CHROMA_QZ);
    this.cbDc = w.block(this.zz, this.maskA, this.maskB, this.cbDc, CHROMA_DC, CHROMA_AC);
    fdct(crb, this.crc);
    this.quantize(this.crc, CHROMA_QZ);
    this.crDc = w.block(this.zz, this.maskA, this.maskB, this.crDc, CHROMA_DC, CHROMA_AC);
  }

  /** Quantize natural-order coefficients into zz (zigzag order) and note the nonzero AC positions; branch-free. */
  private quantize(c: Int32Array, table: QuantTable): void {
    const zz = this.zz;
    const q = table.q;
    const magic = table.magic;
    let maskA = 0;
    let maskB = 0;
    for (let k = 0; k < 64; k++) {
      const v = c[UNZIGZAG[k]];
      const t = (v + ((v >> 31) & 7)) >> 3;
      const sign = t >> 31;
      const r = ((2 * ((t ^ sign) - sign) + q[k]) * magic[k]) | 0;
      const value = (r ^ sign) - sign;
      zz[k] = value;
      const nonzero = (value | -value) >>> 31;
      if (k > 32) maskB |= nonzero << (64 - k);
      else if (k > 0) maskA |= nonzero << (32 - k);
    }
    this.maskA = maskA;
    this.maskB = maskB;
  }
}

function qtSegment(id: number, table: Uint8Array): number[] {
  const p = [id];
  for (let i = 0; i < 64; i++) p.push(table[UNZIGZAG[i]]);
  return p;
}

function dhtSegment(classId: number, spec: HuffmanSpec): number[] {
  return [classId, ...spec.counts, ...spec.symbols];
}

/** Encode RGBA as dith v0.8.1's JPEG output (alpha dropped); optimize applies its Huffman rewrite. */
export function encodeJpeg(img: Image, optimize: boolean): Uint8Array {
  const { width, height, data } = img;
  if (width < 1 || height < 1 || width > 65535 || height > 65535) {
    throw new DithError(
      "RUNTIME_ERROR",
      "encoding jpeg output: Invalid image size (" +
        width +
        " x " +
        height +
        ") to encode as JPEG: width and height must be >= 1 and <= 65535",
      "Resize the image to at most 65535 pixels on each side.",
    );
  }
  const out = new Bytes(1024 + ((width * height * 3) >> 2));
  out.append([0xff, 0xd8]);
  out.segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 0, 0, 1, 0, 1, 0, 0]);
  out.segment(0xc0, [8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1]);
  out.segment(0xdb, qtSegment(0, LUMA_Q));
  out.segment(0xdb, qtSegment(1, CHROMA_Q));
  out.segment(0xc4, dhtSegment(0x00, STD_LUMA_DC));
  out.segment(0xc4, dhtSegment(0x10, STD_LUMA_AC));
  out.segment(0xc4, dhtSegment(0x01, STD_CHROMA_DC));
  out.segment(0xc4, dhtSegment(0x11, STD_CHROMA_AC));
  out.segment(0xda, [3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0]);
  const scan = new ScanEncoder(out);
  for (let y0 = 0; y0 < height; y0 += 8) for (let x0 = 0; x0 < width; x0 += 8) scan.mcu(data, width, height, x0, y0);
  out.reserve(2);
  scan.writer.write(0x7f, 7);
  out.append([0xff, 0xd9]);
  const baseline = out.bytes();
  return (optimize && jpegWithOptimalHuffman(baseline)) || baseline;
}

/** output.rs JpegHuffman: code counts for lengths 1..16 and the symbols in code order. */
interface JpegHuffman {
  counts: Uint8Array;
  symbols: Uint8Array;
}

/**
 * JpegHuffman::optimal: ITU T.81 Annex K.2 as libjpeg does it. Huffman merging with a reserved
 * symbol 256 (so no code is all ones), lengths over 16 folded back, then the reserved code dropped.
 */
function optimalHuffman(counts: Uint32Array): JpegHuffman {
  const freq = new Float64Array(257);
  freq.set(counts);
  freq[256] = 1;
  const size = new Int32Array(257);
  const next = new Int32Array(257).fill(-1);
  const least = (skip: number): number => {
    let best = -1;
    for (let i = 0; i < 257; i++) if (i !== skip && freq[i] > 0 && (best < 0 || !(freq[best] < freq[i]))) best = i;
    return best;
  };
  for (;;) {
    let v1 = least(-1);
    if (v1 < 0) break;
    let v2 = least(v1);
    if (v2 < 0) break;
    freq[v1] += freq[v2];
    freq[v2] = 0;
    size[v1]++;
    while (next[v1] !== -1) {
      v1 = next[v1];
      size[v1]++;
    }
    next[v1] = v2;
    size[v2]++;
    while (next[v2] !== -1) {
      v2 = next[v2];
      size[v2]++;
    }
  }
  const bits = new Int32Array(258);
  for (let s = 0; s < 257; s++) if (size[s] > 0) bits[size[s]]++;
  for (let i = 257; i >= 17; i--) {
    while (bits[i] > 0) {
      let j = i - 2;
      while (bits[j] === 0) j--;
      bits[i] -= 2;
      bits[i - 1] += 1;
      bits[j + 1] += 2;
      bits[j] -= 1;
    }
  }
  let longest = 1;
  for (let i = 16; i >= 1; i--) {
    if (bits[i] > 0) {
      longest = i;
      break;
    }
  }
  bits[longest] -= 1;
  const symbols: number[] = [];
  for (let len = 1; len < 258; len++) for (let s = 0; s < 256; s++) if (size[s] === len) symbols.push(s);
  return { counts: Uint8Array.from(bits.subarray(1, 17)), symbols: Uint8Array.from(symbols) };
}

/** JpegHuffman::lookahead: (length << 8 | symbol) for every 9-bit prefix that starts with a code of at most 9 bits, else 0. */
function lookahead(t: JpegHuffman): Uint16Array | undefined {
  const fast = new Uint16Array(512);
  let code = 0;
  let k = 0;
  for (let len = 1; len <= 9; len++) {
    for (let n = 0; n < t.counts[len - 1] && k < t.symbols.length; n++, k++) {
      const span = 1 << (9 - len);
      if ((code + 1) * span > 512) return undefined;
      fast.fill((len << 8) | t.symbols[k], code * span, (code + 1) * span);
      code++;
    }
    code <<= 1;
  }
  return fast;
}

/** JpegHuffman::codes: (length << 16 | code) per symbol. */
function huffmanCodes(t: JpegHuffman): Uint32Array {
  const codes = new Uint32Array(256);
  let code = 0;
  let k = 0;
  for (let len = 1; len <= 16; len++) {
    for (let n = 0; n < t.counts[len - 1] && k < t.symbols.length; n++, k++) codes[t.symbols[k]] = (len << 16) | code++;
    code = (code << 1) & 0xffff;
  }
  return codes;
}

/**
 * output.rs JpegBitReader over entropy-coded bytes: 0xFF00 unstuffed, and reading stops for good at
 * any other 0xFF; past that only zero padding follows, which no symbol may consume.
 */
class JpegBitReader {
  data: Uint8Array;
  /** Bits of real data before the padding. */
  realBits: number;
  pos = 0;
  constructor(entropy: Uint8Array) {
    const data = new Uint8Array(entropy.length);
    let n = 0;
    for (let i = 0; i < entropy.length;) {
      const b = entropy[i];
      if (b !== 0xff) {
        data[n++] = b;
        i++;
      } else if (i + 1 < entropy.length && entropy[i + 1] === 0) {
        data[n++] = 0xff;
        i += 2;
      } else break;
    }
    this.data = data;
    this.realBits = n * 8;
  }
  /** n (at most 16) bits at bit position p, zeros past the data. */
  private bitsAt(p: number, n: number): number {
    const i = p >> 3;
    const d = this.data;
    const window = ((i < d.length ? d[i] : 0) << 16) | ((i + 1 < d.length ? d[i + 1] : 0) << 8) | (i + 2 < d.length ? d[i + 2] : 0);
    return (window >>> (24 - (p & 7) - n)) & ((1 << n) - 1);
  }
  /** JpegBitReader::decode: symbol << 16 | extra bits, or -1 where Rust returns None. */
  decode(t: JpegHuffman, fast: Uint16Array, ac: boolean): number {
    const peek = this.bitsAt(this.pos, 16);
    let len = 0;
    let symbol = 0;
    const f = fast[peek >> 7];
    if (f >> 8 >= 1) {
      len = f >> 8;
      symbol = f & 255;
    } else {
      let first = 0;
      let index = 0;
      for (let l = 1; l <= 16 && len === 0; l++) {
        const count = t.counts[l - 1];
        const code = peek >> (16 - l);
        if (code < first + count) {
          if (index + code - first >= t.symbols.length) return -1;
          len = l;
          symbol = t.symbols[index + code - first];
        }
        index += count;
        first = (first + count) << 1;
      }
      if (len === 0) return -1;
    }
    const extra = ac ? symbol & 15 : symbol;
    if (extra > 16 || this.pos + len + extra > this.realBits) return -1;
    const value = extra === 0 ? 0 : this.bitsAt(this.pos + len, extra);
    this.pos += len + extra;
    return (symbol << 16) | value;
  }
}

/** output.rs JpegBitWriter: big-endian bits, 0xFF stuffed, the last byte padded with ones. */
class JpegBitWriter {
  out: Bytes;
  acc = 0;
  len = 0;
  constructor(out: Bytes) {
    this.out = out;
  }
  /** Up to 32 bits; at most 7 stay pending between calls, so 24 more fit an int32. */
  put(bits: number, n: number): void {
    if (n > 24) {
      this.put(bits >>> 16, n - 16);
      bits &= 0xffff;
      n = 16;
    }
    let acc = (this.acc << n) | bits;
    let len = this.len + n;
    const out = this.out;
    out.reserve(8);
    const buf = out.buf;
    let o = out.len;
    while (len >= 8) {
      len -= 8;
      const byte = (acc >>> len) & 255;
      buf[o++] = byte;
      if (byte === 0xff) buf[o++] = 0;
    }
    out.len = o;
    this.acc = acc & ((1 << len) - 1);
    this.len = len;
  }
  finish(): void {
    const pad = (8 - (this.len % 8)) % 8;
    this.put((1 << pad) - 1, pad);
  }
}

/**
 * output.rs jpeg_with_optimal_huffman: rewrite a baseline JPEG from the encoder with Huffman tables
 * fitted to its own symbols, as one grayscale component when every chroma block is empty. The
 * quantized coefficients are untouched. Undefined for streams it does not handle or when the
 * rewrite is not smaller.
 */
export function jpegWithOptimalHuffman(jpeg: Uint8Array): Uint8Array | undefined {
  const len = jpeg.length;
  if (len < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8 || jpeg[len - 2] !== 0xff || jpeg[len - 1] !== 0xd9) return undefined;
  const kept: [number, Uint8Array][] = [];
  const tables: (JpegHuffman | undefined)[] = Array.from({ length: 8 }, () => undefined);
  let sof: Uint8Array | undefined;
  let components: [number, number][] = [];
  const scan: [number, number, number][] = [];
  let at = 2;
  for (;;) {
    if (at + 4 > len || jpeg[at] !== 0xff) return undefined;
    const marker = jpeg[at + 1];
    const end = at + 2 + ((jpeg[at + 2] << 8) | jpeg[at + 3]);
    if (end < at + 4 || end > len) return undefined;
    const payload = jpeg.subarray(at + 4, end);
    at = end;
    if (marker === 0xc4) {
      for (let p = 0; p < payload.length;) {
        if (p + 17 > payload.length) return undefined;
        const counts = payload.slice(p + 1, p + 17);
        let n = 0;
        for (const c of counts) n += c;
        if (p + 17 + n > payload.length) return undefined;
        const cls = payload[p] >> 4;
        const slot = (payload[p] & 15) * 2 + cls;
        if (cls >= 2 || slot >= 8) return undefined;
        tables[slot] = { counts, symbols: payload.slice(p + 17, p + 17 + n) };
        p += 17 + n;
      }
    } else if (marker === 0xc0) {
      if (payload.length < 6 || payload[0] !== 8) return undefined;
      const n = payload[5];
      components = [];
      for (let p = 6; p + 3 <= payload.length; p += 3) {
        if (payload[p + 1] !== 0x11) return undefined;
        components.push([payload[p], payload[p + 2]]);
      }
      if ((n !== 1 && n !== 3) || components.length !== n) return undefined;
      sof = payload;
    } else if (marker === 0xda) {
      if (!sof || payload.length < 1) return undefined;
      const n = payload[0];
      const rest = payload.subarray(1);
      if (n !== components.length || rest.length !== n * 2 + 3 || rest[n * 2] !== 0 || rest[n * 2 + 1] !== 63 || rest[n * 2 + 2] !== 0)
        return undefined;
      for (let i = 0; i < n; i++) {
        const component = components.findIndex((c) => c[0] === rest[i * 2]);
        const dc = rest[i * 2 + 1] >> 4;
        const ac = rest[i * 2 + 1] & 15;
        if (component < 0 || dc >= 4 || ac >= 4) return undefined;
        scan.push([component, dc * 2, ac * 2 + 1]);
      }
      break;
    } else if (marker === 0xdb || (marker >= 0xe0 && marker <= 0xef) || marker === 0xfe) kept.push([marker, payload]);
    else return undefined;
  }
  const frame = sof!;
  const width = (frame[3] << 8) | frame[4];
  const height = (frame[1] << 8) | frame[2];
  const reader = new JpegBitReader(jpeg.subarray(at, len - 2));
  // A table whose short codes overflow 9 bits would panic in lookahead; this encoder never writes one.
  const fast: (Uint16Array | undefined)[] = tables.map((t) => (t ? lookahead(t) : new Uint16Array(512)));
  if (fast.some((f) => !f)) return undefined;
  const blocks = Math.ceil(width / 8) * Math.ceil(height / 8);
  // Tokens as parallel arrays: component << 4 | table slot, symbol, extra bits.
  let cap = 4096;
  let slots = new Uint8Array(cap);
  let syms = new Uint8Array(cap);
  let extras = new Uint16Array(cap);
  let count = 0;
  let chromaZero = scan.length === 3;
  for (let blk = 0; blk < blocks; blk++) {
    if (count + 64 * scan.length > cap) {
      cap = Math.max(cap * 2, count + 64 * scan.length);
      const s = new Uint8Array(cap);
      s.set(slots.subarray(0, count));
      slots = s;
      const y = new Uint8Array(cap);
      y.set(syms.subarray(0, count));
      syms = y;
      const e = new Uint16Array(cap);
      e.set(extras.subarray(0, count));
      extras = e;
    }
    for (let i = 0; i < scan.length; i++) {
      const dc = scan[i][1];
      const ac = scan[i][2];
      const dcTable = tables[dc];
      const acTable = tables[ac];
      if (!dcTable || !acTable) return undefined;
      const first = count;
      const d = reader.decode(dcTable, fast[dc]!, false);
      if (d < 0 || d >>> 16 > 11) return undefined;
      slots[count] = (i << 4) | dc;
      syms[count] = d >>> 16;
      extras[count++] = d & 0xffff;
      const acFast = fast[ac]!;
      const acSlot = (i << 4) | ac;
      let k = 1;
      while (k < 64) {
        const t = reader.decode(acTable, acFast, true);
        if (t < 0) return undefined;
        const symbol = t >>> 16;
        slots[count] = acSlot;
        syms[count] = symbol;
        extras[count++] = t & 0xffff;
        const run = symbol >> 4;
        if ((symbol & 15) !== 0) k += run + 1;
        else if (run === 0) break;
        else if (run === 15) k += 16;
        else return undefined;
      }
      if (k > 64) return undefined;
      if (chromaZero && i !== 0) for (let t = first; t < count && chromaZero; t++) chromaZero = syms[t] === 0;
    }
  }
  const gray = chromaZero;
  const luma = scan[0];
  const freq = new Uint32Array(8 * 256);
  for (let t = 0; t < count; t++) if (!gray || slots[t] < 16) freq[((slots[t] & 15) << 8) | syms[t]]++;
  const dht: number[] = [];
  const codes = new Uint32Array(8 * 256);
  for (let t = 0; t < 8; t++) {
    const counts = freq.subarray(t << 8, (t + 1) << 8);
    if (counts.every((f) => f === 0)) continue;
    const table = optimalHuffman(counts);
    dht.push(((t & 1) << 4) | (t >> 1), ...table.counts, ...table.symbols);
    codes.set(huffmanCodes(table), t << 8);
  }
  const out = new Bytes(len + 64);
  out.append([0xff, 0xd8]);
  const [lumaId, lumaTq] = components[luma[0]];
  for (const [marker, payload] of kept) {
    const unusedTable = marker === 0xdb && payload.length === 65 && payload[0] !== lumaTq;
    if (!(gray && unusedTable)) out.segment(marker, payload);
  }
  out.segment(0xc0, gray ? [...frame.subarray(0, 5), 1, lumaId, 0x11, lumaTq] : frame);
  out.segment(0xc4, dht);
  if (gray) out.segment(0xda, [1, lumaId, ((luma[1] >> 1) << 4) | (luma[2] >> 1), 0, 63, 0]);
  else {
    const sos = [scan.length];
    for (const [component, dc, ac] of scan) sos.push(components[component][0], ((dc >> 1) << 4) | (ac >> 1));
    sos.push(0, 63, 0);
    out.segment(0xda, sos);
  }
  const writer = new JpegBitWriter(out);
  for (let t = 0; t < count; t++) {
    const slot = slots[t];
    if (gray && slot >= 16) continue;
    const symbol = syms[t];
    const code = codes[((slot & 15) << 8) | symbol];
    const extraLength = (slot & 1) === 0 ? symbol : symbol & 15;
    writer.put(((code & 0xffff) << extraLength) | extras[t], (code >>> 16) + extraLength);
  }
  writer.finish();
  out.append([0xff, 0xd9]);
  return out.len < len ? out.bytes() : undefined;
}
