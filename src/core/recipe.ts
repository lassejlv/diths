/**
 * recipe.rs: the recipe as JSON. Reading goes through serde.ts so a malformed recipe fails with
 * serde_json's exact message and position; writing matches `serde_json::to_string_pretty` field for
 * field. `resolveRecipe` fills a partial recipe from the default and rounds its f32 fields, which is
 * what the pipeline takes.
 */

import { ALGORITHMS, DEFAULT_RECIPE } from "./catalog.ts";
import { DithError } from "./errors.ts";
import { f32 } from "./math/f32.ts";
import { deAdjacent, deArray2, deBool, deEnum, deF32, deOption, dePath, deString, deStruct, deU32, deU64, deU8, deUsize, deVec, flatFields, fromJson, SerdeError, toJson, type De, type NumberKind } from "./serde.ts";
import type { OverlayOptions, ResolvedRecipe } from "./types.ts";

type Partial2<T> = { [K in keyof T]?: T[K] extends object ? Partial<T[K]> : T[K] };

/** Overlay settings when nothing is set (OverlayOptions::default; such recipes omit "overlay"). */
export const OVERLAY_OFF: OverlayOptions = { layers: [], color: null, alpha: "threshold" };

/** True when `overlay` is absent or equal to the default (OverlayOptions::is_off). */
export function overlayIsOff(overlay: OverlayOptions | undefined): boolean {
  return !overlay || (overlay.layers.length === 0 && overlay.color == null && overlay.alpha === "threshold");
}

/** A recipe with every missing field taken from the default, and its f32 fields rounded to f32. */
export function resolveRecipe(partial: Partial2<ResolvedRecipe> = {}): ResolvedRecipe {
  const d = DEFAULT_RECIPE;
  const recipe: ResolvedRecipe = {
    preset: partial.preset ?? d.preset,
    palette: (partial.palette as ResolvedRecipe["palette"]) ?? d.palette,
    dither: { ...d.dither, ...partial.dither },
    preprocess: { ...d.preprocess, ...partial.preprocess },
    export: { ...d.export, ...partial.export },
  };
  const overlay = partial.overlay as Partial<OverlayOptions> | undefined;
  if (overlay != null) {
    const full = { ...OVERLAY_OFF, ...overlay };
    if (!overlayIsOff(full)) recipe.overlay = full;
  }
  const dither = recipe.dither;
  for (const k of ["strength", "bias", "noise"] as const) dither[k] = f32(dither[k]);
  for (const k of ["ink_below", "paper_above", "ink_lines"] as const) {
    if (dither[k] != null) dither[k] = f32(dither[k] as number);
    else delete dither[k];
  }
  const prep = recipe.preprocess;
  for (const k of ["brightness", "contrast", "gamma", "saturation", "sharpen", "blur"] as const) prep[k] = f32(prep[k]);
  if (prep.scale != null) prep.scale = f32(prep.scale);
  return recipe;
}

/** A deep copy of a recipe. */
export function cloneRecipe(recipe: ResolvedRecipe): ResolvedRecipe {
  return structuredClone(recipe);
}

/** DitherRecipe::strip_photo_prep: procedural sources drop auto-levels, contrast and sharpening. */
export function stripPhotoPrep(recipe: ResolvedRecipe): void {
  recipe.preprocess.auto_levels = false;
  recipe.preprocess.contrast = 0;
  recipe.preprocess.sharpen = 0;
}

// ---- reading ----

const ALGORITHM_IDS = ALGORITHMS.map((a) => a.id);
const OUTPUT_FORMATS = ["png", "webp", "jpeg", "gif", "bmp", "tiff", "svg", "kitty", "braille", "ascii"] as const;

const rgbDe = deStruct("Rgb", { r: { de: deU8 }, g: { de: deU8 }, b: { de: deU8 } });

const ditherDe = deStruct(
  "DitherOptions",
  {
    algorithm: { de: deEnum(ALGORITHM_IDS) },
    color_space: { de: deEnum(["oklab", "linear", "srgb"]) },
    strength: { de: deF32 },
    serpentine: { de: deBool },
    bias: { de: deF32 },
    noise: { de: deF32 },
    pattern_scale: { de: deU32 },
    pattern_offset: { de: deArray2(deU32), default: () => [0, 0] },
    seed: { de: deU64 },
  },
  { flatten: { name: "ink", from: flatFields({ ink_below: deOption(deF32), paper_above: deOption(deF32), ink_lines: deOption(deF32) }, {}) } },
);

const preprocessDe = deStruct("PreprocessOptions", {
  width: { de: deOption(deU32) },
  height: { de: deOption(deU32) },
  max_dim: { de: deOption(deU32) },
  scale: { de: deOption(deF32) },
  fit: { de: deEnum(["contain", "cover", "stretch"]) },
  pixel_size: { de: deU32 },
  brightness: { de: deF32 },
  contrast: { de: deF32 },
  gamma: { de: deF32 },
  saturation: { de: deF32 },
  sharpen: { de: deF32 },
  blur: { de: deF32 },
  auto_levels: { de: deBool },
  grayscale: { de: deBool },
  invert: { de: deBool },
  alpha_mode: { de: deEnum(["preserve", "flatten", "threshold", "dither"]) },
  background: { de: rgbDe },
});

const exportDe = deStruct("ExportOptions", {
  format: { de: deOption(deEnum(OUTPUT_FORMATS)) },
  svg_shape: { de: deEnum(["rect", "circle", "dot"]) },
  svg_skip_bg: { de: deBool },
  text_width: { de: deOption(deU32) },
  view_cols: { de: deOption(deU32) },
  view_rows: { de: deOption(deU32) },
  optimize: { de: deBool, default: () => false },
});

