/**
 * JPEG decode to RGBA8, bit-exact with dith v0.8.1: image 0.25.10 drives zune-jpeg 0.5.15 with
 * strict mode off and no size limits, asks for RGB (or Luma for one-component files), and
 * into_rgba8 adds opaque alpha. This ports zune-jpeg's scalar path: baseline and progressive
 * Huffman, restart intervals, the integer IDCTs (8x8, 4x4, DC-only), its upsamplers (horizontal,
 * vertical, both, generic) and the 14-bit YCbCr, CMYK and YCCK conversions. zune's AVX2 path gives
 * the same bytes as its scalar path on every oracle fixture (and on 2,300 synthetic, multi-scan and
 * corrupted files), so the scalar path is the reference.
 *
 * The structure follows zune on purpose (its 64-bit bit buffer, marker handling, how rows carry
 * between MCU rows), so corrupt and truncated files decode the way dith decodes them.
 */

import { DithError } from "../errors.ts";
import type { Image } from "../types.ts";
import { STD_CHROMA_AC, STD_CHROMA_DC, STD_LUMA_AC, STD_LUMA_DC, UNZIGZAG, type HuffmanSpec } from "./jpeg-tables.ts";

class JpegError extends Error {}

function fail(reason: string): never {
  throw new JpegError(reason);
}

function bad(reason: string): never {
  throw new DithError(
    "INVALID_ARGUMENT",
    `invalid argument 'input': not a valid JPEG (${reason})`,
    "Pass PNG, JPEG, GIF or WebP bytes, or RGBA pixels.",
  );
}

/** zune-core ColorSpace; MultiBand keeps its band count in Decoder.bands. */
const YCBCR = 0;
const RGB = 1;
const LUMA = 2;
const CMYK = 3;
const YCCK = 4;
const MULTIBAND = 5;

/** SampleRatios. */
const SR_NONE = 0;
const SR_H = 1;
const SR_V = 2;
const SR_HV = 3;
const SR_GENERIC = 4;

const NO_MARKER = -1;
const SOS = 0xda;
const EOI = 0xd9;
const LOOKAHEAD = 9;

/** Marker::from_u8 names these; every other byte is UNKNOWN. */
function knownMarker(m: number): boolean {
  return (
    m === 0xfe ||
    m === 0xc0 ||
    m === 0xc1 ||
    m === 0xc2 ||
    m === 0xc4 ||
    m === 0xcc ||
    (m >= 0xd0 && m <= 0xdd) ||
    m === 0xe0 ||
    m === 0xe1 ||
    m === 0xe2 ||
    m === 0xed ||
    m === 0xee
  );
}

function isRst(m: number): boolean {
  return m >= 0xd0 && m <= 0xd7;
}

/** zune-core's ZReader over a ZCursor as the std build reads it: read_u8 gives 0 at the end without moving. */
class Reader {
  data: Uint8Array;
  pos = 0;
  len: number;
  constructor(data: Uint8Array) {
    this.data = data;
    this.len = data.length;
  }
  u8(): number {
    return this.pos < this.len ? this.data[this.pos++] : 0;
  }
  u8Err(): number {
    if (this.pos >= this.len) fail("unexpected end of data");
    return this.data[this.pos++];
  }
  u16Err(): number {
    if (this.pos + 2 > this.len) fail("unexpected end of data");
    const v = (this.data[this.pos] << 8) | this.data[this.pos + 1];
    this.pos += 2;
    return v;
  }
  /** get_u16_be: whatever bytes are left, zero-filled. */
  u16(): number {
    const hi = this.u8();
    return (hi << 8) | this.u8();
  }
  eof(): boolean {
    return this.pos >= this.len;
  }
  /** peek_at(0, prefix.len()) == prefix; an error when fewer bytes are left. */
  startsWith(prefix: string): boolean {
    if (this.pos + prefix.length > this.len) fail("unexpected end of data");
    for (let i = 0; i < prefix.length; i++) if (this.data[this.pos + i] !== prefix.charCodeAt(i)) return false;
    return true;
  }
}

class HuffmanTable {
  maxcode: Int32Array = new Int32Array(18);
  offset: Int32Array = new Int32Array(18);
  lookup: Int32Array = new Int32Array(1 << LOOKAHEAD).fill((LOOKAHEAD + 1) << LOOKAHEAD);
  acLookup: Int16Array = new Int16Array(0);
  values: Uint8Array;

  /** HuffmanTable::new and make_derived_table; bits[l] counts the codes of length l (1..16). */
  constructor(bits: Uint8Array, values: Uint8Array, isDc: boolean) {
    this.values = values;
    const huffSize = new Uint8Array(257);
    const huffCode = new Int32Array(257);
    let p = 0;
    for (let l = 1; l <= 16; l++) for (let i = bits[l]; i !== 0; i--) huffSize[p++] = l;
    const numSymbols = p;
    let code = 0;
    let si = huffSize[0];
    p = 0;
    while (huffSize[p] !== 0) {
      while (huffSize[p] === si) {
        huffCode[p++] = code++;
      }
      this.maxcode[si] = code << (16 - si);
      if (code >= 1 << si) fail("Bad Huffman Table");
      code <<= 1;
      si++;
    }
    p = 0;
    for (let l = 0; l <= 16; l++) {
      if (bits[l] === 0) this.maxcode[l] = -1;
      else {
        this.offset[l] = p - huffCode[p];
        p += bits[l];
      }
    }
    this.offset[17] = 0;
    this.maxcode[17] = 0xfffff;
    p = 0;
    for (let l = 1; l <= LOOKAHEAD; l++) {
      for (let n = 1; n <= bits[l]; n++, p++) {
        const look = huffCode[p] << (LOOKAHEAD - l);
        this.lookup.fill((l << LOOKAHEAD) | values[p], look, look + (1 << (LOOKAHEAD - l)));
      }
    }
    if (isDc) {
      for (let i = 0; i < numSymbols; i++) if (values[i] > 15) fail("Bad Huffman Table");
      return;
    }
    const fast = new Int16Array(1 << LOOKAHEAD).fill(255);
    for (let i = 0; i < numSymbols; i++) {
      const s = huffSize[i];
      if (s <= LOOKAHEAD) {
        const c = huffCode[i] << (LOOKAHEAD - s);
        fast.fill(i, c, c + (1 << (LOOKAHEAD - s)));
      }
    }
    const fastAc = new Int16Array(1 << LOOKAHEAD);
    for (let i = 0; i < 1 << LOOKAHEAD; i++) {
      const fastV = fast[i];
      if (fastV >= 255) continue;
      const rs = values[fastV];
      const run = (rs >> 4) & 15;
      const magBits = rs & 15;
      const len = huffSize[fastV];
      if (magBits === 0 || len + magBits > LOOKAHEAD) continue;
      let k = ((i << len) & ((1 << LOOKAHEAD) - 1)) >> (LOOKAHEAD - magBits);
      if (k < 1 << (magBits - 1)) k += (-1 << magBits) + 1;
      if (k >= -128 && k <= 127) fastAc[i] = (k << 8) + (run << 4) + (len + magBits);
    }
    this.acLookup = fastAc;
  }
}

/** HUFF_EXTEND. */
function huffExtend(x: number, s: number): number {
  return x + (((x - (1 << (s - 1))) >> 31) & ((-1 << s) + 1));
}

/**
 * zune's BitStream. Its u64 buffer and top-aligned u64 copy are kept as 32-bit halves so every
 * shift, the get_bits rotation and the u8 bits_left wrap exactly as in Rust.
 */
class BitStream {
  bufHi = 0;
  bufLo = 0;
  aHi = 0;
  aLo = 0;
  bitsLeft = 0;
  marker = NO_MARKER;
  successiveLowMask = 1;
  specStart = 0;
  specEnd = 0;
  eobRun = 0;
  overreadBy = 0;
  seenEoi = false;

  /** aligned_buffer = buffer << (64 - bits_left), the shift wrapping as in a release build. */
  private align(): void {
    const sh = (64 - this.bitsLeft) & 63;
    if (sh === 0) {
      this.aHi = this.bufHi;
      this.aLo = this.bufLo;
    } else if (sh < 32) {
      this.aHi = (this.bufHi << sh) | (this.bufLo >>> (32 - sh));
      this.aLo = this.bufLo << sh;
    } else {
      this.aHi = this.bufLo << (sh - 32);
      this.aLo = 0;
    }
  }

  /** One step of the refill! macro: a byte, 0xFF00 unstuffing, and a stop at any marker (returns false). */
  private refillByte(rd: Reader): boolean {
    const byte = rd.u8();
    if (rd.eof()) this.overreadBy++;
    this.bufHi = (this.bufHi << 8) | (this.bufLo >>> 24);
    this.bufLo = (this.bufLo << 8) | byte;
    this.bitsLeft += 8;
    if (byte !== 0xff) return true;
    let next = rd.u8();
    if (next === 0) return true;
    while (next === 0xff) next = rd.u8();
    if (next === 0) return true;
    this.bufLo = (this.bufLo >>> 8) | (this.bufHi << 24);
    this.bufHi >>>= 8;
    this.bitsLeft -= 8;
    if (this.bitsLeft !== 0) this.align();
    this.marker = next;
    if (!knownMarker(next)) fail("Unknown marker in bit stream");
    if (next === EOI) {
      this.bufHi = (this.bufHi << 8) | (this.bufLo >>> 24);
      this.bufLo <<= 8;
      this.bitsLeft += 8;
      this.align();
    }
    return false;
  }

  refill(rd: Reader): void {
    if (this.bitsLeft >= 32) return;
    if (this.marker !== NO_MARKER || this.seenEoi) {
      this.bufHi = this.bufLo;
      this.bufLo = 0;
      this.bitsLeft += 32;
      this.align();
      return;
    }
    if (this.overreadBy > 0) {
      if (this.bitsLeft === 0) fail("No more bytes left in stream");
      return;
    }
    const d = rd.data;
    const p = rd.pos;
    if (p + 4 <= rd.len) {
      const b0 = d[p];
      const b1 = d[p + 1];
      const b2 = d[p + 2];
      const b3 = d[p + 3];
      if (b0 !== 0xff && b1 !== 0xff && b2 !== 0xff && b3 !== 0xff) {
        rd.pos = p + 4;
        this.bitsLeft += 32;
        this.bufHi = this.bufLo;
        this.bufLo = (b0 << 24) | (b1 << 16) | (b2 << 8) | b3;
        this.align();
        return;
      }
    }
    if (this.refillByte(rd) && this.refillByte(rd) && this.refillByte(rd) && this.refillByte(rd)) this.align();
  }

