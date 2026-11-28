/**
 * huffman.rs: bit output, canonical prefix codes and fixed-point entropy estimates shared by the
 * DEFLATE and VP8L encoders. Everything is integer arithmetic, so results match dith v0.8.1 bit
 * for bit on every platform.
 */

/** Fractional bits of the fixed-point costs. */
export const COST_SHIFT = 8;
/** One bit in fixed-point cost units. */
export const ONE_BIT: number = 1 << COST_SHIFT;

/** round(log2(1 + i / 256) * 256) for i in 0..=256, built as log2_fraction_table does. */
const LOG2_FRACTION = new Uint16Array(257);
for (let i = 1; i < 256; i++) {
  let x = BigInt(256 + i) << 22n;
  let result = 0n;
  for (let bit = 0; bit < 16; bit++) {
    x = (x * x) >> 30n;
    result <<= 1n;
    if (x >= 2n << 30n) {
      x >>= 1n;
      result |= 1n;
    }
  }
  LOG2_FRACTION[i] = Number((result + 128n) >> 8n);
}
LOG2_FRACTION[256] = 256;

const TWO_32 = 4294967296;

/** floor(log2(value)) for an integer 1 <= value < 2^53. */
export function ilog2(value: number): number {
  return value < TWO_32 ? 31 - Math.clz32(value) : 63 - Math.clz32(Math.floor(value / TWO_32));
}

/** log2(value) in 1/256 bit units (0 below 2). */
export function log2Q8(value: number): number {
  if (value < 2) return 0;
  const high = ilog2(value);
  const mantissa = high >= 8 ? Math.floor(value / 2 ** (high - 8)) : value << (8 - high);
  return (high << COST_SHIFT) + LOG2_FRACTION[mantissa - 256];
}

/** Shannon entropy of histogram[start..end] in 1/256 bit units. */
export function entropyQ8(histogram: ArrayLike<number>, start = 0, end: number = histogram.length): number {
  let total = 0;
  let weighted = 0;
  for (let i = start; i < end; i++) {
    const count = histogram[i];
    if (count > 0) {
      total += count;
      weighted += count * log2Q8(count);
    }
  }
  return Math.max(total * log2Q8(total) - weighted, 0);
}

/** Estimated cost of each symbol from its frequency, clamped to min..=max; unused symbols cost one bit more than a symbol seen once. */
export function symbolCostsQ8(histogram: ArrayLike<number>, minCost: number, maxCost: number, start = 0, end: number = histogram.length): Uint32Array {
  let total = 0;
  for (let i = start; i < end; i++) total += histogram[i];
  const logTotal = log2Q8(Math.max(total, 1));
  const out = new Uint32Array(end - start);
  for (let i = start; i < end; i++) {
    const count = histogram[i];
    const cost = count === 0 ? logTotal + ONE_BIT : Math.max(logTotal - log2Q8(count), 0);
    out[i - start] = cost < minCost ? minCost : cost > maxCost ? maxCost : cost;
  }
  return out;
}

/** Least-significant-bit-first bit writer. */
export class BitWriter {
  bytes: Uint8Array;
  length = 0;
  private acc = 0;
  private bits = 0;

  constructor(capacity = 1024) {
    this.bytes = new Uint8Array(Math.max(capacity, 64));
  }

  private grow(extra: number): void {
    if (this.length + extra <= this.bytes.length) return;
    let size = this.bytes.length * 2;
    while (size < this.length + extra) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.bytes.subarray(0, this.length));
    this.bytes = next;
  }

  /** Append the low "bits" (at most 32) bits of value. */
  put(value: number, bits: number): void {
    if (bits > 24) {
      this.put(value & 0xffff, 16);
      this.put(value >>> 16, bits - 16);
      return;
    }
    this.acc |= value << this.bits;
    this.bits += bits;
    if (this.bits >= 8) {
      this.grow(4);
      const b = this.bytes;
      do {
        b[this.length++] = this.acc;
        this.acc >>>= 8;
        this.bits -= 8;
      } while (this.bits >= 8);
    }
  }

  /** Number of bits written so far. */
  bitLength(): number {
    return this.length * 8 + this.bits;
  }

  /** Pad with zero bits to the next byte boundary. */
  align(): void {
    if (this.bits > 0) {
      this.grow(1);
      this.bytes[this.length++] = this.acc;
      this.acc = 0;
      this.bits = 0;
    }
  }

  /** Append whole bytes; the writer must be byte aligned. */
  putBytes(bytes: Uint8Array): void {
    this.grow(bytes.length);
    this.bytes.set(bytes, this.length);
    this.length += bytes.length;
  }

  finish(): Uint8Array {
    this.align();
    return this.bytes.slice(0, this.length);
  }
}

