/**
 * zlib (RFC 1950/1951) in pure TypeScript, synchronous so encoders keep the public API's sync
 * `encode()`.
 *
 * - `inflate`/`zlibDecompress`: a complete decoder (stored, fixed and dynamic blocks).
 * - zlibCompress/adler32: dith's own DEFLATE encoder (deflate.ts, a port of deflate.rs),
 *   byte-identical to dith v0.8.1.
 */

import { DithError } from "../errors.ts";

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

export { adler32, deflateRaw, EFFORT_DEFAULT, EFFORT_HIGH, EFFORT_TRIAL, zlibCompress, type Effort } from "./deflate.ts";
