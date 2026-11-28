/** A worker_threads worker for the parallel parity runs (Node, Bun and Deno all provide node:worker_threads). */

import { parentPort } from "node:worker_threads";
import { serve } from "../../src/core/parallel/index.ts";

serve({
  postMessage: (message, transfer) => parentPort!.postMessage(message, transfer),
  onMessage: (handler) => parentPort!.on("message", handler),
});
