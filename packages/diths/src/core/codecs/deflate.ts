/**
 * deflate.rs: dith's near-optimal DEFLATE encoder for PNG image data. Candidate matches are found
 * once, literals and matches are chosen by minimum estimated bit cost, the stream is split into
 * blocks with their own Huffman codes, and costs are refined from each block's real statistics.
 * All cost arithmetic is fixed point and the work is split at fixed boundaries, so the bytes match
 * dith v0.8.1 exactly.
 */

import { BitWriter, ONE_BIT, canonicalCodes, codeLengthTokens, entropyQ8, huffmanLengths, symbolCostsQ8 } from "./huffman.ts";

const WINDOW = 1 << 15;
const MIN_MATCH = 3;
const MAX_MATCH = 258;
const NUM_LITLEN = 286;
const NUM_DIST = 30;
const END_OF_BLOCK = 256;
const MAX_CODE_LENGTH = 15;
const MAX_CODE_LENGTH_CODE_LENGTH = 7;
const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const HASH3_BITS = 15;
const HASH4_BITS = 16;
const NO_POSITION = 0xffffffff;
/** Input bytes searched for matches as one unit (Rust's unit of parallel work). */
const SECTION = 1 << 16;
/** Matches are always tried at 1 to this many scanlines back. */
const TRACKED_ROWS = 8;
/** Short distances that are always tried: the periods of flat and ordered-dither rows. */
const TRACKED_NEAR = [1, 2, 4, 8];
/** A match at least this long is taken outright, without pricing the positions it covers. */
const NICE_MATCH = 128;
/** Input bytes per block before blocks with similar statistics are merged. */
const CHUNK = 4096;
/** Most positions priced in one dynamic-programming run. */
const SEGMENT = 1 << 17;
const DEFAULT_LENGTH_COST = 6 * ONE_BIT;
const DEFAULT_DISTANCE_COST = 5 * ONE_BIT;
const MAX_SYMBOL_COST = 16 * ONE_BIT;

/** How much work to spend on the search. */
export interface Effort {
  /** Hash-chain candidates examined per position. */
  chainLimit: number;
  /** Cost-model refinement passes after the first parse. */
  refinements: number;
}

/** Fast enough for default output. */
export const EFFORT_DEFAULT: Effort = { chainLimit: 32, refinements: 1 };
/** Cheap enough to rank many --optimize candidates. */
export const EFFORT_TRIAL: Effort = { chainLimit: 8, refinements: 0 };
/** Slower, for --optimize. */
export const EFFORT_HIGH: Effort = { chainLimit: 1024, refinements: 30 };

// length_code / distance_code as lookup tables: symbol, extra-bit count, extra bits.
const LENGTH_SYMBOL = new Uint16Array(MAX_MATCH + 1);
const LENGTH_EXTRA_BITS = new Uint8Array(MAX_MATCH + 1);
const LENGTH_EXTRA = new Uint8Array(MAX_MATCH + 1);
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
    LENGTH_EXTRA[length] = v & ((1 << extraBits) - 1);
  }
}
const DIST_SYMBOL = new Uint8Array(WINDOW + 1);
const DIST_EXTRA_BITS = new Uint8Array(WINDOW + 1);
const DIST_EXTRA = new Uint16Array(WINDOW + 1);
for (let distance = 1; distance <= WINDOW; distance++) {
  const v = distance - 1;
  if (v < 4) {
    DIST_SYMBOL[distance] = v;
  } else {
    const high = 31 - Math.clz32(v);
    const extraBits = high - 1;
    DIST_SYMBOL[distance] = 2 * high + ((v >> extraBits) & 1);
    DIST_EXTRA_BITS[distance] = extraBits;
    DIST_EXTRA[distance] = v & ((1 << extraBits) - 1);
  }
}

const FIXED_LITLEN = Uint8Array.from({ length: 288 }, (_, s) => (s >= 144 && s <= 255 ? 9 : s >= 256 && s <= 279 ? 7 : 8));
const FIXED_DIST = new Uint8Array(30).fill(5);

