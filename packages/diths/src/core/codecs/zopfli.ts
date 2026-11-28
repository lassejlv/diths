/**
 * Zopfli in pure TypeScript: a line-for-line port of the zopfli crate 0.8.4 (deflate.rs, squeeze.rs,
 * lz77.rs, hash.rs, cache.rs, blocksplitter.rs, katajainen.rs, symbols.rs, tree.rs, zlib.rs) at
 * Options::default(): 15 iterations, no early stop, at most 15 blocks. dith v0.8.1's --optimize
 * compresses its finalist PNG streams with zopfli::compress(Options::default(), Format::Zlib, slice)
 * and keeps the smaller of that and its own encoder (png_optimize.rs best_streams); zopfliZlib
 * returns the same bytes. Fed from a slice, std's io::copy hands the whole input to a single write,
 * so the crate compresses it as one chunk (its 1 MB BufWriter never splits it), and so does this.
 *
 * Arithmetic follows the crate: costs and block sizes are f64, the squeeze keeps its per-position
 * costs in a Vec<f32> (a Float32Array here), and every sum and comparison is in the same order.
 * The cost model takes log2 of integer symbol counts, and Rust's f64::log2 is the platform libm,
 * which differs between platforms and from every engine's Math.log2 in the last bit. log2 below
 * is correctly rounded (double-double), so it is the same everywhere. Of the integers up to 2^22,
 * glibc rounds 176 the other way (V8's Math.log2 813). One ulp of a symbol cost can only change a
 * tie between equally priced parses; on a 23 MB corpus where the cost model met such a count in
 * 10 inputs, every output was still byte-identical to the crate on Linux x86-64.
 */

import { f64FromWords, f64Hi, f64Lo } from "../math/f32.ts";
import { adler32 } from "./deflate.ts";
import { BitWriter } from "./huffman.ts";

const NUM_LL = 288;
const NUM_D = 32;
const WINDOW_SIZE = 32768;
const WINDOW_MASK = WINDOW_SIZE - 1;
const MAX_MATCH = 258;
const MIN_MATCH = 3;
const CACHE_LENGTH = 8;
const MAX_CHAIN_HITS = 8192;
const HASH_SHIFT = 5;
const HASH_MASK = 32767;
const ITERATIONS = 15;
const MAX_BLOCKS = 15;

const UNCOMPRESSED = 0;
const FIXED = 1;
const DYNAMIC = 2;
type BlockType = typeof UNCOMPRESSED | typeof FIXED | typeof DYNAMIC;

// symbols.rs, as tables indexed by length (3..=258) and distance (1..=32768).
const LENGTH_SYMBOL = new Uint16Array(NUM_LL);
const LENGTH_EXTRA_BITS = new Uint8Array(NUM_LL);
const LENGTH_EXTRA_VALUE = new Uint8Array(NUM_LL);
for (let length = MIN_MATCH; length <= MAX_MATCH; length++) {
  const v = length - MIN_MATCH;
  if (v < 8) {
    LENGTH_SYMBOL[length] = 257 + v;
  } else if (length === MAX_MATCH) {
    LENGTH_SYMBOL[length] = 285;
  } else {
    const high = 31 - Math.clz32(v);
    const extraBits = high - 2;
    LENGTH_SYMBOL[length] = 257 + 4 * (high - 1) + ((v >> extraBits) & 3);
    LENGTH_EXTRA_BITS[length] = extraBits;
    LENGTH_EXTRA_VALUE[length] = v & ((1 << extraBits) - 1);
  }
}
const DIST_SYMBOL = new Uint8Array(WINDOW_SIZE + 1);
const DIST_EXTRA_BITS = new Uint8Array(WINDOW_SIZE + 1);
const DIST_EXTRA_VALUE = new Uint16Array(WINDOW_SIZE + 1);
for (let dist = 1; dist <= WINDOW_SIZE; dist++) {
  if (dist < 5) {
    DIST_SYMBOL[dist] = dist - 1;
    continue;
  }
  const l = 31 - Math.clz32(dist - 1);
  DIST_SYMBOL[dist] = l * 2 + (((dist - 1) >> (l - 1)) & 1);
  DIST_EXTRA_BITS[dist] = l - 1;
  DIST_EXTRA_VALUE[dist] = (dist - (1 + (1 << l))) & ((1 << (l - 1)) - 1);
}
const LENGTH_SYMBOL_EXTRA_BITS = Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0);
const DIST_SYMBOL_EXTRA_BITS = Uint8Array.of(0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13);
/** The first distance of each distance symbol (squeeze.rs get_cost_model_min_cost). */
const DSYMBOLS = Uint16Array.of(1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577);
const CL_ORDER = Uint8Array.of(16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15);
const FIXED_LL_LENGTHS = Uint8Array.from({ length: NUM_LL }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8));
const FIXED_D_LENGTHS = new Uint8Array(NUM_D).fill(5);
/**
 * get_cost_fixed as symbol costs: the fixed tree's code lengths. All terms are small integers, so
 * the stat model's sum over these tables is exactly the crate's 7 + (lsym > 279) + 5 + dbits + lbits.
 */
const FIXED_LL_COSTS = Float64Array.from(FIXED_LL_LENGTHS);
const FIXED_D_COSTS = Float64Array.from(FIXED_D_LENGTHS);

// log2 of a positive integer, correctly rounded: n = 2^k * m with m in [sqrt(1/2), sqrt(2)],
// log2(m) = (2 / ln 2) * atanh((m - 1) / (m + 1)), all in double-double arithmetic.
const SPLITTER = 134217729;
const TWO_INV_LN2_HI = 2 * f64FromWords(0x3ff71547, 0x652b82fe);
const TWO_INV_LN2_LO = 2 * f64FromWords(0x3c7777d0, 0xffda0d24);
const ATANH_TERMS = 24;
/** 1 / (2k + 1) as double-doubles. */
const ODD_INV_HI = new Float64Array(ATANH_TERMS);
const ODD_INV_LO = new Float64Array(ATANH_TERMS);
let ddHi = 0;
let ddLo = 0;

/** ddHi + ddLo = a * b exactly (Dekker). */
function twoProd(a: number, b: number): void {
  const p = a * b;
  let t = SPLITTER * a;
  const ah = t - (t - a);
  const al = a - ah;
  t = SPLITTER * b;
  const bh = t - (t - b);
  const bl = b - bh;
  ddHi = p;
  ddLo = ah * bh - p + ah * bl + al * bh + al * bl;
}

/** ddHi + ddLo = (ah + al) * (bh + bl). */
function ddMul(ah: number, al: number, bh: number, bl: number): void {
  twoProd(ah, bh);
  const e = ddLo + (ah * bl + al * bh);
  const s = ddHi + e;
  ddLo = e - (s - ddHi);
  ddHi = s;
}

/** ddHi + ddLo = (ah + al) + (bh + bl). */
function ddAdd(ah: number, al: number, bh: number, bl: number): void {
  const s = ah + bh;
  const bb = s - ah;
  const e = ah - (s - bb) + (bh - bb) + (al + bl);
  ddHi = s + e;
  ddLo = e - (ddHi - s);
}

for (let k = 0; k < ATANH_TERMS; k++) {
  const d = 2 * k + 1;
  const hi = 1 / d;
  twoProd(hi, d);
  ODD_INV_HI[k] = hi;
  ODD_INV_LO[k] = (1 - ddHi - ddLo) / d;
}

function log2(n: number): number {
  const hi = f64Hi(n);
  let k = (hi >>> 20) - 1023;
  let m = f64FromWords((hi & 0x000fffff) | 0x3ff00000, f64Lo(n));
  if (m > Math.SQRT2) {
    m *= 0.5;
    k++;
  }
  // s = (m - 1) / (m + 1); m - 1 is exact, m + 1 is a two-sum.
  const num = m - 1;
  const dh = m + 1;
  const bb = dh - m;
  const dl = m - (dh - bb) + (1 - bb);
  const q = num / dh;
  twoProd(q, dh);
  const r = num - ddHi - ddLo - q * dl;
  const sh = q + r / dh;
  const sl = r / dh - (sh - q);
  ddMul(sh, sl, sh, sl);
  const s2h = ddHi;
  const s2l = ddLo;
  let accHi = ODD_INV_HI[ATANH_TERMS - 1];
  let accLo = ODD_INV_LO[ATANH_TERMS - 1];
  for (let i = ATANH_TERMS - 2; i >= 0; i--) {
    ddMul(accHi, accLo, s2h, s2l);
    ddAdd(ddHi, ddLo, ODD_INV_HI[i], ODD_INV_LO[i]);
    accHi = ddHi;
    accLo = ddLo;
  }
  ddMul(accHi, accLo, sh, sl);
  ddMul(ddHi, ddLo, TWO_INV_LN2_HI, TWO_INV_LN2_LO);
  ddAdd(k, 0, ddHi, ddLo);
  return ddHi + ddLo;
}

