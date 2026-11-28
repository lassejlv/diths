/**
 * prepare() on a WorkerPool: planPrepare's steps in order, each split into bands of `pool.bandRows`
 * rows. Resize bands are output rows sent the source rows their windows read; blur and sharpen bands
 * carry the rows their taps reach (half the kernel, one row) and clamp to the whole image; flatten,
 * tone and the auto-levels table are per pixel, and auto-levels' integer histograms are summed here.
 * A crop, and any step on an image under `pool.minPixels`, runs on the calling thread.
 */

import { blurHalo } from "../preprocess/blur.ts";
import { owned, planPrepare, runStep, type PreparedImage, type PreprocessOptions, type PrepareStep } from "../preprocess/index.ts";
import { resizeSourceRows } from "../preprocess/resample.ts";
import { levelsTable } from "../preprocess/tone.ts";
import { newImage, type Image } from "../types.ts";
import { runBands, withHalo } from "./bands.ts";
import type { WorkerPool } from "./pool.ts";
import type { BandWork } from "./worker.ts";

/** prepare() with its stages split into bands across `pool`: the same image. `src` is never changed. */
export async function prepareParallel(src: Image, opts: PreprocessOptions, pool: WorkerPool | undefined): Promise<PreparedImage> {
  const { steps, finalWidth, finalHeight } = planPrepare(src.width, src.height, opts);
  let img = src;
  for (const step of steps) img = await runStepParallel(img, src, step, pool);
  return { working: img, finalWidth, finalHeight };
}

async function runStepParallel(img: Image, src: Image, step: PrepareStep, pool: WorkerPool | undefined): Promise<Image> {
  const { width, height } = img;
  const pixels = step.kind === "resize" ? Math.max(width * height, step.width * step.height) : width * height;
  const sameSize = step.kind === "resize" && step.width === width && step.height === height;
  if (!pool || pool.size < 2 || pixels < pool.minPixels || width * height === 0 || step.kind === "crop" || sameSize)
    return runStep(img, src, step);
  const place = (out: Image) => (y0: number, result: Uint8Array) => out.data.set(result, y0 * out.width * 4);
  const inPlace = async (work: BandWork, halo: number) => {
    const out = img === src ? newImage(width, height) : img;
    await runBands(pool, img, height, work, withHalo(height, halo), place(out));
    return out;
  };
  switch (step.kind) {
    case "resize": {
      const out = newImage(step.width, step.height);
      const work: BandWork = { kind: "resize", dstWidth: step.width, dstHeight: step.height };
      await runBands(pool, img, step.height, work, (y0, y1) => resizeSourceRows(height, step.height, y0, y1), place(out));
      return out;
    }
    case "blur": {
      const out = newImage(width, height);
      await runBands(pool, img, height, { kind: "blur", sigma: step.sigma }, withHalo(height, blurHalo(step.sigma)), place(out));
      return out;
    }
    case "sharpen":
      return inPlace({ kind: "sharpen", amount: step.amount }, 1);
    case "flatten":
      return inPlace({ kind: "flatten", background: step.background }, 0);
    case "tone":
      return inPlace({ kind: "tone", opts: step.opts }, 0);
    case "levels": {
      const hist = new Uint32Array(256);
      await runBands(pool, img, height, { kind: "histogram" }, withHalo(height, 0), (_, counts) => {
        const band = new Uint32Array(counts.buffer, counts.byteOffset, 256);
        for (let i = 0; i < 256; i++) hist[i] += band[i];
      });
      const table = levelsTable(hist);
      return table ? inPlace({ kind: "levels", table }, 0) : owned(img, src);
    }
  }
}
