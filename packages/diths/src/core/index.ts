/**
 * The pure-TypeScript dith engine, ported from crates/dith-core v0.8.1 behind the oracle in
 * packages/diths/oracle/. Internal until the switch: the public API in src/index.ts still runs the
 * WebAssembly build. Layout, ownership and conventions: packages/diths/CONTRIBUTING-PORT.md.
 */

export { ALGORITHMS, DEFAULT_RECIPE, GENERATORS, OUTPUT_FORMATS, PALETTE_CATALOG, PARAMETER_RANGES, PRESETS } from "./catalog.ts";
export { decodePng, encodePng, isPng } from "./codecs/png.ts";
export { linearToOklab, oklabToLinear, parseHex, SRGB_TO_LINEAR, srgbF32ToLinear, linearToSrgbF32, linearToSrgbU8, toHex } from "./color.ts";
export { ditherImage } from "./dither/index.ts";
export { NOT_PORTED, notPorted } from "./errors.ts";
export { drawTo, type DrawOptions, type DrawTarget } from "./render/canvas.ts";
export * as detmath from "./math/detmath.ts";
export { extractAdaptivePalette, extractAdaptivePaletteFromFrames } from "./palette/adaptive.ts";
export { Palette } from "./palette/palette.ts";
export { colorHistogram, resolvePalette, runPipeline, validateRecipe, type PipelineAssets, type PipelineOutput } from "./pipeline.ts";
export { finalizeImage, planDimensions, prepare } from "./preprocess/index.ts";
export { resolveRecipe } from "./recipe.ts";
export { newImage, type Frame, type Image, type PaletteSpec, type ResolvedRecipe } from "./types.ts";
