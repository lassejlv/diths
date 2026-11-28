/**
 * Port of crates/dith-core/src/generate.rs: the procedural source patterns "dith generate" dithers.
 * Every f32 operation is one f32() in Rust's order and every transcendental goes through detmath,
 * so each pattern has Rust's exact pixels. Terms Rust recomputes per pixel from x alone or y alone
 * are computed once per column or row (the same f32 expression, so the same bits), and patterns
 * centred on the canvas are rendered for one quadrant and mirrored, which is exact because
 * x - (w - 1) / 2 and its mirror differ only in sign.
 */

import { GENERATORS } from "../catalog.ts";
import { floatToU8, linearToOklab, linearToSrgbF32, SRGB_TO_LINEAR } from "../color.ts";
import { notPorted } from "../errors.ts";
import { cos, exp, powf, powi, sin } from "../math/detmath.ts";
import { clamp, f32, round } from "../math/f32.ts";
import { SplitMix64 } from "../math/splitmix.ts";
import type { GeneratorInfo } from "../../types.ts";
import type { Image, Rgb } from "../types.ts";

/** Pattern ids in Rust's Pattern::ALL order (serde kebab-case). */
export const PATTERNS = ["linear-gradient", "radial-gradient", "mesh", "sphere", "waves", "noise", "rings", "plasma", "checkerboard", "inflate"] as const;

export type Pattern = (typeof PATTERNS)[number];

/** Pattern::info: discovery metadata (what "dith list generators" prints). */
export function patternInfo(pattern: Pattern): GeneratorInfo {
  return GENERATORS.find((g) => g.id === pattern)!;
}

/** inflate.rs InflateParams: form and lighting of the inflate pattern (f32 fields). */
export interface InflateParams {
  depth: number;
  specular: number;
  rim: number;
  ambient: number;
  blend: number;
  ground_shadow: number;
}

/** generate.rs GenerateOptions with Rust's field names. Float fields are Rust f32s and are rounded to f32 on entry. */
export interface GenerateOptions {
  pattern: Pattern;
  width: number;
  height: number;
  /** Degrees: linear-gradient and waves direction, sphere's key light. */
  angle: number;
  /** Frequency / scale multiplier (1 = balanced default). */
  frequency: number;
  /** Colour stops interpolated in Oklab (fewer than two means black to white). */
  stops: Rgb[];
  /** u64 seed for mesh and noise: a non-negative integer number (exact below 2^53) or a bigint. */
  seed: number | bigint;
  /** Seamless loop phase, taken rem_euclid(1). */
  phase: number;
  /** Motion travel scale, clamped to [0, 4]. */
  motion_amplitude: number;
  inflate: InflateParams;
  /** inflate.rs InflateShape for the inflate pattern (a centred disc when absent); owned by the inflate port. */
  shape?: unknown;
}

/** impl Default for GenerateOptions. */
export function defaultGenerateOptions(): GenerateOptions {
  return {
    pattern: "sphere",
    width: 640,
    height: 480,
    angle: 135,
    frequency: 1,
    stops: [
      { r: 0x0f, g: 0x17, b: 0x2a },
      { r: 0xf8, g: 0xfa, b: 0xfc },
    ],
    seed: 42,
    phase: 0,
    motion_amplitude: 1,
    inflate: { depth: 1, specular: f32(0.42), rim: f32(0.28), ambient: f32(0.08), blend: 0, ground_shadow: 0 },
  };
}

const TAU = f32(2 * Math.PI);
const RADS_PER_DEG = f32(f32(Math.PI) / 180);
const C_0_02 = f32(0.02);
const C_0_04 = f32(0.04);
const C_0_045 = f32(0.045);
const C_0_08 = f32(0.08);
const C_0_1 = f32(0.1);
const C_0_12 = f32(0.12);
const C_0_125 = f32(0.125);
const C_0_14 = f32(0.14);
const C_0_15 = f32(0.15);
const C_0_16 = f32(0.16);
const C_0_2 = f32(0.2);
const C_0_25 = f32(0.25);
const C_0_28 = f32(0.28);
const C_0_35 = f32(0.35);
const C_0_36 = f32(0.36);
const C_0_38 = f32(0.38);
const C_0_42 = f32(0.42);
const C_0_45 = f32(0.45);
const C_0_55 = f32(0.55);
const C_0_65 = f32(0.65);
const C_0_7 = f32(0.7);
const C_0_78 = f32(0.78);
const C_0_84 = f32(0.84);
const C_0_85 = f32(0.85);
const C_0_92 = f32(0.92);
const C_0_98 = f32(0.98);
const C_1_15 = f32(1.15);
const C_1_2 = f32(1.2);
const C_1_8 = f32(1.8);
const C_2_02 = f32(2.02);
const C_2_2 = f32(2.2);
const C_2_5 = f32(2.5);
const C_2_6 = f32(2.6);
const C_1E_5 = f32(1e-5);
const HALF_TAU = f32(0.5 * TAU);
const SHOULDER_HEADROOM = f32(1 - C_0_78);
/** Largest side for which x - (w - 1) * 0.5 is exact in f32, so mirrored pixels are bit-identical. */
const MIRROR_MAX = 1 << 23;

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/** Stops as Oklab [L, a, b] triples plus each segment's other - self (the difference Oklab::lerp scales). */
export interface Stops {
  lab: Float32Array;
  delta: Float32Array;
  count: number;
}

