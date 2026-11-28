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
 * The shortest decimal digits that read back as this f32 (what Rust's `{}` and serde_json/ryu
 * print), as [digits, exponent] with value = 0.digits * 10^exponent.
 */
function shortestF32(x: number): [string, number] {
  for (let p = 1; p <= 9; p++) {
    const s = x.toExponential(p - 1);
    if (Math.fround(Number(s)) === x) {
      const [mant, exp] = s.split("e");
      return [mant.replace(".", "").replace(/0+$/, "") || "0", Number(exp) + 1];
    }
  }
  const s = x.toExponential(8);
  return [s.split("e")[0].replace(".", ""), Number(s.split("e")[1]) + 1];
}

/** An f32 the way Rust's `Display` prints it: shortest round-trip digits, never an exponent ("2", "0.1", "0.0000001"). */
export function displayF32(x: number): string {
  if (Number.isNaN(x)) return "NaN";
  if (!Number.isFinite(x)) return x > 0 ? "inf" : "-inf";
  if (x === 0) return Object.is(x, -0) ? "-0" : "0";
  const sign = x < 0 ? "-" : "";
  const [digits, exp] = shortestF32(Math.abs(x));
  if (exp <= 0) return sign + "0." + "0".repeat(-exp) + digits;
  if (exp >= digits.length) return sign + digits + "0".repeat(exp - digits.length);
  return sign + digits.slice(0, exp) + "." + digits.slice(exp);
}
