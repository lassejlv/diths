/**
 * Image analysis: luminance distribution, transparency, dominant palette extraction,
 * and recommended dithering presets.
 */

import * as engine from "./engine.ts";
import { invalid, toDithError } from "./errors.ts";
import { toPixels } from "./input.ts";
import type { Input } from "./types.ts";
import type { DitherRecommendation, ImageInspection } from "./core/inspect.ts";

export type { DitherRecommendation, ImageInspection };

/** Options for `inspect()`. */
export interface InspectOptions {
  /** Number of dominant palette colors to extract in Oklab (2..=16, default 6). */
  dominantColors?: number;
}

/**
 * Analyze an image's dimensions, luminance distribution, dynamic range, transparency,
 * dominant colors, and recommended dithering presets.
 */
export async function inspect(input: Input, options: InspectOptions = {}): Promise<ImageInspection> {
  const dominantColors = options.dominantColors ?? 6;
  if (!Number.isInteger(dominantColors) || dominantColors < 2 || dominantColors > 16) {
    throw invalid("dominantColors", `must be an integer in 2..=16 (got ${String(dominantColors)})`);
  }
  const [pixels, { inspectPixels }] = await Promise.all([toPixels(input), import("./core/inspect.ts")]);
  try {
    const img = engine.asImage(pixels.data, pixels.width, pixels.height);
    return inspectPixels(img, dominantColors);
  } catch (err) {
    throw toDithError(err);
  }
}