/** color.rs LINEAR_TO_SRGB_U8_LUT (the same table color.ts builds for linearToSrgbU8). */
const LINEAR_TO_SRGB = new Uint8Array(4097);
for (let i = 0; i <= 4096; i++) LINEAR_TO_SRGB[i] = floatToU8(linearToSrgbF32(f32(i / 4096)));

/** generate_pattern's stop list: the colours in Oklab, or black and white when fewer than two are given. */
export function prepareStops(colors: readonly Rgb[]): Stops {
  const list = colors.length >= 2 ? colors : [{ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 }];
  const count = list.length;
  const lab = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const c = list[i];
    linearToOklab(SRGB_TO_LINEAR[c.r], SRGB_TO_LINEAR[c.g], SRGB_TO_LINEAR[c.b], lab, i * 3);
  }
  const delta = new Float32Array((count - 1) * 3);
  for (let i = 0; i < delta.length; i++) delta[i] = f32(lab[i + 3] - lab[i]);
  return { lab, delta, count };
}

// Oklab::to_linear's matrices (color.rs), inlined here because sample_stops runs once per pixel.
const P0 = f32(0.39633778), P1 = f32(0.21580376);
const Q0 = f32(0.105561346), Q1 = f32(0.06385417);
const R0 = f32(0.08948418), R1 = f32(1.2914855);
const X0 = f32(4.0767417), X1 = f32(3.3077116), X2 = f32(0.23096994);
const Y0 = f32(-1.268438), Y1 = f32(2.6097574), Y2 = f32(0.34131938);
const Z0 = f32(-0.0041960863), Z1 = f32(0.7034186), Z2 = f32(1.7076147);

/** color.rs linear_to_srgb_u8 for a channel already clamped to [0, 1] or NaN (which indexes 0). */
function srgbByte(c: number): number {
  return c === c ? LINEAR_TO_SRGB[Math.trunc(f32(f32(c * 4096) + 0.5))] : LINEAR_TO_SRGB[0];
}

/** Oklab::to_rgb as one RGBA word with alpha 255, laid out for a Uint32Array over the image bytes. */
function oklabToPixel(L: number, a: number, b: number): number {
  const l_ = f32(f32(L + f32(P0 * a)) + f32(P1 * b));
  const m_ = f32(f32(L - f32(Q0 * a)) - f32(Q1 * b));
  const s_ = f32(f32(L - f32(R0 * a)) - f32(R1 * b));
  const l = f32(f32(l_ * l_) * l_);
  const m = f32(f32(m_ * m_) * m_);
  const s = f32(f32(s_ * s_) * s_);
  const r = srgbByte(clamp(f32(f32(f32(X0 * l) - f32(X1 * m)) + f32(X2 * s)), 0, 1));
  const g = srgbByte(clamp(f32(f32(f32(Y0 * l) + f32(Y1 * m)) - f32(Y2 * s)), 0, 1));
  const bl = srgbByte(clamp(f32(f32(f32(Z0 * l) - f32(Z1 * m)) + f32(Z2 * s)), 0, 1));
  return LITTLE_ENDIAN ? r | (g << 8) | (bl << 16) | 0xff000000 : (r << 24) | (g << 16) | (bl << 8) | 0xff;
}

/** generate.rs sample_stops (at least two stops, which generate_pattern guarantees), as a pixel word. */
function sampleStops(s: Stops, t: number): number {
  t = clamp(t, 0, 1);
  const scaled = f32(t * (s.count - 1));
  let idx = scaled > 0 ? Math.floor(scaled) : 0;
  if (idx > s.count - 2) idx = s.count - 2;
  const local = clamp(f32(scaled - idx), 0, 1);
  const k = idx * 3;
  const lab = s.lab;
  const d = s.delta;
  return oklabToPixel(f32(lab[k] + f32(d[k] * local)), f32(lab[k + 1] + f32(d[k + 1] * local)), f32(lab[k + 2] + f32(d[k + 2] * local)));
}

/** Rust's f32::max(v, lo) for a non-NaN lo: NaN gives lo. */
function maxF(v: number, lo: number): number {
  return v > lo ? v : lo;
}

