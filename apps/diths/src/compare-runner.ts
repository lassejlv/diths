/**
 * Lazy-loaded contact-sheet runner (pulled in only when `compare()` is called).
 */

import { composeContactSheet, SHOWCASE_ALGORITHMS } from "./core/compare.ts";
import { Palette as CorePalette } from "./core/palette/palette.ts";
import { colorHistogram, runPipeline } from "./core/pipeline.ts";
import { planDimensions } from "./core/preprocess/index.ts";
import { cloneRecipe, recipeToPlain, stripPhotoPrep } from "./core/recipe.ts";
import type { Image, ResolvedRecipe } from "./core/types.ts";
import * as engine from "./engine.ts";
import { invalid, toDithError } from "./errors.ts";
import { CHOICES, GENERATORS } from "./generated.ts";
import { toPixels } from "./input.ts";
import { apiError, buildRecipe } from "./options.ts";
import { DitherResult } from "./result.ts";
import type { Input, Recipe } from "./types.ts";
import { CompareResult, type CompareOptions, type CompareTileResult } from "./compare.ts";

const COMPARE_ONLY_KEYS = new Set(["pattern", "presets", "algorithms", "palettes", "columns", "tileMaxDim", "theme"]);

function splitBaseOptions(options: CompareOptions): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options)) {
    if (!COMPARE_ONLY_KEYS.has(key) && value !== undefined) out[key] = value;
  }
  return out;
}

interface ComparisonPlan {
  basePlain: Recipe;
  variants: Array<{ label: string; recipe: ResolvedRecipe }>;
}

export function planComparison(options: CompareOptions, procedural: boolean, saved?: Map<string, Recipe>): ComparisonPlan {
  const tileMaxDim = options.tileMaxDim ?? 360;
  if (!Number.isInteger(tileMaxDim) || tileMaxDim < 16 || tileMaxDim > 4096) {
    throw invalid("tileMaxDim", `must be an integer in 16..=4096 (got ${String(tileMaxDim)})`);
  }
  if (options.columns !== undefined && (!Number.isInteger(options.columns) || options.columns < 1)) {
    throw invalid("columns", `must be an integer >= 1 (got ${String(options.columns)})`);
  }
  if (options.theme !== undefined && options.theme !== "dark" && options.theme !== "light") {
    throw invalid("theme", `expected "dark" or "light", got '${String(options.theme)}'`, ["dark", "light"]);
  }
  if (options.pattern !== undefined && !GENERATORS.includes(options.pattern)) {
    throw invalid("pattern", `unknown generator '${String(options.pattern)}'`, GENERATORS);
  }

  const basePlain = (() => {
    try {
      return buildRecipe(splitBaseOptions(options), procedural);
    } catch (err) {
      throw apiError(toDithError(err));
    }
  })();
  const base = engine.resolvePlainRecipe(basePlain);

  const variants: Array<{ label: string; recipe: ResolvedRecipe }> = [];
  try {
    if (options.presets?.length) {
      for (const name of options.presets) {
        const plain = saved?.get(name) ?? engine.preset(name, procedural);
        const resolved = engine.resolvePlainRecipe(plain);
        if (procedural) stripPhotoPrep(resolved);
        if (base.export.optimize) resolved.export.optimize = true;
        if (options.inkBelow !== undefined) resolved.dither.ink_below = options.inkBelow;
        if (options.paperAbove !== undefined) resolved.dither.paper_above = options.paperAbove;
        if (options.inkLines !== undefined) resolved.dither.ink_lines = options.inkLines;
        variants.push({ label: resolved.preset ?? name, recipe: resolved });
      }
    } else if (options.algorithms?.length) {
      const validAlgorithms = CHOICES.algorithm;
      for (const alg of options.algorithms) {
        if (!validAlgorithms.includes(alg)) throw invalid("algorithms", `'${String(alg)}' is not one of the choices`, validAlgorithms);
        const next = cloneRecipe(base);
        next.dither.algorithm = alg;
        variants.push({ label: alg, recipe: next });
      }
    } else if (options.palettes?.length) {
      for (const name of options.palettes) {
        CorePalette.byName(name);
        const next = cloneRecipe(base);
        next.palette = { mode: "builtin", value: name };
        variants.push({ label: name, recipe: next });
      }
    } else {
      for (const alg of SHOWCASE_ALGORITHMS) {
        const next = cloneRecipe(base);
        next.dither.algorithm = alg;
        variants.push({ label: alg, recipe: next });
      }
    }

    return { basePlain, variants };
  } catch (err) {
    throw apiError(toDithError(err));
  }
}

export async function runCompare(input: Input | null | undefined, options: CompareOptions, plan: ComparisonPlan = planComparison(options, input == null)): Promise<CompareResult> {
  const { basePlain, variants } = plan;
  const base = engine.resolvePlainRecipe(basePlain);
  const tileMaxDim = options.tileMaxDim ?? 360;
  let source: Image;
  if (input == null) {
    const side = Math.max(tileMaxDim, 240);
    const [{ generatePattern }, { inflateParams }] = await Promise.all([import("./core/generate/index.ts"), import("./core/generate/command.ts")]);
    source = generatePattern({
      pattern: options.pattern ?? "sphere",
      width: side,
      height: side,
      angle: 135,
      frequency: 1,
      stops: [
        { r: 10, g: 10, b: 13 },
        { r: 247, g: 247, b: 249 },
      ],
      seed: base.dither.seed,
      phase: 0,
      motion_amplitude: 1,
      inflate: inflateParams({}),
    });
  } else {
    const pixels = await toPixels(input);
    source = engine.asImage(pixels.data, pixels.width, pixels.height);
    if (Math.max(source.width, source.height) > tileMaxDim) {
      const [tw, th] = planDimensions(source.width, source.height, {
        ...base.preprocess,
        width: null,
        height: null,
        scale: null,
        max_dim: tileMaxDim,
      });
      const { resizeLanczos3 } = await import("./core/preprocess/resample.ts");
      source = resizeLanczos3(source, tw, th);
    }
  }

  try {
    const tileResults: CompareTileResult[] = [];
    const sheetTiles: Array<{ label: string; image: Image }> = [];

    for (const variant of variants) {
      const start = performance.now();
      const out = await runPipeline({ ...source, data: source.data.slice() }, variant.recipe);
      const rendered: engine.Rendered = {
        rgba: new Uint8ClampedArray(out.image.data.buffer, out.image.data.byteOffset, out.image.data.byteLength),
        width: out.image.width,
        height: out.image.height,
        palette: out.palette.hexColors(),
        histogram: out.histogram,
        source: { width: out.sourceWidth, height: out.sourceHeight },
        working: { width: out.workingWidth, height: out.workingHeight },
      };
      tileResults.push({ label: variant.label, elapsedMs: Math.round(performance.now() - start), result: new DitherResult(rendered, recipeToPlain(variant.recipe) as Recipe) });
      sheetTiles.push({ label: variant.label, image: out.image });
    }

    const sheetImg = composeContactSheet(sheetTiles, options.columns ?? null, options.theme !== "light");
    const sheetRendered: engine.Rendered = {
      rgba: new Uint8ClampedArray(sheetImg.data.buffer, sheetImg.data.byteOffset, sheetImg.data.byteLength),
      width: sheetImg.width,
      height: sheetImg.height,
      palette: [],
      histogram: colorHistogram(sheetImg),
      source: { width: source.width, height: source.height },
      working: { width: sheetImg.width, height: sheetImg.height },
    };

    return new CompareResult(sheetRendered, basePlain, tileResults);
  } catch (err) {
    throw apiError(toDithError(err));
  }
}
