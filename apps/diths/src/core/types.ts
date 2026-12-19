/**
 * Shared types of the pure-TS core. Every stage passes `Image`s: RGBA8, row-major, no padding,
 * exactly the layout of Rust's `image::RgbaImage` and of `ImageData`.
 */

import type { AlphaMode, Algorithm, ColorSpace, Fit, SvgShape } from "../generated.ts";
import type { ColorUsage, Rgb } from "../types.ts";

export type { AlphaMode, Algorithm, ColorSpace, ColorUsage, Fit, Rgb, SvgShape };

/** RGBA8 pixels: `data.length === width * height * 4`. */
export interface Image {
  width: number;
  height: number;
  data: Uint8Array;
}

/** One animation frame: composited RGBA pixels and its display duration in milliseconds. */
export interface Frame {
  image: Image;
  delayMs: number;
}

/** A blank (transparent black) image. */
export function newImage(width: number, height: number): Image {
  return { width, height, data: new Uint8Array(width * height * 4) };
}

/** Where a recipe's colours come from (Rust's PaletteSpec, serialized as `{ mode, value }`). */
type PaletteSpec =
  | { mode: "builtin"; value: string }
  | { mode: "colors"; value: Rgb[] }
  | { mode: "file"; value: string }
  | { mode: "adaptive"; value: number };

/**
 * A complete recipe as dith-core holds it after resolution: every field present, snake_case as in
 * the JSON `--emit-recipe` prints. Floats that are f32 in Rust must already be f32 values
 * (`Math.fround`); `normalizeRecipe()` in recipe.ts does that.
 */
export interface ResolvedRecipe {
  preset: string | null;
  palette: PaletteSpec;
  dither: {
    algorithm: Algorithm;
    color_space: ColorSpace;
    strength: number;
    serpentine: boolean;
    bias: number;
    noise: number;
    pattern_scale: number;
    pattern_offset: [number, number];
    /** u64: a number up to 2^53, a bigint above (recipe JSON allows the full u64 range; boil and grain step it in u64). */
    seed: number | bigint;
    ink_below?: number | null;
    paper_above?: number | null;
    ink_lines?: number | null;
  };
  preprocess: {
    width: number | null;
    height: number | null;
    max_dim: number | null;
    scale: number | null;
    fit: Fit;
    pixel_size: number;
    brightness: number;
    contrast: number;
    gamma: number;
    saturation: number;
    sharpen: number;
    blur: number;
    auto_levels: boolean;
    grayscale: boolean;
    invert: boolean;
    alpha_mode: AlphaMode;
    background: Rgb;
  };
  export: {
    format: string | null;
    svg_shape: SvgShape;
    svg_skip_bg: boolean;
    text_width: number | null;
    view_cols: number | null;
    view_rows: number | null;
    optimize: boolean;
  };
  /** Ink overlays (absent when off). Owned by thread (c). */
  overlay?: OverlayOptions;
}

/** Ink overlay layers and how they are inked (overlay.rs OverlayOptions). Layers are file paths in a recipe; the host loads them. */
export interface OverlayOptions {
  layers: string[];
  color: Rgb | null;
  alpha: "threshold" | "dither";
}
