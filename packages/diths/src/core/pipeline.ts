/**
 * recipe.rs run_pipeline: validate -> prepare -> palette -> dither -> finalize -> overlays ->
 * histogram. This is the seam every pixel feature plugs into.
 */

import { toHex } from "./color.ts";
import { ditherImage } from "./dither/index.ts";
import { DithError, validation } from "./errors.ts";
import { displayF32, f32 } from "./math/f32.ts";
import { extractAdaptivePalette } from "./palette/adaptive.ts";
import { Palette } from "./palette/palette.ts";
import { applyOverlays } from "./overlay.ts";
import { ditherImageParallel } from "./parallel/index.ts";
import type { WorkerPool } from "./parallel/pool.ts";
import { finalizeImage, prepare, type PreparedImage } from "./preprocess/index.ts";
import type { ColorUsage, Image, ResolvedRecipe } from "./types.ts";

export interface PipelineOutput {
  image: Image;
  palette: Palette;
  sourceWidth: number;
  sourceHeight: number;
  workingWidth: number;
  workingHeight: number;
  histogram: ColorUsage[];
}

/** Files a recipe names, read by the caller (the core never touches the file system). */
export interface PipelineAssets {
  /** Text of the palette file a `{ mode: "file" }` recipe names: UTF-8, keeping any BOM. */
  paletteFile?: string;
  /** The decoded image of each `recipe.overlay.layers` entry, in order (SVG layers rasterized by the host). */
  overlays?: readonly Image[];
}

const C = { s: f32(1.5), b: f32(0.5), g0: f32(0.1) };

/** DitherRecipe::validate, with the CLI's field names and wording. */
export function validateRecipe(recipe: ResolvedRecipe): void {
  const range = (field: string, value: number, lo: number, hi: number, label: string) => {
    if (!(value >= lo && value <= hi)) throw validation(field, `must be in ${label} (got ${displayF32(value)})`);
  };
  const { dither: d, preprocess: p } = recipe;
  range("strength", d.strength, 0, C.s, "0.0..=1.5");
  range("bias", d.bias, -C.b, C.b, "-0.5..=0.5");
  range("noise", d.noise, 0, C.b, "0.0..=0.5");
  if (d.pattern_scale === 0 || d.pattern_scale > 32) throw validation("pattern-scale", `must be in 1..=32 (got ${d.pattern_scale})`);
  if (p.pixel_size === 0 || p.pixel_size > 64) throw validation("pixel-size", `must be in 1..=64 (got ${p.pixel_size})`);
  range("brightness", p.brightness, -1, 1, "-1.0..=1.0");
  range("contrast", p.contrast, -1, 1, "-1.0..=1.0");
  range("gamma", p.gamma, C.g0, 5, "0.1..=5.0");
  range("saturation", p.saturation, 0, 3, "0.0..=3.0");
  range("sharpen", p.sharpen, 0, 5, "0.0..=5.0");
  range("blur", p.blur, 0, 20, "0.0..=20.0");
  for (const [field, value] of [["ink-below", d.ink_below], ["paper-above", d.paper_above], ["ink-lines", d.ink_lines]] as const) {
    if (value != null) range(field, value, 0, 1, "0.0..=1.0");
  }
  if (recipe.palette.mode === "adaptive" && !(recipe.palette.value >= 2 && recipe.palette.value <= 64)) {
    throw validation("auto-palette", `must be in 2..=64 (got ${recipe.palette.value})`);
  }
}

/** DitherRecipe::resolve_palette for the prepared image `img` (adaptive palettes are extracted from it). */
export function resolvePalette(recipe: ResolvedRecipe, img?: Image, assets?: PipelineAssets): Palette {
  const spec = recipe.palette;
  switch (spec.mode) {
    case "builtin":
      return Palette.byName(spec.value);
    case "colors":
      return new Palette("custom", "Custom hex color palette", spec.value);
    case "file":
      if (assets?.paletteFile == null) {
        throw new DithError("PALETTE_IO_ERROR", `failed to read palette file '${spec.value}': its contents were not passed to the pipeline`, "Supported palette files are .hex/.txt (hex colors), .gpl (GIMP Palette), and .json (array of hex strings).");
      }
      return Palette.fromFileText(assets.paletteFile, spec.value);
    case "adaptive":
      if (!img) throw new TypeError("resolvePalette: an adaptive palette needs the prepared image");
      return extractAdaptivePalette(img, spec.value, recipe.dither.seed);
  }
}

/** recipe.rs run_pipeline. `assets` carries the files the recipe names (a palette file's text). */
export function runPipeline(src: Image, recipe: ResolvedRecipe, assets?: PipelineAssets): PipelineOutput {
  const { prepared, palette } = startPipeline(src, recipe, assets);
  return endPipeline(src, recipe, prepared, palette, ditherImage(prepared.working, palette, recipe.dither), assets);
}

/** runPipeline with row-independent dithers split across `pool`'s workers (see parallel/index.ts); the same output. */
export async function runPipelineParallel(src: Image, recipe: ResolvedRecipe, pool: WorkerPool | undefined, assets?: PipelineAssets): Promise<PipelineOutput> {
  const { prepared, palette } = startPipeline(src, recipe, assets);
  return endPipeline(src, recipe, prepared, palette, await ditherImageParallel(prepared.working, palette, recipe.dither, pool), assets);
}

/** The pipeline up to the dither: validate, prepare, palette. */
function startPipeline(src: Image, recipe: ResolvedRecipe, assets: PipelineAssets | undefined): { prepared: PreparedImage; palette: Palette } {
  validateRecipe(recipe);
  const prepared = prepare(src, recipe.preprocess);
  return { prepared, palette: resolvePalette(recipe, prepared.working, assets) };
}

/** The pipeline after the dither: finalize, overlays, histogram. */
function endPipeline(src: Image, recipe: ResolvedRecipe, prepared: PreparedImage, palette: Palette, dithered: Image, assets: PipelineAssets | undefined): PipelineOutput {
  const image = finalizeImage(dithered, prepared, recipe.preprocess);
  if (recipe.overlay) applyOverlays(image, recipe.overlay, assets?.overlays ?? [], palette, recipe.preprocess.pixel_size);
  return {
    image,
    palette,
    sourceWidth: src.width,
    sourceHeight: src.height,
    workingWidth: prepared.working.width,
    workingHeight: prepared.working.height,
    histogram: colorHistogram(image),
  };
}

/** output.rs color_histogram: opaque-pixel counts per colour, most used first, ties by hex. */
export function colorHistogram(img: Image): ColorUsage[] {
  const counts = new Map<number, number>();
  const px = img.data;
  let runKey = 0;
  let run = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] === 0) continue;
    const key = (px[i] << 16) | (px[i + 1] << 8) | px[i + 2];
    if (key === runKey) {
      run++;
    } else {
      if (run > 0) counts.set(runKey, (counts.get(runKey) ?? 0) + run);
      runKey = key;
      run = 1;
    }
  }
  if (run > 0) counts.set(runKey, (counts.get(runKey) ?? 0) + run);
  let total = 0;
  for (const n of counts.values()) total += n;
  const denom = Math.max(total, 1);
  const rows = [...counts].map(([key, pixels]) => ({
    hex: toHex({ r: key >>> 16, g: (key >>> 8) & 255, b: key & 255 }),
    pixels,
    percent: Math.round((pixels / denom) * 10000) / 100,
  }));
  rows.sort((a, b) => b.pixels - a.pixels || (a.hex < b.hex ? -1 : a.hex > b.hex ? 1 : 0));
  return rows;
}
