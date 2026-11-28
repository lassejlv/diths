/**
 * Bit-exact port of crates/dith-core/src/detmath.rs: deterministic powf, exp, sin, cos, powi, hypot
 * and cbrt. Rust evaluates these in f64 with only + - * / and sqrt (no FMA), and so does this file,
 * in the same order, so every result has the same bits as v0.8.1 native and wasm. Tables are built
 * at load with the same f64 operations as Rust's const fns.
 */

import { f64FromWords, f64Hi, f64Lo } from "./f32.ts";

const TABLE_BITS = 7;
const STEPS = 1 << TABLE_BITS;
const EXP_BITS = 10;
const EXP_STEPS = 1 << EXP_BITS;
const ROUND_SHIFT = 6755399441055744.0;
const LN_2 = 0.6931471805599453;
const LOG2_E = 1.4426950408889634;
const FRAC_1_PI = 0.3183098861837907;
/** pi / 128 split in two (fdlibm's pi/2 split divided by 64): bits 0x3F9921FB54400000 and 0x3D70B4611A626331. */
const PI_STEP_HI = f64FromWords(0x3f9921fb, 0x54400000);
const PI_STEP_LO = f64FromWords(0x3d70b461, 0x1a626331);

function lnSeries(x: number): number {
  const s = (x - 1.0) / (x + 1.0);
  const s2 = s * s;
  let term = s;
  let sum = 0.0;
  for (let k = 0; k < 40; k++) {
    sum += term / (2 * k + 1);
    term *= s2;
  }
  return 2.0 * sum;
}

/** For c = 1 + i / STEPS: 1 / c, and -log2 of that rounded reciprocal. */
const LOG2_INV = new Float64Array(STEPS + 1);
const LOG2_C = new Float64Array(STEPS + 1);
for (let i = 0; i <= STEPS; i++) {
  const invC = 1.0 / (1.0 + i / STEPS);
  LOG2_INV[i] = invC;
  LOG2_C[i] = -lnSeries(invC) / LN_2;
}

/** 2^(j / EXP_STEPS). */
const EXP2_TABLE = new Float64Array(EXP_STEPS);
for (let j = 0; j < EXP_STEPS; j++) {
  const z = (j / EXP_STEPS) * LN_2;
  let term = 1.0;
  let sum = 1.0;
  for (let k = 1; k < 30; k++) {
    term *= z / k;
    sum += term;
  }
  EXP2_TABLE[j] = sum;
}

/** 2^k for k in -1022..=1023, exact; scaling by it is Rust's add-to-the-exponent-bits. */
const POW2 = new Float64Array(2046);
for (let k = -1022; k <= 1023; k++) POW2[k + 1022] = f64FromWords((k + 1023) << 20, 0);

const K1 = LOG2_E;
const K2 = -LOG2_E / 2.0;
const K3 = LOG2_E / 3.0;
const K4 = -LOG2_E / 4.0;
const K5 = LOG2_E / 5.0;

/** log2(x) for positive, finite, normal x. */
function log2(x: number): number {
  const hi = f64Hi(x);
  const lo = f64Lo(x);
  const exponent = (hi >>> 20) - 1023;
  const index = ((((hi >>> 12) & (2 * STEPS - 1)) + 1) >>> 1);
  const r = f64FromWords((hi & 0x000fffff) | 0x3ff00000, lo) * LOG2_INV[index] - 1.0;
  const r2 = r * r;
  return exponent + LOG2_C[index] + (r * K1 + r2 * (K2 + r * K3 + r2 * (K4 + r * K5)));
}

const D1 = LN_2 / EXP_STEPS;
const D2 = (D1 * D1) / 2.0;
const D3 = (D2 * D1) / 3.0;

/** 2^(u / EXP_STEPS). */
function exp2Steps(u: number): number {
  if (Number.isNaN(u)) return u;
  if (u > 1023.0 * EXP_STEPS) return Infinity;
  if (u < -1020.0 * EXP_STEPS) return 0.0;
  const shifted = u + ROUND_SHIFT;
  const n = shifted - ROUND_SHIFT;
  const f = u - n;
  return EXP2_TABLE[n & (EXP_STEPS - 1)] * POW2[(n >> EXP_BITS) + 1022] * (1.0 + f * D1 + f * f * (D2 + f * D3));
}

/** x^y for x >= 0, on f32 inputs; returns an f32 value. Negative or NaN x is NaN, powf(x, 0) is 1. */
export function powf(x: number, y: number): number {
  if (y === 0) return 1.0;
  if (Number.isNaN(x) || Number.isNaN(y) || x < 0) return NaN;
  if (x === 0) return y > 0 ? 0.0 : Infinity;
  if (!Number.isFinite(x)) return y > 0 ? Infinity : 0.0;
  return Math.fround(exp2Steps(y * EXP_STEPS * log2(x)));
}