  dropBits(n: number): void {
    this.bitsLeft = this.bitsLeft > n ? this.bitsLeft - n : 0;
    if (n === 0) return;
    this.aHi = (this.aHi << n) | (this.aLo >>> (32 - n));
    this.aLo <<= n;
  }

  /** get_bits: rotate the aligned buffer left by n and return the n bits that wrapped around. */
  getBits(n: number): number {
    this.bitsLeft = (this.bitsLeft - n) & 255;
    if (n === 0) return 0;
    const hi = this.aHi;
    this.aHi = (hi << n) | (this.aLo >>> (32 - n));
    this.aLo = (this.aLo << n) | (hi >>> (32 - n));
    return hi >>> (32 - n);
  }

  getBit(): number {
    const k = this.aHi >>> 31;
    this.dropBits(1);
    return k;
  }

  /** decode_huff!: finish a lookahead entry (length << 9 | symbol) and consume its bits. */
  decodeHuff(entry: number, table: HuffmanTable): number {
    let codeLength = entry >> LOOKAHEAD;
    let symbol = entry & ((1 << LOOKAHEAD) - 1);
    if (codeLength > LOOKAHEAD) {
      symbol = this.aHi >>> 16;
      const maxcode = table.maxcode;
      while (codeLength < 17 && symbol >= maxcode[codeLength]) codeLength++;
      if (codeLength === 17) fail(`Bad Huffman Code 0x${symbol.toString(16).toUpperCase()}, corrupt JPEG`);
      symbol >>= 16 - codeLength;
      symbol = table.values[(symbol + table.offset[codeLength]) & 0xff];
    }
    if (codeLength > this.bitsLeft) fail(`Code length ${codeLength}  more than bits left ${this.bitsLeft}`);
    this.dropBits(codeLength);
    return symbol;
  }

  decodeDc(rd: Reader, table: HuffmanTable, comp: Component): void {
    if (this.bitsLeft < 32) this.refill(rd);
    let symbol = this.decodeHuff(table.lookup[this.aHi >>> 23], table);
    if (symbol !== 0) symbol = huffExtend(this.getBits(symbol), symbol);
    comp.dcPred = (comp.dcPred + symbol) | 0;
  }

  /**
   * decode_mcu_block: a dequantized block in natural order; returns the zigzag position it stopped
   * at. The hot loop keeps the aligned buffer and bits_left in locals and syncs them around refill.
   */
  decodeMcuBlock(rd: Reader, dc: HuffmanTable, ac: HuffmanTable, qt: Int32Array, block: Int32Array, comp: Component): number {
    if (this.bitsLeft < 1 && this.marker !== NO_MARKER) fail("No more bytes left in stream before marker");
    this.decodeDc(rd, dc, comp);
    block[0] = Math.imul(comp.dcPred, qt[0]);
    const acLookup = ac.acLookup;
    const lookup = ac.lookup;
    let aHi = this.aHi;
    let aLo = this.aLo;
    let bitsLeft = this.bitsLeft;
    let pos = 1;
    while (pos < 64) {
      if (bitsLeft < 32) {
        this.aHi = aHi;
        this.aLo = aLo;
        this.bitsLeft = bitsLeft;
        this.refill(rd);
        aHi = this.aHi;
        aLo = this.aLo;
        bitsLeft = this.bitsLeft;
      }
      const peek = aHi >>> 23;
      const fastAc = acLookup[peek];
      if (fastAc !== 0) {
        pos += (fastAc >> 4) & 15;
        const t = UNZIGZAG[pos < 63 ? pos : 63];
        block[t] = Math.imul(fastAc >> 8, qt[t]);
        const n = fastAc & 15;
        bitsLeft = bitsLeft > n ? bitsLeft - n : 0;
        aHi = (aHi << n) | (aLo >>> (32 - n));
        aLo <<= n;
        pos++;
        continue;
      }
      const entry = lookup[peek];
      let codeLength = entry >> LOOKAHEAD;
      let symbol = entry & ((1 << LOOKAHEAD) - 1);
      if (codeLength > LOOKAHEAD) {
        symbol = aHi >>> 16;
        const maxcode = ac.maxcode;
        while (codeLength < 17 && symbol >= maxcode[codeLength]) codeLength++;
        if (codeLength === 17) fail("Bad Huffman Code 0x" + symbol.toString(16).toUpperCase() + ", corrupt JPEG");
        symbol = ac.values[((symbol >> (16 - codeLength)) + ac.offset[codeLength]) & 0xff];
      }
      if (codeLength > bitsLeft) fail("Code length " + codeLength + "  more than bits left " + bitsLeft);
      bitsLeft -= codeLength;
      aHi = (aHi << codeLength) | (aLo >>> (32 - codeLength));
      aLo <<= codeLength;
      const r = symbol >> 4;
      const s = symbol & 15;
      if (s !== 0) {
        pos += r;
        bitsLeft = (bitsLeft - s) & 255;
        const hi = aHi;
        aHi = (hi << s) | (aLo >>> (32 - s));
        aLo = (aLo << s) | (hi >>> (32 - s));
        const t = UNZIGZAG[pos & 63];
        block[t] = Math.imul(huffExtend(hi >>> (32 - s), s), qt[t]);
        pos++;
      } else if (r !== 15) {
        this.aHi = aHi;
        this.aLo = aLo;
        this.bitsLeft = bitsLeft;
        return pos;
      } else pos += 16;
    }
    this.aHi = aHi;
    this.aLo = aLo;
    this.bitsLeft = bitsLeft;
    return 64;
  }

  /** discard_mcu_block: walk a block of a component the output does not need. */
  discardMcuBlock(rd: Reader, dc: HuffmanTable, ac: HuffmanTable): void {
    if (this.bitsLeft < 32) this.refill(rd);
    const dcSymbol = this.decodeHuff(dc.lookup[this.aHi >>> 23], dc);
    if (dcSymbol !== 0) this.getBits(dcSymbol);
    const acLookup = ac.acLookup;
    let pos = 1;
    while (pos < 64) {
      this.refill(rd);
      const peek = this.aHi >>> 23;
      const fastAc = acLookup[peek];
      if (fastAc !== 0) {
        pos += ((fastAc >> 4) & 15) + 1;
        this.dropBits(fastAc & 15);
        continue;
      }
      let symbol = this.decodeHuff(ac.lookup[peek], ac);
      const r = symbol >> 4;
      symbol &= 15;
      if (symbol !== 0) {
        this.getBits(symbol);
        pos += r + 1;
      } else if (r !== 15) return;
      else pos += 16;
    }
  }

  decodeProgDcFirst(rd: Reader, table: HuffmanTable, block: Int16Array, at: number, comp: Component): void {
    this.decodeDc(rd, table, comp);
    block[at] = Math.imul(comp.dcPred, this.successiveLowMask);
  }

  decodeProgDcRefine(rd: Reader, block: Int16Array, at: number): void {
    if (this.bitsLeft < 1) {
      this.refill(rd);
      if (this.bitsLeft < 1) fail("Marker found where not expected in refine bit");
    }
    if (this.getBit() === 1) block[at] += this.successiveLowMask;
  }

  decodeMcuAcFirst(rd: Reader, table: HuffmanTable, block: Int16Array, at: number): void {
    const fastAc = table.acLookup;
    const bit = this.successiveLowMask;
    let k = this.specStart;
    for (;;) {
      this.refill(rd);
      const peek = this.aHi >>> 23;
      const fac = fastAc[peek];
      if (fac !== 0) {
        k += (fac >> 4) & 15;
        block[at + UNZIGZAG[k < 63 ? k : 63]] = Math.imul(fac >> 8, bit);
        this.dropBits(fac & 15);
        k++;
      } else {
        let symbol = this.decodeHuff(table.lookup[peek], table);
        const r = symbol >> 4;
        symbol &= 15;
        if (symbol !== 0) {
          k += r;
          block[at + UNZIGZAG[k & 63]] = Math.imul(huffExtend(this.getBits(symbol), symbol), bit);
          k++;
        } else if (r !== 15) {
          this.eobRun = (1 << r) + this.getBits(r) - 1;
          break;
        } else k += 16;
      }
      if (k > this.specEnd) break;
    }
  }

