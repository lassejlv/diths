/** preset.rs: the built-in presets, as data. */

import { PRESETS } from "./catalog.ts";
import { DithError } from "./errors.ts";
import { cloneRecipe, resolveRecipe } from "./recipe.ts";
import type { ResolvedRecipe } from "./types.ts";

/** A built-in preset with its resolved recipe. */
interface PresetSummary {
  id: string;
  name: string;
  description: string;
  tags: string[];
  algorithm: string;
  recipe: ResolvedRecipe;
}

const BUILTIN: readonly PresetSummary[] = PRESETS.map((p) => ({
  id: p.id,
  name: p.name,
  description: p.description,
  tags: [...p.tags],
  algorithm: p.algorithm,
  recipe: resolveRecipe(p.recipe as Partial<ResolvedRecipe> as never),
}));

/** Every preset id, sorted, for UNKNOWN_PRESET's valid values. */
const IDS: readonly string[] = BUILTIN.map((p) => p.id).sort();

/** preset_by_name: a built-in preset (case-insensitive, underscores allowed). */
export function builtinPreset(name: string): PresetSummary {
  const key = name.trim().replace(/[A-Z]/g, (c) => c.toLowerCase()).replace(/_/g, "-");
  const found = BUILTIN.find((p) => p.id === key);
  if (!found) throw new DithError("UNKNOWN_PRESET", `unknown preset '${name}'`, "Use a built-in preset id; presets() lists them with their recipes.", [...IDS]);
  return { ...found, recipe: cloneRecipe(found.recipe) };
}
