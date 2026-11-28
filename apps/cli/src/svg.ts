/**
 * SVG input: every SVG the CLI reads (input images, overlays, inflate shapes and paint) goes through
 * these functions. packages/diths gains a pure-TypeScript rasterizer (DITH-30); until it lands they
 * fail with a clear error, and switching over is a change to this file only.
 */

import { planDimensions, type Image, type ResolvedRecipe } from "diths/core";

const NOT_YET = "SVG input needs the TypeScript SVG rasterizer, which is not in this build yet (rasterize the SVG to PNG first)";

/** svg::svg_size: the natural pixel size from the root's width/height or viewBox. */
export function svgSize(_bytes: Uint8Array): [number, number] {
  throw new Error(NOT_YET);
}

/** svg::rasterize: the SVG drawn at exactly width x height, keeping transparency. */
export function rasterizeSvg(_bytes: Uint8Array, _width: number, _height: number): Image {
  throw new Error(NOT_YET);
}

/** svg::rasterize_parts: each top-level element (looking through single-child groups) on its own width x height canvas, in document order. */
export function rasterizeSvgParts(_bytes: Uint8Array, _width: number, _height: number): Image[] {
  throw new Error(NOT_YET);
}

/** input::svg_raster_size: rasterize at the size the plan resizes to (covering it for --fit cover), so nothing is resampled. */
export function svgRasterSize(natural: [number, number], plan?: ResolvedRecipe["preprocess"]): [number, number] {
  if (!plan) return natural;
  const nw = Math.fround(Math.max(natural[0], 1));
  const nh = Math.fround(Math.max(natural[1], 1));
  if (plan.width != null && plan.height != null && plan.fit === "cover") {
    const ratio = Math.max(Math.fround(plan.width / nw), Math.fround(plan.height / nh));
    const sat = (v: number) => Math.min(Math.max(Math.ceil(v), 0), 0xffffffff);
    return [Math.max(sat(Math.fround(nw * ratio)), plan.width), Math.max(sat(Math.fround(nh * ratio)), plan.height)];
  }
  return planDimensions(natural[0], natural[1], plan) as [number, number];
}

/** decode_svg: rasterize at the planned size (the natural size without a plan). */
export function decodeSvg(bytes: Uint8Array, plan?: ResolvedRecipe["preprocess"]): Image {
  const [w, h] = svgRasterSize(svgSize(bytes), plan);
  return rasterizeSvg(bytes, w, h);
}