/** v.floor() as i32 (saturating, NaN to 0). */
function floorI32(v: number): number {
  if (!(v === v)) return 0;
  if (v >= 2147483647) return 2147483647;
  if (v <= -2147483648) return -2147483648;
  return Math.floor(v);
}

/** f32::to_radians: self * (PI / 180), the constant folded in f32. */
function toRadians(deg: number): number {
  return f32(deg * RADS_PER_DEG);
}

/** Render a procedural source image for the preprocess + dither pipeline (generate.rs generate_pattern). */
export function generatePattern(opts: GenerateOptions): Image {
  const w = Math.max(opts.width >>> 0, 1);
  const h = Math.max(opts.height >>> 0, 1);
  const angle = f32(opts.angle);
  const frequency = f32(opts.frequency);
  const rem = f32(opts.phase) % 1;
  const phase = rem < 0 ? f32(rem + 1) : rem;
  const amp = clamp(f32(opts.motion_amplitude), 0, 4);
  const stops = prepareStops(opts.stops);
  const data = new Uint8Array(w * h * 4);
  const out = new Uint32Array(data.buffer, data.byteOffset, w * h);
  switch (opts.pattern) {
    case "linear-gradient":
      renderLinear(out, w, h, f32(angle + f32(f32(phase * 360) * amp)), stops);
      break;
    case "radial-gradient":
      renderRadial(out, w, h, frequency, phase, amp, stops);
      break;
    case "mesh":
      renderMesh(out, w, h, opts.seed, phase, amp, stops);
      break;
    case "sphere":
      renderSphere(out, w, h, angle, phase, amp, stops);
      break;
    case "waves":
      renderWaves(out, w, h, angle, frequency, phase, amp, stops);
      break;
    case "noise":
      renderNoise(out, w, h, frequency, opts.seed, phase, amp, stops);
      break;
    case "rings":
      renderRings(out, w, h, frequency, phase, amp, stops);
      break;
    case "plasma":
      renderPlasma(out, w, h, frequency, phase, amp, stops);
      break;
    case "checkerboard":
      renderCheckerboard(out, w, h, frequency, phase, amp, stops);
      break;
    case "inflate":
      // Seam for the inflate.rs port: tones = inflate_tones(opts.shape at w x h, else
      // InflateShape::default_disc(w, h), angle, phase, amp, opts.inflate); then
      // renderTones(out, stops, tones) and fall through to the return below.
      return notPorted("inflate");
    default:
      throw new TypeError("unknown pattern '" + String((opts as { pattern: unknown }).pattern) + "'");
  }
  return { width: w, height: h, data };
}

/** The inflate arm's render_parallel: sample the stops at one precomputed tone per pixel. */
export function renderTones(out: Uint32Array, stops: Stops, tones: Float32Array): void {
  for (let i = 0; i < out.length; i++) out[i] = sampleStops(stops, tones[i]);
}

/** Copy row y onto the row mirrored about the horizontal centre line. */
function mirrorRow(out: Uint32Array, w: number, h: number, y: number): void {
  const m = h - 1 - y;
  if (m !== y) out.copyWithin(m * w, y * w, y * w + w);
}

function renderLinear(out: Uint32Array, w: number, h: number, angleDeg: number, stops: Stops): void {
  const rad = toRadians(angleDeg);
  const dx = cos(rad);
  const dy = sin(rad);
  const span = f32(Math.abs(dx) + Math.abs(dy));
  const invSpan = span > C_1E_5 ? f32(1 / span) : 1;
  const wf = Math.max(w - 1, 1);
  const hf = Math.max(h - 1, 1);
  const col = new Float32Array(w);
  for (let x = 0; x < w; x++) col[x] = f32(f32(f32(x / wf) - 0.5) * dx);
  for (let y = 0; y < h; y++) {
    const vy = f32(f32(f32(y / hf) - 0.5) * dy);
    const row = y * w;
    for (let x = 0; x < w; x++) out[row + x] = sampleStops(stops, f32(f32(f32(col[x] + vy) * invSpan) + 0.5));
  }
}

