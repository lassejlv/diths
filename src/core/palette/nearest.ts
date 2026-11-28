/**
 * Nearest-palette-colour lookups (dith-core v0.8.1 src/nearest.rs). The reference scans live on
 * Palette; a Matcher returns exactly the index they return, but first looks the sample up in a
 * coarse 32x32x32 grid over the working space. Each cell lists the palette entries that can win
 * somewhere inside it: one entry answers without colour maths, a short list is scanned alone, and
 * anything longer falls back to the full scan. Cells are filled lazily with Rust's conservative
 * bounds, so an entry is only left out where the f32 scan could never pick it.
 */

import { linearToOklab } from "../color.ts";
import { cbrt } from "../math/detmath.ts";
import { f32 } from "../math/f32.ts";
import type { ColorSpace } from "../types.ts";
import type { Palette } from "./palette.ts";

/** Grid cells per axis. */
const GRID = 32;
/** A sample's cell along one axis comes from the top bits of its f32 pattern: 32 keys per octave. */
const KEY_SHIFT = 18;
const KEY_COUNT = 1 << (32 - KEY_SHIFT);
/** Keys above 1.0's key, and every negative key, are OUTSIDE. */
const KEY_ONE = 0x3f800000 >>> KEY_SHIFT;
const OUTSIDE = 0x80;
/** Longest candidate list a cell stores. */
const MAX_SHORTLIST = 7;
/** Candidate sets larger than this are not pruned pairwise. */
const MAX_PRUNE_SET = 16;
const UNSET = 0;
const FULL_SCAN = 0xff;
const CELLS = GRID * GRID * GRID;

/** Bound on the f32 Oklab conversion's error per coordinate (nearest.rs OKLAB_ERROR). */
const OKLAB_ERROR = 1e-4;
/** Bound on the relative rounding error of an f32 squared distance. */
const DISTANCE_ERROR = 1e-5;
/** fast_cbrt_nonneg returns zero at or below this input. */
const CBRT_ZERO_BELOW = 1e-12;

/** The f32 coefficients of LinearRgb::to_oklab, as f64. */
const LMS_FROM_LINEAR = [
  [f32(0.41222147), f32(0.53633255), f32(0.051445995)],
  [f32(0.2119035), f32(0.6806995), f32(0.10739696)],
  [f32(0.08830246), f32(0.28171884), f32(0.6299787)],
];
const OKLAB_FROM_LMS = [
  [f32(0.21045426), f32(0.7936178), f32(-0.004072047)],
  [f32(1.9779985), f32(-2.4285922), f32(0.4505937)],
  [f32(0.025904037), f32(0.78277177), f32(-0.80867577)],
];

/** How one axis of the working space is cut into GRID cells. */
interface Axis {
  /** Cell of every key, or OUTSIDE. */
  cellOfKey: Uint8Array;
  /** edges[c]..=edges[c + 1] contains every sample of cell c. */
  edges: Float64Array;
}

const KEY_BITS = new Uint32Array(1);
const KEY_F32 = new Float32Array(KEY_BITS.buffer);

/** Axis::new: cells evenly sized after `spacing` (monotonic, 0..=1 onto 0..=1). */
function makeAxis(spacing: (v: number) => number): Axis {
  const cellOfKey = new Uint8Array(KEY_COUNT).fill(OUTSIDE);
  const edges = new Float64Array(GRID + 1).fill(1);
  edges[0] = 0;
  let previous = 0;
  for (let key = 0; key <= KEY_ONE; key++) {
    KEY_BITS[0] = key << KEY_SHIFT;
    const lowest = KEY_F32[0];
    const cell = Math.min(Math.trunc(spacing(lowest) * GRID), GRID - 1);
    for (let e = previous + 1; e <= cell; e++) edges[e] = lowest;
    previous = cell;
    cellOfKey[key] = cell;
  }
  return { cellOfKey, edges };
}

let cbrtAxis: Axis | undefined;
let uniformAxis: Axis | undefined;

const SAMPLE = new Float32Array(3);
const SAMPLE_BITS = new Uint32Array(SAMPLE.buffer);
const TARGET = new Float32Array(3);

