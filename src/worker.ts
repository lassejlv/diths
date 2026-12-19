/**
 * Running diths in a Web Worker, so large images don't block the page. The worker file calls
 * `serveWorker()`; the page wraps the worker with `connectWorker()` and gets `dither` and
 * `generate` with the same signatures and the same results as the main-thread functions.
 */

import type { Rendered } from "./engine.ts";
import { DithError, invalid, toDithError } from "./errors.ts";
import type { DitherOptions, GenerateOptions, Generator, Preset } from "./generated.ts";
import { dither, generate } from "./index.ts";
import { isDrawable, toPixels } from "./input.ts";
import { responseBytes, toURL } from "./io.ts";
import { DitherResult } from "./result.ts";
import type { Input, Recipe } from "./types.ts";

type Call = { id: number; call: "dither"; args: [Input, DitherOptions | Preset | undefined] } | { id: number; call: "generate"; args: [Generator, GenerateOptions | undefined] };
type Reply =
  | { id: number; ok: true; result: Rendered; recipe: Recipe }
  | { id: number; ok: false; error: { code: string; message: string; suggestion: string; validValues?: string[] } };

interface MessageScope {
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

/** What `connectWorker()` returns: `dither` and `generate`, run in the worker. */
export interface DithWorker {
  /** `dither()`, run in the worker. Image elements, canvases and video frames are read on the page first. */
  dither(input: Input, options?: DitherOptions | Preset): Promise<DitherResult>;
  /** `generate()`, run in the worker. */
  generate(kind: Generator, options?: GenerateOptions): Promise<DitherResult>;
  /** Stop the worker. Calls still running reject with a `DithError`. */
  terminate(): void;
}

/**
 * Answer `connectWorker()` calls from inside a Web Worker. Call it once at the top of the worker file:
 *
 * ```ts
 * // dither.worker.ts
 * import { serveWorker } from "diths";
 * serveWorker();
 * ```
 */
export function serveWorker(): void {
  const scope = globalThis as unknown as Partial<MessageScope> & { document?: unknown };
  if (typeof scope.postMessage !== "function" || typeof scope.addEventListener !== "function" || scope.document !== undefined) {
    throw invalid("serveWorker", "not called inside a Web Worker", undefined, "Call serveWorker() in the worker file, and connectWorker(worker) on the page.");
  }
  const { addEventListener, postMessage } = scope as MessageScope;
  addEventListener.call(scope, "message", async (event) => {
    const { id, call, args } = event.data as Call;
    try {
      const out = call === "generate" ? await generate(args[0], args[1]) : await dither(args[0], args[1]);
      const result: Rendered = { rgba: out.data, width: out.width, height: out.height, palette: out.palette, histogram: out.histogram, source: out.source, working: out.working };
      postMessage.call(scope, { id, ok: true, result, recipe: out.recipe } satisfies Reply, [out.data.buffer as ArrayBuffer]);
    } catch (err) {
      const e = toDithError(err);
      postMessage.call(scope, { id, ok: false, error: { code: e.code, message: e.message, suggestion: e.suggestion, validValues: e.validValues } } satisfies Reply);
    }
  });
}

/** An input as it can cross to the worker, plus the buffers it can hand over instead of copying. */
async function portable(input: Input): Promise<[unknown, Transferable[]]> {
  if (isDrawable(input)) {
    // Read on the page, as dither() does: elements and canvases only exist here.
    const pixels = await toPixels(input);
    return [pixels, [pixels.data.buffer as ArrayBuffer]];
  }
  // Relative URLs resolve against the page, not the worker script.
  if (typeof input === "string" || input instanceof URL) return [toURL(input).href, []];
  if (typeof Response === "function" && input instanceof Response) {
    const bytes = await responseBytes(input);
    return [bytes, [bytes.buffer as ArrayBuffer]];
  }
  return [input, []];
}

/**
 * Run `dither` and `generate` in a Web Worker whose file calls `serveWorker()`. Results and errors
 * are the same as on the main thread; only the work moves off it.
 *
 * ```ts
 * import { connectWorker } from "diths";
 * const diths = connectWorker(new Worker(new URL("./dither.worker.ts", import.meta.url), { type: "module" }));
 * const out = await diths.dither(document.querySelector("img"), "manga");
 * ```
 */
export function connectWorker(worker: Worker): DithWorker {
  let next = 0;
  let stopped: DithError | undefined;
  const pending = new Map<number, { resolve: (out: DitherResult) => void; reject: (err: DithError) => void }>();

  const failAll = (err: DithError) => {
    for (const { reject } of pending.values()) reject(err);
    pending.clear();
  };

  worker.addEventListener("message", (event: MessageEvent<Reply>) => {
    const reply = event.data;
    const call = pending.get(reply.id);
    if (!call) return;
    pending.delete(reply.id);
    if (reply.ok) call.resolve(new DitherResult(reply.result, reply.recipe));
    else call.reject(new DithError(reply.error.code, reply.error.message, reply.error.suggestion, reply.error.validValues));
  });
  worker.addEventListener("error", (event: ErrorEvent) => {
    event.preventDefault?.();
    failAll(new DithError("RUNTIME_ERROR", `the diths worker failed: ${event.message || "it could not start"}`, "Check the worker file loads (a module worker needs { type: \"module\" }) and calls serveWorker()."));
  });

  const send = (call: Call["call"], args: unknown[], transfer: Transferable[]): Promise<DitherResult> => {
    if (stopped) return Promise.reject(stopped);
    const id = next++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      try {
        worker.postMessage({ id, call, args }, transfer);
      } catch (err) {
        pending.delete(id);
        reject(invalid("input", `cannot send this input to the worker: ${(err as Error).message}`, undefined, "Pass bytes, a Blob, pixels, a URL or an image element.", err));
      }
    });
  };

  return {
    async dither(input, options) {
      const [value, transfer] = await portable(input);
      return send("dither", [value, options], transfer);
    },
    generate(kind, options) {
      return send("generate", [kind, options], []);
    },
    terminate() {
      worker.terminate();
      stopped = new DithError("RUNTIME_ERROR", "the diths worker was terminated", "Create a new worker with connectWorker() to keep dithering.");
      failAll(stopped);
    },
  };
}