function renderRadial(out: Uint32Array, w: number, h: number, frequency: number, phase: number, amp: number, stops: Stops): void {
  const theta = f32(phase * TAU);
  const pulse = phase === 0 ? 1 : f32(1 + f32(f32(C_0_16 * amp) * sin(theta)));
  const scale = clamp(f32(frequency * pulse), C_0_2, 5);
  const orbitX = phase === 0 ? 0 : f32(f32(f32(w * C_0_08) * amp) * cos(theta));
  const orbitY = phase === 0 ? 0 : f32(f32(f32(h * C_0_08) * amp) * sin(theta));
  const hw = f32((w - 1) * 0.5);
  const hh = f32((h - 1) * 0.5);
  const cx = f32(hw + orbitX);
  const cy = f32(hh + orbitY);
  const radius = f32(maxF(f32(Math.sqrt(hw * hw + hh * hh)), 1) / scale);
  const symX = orbitX === 0 && w <= MIRROR_MAX;
  const symY = orbitY === 0 && h <= MIRROR_MAX;
  const xEnd = symX ? (w + 1) >> 1 : w;
  const yEnd = symY ? (h + 1) >> 1 : h;
  const colSq = new Float64Array(xEnd);
  for (let x = 0; x < xEnd; x++) {
    const d = f32(x - cx);
    colSq[x] = d * d;
  }
  for (let y = 0; y < yEnd; y++) {
    const d = f32(y - cy);
    const rowSq = d * d;
    const row = y * w;
    for (let x = 0; x < xEnd; x++) {
      const dist = f32(f32(Math.sqrt(colSq[x] + rowSq)) / radius);
      const t = clamp(f32(1 - dist), 0, 1);
      const px = sampleStops(stops, f32(f32(t * t) * f32(3 - f32(2 * t))));
      out[row + x] = px;
      if (symX) out[row + w - 1 - x] = px;
    }
    if (symY) mirrorRow(out, w, h, y);
  }
}

function renderMesh(out: Uint32Array, w: number, h: number, seed: number | bigint, phase: number, amp: number, stops: Stops): void {
  const rng = new SplitMix64(seed, 0xae541234, 0x56789abc);
  const n = stops.count;
  const k = Math.min(Math.max(n, 4), 8);
  const theta = f32(phase * TAU);
  const ax = new Float32Array(k);
  const ay = new Float32Array(k);
  const cl = new Float32Array(k);
  const ca = new Float32Array(k);
  const cb = new Float32Array(k);
  for (let i = 0; i < k; i++) {
    const baseX = f32(C_0_08 + f32(rng.nextF32() * C_0_84));
    const baseY = f32(C_0_08 + f32(rng.nextF32() * C_0_84));
    const orbitR = f32(f32(C_0_14 + f32(rng.nextF32() * C_0_12)) * amp);
    const orbitPhi = f32(rng.nextF32() * TAU);
    const dir = i % 2 === 0 ? 1 : -1;
    if (phase === 0) {
      ax[i] = baseX;
      ay[i] = baseY;
    } else {
      const arg = f32(f32(dir * theta) + orbitPhi);
      ax[i] = clamp(f32(f32(baseX + f32(orbitR * cos(arg))) - f32(orbitR * cos(orbitPhi))), C_0_02, C_0_98);
      ay[i] = clamp(f32(f32(baseY + f32(orbitR * sin(arg))) - f32(orbitR * sin(orbitPhi))), C_0_02, C_0_98);
    }
    const t = f32(i / Math.max(k - 1, 1));
    const scaled = f32(t * (n - 1));
    const idx = Math.min(Math.floor(scaled), n - 2);
    const local = clamp(f32(scaled - idx), 0, 1);
    const j = idx * 3;
    cl[i] = f32(stops.lab[j] + f32(stops.delta[j] * local));
    ca[i] = f32(stops.lab[j + 1] + f32(stops.delta[j + 1] * local));
    cb[i] = f32(stops.lab[j + 2] + f32(stops.delta[j + 2] * local));
  }
  const wf = Math.max(w - 1, 1);
  const hf = Math.max(h - 1, 1);
  // Anchor by anchor over a row, accumulating each pixel's sums in Rust's anchor order.
  const colSq = new Float32Array(k * w);
  for (let i = 0; i < k; i++) {
    for (let x = 0; x < w; x++) {
      const d = f32(f32(x / wf) - ax[i]);
      colSq[i * w + x] = f32(d * d);
    }
  }
  const sumL = new Float32Array(w);
  const sumA = new Float32Array(w);
  const sumB = new Float32Array(w);
  const sumW = new Float32Array(w);
  for (let y = 0; y < h; y++) {
    const v = f32(y / hf);
    sumL.fill(0);
    sumA.fill(0);
    sumB.fill(0);
    sumW.fill(0);
    for (let i = 0; i < k; i++) {
      const d = f32(v - ay[i]);
      const dy2 = f32(d * d);
      const li = cl[i];
      const ai = ca[i];
      const bi = cb[i];
      const base = i * w;
      for (let x = 0; x < w; x++) {
        const wt = f32(1 / f32(f32(colSq[base + x] + dy2) + C_0_045));
        sumL[x] = f32(sumL[x] + f32(li * wt));
        sumA[x] = f32(sumA[x] + f32(ai * wt));
        sumB[x] = f32(sumB[x] + f32(bi * wt));
        sumW[x] = f32(sumW[x] + wt);
      }
    }
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const ws = sumW[x];
      out[row + x] = oklabToPixel(f32(sumL[x] / ws), f32(sumA[x] / ws), f32(sumB[x] / ws));
    }
  }
}

