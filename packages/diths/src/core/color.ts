/**
 * Port of crates/dith-core/src/color.rs: sRGB <-> linear light, Oklab, hex parsing. Every f32
 * operation is rounded with `f32()` in Rust's order, and the transcendental parts go through
 * detmath, so results have Rust's exact bits.
 */

import { DithError } from "./errors.ts";
import { powf } from "./math/detmath.ts";
import { asU8, clamp, f32, f32Bits, f32FromBits } from "./math/f32.ts";
import type { Rgb } from "./types.ts";

const C_04045 = f32(0.04045);
const C_12_92 = f32(12.92);
const C_0055 = f32(0.055);
const C_1055 = f32(1.055);
const C_2_4 = f32(2.4);
const C_INV_2_4 = f32(1.0 / C_2_4);
const C_0031308 = f32(0.0031308);

/** A single [0, 1] sRGB channel to linear light (IEC 61966-2-1). */
export function srgbF32ToLinear(c: number): number {
  c = clamp(c, 0, 1);
  return c <= C_04045 ? f32(c / C_12_92) : powf(f32(f32(c + C_0055) / C_1055), C_2_4);
}

/** A single linear-light channel to [0, 1] sRGB. */
export function linearToSrgbF32(c: number): number {
  c = clamp(c, 0, 1);
  return c <= C_0031308 ? f32(C_12_92 * c) : f32(f32(C_1055 * powf(c, C_INV_2_4)) - C_0055);
}

/** `(v.clamp(0, 1) * 255 + 0.5) as u8`. */
export function floatToU8(v: number): number {
  return asU8(f32(f32(clamp(v, 0, 1) * 255) + 0.5));
}

/** sRGB u8 -> linear f32, 256 entries. */
export const SRGB_TO_LINEAR: Float32Array = new Float32Array(256);
for (let i = 0; i < 256; i++) SRGB_TO_LINEAR[i] = srgbF32ToLinear(f32(i / 255));

/** linear f32 -> sRGB u8 in 4096 steps, 4097 entries. */
const LINEAR_TO_SRGB: Uint8Array = new Uint8Array(4097);
for (let i = 0; i <= 4096; i++) LINEAR_TO_SRGB[i] = floatToU8(linearToSrgbF32(f32(i / 4096)));

/** A linear channel to sRGB u8 through the 4097-step table. */
export function linearToSrgbU8(c: number): number {
  const idx = asU8Index(f32(f32(clamp(c, 0, 1) * 4096) + 0.5));
  return LINEAR_TO_SRGB[idx > 4096 ? 4096 : idx];
}

function asU8Index(v: number): number {
  return v > 0 ? Math.trunc(v) : 0;
}

const THIRD = f32(1.0 / 3.0);
const CBRT_ZERO = f32(1e-12);

/** color.rs fast_cbrt_nonneg: a bit-trick seed and two f32 Newton steps. */
export function fastCbrtNonneg(x: number): number {
  if (x <= CBRT_ZERO) return 0;
  let y = f32FromBits((Math.floor(f32Bits(x) / 3) + 0x2a51067f) >>> 0);
  y = f32(f32(f32(2 * y) + f32(x / f32(y * y))) * THIRD);
  y = f32(f32(f32(2 * y) + f32(x / f32(y * y))) * THIRD);
  return y;
}

const L0 = f32(0.41222147), L1 = f32(0.53633255), L2 = f32(0.051445995);
const M0 = f32(0.2119035), M1 = f32(0.6806995), M2 = f32(0.10739696);
const S0 = f32(0.08830246), S1 = f32(0.28171884), S2 = f32(0.6299787);
const A0 = f32(0.21045426), A1 = f32(0.7936178), A2 = f32(0.004072047);
const B0 = f32(1.9779985), B1 = f32(2.4285922), B2 = f32(0.4505937);
const C0 = f32(0.025904037), C1 = f32(0.78277177), C2 = f32(0.80867577);

/** LinearRgb::to_oklab, writing [L, a, b] to out[at..at + 3] (no allocation). */
export function linearToOklab(r: number, g: number, b: number, out: Float32Array, at = 0): void {
  r = r > 0 ? r : 0;
  g = g > 0 ? g : 0;
  b = b > 0 ? b : 0;
  const l = f32(f32(f32(L0 * r) + f32(L1 * g)) + f32(L2 * b));
  const m = f32(f32(f32(M0 * r) + f32(M1 * g)) + f32(M2 * b));
  const s = f32(f32(f32(S0 * r) + f32(S1 * g)) + f32(S2 * b));
  const l_ = fastCbrtNonneg(l);
  const m_ = fastCbrtNonneg(m);
  const s_ = fastCbrtNonneg(s);
  out[at] = f32(f32(f32(A0 * l_) + f32(A1 * m_)) - f32(A2 * s_));
  out[at + 1] = f32(f32(f32(B0 * l_) - f32(B1 * m_)) + f32(B2 * s_));
  out[at + 2] = f32(f32(f32(C0 * l_) + f32(C1 * m_)) - f32(C2 * s_));
}

