/**
 * zlib (RFC 1950/1951) in pure TypeScript, synchronous so encoders keep the public API's sync
 * `encode()`.
 *
 * - `inflate`/`zlibDecompress`: a complete decoder (stored, fixed and dynamic blocks).
 * - zlibCompress/adler32: dith's own DEFLATE encoder (deflate.ts, a port of deflate.rs),
 *   byte-identical to dith v0.8.1.
 */

import { DithError } from "../errors.ts";
import { adler32 } from "./deflate.ts";

function corrupt(reason: string): never {
  throw new DithError("INVALID_ARGUMENT", `invalid argument 'input': corrupt deflate data (${reason})`, "Pass PNG, JPEG, GIF or WebP bytes, or RGBA pixels.");
}

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** A canonical Huffman decoding table: entry = symbol << 4 | length, indexed by the next 15 bits reversed. */
function decodeTable(lengths: Uint8Array, count: number): Uint32Array {
  let max = 0;
  for (let i = 0; i < count; i++) if (lengths[i] > max) max = lengths[i];
  const table = new Uint32Array(1 << Math.max(max, 1));
  const blCount = new Uint16Array(16);
  for (let i = 0; i < count; i++) blCount[lengths[i]]++;
  blCount[0] = 0;
  const nextCode = new Uint16Array(16);
  for (let bits = 1, code = 0; bits < 16; bits++) {
    code = (code + blCount[bits - 1]) << 1;
    nextCode[bits] = code;
  }
  for (let sym = 0; sym < count; sym++) {
    const len = lengths[sym];
    if (!len) continue;
    let code = nextCode[len]++;
    let rev = 0;
    for (let i = 0; i < len; i++) {
      rev = (rev << 1) | (code & 1);
      code >>= 1;
    }
    for (let i = rev; i < table.length; i += 1 << len) table[i] = (sym << 4) | len;
  }
  (table as Uint32Array & { bits?: number }).bits = max;
  return table;
}

const FIXED_LIT = decodeTable(Uint8Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)), 288);
const FIXED_DIST = decodeTable(new Uint8Array(30).fill(5), 30);

/** Raw DEFLATE decode. `sizeHint` presizes the output. */
export function inflate(input: Uint8Array, start = 0, sizeHint: number = input.length * 4): Uint8Array {
  let out = new Uint8Array(Math.max(sizeHint, 1024));
  let op = 0;
  let pos = start;
  let bitBuf = 0;
  let bitCount = 0;
  // Past the end the decoder may peek (never consume) up to 15 zero bits of lookahead.
  let padded = 0;
  const need = (n: number) => {
    while (bitCount < n) {
      if (pos >= input.length) {
        if (++padded > 4) corrupt("unexpected end");
      } else {
        bitBuf |= input[pos] << bitCount;
      }
      pos++;
      bitCount += 8;
    }
  };
  const bits = (n: number) => {
    need(n);
    const v = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCount -= n;
    return v;
  };
  const ensure = (n: number) => {
    if (op + n <= out.length) return;
    const bigger = new Uint8Array(Math.max(out.length * 2, op + n));
    bigger.set(out.subarray(0, op));
    out = bigger;
  };
  const symbol = (table: Uint32Array & { bits?: number }) => {
    const max = table.bits ?? 15;
    need(max);
    const e = table[bitBuf & (table.length - 1)];
    const len = e & 15;
    if (!len) corrupt("bad code");
    bitBuf >>>= len;
    bitCount -= len;
    return e >>> 4;
  };
  let last = 0;
  while (!last) {
    last = bits(1);
    const type = bits(2);
    if (type === 0) {
      bitBuf = 0;
      pos -= bitCount >> 3;
      bitCount = 0;
      if (padded) corrupt("truncated stored block");
      if (pos + 4 > input.length) corrupt("truncated stored block");
      const len = input[pos] | (input[pos + 1] << 8);
      pos += 4;
      if (pos + len > input.length) corrupt("truncated stored block");
      ensure(len);
      out.set(input.subarray(pos, pos + len), op);
      op += len;
      pos += len;
      continue;
    }
    let lit: Uint32Array;
    let dist: Uint32Array;
    if (type === 1) {
      lit = FIXED_LIT;
      dist = FIXED_DIST;
    } else if (type === 2) {
      const hlit = bits(5) + 257;
      const hdist = bits(5) + 1;
      const hclen = bits(4) + 4;
      const cl = new Uint8Array(19);
      for (let i = 0; i < hclen; i++) cl[CL_ORDER[i]] = bits(3);
      const clTable = decodeTable(cl, 19);
      const lengths = new Uint8Array(hlit + hdist);
      for (let i = 0; i < hlit + hdist; ) {
        const s = symbol(clTable);
        if (s < 16) lengths[i++] = s;
        else {
          const [rep, val] = s === 16 ? [3 + bits(2), i ? lengths[i - 1] : corrupt("repeat with no previous length")] : s === 17 ? [3 + bits(3), 0] : [11 + bits(7), 0];
          if (i + rep > lengths.length) corrupt("code lengths overflow");
          lengths.fill(val, i, i + rep);
          i += rep;
        }
      }
      lit = decodeTable(lengths.subarray(0, hlit), hlit);
      dist = decodeTable(lengths.subarray(hlit), hdist);
    } else {
      return corrupt("reserved block type");
    }
    for (;;) {
      const s = symbol(lit);
      if (s < 256) {
        ensure(1);
        out[op++] = s;
      } else if (s === 256) {
        break;
      } else {
        const li = s - 257;
        if (li >= 29) corrupt("bad length");
        const len = LEN_BASE[li] + bits(LEN_EXTRA[li]);
        const di = symbol(dist);
        if (di >= 30) corrupt("bad distance");
        const d = DIST_BASE[di] + bits(DIST_EXTRA[di]);
        if (d > op) corrupt("distance too far back");
        ensure(len);
        for (let k = 0; k < len; k++, op++) out[op] = out[op - d];
      }
    }
  }
  return out.subarray(0, op);
}

