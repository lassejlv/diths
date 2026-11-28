/** A WorkerPool of worker_threads workers running test/parity/worker.ts, for Node, Bun and Deno. */

import { Worker } from "node:worker_threads";
import { WorkerPool, type PoolOptions, type WorkerPort } from "../../src/core/parallel/index.ts";

export function threadPool(size: number, options?: PoolOptions): WorkerPool {
  const ports: WorkerPort[] = [];
  for (let i = 0; i < size; i++) {
    const worker = new Worker(new URL("./worker.ts", import.meta.url));
    ports.push({
      postMessage: (message, transfer) => worker.postMessage(message, transfer),
      onMessage: (handler) => worker.on("message", handler),
      terminate: () => void worker.terminate(),
    });
  }
  return new WorkerPool(ports, options);
}