const overlayDe = deStruct("OverlayOptions", { layers: { de: deVec(dePath) }, color: { de: deOption(rgbDe) }, alpha: { de: deEnum(["threshold", "dither"]) } }, { defaults: () => structuredClone(OVERLAY_OFF) as unknown as Record<string, unknown> });

const paletteDe = deAdjacent("PaletteSpec", "mode", "value", { builtin: deString, colors: deVec(rgbDe), file: dePath, adaptive: deUsize });

const recipeDe: De<Record<string, unknown>> = deStruct(
  "DitherRecipe",
  {
    preset: { de: deOption(deString) },
    palette: { de: paletteDe },
    dither: { de: ditherDe },
    preprocess: { de: preprocessDe },
    export: { de: exportDe },
    overlay: { de: overlayDe },
  },
  { defaults: () => ({ ...structuredClone(DEFAULT_RECIPE), overlay: structuredClone(OVERLAY_OFF) }) as unknown as Record<string, unknown> },
);

/** The recipe deserializer, for structures that embed a recipe (saved presets). */
export const RECIPE_DE: De<Record<string, unknown>> = recipeDe;

/** A deserialized recipe record as the pipeline holds it (no ink keys when off, no overlay when off). */
export function recipeFromRecord(record: Record<string, unknown>): ResolvedRecipe {
  const recipe = record as unknown as ResolvedRecipe;
  for (const k of ["ink_below", "paper_above", "ink_lines"] as const) if (recipe.dither[k] == null) delete recipe.dither[k];
  if (overlayIsOff(recipe.overlay)) delete recipe.overlay;
  return recipe;
}

function recipeJsonError(err: unknown): DithError {
  return new DithError("INVALID_RECIPE_JSON", "failed to parse JSON recipe: " + (err as Error).message, "Run `dith capabilities` to inspect valid parameter names and value ranges.", undefined, { cause: err });
}

/**
 * `serde_json::from_str::<DitherRecipe>`: a recipe from JSON text (missing top-level sections take the
 * defaults; a present section must be complete), or INVALID_RECIPE_JSON with serde's message.
 */
export function parseRecipeJson(text: string | Uint8Array): ResolvedRecipe {
  try {
    return recipeFromRecord(fromJson(text, recipeDe));
  } catch (err) {
    if (err instanceof SerdeError) throw recipeJsonError(err);
    throw err;
  }
}

/** A recipe given as an object (the JS API's `recipe` option): read as its JSON, like the CLI reads a file. */
export function recipeFromValue(value: unknown): ResolvedRecipe {
  return typeof value === "string" || value instanceof Uint8Array ? parseRecipeJson(value) : parseRecipeJson(JSON.stringify(value));
}

// ---- writing ----

/** Keys of recipe fields that are f32 in Rust (every other recipe number is an integer). */
export const RECIPE_FLOATS: Readonly<Record<string, NumberKind>> = {
  strength: "f32",
  bias: "f32",
  noise: "f32",
  ink_below: "f32",
  paper_above: "f32",
  ink_lines: "f32",
  scale: "f32",
  brightness: "f32",
  contrast: "f32",
  gamma: "f32",
  saturation: "f32",
  sharpen: "f32",
  blur: "f32",
};

/** A recipe as a plain object with Rust's field order (what serde serializes). */
export function recipeRecord(recipe: ResolvedRecipe): Record<string, unknown> {
  const d = recipe.dither;
  const p = recipe.preprocess;
  const e = recipe.export;
  const out: Record<string, unknown> = {
    preset: recipe.preset,
    palette: { mode: recipe.palette.mode, value: recipe.palette.value },
    dither: {
      algorithm: d.algorithm,
      color_space: d.color_space,
      strength: d.strength,
      serpentine: d.serpentine,
      bias: d.bias,
      noise: d.noise,
      pattern_scale: d.pattern_scale,
      pattern_offset: d.pattern_offset,
      seed: d.seed,
      ink_below: d.ink_below ?? undefined,
      paper_above: d.paper_above ?? undefined,
      ink_lines: d.ink_lines ?? undefined,
    },
    preprocess: {
      width: p.width,
      height: p.height,
      max_dim: p.max_dim,
      scale: p.scale,
      fit: p.fit,
      pixel_size: p.pixel_size,
      brightness: p.brightness,
      contrast: p.contrast,
      gamma: p.gamma,
      saturation: p.saturation,
      sharpen: p.sharpen,
      blur: p.blur,
      auto_levels: p.auto_levels,
      grayscale: p.grayscale,
      invert: p.invert,
      alpha_mode: p.alpha_mode,
      background: { r: p.background.r, g: p.background.g, b: p.background.b },
    },
    export: { format: e.format, svg_shape: e.svg_shape, svg_skip_bg: e.svg_skip_bg, text_width: e.text_width, view_cols: e.view_cols, view_rows: e.view_rows, optimize: e.optimize },
  };
  const o = recipe.overlay;
  if (!overlayIsOff(o)) out.overlay = { layers: o!.layers.length ? o!.layers : undefined, color: o!.color ?? undefined, alpha: o!.alpha };
  return out;
}

/** `serde_json::to_string_pretty(&recipe)` (or `to_string` with `pretty: false`). */
export function recipeToJson(recipe: ResolvedRecipe, pretty = true): string {
  return toJson(recipeRecord(recipe), RECIPE_FLOATS, pretty);
}

/**
 * The recipe as a JS caller sees it after the CLI printed it and JSON.parse read it back: f32
 * fields hold their shortest decimals (0.15, not 0.15000000596046448). The public `recipe` objects
 * have this shape.
 */
export function recipeToPlain(recipe: ResolvedRecipe): Record<string, unknown> {
  return JSON.parse(recipeToJson(recipe, false));
}
