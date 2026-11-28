/**
 * preset.rs: built-in presets and saved local presets, as data. The core never touches the file
 * system: a host (the CLI) finds preset files in its search directories and passes their text in
 * priority order (`$DITH_PRESETS_DIR`, then `.dith/presets/`, then the user's config directory);
 * the core parses, resolves and lists them, and builds the JSON a save writes.
 */

import { PRESETS } from "./catalog.ts";
import { DithError } from "./errors.ts";
import { cloneRecipe, RECIPE_DE, RECIPE_FLOATS, recipeFromRecord, recipeRecord, resolveRecipe } from "./recipe.ts";
import { deString, deStruct, deVec, fromJson, SerdeError, toJson } from "./serde.ts";
import type { ResolvedRecipe } from "./types.ts";

/** Where a preset comes from (PresetSource), highest priority first. */
export type PresetSource = "env" | "project" | "user" | "builtin";

/** A saved preset file the host found: its directory's source, its path and its text. */
export interface PresetFile {
  source: Exclude<PresetSource, "builtin">;
  path: string;
  text: string;
}

/** PresetSummary: what `list presets`, `preset show` and `capabilities` print for a preset. */
export interface PresetSummary {
  id: string;
  name: string;
  description: string;
  tags: string[];
  source: PresetSource;
  path?: string;
  algorithm: string;
  recipe: ResolvedRecipe;
}

/** SavedPreset: the JSON a saved preset file holds. */
export interface SavedPreset {
  id: string;
  name: string;
  description: string;
  tags: string[];
  recipe: ResolvedRecipe;
}

const RANK: Record<PresetSource, number> = { env: 0, project: 1, user: 2, builtin: 3 };

const BUILTIN: readonly PresetSummary[] = PRESETS.map((p) => ({
  id: p.id,
  name: p.name,
  description: p.description,
  tags: [...p.tags],
  source: "builtin",
  algorithm: p.algorithm,
  recipe: resolveRecipe(p.recipe as Partial<ResolvedRecipe> as never),
}));

function storeError(code: string, message: string): DithError {
  return new DithError(code, message, code === "INVALID_PRESET_NAME" ? "Use a slug like 'brand-hero' or 'editorial-v2' (lowercase letters, digits, hyphens)." : "Check directory permissions or pass --dir <PATH> / --scope project.");
}

/** normalize_preset_slug: `[a-z0-9-]`, 1..=64 characters, no leading or trailing hyphen. */
export function normalizePresetSlug(raw: string): string {
  const slug = raw.trim().replace(/[A-Z]/g, (c) => c.toLowerCase()).replace(/[_ ]/g, "-");
  const valid = slug.length > 0 && slug.length <= 64 && !slug.startsWith("-") && !slug.endsWith("-") && /^[a-z0-9-]+$/.test(slug);
  if (!valid) throw storeError("INVALID_PRESET_NAME", `invalid preset name '${raw}': use 1..=64 ASCII letters, digits, or hyphens`);
  return slug;
}

/** The lookup key resolve_preset uses: trimmed, ASCII-lowercased, `_` and spaces as hyphens. */
function presetKey(name: string): string {
  return name.trim().replace(/[A-Z]/g, (c) => c.toLowerCase()).replace(/[_ ]/g, "-");
}

function fileName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
}

