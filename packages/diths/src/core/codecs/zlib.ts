/**
 * zlib (RFC 1950/1951) in pure TypeScript, synchronous so encoders keep the public API's sync
 * `encode()`.
 *
 * - `inflate`/`zlibDecompress`: a complete decoder (stored, fixed and dynamic blocks).
 * - `zlibCompress`: a small LZ77 + dynamic Huffman encoder. Its output decodes to the same bytes,
 *   but is not byte-identical to dith's deflate.rs; thread (b) ports deflate.rs for that.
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

/** Adler-32. */
export function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; ) {
    const end = Math.min(i + 5552, bytes.length);
    for (; i < end; i++) {
      a += bytes[i];
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

class BitWriter {
  buf = new Uint8Array(1 << 16);
  len = 0;
  acc = 0;
  n = 0;
  put(value: number, bits: number): void {
    this.acc |= value << this.n;
    this.n += bits;
    while (this.n >= 8) {
      this.byte(this.acc & 0xff);
      this.acc >>>= 8;
      this.n -= 8;
    }
  }
  byte(b: number): void {
    if (this.len === this.buf.length) {
      const bigger = new Uint8Array(this.buf.length * 2);
      bigger.set(this.buf);
      this.buf = bigger;
    }
    this.buf[this.len++] = b;
  }
  flush(): void {
    if (this.n > 0) this.byte(this.acc & 0xff);
    this.acc = 0;
    this.n = 0;
  }
}

/** Huffman code lengths limited to `limit` bits (heap build, then Kraft repair). */
function codeLengths(freq: Uint32Array, limit: number): Uint8Array {
  const n = freq.length;
  const lengths = new Uint8Array(n);
  const used: number[] = [];
  for (let i = 0; i < n; i++) if (freq[i]) used.push(i);
  if (used.length === 0) return lengths;
  if (used.length === 1) {
    lengths[used[0]] = 1;
    return lengths;
  }
  // Two-queue Huffman over symbols sorted by frequency.
  used.sort((a, b) => freq[a] - freq[b] || a - b);
  const weight: number[] = used.map((s) => freq[s]);
  const parent: number[] = Array.from({ length: used.length * 2 }, () => -1);
  const merged: number[] = [];
  let i = 0;
  let j = 0;
  const pick = () => (j >= merged.length || (i < used.length && weight[i] <= weight[merged[j]]) ? i++ : merged[j++]);
  for (let node = used.length; node < used.length * 2 - 1; node++) {
    const a = pick();
    const b = pick();
    weight[node] = weight[a] + weight[b];
    parent[a] = node;
    parent[b] = node;
    merged.push(node);
  }
  const depth = new Uint8Array(used.length * 2);
  for (let node = used.length * 2 - 3; node >= 0; node--) depth[node] = depth[parent[node]] + 1;
  const count = new Uint32Array(64);
  for (let k = 0; k < used.length; k++) count[Math.min(depth[k], 63)]++;
  // Fold lengths over the limit, then restore the Kraft equality (as zlib's gen_bitlen does).
  let overflow = 0;
  for (let b = limit + 1; b < 64; b++) {
    overflow += count[b];
    count[limit] += count[b];
    count[b] = 0;
  }
  let kraft = 0;
  for (let b = 1; b <= limit; b++) kraft += count[b] * 2 ** (limit - b);
  while (kraft > 2 ** limit) {
    let b = limit - 1;
    while (!count[b]) b--;
    count[b]--;
    count[b + 1] += 2;
    count[limit]--;
    kraft -= 1;
  }
  void overflow;
  // Longest codes to the least frequent symbols.
  let k = 0;
  for (let b = limit; b >= 1; b--) for (let c = 0; c < count[b]; c++) lengths[used[k++]] = b;
  return lengths;
}

function canonicalCodes(lengths: Uint8Array): Uint16Array {
  const blCount = new Uint16Array(16);
  for (const l of lengths) blCount[l]++;
  blCount[0] = 0;
  const next = new Uint16Array(16);
  for (let b = 1, code = 0; b < 16; b++) {
    code = (code + blCount[b - 1]) << 1;
    next[b] = code;
  }
  const codes = new Uint16Array(lengths.length);
  for (let s = 0; s < lengths.length; s++) {
    const len = lengths[s];
    if (!len) continue;
    let code = next[len]++;
    let rev = 0;
    for (let i = 0; i < len; i++) {
      rev = (rev << 1) | (code & 1);
      code >>= 1;
    }
    codes[s] = rev;
  }
  return codes;
}

const LEN_CODE = new Uint16Array(259);
for (let c = 0; c < 29; c++) for (let l = LEN_BASE[c]; l < LEN_BASE[c] + (1 << LEN_EXTRA[c]) && l <= 258; l++) LEN_CODE[l] = c;
LEN_CODE[258] = 28;
function distCode(d: number): number {
  let c = 0;
  while (c < 29 && DIST_BASE[c + 1] <= d) c++;
  return c;
}

const WINDOW = 32768;
const HASH_BITS = 15;
const MAX_CHAIN = 48;
const BLOCK_SYMBOLS = 1 << 15;

/** Raw DEFLATE: hash-chain LZ77 with one-step lazy matching, dynamic Huffman blocks. */
export function deflate(input: Uint8Array): Uint8Array {
  const w = new BitWriter();
  const head = new Int32Array(1 << HASH_BITS).fill(-1);
  const prev = new Int32Array(WINDOW);
  const lits = new Uint16Array(BLOCK_SYMBOLS);
  const dists = new Uint16Array(BLOCK_SYMBOLS);
  let nsym = 0;
  const n = input.length;
  const hash = (p: number) => (((input[p] << 10) ^ (input[p + 1] << 5) ^ input[p + 2]) & ((1 << HASH_BITS) - 1));
  const insert = (p: number) => {
    if (p + 2 >= n) return;
    const h = hash(p);
    prev[p & (WINDOW - 1)] = head[h];
    head[h] = p;
  };
  const longest = (p: number): [number, number] => {
    let bestLen = 0;
    let bestDist = 0;
    if (p + 2 >= n) return [0, 0];
    const max = Math.min(258, n - p);
    let cand = head[hash(p)];
    for (let chain = 0; cand >= 0 && p - cand <= WINDOW - 1 && chain < MAX_CHAIN; chain++) {
      if (input[cand + bestLen] === input[p + bestLen]) {
        let l = 0;
        while (l < max && input[cand + l] === input[p + l]) l++;
        if (l > bestLen) {
          bestLen = l;
          bestDist = p - cand;
          if (l === max) break;
        }
      }
      const nextCand = prev[cand & (WINDOW - 1)];
      if (nextCand >= cand) break;
      cand = nextCand;
    }
    return bestLen >= 3 ? [bestLen, bestDist] : [0, 0];
  };
  const flushBlock = (final: boolean) => {
    const litFreq = new Uint32Array(286);
    const distFreq = new Uint32Array(30);
    for (let s = 0; s < nsym; s++) {
      if (dists[s] === 0) litFreq[lits[s]]++;
      else {
        litFreq[257 + LEN_CODE[lits[s]]]++;
        distFreq[distCode(dists[s])]++;
      }
    }
    litFreq[256] = 1;
    const litLen = codeLengths(litFreq, 15);
    const distLen = codeLengths(distFreq, 15);
    if (!distLen.some(Boolean)) distLen[0] = 1;
    let hlit = 286;
    while (hlit > 257 && !litLen[hlit - 1]) hlit--;
    let hdist = 30;
    while (hdist > 1 && !distLen[hdist - 1]) hdist--;
    const all = new Uint8Array(hlit + hdist);
    all.set(litLen.subarray(0, hlit));
    all.set(distLen.subarray(0, hdist), hlit);
    // Run-length encode the code lengths with symbols 16, 17 and 18.
    const rle: number[] = [];
    for (let i = 0; i < all.length; ) {
      let run = 1;
      while (i + run < all.length && all[i + run] === all[i]) run++;
      if (all[i] === 0 && run >= 3) {
        const r = Math.min(run, 138);
        rle.push(r >= 11 ? 18 : 17, r >= 11 ? r - 11 : r - 3);
        i += r;
      } else if (all[i] !== 0 && run >= 4) {
        rle.push(all[i], -1);
        const r = Math.min(run - 1, 6);
        rle.push(16, r - 3);
        i += r + 1;
      } else {
        rle.push(all[i], -1);
        i++;
      }
    }
    const clFreq = new Uint32Array(19);
    for (let k = 0; k < rle.length; k += 2) clFreq[rle[k]]++;
    // zlib rejects an incomplete code-length code, so never let it have a single symbol.
    if (clFreq.filter(Boolean).length < 2) clFreq[clFreq[0] ? 1 : 0]++;
    const clLen = codeLengths(clFreq, 7);
    let hclen = 19;
    while (hclen > 4 && !clLen[CL_ORDER[hclen - 1]]) hclen--;
    const litCodes = canonicalCodes(litLen);
    const distCodes = canonicalCodes(distLen);
    const clCodes = canonicalCodes(clLen);
    w.put(final ? 1 : 0, 1);
    w.put(2, 2);
    w.put(hlit - 257, 5);
    w.put(hdist - 1, 5);
    w.put(hclen - 4, 4);
    for (let k = 0; k < hclen; k++) w.put(clLen[CL_ORDER[k]], 3);
    for (let k = 0; k < rle.length; k += 2) {
      const s = rle[k];
      w.put(clCodes[s], clLen[s]);
      if (s === 16) w.put(rle[k + 1], 2);
      else if (s === 17) w.put(rle[k + 1], 3);
      else if (s === 18) w.put(rle[k + 1], 7);
    }
    for (let s = 0; s < nsym; s++) {
      if (dists[s] === 0) {
        w.put(litCodes[lits[s]], litLen[lits[s]]);
        continue;
      }
      const len = lits[s];
      const lc = LEN_CODE[len];
      w.put(litCodes[257 + lc], litLen[257 + lc]);
      if (LEN_EXTRA[lc]) w.put(len - LEN_BASE[lc], LEN_EXTRA[lc]);
      const d = dists[s];
      const dc = distCode(d);
      w.put(distCodes[dc], distLen[dc]);
      if (DIST_EXTRA[dc]) w.put(d - DIST_BASE[dc], DIST_EXTRA[dc]);
    }
    w.put(litCodes[256], litLen[256]);
    nsym = 0;
  };
  let p = 0;
  while (p < n) {
    let [len, dist] = longest(p);
    if (len > 0 && len < 32 && p + 1 < n) {
      const [len2] = longest(p + 1);
      if (len2 > len) {
        insert(p);
        lits[nsym] = input[p];
        dists[nsym++] = 0;
        p++;
        [len, dist] = longest(p);
      }
    }
    if (len > 0) {
      lits[nsym] = len;
      dists[nsym++] = dist;
      for (let k = 0; k < len; k++) insert(p + k);
      p += len;
    } else {
      insert(p);
      lits[nsym] = input[p];
      dists[nsym++] = 0;
      p++;
    }
    if (nsym >= BLOCK_SYMBOLS - 2) flushBlock(false);
  }
  flushBlock(true);
  w.flush();
  return w.buf.slice(0, w.len);
}

/** A zlib stream: header, DEFLATE data, Adler-32. */
export function zlibCompress(input: Uint8Array): Uint8Array {
  const body = deflate(input);
  const out = new Uint8Array(body.length + 6);
  out[0] = 0x78;
  out[1] = 0x9c;
  out.set(body, 2);
  const a = adler32(input);
  out[body.length + 2] = a >>> 24;
  out[body.length + 3] = (a >>> 16) & 255;
  out[body.length + 4] = (a >>> 8) & 255;
  out[body.length + 5] = a & 255;
  return out;
}