/** e^x on an f32; returns an f32 value. */
export function exp(x: number): number {
  return Math.fround(exp2Steps(x * (EXP_STEPS * LOG2_E)));
}

/** e^x in f64. */
export function expF64(x: number): number {
  return exp2Steps(x * (EXP_STEPS * LOG2_E));
}

const SIN_STEPS = 128;
const SIN_TABLE = new Float64Array(2 * SIN_STEPS);
const COS_TABLE = new Float64Array(2 * SIN_STEPS);
for (let k = 0; k < 2 * SIN_STEPS; k++) {
  const a = k * PI_STEP_HI + k * PI_STEP_LO;
  let s = 0.0;
  let c = 0.0;
  let term = 1.0;
  for (let i = 0; i < 60; ) {
    if (i % 2 === 0) c += i % 4 === 0 ? term : -term;
    else s += i % 4 === 1 ? term : -term;
    i += 1;
    term *= a / i;
  }
  SIN_TABLE[k] = s;
  COS_TABLE[k] = c;
}

const STEP = PI_STEP_HI + PI_STEP_LO;
const S1 = STEP;
const S3 = (-S1 * STEP * STEP) / 6.0;
const S5 = (-S3 * STEP * STEP) / 20.0;
const C2 = (-STEP * STEP) / 2.0;
const C4 = (-C2 * STEP * STEP) / 12.0;
const C6 = (-C4 * STEP * STEP) / 30.0;

/** sin(x) in f64 (sin_cos_f64's first half). */
export function sinF64(x: number): number {
  const steps = x * (SIN_STEPS * FRAC_1_PI);
  const shifted = steps + ROUND_SHIFT;
  const n = shifted - ROUND_SHIFT;
  const f = steps - n;
  const z = f * f;
  const sinR = f * S1 + f * z * (S3 + z * S5);
  const cosR = 1.0 + z * C2 + z * z * (C4 + z * C6);
  const k = n & (2 * SIN_STEPS - 1);
  return SIN_TABLE[k] * cosR + COS_TABLE[k] * sinR;
}

/** cos(x) in f64 (sin_cos_f64's second half). */
export function cosF64(x: number): number {
  const steps = x * (SIN_STEPS * FRAC_1_PI);
  const shifted = steps + ROUND_SHIFT;
  const n = shifted - ROUND_SHIFT;
  const f = steps - n;
  const z = f * f;
  const sinR = f * S1 + f * z * (S3 + z * S5);
  const cosR = 1.0 + z * C2 + z * z * (C4 + z * C6);
  const k = n & (2 * SIN_STEPS - 1);
  return COS_TABLE[k] * cosR - SIN_TABLE[k] * sinR;
}

/** sin(x) on an f32; returns an f32 value. */
export function sin(x: number): number {
  return Math.fround(sinF64(x));
}

/** cos(x) on an f32; returns an f32 value. */
export function cos(x: number): number {
  return Math.fround(cosF64(x));
}

/** x^n by repeated squaring in f64, rounded once to f32. */
export function powi(x: number, n: number): number {
  let base = x;
  let result = 1.0;
  while (n > 0) {
    if (n & 1) result *= base;
    base *= base;
    n >>>= 1;
  }
  return Math.fround(result);
}

/** sqrt(x^2 + y^2) of two f32 values, in f64, rounded once to f32. */
export function hypot(x: number, y: number): number {
  return Math.fround(Math.sqrt(x * x + y * y));
}

const MIN_POSITIVE = 2.2250738585072014e-308;
/** 0x2A9F_7893_782D_A1CE in u32 halves. */
const CBRT_MAGIC_HI = 0x2a9f7893;
const CBRT_MAGIC_LO = 0x782da1ce;

/** Cube root in f64 (Rust: bit-trick seed, four Newton steps). */
export function cbrt(x: number): number {
  if (x === 0 || !Number.isFinite(x)) return x;
  if (x < 0) return -cbrt(-x);
  if (x < MIN_POSITIVE) return cbrt(x * 18014398509481984.0) / 262144.0;
  // f64::from_bits(x.to_bits() / 3 + MAGIC), the u64 division done in two exact halves.
  const hi = f64Hi(x);
  const qHi = Math.floor(hi / 3);
  const lo = Math.floor(((hi - qHi * 3) * 4294967296 + f64Lo(x)) / 3) + CBRT_MAGIC_LO;
  const carry = lo >= 4294967296 ? 1 : 0;
  let y = f64FromWords(qHi + CBRT_MAGIC_HI + carry, lo - carry * 4294967296);
  for (let i = 0; i < 4; i++) y = (2.0 * y + x / (y * y)) / 3.0;
  return y;
}
