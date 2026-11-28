/**
 * One `dith batch` input (batch.rs `process`): load it, run the recipe, encode and write the file.
 * Runs in a batch worker, or in the main thread with the dither pool.
 */

import { encodeImage, type OutputFormatId, type ResolvedRecipe, type WorkerPool } from "diths/core";
import { render } from "./render.ts";
import { loadInputImage, writeOutputFile } from "./shared.ts";

export interface BatchJob {
  input: string;
  outPath: string;
  recipe: ResolvedRecipe;
  format: OutputFormatId;
  /** Kitty escapes wrapped for tmux (decided in the main thread, which owns the terminal). */
  tmuxPassthrough: boolean;
}

/** The output's dimensions, bytes written and pipeline time, or the error as `{err:#}` prints it. */
export type BatchResult = { dims: [number, number]; bytes: number; elapsedMs: number } | { error: string };

export async function runBatchItem(job: BatchJob, pool?: () => WorkerPool): Promise<BatchResult> {
  try {
    const out = await render(loadInputImage(job.input, job.recipe.preprocess), job.recipe, pool);
    const bytes = encodeImage(out.image, job.format, job.recipe.export, { tmuxPassthrough: job.tmuxPassthrough });
    writeOutputFile(job.outPath, bytes);
    return { dims: [out.image.width, out.image.height], bytes: bytes.length, elapsedMs: out.elapsedMs };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}
