/**
 * diths: deterministic dithering for browsers, Node, Bun, Deno and Workers, in pure TypeScript.
 *
 * ```ts
 * import { dither } from "diths";
 * const out = await dither(imageOrBytesOrUrl, { preset: "manga" });
 * await out.toPNG(); // the same bytes on every runtime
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
import type { AlgorithmInfo, GeneratorInfo, Input, PaletteInfo, PresetInfo, Recipe } from "./types.ts";

export { DithError, type DithErrorCode } from "./errors.ts";
export { DitherResult, type Format, type SvgOptions } from "./result.ts";
export {
  animate,
  AnimateResult,
  type AnimatedFrame,
  type AnimateOptions,
  type AnimateOutputFormat,
  type AnimateSource,
  type Easing,
  type FloatRange,
  type FrameInput,
  type ScreenDrift,
  type SweepMode,
  type TemporalMode,
  type U32Range,
} from "./animate.ts";
export { compare, CompareResult, type CompareOptions, type CompareTileResult } from "./compare.ts";
export { diff, DiffResult, type DiffBbox, type DiffOptions } from "./diff.ts";
export { inspect, type DitherRecommendation, type ImageInspection, type InspectOptions } from "./inspect.ts";
export { connectWorker, serveWorker, type DithWorker } from "./worker.ts";
/** The diths version, as in package.json. */
export { VERSION as version } from "./version.ts";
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
  try {
    return new DitherResult(await engine.dither(pixels.data, pixels.width, pixels.height, recipe), recipe);
  } catch (err) {
    throw apiError(toDithError(err));
  }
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
  return (await engine.presets()) as PresetInfo[];
}

/** Built-in palettes with their hex colors. */
export async function palettes(): Promise<PaletteInfo[]> {
  return (await engine.palettes()) as PaletteInfo[];
}

/** Dither algorithms, with what each suits. */
export async function algorithms(): Promise<AlgorithmInfo[]> {
  return (await engine.algorithms()) as AlgorithmInfo[];
}

/** Procedural generators for `generate()`. */
export async function generators(): Promise<GeneratorInfo[]> {
  return (await engine.generators()) as GeneratorInfo[];
}
