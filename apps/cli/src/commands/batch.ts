/** `dith batch` (crates/dith-cli/src/commands/batch.rs): many inputs in parallel, one report entry per input in input order. */

import { planDimensions, toJson, type OutputFormatId } from "diths/core";
import type { Matches } from "../args/parse.ts";
import { staticPaletteColors } from "../assets.ts";
import { runBatchItem, type BatchJob, type BatchResult } from "../batch-item.ts";
import { resolveFlags } from "../flags.ts";
import { RuntimeError, writeErr, writeOut } from "../io.ts";
import { closePools, ditherPool, runBatchJobs } from "../pool.ts";
import { exists, imageDimensions, tmuxPassthrough } from "../shared.ts";
import { joinPath } from "../store.ts";

interface BatchItemReport {
  input: string;
  output: string;
  status: "ok" | "error";
  output_dimensions?: [number, number];
  bytes_written: number;
  elapsed_ms: number;
  error?: string;
}

/** Path::file_stem: the file name before its last dot (a leading dot does not count). */
function fileStem(path: string): string | undefined {
  const name = path
    .replace(/(\/\.?)+$/, "")
    .split("/")
    .pop();
  if (!name || name === "." || name === "..") return undefined;
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

/**
 * Inputs render on batch workers when there are several and none is stdin; otherwise in this thread,
 * with the dither pool. Results keep input order either way.
 */
function renderAll(jobs: BatchJob[]): Promise<BatchResult[]> {
  if (jobs.length > 1 && !jobs.some((j) => j.input === "-")) return runBatchJobs(jobs);
  return jobs.reduce<Promise<BatchResult[]>>(
    async (done, job) => [...(await done), await runBatchItem(job, ditherPool)],
    Promise.resolve([]),
  );
}

export async function handleBatch(m: Matches): Promise<void> {
  const recipe = resolveFlags(m, { allowStdinRecipe: true, overlays: false });
  staticPaletteColors(recipe);
  const format = (recipe.export.format ?? "png") as OutputFormatId;
  const outDir = m.get<string>("out_dir")!;
  const suffix = m.get<string>("suffix")!;
  const dryRun = m.flag("dry_run");
  const inputs = m.all<string>("inputs");
  const outputs = inputs.map((input) => joinPath(outDir, `${fileStem(input) ?? "image"}${suffix}.${format}`));

  const items: (BatchItemReport | undefined)[] = inputs.map((input, i) => {
    const output = outputs[i];
    if (m.flag("no_clobber") && exists(output))
      return { input, output, status: "error", bytes_written: 0, elapsed_ms: 0, error: `output already exists: ${output}` };
    if (!dryRun) return undefined;
    let dims: [number, number] | undefined;
    try {
      const [w, h] = imageDimensions(input);
      dims = planDimensions(w, h, recipe.preprocess) as [number, number];
    } catch {
      dims = undefined;
    }
    return { input, output, status: "ok", output_dimensions: dims, bytes_written: 0, elapsed_ms: 0 };
  });

  const pending = items.flatMap((item, i) => (item ? [] : [i]));
  const tmux = tmuxPassthrough();
  try {
    const results = await renderAll(pending.map((i) => ({ input: inputs[i], outPath: outputs[i], recipe, format, tmuxPassthrough: tmux })));
    pending.forEach((i, k) => {
      const r = results[k];
      items[i] =
        "error" in r
          ? { input: inputs[i], output: outputs[i], status: "error", bytes_written: 0, elapsed_ms: 0, error: r.error }
          : {
              input: inputs[i],
              output: outputs[i],
              status: "ok",
              output_dimensions: r.dims,
              bytes_written: r.bytes,
              elapsed_ms: r.elapsedMs,
            };
    });
  } finally {
    closePools();
  }

  const done = items as BatchItemReport[];
  const succeeded = done.filter((item) => item.status === "ok").length;
  const failed = done.length - succeeded;
  if (m.json) {
    const report = {
      status: failed === 0 ? "ok" : "partial_failure",
      dry_run: dryRun,
      out_dir: outDir,
      total: done.length,
      succeeded,
      failed,
      items: done,
    };
    writeOut(toJson(report) + "\n");
  } else {
    writeOut(`Batch complete: ${succeeded}/${done.length} succeeded into ${outDir}\n`);
    for (const item of done) if (item.error !== undefined) writeErr(`  FAILED ${item.input}: ${item.error}\n`);
  }
  if (failed > 0) throw new RuntimeError(`${failed} batch item(s) failed`);
}
