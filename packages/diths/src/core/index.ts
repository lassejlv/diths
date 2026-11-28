/**
 * The pure-TypeScript dith engine, ported from crates/dith-core v0.8.1 behind the oracle in
 * packages/diths/oracle/. The public API in src/index.ts runs on it through src/engine.ts.
 * Layout, ownership and conventions: packages/diths/CONTRIBUTING-PORT.md.
 */

export { ALGORITHMS, DEFAULT_RECIPE, GENERATORS, OUTPUT_FORMATS, PALETTE_CATALOG, PARAMETER_RANGES, PRESETS } from "./catalog.ts";
export { decodePng, encodePng, isPng } from "./codecs/png.ts";
export { decodeImage, encodeImage, isTextFormat, sniffImageFormat, type ExportOptions, type ImageFormatId, type OutputFormatId } from "./codecs/index.ts";
export { kittyClearSequence, renderKitty, type KittyOptions } from "./codecs/kitty.ts";
export { renderAscii, renderBraille } from "./codecs/text.ts";
export { decodedColorType, inspectImage, inspectPixels, INSPECTION_FLOATS, type DitherRecommendation, type ImageInspection } from "./inspect.ts";
export { linearToOklab, oklabToLinear, parseHex, SRGB_TO_LINEAR, srgbF32ToLinear, linearToSrgbF32, linearToSrgbU8, toHex } from "./color.ts";
export { ditherImage } from "./dither/index.ts";
export { DithError, invalidAsset, NOT_PORTED, notPorted } from "./errors.ts";
export { drawTo, type DrawOptions, type DrawTarget } from "./render/canvas.ts";
export * as detmath from "./math/detmath.ts";
export { extractAdaptivePalette, extractAdaptivePaletteFromFrames } from "./palette/adaptive.ts";
export { Palette } from "./palette/palette.ts";
export { ditherImageParallel, prepareParallel, runBand, serve, WorkerPool, type BandJob, type BandResult, type BandTask, type BandWork, type PoolOptions, type WorkerPort, type WorkerScope } from "./parallel/index.ts";
export { colorHistogram, resolvePalette, runPipeline, runPipelineParallel, validateRecipe, type PipelineAssets, type PipelineOutput } from "./pipeline.ts";
export { finalizeImage, planDimensions, prepare } from "./preprocess/index.ts";
export { applyInkOptions, applyOverlayOptions, hexPalette, parseHexList, resolveRecipeOptions, type RecipeOptions, type ResolveOptions } from "./flags.ts";
export { generatePattern, PATTERNS, type GenerateOptions, type Pattern } from "./generate/index.ts";
export { inflateParams, renderGenerate, resolveGenerate, type GenerateCommandOptions } from "./generate/command.ts";
export { defaultDisc, inflateTones, loadInflateShape, shapeFromImages, type InflateShape, type ShapeChannel } from "./generate/inflate.ts";
export { compareSource, composeContactSheet, renderCompare, resolveCompare, variantFileName, type CompareOptions, type CompareTile, type CompareVariant } from "./compare.ts";
export { changedMask, countChangedPixels, diffFrames, diffFromMask, diffImages, highlightChanges, type FrameDiff, type FramesDiff, type ImageDiff, type PixelRect } from "./diff.ts";
export { applyOverlays, compositeOverlay, overlayAtSize } from "./overlay.ts";
export * from "./animate/index.ts";
export { displayF32, displayF64, f32ToJsonNumber, jsonF32, jsonF64 } from "./math/f32.ts";
export { builtinPreset, listPresets, normalizePresetSlug, parseSavedPreset, presetIds, presetRecipe, presetSummaryRecord, presetToJson, resolvePreset, savedPresetFile, type PresetFile, type PresetSource, type PresetSummary, type SavedPreset } from "./preset.ts";
export { cloneRecipe, OVERLAY_OFF, overlayIsOff, parseRecipeJson, RECIPE_FLOATS, recipeFromValue, recipeRecord, recipeToJson, recipeToPlain, resolveRecipe, stripPhotoPrep } from "./recipe.ts";
export { SerdeError, toJson, type NumberKind } from "./serde.ts";
export { newImage, type ColorUsage, type Frame, type Image, type OverlayOptions, type PaletteSpec, type ResolvedRecipe } from "./types.ts";
