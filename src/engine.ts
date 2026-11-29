/**
 * The engine behind the public API: the pure-TypeScript core in ./core, with the call shapes the
 * API layer uses (recipes and results as plain JSON-like objects). Every runtime runs the same code
 * and gets the same pixels and bytes.
 */

import { ALGORITHMS, GENERATORS, PALETTE_CATALOG, PRESETS } from "./core/catalog.ts";
import { decodeImage, encodeImage, sniffImageFormat, type OutputFormatId } from "./core/codecs/index.ts";
import { builtinPreset } from "./core/preset.ts";
import type { GenerateOptions, Pattern } from "./core/generate/index.ts";
import { f32 } from "./core/math/f32.ts";
import { runPipeline, type PipelineOutput } from "./core/pipeline.ts";
import { DEFAULT_RECIPE } from "./core/catalog.ts";
import { parseRecipeJson, recipeToPlain, resolveRecipe, stripPhotoPrep } from "./core/recipe.ts";
import type { Image, ResolvedRecipe } from "./core/types.ts";
import { DithError, invalid } from "./errors.ts";
import type { ColorUsage, DithInfo, Recipe, Rgb } from "./types.ts";
import { GENERATORS as PATTERNS } from "./generated.ts";
import { VERSION } from "./version.ts";

/** Formats result.encode() writes. */
const FORMATS: readonly string[] = ["png", "svg", "gif", "webp", "jpeg", "bmp", "tiff"];
/** Encoded formats the engine decodes itself. */
const DECODERS: readonly string[] = ["png", "jpeg", "gif", "webp", "bmp", "tiff"];
/** Largest generated canvas a side. */
const MAX_CANVAS = 16_384;

/** A rendered result as the API layer consumes it. */
export interface Rendered {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  palette: string[];
  histogram: ColorUsage[];
  source: { width: number; height: number };
  working: { width: number; height: number };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Deep-merge patch over base: objects merge key by key, anything else replaces. */
function merge(base: unknown, patch: unknown): unknown {
  if (!isPlainObject(base) || !isPlainObject(patch)) return patch;
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) out[key] = key in out ? merge(out[key], value) : value;
  return out;
}

/** The default recipe as plain JSON-like data. */
function defaults(): Record<string, unknown> {
  return recipeToPlain(resolveRecipe(DEFAULT_RECIPE as Partial<ResolvedRecipe>));
}

/** JSON text of a recipe object, rejecting values JSON cannot hold (bigint, NaN, Infinity) by field name. */
function recipeJson(value: unknown): string {
  return JSON.stringify(value, (key, v: unknown) => {
    if (typeof v === "bigint" || (typeof v === "number" && !Number.isFinite(v))) {
      throw new DithError("INVALID_RECIPE_JSON", `recipe field '${key}' is ${typeof v === "bigint" ? `the bigint ${v}` : String(v)}, not a finite number`, "Use plain finite numbers in a recipe, as result.recipe gives them.");
    }
    return v;
  });
}

/** Recipe fields that are a number or null and have no default to compare with. */
const NULLABLE_NUMBERS = new Set(["width", "height", "max_dim", "scale", "text_width", "view_cols", "view_rows", "ink_below", "paper_above", "ink_lines"]);

function shown(value: unknown): string {
  if (typeof value === "string") return `'${value.length > 40 ? `${value.slice(0, 40)}…` : value}'`;
  if (value === null || Array.isArray(value)) return value === null ? "null" : "an array";
  return typeof value === "object" ? "an object" : `${typeof value} ${String(value)}`;
}

/**
 * Check a recipe object's field types against the defaults, so a wrong type names its field
 * (`dither.algorithm`) instead of failing in the JSON parser with a line and column. Values are
 * left to the parser, as are `palette` (whose `value` depends on `mode`) and unknown fields.
 */
