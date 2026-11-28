/**
 * A small pool over workers the host creates. The core never spawns threads itself: a browser,
 * Deno or Bun host wraps `new Worker(new URL("./parallel/web.ts", import.meta.url), { type: "module" })`,
 * and Node wraps a worker_threads Worker that calls `serve()` on its parentPort. Jobs are handed out
 * one per idle worker, so a slow worker never holds a queue.
 */

import { DithError } from "../errors.ts";
import type { BandJob, BandResult } from "./worker.ts";

/** A worker, adapted to one shape: Web Workers and worker_threads differ in how messages arrive. */
export interface WorkerPort {
  postMessage(message: unknown, transfer: ArrayBuffer[]): void;
  /** Register the handler for every message the worker posts back (its data, not an event). */
  onMessage(handler: (message: unknown) => void): void;
  terminate(): void;
}

interface Pending {
  job: BandJob;
  resolve: (result: Uint8Array) => void;
  reject: (err: unknown) => void;
}

/** How work is split. Defaults suit real images; tests shrink both to exercise band seams on small fixtures. */
export interface PoolOptions {
  /** Rows per band (default 64). Fixed per pool, so the split never depends on the worker count. */
  bandRows?: number;
  /** Images with fewer pixels run in the calling thread (default 2^18). */
  minPixels?: number;
}

export class WorkerPool {
  readonly bandRows: number;
  readonly minPixels: number;
  readonly #ports: WorkerPort[];
  readonly #idle: number[] = [];
  readonly #queue: Pending[] = [];
  readonly #running = new Map<number, Pending>();
  #nextId = 1;

  constructor(ports: WorkerPort[], options: PoolOptions = {}) {
    this.bandRows = Math.max(1, Math.floor(options.bandRows ?? 64));
    this.minPixels = options.minPixels ?? 1 << 18;
    this.#ports = ports;
    ports.forEach((port, i) => {
      this.#idle.push(i);
      port.onMessage((message) => this.#settle(i, message as BandResult));
    });
  }

  /** Number of workers. */
  get size(): number {
    return this.#ports.length;
  }

  /** Run one band job on the next idle worker; resolves to the band's output pixels. */
  run(job: Omit<BandJob, "id">): Promise<Uint8Array> {
    return new Promise((resolve, reject) => {
      this.#queue.push({ job: { ...job, id: this.#nextId++ }, resolve, reject });
      this.#pump();
    });
  }

  /** Terminate every worker; jobs still queued or running reject. */
  close(): void {
    for (const port of this.#ports) port.terminate();
    const err = new DithError("RUNTIME_ERROR", "the worker pool was closed", "Create a new pool.");
    for (const pending of [...this.#queue, ...this.#running.values()]) pending.reject(err);
    this.#queue.length = 0;
    this.#running.clear();
  }

  #pump(): void {
    while (this.#idle.length && this.#queue.length) {
      const worker = this.#idle.shift()!;
      const pending = this.#queue.shift()!;
      this.#running.set(pending.job.id, pending);
      this.#ports[worker].postMessage(pending.job, [pending.job.data.buffer as ArrayBuffer]);
    }
  }

  #settle(worker: number, result: BandResult): void {
    const pending = this.#running.get(result.id);
    this.#running.delete(result.id);
    this.#idle.push(worker);
    if (pending) {
      if (result.error)
        pending.reject(new DithError(result.error.code, result.error.message, result.error.suggestion, result.error.validValues));
      else pending.resolve(result.data!);
    }
    this.#pump();
  }
}
