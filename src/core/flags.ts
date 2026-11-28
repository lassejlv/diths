/**
 * The dith CLI's recipe flags (cli.rs DitherFlags and OverlayFlags), camelCased, resolved into a
 * recipe the way `resolve_recipe_for` layers them: `recipe` (object or JSON text), then `preset`
 * (which replaces it, minus photo preparation for procedural sources), then every explicit flag.
 * These are also the JS API's options.
 */

import { ALGORITHMS } from "./catalog.ts";
import { parseHex } from "./color.ts";
import { DithError, invalid } from "./errors.ts";
import { f32 } from "./math/f32.ts";
import { validateRecipe } from "./pipeline.ts";
import { presetRecipe, type PresetFile } from "./preset.ts";
import { recipeFromValue, resolveRecipe, stripPhotoPrep } from "./recipe.ts";
import type { AlphaMode, Algorithm, ColorSpace, Fit, OverlayOptions, ResolvedRecipe, Rgb, SvgShape } from "./types.ts";

/** Recipe flags: every `dith apply` flag that shapes the recipe, in camelCase. */
export interface RecipeOptions {
  /** Base settings: a recipe object or its JSON text (`--recipe`). */
  recipe?: unknown;
  preset?: string;
  algorithm?: Algorithm;
  palette?: string;
  /** Hex colors: a string split on commas, semicolons and whitespace, or an array. */
  colors?: string | readonly string[];
  /** A palette file path (`--palette-file`); the host reads it when the palette resolves. */
  paletteFile?: string;
  autoPalette?: number;
  colorSpace?: ColorSpace;
  strength?: number;
  serpentine?: boolean;
  bias?: number;
  noise?: number;
  patternScale?: number;
  patternOffset?: [number, number];
  /** u64 seed: a number, or a bigint above 2^53. */
  seed?: number | bigint;
  inkBelow?: number;
  paperAbove?: number;
  inkLines?: number;
  pixelSize?: number;
  width?: number;
  height?: number;
  maxDim?: number;
  scale?: number;
  fit?: Fit;
  brightness?: number;
  contrast?: number;
  gamma?: number;
  saturation?: number;
  sharpen?: number;
  blur?: number;
  autoLevels?: boolean;
  grayscale?: boolean;
  invert?: boolean;
  alphaMode?: AlphaMode;
  background?: string;
  format?: string;
  svgShape?: SvgShape;
  svgSkipBg?: boolean;
  textWidth?: number;
  viewCols?: number;
  viewRows?: number;
  optimize?: boolean;
  /** Overlay layer paths (`--overlay`, repeatable). */
  overlay?: readonly string[];
  overlayColor?: string;
  overlayAlpha?: "threshold" | "dither";
}

export interface ResolveOptions {
  /** A procedural source (generate, animate patterns): a preset drops its photo preparation. */
  procedural?: boolean;
  /** Saved preset files, as the host found them. */
  presets?: readonly PresetFile[];
}

const CHOICES: Record<string, readonly string[]> = {
  algorithm: ALGORITHMS.map((a) => a.id),
  colorSpace: ["oklab", "linear", "srgb"],
  fit: ["contain", "cover", "stretch"],
  alphaMode: ["preserve", "flatten", "threshold", "dither"],
  format: ["png", "webp", "jpeg", "gif", "bmp", "tiff", "svg", "kitty", "braille", "ascii"],
  svgShape: ["rect", "circle", "dot"],
  overlayAlpha: ["threshold", "dither"],
};

const flagName = (name: string) => name.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());

function choice<T extends string>(name: string, value: string): T {
  if (!CHOICES[name].includes(value)) throw invalid(flagName(name), `'${String(value)}' is not one of the choices`, CHOICES[name]);
  return value as T;
}

