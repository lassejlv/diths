/** Built-in presets resolved from compact patches in builtin-data.ts (no prose catalog needed). */

import { BUILTIN_PRESET_PATCHES } from "./builtin-data.ts";
import { DithError } from "./errors.ts";
import { cloneRecipe, resolveRecipe } from "./recipe.ts";
import type { ResolvedRecipe } from "./types.ts";

/** Every preset id, sorted, for UNKNOWN_PRESET's valid values. */
const IDS: readonly string[] = Object.keys(BUILTIN_PRESET_PATCHES).sort();
const CACHE = new Map<string, ResolvedRecipe>();

/** Resolve a built-in preset by name (case-insensitive, underscores allowed). */
export function builtinPreset(name: string): { id: string; recipe: ResolvedRecipe } {
  const key = name.trim().replace(/[A-Z]/g, (c) => c.toLowerCase()).replace(/_/g, "-");
  const patch = BUILTIN_PRESET_PATCHES[key];
  if (!patch) {
    throw new DithError("UNKNOWN_PRESET", `unknown preset '${name}'`, "Use a built-in preset id; presets() lists them with their recipes.", [...IDS]);
  }
  let cached = CACHE.get(key);
  if (!cached) {
    cached = resolveRecipe(patch as Partial<ResolvedRecipe> as never);
    CACHE.set(key, cached);
  }
  return { id: key, recipe: cloneRecipe(cached) };
}