const IDENTITY = Uint16Array.from({ length: WINDOW_SIZE }, (_, i) => i);

/** hash.rs ZopfliHash: two rolling hash chains and the run length of equal bytes at each position. */
class ZopfliHash {
  head1: Int16Array = new Int16Array(65536);
  prev1: Uint16Array = new Uint16Array(WINDOW_SIZE);
  /** hashval as Option<u16>: -1 is None. */
  hashval1: Int32Array = new Int32Array(WINDOW_SIZE);
  val1 = 0;
  head2: Int16Array = new Int16Array(65536);
  prev2: Uint16Array = new Uint16Array(WINDOW_SIZE);
  hashval2: Int32Array = new Int32Array(WINDOW_SIZE);
  val2 = 0;
  same: Uint16Array = new Uint16Array(WINDOW_SIZE);

  reset(): void {
    this.prev1.set(IDENTITY);
    this.prev2.set(IDENTITY);
    this.hashval1.fill(-1);
    this.hashval2.fill(-1);
    this.head1.fill(-1);
    this.head2.fill(-1);
    this.val1 = 0;
    this.val2 = 0;
    this.same.fill(0);
  }

  warmup(arr: Uint8Array, pos: number, end: number): void {
    this.val1 = ((this.val1 << HASH_SHIFT) ^ arr[pos]) & HASH_MASK;
    if (pos + 1 < end) this.val1 = ((this.val1 << HASH_SHIFT) ^ arr[pos + 1]) & HASH_MASK;
  }

  /** Hash position pos of arr[..end]. */
  update(arr: Uint8Array, end: number, pos: number): void {
    this.val1 = ((this.val1 << HASH_SHIFT) ^ (pos + MIN_MATCH - 1 < end ? arr[pos + MIN_MATCH - 1] : 0)) & HASH_MASK;
    const hpos = pos & WINDOW_MASK;
    let val = this.val1;
    let head = this.head1[val];
    this.prev1[hpos] = head >= 0 && this.hashval1[head] === val ? head : hpos;
    this.hashval1[hpos] = val;
    this.head1[val] = hpos;

    let amount = 0;
    const same = this.same[(pos - 1) & WINDOW_MASK];
    if (same > 1) amount = same - 1;
    let another = pos + amount + 1;
    const byte = arr[pos];
    while (another < end && byte === arr[another] && amount < 65535) {
      amount++;
      another++;
    }
    this.same[hpos] = amount;

    val = this.val2 = ((amount - MIN_MATCH) & 255) ^ this.val1;
    head = this.head2[val];
    this.prev2[hpos] = head >= 0 && this.hashval2[head] === val ? head : hpos;
    this.hashval2[hpos] = val;
    this.head2[val] = hpos;
  }
}

/** lz77.rs Lz77Store: lit/len and dist pairs (dist 0 marks a literal) with chunked cumulative histograms. */
class Lz77Store {
  size = 0;
  litlens: Uint16Array;
  dists: Uint16Array;
  pos: Uint32Array;
  llSymbol: Uint16Array;
  dSymbol: Uint8Array;
  llCounts: Uint32Array;
  dCounts: Uint32Array;

  constructor(capacity = 1024) {
    this.litlens = new Uint16Array(capacity);
    this.dists = new Uint16Array(capacity);
    this.pos = new Uint32Array(capacity);
    this.llSymbol = new Uint16Array(capacity);
    this.dSymbol = new Uint8Array(capacity);
    this.llCounts = new Uint32Array(capacity + NUM_LL);
    this.dCounts = new Uint32Array(capacity + NUM_D);
  }

  reset(): void {
    this.size = 0;
  }

  private reserve(capacity: number): void {
    if (capacity <= this.litlens.length) return;
    const grow = <T extends Uint8Array | Uint16Array | Uint32Array>(old: T, next: T): T => {
      next.set(old);
      return next;
    };
    this.litlens = grow(this.litlens, new Uint16Array(capacity));
    this.dists = grow(this.dists, new Uint16Array(capacity));
    this.pos = grow(this.pos, new Uint32Array(capacity));
    this.llSymbol = grow(this.llSymbol, new Uint16Array(capacity));
    this.dSymbol = grow(this.dSymbol, new Uint8Array(capacity));
    this.llCounts = grow(this.llCounts, new Uint32Array(capacity + NUM_LL));
    this.dCounts = grow(this.dCounts, new Uint32Array(capacity + NUM_D));
  }

  copyFrom(other: Lz77Store): void {
    const size = other.size;
    this.reserve(size);
    this.size = size;
    this.litlens.set(other.litlens.subarray(0, size));
    this.dists.set(other.dists.subarray(0, size));
    this.pos.set(other.pos.subarray(0, size));
    this.llSymbol.set(other.llSymbol.subarray(0, size));
    this.dSymbol.set(other.dSymbol.subarray(0, size));
    this.llCounts.set(other.llCounts.subarray(0, Math.ceil(size / NUM_LL) * NUM_LL));
    this.dCounts.set(other.dCounts.subarray(0, Math.ceil(size / NUM_D) * NUM_D));
  }

  /** append_store_item / lit_len_dist. */
  append(litlen: number, dist: number, pos: number): void {
    const origsize = this.size;
    if (origsize === this.litlens.length) this.reserve(origsize * 2);
    const llstart = NUM_LL * Math.floor(origsize / NUM_LL);
    const dstart = NUM_D * Math.floor(origsize / NUM_D);
    if (origsize % NUM_LL === 0) {
      if (origsize === 0) this.llCounts.fill(0, 0, NUM_LL);
      else this.llCounts.copyWithin(origsize, origsize - NUM_LL, origsize);
    }
    if (origsize % NUM_D === 0) {
      if (origsize === 0) this.dCounts.fill(0, 0, NUM_D);
      else this.dCounts.copyWithin(origsize, origsize - NUM_D, origsize);
    }
    this.pos[origsize] = pos;
    this.litlens[origsize] = litlen;
    this.dists[origsize] = dist;
    if (dist === 0) {
      this.llSymbol[origsize] = litlen;
      this.dSymbol[origsize] = 0;
      this.llCounts[llstart + litlen]++;
    } else {
      const lenSym = LENGTH_SYMBOL[litlen];
      const distSym = DIST_SYMBOL[dist];
      this.llSymbol[origsize] = lenSym;
      this.dSymbol[origsize] = distSym;
      this.llCounts[llstart + lenSym]++;
      this.dCounts[dstart + distSym]++;
    }
    this.size = origsize + 1;
  }

  private histogramAt(lpos: number, ll: Uint32Array, d: Uint32Array): void {
    const llpos = NUM_LL * Math.floor(lpos / NUM_LL);
    const dpos = NUM_D * Math.floor(lpos / NUM_D);
    ll.set(this.llCounts.subarray(llpos, llpos + NUM_LL));
    let end = Math.min(llpos + NUM_LL, this.size);
    for (let i = lpos + 1; i < end; i++) ll[this.llSymbol[i]]--;
    d.set(this.dCounts.subarray(dpos, dpos + NUM_D));
    end = Math.min(dpos + NUM_D, this.size);
    for (let i = lpos + 1; i < end; i++) if (this.dists[i] !== 0) d[this.dSymbol[i]]--;
  }

  /** get_histogram: symbol counts of lstart..lend, without the end symbol. */
  histogram(lstart: number, lend: number, ll: Uint32Array, d: Uint32Array): void {
    if (lstart + NUM_LL * 3 > lend) {
      ll.fill(0);
      d.fill(0);
      for (let i = lstart; i < lend; i++) {
        ll[this.llSymbol[i]]++;
        if (this.dists[i] !== 0) d[this.dSymbol[i]]++;
      }
      return;
    }
    this.histogramAt(lend - 1, ll, d);
    if (lstart > 0) {
      this.histogramAt(lstart - 1, HIST_LL, HIST_D);
      for (let i = 0; i < NUM_LL; i++) ll[i] -= HIST_LL[i];
      for (let i = 0; i < NUM_D; i++) d[i] -= HIST_D[i];
    }
  }

