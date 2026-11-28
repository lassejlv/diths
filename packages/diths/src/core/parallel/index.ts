/**
 * Row-parallel stages over a WorkerPool. Split rules (CONTRIBUTING-PORT.md, "Determinism with
 * workers"): bands are the pool's fixed bandRows whatever the worker count, only stages whose rows
 * can be computed from a fixed set of input rows are split (prepare's stages, row-independent
 * dithers), integer histograms are summed on the calling thread, and error diffusion stays
 * sequential there. The result is identical to the single-threaded one, with or without workers and
 * with or without SharedArrayBuffer (bands are copied and transferred, never shared).
 */

import { ditherImage, rowsIndependent, runAlgorithm } from "../dither/index.ts";
import { applyInkMasks, inkActive, inkHalo, type InkMasks, type SolidInk } from "../ink.ts";
import type { Palette } from "../palette/palette.ts";
import { newImage, type Image, type ResolvedRecipe } from "../types.ts";
import { runBands, withHalo } from "./bands.ts";
import type { WorkerPool } from "./pool.ts";
import type { BandWork } from "./worker.ts";

export { WorkerPool, type PoolOptions, type WorkerPort } from "./pool.ts";
export { prepareParallel } from "./preprocess.ts";
export { runBand, serve, type BandJob, type BandResult, type BandTask, type BandWork, type WorkerScope } from "./worker.ts";

/** ditherImage with row-independent algorithms and the solid-ink masks split into bands across `pool`. */
export async function ditherImageParallel(
  img: Image,
  palette: Palette,
  opts: ResolvedRecipe["dither"],
  pool: WorkerPool | undefined,
): Promise<Image> {
  const { width, height } = img;
  if (!pool || pool.size < 2 || width * height < pool.minPixels) return ditherImage(img, palette, opts);
  let out = newImage(width, height);
  if (rowsIndependent(opts.algorithm)) {
    const spec = { name: palette.name, description: palette.description, colors: [...palette.colors] };
    await runBands(pool, img, height, { kind: "dither", palette: spec, opts }, withHalo(height, 0), (y0, pixels) =>
      out.data.set(pixels, y0 * width * 4),
    );
  } else {
    out = runAlgorithm(img, palette, opts);
  }
  if (inkActive(opts) && palette.length > 0) applyInkMasks(out, await inkMasksParallel(img, opts, pool), palette);
  return out;
}

/** computeInkMasks of `img` in bands across `pool`. */
async function inkMasksParallel(img: Image, settings: SolidInk, pool: WorkerPool): Promise<InkMasks> {
  const { width, height } = img;
  const ink = new Uint8Array(width * height);
  const paper = new Uint8Array(width * height);
  const work: BandWork = {
    kind: "ink",
    settings: { ink_below: settings.ink_below, paper_above: settings.paper_above, ink_lines: settings.ink_lines },
  };
  await runBands(pool, img, height, work, withHalo(height, inkHalo(width, height, settings)), (y0, masks) => {
    const n = masks.length >> 1;
    ink.set(masks.subarray(0, n), y0 * width);
    paper.set(masks.subarray(n), y0 * width);
  });
  return { ink, paper };
}
