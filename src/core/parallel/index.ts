/**
 * Row-parallel dithering over a WorkerPool. Split rules (CONTRIBUTING-PORT.md, "Determinism with
 * workers"): bands are the pool's fixed bandRows whatever the worker count, only algorithms whose
 * rows are independent are split, and error diffusion stays sequential in the calling thread. The
 * result is identical to ditherImage's, with or without workers and with or without
 * SharedArrayBuffer (bands are copied and transferred, never shared).
 */

import { ditherImage, finishDither, rowsIndependent } from "../dither/index.ts";
import type { Palette } from "../palette/palette.ts";
import { newImage, type Image, type ResolvedRecipe } from "../types.ts";
import type { WorkerPool } from "./pool.ts";

export { WorkerPool, type PoolOptions, type WorkerPort } from "./pool.ts";
export { runBand, serve, type BandJob, type BandResult, type WorkerScope } from "./worker.ts";

/** ditherImage with row-independent algorithms split into bands across `pool`. */
export async function ditherImageParallel(
  img: Image,
  palette: Palette,
  opts: ResolvedRecipe["dither"],
  pool: WorkerPool | undefined,
): Promise<Image> {
  const { width, height, data } = img;
  if (!pool || pool.size < 2 || width * height < pool.minPixels || !rowsIndependent(opts.algorithm)) return ditherImage(img, palette, opts);
  const out = newImage(width, height);
  const spec = { name: palette.name, description: palette.description, colors: [...palette.colors] };
  const rowBytes = width * 4;
  const bands: Promise<void>[] = [];
  for (let y0 = 0; y0 < height; y0 += pool.bandRows) {
    const rows = Math.min(pool.bandRows, height - y0);
    const slice = data.slice(y0 * rowBytes, (y0 + rows) * rowBytes);
    bands.push(
      pool.run({ palette: spec, opts, width, height: rows, y0, data: slice }).then((pixels) => out.data.set(pixels, y0 * rowBytes)),
    );
  }
  await Promise.all(bands);
  return finishDither(img, out, palette, opts);
}
