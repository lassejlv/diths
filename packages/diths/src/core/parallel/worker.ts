/**
 * What a worker runs: one band of rows of a row-independent dither (ordered screens, ign, random,
 * threshold). A band's pixels equal those rows of the whole-image result, because every row reads
 * only its own input row and seeds from its whole-image row index.
 */

import { ditherBand } from "../dither/index.ts";
import type { DithError } from "../errors.ts";
import { Palette } from "../palette/palette.ts";
import type { ResolvedRecipe, Rgb } from "../types.ts";

/** A band of `height` rows starting at whole-image row `y0`, RGBA8. */
export interface BandJob {
  id: number;
  palette: { name: string; description: string; colors: Rgb[] };
  opts: ResolvedRecipe["dither"];
  width: number;
  height: number;
  y0: number;
  data: Uint8Array;
}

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

function paletteOf(spec: BandJob["palette"]): Palette {
  const key = spec.colors.map((c) => (c.r << 16) | (c.g << 8) | c.b).join(",");
  let palette = palettes.get(key);
  if (!palette) {
    if (palettes.size >= 16) palettes.clear();
    palette = new Palette(spec.name, spec.description, spec.colors);
    palettes.set(key, palette);
  }
  return palette;
}

/** Run one band job. */
export function runBand(job: BandJob): BandResult {
  try {
    const out = ditherBand({ width: job.width, height: job.height, data: job.data }, paletteOf(job.palette), job.opts, job.y0);
    return { id: job.id, data: out.data };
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
