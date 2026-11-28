/** `dith preset` (crates/dith-cli/src/commands/preset.rs): save, list, show and delete local presets. */

import { existsSync, readFileSync, unlinkSync } from "node:fs";
import {
  DithError,
  listPresets,
  normalizePresetSlug,
  presetSummaryRecord,
  RECIPE_FLOATS,
  recipeRecord,
  recipeToJson,
  resolvePalette,
  resolvePreset,
  toJson,
  type PresetSummary,
  type ResolvedRecipe,
} from "diths/core";
import type { Matches } from "../args/parse.ts";
import { resolveFlags } from "../flags.ts";
import { ioMessage, writeOut } from "../io.ts";
import { joinPath, presetFiles, presetIoError, saveLocalPreset, targetPresetDir, type PresetScope } from "../store.ts";

const PALETTE_FILE_SUGGESTION =
  "Supported palette files are .hex/.txt (hex colors), .gpl (GIMP Palette), and .json (array of hex strings).";

const asciiLower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

/** Rust's `{:<width}`: pad with spaces to `width` characters. */
const padEnd = (s: string, width: number) => s + " ".repeat(Math.max(0, width - Array.from(s).length));

/** DitherRecipe::validate_static_palette: a built-in, custom or file palette must load. */
function validateStaticPalette(recipe: ResolvedRecipe): void {
  const spec = recipe.palette;
  if (spec.mode === "adaptive") return;
  let paletteFile: string | undefined;
  if (spec.mode === "file") {
    try {
      paletteFile = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(spec.value));
    } catch (err) {
      const reason = err instanceof TypeError ? "stream did not contain valid UTF-8" : ioMessage(err);
      throw new DithError("PALETTE_IO_ERROR", `failed to read palette file '${spec.value}': ${reason}`, PALETTE_FILE_SUGGESTION);
    }
  }
  resolvePalette(recipe, undefined, { paletteFile });
}

function save(m: Matches): void {
  const recipe = resolveFlags(m, { allowStdinRecipe: true });
  validateStaticPalette(recipe);
  const { preset, path, source } = saveLocalPreset({
    slug: m.get<string>("name")!,
    title: m.get<string>("title"),
    description: m.get<string>("description"),
    tags: m.all<string>("tags"),
    recipe,
    scope: m.get<PresetScope>("scope")!,
    dir: m.get<string>("dir"),
    noClobber: m.flag("no_clobber"),
  });
  if (m.json) {
    const report = {
      status: "ok",
      id: preset.id,
      name: preset.name,
      description: preset.description,
      tags: preset.tags,
      source,
      path,
      recipe: recipeRecord(preset.recipe),
    };
    writeOut(toJson(report, RECIPE_FLOATS) + "\n");
    return;
  }
  writeOut(
    `Saved local preset '${preset.id}' [${source}] -> ${path}\nUse it anywhere with: dith apply <input> -o <out> --preset ${preset.id}\n`,
  );
}

const SOURCE_FILTERS: Record<string, (p: PresetSummary) => boolean> = {
  all: () => true,
  local: (p) => p.source !== "builtin",
  project: (p) => p.source === "project" || p.source === "env",
  user: (p) => p.source === "user",
  builtin: (p) => p.source === "builtin",
};

function list(m: Matches): void {
  const tag = m.get<string>("tag");
  const tagFilter = tag === undefined ? undefined : asciiLower(tag);
  const items = listPresets(presetFiles())
    .filter(SOURCE_FILTERS[m.get<string>("source")!])
    .filter((p) => tagFilter === undefined || p.tags.some((t) => asciiLower(t).includes(tagFilter)));
  if (m.json) {
    writeOut(toJson(items.map(presetSummaryRecord), RECIPE_FLOATS) + "\n");
    return;
  }
  if (!items.length) {
    writeOut("No presets matched.\n");
    return;
  }
  const line = (p: PresetSummary) =>
    `${padEnd(p.id, 18)} [${padEnd(p.source, 7)}] [algo: ${padEnd(p.algorithm, 16)}]  ${p.description} (${p.path ?? "built-in"})\n`;
  writeOut(items.map(line).join(""));
}

function show(m: Matches): void {
  const resolved = resolvePreset(m.get<string>("name")!, presetFiles());
  if (m.json) {
    writeOut(toJson(presetSummaryRecord(resolved), RECIPE_FLOATS) + "\n");
    return;
  }
  let text = `Preset: ${resolved.id} (${resolved.name}) [${resolved.source}]\n`;
  if (resolved.path !== undefined) text += `Path:   ${resolved.path}\n`;
  text += `Desc:   ${resolved.description}\n`;
  if (resolved.tags.length) text += `Tags:   ${resolved.tags.join(", ")}\n`;
  writeOut(`${text}\n${recipeToJson(resolved.recipe)}\n`);
}

/** delete_local_preset: remove `<dir>/<id>.json` from the scope's (or --dir's) directory. */
function remove(m: Matches): void {
  const id = normalizePresetSlug(m.get<string>("name")!);
  const dir = targetPresetDir(m.get<PresetScope>("scope")!, m.get<string>("dir"));
  const path = joinPath(dir, id + ".json");
  if (!existsSync(path)) {
    throw new DithError(
      "PRESET_NOT_FOUND",
      `local preset '${id}' not found in ${dir}`,
      "Run `dith preset list --json` to see saved presets and their scope (project vs user).",
    );
  }
  try {
    unlinkSync(path);
  } catch (err) {
    throw presetIoError(path, err);
  }
  if (m.json) writeOut(toJson({ status: "ok", id, deleted_path: path }) + "\n");
  else writeOut(`Deleted local preset '${id}' (${path})\n`);
}

const ACTIONS: Record<string, (m: Matches) => void> = { save, list, show, delete: remove };

export function handlePreset(m: Matches): void {
  ACTIONS[m.path[1]](m);
}