function fileStem(path: string): string {
  const name = fileName(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

const savedDe = deStruct("SavedPreset", {
  id: { de: deString },
  name: { de: deString },
  description: { de: deString },
  tags: { de: deVec(deString), default: () => [] },
  recipe: { de: RECIPE_DE },
});

/** load_saved_preset_file: parse a saved preset (PRESET_PARSE_ERROR on bad JSON); an empty id becomes the file stem. */
export function parseSavedPreset(text: string, path: string): SavedPreset {
  let saved: SavedPreset;
  try {
    const record = fromJson(text, savedDe);
    saved = { ...(record as unknown as SavedPreset), recipe: recipeFromRecord(record.recipe as Record<string, unknown>) };
  } catch (err) {
    if (err instanceof SerdeError) throw storeError("PRESET_PARSE_ERROR", `failed to parse saved preset '${path}': ${err.message}`);
    throw err;
  }
  if (saved.id.trim() === "" && fileStem(path)) saved.id = fileStem(path);
  saved.recipe.preset = saved.id;
  return saved;
}

function summary(file: PresetFile, saved: SavedPreset): PresetSummary {
  return { id: saved.id, name: saved.name, description: saved.description, tags: saved.tags, source: file.source, path: file.path, algorithm: saved.recipe.dither.algorithm, recipe: saved.recipe };
}

function tryParse(file: PresetFile): SavedPreset | null {
  try {
    return parseSavedPreset(file.text, file.path);
  } catch {
    return null;
  }
}

/** list_all_presets: saved presets over built-ins of the same id, saved first (env, project, user), then by id. */
export function listPresets(files: readonly PresetFile[] = []): PresetSummary[] {
  const byId = new Map<string, PresetSummary>();
  for (const p of BUILTIN) byId.set(p.id, p);
  for (const source of ["user", "project", "env"] as const) {
    const json = files.filter((f) => f.source === source && f.path.endsWith(".json")).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    for (const file of json) {
      const saved = tryParse(file);
      if (saved) byId.set(saved.id, summary(file, saved));
    }
  }
  return [...byId.values()].sort((a, b) => RANK[a.source] - RANK[b.source] || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** all_preset_ids: every preset id, for UNKNOWN_PRESET's valid values. */
export function presetIds(files: readonly PresetFile[] = []): string[] {
  return listPresets(files).map((p) => p.id);
}

function unknownPreset(name: string, files: readonly PresetFile[]): DithError {
  return new DithError("UNKNOWN_PRESET", `unknown preset '${name}'`, "Run `dith list presets --json` (or `dith preset list --json`) to inspect built-in and saved local presets.", presetIds(files));
}

/** preset_by_name: a built-in preset (case-insensitive, underscores allowed). */
export function builtinPreset(name: string): PresetSummary {
  const key = name.trim().replace(/[A-Z]/g, (c) => c.toLowerCase()).replace(/_/g, "-");
  const found = BUILTIN.find((p) => p.id === key);
  if (!found) throw unknownPreset(name, []);
  return { ...found, recipe: cloneRecipe(found.recipe) };
}

/** resolve_preset: `<key>.json` in each search directory by priority, then the built-ins. */
export function resolvePreset(name: string, files: readonly PresetFile[] = []): PresetSummary {
  const key = presetKey(name);
  for (const source of ["env", "project", "user"] as const) {
    const file = files.find((f) => f.source === source && fileName(f.path) === key + ".json");
    const saved = file && tryParse(file);
    if (saved) return summary(file, saved);
  }
  const builtin = BUILTIN.find((p) => p.id === key);
  if (!builtin) throw unknownPreset(name, files);
  return { ...builtin, recipe: cloneRecipe(builtin.recipe) };
}

/** DitherRecipe::from_preset: the recipe of a saved or built-in preset. */
export function presetRecipe(name: string, files: readonly PresetFile[] = []): ResolvedRecipe {
  return resolvePreset(name, files).recipe;
}

function titleCaseSlug(slug: string): string {
  return slug
    .split("-")
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(" ");
}

/** What `save_local_preset` needs besides the file system. */
export interface SavePresetRequest {
  slug: string;
  title?: string;
  description?: string;
  tags?: string[];
  recipe: ResolvedRecipe;
}

/**
 * save_local_preset without the file system: the normalized id, the SavedPreset and the exact file
 * text (pretty JSON and a newline). The host writes it to `<dir>/<id>.json` and handles --no-clobber.
 */
export function savedPresetFile(req: SavePresetRequest): { id: string; preset: SavedPreset; text: string } {
  const id = normalizePresetSlug(req.slug);
  const recipe = cloneRecipe(req.recipe);
  recipe.preset = id;
  if (recipe.overlay) {
    recipe.overlay.layers = [];
    if (recipe.overlay.color == null && recipe.overlay.alpha === "threshold") delete recipe.overlay;
  }
  const title = req.title?.trim();
  const description = req.description?.trim();
  const spec = recipe.palette;
  const paletteLabel = spec.mode === "builtin" || spec.mode === "file" ? spec.value : spec.mode === "colors" ? `${spec.value.length} custom colors` : `auto-${spec.value}`;
  const preset: SavedPreset = {
    id,
    name: title || titleCaseSlug(id),
    description: description || `Saved local preset (${recipe.dither.algorithm}, ${paletteLabel})`,
    tags: req.tags ?? [],
    recipe,
  };
  return { id, preset, text: presetToJson(preset) + "\n" };
}

/** A SavedPreset as `serde_json::to_string_pretty` writes it. */
export function presetToJson(preset: SavedPreset): string {
  return toJson({ id: preset.id, name: preset.name, description: preset.description, tags: preset.tags, recipe: recipeRecord(preset.recipe) }, RECIPE_FLOATS);
}

/** A PresetSummary as `list presets --json` prints it (pretty, or compact with `pretty: false`). */
export function presetSummaryRecord(p: PresetSummary): Record<string, unknown> {
  return { id: p.id, name: p.name, description: p.description, tags: p.tags, source: p.source, path: p.path, algorithm: p.algorithm, recipe: recipeRecord(p.recipe) };
}