function checkRecipe(partial: unknown, base: unknown, path = ""): void {
  const bad = (field: string, expected: string, value: unknown): never => {
    throw new DithError("INVALID_RECIPE_JSON", `recipe field '${field}' should be ${expected}, got ${shown(value)}`, "Pass a recipe as result.recipe gives it; recipe() shows a complete one.");
  };
  if (!isPlainObject(partial)) {
    if (path === "" && partial !== undefined && partial !== null) bad("recipe", "an object", partial);
    return;
  }
  for (const [key, value] of Object.entries(partial)) {
    const field = path ? `${path}.${key}` : key;
    const expected = isPlainObject(base) ? base[key] : undefined;
    if (value === undefined || field === "palette") continue;
    if (expected === undefined || expected === null) {
      if (NULLABLE_NUMBERS.has(key) && value !== null && typeof value !== "number") bad(field, "a number or null", value);
    } else if (isPlainObject(expected)) {
      if (!isPlainObject(value)) bad(field, "an object", value);
      checkRecipe(value, expected, field);
    } else if (Array.isArray(expected)) {
      if (!Array.isArray(value)) bad(field, "an array", value);
    } else if (typeof value !== typeof expected) {
      bad(field, typeof expected === "boolean" ? "true or false" : `a ${typeof expected}`, value);
    }
  }
}

/** A complete recipe from a partial one: missing fields, nested ones included, take the defaults. */
function resolve(partial: unknown): ResolvedRecipe {
  const base = defaults();
  checkRecipe(partial, base);
  return parseRecipeJson(recipeJson(merge(base, partial ?? {})));
}

/** The recipe of a built-in preset; procedural drops photo preparation, as `generate()` needs. */
export function preset(name: string, procedural = false): Recipe {
  const recipe = builtinPreset(name.trim().toLowerCase().replaceAll(" ", "-")).recipe;
  if (procedural) stripPhotoPrep(recipe);
  return recipeToPlain(recipe) as Recipe;
}

/**
 * A recipe argument resolved to the complete recipe: a preset
 * name, recipe JSON text, or a (partial) recipe object.
 */
export function recipe(spec: Recipe | string | undefined): Recipe {
  if (typeof spec === "string") {
    const text = spec.trim();
    if (!text.startsWith("{")) return preset(text);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return recipeToPlain(parseRecipeJson(text)) as Recipe;
    }
    return recipeToPlain(resolve(parsed)) as Recipe;
  }
  return recipeToPlain(resolve(spec)) as Recipe;
}

function asImage(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): Image {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw invalid("input", `pixels need a whole-number width and height of at least 1, got ${width}x${height}`);
  }
  const expected = width * height * 4;
  if (rgba.length !== expected) {
    throw invalid("input", `pixel data has ${rgba.length} bytes, but ${width}x${height} RGBA needs ${expected} (width x height x 4)`);
  }
  return { width, height, data: new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength) };
}

function rendered(out: PipelineOutput): Rendered {
  return {
    rgba: new Uint8ClampedArray(out.image.data.buffer, out.image.data.byteOffset, out.image.data.byteLength),
    width: out.image.width,
    height: out.image.height,
    palette: out.palette.hexColors(),
    histogram: out.histogram,
    source: { width: out.sourceWidth, height: out.sourceHeight },
    working: { width: out.workingWidth, height: out.workingHeight },
  };
}

/** Run the dith pipeline (preprocess, palette, dither, finalize) on RGBA pixels with a complete recipe. */
export function dither(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number, plain: Recipe): Rendered {
  const img = asImage(rgba, width, height);
  return rendered(runPipeline({ ...img, data: img.data.slice() }, resolve(plain)));
}

/** Generator options as the API layer builds them (the generator's source fields, snake_case). */
type GenerateSource = Record<string, unknown>;