  byteRange(lstart: number, lend: number): number {
    if (lstart === lend) return 0;
    const l = lend - 1;
    return this.pos[l] + (this.dists[l] === 0 ? 1 : this.litlens[l]) - this.pos[lstart];
  }
}

const HIST_LL = new Uint32Array(NUM_LL);
const HIST_D = new Uint32Array(NUM_D);

/** cache.rs ZopfliLongestMatchCache. A length above 0 with distance 0 marks an unfilled entry. */
interface MatchCache {
  length: Uint16Array;
  dist: Uint16Array;
  sublen: Uint8Array;
}

function newCache(blocksize: number): MatchCache {
  return { length: new Uint16Array(blocksize).fill(1), dist: new Uint16Array(blocksize), sublen: new Uint8Array(CACHE_LENGTH * blocksize * 3) };
}

function maxCachedSublen(cache: Uint8Array, pos: number): number {
  const start = CACHE_LENGTH * pos * 3;
  if (cache[start + 1] === 0 && cache[start + 2] === 0) return 0;
  return cache[start + (CACHE_LENGTH - 1) * 3] + 3;
}

function storeSublen(cache: Uint8Array, sublen: Uint16Array, pos: number, length: number): void {
  if (length < 3) return;
  const start = CACHE_LENGTH * pos * 3;
  let j = 0;
  let bestlength = 0;
  for (let i = 3; i <= length; i++) {
    if (i === length || sublen[i] !== sublen[i + 1]) {
      cache[start + j * 3] = i - 3;
      cache[start + j * 3 + 1] = sublen[i] & 255;
      cache[start + j * 3 + 2] = (sublen[i] >> 8) & 255;
      bestlength = i;
      j++;
      if (j >= CACHE_LENGTH) break;
    }
  }
  if (j < CACHE_LENGTH) cache[start + (CACHE_LENGTH - 1) * 3] = bestlength - 3;
}

function fetchSublen(cache: Uint8Array, pos: number, length: number, sublen: Uint16Array): void {
  if (length < 3) return;
  const start = CACHE_LENGTH * pos * 3;
  const maxlength = maxCachedSublen(cache, pos);
  let prevlength = 0;
  for (let j = 0; j < CACHE_LENGTH; j++) {
    const len = cache[start + j * 3] + 3;
    const dist = cache[start + j * 3 + 1] + 256 * cache[start + j * 3 + 2];
    sublen.fill(dist, prevlength, len + 1);
    if (len === maxlength) break;
    prevlength = len + 1;
  }
}

/**
 * lz77.rs find_longest_match, with the cache's try_get and store. Returns distance << 9 | length.
 * sublen, when given, receives the distance of the best match of every length up to the result.
 */
function findLongestMatch(
  lmc: MatchCache | null,
  h: ZopfliHash,
  arr: Uint8Array,
  pos: number,
  size: number,
  blockstart: number,
  limitIn: number,
  sublen: Uint16Array | null,
): number {
  let limit = limitIn;
  if (lmc !== null) {
    const lmcpos = pos - blockstart;
    const cachedLength = lmc.length[lmcpos];
    const cachedDist = lmc.dist[lmcpos];
    const available = cachedLength === 0 || cachedDist !== 0;
    const maxSublen = maxCachedSublen(lmc.sublen, lmcpos);
    const limitOk = limit === MAX_MATCH || cachedLength <= limit || (sublen !== null && maxSublen >= limit);
    if (limitOk && available) {
      if (sublen === null || cachedLength <= maxSublen) {
        const length = Math.min(cachedLength, limit);
        let distance = cachedDist;
        if (sublen !== null) {
          fetchSublen(lmc.sublen, lmcpos, length, sublen);
          distance = sublen[length];
        }
        return (distance << 9) | length;
      }
      limit = cachedLength;
    }
  }

  if (size - pos < MIN_MATCH) return 0;
  if (pos + limit > size) limit = size - pos;

  // find_longest_match_loop
  let prev = h.prev1;
  let onHash2 = false;
  const hashval2 = h.hashval2;
  const val2 = h.val2;
  const same = h.same;
  const hpos = pos & WINDOW_MASK;
  const same0 = same[hpos];
  let pp = hpos;
  let p = prev[pp];
  let dist = p < pp ? pp - p : WINDOW_SIZE - p + pp;
  let bestlength = 1;
  let bestdist = 0;
  let chainCounter = MAX_CHAIN_HITS;
  const arrayend = pos + limit;
  while (dist < WINDOW_SIZE && chainCounter > 0) {
    let currentlength = 0;
    if (dist > 0) {
      let scan = pos;
      let match = pos - dist;
      if (pos + bestlength >= size || arr[scan + bestlength] === arr[match + bestlength]) {
        if (same0 > 2 && arr[scan] === arr[match]) {
          const same1 = same[(pos - dist) & WINDOW_MASK];
          const skip = Math.min(same0, same1, limit);
          scan += skip;
          match += skip;
        }
        while (scan < arrayend && arr[scan] === arr[match]) {
          scan++;
          match++;
        }
        currentlength = scan - pos;
      }
      if (currentlength > bestlength) {
        if (sublen !== null) sublen.fill(dist, bestlength + 1, currentlength + 1);
        bestdist = dist;
        bestlength = currentlength;
        if (currentlength >= limit) break;
      }
    }
    if (!onHash2 && bestlength >= same0 && val2 === hashval2[p]) {
      onHash2 = true;
      prev = h.prev2;
    }
    pp = p;
    p = prev[p];
    if (p === pp) break;
    dist += p < pp ? pp - p : WINDOW_SIZE - p + pp;
    chainCounter--;
  }

  if (lmc !== null && sublen !== null) {
    const lmcpos = pos - blockstart;
    const available = lmc.length[lmcpos] === 0 || lmc.dist[lmcpos] !== 0;
    if (limit === MAX_MATCH && !available) {
      if (bestlength < MIN_MATCH) {
        lmc.dist[lmcpos] = 0;
        lmc.length[lmcpos] = 0;
      } else {
        lmc.dist[lmcpos] = bestdist;
        lmc.length[lmcpos] = bestlength;
      }
      storeSublen(lmc.sublen, sublen, lmcpos, bestlength);
    }
  }
  return (bestdist << 9) | bestlength;
}

/** get_length_score: a long distance costs a length's worth of extra bits. */
function lengthScore(length: number, distance: number): number {
  return distance > 1024 ? length - 1 : length;
}

/** Lz77Store::greedy: gzip-style LZ77 with one step of lazy matching. */
function greedy(store: Lz77Store, lmc: MatchCache | null, arr: Uint8Array, instart: number, inend: number, h: ZopfliHash): void {
  if (instart === inend) return;
  const windowstart = Math.max(instart - WINDOW_SIZE, 0);
  h.reset();
  h.warmup(arr, windowstart, inend);
  for (let i = windowstart; i < instart; i++) h.update(arr, inend, i);

  let i = instart;
  let prevLength = 0;
  let prevMatch = 0;
  let matchAvailable = false;
  while (i < inend) {
    h.update(arr, inend, i);
    const found = findLongestMatch(lmc, h, arr, i, inend, instart, MAX_MATCH, null);
    let dist = found >>> 9;
    let leng = found & 511;
    const score = lengthScore(leng, dist);
    const prevScore = lengthScore(prevLength, prevMatch);
    if (matchAvailable) {
      matchAvailable = false;
      if (score > prevScore + 1) {
        store.append(arr[i - 1], 0, i - 1);
        if (score >= MIN_MATCH && leng < MAX_MATCH) {
          matchAvailable = true;
          prevLength = leng;
          prevMatch = dist;
          i++;
          continue;
        }
      } else {
        leng = prevLength;
        dist = prevMatch;
        store.append(leng, dist, i - 1);
        for (let k = 2; k < leng; k++) {
          i++;
          h.update(arr, inend, i);
        }
        i++;
        continue;
      }
    } else if (score >= MIN_MATCH && leng < MAX_MATCH) {
      matchAvailable = true;
      prevLength = leng;
      prevMatch = dist;
      i++;
      continue;
    }

    if (score >= MIN_MATCH) {
      store.append(leng, dist, i);
    } else {
      leng = 1;
      store.append(arr[i], 0, i);
    }
    for (let k = 1; k < leng; k++) {
      i++;
      h.update(arr, inend, i);
    }
    i++;
  }
}

