/**
 * Pixel-level image comparison with bounding box, changed row/column runs, and visual heatmap highlight.
 */

import * as engine from "./engine.ts";
import { invalid, toDithError } from "./errors.ts";
import { toPixels } from "./input.ts";
import { DitherResult } from "./result.ts";
import type { Input, Recipe, RgbaPixels } from "./types.ts";
import type { PixelRect } from "./core/diff.ts";
import type { Image } from "./core/types.ts";

/** Axis-aligned bounding box of changed pixels. */
export type DiffBbox = PixelRect;

/** Options for `diff()`. */
export interface DiffOptions {
  /** Per-channel tolerance in 0..=255 (default 0: exact pixel comparison). */
  tolerance?: number;
}

/** Result of comparing two equally sized images. */
export class DiffResult {
  readonly width: number;
  readonly height: number;
  readonly changedPixels: number;
  readonly totalPixels: number;
  readonly changedPercent: number;
  readonly bbox: DiffBbox | null;
  readonly changedRows: [number, number][];
  readonly changedColumns: [number, number][];
  /** Row-major change mask (1 where pixels differ, 0 where identical). */
  readonly mask: Uint8Array;

  private readonly afterImage: Image;
  private readonly renderHighlight: (after: Image, mask: Uint8Array) => Image;

  /** @internal */
  constructor(
    summary: {
      width: number;
      height: number;
      changed_pixels: number;
      total_pixels: number;
      changed_percent: number;
      bbox: DiffBbox | null;
      changed_rows: [number, number][];
      changed_columns: [number, number][];
    },
    mask: Uint8Array,
    afterImage: Image,
    renderHighlight: (after: Image, mask: Uint8Array) => Image,
  ) {
    this.width = summary.width;
    this.height = summary.height;
    this.changedPixels = summary.changed_pixels;
    this.totalPixels = summary.total_pixels;
    this.changedPercent = summary.changed_percent;
    this.bbox = summary.bbox;
    this.changedRows = summary.changed_rows;
    this.changedColumns = summary.changed_columns;
    this.mask = mask;
    this.afterImage = afterImage;
    this.renderHighlight = renderHighlight;
  }

  /**
   * Render a visual diff highlight: `after` faded toward white with every changed pixel painted
   * crimson (`#e62846`), returned as a `DitherResult` ready for `.toPNG()`, `.toBlob()`, or `.drawTo()`.
   */
  highlight(): DitherResult {
    const out = this.renderHighlight(this.afterImage, this.mask);
    const rgba = new Uint8ClampedArray(out.data.buffer, out.data.byteOffset, out.data.byteLength);
    const recipe: Recipe = engine.recipe({});
    return new DitherResult(
      {
        rgba,
        width: out.width,
        height: out.height,
        palette: [],
        histogram: [],
        source: { width: out.width, height: out.height },
        working: { width: out.width, height: out.height },
      },
      recipe,
    );
  }
}

function toImage(pixels: RgbaPixels): Image {
  return engine.asImage(pixels.data, pixels.width, pixels.height);
}

/**
 * Compare two equally sized images pixel by pixel and report changed count, percentage,
 * bounding box, changed row/column runs, and an optional visual highlight image.
 */
export async function diff(before: Input, after: Input, options: DiffOptions = {}): Promise<DiffResult> {
  const tolerance = options.tolerance ?? 0;
  if (!Number.isInteger(tolerance) || tolerance < 0 || tolerance > 255) {
    throw invalid("tolerance", `must be an integer in 0..=255 (got ${String(tolerance)})`);
  }
  const [aPixels, bPixels, { changedMask, diffFromMask, highlightChanges }] = await Promise.all([
    toPixels(before),
    toPixels(after),
    import("./core/diff.ts"),
  ]);
  try {
    const a = toImage(aPixels);
    const b = toImage(bPixels);
    const mask = changedMask(a, b, tolerance);
    const summary = diffFromMask(a.width, a.height, mask);
    return new DiffResult(summary, mask, b, highlightChanges);
  } catch (err) {
    throw toDithError(err);
  }
}
