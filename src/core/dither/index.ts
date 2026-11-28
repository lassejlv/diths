/**
 * dither.rs dither_image: run the recipe's algorithm, then solid ink. Each algorithm lives in its
 * own module; unported ones throw notPorted so the parity harness can skip their cases.
 */

import { notPorted } from "../errors.ts";
import { applySolidInk } from "../ink.ts";
import type { Palette } from "../palette/palette.ts";
import type { Image, ResolvedRecipe } from "../types.ts";
import { diffuseKernel, KERNELS } from "./diffusion.ts";
import { orderedDither, orderedScreen } from "./ordered.ts";
import { diffuseOstromoukhov } from "./ostromoukhov.ts";
import { riemersmaDither } from "./riemersma.ts";
import { stochasticDither } from "./stochastic.ts";
import { thresholdDither } from "./threshold.ts";

export { inkActive } from "../ink.ts";

export function ditherImage(img: Image, palette: Palette, opts: ResolvedRecipe["dither"]): Image {
  return finishDither(img, runAlgorithm(img, palette, opts), palette, opts);
}

function runAlgorithm(img: Image, palette: Palette, opts: ResolvedRecipe["dither"]): Image {
  const algorithm = opts.algorithm;
  const kernel = KERNELS[algorithm];
  if (kernel) return diffuseKernel(img, palette, opts, kernel);
  if (algorithm === "ostromoukhov") return diffuseOstromoukhov(img, palette, opts);
  if (algorithm === "riemersma") return riemersmaDither(img, palette, opts);
  if (rowsIndependent(algorithm)) return ditherBand(img, palette, opts, 0);
  return notPorted(`dither:${algorithm}`);
}

/** What dither_image does after the algorithm: solid ink over its output `out` for the source `img`. */
export function finishDither(img: Image, out: Image, palette: Palette, opts: ResolvedRecipe["dither"]): Image {
  applySolidInk(img, out, palette, opts);
  return out;
}

const ROW_INDEPENDENT = new Set([
  "bayer2",
  "bayer4",
  "bayer8",
  "bayer16",
  "halftone",
  "clustered-dot",
  "diagonal-lines",
  "horizontal-lines",
  "vertical-lines",
  "crosshatch",
  "blue-noise",
  "ign",
  "random",
  "threshold",
]);

/** Whether every output row depends only on the same input row (ordered screens, ign, random, threshold), so rows can be dithered in bands. */
export function rowsIndependent(algorithm: string): boolean {
  return ROW_INDEPENDENT.has(algorithm);
}

/** Dither `band`, rows `y0..` of a whole image, with a row-independent algorithm: the same pixels as those rows of the whole image's result. */
export function ditherBand(band: Image, palette: Palette, opts: ResolvedRecipe["dither"], y0: number): Image {
  const algorithm = opts.algorithm;
  if (algorithm === "ign" || algorithm === "random") return stochasticDither(band, palette, opts, algorithm === "ign", y0);
  if (algorithm === "threshold") return thresholdDither(band, palette, opts);
  const screen = orderedScreen(algorithm);
  if (screen) return orderedDither(band, palette, opts, screen, y0);
  return notPorted(`dither:${algorithm}`);
}