/** Lz77Store::follow_path: path holds the chosen lengths from the end of the block backwards. */
function followPath(
  store: Lz77Store,
  arr: Uint8Array,
  instart: number,
  inend: number,
  path: Uint16Array,
  pathLength: number,
  lmc: MatchCache,
  h: ZopfliHash,
): void {
  const windowstart = Math.max(instart - WINDOW_SIZE, 0);
  if (instart === inend) return;
  h.reset();
  h.warmup(arr, windowstart, inend);
  for (let i = windowstart; i < instart; i++) h.update(arr, inend, i);

  let pos = instart;
  for (let index = pathLength - 1; index >= 0; index--) {
    let length = path[index];
    h.update(arr, inend, pos);
    if (length >= MIN_MATCH) {
      const found = findLongestMatch(lmc, h, arr, pos, inend, instart, length, null);
      store.append(length, found >>> 9, pos);
    } else {
      length = 1;
      store.append(arr[pos], 0, pos);
    }
    for (let j = 1; j < length; j++) h.update(arr, inend, pos + j);
    pos += length;
  }
}

/** squeeze.rs SymbolStats. */
class SymbolStats {
  litlens: Uint32Array = new Uint32Array(NUM_LL);
  dists: Uint32Array = new Uint32Array(NUM_D);
  llSymbols: Float64Array = new Float64Array(NUM_LL);
  dSymbols: Float64Array = new Float64Array(NUM_D);

  copyFrom(other: SymbolStats): void {
    this.litlens.set(other.litlens);
    this.dists.set(other.dists);
    this.llSymbols.set(other.llSymbols);
    this.dSymbols.set(other.dSymbols);
  }

  clearFreqs(): void {
    this.litlens.fill(0);
    this.dists.fill(0);
  }

  calculateEntropy(): void {
    entropy(this.litlens, this.llSymbols);
    entropy(this.dists, this.dSymbols);
  }

  /** get_statistics: add the store's symbol counts, then recompute the costs. */
  addStatistics(store: Lz77Store): void {
    for (let i = 0; i < store.size; i++) {
      if (store.dists[i] === 0) {
        this.litlens[store.litlens[i]]++;
      } else {
        this.litlens[LENGTH_SYMBOL[store.litlens[i]]]++;
        this.dists[DIST_SYMBOL[store.dists[i]]]++;
      }
    }
    this.litlens[256] = 1;
    this.calculateEntropy();
  }

  randomizeFreqs(state: Uint32Array): void {
    randomizeFreqs(this.litlens, state);
    randomizeFreqs(this.dists, state);
    this.litlens[256] = 1;
  }
}

function entropy(count: Uint32Array, bitlengths: Float64Array): void {
  const n = count.length;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += count[i];
  const log2sum = log2(sum === 0 ? n : sum);
  for (let i = 0; i < n; i++) bitlengths[i] = count[i] === 0 ? log2sum : log2sum - log2(count[i]);
}

/** RanState::random_marsaglia on state = [m_w, m_z]. */
function randomMarsaglia(state: Uint32Array): number {
  state[1] = 36969 * (state[1] & 65535) + (state[1] >>> 16);
  state[0] = 18000 * (state[0] & 65535) + (state[0] >>> 16);
  return ((state[1] << 16) + state[0]) >>> 0;
}

function randomizeFreqs(freqs: Uint32Array, state: Uint32Array): void {
  const n = freqs.length;
  for (let i = 0; i < n; i++) {
    if ((randomMarsaglia(state) >>> 4) % 3 === 0) freqs[i] = freqs[randomMarsaglia(state) % n];
  }
}

/** get_cost_stat: bits of a literal (dist 0) or a match under per-symbol costs ll and d. */
function symbolCost(litlen: number, dist: number, ll: Float64Array, d: Float64Array): number {
  if (dist === 0) return ll[litlen];
  return LENGTH_EXTRA_BITS[litlen] + DIST_EXTRA_BITS[dist] + ll[LENGTH_SYMBOL[litlen]] + d[DIST_SYMBOL[dist]];
}

/** get_cost_model_min_cost. */
function minCost(ll: Float64Array, d: Float64Array): number {
  let bestlength = 0;
  let bestdist = 0;
  let mincost = Infinity;
  for (let i = 3; i < 259; i++) {
    const c = symbolCost(i, 1, ll, d);
    if (c < mincost) {
      bestlength = i;
      mincost = c;
    }
  }
  mincost = Infinity;
  for (let i = 0; i < DSYMBOLS.length; i++) {
    const c = symbolCost(3, DSYMBOLS[i], ll, d);
    if (c < mincost) {
      bestdist = DSYMBOLS[i];
      mincost = c;
    }
  }
  return symbolCost(bestlength, bestdist, ll, d);
}

/**
 * get_best_lengths: the forward pass of the squeeze, priced with per-symbol costs ll and d.
 * lengthArray[j] receives the length of the cheapest step reaching instart + j; returns the cost
 * of reaching inend. The cost model is written out in the loop so no engine leaves it uninlined.
 */
function bestLengths(
  lmc: MatchCache,
  arr: Uint8Array,
  instart: number,
  inend: number,
  ll: Float64Array,
  d: Float64Array,
  h: ZopfliHash,
  costs: Float32Array,
  lengthArray: Uint16Array,
): number {
  const blocksize = inend - instart;
  lengthArray.fill(0, 0, blocksize + 1);
  if (instart === inend) return 0;
  const windowstart = Math.max(instart - WINDOW_SIZE, 0);
  h.reset();
  h.warmup(arr, windowstart, inend);
  for (let i = windowstart; i < instart; i++) h.update(arr, inend, i);

  costs.fill(Infinity, 1, blocksize + 1);
  costs[0] = 0;
  const same = h.same;
  const sublen = new Uint16Array(MAX_MATCH + 1);
  const mincost = minCost(ll, d);
  const lengthCost = MATCH_LENGTH_COSTS;
  for (let k = MIN_MATCH; k <= MAX_MATCH; k++) lengthCost[k] = ll[LENGTH_SYMBOL[k]];
  let i = instart;
  while (i < inend) {
    let j = i - instart;
    h.update(arr, inend, i);

    // In a long run of one byte with MAX_MATCH bytes on either side, step MAX_MATCH at a time.
    if (same[i & WINDOW_MASK] > MAX_MATCH * 2 && i > instart + MAX_MATCH + 1 && i + MAX_MATCH * 2 + 1 < inend && same[(i - MAX_MATCH) & WINDOW_MASK] > MAX_MATCH) {
      const symbolcost = Math.fround(symbolCost(MAX_MATCH, 1, ll, d));
      for (let k = 0; k < MAX_MATCH; k++) {
        costs[j + MAX_MATCH] = costs[j] + symbolcost;
        lengthArray[j + MAX_MATCH] = MAX_MATCH;
        i++;
        j++;
        h.update(arr, inend, i);
      }
    }

    const leng = findLongestMatch(lmc, h, arr, i, inend, instart, MAX_MATCH, sublen) & 511;

    if (i < inend) {
      const newCost = ll[arr[i]] + costs[j];
      if (newCost < costs[j + 1]) {
        costs[j + 1] = newCost;
        lengthArray[j + 1] = 1;
      }
    }
    const kend = Math.min(leng, inend - i);
    const costj = costs[j];
    const mincostaddcostj = mincost + costj;
    let lastDist = -1;
    let distBits = 0;
    let distCost = 0;
    for (let k = 3; k <= kend; k++) {
      if (costs[j + k] <= mincostaddcostj) continue;
      const dist = sublen[k];
      if (dist !== lastDist) {
        lastDist = dist;
        distBits = DIST_EXTRA_BITS[dist];
        distCost = d[DIST_SYMBOL[dist]];
      }
      const newCost = LENGTH_EXTRA_BITS[k] + distBits + lengthCost[k] + distCost + costj;
      if (newCost < costs[j + k]) {
        costs[j + k] = newCost;
        lengthArray[j + k] = k;
      }
    }
    i++;
  }
  return costs[blocksize];
}

/** ll[LENGTH_SYMBOL[k]] for the current cost model. */
const MATCH_LENGTH_COSTS = new Float64Array(MAX_MATCH + 1);

/** trace: the lengths of the cheapest path, from the end backwards. Returns their count. */
function trace(size: number, lengthArray: Uint16Array, path: Uint16Array): number {
  let index = size;
  let n = 0;
  while (index > 0) {
    const length = lengthArray[index];
    path[n++] = length;
    index -= length;
  }
  return n;
}

/** Scratch for one block's squeeze runs. */
interface Squeeze {
  costs: Float32Array;
  lengthArray: Uint16Array;
  path: Uint16Array;
}

