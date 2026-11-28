/**
 * The preset store on disk (preset.rs search_preset_dirs and target_preset_dir): `$DITH_PRESETS_DIR`,
 * then `.dith/presets/` in the working directory, then `$XDG_CONFIG_HOME/dith/presets` or
 * `~/.config/dith/presets`. The core parses and resolves presets; this module finds the files.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { DithError, savedPresetFile, type PresetFile, type PresetSource, type ResolvedRecipe, type SavedPreset } from "diths/core";
import { ioMessage } from "./io.ts";

export const PRESETS_DIR_ENV = "DITH_PRESETS_DIR";

/** Rust's `Path::join` (no normalization), so paths print exactly as dith printed them. */
export function joinPath(dir: string, name: string): string {
  return dir === "" ? name : dir.endsWith("/") ? dir + name : dir + "/" + name;
}

/** `.dith/presets`, relative to the working directory. */
export const PROJECT_PRESETS_DIR = ".dith/presets";

/** The user-global preset directory, or undefined when neither XDG_CONFIG_HOME, HOME nor APPDATA is set. */
export function userPresetsDir(): string | undefined {
  const { XDG_CONFIG_HOME: xdg, HOME: home, APPDATA: appdata } = process.env;
  if (xdg) return joinPath(joinPath(xdg, "dith"), "presets");
  if (home) return joinPath(joinPath(joinPath(home, ".config"), "dith"), "presets");
  if (appdata) return joinPath(joinPath(appdata, "dith"), "presets");
  return undefined;
}

/** Search directories, highest priority first. */
export function presetDirs(): { source: PresetFile["source"]; dir: string }[] {
  const dirs: { source: PresetFile["source"]; dir: string }[] = [];
  const env = process.env[PRESETS_DIR_ENV];
  if (env) dirs.push({ source: "env", dir: env });
  dirs.push({ source: "project", dir: PROJECT_PRESETS_DIR });
  const user = userPresetsDir();
  if (user) dirs.push({ source: "user", dir: user });
  return dirs;
}

/** Every readable `*.json` file in the search directories, in priority order and name order. */
export function presetFiles(): PresetFile[] {
  const files: PresetFile[] = [];
  for (const { source, dir } of presetDirs()) {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names.filter((n) => n.endsWith(".json")).sort()) {
      const path = joinPath(dir, name);
      try {
        files.push({ source, path, text: readFileSync(path, "utf8") });
      } catch {
        // Unreadable files are skipped, as list_all_presets skips them.
      }
    }
  }
  return files;
}

export type PresetScope = "project" | "user";

const STORE_SUGGESTION = "Check directory permissions or pass --dir <PATH> / --scope project.";

/** PresetStoreError::Io: "failed to read/write preset '<path>': <io error>". */
export function presetIoError(path: string, err: unknown): DithError {
  return new DithError("PRESET_IO_ERROR", `failed to read/write preset '${path}': ${ioMessage(err)}`, STORE_SUGGESTION);
}

/** target_preset_dir: `--dir`, else $DITH_PRESETS_DIR for the project scope, else the scope's directory. */
export function targetPresetDir(scope: PresetScope, customDir?: string): string {
  if (customDir !== undefined) return customDir;
  const env = process.env[PRESETS_DIR_ENV];
  if (env && scope === "project") return env;
  if (scope === "project") return PROJECT_PRESETS_DIR;
  const user = userPresetsDir();
  if (user === undefined)
    throw new DithError("NO_USER_CONFIG_DIR", "cannot determine user config directory (set XDG_CONFIG_HOME or HOME)", STORE_SUGGESTION);
  return user;
}

export interface SavePresetOptions {
  slug: string;
  title?: string;
  description?: string;
  tags?: string[];
  recipe: ResolvedRecipe;
  scope: PresetScope;
  /** `--dir`: save here instead of the scope's directory. */
  dir?: string;
  /** `--no-clobber`: refuse to replace an existing preset (PRESET_ALREADY_EXISTS). */
  noClobber?: boolean;
}

/** save_local_preset: write `<dir>/<id>.json` and say where it went. */
export function saveLocalPreset(o: SavePresetOptions): { preset: SavedPreset; path: string; source: PresetSource } {
  const { id, preset, text } = savedPresetFile({
    slug: o.slug,
    title: o.title,
    description: o.description,
    tags: o.tags ?? [],
    recipe: o.recipe,
  });
  const dir = targetPresetDir(o.scope, o.dir);
  const path = joinPath(dir, id + ".json");
  if (o.noClobber && existsSync(path)) {
    throw new DithError(
      "PRESET_ALREADY_EXISTS",
      `local preset '${id}' already exists at '${path}' (omit --no-clobber to replace it)`,
      "Omit --no-clobber to update the existing local preset, or choose a new name.",
    );
  }
  try {
    mkdirSync(dir, { recursive: true });
  } catch (err) {
    throw presetIoError(dir, err);
  }
  try {
    writeFileSync(path, text);
  } catch (err) {
    throw presetIoError(path, err);
  }
  const source: PresetSource =
    o.dir !== undefined || (o.scope === "project" && process.env[PRESETS_DIR_ENV] !== undefined) ? "env" : o.scope;
  return { preset, path, source };
}