/** zlib Adler-32. */
export function adler32(data: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < data.length; ) {
    const end = Math.min(i + 5552, data.length);
    for (; i < end; i++) {
      a += data[i];
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/**
 * Compress data into a zlib stream (deflate.rs zlib_compress). "stride" is the distance between
 * vertically adjacent samples (the scanline length including its filter byte), or 0.
 */
export function zlibCompress(data: Uint8Array, stride = 0, effort: Effort = EFFORT_DEFAULT): Uint8Array {
  const w = new BitWriter((data.length >> 1) + 64);
  w.put(0x78, 8);
  w.put(0xda, 8);
  deflateInto(w, data, stride, effort);
  w.align();
  const a = adler32(data);
  w.putBytes(Uint8Array.of(a >>> 24, (a >>> 16) & 255, (a >>> 8) & 255, a & 255));
  return w.finish();
}

/** Raw DEFLATE stream of data. */
export function deflateRaw(data: Uint8Array, stride = 0, effort: Effort = EFFORT_DEFAULT): Uint8Array {
  const w = new BitWriter((data.length >> 1) + 64);
  deflateInto(w, data, stride, effort);
  return w.finish();
}

/**
 * Candidate matches at every position, found once and shared by every parse. Tokens pack a
 * match as length | distance << 16 (a literal never appears here). Position p's candidates are
 * tokens[starts[p] .. starts[p + 1]].
 */
interface Matches {
  starts: Uint32Array;
  tokens: Uint32Array;
}

function hash3(data: Uint8Array, i: number): number {
  const key = data[i] | (data[i + 1] << 8) | (data[i + 2] << 16);
  return Math.imul(key, 0x9e3779b1) >>> (32 - HASH3_BITS);
}

function hash4(data: Uint8Array, i: number): number {
  const key = data[i] | (data[i + 1] << 8) | (data[i + 2] << 16) | (data[i + 3] << 24);
  return Math.imul(key, 0x9e3779b1) >>> (32 - HASH4_BITS);
}

/** Length of the common prefix of data[a..] and data[b..], at most limit. */
function matchLength(data: Uint8Array, a: number, b: number, limit: number): number {
  let length = 0;
  while (length < limit && data[a + length] === data[b + length]) length++;
  return length;
}

function findMatches(data: Uint8Array, stride: number, chainLimit: number): Matches {
  const n = data.length;
  const starts = new Uint32Array(n + 1);
  let tokens = new Uint32Array(Math.max(n, 1024));
  let count = 0;
  const head3 = new Uint32Array(1 << HASH3_BITS);
  const head4 = new Uint32Array(1 << HASH4_BITS);
  const chain = new Uint32Array(WINDOW);
  const trackedSet = new Set<number>(TRACKED_NEAR);
  for (let rows = 1; rows <= TRACKED_ROWS; rows++) trackedSet.add(rows * stride);
  const tracked = Int32Array.from([...trackedSet].filter((d) => d > 0 && d <= WINDOW)).sort();
  const trackedEnds = new Int32Array(tracked.length);
  const mask = WINDOW - 1;

  for (let start = 0; start < n; start += SECTION) {
    const end = Math.min(start + SECTION, n);
    head3.fill(NO_POSITION);
    head4.fill(NO_POSITION);
    chain.fill(NO_POSITION);
    trackedEnds.fill(0);
    for (let i = Math.max(start - WINDOW, 0); i < start; i++) {
      if (i + 4 <= n) {
        head3[hash3(data, i)] = i;
        const h4 = hash4(data, i);
        chain[i & mask] = head4[h4];
        head4[h4] = i;
      }
    }
    let i = start;
    while (i < end) {
      starts[i] = count;
      if (i + MIN_MATCH > n) {
        i++;
        continue;
      }
      if (count + tracked.length + chainLimit + 2 > tokens.length) {
        const grown = new Uint32Array(tokens.length * 2);
        grown.set(tokens);
        tokens = grown;
      }
      const limit = Math.min(n - i, MAX_MATCH);
      const first = count;
      let longest = MIN_MATCH - 1;
      for (let k = 0; k < tracked.length; k++) {
        const distance = tracked[k];
        if (distance > i) break;
        let runEnd = trackedEnds[k];
        if (runEnd <= i) {
          runEnd = i + matchLength(data, i - distance, i, limit);
          if (runEnd === i + MAX_MATCH) {
            while (runEnd < n && data[runEnd] === data[runEnd - distance]) runEnd++;
          }
          trackedEnds[k] = runEnd;
        }
        const length = Math.min(runEnd - i, limit);
        if (length > longest) {
          longest = length;
          tokens[count++] = (length | (distance << 16)) >>> 0;
        }
      }
      const h3 = hash3(data, i);
      const h4 = i + 4 <= n ? hash4(data, i) : 0;
      if (longest < NICE_MATCH) {
        const trackedEnd = count;
        let best = MIN_MATCH - 1;
        const candidate3 = head3[h3];
        if (candidate3 !== NO_POSITION && i - candidate3 <= WINDOW) {
          const length = matchLength(data, candidate3, i, limit);
          if (length >= MIN_MATCH) {
            best = length;
            const distance = i - candidate3;
            let dominated = false;
            for (let t = first; t < trackedEnd; t++) {
              const token = tokens[t];
              if (token >>> 16 <= distance && (token & 0xffff) >= length) {
                dominated = true;
                break;
              }
            }
            if (!dominated) tokens[count++] = (length | (distance << 16)) >>> 0;
          }
        }
        if (i + 4 <= n) {
          let candidate = head4[h4];
          for (let c = 0; c < chainLimit; c++) {
            if (candidate === NO_POSITION || best >= limit) break;
            const at = candidate;
            if (i - at > WINDOW) break;
            if (data[at + best] === data[i + best]) {
              const length = matchLength(data, at, i, limit);
              if (length > best) {
                best = length;
                const distance = i - at;
                let dominated = false;
                for (let t = first; t < trackedEnd; t++) {
                  const token = tokens[t];
                  if (token >>> 16 <= distance && (token & 0xffff) >= length) {
                    dominated = true;
                    break;
                  }
                }
                if (!dominated) tokens[count++] = (length | (distance << 16)) >>> 0;
              }
            }
            const next = chain[at & mask];
            if (next >= candidate) break;
            candidate = next;
          }
        }
      }
      if (i + 4 <= n) {
        head3[h3] = i;
        chain[i & mask] = head4[h4];
        head4[h4] = i;
      }
      i++;

      // max_by_key((length, Reverse(distance))): the longest, nearest of the nice matches.
      let niceLength = 0;
      let niceDistance = 0;
      for (let t = first; t < count; t++) {
        const length = tokens[t] & 0xffff;
        const distance = tokens[t] >>> 16;
        if (length >= NICE_MATCH && (length > niceLength || (length === niceLength && distance <= niceDistance))) {
          niceLength = length;
          niceDistance = distance;
        }
      }
      if (niceLength === 0) continue;
      const covered = Math.min(i - 1 + niceLength, end);
      if (count + (covered - i) > tokens.length) {
        const grown = new Uint32Array(Math.max(tokens.length * 2, count + (covered - i)));
        grown.set(tokens);
        tokens = grown;
      }
      let remaining = niceLength - 1;
      while (i < covered) {
        starts[i] = count;
        tokens[count++] = (remaining | (niceDistance << 16)) >>> 0;
        if (i + 4 <= n) {
          head3[hash3(data, i)] = i;
          const h = hash4(data, i);
          chain[i & mask] = head4[h];
          head4[h] = i;
        }
        remaining--;
        i++;
      }
    }
  }
  starts[n] = count;
  return { starts, tokens };
}

/** Symbol counts of one block. */
interface Histogram {
  litlen: Uint32Array;
  distance: Uint32Array;
}

function histogramOf(tokens: Uint32Array, count: number): Histogram {
  const litlen = new Uint32Array(NUM_LITLEN);
  const distance = new Uint32Array(NUM_DIST);
  for (let t = 0; t < count; t++) {
    const token = tokens[t];
    const d = token >>> 16;
    if (d === 0) {
      litlen[token]++;
    } else {
      litlen[LENGTH_SYMBOL[token & 0xffff]]++;
      distance[DIST_SYMBOL[d]]++;
    }
  }
  litlen[END_OF_BLOCK] = 1;
  return { litlen, distance };
}

function mergedHistogram(a: Histogram, b: Histogram): Histogram {
  const litlen = new Uint32Array(NUM_LITLEN);
  const distance = new Uint32Array(NUM_DIST);
  for (let s = 0; s < NUM_LITLEN; s++) litlen[s] = a.litlen[s] + b.litlen[s];
  for (let s = 0; s < NUM_DIST; s++) distance[s] = a.distance[s] + b.distance[s];
  litlen[END_OF_BLOCK] = 1;
  return { litlen, distance };
}

/** Estimated size in 1/256 bit units of a block with these counts, Huffman tables included. */
function estimatedCost(h: Histogram): number {
  let used = 0;
  for (let s = 0; s < NUM_LITLEN; s++) if (h.litlen[s] > 0) used++;
  for (let s = 0; s < NUM_DIST; s++) if (h.distance[s] > 0) used++;
  return entropyQ8(h.litlen) + entropyQ8(h.distance) + ONE_BIT * (60 + 4 * used);
}

/** Estimated bit costs, in 1/256 bit units, used to choose between literals and matches. */
interface CostModel {
  literal: Uint32Array;
  /** Cost of a match length including its extra bits, indexed by length. */
  length: Uint32Array;
  /** Cost of a distance symbol including its extra bits. */
  distance: Uint32Array;
}

function costModel(literal: ArrayLike<number>, lengthSymbols: ArrayLike<number>, lengthOffset: number, distanceSymbols: ArrayLike<number>): CostModel {
  const model: CostModel = { literal: new Uint32Array(256), length: new Uint32Array(MAX_MATCH + 1), distance: new Uint32Array(NUM_DIST) };
  for (let s = 0; s < 256; s++) model.literal[s] = literal[s];
  for (let length = MIN_MATCH; length <= MAX_MATCH; length++) {
    model.length[length] = lengthSymbols[lengthOffset + LENGTH_SYMBOL[length] - 257] + LENGTH_EXTRA_BITS[length] * ONE_BIT;
  }
  for (let symbol = 0; symbol < NUM_DIST; symbol++) {
    model.distance[symbol] = distanceSymbols[symbol] + Math.max((symbol >> 1) - 1, 0) * ONE_BIT;
  }
  return model;
}

const DEFAULT_LENGTHS = new Uint32Array(NUM_LITLEN - 257).fill(DEFAULT_LENGTH_COST);
const DEFAULT_DISTANCES = new Uint32Array(NUM_DIST).fill(DEFAULT_DISTANCE_COST);

/** Literal costs from the byte frequencies of data[start..end], with flat guesses for matches. */
function initialModel(data: Uint8Array, start: number, end: number): CostModel {
  const counts = new Uint32Array(256);
  for (let i = start; i < end; i++) counts[data[i]]++;
  return costModel(symbolCostsQ8(counts, ONE_BIT, MAX_SYMBOL_COST), DEFAULT_LENGTHS, 0, DEFAULT_DISTANCES);
}

function histogramModel(h: Histogram): CostModel {
  const litlen = symbolCostsQ8(h.litlen, ONE_BIT, MAX_SYMBOL_COST);
  return costModel(litlen, litlen, 257, symbolCostsQ8(h.distance, ONE_BIT, MAX_SYMBOL_COST));
}

/** Reusable buffers for parse(). */
const scratch = {
  cost: new Uint32Array(0),
  steps: new Uint32Array(0),
  candCost: new Uint32Array(64),
  candToken: new Uint32Array(64),
};

/** Cheapest tokens for data[start..end] under model (packed like Matches, literals with distance 0). */
function parse(data: Uint8Array, matches: Matches, model: CostModel, start: number, end: number): Uint32Array {
  let out = new Uint32Array(Math.max((end - start) >> 1, 16));
  let count = 0;
  if (scratch.cost.length < Math.min(end - start, SEGMENT) + 1) {
    scratch.cost = new Uint32Array(Math.min(end - start, SEGMENT) + 1);
    scratch.steps = new Uint32Array(scratch.cost.length);
  }
  const { cost, steps } = scratch;
  const { starts, tokens } = matches;
  const literalCost = model.literal;
  const lengthCost = model.length;
  const distanceCost = model.distance;
  let segmentStart = start;
  while (segmentStart < end) {
    const segmentEnd = Math.min(segmentStart + SEGMENT, end);
    const len = segmentEnd - segmentStart;
    cost.fill(0xffffffff, 0, len + 1);
    steps.fill(0, 0, len + 1);
    cost[0] = 0;
    let i = 0;
    while (i < len) {
      const position = segmentStart + i;
      const here = cost[i];
      const byte = data[position];
      const literal = here + literalCost[byte];
      if (literal < cost[i + 1]) {
        cost[i + 1] = literal;
        steps[i + 1] = byte;
      }
      // Candidates ordered by distance cost, ties in list order (a stable insertion).
      let candidates = 0;
      const from = starts[position];
      const to = starts[position + 1];
      if (to - from > scratch.candCost.length) {
        scratch.candCost = new Uint32Array((to - from) * 2);
        scratch.candToken = new Uint32Array((to - from) * 2);
      }
      const candCost = scratch.candCost;
      const candToken = scratch.candToken;
      for (let t = from; t < to; t++) {
        const token = tokens[t];
        const c = distanceCost[DIST_SYMBOL[token >>> 16]];
        let at = candidates;
        while (at > 0 && candCost[at - 1] > c) {
          candCost[at] = candCost[at - 1];
          candToken[at] = candToken[at - 1];
          at--;
        }
        candCost[at] = c;
        candToken[at] = token;
        candidates++;
      }
      let nextLength = MIN_MATCH;
      let longest = 0;
      for (let k = 0; k < candidates; k++) {
        const token = candToken[k];
        const length = Math.min(token & 0xffff, len - i);
        if (length < nextLength) continue;
        const base = here + candCost[k];
        const distanceBits = token & 0xffff0000;
        for (let l = nextLength; l <= length; l++) {
          const c = base + lengthCost[l];
          if (c < cost[i + l]) {
            cost[i + l] = c;
            steps[i + l] = (distanceBits | l) >>> 0;
          }
        }
        nextLength = length + 1;
        longest = length;
      }
      i += longest >= NICE_MATCH ? longest : 1;
    }

    const first = count;
    let at = len;
    while (at > 0) {
      const step = steps[at];
      at -= step >>> 16 === 0 ? 1 : step & 0xffff;
      if (count === out.length) {
        const grown = new Uint32Array(out.length * 2);
        grown.set(out);
        out = grown;
      }
      out[count++] = step;
    }
    out.subarray(first, count).reverse();
    segmentStart = segmentEnd;
  }
  return out.subarray(0, count);
}

/** One DEFLATE block: the input range it covers and the smallest tokens found for it so far. */
interface Block {
  start: number;
  end: number;
  tokens: Uint32Array;
  histogram: Histogram;
  /** Exact size of the block as it would be written. */
  bits: number;
  /** Statistics of the latest parse when it was not the smallest; the next parse is priced with these. */
  latest: { histogram: Histogram; bits: number } | null;
  settled: boolean;
}

function newBlock(start: number, end: number, tokens: Uint32Array): Block {
  const histogram = histogramOf(tokens, tokens.length);
  return { start, end, tokens, histogram, bits: blockBits(histogram, end - start), latest: null, settled: false };
}

function refine(block: Block, data: Uint8Array, matches: Matches): void {
  if (block.settled) return;
  const statistics = block.latest ? block.latest.histogram : block.histogram;
  const previousBits = block.latest ? block.latest.bits : block.bits;
  const tokens = parse(data, matches, histogramModel(statistics), block.start, block.end);
  const histogram = histogramOf(tokens, tokens.length);
  const bits = blockBits(histogram, block.end - block.start);
  block.settled = bits === previousBits;
  if (bits < block.bits) {
    block.tokens = tokens;
    block.histogram = histogram;
    block.bits = bits;
    block.latest = null;
  } else {
    block.latest = { histogram, bits };
  }
}

function deflateInto(w: BitWriter, data: Uint8Array, stride: number, effort: Effort): void {
  if (data.length === 0) {
    w.put(0b011, 3);
    w.put(0, 7);
    return;
  }
  const matches = findMatches(data, stride, effort.chainLimit);
  let blocks: Block[] = [];
  for (let start = 0; start < data.length; start += CHUNK) {
    const end = Math.min(start + CHUNK, data.length);
    blocks.push(newBlock(start, end, parse(data, matches, initialModel(data, start, end), start, end)));
  }
  for (let r = 0; r < effort.refinements; r++) {
    blocks = mergeBlocks(blocks);
    if (blocks.every((block) => block.settled)) break;
    for (const block of blocks) refine(block, data, matches);
  }
  blocks = mergeBlocks(blocks);
  for (let i = 0; i < blocks.length; i++) writeBlock(w, data, blocks[i], i === blocks.length - 1);
}

/** A merge candidate, ordered as Rust's (saved, Reverse(a), b, merged, cost_a, cost_b) max-heap. */
type Merge = [saved: number, a: number, b: number, merged: number, costA: number, costB: number];

function mergeBefore(x: Merge, y: Merge): boolean {
  if (x[0] !== y[0]) return x[0] > y[0];
  if (x[1] !== y[1]) return x[1] < y[1];
  if (x[2] !== y[2]) return x[2] > y[2];
  if (x[3] !== y[3]) return x[3] > y[3];
  if (x[4] !== y[4]) return x[4] > y[4];
  return x[5] > y[5];
}

/** Merge neighbouring blocks, cheapest merge first, while one shared set of Huffman codes is estimated to be smaller than two. */
function mergeBlocks(blocks: Block[]): Block[] {
  const n = blocks.length;
  const slots: (Block | null)[] = blocks.slice();
  const costs = blocks.map((b) => estimatedCost(b.histogram));
  const next = Array.from({ length: n }, (_, i) => i + 1);
  const previous = Array.from({ length: n }, (_, i) => i - 1);
  const heap: Merge[] = [];
  const push = (m: Merge) => {
    let i = heap.length;
    heap.push(m);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!mergeBefore(heap[i], heap[p])) break;
      [heap[i], heap[p]] = [heap[p], heap[i]];
      i = p;
    }
  };
  const pop = (): Merge | undefined => {
    if (heap.length === 0) return undefined;
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= heap.length) break;
        const c = l + 1 < heap.length && mergeBefore(heap[l + 1], heap[l]) ? l + 1 : l;
        if (!mergeBefore(heap[c], heap[i])) break;
        [heap[c], heap[i]] = [heap[i], heap[c]];
        i = c;
      }
    }
    return top;
  };
  const offer = (a: number, b: number) => {
    const left = slots[a];
    const right = slots[b];
    if (!left || !right) return;
    const merged = estimatedCost(mergedHistogram(left.histogram, right.histogram));
    if (merged < costs[a] + costs[b]) push([costs[a] + costs[b] - merged, a, b, merged, costs[a], costs[b]]);
  };
  for (let a = 0; a + 1 < n; a++) offer(a, a + 1);
  for (let m = pop(); m; m = pop()) {
    const [, a, b, merged, costA, costB] = m;
    const left = slots[a];
    const right = slots[b];
    if (!left || !right || next[a] !== b) continue;
    if (costs[a] !== costA || costs[b] !== costB) continue;
    slots[b] = null;
    const tokens = new Uint32Array(left.tokens.length + right.tokens.length);
    tokens.set(left.tokens);
    tokens.set(right.tokens, left.tokens.length);
    left.end = right.end;
    left.histogram = mergedHistogram(left.histogram, right.histogram);
    left.tokens = tokens;
    left.bits = blockBits(left.histogram, left.end - left.start);
    left.latest = null;
    left.settled = false;
    costs[a] = merged;
    next[a] = next[b];
    if (next[b] < n) previous[next[b]] = a;
    if (previous[a] !== -1) offer(previous[a], a);
    if (next[a] < n) offer(a, next[a]);
  }
  return slots.filter((b): b is Block => b !== null);
}

