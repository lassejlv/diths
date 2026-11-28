/** A dither worker for src/pool.ts: answers the core's band jobs (parallel/worker.ts serve). */

import { serve } from "diths/core/parallel/worker.ts";

declare const self: {
  postMessage(message: unknown, transfer: ArrayBuffer[]): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
};

serve({
  postMessage: (message, transfer) => self.postMessage(message, transfer),
  onMessage: (handler) => self.addEventListener("message", (event) => handler(event.data)),
});