  /** decode_mcu_ac_refine: a successive-approximation AC pass; the aligned buffer stays in locals between refills. */
  decodeMcuAcRefine(rd: Reader, table: HuffmanTable, block: Int16Array, at: number): void {
    const bit = this.successiveLowMask;
    const specEnd = this.specEnd;
    let k = this.specStart;
    let aHi = this.aHi;
    let aLo = this.aLo;
    let bitsLeft = this.bitsLeft;
    if (this.eobRun === 0) {
      for (;;) {
        if (bitsLeft < 32) {
          this.aHi = aHi;
          this.aLo = aLo;
          this.bitsLeft = bitsLeft;
          this.refill(rd);
          aHi = this.aHi;
          aLo = this.aLo;
          bitsLeft = this.bitsLeft;
        }
        const entry = table.lookup[aHi >>> 23];
        let codeLength = entry >> LOOKAHEAD;
        let symbol = entry & ((1 << LOOKAHEAD) - 1);
        if (codeLength > LOOKAHEAD) {
          symbol = aHi >>> 16;
          const maxcode = table.maxcode;
          while (codeLength < 17 && symbol >= maxcode[codeLength]) codeLength++;
          if (codeLength === 17) fail("Bad Huffman Code 0x" + symbol.toString(16).toUpperCase() + ", corrupt JPEG");
          symbol = table.values[((symbol >> (16 - codeLength)) + table.offset[codeLength]) & 0xff];
        }
        if (codeLength > bitsLeft) fail("Code length " + codeLength + "  more than bits left " + bitsLeft);
        bitsLeft -= codeLength;
        aHi = (aHi << codeLength) | (aLo >>> (32 - codeLength));
        aLo <<= codeLength;
        let r = symbol >> 4;
        symbol &= 15;
        if (symbol === 0) {
          if (r !== 15) {
            bitsLeft = (bitsLeft - r) & 255;
            let extra = 0;
            if (r !== 0) {
              const hi = aHi;
              aHi = (hi << r) | (aLo >>> (32 - r));
              aLo = (aLo << r) | (hi >>> (32 - r));
              extra = hi >>> (32 - r);
            }
            this.eobRun = (1 << r) + extra;
            break;
          }
        } else {
          symbol = aHi >>> 31 === 1 ? bit : -bit;
          bitsLeft = bitsLeft > 1 ? bitsLeft - 1 : 0;
          aHi = (aHi << 1) | (aLo >>> 31);
          aLo <<= 1;
        }
        if (k <= specEnd) {
          for (;;) {
            const c = at + UNZIGZAG[k & 63];
            const coefficient = block[c];
            if (coefficient !== 0) {
              if (bitsLeft < 1) {
                this.aHi = aHi;
                this.aLo = aLo;
                this.bitsLeft = bitsLeft;
                this.refill(rd);
                aHi = this.aHi;
                aLo = this.aLo;
                bitsLeft = this.bitsLeft;
                if (bitsLeft < 1 && this.marker !== NO_MARKER) fail("Marker found where not expected in refine bit");
              }
              const one = aHi >>> 31;
              bitsLeft = bitsLeft > 1 ? bitsLeft - 1 : 0;
              aHi = (aHi << 1) | (aLo >>> 31);
              aLo <<= 1;
              if (one === 1 && (coefficient & bit) === 0) block[c] = coefficient > 0 ? coefficient + bit : coefficient - bit;
            } else if (--r < 0) break;
            if (k === specEnd) break;
            k++;
          }
        }
        if (symbol !== 0) block[at + UNZIGZAG[k & 63]] = symbol;
        k++;
        if (k > specEnd) break;
      }
    }
    if (this.eobRun > 0) {
      let nonZero = false;
      for (let i = 1; i < 64 && !nonZero; i++) nonZero = block[at + i] !== 0;
      if (nonZero) {
        this.aHi = aHi;
        this.aLo = aLo;
        this.bitsLeft = bitsLeft;
        this.refill(rd);
        aHi = this.aHi;
        aLo = this.aLo;
        bitsLeft = this.bitsLeft;
        for (; k <= specEnd; k++) {
          const c = at + UNZIGZAG[k & 63];
          const coefficient = block[c];
          if (coefficient !== 0) {
            const one = aHi >>> 31;
            bitsLeft = bitsLeft > 1 ? bitsLeft - 1 : 0;
            aHi = (aHi << 1) | (aLo >>> 31);
            aLo <<= 1;
            if (one === 1 && (coefficient & bit) === 0) block[c] = coefficient >= 0 ? coefficient + bit : coefficient - bit;
          }
          if (bitsLeft < 1) {
            this.aHi = aHi;
            this.aLo = aLo;
            this.bitsLeft = bitsLeft;
            this.refill(rd);
            aHi = this.aHi;
            aLo = this.aLo;
            bitsLeft = this.bitsLeft;
          }
        }
      }
      this.eobRun -= 1;
    }
    this.aHi = aHi;
    this.aLo = aLo;
    this.bitsLeft = bitsLeft;
  }

  /** update_progressive_params. */
  setScan(al: number, specStart: number, specEnd: number): void {
    this.successiveLowMask = ((1 << al) << 16) >> 16;
    this.specStart = specStart;
    this.specEnd = specEnd;
  }

  reset(): void {
    this.bitsLeft = 0;
    this.marker = NO_MARKER;
    this.bufHi = 0;
    this.bufLo = 0;
    this.aHi = 0;
    this.aLo = 0;
    this.eobRun = 0;
  }
}

const SCALE_BITS = 512 + 65536 + (128 << 17);
/** f2f(1.175875602): (x as f32 * 4096.0 + 0.5) as i32. */
const F2F_1_175875602 = Math.trunc(Math.fround(Math.fround(Math.fround(1.175875602) * 4096) + 0.5));

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

/** idct_int_1x1: only the DC coefficient is set. */
function idct1x1(inv: Int32Array, out: Int16Array, pos: number, stride: number): void {
  const c = clampByte(((((inv[0] + 4) | 0) + 1024) | 0) >> 3);
  for (let r = 0; r < 8; r++, pos += stride) out.fill(c, pos, pos + 8);
}

/** idct_int: the scalar integer IDCT with wrapping i32 arithmetic; output rows are stride apart. */
function idctInt(inv: Int32Array, out: Int16Array, pos: number, stride: number): void {
  let dcOnly = true;
  for (let i = 1; i < 64 && dcOnly; i++) dcOnly = inv[i] === 0;
  if (dcOnly) return idct1x1(inv, out, pos, stride);
  for (let ptr = 0; ptr < 8; ptr++) {
    if ((inv[ptr + 8] | inv[ptr + 16] | inv[ptr + 24] | inv[ptr + 32] | inv[ptr + 40] | inv[ptr + 48] | inv[ptr + 56]) === 0) {
      // A column with only its DC term: every odd and even product below is zero, so all eight
      // outputs are the same (x0 + 0) >> 10.
      const dc = (((inv[ptr] << 12) | 0) + 512) >> 10;
      for (let k = ptr; k < 64; k += 8) inv[k] = dc;
      continue;
    }
    let p2 = inv[ptr + 16];
    let p3 = inv[ptr + 48];
    let p1 = Math.imul(p2 + p3, 2217);
    let t2 = (p1 + Math.imul(p3, -7567)) | 0;
    let t3 = (p1 + Math.imul(p2, 3135)) | 0;
    p2 = inv[ptr];
    p3 = inv[ptr + 32];
    let t0 = ((p2 + p3) | 0) << 12;
    let t1 = ((p2 - p3) | 0) << 12;
    const x0 = (t0 + t3 + 512) | 0;
    const x3 = (t0 - t3 + 512) | 0;
    const x1 = (t1 + t2 + 512) | 0;
    const x2 = (t1 - t2 + 512) | 0;
    t0 = inv[ptr + 56];
    t1 = inv[ptr + 40];
    t2 = inv[ptr + 24];
    t3 = inv[ptr + 8];
    p3 = (t0 + t2) | 0;
    let p4 = (t1 + t3) | 0;
    p1 = (t0 + t3) | 0;
    p2 = (t1 + t2) | 0;
    const p5 = Math.imul(p3 + p4, 4816);
    t0 = Math.imul(t0, 1223);
    t1 = Math.imul(t1, 8410);
    t2 = Math.imul(t2, 12586);
    t3 = Math.imul(t3, 6149);
    p1 = (p5 + Math.imul(p1, -3685)) | 0;
    p2 = (p5 + Math.imul(p2, -10497)) | 0;
    p3 = Math.imul(p3, -8034);
    p4 = Math.imul(p4, -1597);
    t3 = (t3 + p1 + p4) | 0;
    t2 = (t2 + p2 + p3) | 0;
    t1 = (t1 + p2 + p4) | 0;
    t0 = (t0 + p1 + p3) | 0;
    inv[ptr] = (x0 + t3) >> 10;
    inv[ptr + 8] = (x1 + t2) >> 10;
    inv[ptr + 16] = (x2 + t1) >> 10;
    inv[ptr + 24] = (x3 + t0) >> 10;
    inv[ptr + 32] = (x3 - t0) >> 10;
    inv[ptr + 40] = (x2 - t1) >> 10;
    inv[ptr + 48] = (x1 - t2) >> 10;
    inv[ptr + 56] = (x0 - t3) >> 10;
  }
  for (let i = 0; i < 64; i += 8, pos += stride) {
    let p2 = inv[i + 2];
    let p3 = inv[i + 6];
    let p1 = Math.imul(p2 + p3, 2217);
    let t2 = (p1 + Math.imul(p3, -7567)) | 0;
    let t3 = (p1 + Math.imul(p2, 3135)) | 0;
    p2 = inv[i];
    p3 = inv[i + 4];
    let t0 = ((p2 + p3) | 0) << 12;
    let t1 = ((p2 - p3) | 0) << 12;
    const x0 = (t0 + t3 + SCALE_BITS) | 0;
    const x3 = (t0 - t3 + SCALE_BITS) | 0;
    const x1 = (t1 + t2 + SCALE_BITS) | 0;
    const x2 = (t1 - t2 + SCALE_BITS) | 0;
    t0 = inv[i + 7];
    t1 = inv[i + 5];
    t2 = inv[i + 3];
    t3 = inv[i + 1];
    p3 = (t0 + t2) | 0;
    let p4 = (t1 + t3) | 0;
    p1 = (t0 + t3) | 0;
    p2 = (t1 + t2) | 0;
    const p5 = Math.imul(p3 + p4, F2F_1_175875602);
    t0 = Math.imul(t0, 1223);
    t1 = Math.imul(t1, 8410);
    t2 = Math.imul(t2, 12586);
    t3 = Math.imul(t3, 6149);
    p1 = (p5 + Math.imul(p1, -3685)) | 0;
    p2 = (p5 + Math.imul(p2, -10497)) | 0;
    p3 = Math.imul(p3, -8034);
    p4 = Math.imul(p4, -1597);
    t3 = (t3 + p1 + p4) | 0;
    t2 = (t2 + p2 + p3) | 0;
    t1 = (t1 + p2 + p4) | 0;
    t0 = (t0 + p1 + p3) | 0;
    if (pos + 8 > out.length) continue;
    out[pos] = clampByte((x0 + t3) >> 17);
    out[pos + 1] = clampByte((x1 + t2) >> 17);
    out[pos + 2] = clampByte((x2 + t1) >> 17);
    out[pos + 3] = clampByte((x3 + t0) >> 17);
    out[pos + 4] = clampByte((x3 - t0) >> 17);
    out[pos + 5] = clampByte((x2 - t1) >> 17);
    out[pos + 6] = clampByte((x1 - t2) >> 17);
    out[pos + 7] = clampByte((x0 - t3) >> 17);
  }
}