/** generate.rs highlight_shoulder: values above the 0.78 knee roll off smoothly towards 1. */
export function highlightShoulder(v: number): number {
  if (v <= C_0_78) return maxF(v, 0);
  const r = f32(C_0_78 + f32(SHOULDER_HEADROOM * f32(1 - exp(f32(-f32(v - C_0_78) / SHOULDER_HEADROOM)))));
  return r < 1 ? r : 1;
}

function renderSphere(out: Uint32Array, w: number, h: number, angleDeg: number, phase: number, amp: number, stops: Stops): void {
  const cx = f32((w - 1) * 0.5);
  const cy = f32((h - 1) * 0.5);
  const invR = f32(1 / maxF(f32(Math.min(w, h) * C_0_36), 1));
  const invHm1 = f32(1 / Math.max(h - 1, 1));
  const rad = toRadians(f32(angleDeg + f32(phase * 360)));
  const tilt = phase === 0 ? C_0_65 : clamp(f32(C_0_65 + f32(f32(C_0_14 * amp) * sin(f32(phase * TAU)))), C_0_15, C_0_92);
  const lx = f32(cos(rad) * tilt);
  const ly = f32(-sin(rad) * tilt);
  const lz = f32(Math.sqrt(maxF(f32(f32(1 - f32(lx * lx)) - f32(ly * ly)), C_0_1)));
  const hz = f32(lz + 1);
  const invHlen = f32(1 / f32(Math.sqrt(f32(f32(f32(lx * lx) + f32(ly * ly)) + f32(hz * hz)))));
  const colSq = new Float32Array(w);
  const colL = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    const dx = f32(f32(x - cx) * invR);
    colSq[x] = f32(dx * dx);
    colL[x] = f32(dx * lx);
  }
  for (let y = 0; y < h; y++) {
    const dy = f32(f32(y - cy) * invR);
    const dySq = f32(dy * dy);
    const dyL = f32(dy * ly);
    const bg = f32(f32(C_0_16 * f32(1 - f32(y * invHm1))) + C_0_04);
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const d2 = f32(colSq[x] + dySq);
      let val: number;
      if (d2 <= 1) {
        const nz = f32(Math.sqrt(f32(1 - d2)));
        const flat = f32(colL[x] + dyL);
        const diffuse = maxF(f32(flat + f32(nz * lz)), 0);
        const spec = powi(maxF(f32(f32(flat + f32(nz * hz)) * invHlen), 0), 28);
        const rim = f32(powf(f32(1 - nz), C_2_6) * C_0_28);
        val = highlightShoulder(f32(f32(f32(C_0_08 + f32(diffuse * C_0_78)) + f32(spec * C_0_42)) + rim));
      } else {
        const q = f32(f32(f32(Math.sqrt(d2)) - 1) * C_2_2);
        val = clamp(f32(bg + f32(exp(-f32(q * q)) * C_0_14)), 0, 1);
      }
      out[row + x] = sampleStops(stops, val);
    }
  }
}

function renderWaves(out: Uint32Array, w: number, h: number, angleDeg: number, frequency: number, phase: number, amp: number, stops: Stops): void {
  const rad = toRadians(angleDeg);
  const ca = cos(rad);
  const sa = sin(rad);
  const freq = clamp(frequency, C_0_2, 10);
  const theta = f32(phase * TAU);
  const wf = Math.max(w - 1, 1);
  const hf = Math.max(h - 1, 1);
  const colCa = new Float32Array(w);
  const colSa = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    const u = f32(f32(x / wf) - 0.5);
    colCa[x] = f32(u * ca);
    colSa[x] = f32(u * sa);
  }
  for (let y = 0; y < h; y++) {
    const v = f32(f32(y / hf) - 0.5);
    const vSa = f32(v * sa);
    const vCa = f32(v * ca);
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const ru = f32(colCa[x] - vSa);
      const rv = f32(colSa[x] + vCa);
      const wave1 = sin(f32(f32(f32(f32(f32(ru * 3) * freq) + f32(f32(sin(f32(f32(f32(rv * C_2_5) * freq) + theta)) * C_0_45) * amp)) * TAU) - theta));
      const wave2 = cos(f32(f32(f32(f32(f32(rv * C_1_8) * freq) - f32(f32(cos(f32(f32(f32(ru * 2) * freq) - theta)) * C_0_35) * amp)) * TAU) + theta));
      out[row + x] = sampleStops(stops, clamp(f32(f32(0.5 + f32(C_0_35 * wave1)) + f32(C_0_15 * wave2)), 0, 1));
    }
  }
}

