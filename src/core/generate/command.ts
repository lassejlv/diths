/** Range checks for the inflate lighting options of `generate()` (InflateFlags::params in commands/generate.rs). */

import { invalid } from "../errors.ts";
import { displayF32, f32 } from "../math/f32.ts";
import type { InflateParams } from "./index.ts";

/** The inflate lighting options, as `generate()` takes them. */
interface InflateOptions {
  depth?: number;
  specular?: number;
  rim?: number;
  ambient?: number;
  blend?: number;
  groundShadow?: number;
}

/** Rust's `{:?}` of the small f32 literals in range messages: always a decimal point. */
function debugF32(v: number): string {
  const s = displayF32(v);
  return s.includes(".") ? s : s + ".0";
}

/** The inflate lighting parameters, defaulted and range-checked. */
export function inflateParams(o: InflateOptions): InflateParams {
  const params: InflateParams = {
    depth: f32(o.depth ?? 1),
    specular: f32(o.specular ?? 0.42),
    rim: f32(o.rim ?? 0.28),
    ambient: f32(o.ambient ?? 0.08),
    blend: f32(o.blend ?? 0),
    ground_shadow: f32(o.groundShadow ?? 0),
  };
  for (const [field, value, lo, hi] of [
    ["depth", params.depth, f32(0.05), 4],
    ["specular", params.specular, 0, 2],
    ["rim", params.rim, 0, 2],
    ["ambient", params.ambient, 0, 1],
    ["blend", params.blend, 0, 512],
    ["ground-shadow", params.ground_shadow, 0, 1],
  ] as const) {
    if (!(value >= lo && value <= hi)) throw invalid(field, `must be in ${debugF32(lo)}..=${debugF32(hi)} (got ${displayF32(value)})`);
  }
  return params;
}