/** The Huffman codes of a dynamic block and the size of its header. */
interface DynamicCodes {
  litlenLengths: Uint8Array;
  distanceLengths: Uint8Array;
  codeLengthLengths: Uint8Array;
  codeLengthTokens: number[];
  numCodeLengths: number;
  headerBits: number;
}

function dynamicCodes(h: Histogram): DynamicCodes {
  let litlenLengths = huffmanLengths(h.litlen, MAX_CODE_LENGTH);
  let distanceLengths = huffmanLengths(h.distance, MAX_CODE_LENGTH);
  // Some decoders reject a block with fewer than two distance codes.
  for (let symbol = 0; symbol < 2; symbol++) {
    let used = 0;
    for (let s = 0; s < NUM_DIST; s++) if (distanceLengths[s] > 0) used++;
    if (used < 2 && distanceLengths[symbol] === 0) distanceLengths[symbol] = 1;
  }
  let numLitlen = 257;
  for (let s = NUM_LITLEN - 1; s >= 0; s--) {
    if (litlenLengths[s] > 0) {
      numLitlen = Math.max(s + 1, 257);
      break;
    }
  }
  let numDistance = 1;
  for (let s = NUM_DIST - 1; s >= 0; s--) {
    if (distanceLengths[s] > 0) {
      numDistance = s + 1;
      break;
    }
  }
  litlenLengths = litlenLengths.subarray(0, numLitlen);
  distanceLengths = distanceLengths.subarray(0, numDistance);
  const combined = new Uint8Array(numLitlen + numDistance);
  combined.set(litlenLengths);
  combined.set(distanceLengths, numLitlen);
  const tokens = codeLengthTokens(combined);
  const counts = new Uint32Array(19);
  for (let t = 0; t < tokens.length; t += 2) counts[tokens[t]]++;
  const codeLengthLengths = huffmanLengths(counts, MAX_CODE_LENGTH_CODE_LENGTH);
  let numCodeLengths = 4;
  for (let k = 18; k >= 0; k--) {
    if (codeLengthLengths[CODE_LENGTH_ORDER[k]] > 0) {
      numCodeLengths = Math.max(k + 1, 4);
      break;
    }
  }
  let headerBits = 5 + 5 + 4 + 3 * numCodeLengths;
  for (let t = 0; t < tokens.length; t += 2) {
    const symbol = tokens[t];
    headerBits += codeLengthLengths[symbol] + (symbol === 16 ? 2 : symbol === 17 ? 3 : symbol === 18 ? 7 : 0);
  }
  return { litlenLengths, distanceLengths, codeLengthLengths, codeLengthTokens: tokens, numCodeLengths, headerBits };
}

