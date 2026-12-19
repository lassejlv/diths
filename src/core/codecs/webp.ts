/**
 * webp.rs: compact lossless WebP (VP8L) for images with at most 256 colours, the bytes dith v0.8.1
 * writes. A colour-indexing transform bundles 8, 4 or 2 pixels per symbol for palettes of up to
 * 2, 4 or 16 colours; LZ77 backward references (including the 2D neighbourhood distance codes)
 * are chosen by a fixed-point cost model; tiles with similar statistics share prefix codes through
 * an entropy image. Rust searches and parses fixed sections in parallel; here they run in order
 * with the same boundaries, so the output is identical.
 */

import { DithError } from "../errors.ts";
import type { Image } from "../types.ts";
import { paletteIndices } from "./bmp.ts";
import { BitWriter, ONE_BIT, canonicalCodes, codeLengthTokens, entropyQ8, huffmanLengths, ilog2, symbolCostsQ8 } from "./huffman.ts";
import { pngLayout } from "./png.ts";

const MAX_DIMENSION = 1 << 14;
const MAX_COPY_LENGTH = 4096;
const MAX_DISTANCE_CODE = 1 << 20;
const NEIGHBORHOOD_CODES = 120;
const NUM_LITERALS = 256;
const NUM_LENGTH_CODES = 24;
const NUM_DISTANCE_CODES = 40;
const NUM_GREEN = NUM_LITERALS + NUM_LENGTH_CODES;
const MAX_CODE_LENGTH = 15;
const MAX_CODE_LENGTH_CODE_LENGTH = 7;
const CODE_LENGTH_ORDER = [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
/** (dx, dy) of distance codes 1..=120, from the VP8L specification. */
const NEIGHBORHOOD = [
  0, 1, 1, 0, 1, 1, -1, 1, 0, 2, 2, 0, 1, 2, -1, 2, 2, 1, -2, 1, 2, 2, -2, 2, 0, 3, 3, 0, 1, 3, -1, 3, 3, 1, -3, 1, 2, 3, -2, 3, 3, 2, -3, 2, 0, 4, 4, 0, 1, 4, -1, 4, 4, 1, -4, 1,
  3, 3, -3, 3, 2, 4, -2, 4, 4, 2, -4, 2, 0, 5, 3, 4, -3, 4, 4, 3, -4, 3, 5, 0, 1, 5, -1, 5, 5, 1, -5, 1, 2, 5, -2, 5, 5, 2, -5, 2, 4, 4, -4, 4, 3, 5, -3, 5, 5, 3, -5, 3, 0, 6,
  6, 0, 1, 6, -1, 6, 6, 1, -6, 1, 2, 6, -2, 6, 6, 2, -6, 2, 4, 5, -4, 5, 5, 4, -5, 4, 3, 6, -3, 6, 6, 3, -6, 3, 0, 7, 7, 0, 1, 7, -1, 7, 5, 5, -5, 5, 7, 1, -7, 1, 4, 6, -4, 6,
  6, 4, -6, 4, 2, 7, -2, 7, 7, 2, -7, 2, 3, 7, -3, 7, 7, 3, -7, 3, 5, 6, -5, 6, 6, 5, -6, 5, 8, 0, 4, 7, -4, 7, 7, 4, -7, 4, 8, 1, 8, 2, 6, 6, -6, 6, 8, 3, 5, 7, -5, 7, 7, 5,
  -7, 5, 8, 4, 6, 7, -6, 7, 7, 6, -7, 6, 8, 5, 7, 7, -7, 7, 8, 6, 8, 7,
];
const HASH_BITS = 18;
const NO_POSITION = 0xffffffff;
/** Neighbourhood distance codes tracked at every position, down to length 1. */
const TRACKED_CODES = 24;
const CHAIN_LIMIT = 64;
const HASH_WINDOW = 1 << 18;
/** A match at least this long is taken outright, without pricing the positions it covers. */
const LONG_MATCH = 256;
const EXACT_LENGTHS = 32;
const PARSE_PASSES = 3;
/** Symbols searched or parsed as one unit (Rust's unit of parallel work). Copies never cross a section end. */
const SECTION = 1 << 16;
const MAX_TILES = 16384;
const TILE_SIZES = 2;
const MAX_GROUPS = 48;
const CLUSTER_ROUNDS = 6;
const MAX_SYMBOL_COST = 24 * ONE_BIT;
const GROUP_OVERHEAD = 24 * ONE_BIT;
const TILE_SYMBOLS = NUM_GREEN + NUM_DISTANCE_CODES;

/** prefix_encode: prefix symbol, extra-bit count and extra bits of a length or distance code (>= 1). */
function prefixSymbol(value: number): number {
  const v = value - 1;
  if (v < 4) return v;
  const high = ilog2(v);
  return 2 * high + ((v >>> (high - 1)) & 1);
}

function prefixExtraBits(value: number): number {
  const v = value - 1;
  return v < 4 ? 0 : ilog2(v) - 1;
}

function prefixExtra(value: number): number {
  const v = value - 1;
  if (v < 4) return 0;
  const extraBits = ilog2(v) - 1;
  return v & ((1 << extraBits) - 1);
}

/** Prefix symbol and extra bits of every copy length (length 0 and 1 map to symbol 0). */
const LENGTH_SYMBOL = new Uint8Array(MAX_COPY_LENGTH + 1);
const LENGTH_EXTRA_BITS = new Uint8Array(MAX_COPY_LENGTH + 1);
for (let length = 2; length <= MAX_COPY_LENGTH; length++) {
  LENGTH_SYMBOL[length] = prefixSymbol(length);
  LENGTH_EXTRA_BITS[length] = prefixExtraBits(length);
}

/**
 * Coded elements of an entropy-coded image: len[k] is 0 for a literal pixel (val = r | g << 8 |
 * b << 16 | a << 24) or the copy length (val = distance code).
 */
interface Tokens {
  len: Uint16Array;
  val: Uint32Array;
  n: number;
}

function newTokens(capacity: number): Tokens {
  return { len: new Uint16Array(Math.max(capacity, 16)), val: new Uint32Array(Math.max(capacity, 16)), n: 0 };
}

function pushToken(t: Tokens, len: number, val: number): void {
  if (t.n === t.len.length) {
    const l = new Uint16Array(t.len.length * 2);
    l.set(t.len);
    const v = new Uint32Array(t.val.length * 2);
    v.set(t.val);
    t.len = l;
    t.val = v;
  }
  t.len[t.n] = len;
  t.val[t.n] = val;
  t.n++;
}

/** Symbol counts of the five prefix codes of one image or group. */
class Histograms {
  green: Uint32Array = new Uint32Array(NUM_GREEN);
  red: Uint32Array = new Uint32Array(NUM_LITERALS);
  blue: Uint32Array = new Uint32Array(NUM_LITERALS);
  alpha: Uint32Array = new Uint32Array(NUM_LITERALS);
  distance: Uint32Array = new Uint32Array(NUM_DISTANCE_CODES);
  extraBits = 0;

  static of(tokens: Tokens): Histograms {
    const h = new Histograms();
    for (let k = 0; k < tokens.n; k++) h.add(tokens.len[k], tokens.val[k]);
    return h;
  }

  add(len: number, val: number): void {
    if (len === 0) {
      this.green[(val >>> 8) & 255]++;
      this.red[val & 255]++;
      this.blue[(val >>> 16) & 255]++;
      this.alpha[val >>> 24]++;
    } else {
      this.green[NUM_LITERALS + LENGTH_SYMBOL[len]]++;
      this.distance[prefixSymbol(val)]++;
      this.extraBits += LENGTH_EXTRA_BITS[len] + prefixExtraBits(val);
    }
  }

  all(): Uint32Array[] {
    return [this.green, this.red, this.blue, this.alpha, this.distance];
  }

  codes(): PrefixCode[] {
    return this.all().map((h) => new PrefixCode(h, MAX_CODE_LENGTH));
  }

  /** Size of the coded symbols in bits, prefix code headers excluded. */
  codedBits(): number {
    let bits = this.extraBits;
    const codes = this.codes();
    this.all().forEach((h, i) => {
      const widths = codes[i].widths;
      for (let s = 0; s < h.length; s++) bits += h[s] * widths[s];
    });
    return bits;
  }
}

/** A canonical prefix code; a lone symbol has length 1 but is written with no bits. */
class PrefixCode {
  lengths: Uint8Array;
  widths: Uint8Array;
  codes: Uint16Array;

  constructor(histogram: ArrayLike<number>, maxLength: number) {
    this.lengths = huffmanLengths(histogram, maxLength);
    let used = 0;
    for (const l of this.lengths) if (l > 0) used++;
    if (used < 2) {
      this.widths = new Uint8Array(this.lengths.length);
      this.codes = new Uint16Array(this.lengths.length);
    } else {
      this.widths = this.lengths;
      this.codes = canonicalCodes(this.lengths);
    }
  }

  write(w: BitWriter, symbol: number): void {
    w.put(this.codes[symbol], this.widths[symbol]);
  }

  writeHeader(w: BitWriter): void {
    const used: number[] = [];
    for (let s = 0; s < this.lengths.length; s++) if (this.lengths[s] > 0) used.push(s);
    if (used.length <= 2 && used.every((s) => s < NUM_LITERALS)) {
      w.put(1, 1);
      w.put(used.length - 1, 1);
      if (used[0] < 2) {
        w.put(0, 1);
        w.put(used[0], 1);
      } else {
        w.put(1, 1);
        w.put(used[0], 8);
      }
      if (used.length > 1) w.put(used[1], 8);
      return;
    }
    const tokens = codeLengthTokens(this.lengths);
    const count = tokens.length >> 1;
    let trailing = 0;
    while (trailing < count) {
      const symbol = tokens[(count - 1 - trailing) * 2];
      if (symbol !== 0 && symbol !== 17 && symbol !== 18) break;
      trailing++;
    }
    const written = Math.min(Math.max(count - trailing, 2), count);
    const histogram = new Uint32Array(19);
    for (let t = 0; t < written; t++) histogram[tokens[t * 2]]++;
    const code = new PrefixCode(histogram, MAX_CODE_LENGTH_CODE_LENGTH);
    let numCodeLengths = 0;
    for (let i = 18; i >= 0; i--) {
      if (code.lengths[CODE_LENGTH_ORDER[i]] > 0) {
        numCodeLengths = i + 1;
        break;
      }
    }
    numCodeLengths = Math.max(numCodeLengths, 4);
    w.put(0, 1);
    w.put(numCodeLengths - 4, 4);
    for (let i = 0; i < numCodeLengths; i++) w.put(code.lengths[CODE_LENGTH_ORDER[i]], 3);
    if (written < count) {
      const maxSymbol = written - 2;
      const bitPairs = (maxSymbol > 0 ? ilog2(maxSymbol) : 0) / 2 + 1;
      const pairs = Math.floor(bitPairs);
      w.put(1, 1);
      w.put(pairs - 1, 3);
      w.put(maxSymbol, pairs * 2);
    } else {
      w.put(0, 1);
    }
    for (let t = 0; t < written; t++) {
      const symbol = tokens[t * 2];
      code.write(w, symbol);
      if (symbol === 16) w.put(tokens[t * 2 + 1], 2);
      else if (symbol === 17) w.put(tokens[t * 2 + 1], 3);
      else if (symbol === 18) w.put(tokens[t * 2 + 1], 7);
    }
  }
}

function writeToken(w: BitWriter, codes: PrefixCode[], len: number, val: number): void {
  if (len === 0) {
    codes[0].write(w, (val >>> 8) & 255);
    codes[1].write(w, val & 255);
    codes[2].write(w, (val >>> 16) & 255);
    codes[3].write(w, val >>> 24);
    return;
  }
  codes[0].write(w, NUM_LITERALS + LENGTH_SYMBOL[len]);
  w.put(prefixExtra(len), LENGTH_EXTRA_BITS[len]);
  codes[4].write(w, prefixSymbol(val));
  w.put(prefixExtra(val), prefixExtraBits(val));
}

/** Write the five prefix codes for tokens followed by the tokens. */
function writeEntropyCodedImage(w: BitWriter, tokens: Tokens): void {
  const codes = Histograms.of(tokens).codes();
  for (const code of codes) code.writeHeader(w);
  for (let k = 0; k < tokens.n; k++) writeToken(w, codes, tokens.len[k], tokens.val[k]);
}

/** Estimated bit costs (1/256 bit units) for the optimal LZ77 parse. */
interface CostModel {
  literal: Uint32Array;
  lengthPrefix: Uint32Array;
  distance: Uint32Array;
}

function costModel(green: ArrayLike<number>, distance: ArrayLike<number>): CostModel {
  const g = symbolCostsQ8(green, 0, MAX_SYMBOL_COST);
  return { literal: g.subarray(0, NUM_LITERALS), lengthPrefix: g.subarray(NUM_LITERALS), distance: symbolCostsQ8(distance, 0, MAX_SYMBOL_COST) };
}

/** Literal costs from the symbol frequencies, every length and distance prefix assumed moderately likely. */
function initialModel(symbols: Uint8Array): CostModel {
  const green = new Uint32Array(NUM_GREEN);
  for (const s of symbols) green[s]++;
  green.fill(Math.max(Math.floor(symbols.length / 64), 1), NUM_LITERALS);
  return costModel(green, new Uint32Array(NUM_DISTANCE_CODES).fill(1));
}

function lengthCost(model: CostModel, length: number): number {
  return model.lengthPrefix[LENGTH_SYMBOL[length]] + LENGTH_EXTRA_BITS[length] * ONE_BIT;
}

function distanceCost(model: CostModel, code: number): number {
  return model.distance[prefixSymbol(code)] + prefixExtraBits(code) * ONE_BIT;
}

/** A cost model with the costs of the tracked distance groups, cheapest group first. */
interface PricedModel {
  model: CostModel;
  groupCosts: Uint32Array;
  groupOrder: number[];
}

/** Which set of prefix codes each part of the image uses. */
interface Grouping {
  /** Tiles are 1 << bits symbols square. */
  bits: number;
  tilesX: number;
  tileGroup: Uint8Array;
  groups: number;
}

const SINGLE: Grouping = { bits: 0, tilesX: 1, tileGroup: new Uint8Array(1), groups: 1 };

function groupAt(g: Grouping, position: number, xsize: number): number {
  if (g.groups === 1) return 0;
  const x = position % xsize;
  const y = (position - x) / xsize;
  return g.tileGroup[(y >>> g.bits) * g.tilesX + (x >>> g.bits)];
}

/** Symbol counts of every group for tokens laid out in rows of xsize. */
function groupHistograms(g: Grouping, tokens: Tokens, xsize: number): Histograms[] {
  const out = Array.from({ length: g.groups }, () => new Histograms());
  let position = 0;
  for (let k = 0; k < tokens.n; k++) {
    const len = tokens.len[k];
    out[groupAt(g, position, xsize)].add(len, tokens.val[k]);
    position += len === 0 ? 1 : len;
  }
  return out;
}

/** Hash-chain matches longer than every tracked match: (length, code) pairs, those of position p at starts[p]..starts[p + 1]. */
interface ChainMatches {
  starts: Uint32Array;
  lengths: Uint16Array;
  codes: Uint32Array;
}

/** LZ77 match finder over a symbol stream laid out in rows of xsize. */
class Matcher {
  symbols: Uint8Array;
  xsize: number;
  /** Distance and code of each tracked neighbourhood distance, by ascending code. */
  trackedDistance: number[] = [];
  trackedCode: number[] = [];
  /** [start, end) ranges of tracked distances sharing a prefix symbol, and so a cost. */
  groups: [number, number][] = [];
  chains: ChainMatches;

  constructor(symbols: Uint8Array, xsize: number) {
    this.symbols = symbols;
    this.xsize = xsize;
    const neighborCodes = new Uint8Array(8 * xsize + 9);
    for (let code = 1; code <= NEIGHBORHOOD_CODES; code++) {
      const dx = NEIGHBORHOOD[(code - 1) * 2];
      const dy = NEIGHBORHOOD[(code - 1) * 2 + 1];
      const distance = Math.max(dx + dy * xsize, 1);
      if (neighborCodes[distance] === 0) {
        neighborCodes[distance] = code;
        if (code <= TRACKED_CODES) {
          this.trackedDistance.push(distance);
          this.trackedCode.push(code);
        }
      }
    }
    for (let k = 0; k < this.trackedCode.length; k++) {
      const last = this.groups.at(-1);
      if (last && prefixSymbol(this.trackedCode[last[0]]) === prefixSymbol(this.trackedCode[k])) last[1] = k + 1;
      else this.groups.push([k, k + 1]);
    }
    this.chains = findChains(symbols, neighborCodes, this.trackedDistance);
  }

  price(model: CostModel): PricedModel {
    const groupCosts = Uint32Array.from(this.groups, ([start]) => distanceCost(model, this.trackedCode[start]));
    const groupOrder = this.groups.map((_, g) => g).sort((a, b) => groupCosts[a] - groupCosts[b]);
    return { model, groupCosts, groupOrder };
  }

  /** Cheapest parse under the model of each position's group, section by section. */
  parse(models: PricedModel[], grouping: Grouping, steps: Int32Array): Tokens {
    const n = this.symbols.length;
    const tokens = newTokens(n >> 1);
    for (let start = 0; start < n; start += SECTION) {
      const section = this.parseSection(start, Math.min(start + SECTION, n), models, grouping, steps);
      let first = 0;
      if (tokens.n > 0 && section.n > 0) {
        const last = tokens.n - 1;
        if (tokens.len[last] !== 0 && section.len[0] !== 0 && tokens.val[last] === section.val[0] && tokens.len[last] + section.len[0] <= MAX_COPY_LENGTH) {
          tokens.len[last] += section.len[0];
          first = 1;
        }
      }
      for (let k = first; k < section.n; k++) pushToken(tokens, section.len[k], section.val[k]);
    }
    return tokens;
  }

  /** Dynamic programming over the positions of [start, end) in order. */
  parseSection(start: number, end: number, models: PricedModel[], grouping: Grouping, steps: Int32Array): Tokens {
    const s = this.symbols;
    const len = end - start;
    const tracked = this.trackedDistance.length;
    const matchEnds = new Float64Array(tracked);
    const groupLongest = new Int32Array(this.groups.length);
    const cost = new Uint32Array(len + 1).fill(0xffffffff);
    cost[0] = 0;
    const stepLength = new Uint16Array(len + 1);
    const stepCode = new Uint32Array(len + 1);
    const candCost = new Uint32Array(this.groups.length + CHAIN_LIMIT + 1);
    const candLength = new Int32Array(candCost.length);
    const candCode = new Uint32Array(candCost.length);
    const order = new Int32Array(candCost.length);
    const { starts, lengths, codes } = this.chains;
    let i = 0;
    while (i < len) {
      const position = start + i;
      const priced = models[groupAt(grouping, position, this.xsize)];
      const model = priced.model;
      for (let g = 0; g < this.groups.length; g++) {
        let best = 0;
        for (let k = this.groups[g][0]; k < this.groups[g][1]; k++) {
          const distance = this.trackedDistance[k];
          let matchEnd = matchEnds[k];
          if (matchEnd <= position) {
            matchEnd = position;
            if (distance <= position) {
              while (matchEnd < end && s[matchEnd] === s[matchEnd - distance]) matchEnd++;
            }
            matchEnds[k] = matchEnd;
          }
          best = Math.max(best, (Math.min(matchEnd - position, MAX_COPY_LENGTH) << 8) | k);
        }
        groupLongest[g] = best;
      }
      let candidates = 0;
      let longest = 0;
      for (const g of priced.groupOrder) {
        const length = groupLongest[g] >> 8;
        if (length > longest) {
          longest = length;
          candCost[candidates] = priced.groupCosts[g];
          candLength[candidates] = length;
          candCode[candidates] = this.trackedCode[groupLongest[g] & 0xff];
          candidates++;
        }
      }
      const from = starts[position];
      const to = starts[position + 1];
      for (let k = 0; k < candidates; k++) order[k] = k;
      if (to > from) {
        for (let m = from; m < to; m++) {
          candCost[candidates] = distanceCost(model, codes[m]);
          candLength[candidates] = Math.min(lengths[m], len - i);
          candCode[candidates] = codes[m];
          order[candidates] = candidates;
          candidates++;
        }
        // sort_by_key on the cost: stable, ties in list order.
        for (let a = 1; a < candidates; a++) {
          const o = order[a];
          let b = a;
          while (b > 0 && candCost[order[b - 1]] > candCost[o]) {
            order[b] = order[b - 1];
            b--;
          }
          order[b] = o;
        }
      }

      const here = cost[i];
      const literal = here + model.literal[s[position]];
      if (literal < cost[i + 1]) {
        cost[i + 1] = literal;
        stepLength[i + 1] = 0;
        stepCode[i + 1] = 0;
      }
      let covered = 0;
      for (let k = 0; k < candidates; k++) {
        const c = order[k];
        const length = candLength[c];
        if (length <= covered) continue;
        const base = here + candCost[c];
        const code = candCode[c];
        let first = 0;
        let hi = steps.length;
        while (first < hi) {
          const mid = (first + hi) >> 1;
          if (steps[mid] <= covered) first = mid + 1;
          else hi = mid;
        }
        for (let j = first; ; j++) {
          const l = j < steps.length && steps[j] < length ? steps[j] : length;
          const total = base + lengthCost(model, l);
          if (total < cost[i + l]) {
            cost[i + l] = total;
            stepLength[i + l] = l;
            stepCode[i + l] = code;
          }
          if (l === length) break;
        }
        covered = length;
      }
      i += covered >= LONG_MATCH ? covered : 1;
    }

    const count = new Tokens0(len);
    let at = len;
    while (at > 0) {
      const length = stepLength[at];
      if (length === 0) {
        at--;
        count.push(0, (s[start + at] << 8) | 0xff000000);
      } else {
        count.push(length, stepCode[at]);
        at -= length;
      }
    }
    return count.reversed();
  }

  /** The smallest of several single-code parses, each priced with the statistics of the one before. */
  singleCodeParse(steps: Int32Array): Tokens {
    let model = initialModel(this.symbols);
    let bestBits = Infinity;
    let best: Tokens = newTokens(0);
    for (let pass = 0; pass < PARSE_PASSES; pass++) {
      const tokens = this.parse([this.price(model)], SINGLE, steps);
      const h = Histograms.of(tokens);
      const bits = h.codedBits();
      model = costModel(h.green, h.distance);
      if (bits < bestBits) {
        bestBits = bits;
        best = tokens;
      }
    }
    return best;
  }
}

/** A token list built back to front. */
class Tokens0 {
  t: Tokens;
  constructor(capacity: number) {
    this.t = newTokens(capacity >> 1);
  }
  push(len: number, val: number): void {
    pushToken(this.t, len, val >>> 0);
  }
  reversed(): Tokens {
    const { len, val, n } = this.t;
    len.subarray(0, n).reverse();
    val.subarray(0, n).reverse();
    return this.t;
  }
}

function hash3(s: Uint8Array, i: number): number {
  return Math.imul((s[i] << 16) | (s[i + 1] << 8) | s[i + 2], 0x9e3779b1) >>> (32 - HASH_BITS);
}

/** ChainMatches::find for every section. */
function findChains(symbols: Uint8Array, neighborCodes: Uint8Array, trackedDistance: number[]): ChainMatches {
  const n = symbols.length;
  const starts = new Uint32Array(n + 1);
  let lengths = new Uint16Array(Math.max(n >> 2, 64));
  let codes = new Uint32Array(lengths.length);
  let count = 0;
  const head = new Uint32Array(1 << HASH_BITS);
  const runs = new Int32Array(trackedDistance.length);
  for (let start = 0; start < n; start += SECTION) {
    const end = Math.min(start + SECTION, n);
    const longestTracked = new Uint16Array(end - start);
    runs.fill(0);
    for (let i = Math.min(end + MAX_COPY_LENGTH, n) - 1; i >= start; i--) {
      const symbol = symbols[i];
      let longest = 0;
      for (let k = 0; k < runs.length; k++) {
        const distance = trackedDistance[k];
        const matches = i >= distance && symbols[i - distance] === symbol;
        runs[k] = matches ? Math.min(runs[k] + 1, MAX_COPY_LENGTH) : 0;
        if (runs[k] > longest) longest = runs[k];
      }
      if (i < end) longestTracked[i - start] = longest;
    }

    const base = Math.max(start - HASH_WINDOW, 0);
    head.fill(NO_POSITION);
    const chain = new Uint32Array(end - base).fill(NO_POSITION);
    for (let i = base; i < Math.min(start, Math.max(n - 2, 0)); i++) {
      const h = hash3(symbols, i);
      chain[i - base] = head[h];
      head[h] = i;
    }
    for (let i = start; i < end; i++) {
      starts[i] = count;
      if (i + 3 > n) continue;
      const h = hash3(symbols, i);
      chain[i - base] = head[h];
      head[h] = i;
      const reach = Math.min(n - i, MAX_COPY_LENGTH);
      const limit = Math.min(reach, LONG_MATCH);
      let longest = longestTracked[i - start];
      let j = chain[i - base];
      for (let c = 0; c < CHAIN_LIMIT; c++) {
        if (j === NO_POSITION || longest >= limit || j < base) break;
        const at = j;
        const distance = i - at;
        if (distance + NEIGHBORHOOD_CODES > MAX_DISTANCE_CODE) break;
        const neighbor = distance < neighborCodes.length ? neighborCodes[distance] : 0;
        const code = neighbor !== 0 ? neighbor : distance + NEIGHBORHOOD_CODES;
        if (code > TRACKED_CODES && symbols[at + longest] === symbols[i + longest]) {
          let length = 0;
          while (length < reach && symbols[i + length] === symbols[at + length]) length++;
          if (length > longest && length >= 3) {
            longest = length;
            if (count === lengths.length) {
              const l = new Uint16Array(lengths.length * 2);
              l.set(lengths);
              lengths = l;
              const k = new Uint32Array(codes.length * 2);
              k.set(codes);
              codes = k;
            }
            lengths[count] = length;
            codes[count] = code;
            count++;
          }
        }
        j = chain[at - base];
      }
    }
  }
  starts[n] = count;
  return { starts, lengths, codes };
}

/** Copy lengths the parse prices: all up to 32, then only those at prefix-code boundaries. */
const LENGTH_STEPS = Int32Array.from(
  Array.from({ length: MAX_COPY_LENGTH }, (_, k) => k + 1).filter((l) => l <= EXACT_LENGTHS || l === MAX_COPY_LENGTH || prefixSymbol(l) !== prefixSymbol(l + 1)),
);

/** Tokens for a small sub-image (the entropy image) with one set of prefix codes. */
function backwardReferences(symbols: Uint8Array, xsize: number): Tokens {
  return new Matcher(symbols, xsize).singleCodeParse(LENGTH_STEPS);
}

/** Write a spatially coded image: no colour cache, the entropy image when there are several groups, every group's prefix codes, then the tokens. */
function writeSpatial(w: BitWriter, tokens: Tokens, grouping: Grouping, xsize: number): void {
  w.put(0, 1);
  if (grouping.groups > 1) {
    w.put(1, 1);
    w.put(grouping.bits - 2, 3);
    w.put(0, 1);
    writeEntropyCodedImage(w, backwardReferences(grouping.tileGroup, grouping.tilesX));
  } else {
    w.put(0, 1);
  }
  const codes = groupHistograms(grouping, tokens, xsize).map((h) => h.codes());
  for (const group of codes) for (const code of group) code.writeHeader(w);
  let position = 0;
  for (let k = 0; k < tokens.n; k++) {
    const len = tokens.len[k];
    writeToken(w, codes[groupAt(grouping, position, xsize)], len, tokens.val[k]);
    position += len === 0 ? 1 : len;
  }
}

/** Exact size in bits of what writeSpatial writes. */
function spatialBits(tokens: Tokens, grouping: Grouping, xsize: number): number {
  const w = new BitWriter(tokens.n);
  writeSpatial(w, tokens, grouping, xsize);
  return w.bitLength();
}

/** Estimated cost of a TILE_SYMBOLS histogram with its own prefix codes, headers included. */
function groupCost(h: Uint32Array): number {
  let total = GROUP_OVERHEAD;
  for (const [from, to] of [
    [0, NUM_GREEN],
    [NUM_GREEN, TILE_SYMBOLS],
  ]) {
    let used = 0;
    for (let s = from; s < to; s++) if (h[s] > 0) used++;
    total += entropyQ8(h, from, to) + (used <= 2 ? 12 : 40 + 3 * used) * ONE_BIT;
  }
  return total;
}

function groupSymbolCosts(h: Uint32Array): Uint32Array {
  const out = new Uint32Array(TILE_SYMBOLS);
  out.set(symbolCostsQ8(h, 0, MAX_SYMBOL_COST, 0, NUM_GREEN));
  out.set(symbolCostsQ8(h, 0, MAX_SYMBOL_COST, NUM_GREEN, TILE_SYMBOLS), NUM_GREEN);
  return out;
}

/** Cluster the tiles of side 1 << bits into groups with similar statistics. */
function cluster(tokens: Tokens, xsize: number, ysize: number, bits: number): Grouping {
  const tilesX = Math.ceil(xsize / (1 << bits));
  const tiles = tilesX * Math.ceil(ysize / (1 << bits));
  const counts = new Uint32Array(tiles * TILE_SYMBOLS);
  let position = 0;
  for (let k = 0; k < tokens.n; k++) {
    const len = tokens.len[k];
    const x = position % xsize;
    const y = (position - x) / xsize;
    const row = ((y >>> bits) * tilesX + (x >>> bits)) * TILE_SYMBOLS;
    if (len === 0) {
      counts[row + ((tokens.val[k] >>> 8) & 255)]++;
    } else {
      counts[row + NUM_LITERALS + LENGTH_SYMBOL[len]]++;
      counts[row + NUM_GREEN + prefixSymbol(tokens.val[k])]++;
    }
    position += len === 0 ? 1 : len;
  }
  const occupied: number[] = [];
  const sparseSymbols: Uint16Array[] = [];
  const sparseCounts: Uint32Array[] = [];
  for (let t = 0; t < tiles; t++) {
    const symbols: number[] = [];
    const values: number[] = [];
    for (let s = 0; s < TILE_SYMBOLS; s++) {
      const c = counts[t * TILE_SYMBOLS + s];
      if (c > 0) {
        symbols.push(s);
        values.push(c);
      }
    }
    if (symbols.length) {
      occupied.push(t);
      sparseSymbols.push(Uint16Array.from(symbols));
      sparseCounts.push(Uint32Array.from(values));
    }
  }
  const m = occupied.length;
  const tileCost = (t: number, costs: Uint32Array) => {
    const symbols = sparseSymbols[t];
    const values = sparseCounts[t];
    let sum = 0;
    for (let e = 0; e < symbols.length; e++) sum += values[e] * costs[symbols[e]];
    return sum;
  };
  const histogramOf = (t: number) => {
    const h = new Uint32Array(TILE_SYMBOLS);
    const symbols = sparseSymbols[t];
    for (let e = 0; e < symbols.length; e++) h[symbols[e]] = sparseCounts[t][e];
    return h;
  };

  const total = new Uint32Array(TILE_SYMBOLS);
  for (let t = 0; t < m; t++) for (let e = 0; e < sparseSymbols[t].length; e++) total[sparseSymbols[t][e]] += sparseCounts[t][e];
  let centers: Uint32Array[] = [groupSymbolCosts(total)];
  const best = Array.from({ length: m }, (_, t) => tileCost(t, centers[0]));
  const own = Array.from({ length: m }, (_, t) => tileCost(t, groupSymbolCosts(histogramOf(t))));
  while (centers.length < Math.min(MAX_GROUPS, m)) {
    let seed = -1;
    let gain = -1;
    for (let t = 0; t < m; t++) {
      const g = Math.max(best[t] - own[t], 0);
      if (g > gain) {
        gain = g;
        seed = t;
      }
    }
    if (gain === 0) break;
    const costs = groupSymbolCosts(histogramOf(seed));
    for (let t = 0; t < m; t++) best[t] = Math.min(best[t], tileCost(t, costs));
    centers.push(costs);
  }

  let assignment = new Int32Array(m);
  let histograms: Uint32Array[] = [];
  for (let round = 0; round < CLUSTER_ROUNDS; round++) {
    for (let t = 0; t < m; t++) {
      let bestCost = Infinity;
      let bestCenter = 0;
      for (let c = 0; c < centers.length; c++) {
        const cost = tileCost(t, centers[c]);
        if (cost < bestCost) {
          bestCost = cost;
          bestCenter = c;
        }
      }
      assignment[t] = bestCenter;
    }
    const all = centers.map(() => new Uint32Array(TILE_SYMBOLS));
    for (let t = 0; t < m; t++) {
      const h = all[assignment[t]];
      for (let e = 0; e < sparseSymbols[t].length; e++) h[sparseSymbols[t][e]] += sparseCounts[t][e];
    }
    const renumber = new Int32Array(centers.length).fill(-1);
    histograms = [];
    all.forEach((h, g) => {
      if (h.some((c) => c > 0)) {
        renumber[g] = histograms.length;
        histograms.push(h);
      }
    });
    assignment = assignment.map((g) => renumber[g]);
    centers = histograms.map(groupSymbolCosts);
  }

  const k = histograms.length;
  const costs = histograms.map(groupCost);
  const merged = (a: Uint32Array, b: Uint32Array) => {
    const out = new Uint32Array(TILE_SYMBOLS);
    for (let s = 0; s < TILE_SYMBOLS; s++) out[s] = a[s] + b[s];
    return out;
  };
  const alive = Array.from({ length: k }, () => true);
  const pairCost = Array.from({ length: k }, () => new Float64Array(k));
  for (let a = 0; a < k; a++) for (let b = a + 1; b < k; b++) pairCost[a][b] = groupCost(merged(histograms[a], histograms[b]));
  const target = Array.from({ length: k }, (_, g) => g);
  for (;;) {
    let bestSaving = -1;
    let ca = -1;
    let cb = -1;
    for (let a = 0; a < k; a++) {
      if (!alive[a]) continue;
      for (let b = a + 1; b < k; b++) {
        if (!alive[b]) continue;
        const separate = costs[a] + costs[b];
        if (pairCost[a][b] < separate) {
          const saving = separate - pairCost[a][b];
          if (ca < 0 || saving > bestSaving) {
            bestSaving = saving;
            ca = a;
            cb = b;
          }
        }
      }
    }
    if (ca < 0) break;
    histograms[ca] = merged(histograms[ca], histograms[cb]);
    costs[ca] = pairCost[ca][cb];
    alive[cb] = false;
    for (let t = 0; t < k; t++) if (target[t] === cb) target[t] = ca;
    for (let c = 0; c < k; c++) {
      if (!alive[c] || c === ca) continue;
      pairCost[Math.min(ca, c)][Math.max(ca, c)] = groupCost(merged(histograms[ca], histograms[c]));
    }
  }

  const renumber = new Int32Array(k).fill(-1);
  let groups = 0;
  const tileGroup = new Uint8Array(tiles);
  let next = 0;
  let previous = 0;
  for (let t = 0; t < tiles; t++) {
    if (next < m && occupied[next] === t) {
      const g = target[assignment[next]];
      next++;
      if (renumber[g] < 0) renumber[g] = groups++;
      previous = renumber[g];
    }
    tileGroup[t] = previous;
  }
  if (groups < 2) return SINGLE;
  return { bits, tilesX, tileGroup, groups };
}

/** The tile size and clustering that codes tokens smallest, or one group when that is smaller. */
function chooseGrouping(tokens: Tokens, xsize: number, ysize: number): Grouping {
  const options: Grouping[] = [];
  for (let bits = 2; bits <= 9 && options.length < TILE_SIZES; bits++) {
    if (Math.ceil(xsize / (1 << bits)) * Math.ceil(ysize / (1 << bits)) <= MAX_TILES) options.push(cluster(tokens, xsize, ysize, bits));
  }
  options.push(SINGLE);
  return minBits(options, tokens, xsize);
}

/** min_by_key on spatialBits: the first smallest. */
function minBits(options: Grouping[], tokens: Tokens, xsize: number): Grouping {
  let best = options[0];
  let bestBits = spatialBits(tokens, best, xsize);
  for (let k = 1; k < options.length; k++) {
    const bits = spatialBits(tokens, options[k], xsize);
    if (bits < bestBits) {
      bestBits = bits;
      best = options[k];
    }
  }
  return best;
}

/** Write the bundled index image with the smallest of several parses and tile groupings. */
function writeMainImage(w: BitWriter, symbols: Uint8Array, xsize: number): void {
  const ysize = symbols.length / xsize;
  const matcher = new Matcher(symbols, xsize);
  let tokens = matcher.parse([matcher.price(initialModel(symbols))], SINGLE, LENGTH_STEPS);
  let bestBits = spatialBits(tokens, SINGLE, xsize);
  let best: [Grouping, Tokens] = [SINGLE, tokens];
  let grouping = chooseGrouping(tokens, xsize, ysize);
  for (let pass = 0; pass <= PARSE_PASSES; pass++) {
    if (pass > 0) {
      const models = groupHistograms(grouping, tokens, xsize).map((h) => matcher.price(costModel(h.green, h.distance)));
      tokens = matcher.parse(models, grouping, LENGTH_STEPS);
      grouping = grouping.groups > 1 ? minBits([cluster(tokens, xsize, ysize, grouping.bits), SINGLE], tokens, xsize) : chooseGrouping(tokens, xsize, ysize);
    }
    if (grouping.groups > 1 || pass > 0) {
      const bits = spatialBits(tokens, grouping, xsize);
      if (bits < bestBits) {
        bestBits = bits;
        best = [grouping, tokens];
      }
    }
  }
  writeSpatial(w, best[1], best[0], xsize);
}


/**
 * build_huffman_tree of image-webp 0.2.4: Huffman code lengths from its std BinaryHeap of
 * (frequency, symbol) items ordered by frequency alone, so equal frequencies break ties by the
 * heap's own sift order, replicated here. Returns null when at most one symbol is used.
 */
function heapHuffmanLengths(frequencies: Uint32Array, limit: number): Uint8Array | null {
  const n = frequencies.length;
  const freq: number[] = [];
  const node: number[] = [];
  for (let i = 0; i < n; i++) {
    if (frequencies[i] > 0) {
      freq.push(frequencies[i]);
      node.push(i);
    }
  }
  if (freq.length <= 1) return null;
  // Item ordering: a > b when a has the smaller frequency.
  const greater = (fa: number, fb: number) => fa < fb;
  const siftDownRange = (pos: number, end: number) => {
    const f = freq[pos];
    const v = node[pos];
    let hole = pos;
    let child = 2 * hole + 1;
    while (child <= end - 2) {
      if (!greater(freq[child], freq[child + 1])) child++;
      if (!greater(freq[child], f)) {
        freq[hole] = f;
        node[hole] = v;
        return;
      }
      freq[hole] = freq[child];
      node[hole] = node[child];
      hole = child;
      child = 2 * hole + 1;
    }
    if (child === end - 1 && greater(freq[child], f)) {
      freq[hole] = freq[child];
      node[hole] = node[child];
      hole = child;
    }
    freq[hole] = f;
    node[hole] = v;
  };
  const siftUp = (start: number, pos: number) => {
    const f = freq[pos];
    const v = node[pos];
    let hole = pos;
    while (hole > start) {
      const parent = (hole - 1) >> 1;
      if (!greater(f, freq[parent])) break;
      freq[hole] = freq[parent];
      node[hole] = node[parent];
      hole = parent;
    }
    freq[hole] = f;
    node[hole] = v;
  };
  const pop = (): [number, number] => {
    const lastF = freq.pop()!;
    const lastV = node.pop()!;
    if (freq.length === 0) return [lastF, lastV];
    const top: [number, number] = [freq[0], node[0]];
    freq[0] = lastF;
    node[0] = lastV;
    const end = freq.length;
    const f = freq[0];
    const v = node[0];
    let hole = 0;
    let child = 1;
    while (child <= end - 2) {
      if (!greater(freq[child], freq[child + 1])) child++;
      freq[hole] = freq[child];
      node[hole] = node[child];
      hole = child;
      child = 2 * hole + 1;
    }
    if (child === end - 1) {
      freq[hole] = freq[child];
      node[hole] = node[child];
      hole = child;
    }
    freq[hole] = f;
    node[hole] = v;
    siftUp(0, hole);
    return top;
  };
  for (let k = freq.length >> 1; k > 0; ) siftDownRange(--k, freq.length);
  const internal: [number, number][] = [];
  while (freq.length > 1) {
    const [f1, i1] = pop();
    internal.push([i1, node[0]]);
    freq[0] = f1 + freq[0];
    node[0] = internal.length + n - 1;
    siftDownRange(0, freq.length);
  }
  const lengths = new Uint8Array(n);
  const stack: [number, number][] = [[node[0], 0]];
  while (stack.length) {
    const [v, depth] = stack.pop()!;
    if (v < n) {
      lengths[v] = depth;
    } else {
      const [left, right] = internal[v - n];
      stack.push([left, depth + 1], [right, depth + 1]);
    }
  }
  let maxLength = 0;
  for (const l of lengths) maxLength = Math.max(maxLength, l);
  if (maxLength > limit) {
    const counts = new Uint32Array(16);
    for (const l of lengths) counts[Math.min(l, limit)]++;
    let total = 0;
    for (let i = 1; i <= limit; i++) total += counts[i] * 2 ** (limit - i);
    while (total > 2 ** limit) {
      let i = limit - 1;
      while (counts[i] === 0) i--;
      counts[i]--;
      counts[limit]--;
      counts[i + 1] += 2;
      total--;
    }
    // sort_unstable_by_key on frequency: equal frequencies may order differently here (valid codes either way).
    const indexes = Array.from({ length: n }, (_, i) => i).sort((a, b) => frequencies[a] - frequencies[b]);
    let len = limit;
    for (const i of indexes) {
      if (frequencies[i] > 0) {
        while (counts[len] === 0) len--;
        lengths[i] = len;
        counts[len]--;
      }
    }
  }
  return lengths;
}

function writeSingleEntryTree(w: BitWriter, symbol: number): void {
  w.put(1, 2);
  if (symbol <= 1) {
    w.put(0, 1);
    w.put(symbol, 1);
  } else {
    w.put(1, 1);
    w.put(symbol, 8);
  }
}

/** write_huffman_tree of image-webp 0.2.4; returns the code lengths and bit-reversed codes. */
function writeHuffmanTree(w: BitWriter, frequencies: Uint32Array): { lengths: Uint8Array; codes: Uint16Array } {
  const lengths = heapHuffmanLengths(frequencies, 15);
  if (!lengths) {
    const used = frequencies.findIndex((f) => f > 0);
    writeSingleEntryTree(w, Math.max(used, 0));
    return { lengths: new Uint8Array(frequencies.length), codes: new Uint16Array(frequencies.length) };
  }
  const codes = canonicalCodes(lengths);
  const lengthFrequencies = new Uint32Array(16);
  for (const l of lengths) lengthFrequencies[l]++;
  const lengthLengths = heapHuffmanLengths(lengthFrequencies, 7);
  const lengthCodes = lengthLengths ? canonicalCodes(lengthLengths) : new Uint16Array(16);
  w.put(0, 1);
  w.put(19 - 4, 4);
  for (const i of CODE_LENGTH_ORDER) {
    if (i > 15 || lengthFrequencies[i] === 0) w.put(0, 3);
    else if (!lengthLengths) w.put(1, 3);
    else w.put(lengthLengths[i], 3);
  }
  if (lengths.length === 256) {
    w.put(1, 1);
    w.put(3, 3);
    w.put(254, 8);
  } else {
    w.put(0, 1);
  }
  if (lengthLengths) for (const l of lengths) w.put(lengthCodes[l], lengthLengths[l]);
  return { lengths, codes };
}

/** image-webp 0.2.4's lossless encoder (subtract-green and a left/top predictor, RLE copies), as dith v0.8.1 writes images with more than 256 colours. */
function encodeWebpTruecolor(img: Image): Uint8Array {
  const { width, height } = img;
  if (width === 0 || width > MAX_DIMENSION || height === 0 || height > MAX_DIMENSION) {
    throw new DithError("RUNTIME_ERROR", "encoding webp output: Invalid dimensions", "Encode a smaller image (maxDim) or use another format.");
  }
  const w = new BitWriter(img.data.length >> 1);
  w.put(0x2f, 8);
  w.put(width - 1, 14);
  w.put(height - 1, 14);
  w.put(1, 1);
  w.put(0, 3);
  w.put(0b101, 3);
  w.put(0b111001, 6);
  w.put(0, 1);
  writeSingleEntryTree(w, 2);
  for (let k = 0; k < 4; k++) writeSingleEntryTree(w, 0);
  w.put(0, 1);
  w.put(0, 1);
  w.put(0, 1);

  const px = img.data.slice(0, width * height * 4);
  for (let i = 0; i < px.length; i += 4) {
    px[i] = (px[i] - px[i + 1]) & 255;
    px[i + 2] = (px[i + 2] - px[i + 1]) & 255;
  }
  const rowBytes = width * 4;
  for (let y = height - 1; y >= 1; y--) {
    const cur = y * rowBytes;
    for (let i = 0; i < rowBytes; i++) px[cur + i] = (px[cur + i] - px[cur - rowBytes + i]) & 255;
  }
  for (let i = rowBytes - 1; i >= 4; i--) px[i] = (px[i] - px[i - 4]) & 255;
  px[3] = (px[3] - 255) & 255;

  const words = new Uint32Array(px.buffer, 0, width * height);
  const f0 = new Uint32Array(256);
  const f1 = new Uint32Array(280);
  const f2 = new Uint32Array(256);
  const f3 = new Uint32Array(256);
  const runLength = (p: number) => {
    let run = 0;
    while (run < 4096 && p + 1 + run < words.length && words[p + 1 + run] === words[p]) run++;
    return run;
  };
  for (let p = 0; p < words.length; ) {
    const v = words[p];
    f0[v & 255]++;
    f1[(v >>> 8) & 255]++;
    f2[(v >>> 16) & 255]++;
    f3[v >>> 24]++;
    const run = runLength(p);
    if (run > 0) f1[run <= 4 ? 256 + run - 1 : 256 + prefixSymbol(run)]++;
    p += 1 + run;
  }
  const c1 = writeHuffmanTree(w, f1);
  const c0 = writeHuffmanTree(w, f0);
  const c2 = writeHuffmanTree(w, f2);
  const c3 = writeHuffmanTree(w, f3);
  writeSingleEntryTree(w, 1);
  for (let p = 0; p < words.length; ) {
    const v = words[p];
    const g = (v >>> 8) & 255;
    const r = v & 255;
    const b = (v >>> 16) & 255;
    const a = v >>> 24;
    w.put(c1.codes[g], c1.lengths[g]);
    w.put(c0.codes[r], c0.lengths[r]);
    w.put(c2.codes[b], c2.lengths[b]);
    w.put(c3.codes[a], c3.lengths[a]);
    const run = runLength(p);
    if (run > 0) {
      if (run <= 4) {
        w.put(c1.codes[256 + run - 1], c1.lengths[256 + run - 1]);
      } else {
        const symbol = 256 + prefixSymbol(run);
        w.put(c1.codes[symbol], c1.lengths[symbol]);
        const extraBits = prefixExtraBits(run);
        w.put((run - 1) & ((1 << extraBits) - 1), extraBits);
      }
    }
    p += 1 + run;
  }
  return riff(w.finish());
}

/** The simple WebP container around a VP8L bitstream. */
function riff(data: Uint8Array): Uint8Array {
  const out = new Uint8Array(20 + data.length + (data.length & 1));
  const view = new DataView(out.buffer);
  out.set([0x52, 0x49, 0x46, 0x46]);
  view.setUint32(4, 12 + data.length + (data.length & 1), true);
  out.set([0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x4c], 8);
  view.setUint32(16, data.length, true);
  out.set(data, 20);
  return out;
}

/** Encode an image's raw VP8L lossless bitstream payload (without the outer RIFF/WEBP wrapper). */
export function encodeVp8lPayload(img: Image): Uint8Array {
  const layout = pngLayout([img]);
  if (layout.kind !== "indexed") {
    const full = encodeWebpTruecolor(img);
    const len = new DataView(full.buffer, full.byteOffset, full.byteLength).getUint32(16, true);
    return full.subarray(20, 20 + len);
  }
  const { width, height } = img;
  if (width > MAX_DIMENSION || height > MAX_DIMENSION) {
    throw new DithError("RUNTIME_ERROR", "WebP supports at most " + MAX_DIMENSION + "x" + MAX_DIMENSION + " pixels, got " + width + "x" + height, "Encode a smaller image (maxDim) or use another format.");
  }
  const palette = layout.palette;
  const widthBits = palette.length <= 2 ? 3 : palette.length <= 4 ? 2 : palette.length <= 16 ? 1 : 0;
  const xsize = Math.ceil(width / (1 << widthBits));
  const bitsPerIndex = 8 >> widthBits;
  const perSymbol = 1 << widthBits;
  const indices = paletteIndices(img, palette);
  const symbols = new Uint8Array(xsize * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) symbols[y * xsize + Math.floor(x / perSymbol)] |= indices[y * width + x] << ((x % perSymbol) * bitsPerIndex);
  }

  const w = new BitWriter((symbols.length >> 1) + 64);
  w.put(0x2f, 8);
  w.put(width - 1, 14);
  w.put(height - 1, 14);
  w.put(palette.some((c) => c >>> 24 < 255) ? 1 : 0, 1);
  w.put(0, 3);
  w.put(1, 1);
  w.put(3, 2);
  w.put(palette.length - 1, 8);
  const table = newTokens(palette.length);
  let previous = 0;
  for (const color of palette) {
    let delta = 0;
    for (let shift = 0; shift < 32; shift += 8) delta |= ((((color >>> shift) & 255) - ((previous >>> shift) & 255)) & 255) << shift;
    pushToken(table, 0, delta >>> 0);
    previous = color;
  }
  w.put(0, 1);
  writeEntropyCodedImage(w, table);
  w.put(0, 1);
  writeMainImage(w, symbols, xsize);

  return w.finish();
}

/** webp.rs encode_lossless: a lossless WebP file; images with more than 256 colours use image-webp's encoder, as in Rust. */
export function encodeWebp(img: Image): Uint8Array {
  const layout = pngLayout([img]);
  if (layout.kind !== "indexed") return encodeWebpTruecolor(img);
  return riff(encodeVp8lPayload(img));
}
