/**
 * The `dith generate` command without the file system (commands/generate.rs): resolve the recipe
 * and the generator options from the CLI's flags, then draw and dither.
 */

import { invalid } from "../errors.ts";
import { hexPalette, resolveRecipeOptions, type RecipeOptions, type ResolveOptions } from "../flags.ts";
import { displayF32, f32 } from "../math/f32.ts";
import { runPipeline, type PipelineAssets, type PipelineOutput } from "../pipeline.ts";
import type { ResolvedRecipe } from "../types.ts";
import { generatePattern, PATTERNS, type GenerateOptions, type InflateParams, type Pattern } from "./index.ts";
import type { ShapeChannel } from "./inflate.ts";

/** `dith generate` flags: the recipe flags plus canvas, pattern and inflate flags, camelCased. */
export interface GenerateCommandOptions extends RecipeOptions {
  canvasWidth?: number;
  canvasHeight?: number;
  angle?: number;
  frequency?: number;
  /** Gradient stops: hex colors as a string list or an array. Default `#0a0a0d,#f7f7f9`. */
  stops?: string | readonly string[];
  /** Loop phase in [0, 1) (library only; `dith animate` sets it per frame). */
  phase?: number;
  motionAmplitude?: number;
  depth?: number;
  specular?: number;
  rim?: number;
  ambient?: number;
  blend?: number;
  groundShadow?: number;
  /** Inflate shape files (`--shape`, repeatable); the host loads them (see loadInflateShape). */
  shape?: readonly string[];
  /** Which channel marks a shape's filled area. Default `alpha`. */
  shapeChannel?: ShapeChannel;
  /** Inflate surface paint file (`--paint`). */
  paint?: string;
}

const DEFAULT_STOPS = "#0a0a0d,#f7f7f9";

/** Rust's `{:?}` of the small f32 literals in range messages: always a decimal point. */
function debugF32(v: number): string {
  const s = displayF32(v);
  return s.includes(".") ? s : s + ".0";
}

/** InflateFlags::params: inflate needs a shape, other patterns take none, values in range. */
export function inflateParams(pattern: Pattern, o: GenerateCommandOptions): InflateParams {
  const isInflate = pattern === "inflate";
  if (isInflate && !o.shape?.length) throw invalid("shape", "inflate needs --shape <svg|png>");
  if (!isInflate && (o.shape?.length || o.paint !== undefined)) throw invalid("shape", `--shape and --paint only apply to inflate, not ${pattern}`);
  const params: InflateParams = {
    depth: f32(o.depth ?? 1),
    specular: f32(o.specular ?? 0.42),
    rim: f32(o.rim ?? 0.28),
    ambient: f32(o.ambient ?? 0.08),
    blend: f32(o.blend ?? 0),
    ground_shadow: f32(o.groundShadow ?? 0),
  };
  for (const [field, value, lo, hi] of [
    ["depth", params.depth, f32(0.05), 4],
    ["specular", params.specular, 0, 2],
    ["rim", params.rim, 0, 2],
    ["ambient", params.ambient, 0, 1],
    ["blend", params.blend, 0, 512],
    ["ground-shadow", params.ground_shadow, 0, 1],
  ] as const) {
    if (!(value >= lo && value <= hi)) throw invalid(field, `must be in ${debugF32(lo)}..=${debugF32(hi)} (got ${displayF32(value)})`);
  }
  return params;
}

/** handle_generate up to rendering: the recipe (photo preparation stripped, width/height moved to the canvas) and the generator options. */
export function resolveGenerate(pattern: string, o: GenerateCommandOptions, ctx: ResolveOptions = {}): { recipe: ResolvedRecipe; source: GenerateOptions } {
  if (!(PATTERNS as readonly string[]).includes(pattern)) throw invalid("pattern", `unknown generator '${pattern}'`, PATTERNS);
  const recipe = resolveRecipeOptions(o, { ...ctx, procedural: true });
  const inflate = inflateParams(pattern as Pattern, o);
  const stops = hexPalette(o.stops ?? DEFAULT_STOPS);
  const width = Math.max(recipe.preprocess.width ?? o.canvasWidth ?? 640, 1);
  const height = Math.max(recipe.preprocess.height ?? o.canvasHeight ?? 480, 1);
  recipe.preprocess.width = null;
  recipe.preprocess.height = null;
  const source: GenerateOptions = {
    pattern: pattern as Pattern,
    width,
    height,
    angle: f32(o.angle ?? 135),
    frequency: f32(o.frequency ?? 1),
    stops,
    seed: recipe.dither.seed,
    phase: f32(o.phase ?? 0),
    motion_amplitude: f32(o.motionAmplitude ?? 1),
    inflate,
  };
  return { recipe, source };
}

/** Draw the pattern and run the pipeline on it (`assets`: the files the recipe names, decoded overlays included). */
export function renderGenerate(source: GenerateOptions, recipe: ResolvedRecipe, assets?: PipelineAssets): PipelineOutput {
  return runPipeline(generatePattern(source), recipe, assets);
}