/** idct4x4: only the top-left 4x4 coefficients are set; it clears the lower rows it used. */
function idct4x4(inv: Int32Array, out: Int16Array, pos: number, stride: number): void {
  for (let ptr = 0; ptr < 4; ptr++) {
    const i0 = ((inv[ptr] << 12) + 512) | 0;
    const i2 = inv[ptr + 16];
    let p1 = Math.imul(i2, 2217);
    const p3 = Math.imul(i2, 5352);
    const x0 = (i0 + p3) | 0;
    const x1 = (i0 + p1) | 0;
    const x2 = (i0 - p1) | 0;
    const x3 = (i0 - p3) | 0;
    const i4 = inv[ptr + 24];
    const i3 = inv[ptr + 8];
    const p5 = Math.imul(i4 + i3, 4816);
    p1 = (p5 + Math.imul(i3, -3685)) | 0;
    const p2 = (p5 + Math.imul(i4, -10497)) | 0;
    const t3 = (p5 + Math.imul(i3, 867)) | 0;
    const t2 = (p5 + Math.imul(i4, -5945)) | 0;
    const t1 = (p2 + Math.imul(i3, -1597)) | 0;
    const t0 = (p1 + Math.imul(i4, -8034)) | 0;
    inv[ptr] = (x0 + t3) >> 10;
    inv[ptr + 8] = (x1 + t2) >> 10;
    inv[ptr + 16] = (x2 + t1) >> 10;
    inv[ptr + 24] = (x3 + t0) >> 10;
    inv[ptr + 32] = (x3 - t0) >> 10;
    inv[ptr + 40] = (x2 - t1) >> 10;
    inv[ptr + 48] = (x1 - t2) >> 10;
    inv[ptr + 56] = (x0 - t3) >> 10;
  }
  for (let i = 0; i < 64; i += 8, pos += stride) {
    const i2 = inv[i + 2];
    const e0 = ((inv[i] << 12) + SCALE_BITS) | 0;
    const e2 = Math.imul(i2, 2217);
    const e3 = Math.imul(i2, 5352);
    const x0 = (e0 + e3) | 0;
    const x3 = (e0 - e3) | 0;
    const x1 = (e0 + e2) | 0;
    const x2 = (e0 - e2) | 0;
    const i3 = inv[i + 3];
    const i1 = inv[i + 1];
    const p5 = Math.imul(i3 + i1, F2F_1_175875602);
    const p1 = (p5 + Math.imul(i1, -3685)) | 0;
    const p2 = (p5 + Math.imul(i3, -10497)) | 0;
    const t3 = (p5 + Math.imul(i1, 867)) | 0;
    const t2 = (p5 + Math.imul(i3, -5945)) | 0;
    const t1 = (p2 + Math.imul(i1, -1597)) | 0;
    const t0 = (p1 + Math.imul(i3, -8034)) | 0;
    if (pos + 8 > out.length) continue;
    out[pos] = clampByte((x0 + t3) >> 17);
    out[pos + 1] = clampByte((x1 + t2) >> 17);
    out[pos + 2] = clampByte((x2 + t1) >> 17);
    out[pos + 3] = clampByte((x3 + t0) >> 17);
    out[pos + 4] = clampByte((x3 - t0) >> 17);
    out[pos + 5] = clampByte((x2 - t1) >> 17);
    out[pos + 6] = clampByte((x1 - t2) >> 17);
    out[pos + 7] = clampByte((x0 - t3) >> 17);
  }
  inv.fill(0, 32, 36);
  inv.fill(0, 40, 44);
  inv.fill(0, 48, 52);
  inv.fill(0, 56, 60);
}

/** upsample_horizontal: n samples to 2n with a 3:1 triangle filter, edges copied. */
function upsampleHorizontal(input: Int16Array, at: number, n: number, out: Int16Array, o: number): void {
  if (n <= 2) fail("Too Short of a vector, cannot upsample");
  out[o] = input[at];
  out[o + 1] = (input[at] * 3 + input[at + 1] + 2) >> 2;
  for (let x = 1; x < n - 1; x++) {
    const sample = 3 * input[at + x] + 2;
    out[o + 2 * x] = (sample + input[at + x - 1]) >> 2;
    out[o + 2 * x + 1] = (sample + input[at + x + 1]) >> 2;
  }
  out[o + 2 * n - 2] = (3 * input[at + n - 1] + input[at + n - 2] + 2) >> 2;
  out[o + 2 * n - 1] = input[at + n - 1];
}

/** upsample_vertical: one row to two, each 3:1 with the row above (near) or below (far). */
function upsampleVertical(
  input: Int16Array,
  at: number,
  n: number,
  near: Int16Array,
  nearAt: number,
  far: Int16Array,
  farAt: number,
  out: Int16Array,
  o: number,
): void {
  for (let x = 0; x < n; x++) {
    const s = 3 * input[at + x] + 2;
    out[o + x] = (s + near[nearAt + x]) >> 2;
    out[o + n + x] = (s + far[farAt + x]) >> 2;
  }
}

function blinn(v: number, y: number): number {
  const t = v * y + 128;
  return ((t + (t >> 8)) >> 8) & 255;
}

class Component {
  /** Position in the frame header: 0 Y, 1 Cb, 2 Cr, 3 Q. */
  position: number;
  id: number;
  hs: number;
  vs: number;
  qtNumber: number;
  qt: Int32Array = new Int32Array(64);
  dcTable = 0;
  acTable = 0;
  dcPred = 0;
  widthStride: number;
  needed = true;
  rawCoeff: Int16Array = new Int16Array(0);
  upsampleDest: Int16Array = new Int16Array(0);
  rowUp: Int16Array = new Int16Array(0);
  row: Int16Array = new Int16Array(0);
  firstRowUpsampleDest: Int16Array = new Int16Array(0);
  idctPos = 0;
  sampleRatio = SR_NONE;
  genH = 1;
  genV = 1;
  fix = 1;

  /** Components::from. */
  constructor(a0: number, a1: number, a2: number, position: number) {
    if (position > 3) fail("Unknown component id found," + position + ", expected value between 1 and 4");
    this.position = position;
    this.id = a0;
    this.hs = a1 >> 4;
    this.vs = a1 & 15;
    this.qtNumber = a2;
    if (this.hs > 4) fail("Bogus Horizontal Sampling Factor " + this.hs);
    if (this.vs > 4) fail("Bogus Vertical Sampling Factor " + this.vs);
    if (a2 >= 4) fail("Too large quantization number :" + a2 + ", expected value between 0 and 4");
    if (this.hs === 0 || (this.hs & (this.hs - 1)) !== 0) fail("Horizontal sample is not a power of two(" + this.hs + ") cannot decode");
    if (this.vs === 0) fail("Vertical sample is zero");
    this.widthStride = this.hs;
  }

  sample(): number {
    switch (this.sampleRatio) {
      case SR_HV:
        return 4;
      case SR_V:
      case SR_H:
        return 2;
      case SR_GENERIC:
        return this.genH * this.genV;
      default:
        return 1;
    }
  }
}

function calculatePaddedWidth(width: number, ratio: number, h: number): number {
  if (ratio === SR_NONE || ratio === SR_V) return Math.ceil(width / 8) * 8;
  if (ratio === SR_H || ratio === SR_HV) return Math.ceil(width / 16) * 16;
  return Math.floor((width + h * 8 - 1) / (h * 8)) * h * 8;
}

/** McuContinuation. */
const CONTINUE = 0;
const ANOTHER_SOS = 1;
const INTER_SCAN = 2;
const TERMINATE = 3;

const XMP = "http://ns.adobe.com/xap/1.0/\0";
const EXTENDED_XMP = "http://ns.adobe.com/xmp/extension/\0";
const HDR_META = "urn:iso:std:iso:ts:21496:-1\0";

/** DHT, DQT, DRI, COM and the APPn markers zune names: setup markers allowed between scans. */
function isInterScan(m: number): boolean {
  return m === 0xc4 || m === 0xdb || m === 0xdd || m === 0xfe || m === 0xe0 || m === 0xe1 || m === 0xe2 || m === 0xed || m === 0xee;
}

class Decoder {
  rd: Reader;
  width = 0;
  height = 0;
  frameComponents = 0;
  /** info.sample_ratio from the frame header: the kind and, for Generic, its factors. */
  infoRatio = SR_NONE;
  infoH = 1;
  infoV = 1;
  qtTables: (Int32Array | undefined)[] = [undefined, undefined, undefined, undefined];
  dcTables: (HuffmanTable | undefined)[] = [undefined, undefined, undefined, undefined];
  acTables: (HuffmanTable | undefined)[] = [undefined, undefined, undefined, undefined];
  components: Component[] = [];
  hMax = 1;
  vMax = 1;
  mcuX = 0;
  mcuY = 0;
  isInterleaved = false;
  input = YCBCR;
  bands = 0;
  out = RGB;
  isProgressive = false;
  specStart = 0;
  specEnd = 0;
  succHigh = 0;
  succLow = 0;
  numScans = 0;
  scanSubsampled = false;
  zOrder: number[] = [0, 0, 0, 0];
  restartInterval = 0;
  todo = 0x7fffffff;
  seenSof = false;
  isMjpeg = false;
  coeff = 1;
  /** The RGBA8 output, written row by row; rowsWritten is zune's pixels_written counted in rows. */
  rgba: Uint8Array = new Uint8Array(0);
  rowsWritten = 0;
  interScanMarker = NO_MARKER;

  constructor(bytes: Uint8Array) {
    this.rd = new Reader(bytes);
  }

  /** pixels[pixels_written..].fill(128): the rows not decoded become mid gray. */
  private fillGray(): void {
    const rgba = this.rgba;
    for (let o = this.rowsWritten * this.width * 4; o < rgba.length; o += 4) rgba[o] = rgba[o + 1] = rgba[o + 2] = 128;
  }

  inputComponents(): number {
    const cs = this.input;
    return cs === LUMA ? 1 : cs === CMYK || cs === YCCK ? 4 : cs === MULTIBAND ? this.bands : 3;
  }

  /** decode_headers_internal: parse markers up to and including the first SOS. */
  decodeHeaders(): void {
    const rd = this.rd;
    if (rd.u16Err() !== 0xffd8) fail("Illegal Magic Bytes");
    let lastByte = 0;
    for (;;) {
      let m = rd.u8Err();
      if ((m === 0xff || m === 0) && lastByte === 0xff) {
        while (m === 0xff || m === 0) {
          lastByte = m;
          m = rd.u8Err();
        }
      }
      if (lastByte === 0xff) {
        this.parseMarker(m);
        if (m === SOS) {
          const c = this.components;
          if (c.length === 3 && c[0].id === 82 && c[1].id === 71 && c[2].id === 66) this.input = RGB;
          return;
        }
      }
      lastByte = m;
    }
  }

  /** parse_marker_inner. */
  parseMarker(m: number): void {
    const rd = this.rd;
    switch (m) {
      case 0xc0:
      case 0xc1:
        return this.parseStartOfFrame();
      case 0xc2:
        this.isProgressive = true;
        return this.parseStartOfFrame();
      case 0xe0: {
        let length = rd.u16Err();
        if (length < 2) fail("Found a marker with invalid length:" + length);
        if (length > 5) {
          if (rd.startsWith("AVI1\0")) this.isMjpeg = true;
          rd.pos += 5;
          length -= 5;
        }
        rd.pos += Math.max(0, length - 2);
        return;
      }
      case 0xe1:
        return this.parseApp1();
      case 0xe2:
        return this.parseApp2();
      case 0xdb:
        return this.parseDqt();
      case 0xc4:
        return this.parseHuffman();
      case SOS:
        return this.parseSos();
      case EOI:
        return fail("Premature End of image");
      case 0xcc:
      case 0xdc:
        return fail("Parsing of the DAC/DNL header is not supported, cannot continue");
      case 0xdd:
        if (rd.u16Err() !== 4) fail("Bad DRI length, Corrupt JPEG");
        this.restartInterval = rd.u16Err();
        this.todo = this.restartInterval;
        return;
      case 0xee:
        return this.parseApp14();
      case 0xed:
        return this.parseApp13();
      default: {
        const length = rd.u16Err();
        if (length < 2) fail("Found a marker with invalid length:" + length);
        rd.pos += length - 2;
      }
    }
  }