function writeDynamicHeader(w: BitWriter, d: DynamicCodes): void {
  w.put(d.litlenLengths.length - 257, 5);
  w.put(d.distanceLengths.length - 1, 5);
  w.put(d.numCodeLengths - 4, 4);
  for (let k = 0; k < d.numCodeLengths; k++) w.put(d.codeLengthLengths[CODE_LENGTH_ORDER[k]], 3);
  const codes = canonicalCodes(d.codeLengthLengths);
  const tokens = d.codeLengthTokens;
  for (let t = 0; t < tokens.length; t += 2) {
    const symbol = tokens[t];
    w.put(codes[symbol], d.codeLengthLengths[symbol]);
    if (symbol === 16) w.put(tokens[t + 1], 2);
    else if (symbol === 17) w.put(tokens[t + 1], 3);
    else if (symbol === 18) w.put(tokens[t + 1], 7);
  }
}

/** Bits needed for the symbols of h with the given code lengths, extra bits included. */
function codedBits(h: Histogram, litlenLengths: Uint8Array, distanceLengths: Uint8Array): number {
  let bits = 0;
  for (let symbol = 0; symbol < NUM_LITLEN; symbol++) {
    const count = h.litlen[symbol];
    if (count > 0) bits += count * (litlenLengths[symbol] + (symbol > 264 && symbol < 285 ? ((symbol - 261) >> 2) : 0));
  }
  for (let symbol = 0; symbol < NUM_DIST; symbol++) {
    const count = h.distance[symbol];
    if (count > 0) bits += count * (distanceLengths[symbol] + Math.max((symbol >> 1) - 1, 0));
  }
  return bits;
}

