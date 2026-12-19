import { existsSync, readdirSync } from "node:fs";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DithError, generators, palettes, algorithms, presets, recipe, version, type AnimateOptions, type PresetInfo, type Recipe } from "diths";
import { parseRecipeJson, recipeToPlain, stripPhotoPrep } from "../../diths/src/core/recipe.ts";
import { resolvePlainRecipe } from "../../diths/src/engine.ts";
import { resolvePalette, validateRecipe } from "../../diths/src/core/pipeline.ts";
import { invalid, type Flags } from "./flags.ts";
import manifest from "./manifest.json";

const dirs = {
  env: process.env.DITH_PRESETS_DIR,
  project: join(".dith", "presets"),
  user: join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "dith", "presets"),
};

function slug(name: string) {
  const id = name.trim().toLowerCase().replace(/[ _]/g, "-");
  if (!/^[a-z0-9-]{1,64}$/.test(id)) invalid(`Invalid preset name '${name}'`);
  return id;
}

export async function availablePresets() {
  const entries = new Map<string, PresetInfo & { source: string; path?: string }>();
  for (const [source, dir] of Object.entries(dirs)) {
    if (!dir || !existsSync(dir)) continue;
    for (const file of readdirSync(dir, { withFileTypes: true })) {
      if (!file.isFile() || !file.name.endsWith(".json")) continue;
      const path = join(dir, file.name);
      try {
        const item = await Bun.file(path).json();
        if (file.name !== `${item.id}.json` || !item.recipe || entries.has(item.id)) continue;
        const resolved = await recipe({ recipe: item.recipe });
        entries.set(item.id, { ...item, source, path, recipe: resolved, algorithm: resolved.dither?.algorithm });
      } catch {
        continue;
      }
    }
  }
  for (const p of await presets()) if (!entries.has(p.id)) entries.set(p.id, { ...p, source: "builtin" });
  return [...entries.values()].sort((a, b) => a.id.localeCompare(b.id));
}

async function findPreset(name: string) {
  const list = await availablePresets();
  const id = slug(name);
  const preset = list.find(p => p.id === id);
  if (!preset) throw new DithError("UNKNOWN_PRESET", `Unknown preset '${name}'`, "Run dith list presets.", list.map(p => p.id));
  return preset;
}

export async function catalog(name: string, flags: Flags) {
  const catalogs = { algorithms, generators, palettes, presets: availablePresets, formats: () => manifest.output_formats };
  if (!Object.hasOwn(catalogs, name)) invalid(`Choose a catalog: ${Object.keys(catalogs).join(", ")}`);
  const items = await catalogs[name as keyof typeof catalogs]();
  return items.filter(item => {
    if (flags.source && flags.source !== "all" && "source" in item) {
      if (flags.source === "local" ? item.source === "builtin" : item.source !== flags.source) return false;
    }
    if (flags.category && !("category" in item && String(item.category).toLowerCase().includes(flags.category.toLowerCase()))) return false;
    if (!flags.tag) return true;
    const text = "tags" in item && Array.isArray(item.tags) ? item.tags.join(" ") : Object.values(item).join(" ");
    return text.toLowerCase().includes(flags.tag.toLowerCase());
  });
}

export async function capabilities() {
  return {
    tool: "dith", version, ...manifest,
    algorithms: await algorithms(), generators: await generators(), presets: await availablePresets(),
    palettes: await palettes(), default_recipe: await recipe(),
  };
}

async function readPalette(path: string): Promise<string[]> {
  try {
    const text = (await Bun.file(path).text()).trim();
    if (text.startsWith("[")) {
      const colors = JSON.parse(text);
      if (colors.every((s: unknown) => typeof s === "string")) return colors;
      invalid("Palette JSON must be an array of hex colors");
    }
    if (text.startsWith("GIMP Palette")) {
      return [...text.matchAll(/^[ \t]*(\d+)[ \t]+(\d+)[ \t]+(\d+)/gm)].map(match =>
        "#" + match.slice(1).map(value => Number(value).toString(16).padStart(2, "0")).join(""));
    }
    return text.split(/[\s,]+/).filter(Boolean);
  } catch (error) {
    throw new DithError("PALETTE_IO_ERROR", String(error), "Use .hex, .txt, .gpl or a JSON array of colors.");
  }
}