  /** peek_at(0, n)? over a metadata payload: an error when the file ends inside it. */
  private need(n: number): void {
    if (this.rd.pos + n > this.rd.len) fail("unexpected end of data");
  }

  private parseApp1(): void {
    const rd = this.rd;
    let length = rd.u16();
    if (length < 2) fail("Too small app1 length");
    length -= 2;
    if (length > 6 && rd.startsWith("Exif\0\0")) {
      rd.pos += 6;
      length -= 6;
      this.need(length);
    } else if (length > XMP.length && rd.startsWith(XMP)) {
      rd.pos += XMP.length;
      length -= XMP.length;
      this.need(length);
    } else if (length > EXTENDED_XMP.length && rd.startsWith(EXTENDED_XMP)) {
      rd.pos += EXTENDED_XMP.length;
      length -= EXTENDED_XMP.length;
      if (length < 40) fail("Too small Extended XMP segment");
      this.need(length);
    }
    rd.pos += length;
  }

  private parseApp2(): void {
    const rd = this.rd;
    let length = rd.u16();
    if (length < 2) fail("Too small app2 segment");
    length -= 2;
    if (length > 14 && rd.startsWith("ICC_PROFILE\0")) {
      rd.pos += 12;
      rd.u8();
      rd.u8();
      length -= 14;
      this.need(length);
    } else if (length > HDR_META.length && rd.startsWith(HDR_META)) {
      length -= HDR_META.length;
      rd.pos += HDR_META.length;
      if (length === 4) {
        rd.u16();
        rd.u16();
        length = 0;
      } else if (length > 4) {
        this.need(length);
        rd.pos += length;
        length = 0;
      }
    } else if (length > 4 && rd.startsWith("MPF\0")) {
      length -= 4;
      rd.pos += 4;
      this.need(length);
      rd.pos += length;
      length = 0;
    }
    rd.pos += length;
  }

  private parseApp13(): void {
    const rd = this.rd;
    let length = rd.u16();
    if (length < 2) fail("Too small APP13 length");
    length -= 2;
    if (length > 14 && rd.startsWith("Photoshop 3.0\0")) {
      rd.pos += 14;
      length -= 14;
      this.need(length);
    }
    rd.pos += length;
  }

  private parseApp14(): void {
    const rd = this.rd;
    let length = rd.u16();
    if (length < 2) fail("Too small APP14 length");
    if (rd.startsWith("Adobe")) {
      if (length < 14) fail("Too short of a length for App14 segment");
      rd.pos += 11;
      const transform = rd.u8();
      if (transform === 0) this.input = CMYK;
      else if (transform === 1) this.input = YCBCR;
      else if (transform === 2) this.input = YCCK;
      else fail("Unknown Adobe colorspace " + transform);
      length = Math.max(0, length - 14);
    } else length = Math.max(0, length - 2);
    rd.pos += length;
  }

  private parseHuffman(): void {
    const rd = this.rd;
    let dhtLength = rd.u16Err() - 2;
    if (dhtLength < 0) fail("Invalid Huffman length in image");
    while (dhtLength > 16) {
      const htInfo = rd.u8Err();
      const dcOrAc = (htInfo >> 4) & 15;
      const index = htInfo & 15;
      if (index >= 4) fail("Invalid DHT index " + index + ", expected between 0 and 3");
      if (dcOrAc > 1) fail("Invalid DHT position " + dcOrAc + ", should be 0 or 1");
      if (rd.pos + 16 > rd.len) fail("unexpected end of data");
      const bits = new Uint8Array(17);
      bits.set(rd.data.subarray(rd.pos, rd.pos + 16), 1);
      rd.pos += 16;
      dhtLength -= 17;
      let sum = 0;
      for (let i = 1; i <= 16; i++) sum += bits[i];
      if (sum > 256) fail("Encountered Huffman table with excessive length in DHT");
      if (sum > dhtLength) fail("Excessive Huffman table of length " + sum + " found when header length is " + dhtLength);
      dhtLength -= sum;
      if (rd.pos + sum > rd.len) fail("unexpected end of data");
      const symbols = new Uint8Array(256);
      symbols.set(rd.data.subarray(rd.pos, rd.pos + sum));
      rd.pos += sum;
      if (dcOrAc === 0) this.dcTables[index] = new HuffmanTable(bits, symbols, true);
      else this.acTables[index] = new HuffmanTable(bits, symbols, false);
    }
    if (dhtLength > 0) fail("Bogus Huffman table definition");
  }

  private parseDqt(): void {
    const rd = this.rd;
    let qtLength = rd.u16Err() - 2;
    if (qtLength < 0) fail("Invalid DQT length. Length should be greater than 2");
    while (qtLength > 0) {
      const qtInfo = rd.u8Err();
      const precision = qtInfo >> 4;
      const position = qtInfo & 15;
      if (64 * (precision + 1) + 1 > qtLength) fail("Invalid QT table bytes left :" + qtLength);
      const table = new Int32Array(64);
      if (precision === 0) {
        if (rd.pos + 64 > rd.len) fail("unexpected end of data");
        for (let i = 0; i < 64; i++) table[UNZIGZAG[i]] = rd.data[rd.pos + i];
        rd.pos += 64;
        qtLength -= 65;
      } else if (precision === 1) {
        for (let i = 0; i < 64; i++) table[UNZIGZAG[i]] = rd.u16Err();
        qtLength -= 129;
      } else fail("Expected QT precision value of either 0 or 1, found " + precision);
      if (position >= 4) fail("Too large table position for QT :" + position + ", expected between 0 and 3");
      this.qtTables[position] = table;
    }
  }

  private parseStartOfFrame(): void {
    const rd = this.rd;
    if (this.seenSof) fail("Two Start of Frame Markers");
    const length = rd.u16Err();
    const precision = rd.u8Err();
    if (precision !== 8) fail("The library can only parse 8-bit images, the image has " + precision + " bits of precision");
    this.height = rd.u16Err();
    this.width = rd.u16Err();
    if (this.width === 0 || this.height === 0) fail("Image width or height is set to zero, cannot continue");
    const n = rd.u8Err();
    if (n === 0) fail("Number of components cannot be zero.");
    if (length !== 8 + 3 * n) fail("Length of start of frame differs from expected " + (8 + 3 * n) + ",value is " + length);
    if (n === 1) this.input = LUMA;
    if (n === 4 && this.input === YCBCR) this.input = CMYK;
    this.frameComponents = n;
    const components: Component[] = [];
    for (let pos = 0; pos < n; pos++) {
      if (rd.pos + 3 > rd.len) fail("unexpected end of data");
      components.push(new Component(rd.data[rd.pos], rd.data[rd.pos + 1], rd.data[rd.pos + 2], pos));
      rd.pos += 3;
    }
    this.seenSof = true;
    this.components = components;
    let hMax = 1;
    let vMax = 1;
    for (const c of components) {
      hMax = Math.max(hMax, c.hs);
      vMax = Math.max(vMax, c.vs);
    }
    this.infoH = hMax;
    this.infoV = vMax;
    this.infoRatio = ratioOf(hMax, vMax);
  }

  private parseSos(): void {
    const rd = this.rd;
    const ls = rd.u16Err();
    const ns = rd.u8Err();
    const seen = [-1, -1, -1, -1, -1];
    this.numScans = ns;
    if (ls !== 6 + 2 * ns) fail("Bad SOS length " + ls + ",corrupt jpeg");
    if (ns < 1 || ns > 4) fail("Invalid number of components in start of scan " + ns + ", expected in range 1..5");
    if (this.frameComponents === 0) fail("Error decoding SOF Marker, Number of components cannot be zero.");
    this.scanSubsampled = false;
    for (let i = 0; i < ns; i++) {
      const id = rd.u8Err();
      if (seen.includes(id)) fail("Duplicate ID " + id + " seen twice in the same component");
      seen[i] = id;
      const y = rd.u8Err();
      let j = 0;
      while (j < this.frameComponents && this.components[j].id !== id) j++;
      if (j === this.frameComponents) fail("Invalid component id " + id);
      const c = this.components[j];
      c.dcTable = (y >> 4) & 15;
      c.acTable = y & 15;
      this.zOrder[i] = j;
      if (c.vs !== 1 || c.hs !== 1) this.scanSubsampled = true;
    }
    this.specStart = rd.u8Err();
    this.specEnd = rd.u8Err();
    const approx = rd.u8Err();
    this.succHigh = approx >> 4;
    if (this.specEnd > 63) fail("Invalid Se parameter " + this.specEnd + ", range should be 0-63");
    if (this.specStart > 63) fail("Invalid Ss parameter " + this.specStart + ", range should be 0-63");
    if (this.succHigh > 13) fail("Invalid Ah parameter, range should be 0-13");
    this.succLow = approx & 15;
    if (this.succLow > 13) fail("Invalid Al parameter " + this.succLow + ", range should be 0-13");
  }

  /** setup_component_params (its h_max/v_max run over the components) and the MJPEG default tables. */
  private setupComponentParams(): void {
    if (this.components.length === 3 && this.input === CMYK) this.input = RGB;
    for (const c of this.components) {
      this.hMax = Math.max(this.hMax, c.hs);
      this.vMax = Math.max(this.vMax, c.vs);
      this.mcuX = Math.ceil(this.width / (this.hMax * 8));
      this.mcuY = Math.ceil(this.height / (this.vMax * 8));
      if (this.hMax !== 1 || this.vMax !== 1) this.isInterleaved = true;
      const qt = this.qtTables[c.qtNumber];
      if (!qt) fail("No quantization table for component " + c.position);
      c.widthStride *= this.mcuX * 8;
      c.qt = qt.slice();
    }
    const y = this.components[0];
    if (y && (y.hs === 2 || y.vs === 2)) {
      for (const c of this.components) if (c.position !== 0 && (c.hs !== 1 || c.vs !== 1)) c.fix = 2;
    }
    if (this.isMjpeg) {
      this.dcTables[0] ??= specTable(STD_LUMA_DC, true);
      this.dcTables[1] ??= specTable(STD_CHROMA_DC, true);
      this.acTables[0] ??= specTable(STD_LUMA_AC, false);
      this.acTables[1] ??= specTable(STD_CHROMA_AC, false);
    }
    if (this.inputComponents() > this.components.length) {
      if (this.input === YCCK) this.input = YCBCR;
      else {
        this.input = MULTIBAND;
        this.bands = this.components.length;
      }
    }
  }