function newSqueeze(blocksize: number): Squeeze {
  return { costs: new Float32Array(blocksize + 1), lengthArray: new Uint16Array(blocksize + 1), path: new Uint16Array(blocksize) };
}

/** lz77_optimal_run, with the cost model given as per-symbol costs. */
function optimalRun(
  lmc: MatchCache,
  arr: Uint8Array,
  instart: number,
  inend: number,
  ll: Float64Array,
  d: Float64Array,
  store: Lz77Store,
  squeeze: Squeeze,
  h: ZopfliHash,
  h2: ZopfliHash,
): void {
  bestLengths(lmc, arr, instart, inend, ll, d, h, squeeze.costs, squeeze.lengthArray);
  const n = trace(inend - instart, squeeze.lengthArray, squeeze.path);
  followPath(store, arr, instart, inend, squeeze.path, n, lmc, h2);
}

/** lz77_optimal_fixed: the cheapest LZ77 parse under the fixed tree. */
function lz77OptimalFixed(arr: Uint8Array, instart: number, inend: number, store: Lz77Store, h: ZopfliHash, h2: ZopfliHash): void {
  optimalRun(newCache(inend - instart), arr, instart, inend, FIXED_LL_COSTS, FIXED_D_COSTS, store, newSqueeze(inend - instart), h, h2);
}

/** lz77_optimal: iterated squeeze runs, each priced with the statistics of the previous one. */
function lz77Optimal(arr: Uint8Array, instart: number, inend: number, h: ZopfliHash, h2: ZopfliHash): Lz77Store {
  const lmc = newCache(inend - instart);
  const currentstore = new Lz77Store();
  const outputstore = new Lz77Store();

  greedy(currentstore, lmc, arr, instart, inend, h2);
  const stats = new SymbolStats();
  stats.addStatistics(currentstore);

  const squeeze = newSqueeze(inend - instart);
  const beststats = new SymbolStats();
  const laststats = new SymbolStats();
  let bestcost = Infinity;
  let lastcost = 0;
  const ranState = Uint32Array.of(1, 2);
  let lastrandomstep = -1;

  for (let iteration = 0; iteration < ITERATIONS; iteration++) {
    currentstore.reset();
    optimalRun(lmc, arr, instart, inend, stats.llSymbols, stats.dSymbols, currentstore, squeeze, h, h2);
    const cost = calculateBlockSize(currentstore, 0, currentstore.size, DYNAMIC);
    if (cost < bestcost) {
      outputstore.copyFrom(currentstore);
      beststats.copyFrom(stats);
      bestcost = cost;
    }
    if (iteration === ITERATIONS - 1) break;

    laststats.copyFrom(stats);
    stats.clearFreqs();
    stats.addStatistics(currentstore);
    if (lastrandomstep !== -1) {
      // add_weighed_stat_freqs(stats, 1.0, laststats, 0.5); the Uint32Array store truncates like as usize.
      for (let i = 0; i < NUM_LL; i++) stats.litlens[i] = stats.litlens[i] + laststats.litlens[i] * 0.5;
      for (let i = 0; i < NUM_D; i++) stats.dists[i] = stats.dists[i] + laststats.dists[i] * 0.5;
      stats.litlens[256] = 1;
      stats.calculateEntropy();
    }
    if (iteration > 5 && Math.abs(cost - lastcost) < Number.EPSILON) {
      stats.copyFrom(beststats);
      stats.randomizeFreqs(ranState);
      stats.calculateEntropy();
      lastrandomstep = iteration;
    }
    lastcost = cost;
  }
  return outputstore;
}

// katajainen.rs: boundary package-merge (Katajainen, Moffat, Turpin) over a node pool.
const LEAF_KEYS = new Float64Array(NUM_LL);
const LEAF_WEIGHT = new Float64Array(NUM_LL);
const LEAF_SYMBOL = new Uint16Array(NUM_LL);
const LOOKAHEAD0 = new Int32Array(15);
const LOOKAHEAD1 = new Int32Array(15);
const CHAIN_COUNTS = new Int32Array(16);
/** Each of the at most 15 lists gets at most 2 chains per symbol, as in Zopfli's C pool. */
const MAX_NODES = 15 * 2 * NUM_LL;
const nodeWeight = new Float64Array(MAX_NODES);
const nodeCount = new Int32Array(MAX_NODES);
const nodeTail = new Int32Array(MAX_NODES);
let nodesUsed = 0;
let numLeaves = 0;

function newNode(weight: number, count: number, tail: number): number {
  nodeWeight[nodesUsed] = weight;
  nodeCount[nodesUsed] = count;
  nodeTail[nodesUsed] = tail;
  return nodesUsed++;
}

function boundaryPm(index: number): void {
  const lastCount = nodeCount[LOOKAHEAD1[index]];
  if (index === 0 && lastCount >= numLeaves) return;
  LOOKAHEAD0[index] = LOOKAHEAD1[index];
  if (index === 0) {
    LOOKAHEAD1[index] = newNode(LEAF_WEIGHT[lastCount], lastCount + 1, nodeTail[LOOKAHEAD0[index]]);
    return;
  }
  const weightSum = nodeWeight[LOOKAHEAD0[index - 1]] + nodeWeight[LOOKAHEAD1[index - 1]];
  if (lastCount < numLeaves && weightSum > LEAF_WEIGHT[lastCount]) {
    LOOKAHEAD1[index] = newNode(LEAF_WEIGHT[lastCount], lastCount + 1, nodeTail[LOOKAHEAD0[index]]);
  } else {
    LOOKAHEAD1[index] = newNode(weightSum, lastCount, LOOKAHEAD1[index - 1]);
    boundaryPm(index - 1);
    boundaryPm(index - 1);
  }
}

function boundaryPmFinal(index: number): void {
  const lastCount = nodeCount[LOOKAHEAD1[index]];
  const weightSum = nodeWeight[LOOKAHEAD0[index - 1]] + nodeWeight[LOOKAHEAD1[index - 1]];
  if (lastCount < numLeaves && weightSum > LEAF_WEIGHT[lastCount]) {
    LOOKAHEAD1[index] = newNode(0, lastCount + 1, nodeTail[LOOKAHEAD1[index]]);
  } else {
    nodeTail[LOOKAHEAD1[index]] = LOOKAHEAD1[index - 1];
  }
}

/** length_limited_code_lengths: Huffman code lengths of at most maxBits for frequencies, into out. */
function lengthLimitedCodeLengths(frequencies: Uint32Array, maxBitsIn: number, out: Uint8Array): void {
  const numFreqs = frequencies.length;
  out.fill(0, 0, numFreqs);
  let numSymbols = 0;
  for (let i = 0; i < numFreqs; i++) if (frequencies[i] !== 0) LEAF_KEYS[numSymbols++] = frequencies[i] * 512 + i;
  if (numSymbols <= 2) {
    for (let i = 0; i < numSymbols; i++) out[LEAF_KEYS[i] % 512] = 1;
    return;
  }
  // A stable sort by weight: the key breaks ties by symbol, as slice::sort keeps them in order.
  LEAF_KEYS.subarray(0, numSymbols).sort();
  for (let i = 0; i < numSymbols; i++) {
    const weight = Math.floor(LEAF_KEYS[i] / 512);
    LEAF_WEIGHT[i] = weight;
    LEAF_SYMBOL[i] = LEAF_KEYS[i] - weight * 512;
  }
  numLeaves = numSymbols;
  const maxBits = Math.min(numSymbols - 1, maxBitsIn);

  nodesUsed = 0;
  const node0 = newNode(LEAF_WEIGHT[0], 1, -1);
  const node1 = newNode(LEAF_WEIGHT[1], 2, -1);
  LOOKAHEAD0.fill(node0);
  LOOKAHEAD1.fill(node1);

  const runs = 2 * numSymbols - 4;
  for (let i = 0; i < runs - 1; i++) boundaryPm(maxBits - 1);
  boundaryPmFinal(maxBits - 1);

  // extract_bit_lengths
  CHAIN_COUNTS.fill(0);
  let end = 16;
  let ptr = 15;
  let value = 1;
  let node = LOOKAHEAD1[maxBits - 1];
  end--;
  CHAIN_COUNTS[end] = nodeCount[node];
  while (nodeTail[node] !== -1) {
    node = nodeTail[node];
    end--;
    CHAIN_COUNTS[end] = nodeCount[node];
  }
  let val = CHAIN_COUNTS[15];
  while (ptr >= end) {
    while (val > CHAIN_COUNTS[ptr - 1]) {
      out[LEAF_SYMBOL[val - 1]] = value;
      val--;
    }
    ptr--;
    value++;
  }
}