const P0 = f32(0.39633778), P1 = f32(0.21580376);
const Q0 = f32(0.105561346), Q1 = f32(0.06385417);
const R0 = f32(0.08948418), R1 = f32(1.2914855);
const X0 = f32(4.0767417), X1 = f32(3.3077116), X2 = f32(0.23096994);
const Y0 = f32(-1.268438), Y1 = f32(2.6097574), Y2 = f32(0.34131938);
const Z0 = f32(-0.0041960863), Z1 = f32(0.7034186), Z2 = f32(1.7076147);

/** Oklab::to_linear, writing clamped linear [r, g, b] to out[at..at + 3]. */
export function oklabToLinear(L: number, a: number, b: number, out: Float32Array, at = 0): void {
  const l_ = f32(f32(L + f32(P0 * a)) + f32(P1 * b));
  const m_ = f32(f32(L - f32(Q0 * a)) - f32(Q1 * b));
  const s_ = f32(f32(L - f32(R0 * a)) - f32(R1 * b));
  const l = f32(f32(l_ * l_) * l_);
  const m = f32(f32(m_ * m_) * m_);
  const s = f32(f32(s_ * s_) * s_);
  out[at] = clamp(f32(f32(f32(X0 * l) - f32(X1 * m)) + f32(X2 * s)), 0, 1);
  out[at + 1] = clamp(f32(f32(f32(Y0 * l) + f32(Y1 * m)) - f32(Y2 * s)), 0, 1);
  out[at + 2] = clamp(f32(f32(f32(Z0 * l) - f32(Z1 * m)) + f32(Z2 * s)), 0, 1);
}

const LUM_R = f32(0.2126), LUM_G = f32(0.7152), LUM_B = f32(0.0722);

/** LinearRgb::luminance (Rec. 709), clamped to [0, 1]. */
export function linearLuminance(r: number, g: number, b: number): number {
  return clamp(f32(f32(f32(LUM_R * r) + f32(LUM_G * g)) + f32(LUM_B * b)), 0, 1);
}

/** Rgb::to_hex: lowercase #rrggbb. */
export function toHex(c: Rgb): string {
  return "#" + ((1 << 24) | (c.r << 16) | (c.g << 8) | c.b).toString(16).slice(1);
}

function hexError(input: string): DithError {
  return new DithError("INVALID_HEX_COLOR", `invalid hex color '${input}': expected #RGB, #RRGGBB, or #RRGGBBAA`, "Use hex format like #111111, #f5efe6, or shorthand #000.");
}

/** Rust's u8::from_str_radix(s, 16): an optional leading '+', then hex digits. */
function hexByte(s: string): number {
  const digits = s.startsWith("+") ? s.slice(1) : s;
  if (!/^[0-9a-fA-F]+$/.test(digits)) return -1;
  return parseInt(digits, 16);
}

/** Rgb::from_str: #RGB, #RRGGBB or #RRGGBBAA (alpha ignored), with or without '#'. */
export function parseHex(s: string): Rgb {
  const trimmed = s.trim();
  const hex = trimmed.startsWith("#") ? trimmed.slice(1) : trimmed;
  const bytes = new TextEncoder().encode(hex);
  if (bytes.length === 3) {
    const nibble = (b: number) => (b >= 48 && b <= 57 ? b - 48 : b >= 97 && b <= 102 ? b - 87 : b >= 65 && b <= 70 ? b - 55 : -1);
    const v = Array.from(bytes, (b) => nibble(b) * 17);
    if (v.some((x) => x < 0)) throw hexError(trimmed);
    return { r: v[0], g: v[1], b: v[2] };
  }
  if (bytes.length === 6 || bytes.length === 8) {
    const parts = [hex.slice(0, 2), hex.slice(2, 4), hex.slice(4, 6), hex.slice(6, 8)].slice(0, bytes.length / 2).map(hexByte);
    if (parts.some((x) => x < 0 || x > 255)) throw hexError(trimmed);
    return { r: parts[0], g: parts[1], b: parts[2] };
  }
  throw hexError(trimmed);
}