/**
 * Huffman code lengths for histogram[start..end], limited to maxLength bits. Fewer than two used
 * symbols yield a single symbol of length 1 (symbol 0 when nothing is used). Over-long codes are
 * fixed by raising the smallest counts until the tree is shallow enough.
 */
export function huffmanLengths(histogram: ArrayLike<number>, maxLength: number, start = 0, end: number = histogram.length): Uint8Array {
  const n = end - start;
  const lengths = new Uint8Array(n);
  const used: number[] = [];
  for (let s = 0; s < n; s++) if (histogram[start + s] > 0) used.push(s);
  if (used.length < 2) {
    lengths[used.length ? used[0] : 0] = 1;
    return lengths;
  }
  const m = used.length;
  const weights = new Float64Array(m);
  const nodes = new Int32Array(m);
  const parent = new Int32Array(2 * m - 1);
  const depth = new Uint32Array(2 * m - 1);
  let floor = 1;
  for (;;) {
    // A binary min-heap on (weight, node), as BinaryHeap<Reverse<(u64, usize)>>.
    let size = 0;
    const less = (i: number, j: number) => weights[i] < weights[j] || (weights[i] === weights[j] && nodes[i] < nodes[j]);
    const swap = (i: number, j: number) => {
      const w = weights[i];
      weights[i] = weights[j];
      weights[j] = w;
      const v = nodes[i];
      nodes[i] = nodes[j];
      nodes[j] = v;
    };
    const push = (w: number, node: number) => {
      let i = size++;
      weights[i] = w;
      nodes[i] = node;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (!less(i, p)) break;
        swap(i, p);
        i = p;
      }
    };
    const pop = () => {
      size--;
      swap(0, size);
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= size) break;
        const c = l + 1 < size && less(l + 1, l) ? l + 1 : l;
        if (!less(c, i)) break;
        swap(c, i);
        i = c;
      }
    };
    for (let k = 0; k < m; k++) push(Math.max(histogram[start + used[k]], floor), k);
    let next = m;
    while (size >= 2) {
      const wa = weights[0];
      const a = nodes[0];
      pop();
      const wb = weights[0];
      const b = nodes[0];
      pop();
      parent[a] = next;
      parent[b] = next;
      push(wa + wb, next);
      next++;
    }
    depth[next - 1] = 0;
    for (let node = next - 2; node >= 0; node--) depth[node] = depth[parent[node]] + 1;
    let fits = true;
    for (let k = 0; k < m; k++) if (depth[k] > maxLength) fits = false;
    if (fits) {
      for (let k = 0; k < m; k++) lengths[used[k]] = depth[k];
      return lengths;
    }
    floor *= 2;
  }
}

/** Canonical codes for lengths (at most 15 bits each), bit-reversed for LSB-first writing. */
export function canonicalCodes(lengths: ArrayLike<number>): Uint16Array {
  const count = new Uint16Array(16);
  for (let i = 0; i < lengths.length; i++) count[lengths[i]]++;
  count[0] = 0;
  const next = new Uint16Array(16);
  for (let length = 1; length < 16; length++) next[length] = (next[length - 1] + count[length - 1]) << 1;
  const codes = new Uint16Array(lengths.length);
  for (let i = 0; i < lengths.length; i++) {
    const length = lengths[i];
    if (length === 0) continue;
    let code = next[length]++;
    let reversed = 0;
    for (let k = 0; k < length; k++) {
      reversed = (reversed << 1) | (code & 1);
      code >>= 1;
    }
    codes[i] = reversed;
  }
  return codes;
}

/**
 * Run-length tokens for a list of code lengths, as flattened [symbol, extra] pairs: 0..=15
 * literal, 16 repeats the previous length 3..=6 times, 17 and 18 emit 3..=10 and 11..=138 zeros.
 */
export function codeLengthTokens(lengths: ArrayLike<number>): number[] {
  const tokens: number[] = [];
  let i = 0;
  while (i < lengths.length) {
    const value = lengths[i];
    let run = 1;
    while (i + run < lengths.length && lengths[i + run] === value) run++;
    i += run;
    let remaining = run;
    if (value === 0) {
      while (remaining >= 11) {
        const n = Math.min(remaining, 138);
        tokens.push(18, n - 11);
        remaining -= n;
      }
      if (remaining >= 3) {
        tokens.push(17, remaining - 3);
        remaining = 0;
      }
    } else {
      tokens.push(value, 0);
      remaining--;
      while (remaining >= 3) {
        const n = Math.min(remaining, 6);
        tokens.push(16, n - 3);
        remaining -= n;
      }
    }
    for (; remaining > 0; remaining--) tokens.push(value, 0);
  }
  return tokens;
}
