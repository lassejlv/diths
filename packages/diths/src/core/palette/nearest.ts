/**
 * Nearest-palette-colour lookups (crates/dith-core/src/nearest.rs). Rust accelerates the reference
 * scans with an exact 32^3 grid of candidate lists; the result is by construction the scan's
 * result. Phase 0 ships the scan; thread (a) ports the grid for speed and must keep the answers
 * identical (test it against ScanMatcher, as Rust does).
 */

import type { ColorSpace } from "../types.ts";
import type { Palette } from "./palette.ts";

/** Index of the palette colour nearest a working-space sample (linear light, or sRGB for "srgb"). */
export interface Matcher {
  nearest(r: number, g: number, b: number): number;
}

/** The reference full scan: first minimum wins, distances in f32. */
export class ScanMatcher implements Matcher {
  readonly #palette: Palette;
  readonly #space: ColorSpace;

  constructor(palette: Palette, space: ColorSpace) {
    this.#palette = palette;
    this.#space = space;
  }

  nearest(r: number, g: number, b: number): number {
    return this.#space === "srgb" ? this.#palette.nearestIndexFromSrgb(r, g, b) : this.#palette.nearestIndexFromLinear(r, g, b, this.#space);
  }
}