/** tree.rs lengths_to_symbols, with each code bit-reversed for an LSB-first writer. */
function lengthsToReversedCodes(lengths: Uint8Array, maxBits: number, out: Uint16Array): void {
  const blCount = new Uint16Array(maxBits + 1);
  const nextCode = new Uint16Array(maxBits + 1);
  for (let i = 0; i < lengths.length; i++) blCount[lengths[i]]++;
  let code = 0;
  blCount[0] = 0;
  for (let bits = 1; bits <= maxBits; bits++) {
    code = (code + blCount[bits - 1]) << 1;
    nextCode[bits] = code;
  }
  for (let i = 0; i < lengths.length; i++) {
    const len = lengths[i];
    if (len === 0) {
      out[i] = 0;
      continue;
    }
    let c = nextCode[len]++;
    let rev = 0;
    for (let b = 0; b < len; b++) {
      rev = (rev << 1) | (c & 1);
      c >>= 1;
    }
    out[i] = rev;
  }
}

/** optimize_huffman_for_rle: even out counts so the tree's run-length encoding gets shorter. */
function optimizeHuffmanForRle(counts: Uint32Array): void {
  let length = counts.length;
  for (;;) {
    if (length === 0) return;
    if (counts[length - 1] !== 0) break;
    length--;
  }
  GOOD_FOR_RLE.fill(0, 0, length);
  let symbol = counts[0];
  let stride = 0;
  for (let i = 0; i < length; i++) {
    if (counts[i] === symbol) {
      stride++;
    } else {
      if ((symbol === 0 && stride >= 5) || (symbol !== 0 && stride >= 7)) for (let k = 0; k < stride; k++) GOOD_FOR_RLE[i - k - 1] = 1;
      stride = 1;
      symbol = counts[i];
    }
  }

  stride = 0;
  let limit = counts[0];
  let sum = 0;
  for (let i = 0; i <= length; i++) {
    if (i === length || GOOD_FOR_RLE[i] || Math.abs(counts[i] - limit) >= 4) {
      if (stride >= 4 || (stride >= 3 && sum === 0)) {
        const count = sum === 0 ? 0 : Math.max(Math.floor((sum + Math.floor(stride / 2)) / stride), 1);
        counts.fill(count, i - stride, i);
      }
      stride = 0;
      sum = 0;
      if (length > 2 && i < length - 3) limit = Math.floor((counts[i] + counts[i + 1] + counts[i + 2] + counts[i + 3] + 2) / 4);
      else if (i < length) limit = counts[i];
      else limit = 0;
    }
    stride++;
    if (i !== length) sum += counts[i];
  }
}

const GOOD_FOR_RLE = new Uint8Array(NUM_LL);

/** Keep at least two distance codes for old zlib and some phone decoders. */
function patchDistanceCodesForBuggyDecoders(dLengths: Uint8Array): void {
  let numDistCodes = 0;
  for (let i = 0; i < 30; i++) if (dLengths[i] !== 0) numDistCodes++;
  if (numDistCodes === 0) {
    dLengths[0] = 1;
    dLengths[1] = 1;
  } else if (numDistCodes === 1) {
    dLengths[dLengths[0] !== 0 ? 1 : 0] = 1;
  }
}

function blockSymbolSizeSmall(ll: Uint8Array, d: Uint8Array, lz77: Lz77Store, lstart: number, lend: number): number {
  let result = 0;
  for (let i = lstart; i < lend; i++) {
    if (lz77.dists[i] === 0) {
      result += ll[lz77.litlens[i]];
    } else {
      const llSymbol = LENGTH_SYMBOL[lz77.litlens[i]];
      const dSymbol = DIST_SYMBOL[lz77.dists[i]];
      result += ll[llSymbol] + d[dSymbol] + LENGTH_SYMBOL_EXTRA_BITS[llSymbol - 257] + DIST_SYMBOL_EXTRA_BITS[dSymbol];
    }
  }
  return result + ll[256];
}

function blockSymbolSizeGivenCounts(
  llCounts: Uint32Array,
  dCounts: Uint32Array,
  ll: Uint8Array,
  d: Uint8Array,
  lz77: Lz77Store,
  lstart: number,
  lend: number,
): number {
  if (lstart + NUM_LL * 3 > lend) return blockSymbolSizeSmall(ll, d, lz77, lstart, lend);
  let result = 0;
  for (let i = 0; i < 256; i++) result += ll[i] * llCounts[i];
  for (let i = 257; i < 286; i++) result += ll[i] * llCounts[i] + LENGTH_SYMBOL_EXTRA_BITS[i - 257] * llCounts[i];
  for (let i = 0; i < 30; i++) result += d[i] * dCounts[i] + DIST_SYMBOL_EXTRA_BITS[i] * dCounts[i];
  return result + ll[256];
}

const SYMBOL_LL_COUNTS = new Uint32Array(NUM_LL);
const SYMBOL_D_COUNTS = new Uint32Array(NUM_D);

function blockSymbolSize(ll: Uint8Array, d: Uint8Array, lz77: Lz77Store, lstart: number, lend: number): number {
  if (lstart + NUM_LL * 3 > lend) return blockSymbolSizeSmall(ll, d, lz77, lstart, lend);
  lz77.histogram(lstart, lend, SYMBOL_LL_COUNTS, SYMBOL_D_COUNTS);
  return blockSymbolSizeGivenCounts(SYMBOL_LL_COUNTS, SYMBOL_D_COUNTS, ll, d, lz77, lstart, lend);
}

const CL_COUNTS = new Uint32Array(19);
const CL_LENGTHS = new Uint8Array(19);
const CL_CODES = new Uint16Array(19);
const RLE = new Uint8Array(NUM_LL + NUM_D);
const RLE_BITS = new Uint8Array(NUM_LL + NUM_D);

/**
 * encode_tree / encode_tree_no_output: the dynamic tree header with the given run-length codes
 * allowed. Writes it when w is given; returns its size in bits either way.
 */
function encodeTree(ll: Uint8Array, d: Uint8Array, use16: boolean, use17: boolean, use18: boolean, w: BitWriter | null): number {
  let hlit = 29;
  let hdist = 29;
  CL_COUNTS.fill(0);
  let rleLength = 0;
  while (hlit > 0 && ll[257 + hlit - 1] === 0) hlit--;
  while (hdist > 0 && d[1 + hdist - 1] === 0) hdist--;
  const hlit2 = hlit + 257;
  const lldTotal = hlit2 + hdist + 1;

  let i = 0;
  while (i < lldTotal) {
    const symbol = i < hlit2 ? ll[i] : d[i - hlit2];
    let count = 1;
    if (use16 || (symbol === 0 && (use17 || use18))) {
      let j = i + 1;
      let next = j < hlit2 ? ll[j] : d[j - hlit2];
      while (j < lldTotal && symbol === next) {
        count++;
        j++;
        next = j < hlit2 ? ll[j] : d[j - hlit2];
      }
    }
    i += count - 1;

    if (symbol === 0 && count >= 3) {
      if (use18) {
        while (count >= 11) {
          const count2 = count > 138 ? 138 : count;
          RLE[rleLength] = 18;
          RLE_BITS[rleLength++] = count2 - 11;
          CL_COUNTS[18]++;
          count -= count2;
        }
      }
      if (use17) {
        while (count >= 3) {
          const count2 = count > 10 ? 10 : count;
          RLE[rleLength] = 17;
          RLE_BITS[rleLength++] = count2 - 3;
          CL_COUNTS[17]++;
          count -= count2;
        }
      }
    }

    if (use16 && count >= 4) {
      count--;
      CL_COUNTS[symbol]++;
      RLE[rleLength] = symbol;
      RLE_BITS[rleLength++] = 0;
      while (count >= 3) {
        const count2 = count > 6 ? 6 : count;
        RLE[rleLength] = 16;
        RLE_BITS[rleLength++] = count2 - 3;
        CL_COUNTS[16]++;
        count -= count2;
      }
    }

    CL_COUNTS[symbol] += count;
    for (; count > 0; count--) {
      RLE[rleLength] = symbol;
      RLE_BITS[rleLength++] = 0;
    }
    i++;
  }

  lengthLimitedCodeLengths(CL_COUNTS, 7, CL_LENGTHS);
  let hclen = 15;
  while (hclen > 0 && CL_COUNTS[CL_ORDER[hclen + 4 - 1]] === 0) hclen--;

  if (w !== null) {
    lengthsToReversedCodes(CL_LENGTHS, 7, CL_CODES);
    w.put(hlit, 5);
    w.put(hdist, 5);
    w.put(hclen, 4);
    for (let k = 0; k < hclen + 4; k++) w.put(CL_LENGTHS[CL_ORDER[k]], 3);
    for (let k = 0; k < rleLength; k++) {
      const sym = RLE[k];
      w.put(CL_CODES[sym], CL_LENGTHS[sym]);
      if (sym === 16) w.put(RLE_BITS[k], 2);
      else if (sym === 17) w.put(RLE_BITS[k], 3);
      else if (sym === 18) w.put(RLE_BITS[k], 7);
    }
  }

  let resultSize = 14 + (hclen + 4) * 3;
  for (let k = 0; k < 19; k++) resultSize += CL_LENGTHS[k] * CL_COUNTS[k];
  return resultSize + CL_COUNTS[16] * 2 + CL_COUNTS[17] * 3 + CL_COUNTS[18] * 7;
}

