/**
 * Worker threads, the CLI's rayon: a pool of dither workers (dither.worker.ts, the core's band
 * jobs) for the row-parallel stages of large images, and batch workers (batch.worker.ts) that each
 * render whole `dith batch` inputs. Workers start only when first needed; closePools() ends them
 * so the process can exit.
 */

import { availableParallelism } from "node:os";
import { WorkerPool, type BandTask, type WorkerPort } from "diths/core";
import type { BatchJob, BatchResult } from "./batch-item.ts";
import { RuntimeError } from "./io.ts";
import { POOL_MIN_PIXELS } from "./render.ts";

export const CPUS = availableParallelism();

/** A WorkerPool that names a crashed worker's error instead of "the worker pool was closed". */
class DitherPool extends WorkerPool {
  failure: string | undefined;
  override run(job: BandTask): Promise<Uint8Array> {
    return super.run(job).catch((err: unknown) => {
      throw this.failure === undefined ? err : new RuntimeError(`dither worker failed: ${this.failure}`);
    });
  }
}

let dither: DitherPool | undefined;
const batchWorkers: Worker[] = [];

function startDitherPool(): WorkerPool {
  if (dither) return dither;
  const workers = Array.from({ length: CPUS }, () => new Worker(new URL("./dither.worker.ts", import.meta.url).href));
  const ports = workers.map((worker): WorkerPort => ({
    postMessage: (message, transfer) => worker.postMessage(message, transfer),
    onMessage: (handler) => worker.addEventListener("message", (event) => handler(event.data)),
    terminate: () => worker.terminate(),
  }));
  const pool = new DitherPool(ports, { minPixels: POOL_MIN_PIXELS });
  for (const worker of workers)
    worker.addEventListener("error", (event) => {
      pool.failure ??= event.message;
      pool.close();
    });
  dither = pool;
  return pool;
}

/** The dither pool, started on first call; undefined on a single CPU, where it cannot help. */
export const ditherPool: (() => WorkerPool) | undefined = CPUS > 1 ? startDitherPool : undefined;

/** Render batch jobs on min(CPUS, jobs) batch workers, one job per idle worker; results in job order. */
export function runBatchJobs(jobs: readonly BatchJob[]): Promise<BatchResult[]> {
  return new Promise((resolve, reject) => {
    const results: BatchResult[] = [];
    let next = 0;
    let done = 0;
    const feed = (worker: Worker) => {
      if (next < jobs.length) worker.postMessage({ index: next, job: jobs[next++] });
    };
    for (let i = 0; i < Math.min(CPUS, jobs.length); i++) {
      const worker = new Worker(new URL("./batch.worker.ts", import.meta.url).href);
      batchWorkers.push(worker);
      worker.addEventListener("message", (event) => {
        const { index, result } = event.data as { index: number; result: BatchResult };
        results[index] = result;
        if (++done === jobs.length) resolve(results);
        else feed(worker);
      });
      worker.addEventListener("error", (event) => reject(new RuntimeError(`batch worker failed: ${event.message}`)));
      feed(worker);
    }
  });
}

/** End every worker. */
export function closePools(): void {
  dither?.close();
  dither = undefined;
  for (const worker of batchWorkers.splice(0)) worker.terminate();
}