  private setUpsampling(): void {
    if (this.hMax === this.vMax && this.hMax === 1) return;
    for (const c of this.components) {
      const hs = Math.floor(this.hMax / c.hs);
      const vs = Math.floor(this.vMax / c.vs);
      c.sampleRatio = ratioOf(hs, vs);
      c.genH = hs;
      c.genV = vs;
      const ws = c.widthStride;
      c.row = new Int16Array(ws * c.vs);
      c.rowUp = new Int16Array(ws * c.vs);
      c.firstRowUpsampleDest = new Int16Array(c.vs * ws * c.sample()).fill(128);
      c.upsampleDest = new Int16Array(ws * c.sample() * c.fix * 8);
    }
  }

  private resetParams(): void {
    this.hMax = 1;
    this.vMax = 1;
    this.infoRatio = SR_NONE;
    this.isInterleaved = false;
    const c = this.components[0];
    c.vs = 1;
    c.widthStride = Math.ceil(this.width / 8) * 8;
    c.hs = 1;
  }

  /** The MCU grid both decode paths start from (with zune's Luma-from-colour coeff case). */
  private mcuGrid(): [number, number] {
    let mcuHeight = this.isInterleaved ? this.mcuY : Math.ceil(this.height / 8);
    if (this.isInterleaved && this.inputComponents() > 1 && this.out === LUMA && (this.infoRatio === SR_V || this.infoRatio === SR_HV)) {
      mcuHeight = Math.floor((mcuHeight * this.vMax) / this.hMax);
      this.coeff = 2;
    }
    return [this.isInterleaved ? this.mcuX : Math.ceil(this.width / 8), mcuHeight];
  }

  private paddedWidth(): number {
    return calculatePaddedWidth(this.width, this.infoRatio, this.infoH);
  }

  /** decode_mcu_ycbcr_baseline. */
  decodeBaseline(): void {
    this.setupComponentParams();
    const comps = this.components;
    for (const c of comps) {
      if (c.dcTable >= 4 || !this.dcTables[c.dcTable]) fail("No DC table for component " + c.position);
      if (c.acTable >= 4 || !this.acTables[c.acTable]) fail("No AC table for component " + c.position);
    }
    if (this.isInterleaved) this.setUpsampling();
    let [mcuWidth, mcuHeight] = this.mcuGrid();
    if (this.input === LUMA && this.isInterleaved) {
      this.resetParams();
      mcuWidth = Math.ceil(this.width / 8);
      mcuHeight = Math.ceil(this.height / 8);
    }
    const width = this.width;
    const paddedWidth = this.paddedWidth();
    const stream = new BitStream();
    const tmp = new Int32Array(64);
    const outComps = this.out === LUMA ? 1 : 3;
    for (let pos = 0; pos < comps.length; pos++) {
      const c = comps[pos];
      c.needed = Math.min(outComps - 1, pos) === pos || comps.length === 4;
      if (c.needed) c.rawCoeff = new Int16Array(c.widthStride * c.vs * 8);
    }
    const allFirst = this.numScans === comps.length;
    const buffers: Int16Array[] = [];
    for (let i = 0; i < 4; i++) {
      const c = comps[i];
      buffers.push(allFirst || !c ? new Int16Array(0) : new Int16Array(mcuWidth * c.vs * c.hs * mcuHeight * 64));
    }
    this.rowsWritten = 0;
    let maxStride = 0;
    for (const c of comps) maxStride = Math.max(maxStride, c.widthStride);
    const scratch = new Int16Array(this.isInterleaved ? maxStride * 8 : 0);
    sos: for (;;) {
      for (let i = 0; i < mcuHeight; i++) {
        if (stream.overreadBy > 0) {
          this.fillGray();
          break;
        }
        const next = this.decodeMcuWidth(!allFirst, mcuWidth, i, tmp, stream, buffers);
        if (allFirst) this.postProcess(i, mcuHeight, width, paddedWidth, scratch);
        if (next === CONTINUE) continue;
        if (next === ANOTHER_SOS) {
          if (allFirst) return;
          continue sos;
        }
        if (next === INTER_SCAN) {
          if (this.advanceToNextSos(this.interScanMarker, stream)) continue sos;
          break;
        }
        this.fillGray();
        return;
      }
      break;
    }
    if (!allFirst) this.finishBaselineDecoding(buffers);
  }

  /** finish_baseline_decoding: post-process scans that came one component at a time. */
  private finishBaselineDecoding(block: Int16Array[]): void {
    const mcuHeight = this.mcuY;
    const scratch = new Int16Array(this.isInterleaved ? this.components[0].widthStride : 0);
    const paddedWidth = this.paddedWidth();
    this.markNeeded();
    this.rowsWritten = 0;
    for (let i = 0; i < mcuHeight; i++) {
      for (let pos = 0; pos < this.components.length; pos++) {
        const c = this.components[pos];
        if (!c.needed) continue;
        const step = Math.floor(block[pos].length / mcuHeight);
        if (step > c.rawCoeff.length) fail("Invalid component dimensions, would panic");
        c.rawCoeff.set(block[pos].subarray(i * step, i * step + step));
      }
      this.postProcess(i, mcuHeight, this.width, paddedWidth, scratch);
    }
  }

  /** The needed rule of the finishing passes: the output's components, or all of CMYK and YCCK. */
  private markNeeded(): void {
    const outComps = this.out === LUMA ? 1 : 3;
    for (let pos = 0; pos < this.components.length; pos++) {
      this.components[pos].needed = Math.min(outComps - 1, pos) === pos || this.input === YCCK || this.input === CMYK;
    }
  }

  /** inner_decode_mcu_width: one MCU row (or one block row of a component-at-a-time scan). */
  private decodeMcuWidth(
    progressive: boolean,
    mcuWidth: number,
    row: number,
    tmp: Int32Array,
    stream: BitStream,
    buffers: Int16Array[],
  ): number {
    const rd = this.rd;
    const sampled = this.scanSubsampled;
    const numScans = this.numScans;
    const comps = this.components;
    let clobberAll = true;
    let scanDuWidth = mcuWidth;
    if (progressive) {
      scanDuWidth = Math.floor((this.width * comps[this.zOrder[0]].hs + this.hMax * 8 - 1) / (this.hMax * 8));
      for (let s = 0; numScans > 1 && s < numScans; s++)
        scanDuWidth = Math.min(scanDuWidth, Math.floor(comps[this.zOrder[s]].widthStride / 8));
    }
    for (let j = 0; j < scanDuWidth; j++) {
      for (let s = 0; s < numScans; s++) {
        const k = this.zOrder[s];
        const c = comps[k];
        const dc = this.dcTables[c.dcTable & 3];
        if (!dc) fail("DC table not found");
        const ac = this.acTables[c.acTable & 3];
        if (!ac) fail("AC table not found");
        let channel = c.rawCoeff;
        let base = 0;
        if (progressive) {
          base = row * c.widthStride * 8 * c.vs;
          channel = buffers[k];
          if (base >= channel.length) fail("Would panic on slice iteration");
        }
        const vSteps = sampled && !progressive ? c.vs : 1;
        const hSteps = sampled && !progressive ? c.hs : 1;
        for (let v = 0; v < vSteps; v++) {
          for (let h = 0; h < hSteps; h++) {
            let len = 0;
            try {
              if (c.needed) {
                tmp.fill(0, 0, clobberAll ? 64 : 32);
                len = stream.decodeMcuBlock(rd, dc, ac, c.qt, tmp, c);
              } else stream.discardMcuBlock(rd, dc, ac);
            } catch (e) {
              if (e instanceof JpegError) return TERMINATE;
              throw e;
            }
            if (!c.needed) continue;
            clobberAll = len > 10;
            const at = base + (progressive ? j * 8 : c.widthStride * v * 8 + (j * c.hs + h) * 8);
            if (at > channel.length) fail("Invalid IDCT position");
            if (len <= 1) idct1x1(tmp, channel, at, c.widthStride);
            else if (len <= 10) idct4x4(tmp, channel, at, c.widthStride);
            else idctInt(tmp, channel, at, c.widthStride);
          }
        }
      }
      this.todo = this.todo === 0 ? Number.MAX_SAFE_INTEGER : this.todo - 1;
      if (this.todo === 0) {
        this.handleRstMain(stream);
        continue;
      }
      if (stream.marker !== NO_MARKER && stream.bitsLeft === 0) break;
    }
    return this.checkStreamMarker(stream);
  }

  /** check_stream_marker_after_mcu_width. */
  private checkStreamMarker(stream: BitStream): number {
    const m = stream.marker;
    if (m === NO_MARKER) return CONTINUE;
    if (m === EOI) {
      stream.marker = NO_MARKER;
      stream.seenEoi = true;
      return CONTINUE;
    }
    if (isRst(m)) {
      if (this.todo === 0) this.handleRst(stream);
      return CONTINUE;
    }
    if (m === SOS) {
      this.parseMarker(m);
      stream.marker = NO_MARKER;
      stream.reset();
      return ANOTHER_SOS;
    }
    if (isInterScan(m)) {
      stream.marker = NO_MARKER;
      this.interScanMarker = m;
      return INTER_SCAN;
    }
    this.parseMarker(m);
    stream.marker = NO_MARKER;
    stream.reset();
    return TERMINATE;
  }

  /** advance_to_next_sos: parse setup markers between scans; true at the next SOS, false at EOI. */
  private advanceToNextSos(first: number, stream: BitStream): boolean {
    this.parseMarker(first);
    stream.reset();
    for (let n = 0; n < 64; n++) {
      const m = getMarker(this.rd, stream);
      if (m === SOS) {
        this.parseMarker(SOS);
        stream.reset();
        return true;
      }
      if (m === EOI) {
        stream.seenEoi = true;
        return false;
      }
      if (isInterScan(m)) this.parseMarker(m);
      else {
        const length = this.rd.u16Err();
        if (length >= 2) this.rd.pos += length - 2;
      }
    }
    return fail("Too many markers between scans (exceeded limit of 64)");
  }

