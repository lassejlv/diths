/**
 * dither.rs dither_image: run the recipe's algorithm, then solid ink when configured.
 * Standard error diffusion and threshold live in the core chunk; specialized algorithms
 * (Ostromoukhov, Riemersma, ordered screens, blue noise, stochastic, solid ink) load on demand.
 */

import { notPorted } from "../errors.ts";
import type { Palette } from "../palette/palette.ts";
import type { Image, ResolvedRecipe } from "../types.ts";
import { diffuseKernel, KERNELS } from "./diffusion.ts";
import { thresholdDither } from "./threshold.ts";

const ORDERED_ALGORITHMS = new Set([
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
]);

export async function ditherImage(img: Image, palette: Palette, opts: ResolvedRecipe["dither"]): Promise<Image> {
  const out = await runAlgorithm(img, palette, opts);
  if (opts.ink_below != null || opts.paper_above != null || opts.ink_lines != null) {
    (await import("../ink.ts")).applySolidInk(img, out, palette, opts);
  }
  return out;
}

/** dither_image without solid ink: the recipe's algorithm alone. */
async function runAlgorithm(img: Image, palette: Palette, opts: ResolvedRecipe["dither"]): Promise<Image> {
  const algorithm = opts.algorithm;
  const kernel = KERNELS[algorithm];
  if (kernel) return diffuseKernel(img, palette, opts, kernel);
  if (algorithm === "threshold") return thresholdDither(img, palette, opts);
  if (algorithm === "ostromoukhov") return (await import("./ostromoukhov.ts")).diffuseOstromoukhov(img, palette, opts);
  if (algorithm === "riemersma") return (await import("./riemersma.ts")).riemersmaDither(img, palette, opts);
  if (algorithm === "ign" || algorithm === "random") {
    return (await import("./stochastic.ts")).stochasticDither(img, palette, opts, algorithm === "ign", 0);
  }
  if (ORDERED_ALGORITHMS.has(algorithm)) {
    const { orderedDither, orderedScreen } = await import("./ordered.ts");
    const screen = await orderedScreen(algorithm);
    if (screen) return orderedDither(img, palette, opts, screen, 0);
  }
  return notPorted(`dither:${algorithm}`);
}