/** Draw a procedural source as `generate()` does, then dither it with a complete recipe. The generators load on first use. */
export async function generate(source: GenerateSource, plain: Recipe): Promise<Rendered> {
  const pattern = source.pattern as string;
  if (!(PATTERNS as readonly string[]).includes(pattern)) throw invalid("pattern", "unknown generator '" + pattern + "'", PATTERNS);
  const width = (source.width as number | undefined) ?? 640;
  const height = (source.height as number | undefined) ?? 480;
  for (const [field, value] of [
    ["canvasWidth", width],
    ["canvasHeight", height],
  ] as const) {
    if (!(Number.isInteger(value) && value >= 1 && value <= MAX_CANVAS)) throw invalid(field, "must be in 1..=" + MAX_CANVAS + " (got " + value + ")");
  }
  const inflate = (source.inflate ?? {}) as Record<string, number | undefined>;
  const [{ generatePattern }, { inflateParams }] = await Promise.all([import("./core/generate/index.ts"), import("./core/generate/command.ts")]);
  const options: GenerateOptions = {
    pattern: pattern as Pattern,
    width,
    height,
    angle: f32((source.angle as number | undefined) ?? 135),
    frequency: f32((source.frequency as number | undefined) ?? 1),
    stops: source.stops as Rgb[],
    seed: (source.seed as number | bigint | undefined) ?? 42,
    phase: f32((source.phase as number | undefined) ?? 0),
    motion_amplitude: f32((source.motion_amplitude as number | undefined) ?? 1),
    inflate: inflateParams({
      depth: inflate.depth,
      specular: inflate.specular,
      rim: inflate.rim,
      ambient: inflate.ambient,
      blend: inflate.blend,
      groundShadow: inflate.ground_shadow,
    }),
  };
  return rendered(runPipeline(generatePattern(options), resolve(plain)));
}

/** Encode RGBA pixels as file bytes, the same bytes on every runtime. */
export function encode(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number, format: string, exportOptions: Recipe["export"] = {}): Uint8Array {
  if (!FORMATS.includes(format)) throw invalid("format", "'" + format + "' is not an output format of diths", FORMATS);
  const options = resolve({ export: exportOptions }).export;
  return encodeImage(asImage(rgba, width, height), format as OutputFormatId, options);
}

/** Whether bytes are in a format the engine decodes. */
export function decodes(bytes: Uint8Array): boolean {
  return sniffImageFormat(bytes) !== null;
}

/** Decode PNG, JPEG, GIF (first frame), WebP, BMP or TIFF bytes to RGBA, identically on every runtime. */
export async function decode(bytes: Uint8Array): Promise<{ rgba: Uint8ClampedArray; width: number; height: number }> {
  if (!decodes(bytes)) {
    throw new DithError("INVALID_ARGUMENT", "invalid argument 'input': the bytes are not a PNG, JPEG, GIF, WebP, BMP or TIFF image", "Pass PNG, JPEG, GIF, WebP, BMP or TIFF bytes, or decode the image yourself and pass RGBA pixels.", [...DECODERS]);
  }
  const img = await decodeImage(bytes);
  return { rgba: new Uint8ClampedArray(img.data.buffer, img.data.byteOffset, img.data.byteLength), width: img.width, height: img.height };
}

/** Built-in presets, each with its full recipe. */
export function presets(): unknown[] {
  return PRESETS.map(({ id, name, description, tags, algorithm, recipe: r }) => structuredClone({ id, name, description, tags, algorithm, recipe: r }));
}

/** Built-in palettes with their colors. */
export function palettes(): unknown[] {
  return structuredClone(PALETTE_CATALOG) as unknown[];
}

/** Dither algorithms. */
export function algorithms(): unknown[] {
  return structuredClone(ALGORITHMS) as unknown[];
}

/** Procedural generators. */
export function generators(): unknown[] {
  return structuredClone(GENERATORS) as unknown[];
}

/** What the engine can do. */
export function info(): DithInfo {
  return { version: VERSION, formats: [...FORMATS], decoders: [...DECODERS] };
}