  private handleRst(stream: BitStream): void {
    this.todo = this.restartInterval;
    if (isRst(stream.marker)) {
      stream.reset();
      for (const c of this.components) c.dcPred = 0;
    }
  }

  /** handle_rst_main: at a restart boundary, find the RST marker and reset prediction. */
  private handleRstMain(stream: BitStream): void {
    if (this.todo !== 0) return;
    stream.refill(this.rd);
    if (this.restartInterval !== 0 && stream.marker === NO_MARKER && !stream.seenEoi) {
      const m = tryGetMarker(this.rd, stream);
      if (m !== NO_MARKER) stream.marker = m;
    }
    this.handleRst(stream);
  }

  /** post_process: upsample and colour-convert the MCU row just decoded into output rows. */
  private postProcess(i: number, mcuHeight: number, width: number, paddedWidth: number, scratch: Int16Array): void {
    const comps = this.components;
    let vertical = false;
    for (const c of comps) vertical ||= c.sampleRatio === SR_HV || c.sampleRatio === SR_V;
    const compLen = this.out === LUMA ? Math.min(1, comps.length) : comps.length;
    const samples = this.samples;
    if (this.isInterleaved && this.out !== LUMA) {
      for (const c of comps) this.upsample(c, mcuHeight, i, scratch, vertical);
      if (vertical) {
        if (i > 0) {
          for (let j = 0; j < comps.length; j++) samples[j] = comps[j].firstRowUpsampleDest;
          this.convertRows(this.coeff * this.vMax, compLen, width, paddedWidth);
        }
        for (const c of comps) {
          if (c.sampleRatio === SR_H) continue;
          const size = c.vs * c.widthStride * c.sample();
          const raw = c.rawCoeff;
          if (size > raw.length || size !== c.firstRowUpsampleDest.length) fail("Invalid component dimensions, would panic");
          c.firstRowUpsampleDest.set(raw.subarray(raw.length - size));
        }
      }
      for (let j = 0; j < comps.length; j++) samples[j] = comps[j].sampleRatio === SR_NONE ? comps[j].rawCoeff : comps[j].upsampleDest;
      const lastConsidered = vertical && i !== Math.max(mcuHeight - 1, 0);
      this.convertRows((lastConsidered ? 7 : 8) * this.coeff * this.vMax, compLen, width, paddedWidth);
      return;
    }
    for (let j = 0; j < comps.length; j++) samples[j] = comps[j].rawCoeff;
    this.convertRows(this.infoRatio === SR_GENERIC ? 8 * this.infoV * this.coeff : 8 * this.coeff, compLen, width, paddedWidth);
  }

  /** The planes post_process hands to colour conversion. */
  private samples: Int16Array[] = [new Int16Array(0), new Int16Array(0), new Int16Array(0), new Int16Array(0)];

  /** upsample: one component's MCU row at full resolution, carrying boundary rows to the next MCU row. */
  private upsample(c: Component, mcuHeight: number, i: number, scratch: Int16Array, vertical: boolean): void {
    const ws = c.widthStride;
    const raw = c.rawCoeff;
    switch (c.sampleRatio) {
      case SR_V:
      case SR_HV: {
        if (c.vs !== 1) fail("Invalid component dimensions, would panic");
        const hv = c.sampleRatio === SR_HV;
        if (hv && scratch.length < ws * 2) fail("Invalid upsampler scratch size, would panic");
        const sbw = ws * c.sample();
        if (i > 0) upsampleRow(hv, ws, c.row, 0, c.rowUp, 0, raw, 0, c.firstRowUpsampleDest, 0);
        const stop = Math.floor(raw.length / ws);
        const last = i === Math.max(mcuHeight - 1, 0);
        const dest = c.upsampleDest;
        let o = 0;
        for (let pos = 0; pos < stop; pos++) {
          const at = pos * ws;
          if (i === 0 && pos === 0) upsampleRow(hv, ws, raw, at, raw, 0, raw, ws, dest, o);
          else if (pos === 0) upsampleRow(hv, ws, raw, at, c.row, 0, raw, ws, dest, o);
          else if (last && pos === stop - 1) upsampleRow(hv, ws, raw, at, raw, at - ws, raw, at, dest, o);
          else if (pos < stop - 1) upsampleRow(hv, ws, raw, at, raw, at - ws, raw, at + ws, dest, o);
          else {
            c.rowUp.set(raw.subarray(at - ws, at));
            c.row.set(raw.subarray(at, at + ws));
            continue;
          }
          o += sbw;
        }
        return;
      }
      case SR_H: {
        if (c.upsampleDest.length !== raw.length * 2) {
          const resized = new Int16Array(raw.length * 2);
          resized.set(c.upsampleDest.subarray(0, Math.min(c.upsampleDest.length, resized.length)));
          c.upsampleDest = resized;
        }
        const dest = c.upsampleDest;
        if (vertical) {
          const length = c.firstRowUpsampleDest.length;
          if (length > dest.length) fail("Invalid component dimensions, would panic");
          c.firstRowUpsampleDest.set(dest.subarray(dest.length - length));
        }
        for (let at = 0; at + ws <= raw.length; at += ws) upsampleHorizontal(raw, at, ws, dest, at * 2);
        return;
      }
      case SR_GENERIC: {
        const h = c.genH;
        const v = c.genV;
        const dest = c.upsampleDest;
        const rows = Math.min(Math.floor(raw.length / ws), Math.floor(dest.length / (ws * h * v)));
        for (let r = 0; r < rows; r++) {
          for (let t = 0; t < v; t++) {
            const o = (r * v + t) * ws * h;
            for (let x = 0; x < ws; x++) dest.fill(raw[r * ws + x], o + x * h, o + x * h + h);
          }
        }
      }
    }
  }

  /** post_process's color_conv_function: convert up to rows rows of the sample planes into the output. */
  private convertRows(rows: number, compLen: number, width: number, paddedWidth: number): void {
    const samples = this.samples;
    let row = this.rowsWritten;
    for (let pos = 0; pos < rows && row < this.height; pos++, row++) {
      const at = pos * paddedWidth;
      for (let j = 0; j < compLen; j++) if (at + paddedWidth > samples[j].length) fail("Missing samples");
      this.convertRow(at, row * width * 4, width);
    }
    this.rowsWritten = row;
  }

