/**
 * SplitMix64 (palette.rs), the PRNG behind --seed, --noise, random and ign dithers, k-means++ seeding
 * and generator noise. u64 arithmetic in two u32 halves, no BigInt and no allocation per draw.
 */

/** High 32 bits of the 64-bit product of two u32 values. */
export function mulHi(a: number, b: number): number {
  const a0 = a & 0xffff;
  const a1 = a >>> 16;
  const b0 = b & 0xffff;
  const b1 = b >>> 16;
  const p00 = a0 * b0;
  const p01 = a0 * b1;
  const p10 = a1 * b0;
  const mid = (p00 >>> 16) + (p01 & 0xffff) + (p10 & 0xffff);
  return (a1 * b1 + (p01 >>> 16) + (p10 >>> 16) + Math.floor(mid / 65536)) >>> 0;
}

export class SplitMix64 {
  #hi: number;
  #lo: number;

  /** Seed with a u64 given as a non-negative integer number (exact up to 2^53) or a bigint. */
  constructor(seed: number | bigint, xorHi = 0, xorLo = 0) {
    const s = BigInt(seed) & 0xffffffffffffffffn;
    this.#hi = (Number(s >> 32n) ^ xorHi) >>> 0;
    this.#lo = (Number(s & 0xffffffffn) ^ xorLo) >>> 0;
  }

  /** Restart from the u64 state `hi << 32 | lo` (u32 halves), as `SplitMix64::new` does, without allocating. */
  reseed(hi: number, lo: number): void {
    this.#hi = hi >>> 0;
    this.#lo = lo >>> 0;
  }

  /** Advance and leave the u64 output in out[0] (high) and out[1] (low). */
  nextU64(out: Uint32Array): void {
    // state += 0x9E3779B97F4A7C15
    let lo = this.#lo + 0x7f4a7c15;
    let hi = (this.#hi + 0x9e3779b9 + (lo > 0xffffffff ? 1 : 0)) >>> 0;
    lo >>>= 0;
    this.#hi = hi;
    this.#lo = lo;
    // z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9
    let xl = (lo ^ ((lo >>> 30) | (hi << 2))) >>> 0;
    let xh = (hi ^ (hi >>> 30)) >>> 0;
    hi = (mulHi(xl, 0x1ce4e5b9) + Math.imul(xh, 0x1ce4e5b9) + Math.imul(xl, 0xbf58476d)) >>> 0;
    lo = Math.imul(xl, 0x1ce4e5b9) >>> 0;
    // z = (z ^ (z >> 27)) * 0x94D049BB133111EB
    xl = (lo ^ ((lo >>> 27) | (hi << 5))) >>> 0;
    xh = (hi ^ (hi >>> 27)) >>> 0;
    hi = (mulHi(xl, 0x133111eb) + Math.imul(xh, 0x133111eb) + Math.imul(xl, 0x94d049bb)) >>> 0;
    lo = Math.imul(xl, 0x133111eb) >>> 0;
    // z ^ (z >> 31)
    out[0] = (hi ^ (hi >>> 31)) >>> 0;
    out[1] = (lo ^ ((lo >>> 31) | (hi << 1))) >>> 0;
  }

  /** `(next_u64() >> 40) as f32 / 2^24`. */
  nextF32(): number {
    this.nextU64(WORDS);
    return (WORDS[0] >>> 8) / 16777216;
  }

  /** `(next_u64() >> 11) as f64 / 2^53`. */
  nextF64(): number {
    this.nextU64(WORDS);
    return (WORDS[0] * 2097152 + (WORDS[1] >>> 11)) / 9007199254740992;
  }
}

const WORDS = new Uint32Array(2);
