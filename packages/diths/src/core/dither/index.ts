/**
 * dither.rs dither_image: run the recipe's algorithm, then solid ink. Each algorithm lives in its
 * own module; unported ones throw notPorted so the parity harness can skip their cases.
 */

import { notPorted } from "../errors.ts";
import type { Palette } from "../palette/palette.ts";
import type { Image, ResolvedRecipe } from "../types.ts";
import { diffuseKernel, KERNELS } from "./diffusion.ts";

export function ditherImage(img: Image, palette: Palette, opts: ResolvedRecipe["dither"]): Image {
  const kernel = KERNELS[opts.algorithm];
  const out = kernel ? diffuseKernel(img, palette, opts, kernel) : notPorted(`dither:${opts.algorithm}`);
  if (inkActive(opts)) notPorted("ink");
  return out;
}

/** SolidInk::is_active. */
export function inkActive(opts: ResolvedRecipe["dither"]): boolean {
  return (opts.ink_below != null && opts.ink_below > 0) || (opts.paper_above != null && opts.paper_above < 1) || (opts.ink_lines != null && opts.ink_lines > 0);
}
