/**
 * Recipe resolution. Phase 0 holds what the pipeline needs: filling a partial recipe from the
 * default and rounding f32 fields to f32 the way serde parses them. Thread (c) adds presets, the
 * options-to-recipe mapping (the CLI flag rules) and emit-recipe formatting.
 */

import { DEFAULT_RECIPE } from "./catalog.ts";
import { f32 } from "./math/f32.ts";
import type { ResolvedRecipe } from "./types.ts";

type Partial2<T> = { [K in keyof T]?: T[K] extends object ? Partial<T[K]> : T[K] };

/** A recipe with every missing field taken from the default, and its f32 fields rounded to f32. */
export function resolveRecipe(partial: Partial2<ResolvedRecipe> = {}): ResolvedRecipe {
  const d = DEFAULT_RECIPE;
  const recipe: ResolvedRecipe = {
    preset: partial.preset ?? d.preset,
    palette: (partial.palette as ResolvedRecipe["palette"]) ?? d.palette,
    dither: { ...d.dither, ...partial.dither },
    preprocess: { ...d.preprocess, ...partial.preprocess },
    export: { ...d.export, ...partial.export },
    ...(partial.overlay != null && { overlay: partial.overlay }),
  };
  const dither = recipe.dither;
  for (const k of ["strength", "bias", "noise"] as const) dither[k] = f32(dither[k]);
  for (const k of ["ink_below", "paper_above", "ink_lines"] as const) if (dither[k] != null) dither[k] = f32(dither[k] as number);
  const prep = recipe.preprocess;
  for (const k of ["brightness", "contrast", "gamma", "saturation", "sharpen", "blur"] as const) prep[k] = f32(prep[k]);
  if (prep.scale != null) prep.scale = f32(prep.scale);
  return recipe;
}
