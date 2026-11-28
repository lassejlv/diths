/**
 * Running a recipe on an image (recipe.rs run_pipeline as the CLI calls it): the files the recipe
 * names are loaded, large images run their row-parallel stages (prepare, row-independent dithers,
 * solid ink) on the worker pool, and the run is timed for the report's elapsed_ms. The output never
 * depends on whether a pool ran.
 */

import {
  planDimensions,
  runPipeline,
  runPipelineParallel,
  type Image,
  type PipelineOutput,
  type ResolvedRecipe,
  type WorkerPool,
} from "diths/core";
import { pipelineAssets } from "./assets.ts";

/** Images with fewer pixels run in the calling thread (the core pool's default threshold). */
export const POOL_MIN_PIXELS = 1 << 18;

export interface Rendered extends PipelineOutput {
  elapsedMs: number;
}

/** run_pipeline on `src`; `pool` is called (and so started) only for an image large enough to use it. */
export async function render(src: Image, recipe: ResolvedRecipe, pool?: () => WorkerPool): Promise<Rendered> {
  const started = performance.now();
  const assets = pipelineAssets(recipe, src.width, src.height);
  const [w, h] = planDimensions(src.width, src.height, recipe.preprocess);
  const large = Math.max(src.width * src.height, w * h) >= POOL_MIN_PIXELS;
  const out = pool && large ? await runPipelineParallel(src, recipe, pool(), assets) : runPipeline(src, recipe, assets);
  return { ...out, elapsedMs: Math.floor(performance.now() - started) };
}