/**
 * Nearest-palette-colour lookups for one palette and colour space. `nearest` takes a
 * working-space sample (linear light for oklab and linear, normalized sRGB for srgb) and returns
 * exactly what Palette.nearestIndexFromLinear / nearestIndexFromSrgb return for it.
 */
export class Matcher {
  /** Largest palette whose indices fit the u8 cell encoding; larger ones always scan. */
  static readonly MAX_PALETTE = 256;

  readonly #palette: Palette;
  readonly #space: ColorSpace;
  /** Candidate count per cell (UNSET until filled, FULL_SCAN when too many), or null without a grid. */
  readonly #lens: Uint8Array | null;
  /** MAX_SHORTLIST candidate indices per cell, ascending. */
  readonly #indices: Uint8Array;
  readonly #cellOfKey: Uint8Array;
  readonly #edges: Float64Array;
  /** The colour table the shortlist scan measures against. */
  readonly #table: Float32Array;

  constructor(palette: Palette, space: ColorSpace) {
    this.#palette = palette;
    this.#space = space;
    const axis = space === "srgb" ? (uniformAxis ??= makeAxis((v) => v)) : (cbrtAxis ??= makeAxis(cbrt));
    this.#cellOfKey = axis.cellOfKey;
    this.#edges = axis.edges;
    const grid = palette.length <= Matcher.MAX_PALETTE;
    this.#lens = grid ? new Uint8Array(CELLS) : null;
    this.#indices = new Uint8Array(grid ? CELLS * MAX_SHORTLIST : 0);
    this.#table = space === "oklab" ? palette.oklab : space === "linear" ? palette.linear : palette.srgb;
  }

  /** Index of the palette colour closest to the working-space sample (r, g, b). */
  nearest(r: number, g: number, b: number): number {
    const lens = this.#lens;
    if (lens !== null) {
      SAMPLE[0] = r;
      SAMPLE[1] = g;
      SAMPLE[2] = b;
      const keys = this.#cellOfKey;
      const cx = keys[SAMPLE_BITS[0] >>> KEY_SHIFT];
      const cy = keys[SAMPLE_BITS[1] >>> KEY_SHIFT];
      const cz = keys[SAMPLE_BITS[2] >>> KEY_SHIFT];
      // `<= 1` rejects the values that share 1.0's key, and NaN.
      if (((cx | cy | cz) & OUTSIDE) === 0 && r <= 1 && g <= 1 && b <= 1) {
        const index = cx | (cy << 5) | (cz << 10);
        const len = lens[index];
        if (len === 1) return this.#indices[index * MAX_SHORTLIST];
        return this.#nearestInCell(r, g, b, index, len);
      }
    }
    return this.#scanAll(r, g, b);
  }

