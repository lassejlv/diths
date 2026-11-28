/** The band split every parallel stage shares: fixed bands of `pool.bandRows` output rows, whatever the worker count. */

import type { Image } from "../types.ts";
import type { WorkerPool } from "./pool.ts";
import type { BandWork } from "./worker.ts";

/**
 * Run one stage over `img` on `pool` in bands of `pool.bandRows` of its `outHeight` output rows. The
 * band of rows `y0 .. y1` is sent the input rows `[top, bottom)` that `source(y0, y1)` names, and its
 * result is handed to `onBand(y0, result)` as it arrives.
 */
export async function runBands(
  pool: WorkerPool,
  img: Image,
  outHeight: number,
  work: BandWork,
  source: (y0: number, y1: number) => [number, number],
  onBand: (y0: number, result: Uint8Array) => void,
): Promise<void> {
  const { width, height, data } = img;
  const stride = width * 4;
  const jobs: Promise<void>[] = [];
  for (let y0 = 0; y0 < outHeight; y0 += pool.bandRows) {
    const y1 = Math.min(y0 + pool.bandRows, outHeight);
    const [top, bottom] = source(y0, y1);
    const band = data.slice(top * stride, bottom * stride);
    jobs.push(pool.run({ ...work, width, height, top, y0, rows: y1 - y0, data: band }).then((result) => onBand(y0, result)));
  }
  await Promise.all(jobs);
}

/** `source` for a stage whose output row reads its own input row and `halo` rows on each side. */
export function withHalo(height: number, halo: number): (y0: number, y1: number) => [number, number] {
  return (y0, y1) => [Math.max(y0 - halo, 0), Math.min(y1 + halo, height)];
}