/** Rust's char::is_whitespace, for splitting hex lists. */
const SEPARATOR = /[,;\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/;

/** Palette::from_hex_list's colours: every token parsed, errors worded "failed to parse palette color: ...". */
export function parseHexList(spec: string | readonly string[]): Rgb[] {
  const tokens = typeof spec === "string" ? spec.split(SEPARATOR).filter(Boolean) : spec;
  return tokens.map((t) => {
    try {
      return parseHex(t);
    } catch (err) {
      const e = err as DithError;
      throw new DithError(e.code, "failed to parse palette color: " + e.message, e.suggestion);
    }
  });
}

function tooFew(count: number): DithError {
  return new DithError("PALETTE_TOO_FEW_COLORS", `palette must contain at least 2 colors (got ${count})`, "Provide at least 2 distinct colors.");
}

/** Palette::from_hex_list: at least two colours (`--colors`, `--stops`). */
export function hexPalette(spec: string | readonly string[]): Rgb[] {
  const colors = parseHexList(spec);
  if (colors.length < 2) throw tooFew(colors.length);
  return colors;
}

/** The recipe these flags describe, validated (DitherRecipe::validate), or a DithError worded like the CLI's. */
export function resolveRecipeOptions(o: RecipeOptions, ctx: ResolveOptions = {}): ResolvedRecipe {
  let recipe = o.recipe !== undefined ? recipeFromValue(o.recipe) : resolveRecipe();
  if (o.preset !== undefined) {
    recipe = presetRecipe(o.preset, ctx.presets);
    if (ctx.procedural) stripPhotoPrep(recipe);
  }
  if (o.colors !== undefined) {
    recipe.palette = { mode: "colors", value: hexPalette(o.colors) };
  } else if (o.paletteFile !== undefined) {
    recipe.palette = { mode: "file", value: o.paletteFile };
  } else if (o.autoPalette !== undefined) {
    recipe.palette = { mode: "adaptive", value: o.autoPalette };
  } else if (o.palette !== undefined) {
    recipe.palette = { mode: "builtin", value: o.palette };
  }
  const d = recipe.dither;
  if (o.algorithm !== undefined) d.algorithm = choice("algorithm", o.algorithm);
  if (o.colorSpace !== undefined) d.color_space = choice("colorSpace", o.colorSpace);
  if (o.strength !== undefined) d.strength = f32(o.strength);
  if (o.serpentine !== undefined) d.serpentine = o.serpentine;
  if (o.bias !== undefined) d.bias = f32(o.bias);
  if (o.noise !== undefined) d.noise = f32(o.noise);
  if (o.patternScale !== undefined) d.pattern_scale = o.patternScale;
  if (o.patternOffset !== undefined) d.pattern_offset = [o.patternOffset[0], o.patternOffset[1]];
  if (o.seed !== undefined) d.seed = o.seed;
  if (o.inkBelow !== undefined) d.ink_below = f32(o.inkBelow);
  if (o.paperAbove !== undefined) d.paper_above = f32(o.paperAbove);
  if (o.inkLines !== undefined) d.ink_lines = f32(o.inkLines);
  const p = recipe.preprocess;
  if (o.pixelSize !== undefined) p.pixel_size = o.pixelSize;
  if (o.width !== undefined) p.width = o.width;
  if (o.height !== undefined) p.height = o.height;
  if (o.maxDim !== undefined) p.max_dim = o.maxDim;
  if (o.scale !== undefined) p.scale = f32(o.scale);
  if (o.fit !== undefined) p.fit = choice("fit", o.fit);
  if (o.brightness !== undefined) p.brightness = f32(o.brightness);
  if (o.contrast !== undefined) p.contrast = f32(o.contrast);
  if (o.gamma !== undefined) p.gamma = f32(o.gamma);
  if (o.saturation !== undefined) p.saturation = f32(o.saturation);
  if (o.sharpen !== undefined) p.sharpen = f32(o.sharpen);
  if (o.blur !== undefined) p.blur = f32(o.blur);
  if (o.autoLevels !== undefined) p.auto_levels = o.autoLevels;
  if (o.grayscale !== undefined) p.grayscale = o.grayscale;
  if (o.invert !== undefined) p.invert = o.invert;
  if (o.alphaMode !== undefined) p.alpha_mode = choice("alphaMode", o.alphaMode);
  if (o.background !== undefined) p.background = parseHex(o.background);
  const e = recipe.export;
  if (o.format !== undefined) e.format = choice("format", o.format);
  if (o.svgShape !== undefined) e.svg_shape = choice("svgShape", o.svgShape);
  if (o.svgSkipBg !== undefined) e.svg_skip_bg = o.svgSkipBg;
  if (o.textWidth !== undefined) e.text_width = o.textWidth;
  if (o.viewCols !== undefined) e.view_cols = o.viewCols;
  if (o.viewRows !== undefined) e.view_rows = o.viewRows;
  if (o.optimize !== undefined) e.optimize = o.optimize;
  validateRecipe(recipe);
  applyOverlayOptions(recipe, o);
  return recipe;
}

/** DitherFlags::apply_ink_overrides: explicit --ink-below, --paper-above and --ink-lines win. */
export function applyInkOptions(recipe: ResolvedRecipe, o: Pick<RecipeOptions, "inkBelow" | "paperAbove" | "inkLines">): void {
  if (o.inkBelow !== undefined) recipe.dither.ink_below = f32(o.inkBelow);
  if (o.paperAbove !== undefined) recipe.dither.paper_above = f32(o.paperAbove);
  if (o.inkLines !== undefined) recipe.dither.ink_lines = f32(o.inkLines);
}

/** OverlayFlags::apply: explicit layers replace the recipe's, colour and alpha override it. */
export function applyOverlayOptions(recipe: ResolvedRecipe, o: Pick<RecipeOptions, "overlay" | "overlayColor" | "overlayAlpha">): void {
  if (o.overlay === undefined && o.overlayColor === undefined && o.overlayAlpha === undefined) return;
  const overlay: OverlayOptions = recipe.overlay ? { ...recipe.overlay, layers: [...recipe.overlay.layers] } : { layers: [], color: null, alpha: "threshold" };
  if (o.overlay?.length) overlay.layers = [...o.overlay];
  if (o.overlayColor !== undefined) overlay.color = parseHex(o.overlayColor);
  if (o.overlayAlpha !== undefined) overlay.alpha = choice("overlayAlpha", o.overlayAlpha);
  recipe.overlay = overlay;
  if (overlay.layers.length === 0 && overlay.color == null && overlay.alpha === "threshold") delete recipe.overlay;
}