  #nearestInCell(r: number, g: number, b: number, index: number, len: number): number {
    if (len === UNSET) len = this.#fillCell(index);
    if (len === 1) return this.#indices[index * MAX_SHORTLIST];
    if (len === FULL_SCAN) return this.#scanAll(r, g, b);
    return this.#scanShortlist(r, g, b, index, len);
  }

  /** The reference full scan. */
  #scanAll(r: number, g: number, b: number): number {
    return this.#space === "srgb"
      ? this.#palette.nearestIndexFromSrgb(r, g, b)
      : this.#palette.nearestIndexFromLinear(r, g, b, this.#space);
  }

  /** The reference scan restricted to a cell's candidates: same distances, first minimum wins. */
  #scanShortlist(r: number, g: number, b: number, index: number, len: number): number {
    if (this.#space === "oklab") {
      linearToOklab(r, g, b, TARGET);
      r = TARGET[0];
      g = TARGET[1];
      b = TARGET[2];
    }
    const table = this.#table;
    const indices = this.#indices;
    let best = 0;
    let bestDist = Infinity;
    for (let slot = index * MAX_SHORTLIST, end = slot + len; slot < end; slot++) {
      const idx = indices[slot];
      const o = idx * 3;
      const dr = f32(r - table[o]);
      const dg = f32(g - table[o + 1]);
      const db = f32(b - table[o + 2]);
      const d = f32(f32(f32(dr * dr) + f32(dg * dg)) + f32(db * db));
      if (d < bestDist) {
        bestDist = d;
        best = idx;
      }
    }
    return best;
  }

  /**
   * Matcher::fill_cell: which entries the full scan can return for samples in cell `index`. For
   * entries k and j, d_k - d_j is linear in the matching-space position t; for Oklab t is bounded
   * linearly in the sample through the cube root's tangent and chord. Entry k rules j out when
   * that difference stays below zero by more than f32 rounding could contribute.
   */
  #fillCell(index: number): number {
    const edges = this.#edges;
    const cx = index % GRID;
    const cy = Math.floor(index / GRID) % GRID;
    const cz = Math.floor(index / (GRID * GRID));
    const lo = [edges[cx], edges[cy], edges[cz]];
    const hi = [edges[cx + 1], edges[cy + 1], edges[cz + 1]];
    const center = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
    const points = this.#table;
    const n = points.length / 3;
    const oklab = this.#space === "oklab" ? new OklabCell(lo, hi, center) : null;

    let tLo = lo;
    let tHi = hi;
    let tCenter = center;
    if (oklab) [tLo, tHi, tCenter] = oklab.matchingSpaceBox();
    const farthest = new Float64Array(n);
    const norms = new Float64Array(n);
    for (let p = 0; p < n; p++) {
      let far = 0;
      for (let axis = 0; axis < 3; axis++) {
        const a = tLo[axis] - points[p * 3 + axis];
        const c = tHi[axis] - points[p * 3 + axis];
        far += Math.max(a * a, c * c);
      }
      farthest[p] = far;
      const x = points[p * 3];
      const y = points[p * 3 + 1];
      const z = points[p * 3 + 2];
      norms[p] = x * x + y * y + z * z;
    }

    const bound = { constant: 0, slope: [0, 0, 0], rounding: 0 };
    const diff = [0, 0, 0];
    const rulesOut = (k: number, j: number): boolean => {
      diff[0] = points[k * 3] - points[j * 3];
      diff[1] = points[k * 3 + 1] - points[j * 3 + 1];
      diff[2] = points[k * 3 + 2] - points[j * 3 + 2];
      if (oklab) {
        oklab.linearBound(diff, bound);
      } else {
        bound.constant = 0;
        bound.slope[0] = -2 * diff[0];
        bound.slope[1] = -2 * diff[1];
        bound.slope[2] = -2 * diff[2];
        bound.rounding = 0;
      }
      let maxGap = norms[k] - norms[j] + bound.constant + bound.rounding;
      for (let axis = 0; axis < 3; axis++) maxGap += Math.max(bound.slope[axis] * lo[axis], bound.slope[axis] * hi[axis]);
      return maxGap < -DISTANCE_ERROR * (farthest[k] + farthest[j]) - 1e-12;
    };

    let anchor = 0;
    let anchorDist = Infinity;
    for (let p = 0; p < n; p++) {
      const d0 = tCenter[0] - points[p * 3];
      const d1 = tCenter[1] - points[p * 3 + 1];
      const d2 = tCenter[2] - points[p * 3 + 2];
      const d = d0 * d0 + d1 * d1 + d2 * d2;
      if (d < anchorDist) {
        anchorDist = d;
        anchor = p;
      }
    }
    const candidates: number[] = [];
    for (let j = 0; j < n; j++) if (j === anchor || !rulesOut(anchor, j)) candidates.push(j);
    if (candidates.length > 2 && candidates.length <= MAX_PRUNE_SET) {
      let i = 0;
      while (i < candidates.length) {
        const j = candidates[i];
        if (candidates.some((k) => k !== j && rulesOut(k, j))) candidates.splice(i, 1);
        else i++;
      }
    }

    const lens = this.#lens!;
    if (candidates.length > MAX_SHORTLIST) {
      lens[index] = FULL_SCAN;
      return FULL_SCAN;
    }
    this.#indices.set(candidates, index * MAX_SHORTLIST);
    lens[index] = candidates.length;
    return candidates.length;
  }
}

