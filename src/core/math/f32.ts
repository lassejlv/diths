/**
 * f32 discipline for porting Rust's f32 code bit-exactly.
 *
 * A JS number is an f64. An f32 `+ - * /` or `sqrt` is the f64 operation followed by
 * `Math.fround`: f64 carries more than twice f32's precision, so rounding twice gives the same bits
 * as rounding once. So every f32 operation in Rust becomes one `f32(...)` here, in the same order,
 * and every f32 literal becomes `f32(literal)` (or a precomputed constant). Never let two f32
 * operations run in f64 before one rounding, and never use Math.pow/exp/sin/cos/cbrt/hypot on an
 * output path: use detmath.ts.
 */

export const f32: (x: number) => number = Math.fround;

const scratch = new ArrayBuffer(8);
const F32 = new Float32Array(scratch, 0, 1);
const U32 = new Uint32Array(scratch, 0, 2);
const F64 = new Float64Array(scratch);
/** Index of the high word of an f64 in U32 (every JS engine in use is little-endian; checked here). */
const HI = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1 ? 1 : 0;
const LO = 1 - HI;

/** `x.to_bits()` of an f32 value, as an unsigned 32-bit integer. */
export function f32Bits(x: number): number {
  F32[0] = x;
  return U32[0];
}

/** `f32::from_bits(bits)`. */
export function f32FromBits(bits: number): number {
  U32[0] = bits;
  return F32[0];
}

/** High 32 bits of `x.to_bits()` for an f64. */
export function f64Hi(x: number): number {
  F64[0] = x;
  return U32[HI];
}

/** Low 32 bits of `x.to_bits()` for an f64. */
export function f64Lo(x: number): number {
  F64[0] = x;
  return U32[LO];
}

/** `f64::from_bits((hi << 32) | lo)`. */
export function f64FromWords(hi: number, lo: number): number {
  U32[HI] = hi;
  U32[LO] = lo;
  return F64[0];
}

/** Rust's `clamp` on floats: NaN stays NaN. */
export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Rust's saturating `v as u8`: truncates toward zero, NaN becomes 0. */
export function asU8(v: number): number {
  return v >= 255 ? 255 : v > 0 ? Math.trunc(v) : 0;
}

/** Rust's saturating `v as u32`. */
export function asU32(v: number): number {
  return v >= 4294967295 ? 4294967295 : v > 0 ? Math.trunc(v) : 0;
}

/** Rust's `f32::round` / `f64::round`: half away from zero. */
export function round(v: number): number {
  return v < 0 ? -Math.round(-v) : Math.round(v);
}

/**
 * `Math.round(v)` for an f32 value `v` from 0 to 2^31, as an int32 and several times faster in hot
 * loops: `v + 0.5` is exact in f64 wherever it can reach the next integer.
 */
export function roundNonNegative(v: number): number {
  return (v + 0.5) | 0;
}

/**
 * The shortest decimal `c * 10^p` that reads back as the float `mant * 2^exp` (IEEE round-half-even
 * parsing, so the interval ends count when `mant` is even), and of those the closest. Exact ties go to
 * an even `c` in Schubfach/zmij (serde_json) and ECMAScript's Number::toString, and up in Rust's `{}`
 * (`tieUp`). `lowerTight` marks the bottom of a binade, whose lower neighbour is half as far away.
 */
function shortest(mant: bigint, exp: number, lowerTight: boolean, tieUp: boolean): [string, number] {
  const even = (mant & 1n) === 0n;
  let lo = 4n * mant - (lowerTight ? 1n : 2n);
  let v = 4n * mant;
  let hi = 4n * mant + 2n;
  let den = 1n;
  if (exp - 2 >= 0) {
    const m = 1n << BigInt(exp - 2);
    lo *= m;
    v *= m;
    hi *= m;
  } else {
    den = 1n << BigInt(2 - exp);
  }
  for (let p = Math.floor(Math.log10(Number(mant)) + exp * Math.LOG10E * Math.LN2) + 2; ; p--) {
    const s = 10n ** BigInt(Math.abs(p));
    const d = p >= 0 ? den * s : den;
    const L = p >= 0 ? lo : lo * s;
    const H = p >= 0 ? hi : hi * s;
    const cmin = even ? (L + d - 1n) / d : L / d + 1n;
    const cmax = even ? H / d : (H + d - 1n) / d - 1n;
    if (cmin > cmax) continue;
    const V = p >= 0 ? v : v * s;
    const f = V / d;
    const r2 = 2n * (V - f * d);
    let c = r2 < d ? f : r2 > d || tieUp ? f + 1n : (f & 1n) === 0n ? f : f + 1n;
    if (c < cmin) c = cmin;
    if (c > cmax) c = cmax;
    let digits = c.toString();
    let q = p;
    while (digits.length > 1 && digits.endsWith("0")) {
      digits = digits.slice(0, -1);
      q++;
    }
    return [digits, q];
  }
}