/** High 32 bits of the 64-bit product of two u32 values. */
function mulHi(a: number, b: number): number {
  const a0 = a & 0xffff;
  const a1 = a >>> 16;
  const b0 = b & 0xffff;
  const b1 = b >>> 16;
  const p00 = a0 * b0;
  const p01 = a0 * b1;
  const p10 = a1 * b0;
  const mid = (p00 >>> 16) + (p01 & 0xffff) + (p10 & 0xffff);
  return (a1 * b1 + (p01 >>> 16) + (p10 >>> 16) + (mid >>> 16)) >>> 0;
}

const K1_HI = 0x9e3779b9;
const K1_LO = 0x7f4a7c15;
const K2_HI = 0xbf58476d;
const K2_LO = 0x1ce4e5b9;
const K3_HI = 0x94d049bb;
const K3_LO = 0x133111eb;

/** Low 64 bits of (v as i32 as u64) * kHi:kLo into dst[at] (high) and dst[at + 1] (low). */
function mulI32(v: number, kHi: number, kLo: number, dst: Uint32Array, at: number): void {
  const lo = v >>> 0;
  const hi = v < 0 ? 0xffffffff : 0;
  dst[at] = (mulHi(lo, kLo) + Math.imul(hi, kLo) + Math.imul(lo, kHi)) >>> 0;
  dst[at + 1] = Math.imul(lo, kLo) >>> 0;
}

/** Low 64 bits of the u64 hi:lo times kHi:kLo into dst[at], dst[at + 1]. */
function mulU64(hi: number, lo: number, kHi: number, kLo: number, dst: Uint32Array, at: number): void {
  dst[at] = (mulHi(lo, kLo) + Math.imul(hi, kLo) + Math.imul(lo, kHi)) >>> 0;
  dst[at + 1] = Math.imul(lo, kLo) >>> 0;
}

/** hash_2d after its three products are xored into z = hi:lo: two SplitMix rounds, top 24 bits. */
function hashFinish(hi: number, lo: number): number {
  let xl = (lo ^ ((lo >>> 30) | (hi << 2))) >>> 0;
  let xh = (hi ^ (hi >>> 30)) >>> 0;
  hi = (mulHi(xl, K2_LO) + Math.imul(xh, K2_LO) + Math.imul(xl, K2_HI)) >>> 0;
  lo = Math.imul(xl, K2_LO) >>> 0;
  xl = (lo ^ ((lo >>> 27) | (hi << 5))) >>> 0;
  xh = (hi ^ (hi >>> 27)) >>> 0;
  hi = (mulHi(xl, K3_LO) + Math.imul(xh, K3_LO) + Math.imul(xl, K3_HI)) >>> 0;
  return ((hi ^ (hi >>> 31)) >>> 8) / 16777216;
}

const SCRATCH = new Uint32Array(6);

/** Split a u64 seed into [hi, lo] words. */
function seedWords(seed: number | bigint, add: number): [number, number] {
  const s = BigInt.asUintN(64, BigInt(seed) + BigInt(add));
  return [Number(s >> 32n), Number(s & 0xffffffffn)];
}

/** generate.rs hash_2d: a SplitMix-style hash of a lattice point, in [0, 1). Reference path; renderNoise inlines it. */
export function hash2d(ix: number, iy: number, seed: number | bigint): number {
  const [sHi, sLo] = seedWords(seed, 0);
  mulI32(ix, K1_HI, K1_LO, SCRATCH, 0);
  mulI32(iy, K2_HI, K2_LO, SCRATCH, 2);
  mulU64(sHi, sLo, K3_HI, K3_LO, SCRATCH, 4);
  return hashFinish((SCRATCH[0] ^ SCRATCH[2] ^ SCRATCH[4]) >>> 0, (SCRATCH[1] ^ SCRATCH[3] ^ SCRATCH[5]) >>> 0);
}

/** generate.rs value_noise_2d: smoothstep-interpolated lattice noise. Reference path; renderNoise inlines it. */
export function valueNoise2d(x: number, y: number, seed: number | bigint): number {
  const ix = floorI32(x);
  const iy = floorI32(y);
  const fx = f32(x - ix);
  const fy = f32(y - iy);
  const ux = f32(f32(fx * fx) * f32(3 - f32(2 * fx)));
  const uy = f32(f32(fy * fy) * f32(3 - f32(2 * fy)));
  const a = hash2d(ix, iy, seed);
  const b = hash2d((ix + 1) | 0, iy, seed);
  const c = hash2d(ix, (iy + 1) | 0, seed);
  const d = hash2d((ix + 1) | 0, (iy + 1) | 0, seed);
  const top = f32(a + f32(f32(b - a) * ux));
  const bot = f32(c + f32(f32(d - c) * ux));
  return f32(top + f32(f32(bot - top) * uy));
}

const OCTAVES = 5;