/** Per-cell data for bounding Oklab distance differences linearly in the sample (nearest.rs OklabCell). */
class OklabCell {
  /** Per LMS response u: cbrt(u) <= tangentOffset + tangentSlope * u. */
  readonly tangentOffset: number[] = [0, 0, 0];
  readonly tangentSlope: number[] = [0, 0, 0];
  /** Per LMS response u: cbrt(u) >= chordOffset + chordSlope * u. */
  readonly chordOffset: number[] = [0, 0, 0];
  readonly chordSlope: number[] = [0, 0, 0];
  readonly qLo: number[] = [0, 0, 0];
  readonly qHi: number[] = [0, 0, 0];
  readonly qCenter: number[] = [0, 0, 0];
  /** How far fast_cbrt_nonneg can fall below the exact cube root by snapping to zero. */
  readonly snap: number[] = [0, 0, 0];

  constructor(lo: number[], hi: number[], center: number[]) {
    for (let k = 0; k < 3; k++) {
      const row = LMS_FROM_LINEAR[k];
      const uLo = row[0] * lo[0] + row[1] * lo[1] + row[2] * lo[2];
      const uHi = row[0] * hi[0] + row[1] * hi[1] + row[2] * hi[2];
      const uCenter = row[0] * center[0] + row[1] * center[1] + row[2] * center[2];
      const qLo = cbrt(uLo);
      const qHi = cbrt(uHi);
      const qCenter = cbrt(uCenter);
      const tangentSlope = 1 / (3 * qCenter * qCenter);
      const chordSlope = (qHi - qLo) / (uHi - uLo);
      this.tangentOffset[k] = qCenter - tangentSlope * uCenter;
      this.tangentSlope[k] = tangentSlope;
      this.chordOffset[k] = qLo - chordSlope * uLo;
      this.chordSlope[k] = chordSlope;
      this.qLo[k] = qLo;
      this.qHi[k] = qHi;
      this.qCenter[k] = qCenter;
      if (uLo <= 2 * CBRT_ZERO_BELOW) this.snap[k] = cbrt(2 * CBRT_ZERO_BELOW);
    }
  }

  /** A box holding every Oklab position the f32 conversion can produce in this cell, and the cell center's exact position. */
  matchingSpaceBox(): [number[], number[], number[]] {
    const tLo = [0, 0, 0];
    const tHi = [0, 0, 0];
    const tCenter = [0, 0, 0];
    for (let axis = 0; axis < 3; axis++) {
      const row = OKLAB_FROM_LMS[axis];
      tLo[axis] = -OKLAB_ERROR;
      tHi[axis] = OKLAB_ERROR;
      for (let k = 0; k < 3; k++) {
        const coefficient = row[k];
        const a = coefficient * (this.qLo[k] - this.snap[k]);
        const b = coefficient * this.qHi[k];
        tLo[axis] += Math.min(a, b);
        tHi[axis] += Math.max(a, b);
        tCenter[axis] += coefficient * this.qCenter[k];
      }
    }
    return [tLo, tHi, tCenter];
  }

  /** For diff = c_k - c_j: constant, slope and rounding with -2 t . diff <= constant + slope . sample + rounding over the cell. */
  linearBound(diff: number[], out: { constant: number; slope: number[]; rounding: number }): void {
    let constant = 0;
    let s0 = 0;
    let s1 = 0;
    let s2 = 0;
    let rounding = 2 * OKLAB_ERROR * (Math.abs(diff[0]) + Math.abs(diff[1]) + Math.abs(diff[2]));
    for (let k = 0; k < 3; k++) {
      const row = LMS_FROM_LINEAR[k];
      const weight = -2 * (OKLAB_FROM_LMS[0][k] * diff[0] + OKLAB_FROM_LMS[1][k] * diff[1] + OKLAB_FROM_LMS[2][k] * diff[2]);
      let offset: number;
      let perResponse: number;
      if (weight >= 0) {
        offset = this.tangentOffset[k];
        perResponse = this.tangentSlope[k];
      } else {
        rounding += -weight * this.snap[k];
        offset = this.chordOffset[k];
        perResponse = this.chordSlope[k];
      }
      constant += weight * offset;
      s0 += weight * perResponse * row[0];
      s1 += weight * perResponse * row[1];
      s2 += weight * perResponse * row[2];
    }
    out.constant = constant;
    out.slope[0] = s0;
    out.slope[1] = s1;
    out.slope[2] = s2;
    out.rounding = rounding;
  }
}