function storedBits(len: number): number {
  return Math.max(Math.ceil(len / 65535), 1) * 40 + len * 8;
}

/** Exact size in bits of a block of len input bytes, written as the smallest of stored, fixed or dynamic. */
function blockBits(h: Histogram, len: number): number {
  const dynamic = dynamicCodes(h);
  const dynamicBits = 3 + dynamic.headerBits + codedBits(h, dynamic.litlenLengths, dynamic.distanceLengths);
  const fixedBits = 3 + codedBits(h, FIXED_LITLEN, FIXED_DIST);
  return Math.min(dynamicBits, fixedBits, storedBits(len));
}

function writeBlock(w: BitWriter, data: Uint8Array, block: Block, last: boolean): void {
  const length = block.end - block.start;
  const dynamic = dynamicCodes(block.histogram);
  const dynamicBits = 3 + dynamic.headerBits + codedBits(block.histogram, dynamic.litlenLengths, dynamic.distanceLengths);
  const fixedBits = 3 + codedBits(block.histogram, FIXED_LITLEN, FIXED_DIST);
  if (storedBits(length) <= Math.min(dynamicBits, fixedBits)) {
    const parts = Math.max(Math.ceil(length / 65535), 1);
    for (let i = 0; i < parts; i++) {
      const from = block.start + i * 65535;
      const to = Math.min(from + 65535, block.end);
      w.put(last && i + 1 === parts ? 1 : 0, 1);
      w.put(0, 2);
      w.align();
      const n = to - from;
      w.putBytes(Uint8Array.of(n & 255, n >> 8, ~n & 255, (~n >> 8) & 255));
      w.putBytes(data.subarray(from, to));
    }
    return;
  }
  w.put(last ? 1 : 0, 1);
  let litlenLengths: Uint8Array;
  let distanceLengths: Uint8Array;
  if (fixedBits <= dynamicBits) {
    w.put(1, 2);
    litlenLengths = FIXED_LITLEN;
    distanceLengths = FIXED_DIST;
  } else {
    w.put(2, 2);
    writeDynamicHeader(w, dynamic);
    litlenLengths = dynamic.litlenLengths;
    distanceLengths = dynamic.distanceLengths;
  }
  const litlenCodes = canonicalCodes(litlenLengths);
  const distanceCodes = canonicalCodes(distanceLengths);
  const tokens = block.tokens;
  for (let t = 0; t < tokens.length; t++) {
    const token = tokens[t];
    const distance = token >>> 16;
    const value = token & 0xffff;
    if (distance === 0) {
      w.put(litlenCodes[value], litlenLengths[value]);
      continue;
    }
    const symbol = LENGTH_SYMBOL[value];
    w.put(litlenCodes[symbol] | (LENGTH_EXTRA[value] << litlenLengths[symbol]), litlenLengths[symbol] + LENGTH_EXTRA_BITS[value]);
    const dsym = DIST_SYMBOL[distance];
    w.put(distanceCodes[dsym] | (DIST_EXTRA[distance] << distanceLengths[dsym]), distanceLengths[dsym] + DIST_EXTRA_BITS[distance]);
  }
  w.put(litlenCodes[END_OF_BLOCK], litlenLengths[END_OF_BLOCK]);
}