function renderNoise(out: Uint32Array, w: number, h: number, frequency: number, seed: number | bigint, phase: number, amp: number, stops: Stops): void {
  const scale = f32(4 * clamp(frequency, C_0_2, 8));
  const minSide = Math.max(Math.min(w, h), 1);
  const theta = f32(phase * TAU);
  const loopR = f32(C_0_85 * amp);
  const dx0 = phase === 0 ? 0 : f32(loopR * f32(cos(theta) - 1));
  const dy0 = phase === 0 ? 0 : f32(loopR * sin(theta));

  const octAmp = new Float32Array(OCTAVES);
  const octFreq = new Float32Array(OCTAVES);
  const octDx = new Float32Array(OCTAVES);
  const octDy = new Float32Array(OCTAVES);
  const seedTerm = new Uint32Array(OCTAVES * 2);
  let norm = 0;
  let octA = f32(0.5);
  let octF = 1;
  for (let o = 0; o < OCTAVES; o++) {
    const sign = o % 2 === 0 ? 1 : -1;
    octAmp[o] = octA;
    octFreq[o] = octF;
    octDx[o] = f32(dx0 * sign);
    octDy[o] = f32(dy0 * sign);
    norm = f32(norm + octA);
    octA = f32(octA * 0.5);
    octF = f32(octF * C_2_02);
    const [sHi, sLo] = seedWords(seed, o * 1013);
    mulU64(sHi, sLo, K3_HI, K3_LO, seedTerm, o * 2);
  }

  // Per column and octave: lattice x, its smoothstep weight, and ix * K1, (ix + 1) * K1.
  const colIx = new Int32Array(w * OCTAVES);
  const colU = new Float32Array(w * OCTAVES);
  const colK = new Uint32Array(w * OCTAVES * 4);
  for (let x = 0; x < w; x++) {
    const ux = f32(f32(x / minSide) * scale);
    for (let o = 0; o < OCTAVES; o++) {
      const sx = f32(f32(ux * octFreq[o]) + octDx[o]);
      const ix = floorI32(sx);
      const fx = f32(sx - ix);
      const j = o * w + x;
      colIx[j] = ix;
      colU[j] = f32(f32(fx * fx) * f32(3 - f32(2 * fx)));
      mulI32(ix, K1_HI, K1_LO, colK, j * 4);
      mulI32((ix + 1) | 0, K1_HI, K1_LO, colK, j * 4 + 2);
    }
  }

  // Octave by octave over a row, accumulating each pixel's sum in Rust's octave order. Lattice
  // corners only change when ix does, so their four hashes are reused along a run of equal ix.
  const rowK = new Uint32Array(4);
  const rowVal = new Float32Array(w);
  for (let y = 0; y < h; y++) {
    const uy = f32(f32(y / minSide) * scale);
    rowVal.fill(0);
    for (let o = 0; o < OCTAVES; o++) {
      const sy = f32(f32(uy * octFreq[o]) + octDy[o]);
      const iy = floorI32(sy);
      const fy = f32(sy - iy);
      const wy = f32(f32(fy * fy) * f32(3 - f32(2 * fy)));
      mulI32(iy, K2_HI, K2_LO, rowK, 0);
      mulI32((iy + 1) | 0, K2_HI, K2_LO, rowK, 2);
      const y0h = (rowK[0] ^ seedTerm[o * 2]) >>> 0;
      const y0l = (rowK[1] ^ seedTerm[o * 2 + 1]) >>> 0;
      const y1h = (rowK[2] ^ seedTerm[o * 2]) >>> 0;
      const y1l = (rowK[3] ^ seedTerm[o * 2 + 1]) >>> 0;
      const amp = octAmp[o];
      let lastIx = NaN;
      let a = 0;
      let ba = 0;
      let c = 0;
      let dc = 0;
      for (let x = 0; x < w; x++) {
        const j = o * w + x;
        const ix = colIx[j];
        if (ix !== lastIx) {
          lastIx = ix;
          const k = j * 4;
          const x0h = colK[k];
          const x0l = colK[k + 1];
          const x1h = colK[k + 2];
          const x1l = colK[k + 3];
          a = hashFinish((x0h ^ y0h) >>> 0, (x0l ^ y0l) >>> 0);
          ba = f32(hashFinish((x1h ^ y0h) >>> 0, (x1l ^ y0l) >>> 0) - a);
          c = hashFinish((x0h ^ y1h) >>> 0, (x0l ^ y1l) >>> 0);
          dc = f32(hashFinish((x1h ^ y1h) >>> 0, (x1l ^ y1l) >>> 0) - c);
        }
        const ux = colU[j];
        const top = f32(a + f32(ba * ux));
        const bot = f32(c + f32(dc * ux));
        rowVal[x] = f32(rowVal[x] + f32(f32(top + f32(f32(bot - top) * wy)) * amp));
      }
    }
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const t = clamp(f32(rowVal[x] / norm), 0, 1);
      out[row + x] = sampleStops(stops, f32(f32(t * t) * f32(3 - f32(2 * t))));
    }
  }
}

