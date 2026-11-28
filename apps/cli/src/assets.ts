/**
 * The files a render reads besides its input, loaded the way dith-core loads them: a recipe's
 * palette file (Palette::from_file), its overlay layers (overlay.rs load_overlay) and the inflate
 * generator's shapes and paint (inflate.rs InflateShape::load). The core takes them decoded.
 */

import { readFileSync } from "node:fs";
import {
  DithError,
  invalidAsset,
  loadInflateShape,
  planDimensions,
  resolvePalette,
  type Image,
  type InflateShape,
  type PipelineAssets,
  type ResolvedRecipe,
  type ShapeChannel,
} from "diths/core";
import { ioMessage } from "./io.ts";
import { decodeFile, extension } from "./shared.ts";
import { rasterizeSvg, rasterizeSvgParts } from "./svg.ts";

const PALETTE_SUGGESTION = "Supported palette files are .hex/.txt (hex colors), .gpl (GIMP Palette), and .json (array of hex strings).";

const isSvg = (path: string) => extension(path)?.toLowerCase() === "svg";

/** fs::read_to_string for Palette::from_file: UTF-8, any BOM kept. */
function paletteText(path: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(path));
  } catch (err) {
    const reason = err instanceof TypeError ? "stream did not contain valid UTF-8" : ioMessage(err);
    throw new DithError("PALETTE_IO_ERROR", `failed to read palette file '${path}': ${reason}`, PALETTE_SUGGESTION);
  }
}

function readAsset(kind: string, path: string): Uint8Array {
  try {
    return readFileSync(path);
  } catch (err) {
    throw invalidAsset(kind, path, ioMessage(err));
  }
}

/** load_asset: an SVG rasterized at width x height, or a raster image at its own size (the core resizes it). */
function loadAsset(kind: string, path: string, width: number, height: number): Image {
  if (isSvg(path)) {
    const bytes = readAsset(kind, path);
    try {
      return rasterizeSvg(bytes, width, height);
    } catch (err) {
      throw invalidAsset(kind, path, (err as Error).message);
    }
  }
  try {
    return decodeFile(path, `opening input image '${path}'`);
  } catch (err) {
    throw invalidAsset(kind, path, (err as Error).message);
  }
}

/** The palette file's text, when the recipe names one. */
function paletteAssets(recipe: ResolvedRecipe): PipelineAssets {
  return recipe.palette.mode === "file" ? { paletteFile: paletteText(recipe.palette.value) } : {};
}

/**
 * What runPipeline needs to render `recipe` on a source of `srcWidth` x `srcHeight`: the palette
 * file's text and every overlay layer (SVG layers rasterized at the output size).
 */
export function pipelineAssets(recipe: ResolvedRecipe, srcWidth: number, srcHeight: number): PipelineAssets {
  const assets = paletteAssets(recipe);
  const layers = recipe.overlay?.layers ?? [];
  if (!layers.length) return assets;
  const [w, h] = planDimensions(srcWidth, srcHeight, recipe.preprocess);
  return { ...assets, overlays: layers.map((path) => loadAsset("overlay", path, w, h)) };
}

/** validate_static_palette: a non-adaptive palette's colours, resolved without an image. */
export function staticPaletteColors(recipe: ResolvedRecipe): string[] | null {
  if (recipe.palette.mode === "adaptive") return null;
  return resolvePalette(recipe, undefined, paletteAssets(recipe)).hexColors();
}

/** InflateShape::load: the shapes (one image per top-level SVG element) and paint, at the canvas size. */
export function loadShape(
  shapes: readonly string[],
  channel: ShapeChannel,
  paint: string | undefined,
  width: number,
  height: number,
): InflateShape {
  const images = shapes.flatMap((path) => {
    if (!isSvg(path)) return [loadAsset("shape", path, width, height)];
    const bytes = readAsset("shape", path);
    try {
      return rasterizeSvgParts(bytes, width, height);
    } catch (err) {
      throw invalidAsset("shape", path, (err as Error).message);
    }
  });
  const paintImage = paint === undefined ? null : loadAsset("paint", paint, width, height);
  return loadInflateShape(images, channel, paintImage, width, height, shapes[0] ?? "");
}