/** A zlib stream's payload (header checked, Adler-32 not verified). */
export function zlibDecompress(input: Uint8Array, sizeHint?: number): Uint8Array {
  if (input.length < 2 || (input[0] & 15) !== 8 || ((input[0] << 8) | input[1]) % 31 !== 0) corrupt("bad zlib header");
  return inflate(input, 2, sizeHint);
}


/** What a flate2 ZlibDecoder reader gets from a stream: the bytes decoded and whether the stream ended. */
export interface StreamRead {
  data: Uint8Array;
  /** The final block and a matching Adler-32 trailer were read. */
  ended: boolean;
}

const STREAM_BUFFER = 32 * 1024;
const STOP = new Error("the reader has its bytes");
// A code no complete table has: miniz_oxide's invalid entry (symbol 286, one bit) without a symbol.
const INVALID = (0x7ff << 4) | 1;

/**
 * A Huffman table with miniz_oxide's checks (init_tree): over-subscribed codes fail, and so do
 * incomplete ones unless they use at most 1-bit codes (never for the code-length code). Entries are
 * symbol << 4 | length; unused ones are INVALID.
 */
function strictTable(lengths: Uint8Array, codeLengths: boolean): Int32Array {
  const counts = new Uint16Array(16);
  for (let i = 0; i < lengths.length; i++) counts[lengths[i]]++;
  let left = 1;
  let total = 0;
  let max = 0;
  for (let len = 1; len < 16; len++) {
    if (counts[len]) max = len;
    total = (total + counts[len]) * 2;
    left = left * 2 - counts[len];
    if (left < 0) corrupt("over-subscribed Huffman code");
  }
  if (total !== 65536 && (codeLengths || max > 1)) corrupt("incomplete Huffman code");
  const bits = Math.max(max, 1);
  const table = new Int32Array(1 << bits).fill(INVALID);
  const next = new Uint16Array(16);
  for (let len = 1, code = 0; len < 16; len++) {
    code = (code + (len > 1 ? counts[len - 1] : 0)) << 1;
    next[len] = code;
  }
  for (let sym = 0; sym < lengths.length; sym++) {
    const len = lengths[sym];
    if (!len) continue;
    let code = next[len]++;
    let rev = 0;
    for (let i = 0; i < len; i++) {
      rev = (rev << 1) | (code & 1);
      code >>= 1;
    }
    for (let i = rev; i < table.length; i += 1 << len) table[i] = (sym << 4) | len;
  }
  return table;
}

const STRICT_FIXED_LIT = strictTable(Uint8Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)), false);
const STRICT_FIXED_DIST = strictTable(new Uint8Array(32).fill(5), false);

/**
 * Read a zlib stream at input[start..] the way tiff 0.11 reads a Deflate strip through flate2's
 * streaming ZlibDecoder (miniz_oxide 0.9.1), for a reader that wants `wanted` bytes:
 *
 * - Input arrives in 32 KiB reads from `start` to the end of `input` (the strip's byte count is
 *   not a bound), and output goes through a 32 KiB window that starts out zeroed, so a distance
 *   reaching before the first byte copies zeros instead of failing.
 * - Decoding stops at the decoder's first pause once `wanted` bytes are out: when an input read is
 *   used up, or when the window is full and the next token (already decoded) needs room. Damage past
 *   that point goes unseen; a short stream returns what it produced.
 * - miniz's checks apply: the header's dictionary flag and window size, stored block lengths, table
 *   sizes, complete Huffman codes, and the Adler-32 trailer when decoding reaches it.
 */
