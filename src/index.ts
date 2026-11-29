/**
 * diths: deterministic dithering for browsers, Node, Bun, Deno and Workers, in pure TypeScript.
 *
 * ```ts
 * import { dither } from "diths";
 * const out = await dither(imageOrBytesOrUrl, { preset: "manga" });
 * out.toPNG(); // the same bytes on every runtime
 * ```
 *
 * @module
 */

import * as engine from "./engine.ts";
import { invalid, toDithError } from "./errors.ts";
import { GENERATORS, type DitherOptions, type GenerateOptions, type Generator, type Preset } from "./generated.ts";
import { toPixels } from "./input.ts";
import { apiError, buildGenerate, buildRecipe, checkDitherOptions } from "./options.ts";
import { DitherResult } from "./result.ts";
import type { AlgorithmInfo, DithInfo, GeneratorInfo, Input, PaletteInfo, PresetInfo, Recipe } from "./types.ts";

export { DithError, type DithErrorCode } from "./errors.ts";
export { DitherResult, type Format, type SvgOptions } from "./result.ts";
export { connectWorker, serveWorker, type DithWorker } from "./worker.ts";
export type { DrawOptions, DrawTarget } from "./core/render/canvas.ts";
export type {
  Algorithm,
  AlphaMode,
  ColorSpace,
  DitherOptions,
  Fit,
  GenerateOptions,
  Generator,
  Palette,
  Preset,
  SvgShape,
} from "./generated.ts";
export type * from "./types.ts";

/** Run an engine call, rethrowing anything it throws as a DithError. */
function call<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    throw apiError(toDithError(err));
  }
}

/**
 * Dither an image. `input` is pixels (`ImageData`, `{ data, width, height }`), encoded bytes
 * (`Uint8Array`, `ArrayBuffer`, `Blob`, `File`, `Response`), a URL or file path, or a browser
 * image source. `options` is an options object, or just a preset name.
 *
 * ```ts
 * const out = await dither(file, { preset: "risograph", maxDim: 960 });
 * const one = await dither(file, "mac-classic");
 * const own = await dither(file, { algorithm: "atkinson", colors: ["#0f172a", "#f5efe6"] });
 * ```
 *
 * The same input and options give the same pixels in every runtime.
 * @throws {DithError} for unreadable input, unknown options or out-of-range values.
 */
export async function dither(input: Input, options: DitherOptions | Preset = {}): Promise<DitherResult> {
  const opts: DitherOptions = typeof options === "string" ? { preset: options } : (options ?? {});
  checkDitherOptions(opts);
  const recipe = call(() => buildRecipe(opts, false));
  const pixels = await toPixels(input);
  return new DitherResult(
    call(() => engine.dither(pixels.data, pixels.width, pixels.height, recipe)),
    recipe,
  );
}

/**
 * Draw a procedural image and dither it, gradients, spheres, meshes,
 * noise and more, with no input image. Presets drop their photo preparation here.
 *
 * ```ts
 * const orb = await generate("sphere", { preset: "risograph", canvasWidth: 800, canvasHeight: 600 });
 * ```
 * @throws {DithError} for an unknown generator, unknown options or out-of-range values.
 */
export async function generate(kind: Generator, options: GenerateOptions = {}): Promise<DitherResult> {
  if (!GENERATORS.includes(kind)) throw invalid("pattern", "unknown generator '" + String(kind) + "'", GENERATORS);
  const { recipe, source } = call(() => buildGenerate(kind, options ?? {}));
  try {
    return new DitherResult(await engine.generate(source, recipe), recipe);
  } catch (err) {
    throw apiError(toDithError(err));
  }
}

/**
 * The complete recipe `options` resolve to, without rendering anything.
 * Save it as JSON and pass it back as `{ recipe }` to replay the look.
 */
export async function recipe(options: DitherOptions | Preset = {}): Promise<Recipe> {
  const opts: DitherOptions = typeof options === "string" ? { preset: options } : (options ?? {});
  checkDitherOptions(opts);
  return call(() => buildRecipe(opts, false));
}

/** Built-in presets, each with its description, tags and full recipe. */
export async function presets(): Promise<PresetInfo[]> {
  return engine.presets() as PresetInfo[];
}

/** Built-in palettes with their hex colors. */
export async function palettes(): Promise<PaletteInfo[]> {
  return engine.palettes() as PaletteInfo[];
}

/** Dither algorithms, with what each suits. */
export async function algorithms(): Promise<AlgorithmInfo[]> {
  return engine.algorithms() as AlgorithmInfo[];
}

/** Procedural generators for `generate()`. */
export async function generators(): Promise<GeneratorInfo[]> {
  return engine.generators() as GeneratorInfo[];
}

/**
 * What the engine can do: `{ version, formats, decoders }`. Nothing needs loading any more; this is
 * kept so code written for diths 0.8 (`await init()`, `init({ decoders: true })`) keeps working, and
 * its options are ignored.
 * @deprecated Not needed: diths is pure TypeScript and ready on import.
 */
export async function init(_options?: unknown): Promise<DithInfo> {
  return engine.info();
}