function renderRings(out: Uint32Array, w: number, h: number, frequency: number, phase: number, amp: number, stops: Stops): void {
  const cx = f32((w - 1) * 0.5);
  const cy = f32((h - 1) * 0.5);
  const norm = f32(Math.max(Math.min(w, h), 1) * 0.5);
  const freq = f32(4 * clamp(frequency, C_0_2, 10));
  const shift = f32(phase * maxF(round(amp), 1));
  const symX = w <= MIRROR_MAX;
  const symY = h <= MIRROR_MAX;
  const xEnd = symX ? (w + 1) >> 1 : w;
  const yEnd = symY ? (h + 1) >> 1 : h;
  const colSq = new Float64Array(xEnd);
  for (let x = 0; x < xEnd; x++) {
    const d = f32(x - cx);
    colSq[x] = d * d;
  }
  for (let y = 0; y < yEnd; y++) {
    const d = f32(y - cy);
    const rowSq = d * d;
    const row = y * w;
    for (let x = 0; x < xEnd; x++) {
      const dist = f32(f32(Math.sqrt(colSq[x] + rowSq)) / norm);
      const ripple = f32(0.5 + f32(0.5 * cos(f32(f32(f32(dist * freq) - shift) * TAU))));
      const fade = exp(f32(-dist * C_0_45));
      const px = sampleStops(stops, clamp(f32(ripple * f32(C_0_45 + f32(C_0_55 * fade))), 0, 1));
      out[row + x] = px;
      if (symX) out[row + w - 1 - x] = px;
    }
    if (symY) mirrorRow(out, w, h, y);
  }
}

function renderPlasma(out: Uint32Array, w: number, h: number, frequency: number, phase: number, amp: number, stops: Stops): void {
  const freq = clamp(frequency, C_0_2, 6);
  const wf = Math.max(w - 1, 1);
  const hf = Math.max(h - 1, 1);
  const theta = f32(f32(phase * TAU) * maxF(round(amp), 1));
  const centre = f32(HALF_TAU * freq);
  const colU = new Float32Array(w);
  const colP1 = new Float32Array(w);
  const colSq = new Float64Array(w);
  for (let x = 0; x < w; x++) {
    const u = f32(f32(f32(x / wf) * TAU) * freq);
    colU[x] = u;
    colP1[x] = sin(f32(u + theta));
    const d = f32(u - centre);
    colSq[x] = d * d;
  }
  for (let y = 0; y < h; y++) {
    const v = f32(f32(f32(y / hf) * TAU) * freq);
    const p2 = cos(f32(f32(v * C_1_15) - theta));
    const dv = f32(v - centre);
    const rowSq = dv * dv;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const p3 = sin(f32(f32(f32(colU[x] + v) * C_0_7) + theta));
      const p4 = sin(f32(f32(f32(Math.sqrt(colSq[x] + rowSq)) * C_1_2) - theta));
      out[row + x] = sampleStops(stops, clamp(f32(f32(f32(f32(f32(colP1[x] + p2) + p3) + p4) * C_0_125) + 0.5), 0, 1));
    }
  }
}

function renderCheckerboard(out: Uint32Array, w: number, h: number, frequency: number, phase: number, amp: number, stops: Stops): void {
  const cells = maxF(f32(8 * clamp(frequency, C_0_25, 8)), 2);
  const minSide = Math.max(Math.min(w, h), 1);
  const theta = f32(phase * TAU);
  const hw = f32((w - 1) * 0.5);
  const hh = f32((h - 1) * 0.5);
  const cx = f32(hw + (phase === 0 ? 0 : f32(f32(f32(w * C_0_12) * amp) * cos(theta))));
  const cy = f32(hh + (phase === 0 ? 0 : f32(f32(f32(h * C_0_12) * amp) * sin(theta))));
  const maxR = maxF(f32(Math.sqrt(hw * hw + hh * hh)), 1);
  const scroll = f32(f32(phase * 2) * maxF(round(amp), 1));
  const colG = new Int32Array(w);
  const colSq = new Float64Array(w);
  for (let x = 0; x < w; x++) {
    colG[x] = floorI32(f32(f32(f32(x / minSide) * cells) + scroll));
    const d = f32(x - cx);
    colSq[x] = d * d;
  }
  for (let y = 0; y < h; y++) {
    const gy = floorI32(f32(f32(f32(y / minSide) * cells) + scroll));
    const d = f32(y - cy);
    const rowSq = d * d;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const vig = f32(1 - f32(C_0_38 * f32(f32(Math.sqrt(colSq[x] + rowSq)) / maxR)));
      const base = ((colG[x] + gy) & 1) === 0 ? C_0_92 : C_0_14;
      out[row + x] = sampleStops(stops, clamp(f32(base * vig), 0, 1));
    }
  }
}