export function zlibStream(input: Uint8Array, start: number, wanted: number): StreamRead {
  const end = input.length;
  let out = new Uint8Array(Math.max(1024, Math.min(wanted + STREAM_BUFFER, 1 << 28)));
  let op = 0;
  let pos = start;
  let bitBuf = 0;
  let bitCount = 0;
  let readEnd = Math.min(start + STREAM_BUFFER, end);
  let windowEnd = STREAM_BUFFER;
  let ended = false;

  // Bits past the input read as zeros for peeking; room() decides whether they may be consumed.
  const load = (n: number) => {
    while (bitCount < n) {
      if (pos < end) bitBuf |= input[pos] << bitCount;
      pos++;
      bitCount += 8;
    }
  };
  /** The next n bits must lie inside the current input read: past it the decoder pauses for more. */
  const room = (n: number) => {
    while ((pos - readEnd) * 8 - bitCount + n > 0) {
      if (op >= wanted || readEnd >= end) throw STOP;
      readEnd = Math.min(readEnd + STREAM_BUFFER, end);
    }
  };
  const bits = (n: number) => {
    load(n);
    room(n);
    const v = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCount -= n;
    return v;
  };
  const symbol = (table: Int32Array) => {
    const max = 31 - Math.clz32(table.length);
    load(max);
    const e = table[bitBuf & (table.length - 1)];
    const len = e & 15;
    room(len);
    bitBuf >>>= len;
    bitCount -= len;
    return e >> 4;
  };
  const grow = (n: number) => {
    if (op + n <= out.length) return;
    const bigger = new Uint8Array(Math.max(out.length * 2, op + n));
    bigger.set(out.subarray(0, op));
    out = bigger;
  };
  /** The window is full: the decoder pauses here, and stays paused once the reader has its bytes. */
  const windowFull = () => {
    if (op >= wanted) throw STOP;
    windowEnd += STREAM_BUFFER;
  };

  try {
    const cmf = bits(8);
    const flg = bits(8);
    if ((cmf * 256 + flg) % 31 !== 0 || (flg & 0x20) !== 0 || (cmf & 15) !== 8 || cmf >> 4 > 7) corrupt("bad zlib header");
    let last = 0;
    while (!last) {
      last = bits(1);
      const type = bits(2);
      if (type === 0) {
        const drop = bitCount & 7;
        bitBuf >>>= drop;
        bitCount -= drop;
        const len = bits(8) | (bits(8) << 8);
        const nlen = bits(8) | (bits(8) << 8);
        if (len !== (~nlen & 0xffff)) corrupt("bad stored block length");
        let k = 0;
        for (; k < len && bitCount > 0; k++) {
          const b = bits(8);
          if (op === windowEnd) windowFull();
          grow(1);
          out[op++] = b;
        }
        while (k < len) {
          if (op === windowEnd) windowFull();
          if (pos >= readEnd) room(8);
          const n = Math.min(len - k, readEnd - pos, windowEnd - op);
          grow(n);
          out.set(input.subarray(pos, pos + n), op);
          op += n;
          pos += n;
          k += n;
        }
        continue;
      }
      let lit: Int32Array;
      let dist: Int32Array;
      if (type === 1) {
        lit = STRICT_FIXED_LIT;
        dist = STRICT_FIXED_DIST;
      } else if (type === 2) {
        const hlit = bits(5) + 257;
        const hdist = bits(5) + 1;
        const hclen = bits(4) + 4;
        if (hlit > 286 || hdist > 30) corrupt("bad table sizes");
        const cl = new Uint8Array(19);
        for (let i = 0; i < hclen; i++) cl[CL_ORDER[i]] = bits(3);
        const clTable = strictTable(cl, true);
        const total = hlit + hdist;
        const lengths = new Uint8Array(total + 138);
        let i = 0;
        while (i < total) {
          const s = symbol(clTable);
          if (s < 16) {
            lengths[i++] = s;
          } else {
            if (s === 16 && i === 0) corrupt("repeat with no previous length");
            const rep = s === 16 ? 3 + bits(2) : s === 17 ? 3 + bits(3) : 11 + bits(7);
            lengths.fill(s === 16 ? lengths[i - 1] : 0, i, i + rep);
            i += rep;
          }
        }
        if (i !== total) corrupt("code lengths overflow");
        lit = strictTable(lengths.subarray(0, hlit), false);
        dist = strictTable(lengths.subarray(hlit, total), false);
      } else {
        return corrupt("reserved block type");
      }
      for (;;) {
        const s = symbol(lit);
        if (s < 256) {
          if (op === windowEnd) windowFull();
          grow(1);
          out[op++] = s;
          continue;
        }
        if (s === 256) break;
        if (s > 285) corrupt("bad length");
        const li = s - 257;
        const len = LEN_BASE[li] + bits(LEN_EXTRA[li]);
        const di = symbol(dist);
        if (di > 29) corrupt("bad distance");
        const d = DIST_BASE[di] + bits(DIST_EXTRA[di]);
        grow(len);
        for (let k = 0; k < len; k++) {
          if (op === windowEnd) windowFull();
          out[op] = op >= d ? out[op - d] : 0;
          op++;
        }
      }
    }
    const drop = bitCount & 7;
    bitBuf >>>= drop;
    bitCount -= drop;
    const trailer = ((bits(8) << 24) | (bits(8) << 16) | (bits(8) << 8) | bits(8)) >>> 0;
    if (trailer !== adler32(out.subarray(0, op)) >>> 0) corrupt("Adler-32 mismatch");
    ended = true;
  } catch (err) {
    if (err !== STOP) throw err;
  }
  return { data: out.subarray(0, op), ended };
}

export { adler32, deflateRaw, EFFORT_DEFAULT, EFFORT_HIGH, EFFORT_TRIAL, zlibCompress, type Effort } from "./deflate.ts";
