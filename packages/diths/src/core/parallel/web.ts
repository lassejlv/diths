/**
 * Web Worker entry (browsers, Deno, Bun): `new Worker(new URL("./web.ts", import.meta.url), { type: "module" })`,
 * then hand the pool a WorkerPort that posts to it and unwraps `event.data`.
 */

import { serve } from "./worker.ts";

declare const self: {
  postMessage(message: unknown, transfer: ArrayBuffer[]): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
};

serve({
  postMessage: (message, transfer) => self.postMessage(message, transfer),
  onMessage: (handler) => self.addEventListener("message", (event) => handler(event.data)),
});