  /** worker.rs color_convert for one row, written straight to RGBA (into_rgba8's opaque alpha is preset). */
  private convertRow(at: number, o: number, width: number): void {
    const s = this.samples;
    const out = this.rgba;
    const input = this.input;
    if (this.out === LUMA) {
      if (input !== YCBCR && input !== LUMA) fail("Unimplemented colorspace mapping");
      const y = s[0];
      for (let x = at, end = at + width; x < end; x++, o += 4) out[o] = out[o + 1] = out[o + 2] = y[x];
      return;
    }
    switch (input) {
      case RGB: {
        const r = s[0];
        const g = s[1];
        const b = s[2];
        for (let x = at, end = at + width; x < end; x++, o += 4) {
          out[o] = r[x];
          out[o + 1] = g[x];
          out[o + 2] = b[x];
        }
        return;
      }
      case YCBCR:
      case YCCK: {
        const y = s[0];
        const cb = s[1];
        const cr = s[2];
        for (let x = at, end = at + width, p = o; x < end; x++, p += 4) {
          const cbv = cb[x] - 128;
          const crv = cr[x] - 128;
          const y0 = y[x] * 16384 + 8191;
          const r = (y0 + crv * 22970) >> 14;
          const g = (y0 - crv * 11700 - cbv * 5638) >> 14;
          const b = (y0 + cbv * 29032) >> 14;
          out[p] = r < 0 ? 0 : r > 255 ? 255 : r;
          out[p + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
          out[p + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
        }
        if (input === YCCK) {
          const k = s[3];
          for (let x = at, end = at + width, p = o; x < end; x++, p += 4) {
            const m = k[x] & 255;
            out[p] = blinn(255 - out[p], m);
            out[p + 1] = blinn(255 - out[p + 1], m);
            out[p + 2] = blinn(255 - out[p + 2], m);
          }
        }
        return;
      }
      case CMYK: {
        const c = s[0];
        const m = s[1];
        const y = s[2];
        const k = s[3];
        for (let x = at, end = at + width; x < end; x++, o += 4) {
          const kv = k[x] & 255;
          out[o] = blinn(c[x] & 255, kv);
          out[o + 1] = blinn(m[x] & 255, kv);
          out[o + 2] = blinn(y[x] & 255, kv);
        }
        return;
      }
      case MULTIBAND: {
        // Two bands copied into the RGB row as interleaved pairs (zune's generic copy), so byte i of
        // the RGB row lands on pixel i / 3, channel i % 3.
        if (this.bands !== 2) fail("Unknown multiband sample (" + this.bands + "), please share sample");
        for (let i = 0; i < 2 * width; i++) out[o + Math.floor(i / 3) * 4 + (i % 3)] = s[i & 1][at + (i >> 1)];
        return;
      }
      case LUMA: {
        const y = s[0];
        for (let x = at, end = at + width; x < end; x++, o += 4) out[o] = out[o + 1] = out[o + 2] = y[x];
        return;
      }
    }
  }

  /** decode_mcu_ycbcr_progressive. */
  decodeProgressive(): void {
    this.setupComponentParams();
    if (this.input === LUMA && this.isInterleaved) this.resetParams();
    if (this.isInterleaved) this.setUpsampling();
    const [mcuWidth, mcuHeight] = this.mcuGrid();
    const block: Int16Array[] = [new Int16Array(0), new Int16Array(0), new Int16Array(0), new Int16Array(0)];
    for (let i = 0; i < this.inputComponents(); i++) {
      const c = this.components[i];
      if (!c) fail("Missing component " + i);
      block[i] = new Int16Array(mcuWidth * 64 * c.vs * c.hs * mcuHeight);
    }
    const stream = new BitStream();
    stream.setScan(this.succLow, this.specStart, this.specEnd);
    if (!this.entropyCodedData(stream, block)) return this.finishProgressive(block);
    let marker = stream.marker;
    stream.marker = NO_MARKER;
    if (marker === NO_MARKER) fail("Marker missing where expected");
    let seenScans = 1;
    while (marker !== EOI) {
      if (marker === SOS) {
        this.parseSos();
        stream.setScan(this.succLow, this.specStart, this.specEnd);
        if (!this.entropyCodedData(stream, block)) break;
        const next = tryGetMarker(this.rd, stream);
        if (next === NO_MARKER) break;
        marker = next;
        if (++seenScans > 100) fail("Too many scans, exceeded limit of 100");
        stream.reset();
        continue;
      }
      if (isRst(marker)) this.handleRst(stream);
      else this.parseMarker(marker);
      const next = tryGetMarker(this.rd, stream);
      if (next === NO_MARKER) break;
      marker = next;
    }
    this.finishProgressive(block);
  }

  /** parse_entropy_coded_data under zune's lenient mode: false when the scan hit an error. */
  private entropyCodedData(stream: BitStream, buffer: Int16Array[]): boolean {
    try {
      this.parseEntropyCodedData(stream, buffer);
      return true;
    } catch (e) {
      if (e instanceof JpegError) return false;
      throw e;
    }
  }

  private parseEntropyCodedData(stream: BitStream, buffer: Int16Array[]): void {
    const rd = this.rd;
    stream.reset();
    for (const c of this.components) c.dcPred = 0;
    this.todo = this.restartInterval !== 0 ? this.restartInterval : Number.MAX_SAFE_INTEGER;
    if (this.numScans > this.inputComponents()) fail("Number of scans cannot be greater than number of components");
    if (this.numScans === 1) {
      if (this.specEnd !== 0 && this.specStart === 0) fail("Can't merge DC and AC corrupt jpeg");
      const k = this.zOrder[0];
      if (k >= this.components.length) fail("Cannot find component " + k + ", corrupt image");
      const c = this.components[k];
      const mcuWidth = Math.ceil((this.width * c.hs) / (this.hMax * 8));
      const mcuHeight = Math.ceil((this.height * c.vs) / (this.vMax * 8));
      const data = buffer[k];
      for (let i = 0; i < mcuHeight; i++) {
        for (let j = 0; j < mcuWidth; j++) {
          if (this.specStart !== 0 && this.succHigh === 0 && stream.eobRun > 0) stream.eobRun -= 1;
          else {
            const start = 64 * (j + i * Math.floor(c.widthStride / 8));
            if (start + 64 > data.length) fail("Slice to Small");
            if (this.specStart === 0) {
              const dc = this.dcTables[c.dcTable & 3];
              if (!dc) fail("Huffman table at index not initialized");
              if (this.succHigh === 0) stream.decodeProgDcFirst(rd, dc, data, start, c);
              else stream.decodeProgDcRefine(rd, data, start);
            } else {
              const ac = c.acTable < 4 ? this.acTables[c.acTable] : undefined;
              if (!ac) fail("Huffman table at index " + c.acTable + " not initialized");
              if (this.succHigh === 0) stream.decodeMcuAcFirst(rd, ac, data, start);
              else stream.decodeMcuAcRefine(rd, ac, data, start);
            }
          }
          this.todo = this.todo === 0 ? Number.MAX_SAFE_INTEGER : this.todo - 1;
          this.handleRstMain(stream);
        }
      }
      return;
    }
    if (this.specEnd !== 0) fail("Can't merge dc and AC corrupt jpeg");
    for (let s = 0; s < this.numScans; s++) {
      const n = this.zOrder[s];
      if (n >= this.components.length) fail("Cannot find component " + n + ", corrupt image");
      const t = this.components[n].dcTable;
      if (t >= 4 || !this.dcTables[t]) fail("Huffman table at index " + t + " not initialized");
    }
    for (let i = 0; i < this.mcuY; i++) {
      for (let j = 0; j < this.mcuX; j++) {
        for (let s = 0; s < this.numScans; s++) {
          const c = this.components[this.zOrder[s]];
          const table = c.dcTable < 4 ? this.dcTables[c.dcTable] : undefined;
          if (!table) fail("Huffman table at index not initialized");
          const data = buffer[this.zOrder[s]];
          for (let v = 0; v < c.vs; v++) {
            for (let h = 0; h < c.hs; h++) {
              const position = 64 * (j * c.hs + h + Math.floor(((i * c.vs + v) * c.widthStride) / 8));
              if (position >= data.length) fail("Invalid image");
              if (this.succHigh === 0) stream.decodeProgDcFirst(rd, table, data, position, c);
              else stream.decodeProgDcRefine(rd, data, position);
            }
          }
        }
        this.todo = this.todo === 0 ? Number.MAX_SAFE_INTEGER : this.todo - 1;
        this.handleRstMain(stream);
      }
    }
  }

  /** finish_progressive_decoding: dequantize, IDCT and post-process every MCU row. */
  private finishProgressive(block: Int16Array[]): void {
    const mcuHeight = this.isInterleaved ? this.mcuY : Math.ceil(this.height / 8);
    const scratch = new Int16Array(this.isInterleaved ? this.components[0].widthStride : 0);
    const paddedWidth = this.paddedWidth();
    const tmp = new Int32Array(64);
    this.markNeeded();
    for (const c of this.components) if (c.needed) c.rawCoeff = new Int16Array(c.widthStride * c.vs * 8);
    this.rowsWritten = 0;
    for (let i = 0; i < mcuHeight; i++) {
      for (let position = 0; position < this.components.length; position++) {
        const c = this.components[position];
        if (!c.needed) continue;
        const qt = c.qt;
        const data = block[position];
        const step = Math.floor(data.length / mcuHeight);
        const start = i * step;
        const ws = c.widthStride;
        const mcuX = Math.floor(ws / 8);
        for (let k = 0; k < c.vs; k++) {
          for (let j = 0; j < mcuX; j++) {
            const s = j * 64 + k * 8 * ws;
            if (s + 64 > step) fail("Invalid slice , would panic, invalid image");
            for (let t = 0; t < 64; t++) tmp[t] = data[start + s + t] * qt[t];
            if (c.idctPos > c.rawCoeff.length) fail("Invalid IDCT position");
            idctInt(tmp, c.rawCoeff, c.idctPos, ws);
            c.idctPos += 8;
          }
          c.idctPos += 7 * ws;
        }
        c.idctPos = 0;
      }
      this.postProcess(i, mcuHeight, this.width, paddedWidth, scratch);
    }
  }
}

function ratioOf(h: number, v: number): number {
  if (h === 1 && v === 1) return SR_NONE;
  if (h === 2 && v === 1) return SR_H;
  if (h === 1 && v === 2) return SR_V;
  return h === 2 && v === 2 ? SR_HV : SR_GENERIC;
}

function specTable(spec: HuffmanSpec, isDc: boolean): HuffmanTable {
  const bits = new Uint8Array(17);
  bits.set(spec.counts, 1);
  const values = new Uint8Array(256);
  values.set(spec.symbols);
  return new HuffmanTable(bits, values, isDc);
}

/**
 * One input row of a vertically sampled plane: V writes 2 rows; HV is upsample_hv, the vertical
 * pass into two rows then upsample_horizontal on each, fused into one sweep with the same integer
 * steps (so it needs no scratch row).
 */
function upsampleRow(
  hv: boolean,
  n: number,
  cur: Int16Array,
  at: number,
  up: Int16Array,
  upAt: number,
  down: Int16Array,
  downAt: number,
  dest: Int16Array,
  o: number,
): void {
  if (!hv) return upsampleVertical(cur, at, n, up, upAt, down, downAt, dest, o);
  if (n <= 2) fail("Too Short of a vector, cannot upsample");
  const o2 = o + 2 * n;
  let s = 3 * cur[at] + 2;
  let t0 = (s + up[upAt]) >> 2;
  let b0 = (s + down[downAt]) >> 2;
  s = 3 * cur[at + 1] + 2;
  let t1 = (s + up[upAt + 1]) >> 2;
  let b1 = (s + down[downAt + 1]) >> 2;
  dest[o] = t0;
  dest[o + 1] = (t0 * 3 + t1 + 2) >> 2;
  dest[o2] = b0;
  dest[o2 + 1] = (b0 * 3 + b1 + 2) >> 2;
  for (let x = 1; x < n - 1; x++) {
    s = 3 * cur[at + x + 1] + 2;
    const t2 = (s + up[upAt + x + 1]) >> 2;
    const b2 = (s + down[downAt + x + 1]) >> 2;
    const st = 3 * t1 + 2;
    const sb = 3 * b1 + 2;
    dest[o + 2 * x] = (st + t0) >> 2;
    dest[o + 2 * x + 1] = (st + t2) >> 2;
    dest[o2 + 2 * x] = (sb + b0) >> 2;
    dest[o2 + 2 * x + 1] = (sb + b2) >> 2;
    t0 = t1;
    t1 = t2;
    b0 = b1;
    b1 = b2;
  }
  dest[o + 2 * n - 2] = (3 * t1 + t0 + 2) >> 2;
  dest[o + 2 * n - 1] = t1;
  dest[o2 + 2 * n - 2] = (3 * b1 + b0 + 2) >> 2;
  dest[o2 + 2 * n - 1] = b1;
}

/** get_marker: the marker the bit stream stopped at, else the next marker in the bytes. */
function getMarker(rd: Reader, stream: BitStream): number {
  if (stream.marker !== NO_MARKER) {
    const m = stream.marker;
    stream.marker = NO_MARKER;
    return m;
  }
  while (!rd.eof()) {
    if (rd.u8Err() !== 255) continue;
    let r = rd.u8Err();
    while (r === 0xff) r = rd.u8Err();
    if (r !== 0) return r;
  }
  return fail("No more bytes left in stream");
}

function tryGetMarker(rd: Reader, stream: BitStream): number {
  try {
    return getMarker(rd, stream);
  } catch (e) {
    if (e instanceof JpegError) return NO_MARKER;
    throw e;
  }
}

/** Alpha 255 and zero colour as one packed pixel, in host byte order. */
const OPAQUE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1 ? 0xff000000 : 0xff;

/** image's default Limits: the decoded buffer may not pass 512 MiB. */
const MAX_ALLOC = 512 * 1024 * 1024;

/** Decode a JPEG to RGBA8 exactly as dith v0.8.1 does: image::load_from_memory(..).into_rgba8(). */
export function decodeJpeg(bytes: Uint8Array): Image {
  try {
    const d = new Decoder(bytes);
    d.decodeHeaders();
    d.out = d.input === LUMA ? LUMA : RGB;
    const { width, height } = d;
    if (width * height * (d.out === LUMA ? 1 : 3) > MAX_ALLOC) fail("Memory limit exceeded");
    const data = new Uint8Array(width * height * 4);
    new Uint32Array(data.buffer).fill(OPAQUE);
    d.rgba = data;
    if (d.isProgressive) d.decodeProgressive();
    else d.decodeBaseline();
    return { width, height, data };
  } catch (e) {
    if (e instanceof JpegError) bad(e.message);
    throw e;
  }
}
