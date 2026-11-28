/**
 * dither.rs dither_image: run the recipe's algorithm, then solid ink. Each algorithm lives in its
 * own module; unported ones throw notPorted so the parity harness can skip their cases.
 */

import { notPorted } from "../errors.ts";
import type { Palette } from "../palette/palette.ts";
import type { Image, ResolvedRecipe } from "../types.ts";
import { diffuseKernel, KERNELS } from "./diffusion.ts";
import { orderedDither, orderedScreen } from "./ordered.ts";
import { diffuseOstromoukhov } from "./ostromoukhov.ts";
import { riemersmaDither } from "./riemersma.ts";
import { stochasticDither } from "./stochastic.ts";
import { thresholdDither } from "./threshold.ts";

export function ditherImage(img: Image, palette: Palette, opts: ResolvedRecipe["dither"]): Image {
  const out = runAlgorithm(img, palette, opts);
  if (inkActive(opts)) notPorted("ink");
  return out;
}

function runAlgorithm(img: Image, palette: Palette, opts: ResolvedRecipe["dither"]): Image {
  const algorithm = opts.algorithm;
  const kernel = KERNELS[algorithm];
  if (kernel) return diffuseKernel(img, palette, opts, kernel);
  if (algorithm === "ostromoukhov") return diffuseOstromoukhov(img, palette, opts);
  const screen = orderedScreen(algorithm);
  if (screen) return orderedDither(img, palette, opts, screen);
  if (algorithm === "ign" || algorithm === "random") return stochasticDither(img, palette, opts, algorithm === "ign");
  if (algorithm === "riemersma") return riemersmaDither(img, palette, opts);
  if (algorithm === "threshold") return thresholdDither(img, palette, opts);
  return notPorted(`dither:${algorithm}`);
}

/** SolidInk::is_active. */
export function inkActive(opts: ResolvedRecipe["dither"]): boolean {
  return (
    (opts.ink_below != null && opts.ink_below > 0) ||
    (opts.paper_above != null && opts.paper_above < 1) ||
    (opts.ink_lines != null && opts.ink_lines > 0)
  );
}