/** Shortest round-trip digits of an f32 value (non-zero, finite): value = digits * 10^p. */
function f32Shortest(x: number, tieUp: boolean): [string, number] {
  const bits = f32Bits(x) & 0x7fffffff;
  const e = bits >>> 23;
  const m = bits & 0x7fffff;
  return e === 0 ? shortest(BigInt(m), -149, false, tieUp) : shortest(BigInt(m | 0x800000), e - 150, m === 0 && e > 1, tieUp);
}

/** Shortest round-trip digits of an f64 value (non-zero, finite): value = digits * 10^p. */
function f64Shortest(x: number, tieUp: boolean): [string, number] {
  const hi = f64Hi(x) & 0x7fffffff;
  const e = hi >>> 20;
  const m = (BigInt(hi & 0xfffff) << 32n) | BigInt(f64Lo(x));
  return e === 0 ? shortest(m, -1074, false, tieUp) : shortest(m | (1n << 52n), e - 1075, m === 0n && e > 1, tieUp);
}

/** Digits and the power of ten of the first digit. */
function sci(x: number, single: boolean, tieUp: boolean): [string, number] {
  const [digits, p] = single ? f32Shortest(Math.abs(x), tieUp) : f64Shortest(Math.abs(x), tieUp);
  return [digits, digits.length - 1 + p];
}

function fixed(digits: string, e: number): string {
  if (e < 0) return "0." + "0".repeat(-e - 1) + digits;
  if (digits.length <= e + 1) return digits + "0".repeat(e + 1 - digits.length);
  return digits.slice(0, e + 1) + "." + digits.slice(e + 1);
}

function display(x: number, single: boolean): string {
  if (Number.isNaN(x)) return "NaN";
  if (!Number.isFinite(x)) return x > 0 ? "inf" : "-inf";
  if (x === 0) return Object.is(x, -0) ? "-0" : "0";
  const [digits, e] = sci(x, single, true);
  return (x < 0 ? "-" : "") + fixed(digits, e);
}

/** An f32 the way Rust's `Display` prints it: shortest round-trip digits, never an exponent ("2", "0.1", "0.0000001"). */
export function displayF32(x: number): string {
  return display(x, true);
}

/** An f64 the way Rust's `Display` prints it. */
export function displayF64(x: number): string {
  return display(x, false);
}

function json(x: number, single: boolean): string {
  if (!Number.isFinite(x)) return "null";
  if (x === 0) return Object.is(x, -0) ? "-0.0" : "0.0";
  const [digits, e] = sci(x, single, false);
  const sign = x < 0 ? "-" : "";
  if (e >= (single ? -6 : -5) && e <= (single ? 12 : 15)) {
    const text = fixed(digits, e);
    return sign + (text.includes(".") ? text : text + ".0");
  }
  return sign + digits[0] + (digits.length > 1 ? "." + digits.slice(1) : "") + "e" + (e < 0 ? "-" : "+") + Math.abs(e);
}

/** An f32 as serde_json 1.0.154 writes it (zmij): `1.0`, `0.15`, `1e-7`, `1e+13`; NaN and infinities as `null`. */
export function jsonF32(x: number): string {
  return json(x, true);
}

/** An f64 as serde_json 1.0.154 writes it (zmij): fixed notation for exponents -5..=15. */
export function jsonF64(x: number): string {
  return json(x, false);
}

/**
 * An f32 as JSON readers see it after serde_json printed it: its shortest decimal parsed as an f64
 * (0.15f32 becomes 0.15, not 0.15000000596046448). Reports and recipes hold f32 fields this way.
 */
export function f32ToJsonNumber(x: number): number {
  return Number.isFinite(x) ? Number(jsonF32(x)) : x;
}
