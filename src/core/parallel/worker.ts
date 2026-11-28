/**
 * What a worker runs: one band of rows of one stage. Every band's rows equal those rows of the
 * stage's whole-image result: row-independent dithers seed from the whole-image row, resize
 * windows, blur, sharpen and ink-mask taps follow the whole image's geometry, and per-pixel stages
 * read only their own pixels.
 */

import { ditherBand } from "../dither/index.ts";
import type { DithError } from "../errors.ts";
import { inkMaskRows, type SolidInk } from "../ink.ts";
import { Palette } from "../palette/palette.ts";
import { gaussianBlurRows, unsharpMaskRows } from "../preprocess/blur.ts";
import type { PreprocessOptions } from "../preprocess/index.ts";
import { resizeLanczos3Rows } from "../preprocess/resample.ts";
import { addLevelsHistogram, applyChannelTable, applyTonalAdjustments, flattenAlpha } from "../preprocess/tone.ts";
import type { ResolvedRecipe, Rgb } from "../types.ts";

/** The stage a band job runs, with its parameters. */
export type BandWork =
  /** A row-independent dither. */
  | { kind: "dither"; palette: { name: string; description: string; colors: Rgb[] }; opts: ResolvedRecipe["dither"] }
  /** Lanczos3 resize to `dstWidth` x `dstHeight`; `y0` and `rows` count output rows. */
  | { kind: "resize"; dstWidth: number; dstHeight: number }
  | { kind: "blur"; sigma: number }
  | { kind: "sharpen"; amount: number }
  | { kind: "flatten"; background: Rgb }
  | { kind: "tone"; opts: PreprocessOptions }
  /** Auto-levels' luma histogram: the result is the band's 256 counts as the bytes of a Uint32Array. */
  | { kind: "histogram" }
  /** Auto-levels' table over R, G and B. */
  | { kind: "levels"; table: Uint8Array }
  /** Solid ink's masks: the result is the band's ink mask, then its paper mask, a byte per pixel each. */
  | { kind: "ink"; settings: SolidInk };

/**
 * One band of a stage: `data` holds rows `top ..` of the stage's `width` x `height` RGBA8 input (the
 * rows the band reads, copied and transferred), and the result is rows `y0 .. y0 + rows` of its output.
 */
export type BandTask = BandWork & { width: number; height: number; top: number; y0: number; rows: number; data: Uint8Array };

/** A band task as posted to a worker. */
export type BandJob = BandTask & { id: number };

export interface BandResult {
  id: number;
  data?: Uint8Array;
  error?: { code: DithError["code"]; message: string; suggestion: string; validValues?: string[] };
}

/** The receiving end of a WorkerPort, inside the worker. */
export interface WorkerScope {
  postMessage(message: unknown, transfer: ArrayBuffer[]): void;
  onMessage(handler: (message: unknown) => void): void;
}

/** Palettes stay alive across jobs so their lazily filled nearest-colour grids are reused. */
const palettes = new Map<string, Palette>();

function paletteOf(spec: { name: string; description: string; colors: Rgb[] }): Palette {
  const key = spec.colors.map((c) => (c.r << 16) | (c.g << 8) | c.b).join(",");
  let palette = palettes.get(key);
  if (!palette) {
    if (palettes.size >= 16) palettes.clear();
    palette = new Palette(spec.name, spec.description, spec.colors);
    palettes.set(key, palette);
  }
  return palette;
}

function bandPixels(job: BandTask): Uint8Array {
  const { width, height, top, y0, rows, data } = job;
  const band = { width, height: rows, data };
  switch (job.kind) {
    case "dither":
      return ditherBand(band, paletteOf(job.palette), job.opts, y0).data;
    case "resize":
      return resizeLanczos3Rows(data, width, height, top, job.dstWidth, job.dstHeight, y0, rows);
    case "blur":
      return gaussianBlurRows(data, width, height, top, y0, rows, job.sigma);
    case "sharpen":
      return unsharpMaskRows(data, width, height, top, y0, rows, job.amount);
    case "flatten":
      flattenAlpha(band, job.background);
      return data;
    case "tone":
      applyTonalAdjustments(band, job.opts);
      return data;
    case "histogram": {
      const hist = new Uint32Array(256);
      addLevelsHistogram(data, hist);
      return new Uint8Array(hist.buffer);
    }
    case "levels":
      applyChannelTable(band, job.table);
      return data;
    case "ink": {
      const masks = inkMaskRows(data, width, height, top, y0, rows, job.settings);
      const out = new Uint8Array(masks.ink.length * 2);
      out.set(masks.ink);
      out.set(masks.paper, masks.ink.length);
      return out;
    }
  }
}

/** Run one band job. */
export function runBand(job: BandJob): BandResult {
  try {
    return { id: job.id, data: bandPixels(job) };
  } catch (err) {
    const e = err as DithError;
    return {
      id: job.id,
      error: {
        code: e?.code ?? "RUNTIME_ERROR",
        message: e?.message ?? String(err),
        suggestion: e?.suggestion ?? "",
        validValues: e?.validValues,
      },
    };
  }
}

/** Answer band jobs on `scope` until the worker is terminated. */
export function serve(scope: WorkerScope): void {
  scope.onMessage((message) => {
    const result = runBand(message as BandJob);
    scope.postMessage(result, result.data ? [result.data.buffer as ArrayBuffer] : []);
  });
}