/** calculate_tree_size: the smallest encoding of the tree over the eight run-length options. */
function treeSize(ll: Uint8Array, d: Uint8Array): number {
  let best = Infinity;
  for (let i = 0; i < 8; i++) best = Math.min(best, encodeTree(ll, d, (i & 1) !== 0, (i & 2) !== 0, (i & 4) !== 0, null));
  return best;
}

function addDynamicTree(ll: Uint8Array, d: Uint8Array, w: BitWriter): void {
  let best = 0;
  let bestsize = 0;
  for (let i = 0; i < 8; i++) {
    const size = encodeTree(ll, d, (i & 1) !== 0, (i & 2) !== 0, (i & 4) !== 0, null);
    if (bestsize === 0 || size < bestsize) {
      bestsize = size;
      best = i;
    }
  }
  encodeTree(ll, d, (best & 1) !== 0, (best & 2) !== 0, (best & 4) !== 0, w);
}

const DYN_LL_COUNTS = new Uint32Array(NUM_LL);
const DYN_D_COUNTS = new Uint32Array(NUM_D);
const RLE_LL_COUNTS = new Uint32Array(NUM_LL);
const RLE_D_COUNTS = new Uint32Array(NUM_D);
const RLE_LL_LENGTHS = new Uint8Array(NUM_LL);
const RLE_D_LENGTHS = new Uint8Array(NUM_D);
const COST_LL_LENGTHS = new Uint8Array(NUM_LL);
const COST_D_LENGTHS = new Uint8Array(NUM_D);

/**
 * get_dynamic_lengths with try_optimize_huffman_for_rle: code lengths for the block (written to ll
 * and d) and the size of its tree and data in bits, without the 3-bit header.
 */
function dynamicLengths(lz77: Lz77Store, lstart: number, lend: number, ll: Uint8Array, d: Uint8Array): number {
  const llCounts = DYN_LL_COUNTS;
  const dCounts = DYN_D_COUNTS;
  lz77.histogram(lstart, lend, llCounts, dCounts);
  llCounts[256] = 1;
  lengthLimitedCodeLengths(llCounts, 15, ll);
  lengthLimitedCodeLengths(dCounts, 15, d);
  patchDistanceCodesForBuggyDecoders(d);

  RLE_LL_COUNTS.set(llCounts);
  RLE_D_COUNTS.set(dCounts);
  const treesize = treeSize(ll, d);
  const datasize = blockSymbolSizeGivenCounts(llCounts, dCounts, ll, d, lz77, lstart, lend);
  optimizeHuffmanForRle(RLE_LL_COUNTS);
  optimizeHuffmanForRle(RLE_D_COUNTS);
  lengthLimitedCodeLengths(RLE_LL_COUNTS, 15, RLE_LL_LENGTHS);
  lengthLimitedCodeLengths(RLE_D_COUNTS, 15, RLE_D_LENGTHS);
  patchDistanceCodesForBuggyDecoders(RLE_D_LENGTHS);
  const treesize2 = treeSize(RLE_LL_LENGTHS, RLE_D_LENGTHS);
  const datasize2 = blockSymbolSizeGivenCounts(llCounts, dCounts, RLE_LL_LENGTHS, RLE_D_LENGTHS, lz77, lstart, lend);
  if (treesize2 + datasize2 < treesize + datasize) {
    ll.set(RLE_LL_LENGTHS);
    d.set(RLE_D_LENGTHS);
    return treesize2 + datasize2;
  }
  return treesize + datasize;
}

/** calculate_block_size: bits of lstart..lend as one block of the given type. */
function calculateBlockSize(lz77: Lz77Store, lstart: number, lend: number, btype: BlockType): number {
  if (btype === UNCOMPRESSED) {
    const length = lz77.byteRange(lstart, lend);
    const rem = length % 65535;
    const blocks = Math.floor(length / 65535) + (rem > 0 ? 1 : 0);
    return blocks * 5 * 8 + length * 8;
  }
  if (btype === FIXED) return 3 + blockSymbolSize(FIXED_LL_LENGTHS, FIXED_D_LENGTHS, lz77, lstart, lend);
  return dynamicLengths(lz77, lstart, lend, COST_LL_LENGTHS, COST_D_LENGTHS) + 3;
}

function calculateBlockSizeAutoType(lz77: Lz77Store, lstart: number, lend: number): number {
  const uncompressedcost = calculateBlockSize(lz77, lstart, lend, UNCOMPRESSED);
  const fixedcost = lz77.size > 1000 ? uncompressedcost : calculateBlockSize(lz77, lstart, lend, FIXED);
  const dyncost = calculateBlockSize(lz77, lstart, lend, DYNAMIC);
  return Math.min(uncompressedcost, fixedcost, dyncost);
}

/** blocksplitter.rs find_minimum over estimate_cost(lstart, i) + estimate_cost(i, lend), i in start..end. */
function findMinimum(lz77: Lz77Store, lstart: number, lend: number, startIn: number, endIn: number): [number, number] {
  if (endIn - startIn < 1024) {
    let best = Infinity;
    let result = startIn;
    for (let i = startIn; i < endIn; i++) {
      const v = calculateBlockSizeAutoType(lz77, lstart, i) + calculateBlockSizeAutoType(lz77, i, lend);
      if (v < best) {
        best = v;
        result = i;
      }
    }
    return [result, best];
  }
  const NUM = 9;
  let start = startIn;
  let end = endIn;
  const p = new Float64Array(NUM);
  const vp = new Float64Array(NUM);
  let lastbest = Infinity;
  let pos = start;
  while (end - start > NUM) {
    let besti = 0;
    let best = Infinity;
    const multiplier = Math.floor((end - start) / (NUM + 1));
    for (let i = 0; i < NUM; i++) {
      p[i] = start + (i + 1) * multiplier;
      vp[i] = calculateBlockSizeAutoType(lz77, lstart, p[i]) + calculateBlockSizeAutoType(lz77, p[i], lend);
      if (vp[i] < best) {
        best = vp[i];
        besti = i;
      }
    }
    if (best > lastbest) break;
    start = besti === 0 ? start : p[besti - 1];
    end = besti === NUM - 1 ? end : p[besti + 1];
    pos = p[besti];
    lastbest = best;
  }
  return [pos, lastbest];
}

/** blocksplit_lz77: split points (store indices) that lower the estimated cost, largest blocks first. */
function blocksplitLz77(lz77: Lz77Store, maxblocks: number): number[] {
  const splitpoints: number[] = [];
  if (lz77.size < 10) return splitpoints;
  let numblocks = 1;
  const done = new Uint8Array(lz77.size);
  let lstart = 0;
  let lend = lz77.size;
  while (maxblocks !== 0 && numblocks < maxblocks) {
    const [llpos, splitcost] = findMinimum(lz77, lstart, lend, lstart + 1, lend);
    const origcost = calculateBlockSizeAutoType(lz77, lstart, lend);
    if (splitcost > origcost || llpos === lstart + 1 || llpos === lend) {
      done[lstart] = 1;
    } else {
      splitpoints.push(llpos);
      splitpoints.sort((a, b) => a - b);
      numblocks++;
    }

    // find_largest_splittable_block
    let longest = 0;
    let found = false;
    let last = 0;
    for (const item of splitpoints) {
      if (done[last] === 0 && item - last > longest) {
        lstart = last;
        lend = item;
        found = true;
        longest = item - last;
      }
      last = item;
    }
    const end = lz77.size - 1;
    if (done[last] === 0 && end - last > longest) {
      lstart = last;
      lend = end;
      found = true;
    }
    if (!found || lend - lstart < 10) break;
  }
  return splitpoints;
}

