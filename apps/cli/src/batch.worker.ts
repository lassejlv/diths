/** A batch worker for src/pool.ts: renders one `dith batch` input per message (batch-item.ts). */

import { runBatchItem, type BatchJob } from "./batch-item.ts";

declare const self: {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
};

self.addEventListener("message", (event) => {
  const { index, job } = event.data as { index: number; job: BatchJob };
  void runBatchItem(job).then((result) => self.postMessage({ index, result }));
});