export async function resolveOptions(flags: Flags, options: AnimateOptions, procedural: boolean) {
  let base = flags.recipe ? parseRecipeJson(await (flags.recipe === "-" ? Bun.stdin : Bun.file(flags.recipe)).text()) : undefined;
  if (options.preset) {
    const preset = await findPreset(options.preset);
    base = resolvePlainRecipe(preset.recipe);
    if (procedural) stripPhotoPrep(base);
    delete options.preset;
  }
  if (base?.overlay) {
    if (base.overlay.layers.length) flags.overlay = [...base.overlay.layers, ...flags.overlay ?? []];
    flags.overlayAlpha ??= base.overlay.alpha;
    if (base.overlay.color) flags.overlayColor ??= "#" + Object.values(base.overlay.color).map(n => n.toString(16).padStart(2, "0")).join("");
    base.overlay.layers = [];
  }
  if (flags.paletteFile) options.colors = await readPalette(flags.paletteFile);
  else if (base?.palette.mode === "file" && !options.colors && !options.palette && !options.autoPalette) {
    options.colors = await readPalette(base.palette.value);
  }
  const exp = base?.export;
  flags.format ??= exp?.format ?? undefined;
  flags.textWidth ??= exp?.text_width ?? undefined;
  flags.viewCols ??= exp?.view_cols ?? undefined;
  flags.viewRows ??= exp?.view_rows ?? undefined;
  options.recipe = {
    ...(base ? recipeToPlain(base) : {}),
    export: { ...exp, format: flags.format ?? null, text_width: flags.textWidth ?? null, view_cols: flags.viewCols ?? null, view_rows: flags.viewRows ?? null },
  };
}

export async function write(path: string, bytes: string | Uint8Array, noClobber = false) {
  const parent = dirname(path);
  if (parent !== "." && !existsSync(parent)) await mkdir(parent, { recursive: true });
  try {
    await writeFile(path, bytes, { flag: noClobber ? "wx" : "w" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new DithError("OUTPUT_EXISTS", `Output already exists: ${path}`, "Choose another path or remove --no-clobber.");
    throw error;
  }
}

function location(name: string, flags: Flags) {
  const id = slug(name);
  const scope = flags.scope ?? flags.presetScope ?? "project";
  if (scope !== "user" && scope !== "project") invalid("Scope must be project or user");
  const source = flags.dir || (scope === "project" && dirs.env) ? "env" : scope;
  return { id, source, path: join(flags.dir ?? dirs[source]!, `${id}.json`) };
}

export async function savePreset(name: string, data: Recipe, flags: Flags) {
  const { id, source, path } = location(name, flags);
  const resolved = resolvePlainRecipe(data);
  validateRecipe(resolved);
  if (resolved.palette.mode !== "adaptive") await resolvePalette(resolved);
  resolved.preset = id;
  if (resolved.overlay) resolved.overlay.layers = [];
  const item = {
    id, name: flags.title ?? id.replace(/(^|-)(\w)/g, (_, sep, letter) => (sep ? " " : "") + letter.toUpperCase()),
    description: flags.description ?? `Saved ${resolved.dither.algorithm} preset`,
    tags: flags.tags?.split(",").map(t => t.trim()) ?? [], recipe: recipeToPlain(resolved),
  };
  await write(path, JSON.stringify(item, null, 2) + "\n", flags.noClobber);
  return { status: "ok", ...item, source, path };
}

export async function presetCommand([action, name]: string[], flags: Flags, options: AnimateOptions) {
  if (action === "list") return catalog("presets", flags);
  if (!name) invalid("Usage: dith preset list | show <name> | save <name> | delete <name>");
  if (action === "show") return findPreset(name);
  if (action === "save") {
    await resolveOptions(flags, options, false);
    return savePreset(name, await recipe(options), flags);
  }
  if (action !== "delete") invalid(`Unknown preset action: ${action}`);
  const { id, path } = location(name, flags);
  await unlink(path);
  return { status: "ok", id, deleted_path: path };
}