/** blocksplit: split points (input positions) from a greedy parse of instart..inend. */
function blocksplit(arr: Uint8Array, instart: number, inend: number, maxblocks: number, h: ZopfliHash): number[] {
  const store = new Lz77Store();
  greedy(store, null, arr, instart, inend, h);
  const lz77splitpoints = blocksplitLz77(store, maxblocks);
  const splitpoints: number[] = [];
  let pos = instart;
  if (lz77splitpoints.length > 0) {
    for (let i = 0; i < store.size; i++) {
      if (lz77splitpoints[splitpoints.length] === i) {
        splitpoints.push(pos);
        if (splitpoints.length === lz77splitpoints.length) break;
      }
      pos += store.dists[i] === 0 ? 1 : store.litlens[i];
    }
  }
  return splitpoints;
}

function addNonCompressedBlock(w: BitWriter, finalBlock: boolean, arr: Uint8Array, instart: number, inend: number): void {
  const chunks = Math.ceil((inend - instart) / 65535);
  const blocks = finalBlock ? Math.max(chunks, 1) : chunks;
  for (let c = 0; c < blocks; c++) {
    const start = instart + c * 65535;
    const end = Math.min(start + 65535, inend);
    const blocksize = end - start;
    const nlen = ~blocksize & 0xffff;
    w.put(finalBlock && c === blocks - 1 ? 1 : 0, 1);
    w.put(0, 2);
    w.align();
    w.putBytes(Uint8Array.of(blocksize & 255, blocksize >> 8, nlen & 255, nlen >> 8));
    w.putBytes(arr.subarray(start, end));
  }
}

const BLOCK_LL_LENGTHS = new Uint8Array(NUM_LL);
const BLOCK_D_LENGTHS = new Uint8Array(NUM_D);
const BLOCK_LL_CODES = new Uint16Array(NUM_LL);
const BLOCK_D_CODES = new Uint16Array(NUM_D);

/** add_lz77_block: lstart..lend of lz77 as one block, with add_lz77_data and the end symbol. */
function addLz77Block(w: BitWriter, btype: BlockType, finalBlock: boolean, arr: Uint8Array, lz77: Lz77Store, lstart: number, lend: number): void {
  if (btype === UNCOMPRESSED) {
    const length = lz77.byteRange(lstart, lend);
    const pos = lstart === lend ? 0 : lz77.pos[lstart];
    addNonCompressedBlock(w, finalBlock, arr, pos, pos + length);
    return;
  }
  w.put(finalBlock ? 1 : 0, 1);
  let ll = FIXED_LL_LENGTHS;
  let d = FIXED_D_LENGTHS;
  if (btype === FIXED) {
    w.put(1, 2);
  } else {
    w.put(2, 2);
    ll = BLOCK_LL_LENGTHS;
    d = BLOCK_D_LENGTHS;
    dynamicLengths(lz77, lstart, lend, ll, d);
    addDynamicTree(ll, d, w);
  }
  const llCodes = BLOCK_LL_CODES;
  const dCodes = BLOCK_D_CODES;
  lengthsToReversedCodes(ll, 15, llCodes);
  lengthsToReversedCodes(d, 15, dCodes);
  for (let i = lstart; i < lend; i++) {
    const litlen = lz77.litlens[i];
    const dist = lz77.dists[i];
    if (dist === 0) {
      w.put(llCodes[litlen], ll[litlen]);
      continue;
    }
    const lls = LENGTH_SYMBOL[litlen];
    const ds = DIST_SYMBOL[dist];
    w.put(llCodes[lls], ll[lls]);
    w.put(LENGTH_EXTRA_VALUE[litlen], LENGTH_EXTRA_BITS[litlen]);
    w.put(dCodes[ds], d[ds]);
    w.put(DIST_EXTRA_VALUE[dist], DIST_EXTRA_BITS[dist]);
  }
  w.put(llCodes[256], ll[256]);
}

/** add_lz77_block_auto_type: the cheapest of a stored, fixed (re-parsed when promising) and dynamic block. */
function addLz77BlockAutoType(
  w: BitWriter,
  finalBlock: boolean,
  arr: Uint8Array,
  lz77: Lz77Store,
  lstart: number,
  lend: number,
  h: ZopfliHash,
  h2: ZopfliHash,
): void {
  const uncompressedcost = calculateBlockSize(lz77, lstart, lend, UNCOMPRESSED);
  let fixedcost = calculateBlockSize(lz77, lstart, lend, FIXED);
  const dyncost = calculateBlockSize(lz77, lstart, lend, DYNAMIC);
  const expensivefixed = lz77.size < 1000 || fixedcost <= dyncost * 1.1;

  if (lstart === lend) {
    w.put(finalBlock ? 1 : 0, 1);
    w.put(1, 2);
    w.put(0, 7);
    return;
  }
  const fixedstore = new Lz77Store();
  if (expensivefixed) {
    const instart = lz77.pos[lstart];
    const inend = instart + lz77.byteRange(lstart, lend);
    lz77OptimalFixed(arr, instart, inend, fixedstore, h, h2);
    fixedcost = calculateBlockSize(fixedstore, 0, fixedstore.size, FIXED);
  }

  if (uncompressedcost <= fixedcost && uncompressedcost <= dyncost) addLz77Block(w, UNCOMPRESSED, finalBlock, arr, lz77, lstart, lend);
  else if (fixedcost <= dyncost) {
    if (expensivefixed) addLz77Block(w, FIXED, finalBlock, arr, fixedstore, 0, fixedstore.size);
    else addLz77Block(w, FIXED, finalBlock, arr, lz77, lstart, lend);
  } else addLz77Block(w, DYNAMIC, finalBlock, arr, lz77, lstart, lend);
}

/** blocksplit_attempt: split, squeeze each block, try splitting the joined parse again, write the blocks. */
function blocksplitAttempt(w: BitWriter, finalBlock: boolean, arr: Uint8Array, instart: number, inend: number): void {
  const h = new ZopfliHash();
  const h2 = new ZopfliHash();
  let totalcost = 0;
  const lz77 = new Lz77Store();
  const splitpointsUncompressed = blocksplit(arr, instart, inend, MAX_BLOCKS, h);
  const npoints = splitpointsUncompressed.length;
  let splitpoints: number[] = [];

  const squeezeBlock = (start: number, end: number): void => {
    const store = lz77Optimal(arr, start, end, h, h2);
    totalcost += calculateBlockSizeAutoType(store, 0, store.size);
    for (let i = 0; i < store.size; i++) lz77.append(store.litlens[i], store.dists[i], store.pos[i]);
  };
  let last = instart;
  for (const item of splitpointsUncompressed) {
    squeezeBlock(last, item);
    splitpoints.push(lz77.size);
    last = item;
  }
  squeezeBlock(last, inend);

  if (npoints > 1) {
    const splitpoints2 = blocksplitLz77(lz77, MAX_BLOCKS);
    let totalcost2 = 0;
    let last2 = 0;
    for (const item of splitpoints2) {
      totalcost2 += calculateBlockSizeAutoType(lz77, last2, item);
      last2 = item;
    }
    totalcost2 += calculateBlockSizeAutoType(lz77, last2, lz77.size);
    if (totalcost2 < totalcost) splitpoints = splitpoints2;
  }

  // add_all_blocks
  let lastBlock = 0;
  for (const item of splitpoints) {
    addLz77BlockAutoType(w, false, arr, lz77, lastBlock, item, h, h2);
    lastBlock = item;
  }
  addLz77BlockAutoType(w, finalBlock, arr, lz77, lastBlock, lz77.size, h, h2);
}

/** Raw DEFLATE stream of data, as zopfli::compress(Options::default(), Format::Deflate, data). */
export function zopfliDeflate(data: Uint8Array): Uint8Array {
  const w = new BitWriter((data.length >> 1) + 64);
  blocksplitAttempt(w, true, data, 0, data.length);
  return w.finish();
}

/** zlib stream of data, as zopfli::compress(Options::default(), Format::Zlib, data). */
export function zopfliZlib(data: Uint8Array): Uint8Array {
  const w = new BitWriter((data.length >> 1) + 64);
  w.put(0x78, 8);
  w.put(0xda, 8);
  blocksplitAttempt(w, true, data, 0, data.length);
  w.align();
  const a = adler32(data);
  w.putBytes(Uint8Array.of(a >>> 24, (a >>> 16) & 255, (a >>> 8) & 255, a & 255));
  return w.finish();
}
