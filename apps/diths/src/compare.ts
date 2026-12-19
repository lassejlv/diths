/**
 * Side-by-side labeled contact sheets comparing presets, algorithms, or palettes
 * (thin wrapper; the contact-sheet runner loads on first call).
 */

import type * as engine from "./engine.ts";
import type { Algorithm, DitherOptions, Generator, Palette, Preset } from "./generated.ts";
import { DitherResult } from "./result.ts";
import type { Input, Recipe } from "./types.ts";

/** One rendered tile inside a `CompareResult`. */
export interface CompareTileResult {
  label: string;
  elapsedMs?: number;
  result: DitherResult;
}

/** Options for `compare()`. */
export interface CompareOptions extends DitherOptions {
  /** Procedural pattern to render when no input image is provided (default `"sphere"`). */
  pattern?: Generator;
  /** Compare these built-in presets side by side. */
  presets?: readonly Preset[];
  /** Compare these dithering algorithms side by side. */
  algorithms?: readonly Algorithm[];
  /** Compare these built-in palettes side by side. */
  palettes?: readonly Palette[];
  /** Number of columns in the contact sheet grid (defaults to `ceil(sqrt(tiles))`). */
  columns?: number;
  /** Maximum tile width or height in pixels (default 360). */
  tileMaxDim?: number;
  /** Sheet background theme (default `"dark"`). */
  theme?: "dark" | "light";
}

/** Contact sheet result: a `DitherResult` of the composed grid plus each individual rendered tile. */
export class CompareResult extends DitherResult {
  readonly tiles: CompareTileResult[];

  /** @internal */
  constructor(sheet: engine.Rendered, recipe: Recipe, tiles: CompareTileResult[]) {
    super(sheet, recipe);
    this.tiles = tiles;
  }
}

/**
 * Render a labeled contact sheet comparing presets, algorithms, or palettes (or the 6-algorithm
 * showcase when none are specified). Pass `null` or `undefined` as `input` to compare against a
 * procedural generator (`options.pattern`, defaulting to `"sphere"`).
 */
export async function compare(input: Input | null | undefined, options: CompareOptions = {}): Promise<CompareResult> {
  return (await import("./compare-runner.ts")).runCompare(input, options);
}
