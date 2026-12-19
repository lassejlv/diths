import { DithError, invalid } from "./errors.ts";
import { CHOICES, DITHER_FIELDS, GENERATE_FIELDS, type DitherOptions, type GenerateOptions } from "./generated.ts";
import type { Recipe, Rgb } from "./types.ts";
import * as engine from "./engine.ts";
import type { InflateShape } from "./core/generate/inflate.ts";

const HEX = /^#?([\da-f]{3}|[\da-f]{6}|[\da-f]{8})$/i;

/** A hex color as parsed here: `#rgb`, `#rrggbb` or `#rrggbbaa` (alpha ignored), `#` optional. */
function rgb(text: string): Rgb {
  const hex = HEX.exec(text.trim())?.[1];
  if (!hex) {
    throw new DithError("INVALID_HEX_COLOR", `invalid hex color '${text.trim()}'`, "Use hex format like #111111, #f5efe6, or shorthand #000.");
  }
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
  return { r: parseInt(full.slice(0, 2), 16), g: parseInt(full.slice(2, 4), 16), b: parseInt(full.slice(4, 6), 16) };
}

/** A hex list as `--colors` and `--stops` take it: a string split on commas, semicolons or spaces, or an array. */
function rgbList(spec: string | string[]): Rgb[] {
  const items = Array.isArray(spec) ? spec : spec.split(/[,;\s]+/).filter(Boolean);
  return items.map(rgb);
}

function set(target: Record<string, unknown>, path: string, value: unknown): void {
  const keys = path.split(".");
  const last = keys.pop() as string;
  let node = target;
  for (const key of keys) node = (node[key] ??= {}) as Record<string, unknown>;
  node[last] = value;
}

const BOOLEANS = new Set(["serpentine", "autoLevels", "grayscale", "invert", "svgSkipBg", "optimize"]);
const STRINGS = new Set(["preset", "algorithm", "palette", "colorSpace", "fit", "alphaMode", "background", "svgShape"]);
const WHOLE = new Set(["autoPalette", "patternScale", "seed", "width", "height", "maxDim", "pixelSize", "canvasWidth", "canvasHeight"]);

const isWhole = (v: unknown): boolean => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

function shown(value: unknown): string {
  if (typeof value === "string") return `'${value.length > 40 ? `${value.slice(0, 40)}…` : value}'`;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return `${typeof value} ${String(value)}`;
  return value === null ? "null" : Array.isArray(value) ? "an array" : typeof value;
}

/** Reject a value of the wrong type up front, naming the option, before it reaches the recipe. */
function checkType(name: string, value: unknown): void {
  const expect = (ok: boolean, what: string) => {
    if (!ok) throw invalid(name, `expected ${what}, got ${shown(value)}`, undefined, `Pass ${name} as ${what}.`);
  };
  if (BOOLEANS.has(name)) expect(typeof value === "boolean", "true or false");
  else if (STRINGS.has(name)) expect(typeof value === "string", "a string");
  else if (name === "colors" || name === "stops") expect(typeof value === "string" || (Array.isArray(value) && value.every((v) => typeof v === "string")), "hex colors as a string or an array of strings");
  else if (name === "patternOffset") expect(Array.isArray(value) && value.length === 2 && value.every(isWhole), "[x, y] whole numbers >= 0");
  else if (name === "recipe") expect(typeof value === "string" || (typeof value === "object" && value !== null && !Array.isArray(value)), "a recipe object or its JSON text");
  else if (WHOLE.has(name)) expect(isWhole(value), "a whole number >= 0");
  else expect(typeof value === "number" && Number.isFinite(value), "a finite number");
}

/** Reject unknown option names, which are typos more often than not, and values of the wrong type. */
function checkNames(options: object, known: readonly string[]): void {
  for (const [key, value] of Object.entries(options)) {
    if (!known.includes(key)) {
      throw invalid(key, "unknown option", known, `Options are camelCase names (pixelSize, maxDim, ...). Valid: ${known.join(", ")}.`);
    }
    if (value !== undefined) checkType(key, value);
  }
}

/** Option names by the engine's kebab-case field names, so errors name what the caller passed. */
const CAMEL = new Map(
  [...Object.keys(DITHER_FIELDS), ...Object.keys(GENERATE_FIELDS)].map((name) => [name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`), name]),
);

/** An engine error with its field named as the option (`pixel-size` becomes `pixelSize`). */
export function apiError(err: DithError): DithError {
  const match = /^invalid argument '([a-z\d-]+)'/.exec(err.message);
  const name = match && CAMEL.get(match[1]);
  if (!match || !name || name === match[1]) return err;
  return new DithError(err.code, err.message.replace(match[0], `invalid argument '${name}'`), err.suggestion, err.validValues, { cause: err.cause });
}

/**
 * The full recipe for `options`, layered in a fixed order: `recipe`, then `preset` (which replaces it),
 * then every other option. `procedural` drops a preset's photo preparation, as `generate()` needs.
 */
export function buildRecipe(options: DitherOptions, procedural: boolean): Recipe {
  let recipe = engine.recipe(options.recipe ?? {});
  if (options.preset !== undefined) recipe = engine.preset(options.preset as string, procedural);
  const { colors, autoPalette, palette } = options;
  if (colors !== undefined) recipe.palette = { mode: "colors", value: rgbList(colors) };
  else if (autoPalette !== undefined) recipe.palette = { mode: "adaptive", value: autoPalette };
  else if (palette !== undefined) recipe.palette = { mode: "builtin", value: palette };
  for (const [name, value] of Object.entries(options)) {
    const path = DITHER_FIELDS[name];
    if (value === undefined || !path || path === "palette") continue;
    const choices = CHOICES[name];
    if (choices && !choices.includes(value as string)) throw invalid(name, `'${String(value)}' is not one of the choices`, choices);
    set(recipe as Record<string, unknown>, path, name === "background" ? rgb(value as string) : value);
  }
  return recipe;
}

/** Split `generate()` options into the recipe and the generator options. */
export function buildGenerate(pattern: string, { shape, ...options }: GenerateOptions & { shape?: InflateShape }): { recipe: Recipe; source: Record<string, unknown> } {
  checkNames(options, [...Object.keys(DITHER_FIELDS), ...Object.keys(GENERATE_FIELDS)]);
  const ditherOptions: Record<string, unknown> = {};
  const source: Record<string, unknown> = { pattern, shape, stops: rgbList("#0a0a0d,#f7f7f9") };
  for (const [name, value] of Object.entries(options)) {
    if (value === undefined) continue;
    const field = GENERATE_FIELDS[name];
    if (!field) ditherOptions[name] = value;
    else set(source, field, name === "stops" ? rgbList(value as string | string[]) : value);
  }
  for (const [size, canvas] of [["width", "canvasWidth"], ["height", "canvasHeight"]] as const) {
    if (options[size] !== undefined && options[canvas] !== undefined) {
      throw invalid(size, `${size} and ${canvas} both set the canvas size in generate()`, undefined, `Pass only ${canvas}.`);
    }
  }
  const recipe = buildRecipe(ditherOptions as DitherOptions, true);
  const pre = recipe.preprocess ?? {};
  source.width = pre.width ?? source.width ?? 640;
  source.height = pre.height ?? source.height ?? 480;
  source.seed = recipe.dither?.seed;
  pre.width = null;
  pre.height = null;
  return { recipe, source };
}

/** Check `dither()` option names. */
export function checkDitherOptions(options: DitherOptions): void {
  checkNames(options, Object.keys(DITHER_FIELDS));
}
