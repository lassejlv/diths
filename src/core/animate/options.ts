/**
 * animate.rs types: sweep ranges, screen drift, easing curves, sweep modes, temporal modes, the
 * output container and the per-frame dither options, with Rust's parse errors and f32 arithmetic.
 */

import { DithError } from "../errors.ts";
import { cos, sin } from "../math/detmath.ts";
import { asU32, clamp, f32, round } from "../math/f32.ts";
import type { Frame, Image } from "../types.ts";
import type { ColorUsage } from "../types.ts";
import type { Palette } from "../palette/palette.ts";

/** ParseAnimArgError: `invalid range/vector '<input>': <expected>` (clap reports it as a usage error). */
function parseError(input: string, expected: string): DithError {
  return new DithError("INVALID_ARGUMENT", `invalid range/vector '${input}': ${expected}`, "Pass START..END (e.g. -0.35..0.35) or DX,DY (e.g. 1,0).");
}

/** Rust's `str::parse::<f32>`: decimal or exponent notation, inf, infinity and nan, an optional sign. */
function parseF32(s: string): number | null {
  if (!/^[+-]?(?:inf|infinity|nan|(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)$/i.test(s)) return null;
  const body = s.replace(/^[+-]/, "").toLowerCase();
  const sign = s.startsWith("-") ? -1 : 1;
  if (body === "nan") return NaN;
  if (body === "inf" || body === "infinity") return sign * Infinity;
  return f32(Number(s));
}

function parseInt32(s: string, signed: boolean): number | null {
  if (!(signed ? /^[+-]?\d+$/ : /^\+?\d+$/).test(s)) return null;
  const v = Number(s);
  return signed ? (v >= -2147483648 && v <= 2147483647 ? v : null) : v <= 0xffffffff ? v : null;
}

/** `trimmed.split_once("..").or_else(|| trimmed.split_once(':'))`. */
function splitRange(s: string): [string, string] | null {
  let at = s.indexOf("..");
  if (at >= 0) return [s.slice(0, at), s.slice(at + 2)];
  at = s.indexOf(":");
  return at >= 0 ? [s.slice(0, at), s.slice(at + 1)] : null;
}

/** Inclusive f32 sweep `START..END`. */
export interface FloatRange {
  start: number;
  end: number;
}

/** FloatRange::from_str. */
export function parseFloatRange(s: string): FloatRange {
  const trimmed = s.trim();
  const parts = splitRange(trimmed);
  if (!parts) throw parseError(trimmed, "expected START..END (e.g. -0.35..0.35 or 0.0..1.2)");
  const start = parseF32(parts[0].trim());
  if (start === null) throw parseError(trimmed, "expected valid float before '..'");
  const end = parseF32(parts[1].trim());
  if (end === null) throw parseError(trimmed, "expected valid float after '..'");
  return { start, end };
}

/** FloatRange::sample. */
export function sampleFloat(r: FloatRange, t: number): number {
  return f32(r.start + f32(f32(r.end - r.start) * clamp(t, 0, 1)));
}

/** Inclusive u32 sweep `START..END`. */
export interface U32Range {
  start: number;
  end: number;
}

/** U32Range::from_str. */
export function parseU32Range(s: string): U32Range {
  const trimmed = s.trim();
  const parts = splitRange(trimmed);
  if (!parts) throw parseError(trimmed, "expected START..END (e.g. 12..1 or 1..8)");
  const start = parseInt32(parts[0].trim(), false);
  if (start === null) throw parseError(trimmed, "expected positive integer before '..'");
  const end = parseInt32(parts[1].trim(), false);
  if (end === null) throw parseError(trimmed, "expected positive integer after '..'");
  return { start, end };
}

/** U32Range::sample. */
export function sampleU32(r: U32Range, t: number): number {
  const tc = clamp(t, 0, 1);
  const v = f32(f32(r.start) + f32(f32(f32(r.end) - f32(r.start)) * tc));
  return asU32(Math.max(round(v), 1));
}

/** Per-frame ordered-screen drift `DX,DY` in screen cells. */
export interface ScreenDrift {
  dx: number;
  dy: number;
}

/** ScreenDrift::from_str. */
export function parseScreenDrift(s: string): ScreenDrift {
  const trimmed = s.trim();
  const at = trimmed.indexOf(",");
  if (at < 0) throw parseError(trimmed, "expected DX,DY integers (e.g. 1,0 or 2,-1)");
  const dx = parseInt32(trimmed.slice(0, at).trim(), true);
  if (dx === null) throw parseError(trimmed, "expected integer DX before ','");
  const dy = parseInt32(trimmed.slice(at + 1).trim(), true);
  if (dy === null) throw parseError(trimmed, "expected integer DY after ','");
  return { dx, dy };
}

export const EASINGS = ["linear", "ease-in-out", "ease-in", "ease-out", "smoothstep", "bounce", "steps"] as const;
export type Easing = (typeof EASINGS)[number];

const PI = f32(Math.PI);
const N1 = f32(7.5625);
const D1 = f32(2.75);
const B1 = f32(1 / D1);
const B2 = f32(2 / D1);
const B25 = f32(2.5 / D1);
const O15 = f32(1.5 / D1);
const O225 = f32(2.25 / D1);
const O2625 = f32(2.625 / D1);
const C0984 = f32(0.984375);

function easeOutBounce(t: number): number {
  let u: number;
  let add: number;
  if (t < B1) return f32(f32(N1 * t) * t);
  if (t < B2) {
    u = f32(t - O15);
    add = 0.75;
  } else if (t < B25) {
    u = f32(t - O225);
    add = 0.9375;
  } else {
    u = f32(t - O2625);
    add = C0984;
  }
  return f32(f32(f32(N1 * u) * u) + add);
}

/** Easing::apply for t in [0, 1]. */
export function applyEasing(easing: Easing, t: number, steps: number): number {
  const c = clamp(t, 0, 1);
  switch (easing) {
    case "linear":
      return c;
    case "ease-in-out":
      return f32(0.5 - f32(0.5 * cos(f32(c * PI))));
    case "ease-in":
      return f32(c * c);
    case "ease-out":
      return f32(1 - f32(f32(1 - c) * f32(1 - c)));
    case "smoothstep":
      return f32(f32(c * c) * f32(3 - f32(2 * c)));
    case "bounce":
      return easeOutBounce(c);
    case "steps": {
      const s = f32(Math.max(steps, 2));
      return clamp(f32(Math.floor(f32(c * s)) / f32(s - 1)), 0, 1);
    }
  }
}

export const SWEEP_MODES = ["linear", "pulse"] as const;
export type SweepMode = (typeof SWEEP_MODES)[number];

/** SweepMode::shape. */
export function sweepShape(mode: SweepMode, t: number): number {
  const c = clamp(t, 0, 1);
  if (mode === "linear") return c;
  const s = sin(f32(c * PI));
  return f32(s * s);
}

export const TEMPORAL_MODES = ["locked", "boil", "grain", "locked-diff"] as const;
export type TemporalMode = (typeof TEMPORAL_MODES)[number];

export const ANIM_FORMATS = ["gif", "apng", "spritesheet", "frames"] as const;
export type AnimFormat = (typeof ANIM_FORMATS)[number];

/** AnimFormat::infer_from_path: .apng is APNG, .png a sprite sheet, anything else GIF. */
export function inferAnimFormat(path: string): AnimFormat {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  const ext = dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
  return ext === "apng" ? "apng" : ext === "png" ? "spritesheet" : "gif";
}

/** AnimDitherOptions with Rust's field names. Floats are f32 values. */
export interface AnimDitherOptions {
  temporal: TemporalMode;
  boil_rate: number;
  boil_amount: number | null;
  screen_drift: ScreenDrift | null;
  easing: Easing;
  easing_steps: number;
  sweep_mode: SweepMode;
  sweep_bias: FloatRange | null;
  sweep_contrast: FloatRange | null;
  sweep_brightness: FloatRange | null;
  sweep_gamma: FloatRange | null;
  sweep_strength: FloatRange | null;
  sweep_pixel_size: U32Range | null;
  cycle_palette: boolean;
  per_frame_palette: boolean;
  /** One overlay per frame (after ping-pong and holds), composited on top of the recipe's overlays; the host loads them. */
  overlay_frames: string[];
  diff_threshold: number;
  diff_margin: number;
}

/** impl Default for AnimDitherOptions. */
export function defaultAnimDitherOptions(): AnimDitherOptions {
  return {
    temporal: "locked",
    boil_rate: 1,
    boil_amount: null,
    screen_drift: null,
    easing: "linear",
    easing_steps: 6,
    sweep_mode: "linear",
    sweep_bias: null,
    sweep_contrast: null,
    sweep_brightness: null,
    sweep_gamma: null,
    sweep_strength: null,
    sweep_pixel_size: null,
    cycle_palette: false,
    per_frame_palette: false,
    overlay_frames: [],
    diff_threshold: 0,
    diff_margin: 4,
  };
}

/** ProceduralMotion: how the generator phase moves across a loop. */
export interface ProceduralMotion {
  frame_count: number;
  fps: number;
  cycles: number;
  phase_offset: number;
  easing: Easing;
  easing_steps: number;
  reverse: boolean;
}

/** AnimatedOutput: the dithered frames and what the report needs. */
export interface AnimatedOutput {
  frames: Frame[];
  palette: Palette;
  source_dimensions: [number, number];
  output_dimensions: [number, number];
  histogram: ColorUsage[];
  /** Pixels of each output frame that differ from the frame before it (0 for the first). */
  changed_pixels: number[];
}

export type { Frame, Image };
