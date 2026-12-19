/**
 * Nearest-palette-colour lookups (dith-core v0.8.1 src/nearest.rs). The reference scans live on
 * Palette; a Matcher returns exactly the index they return, but first looks the sample up in a
 * coarse 32x32x32 grid over the working space. Each cell lists the palette entries that can win
 * somewhere inside it: one entry answers without colour maths, a short list is scanned alone, and
 * anything longer falls back to the full scan. Cells are filled lazily with Rust's conservative
 * bounds, so an entry is only left out where the f32 scan could never pick it.
 */

import { fastCbrtNonneg } from "../color.ts";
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
const SNAP_CBRT = cbrt(2 * CBRT_ZERO_BELOW);

const L0 = f32(0.41222147), L1 = f32(0.53633255), L2 = f32(0.051445995);
const M0 = f32(0.2119035), M1 = f32(0.6806995), M2 = f32(0.10739696);
const S0 = f32(0.08830246), S1 = f32(0.28171884), S2 = f32(0.6299787);
const A0 = f32(0.21045426), A1 = f32(0.7936178), A2 = f32(0.004072047);
const B0 = f32(1.9779985), B1 = f32(2.4285922), B2 = f32(0.4505937);
const C0 = f32(0.025904037), C1 = f32(0.78277177), C2 = f32(0.80867577);

/** The f32 coefficients of LinearRgb::to_oklab, as f64. */
const LMS_FROM_LINEAR = [
  [L0, L1, L2],
  [M0, M1, M2],
  [S0, S1, S2],
];
const OKLAB_FROM_LMS = [
  [A0, A1, -A2],
  [B0, -B1, B2],
  [C0, C1, -C2],
];

/** How one axis of the working space is cut into GRID cells. */
interface Axis {
  cellOfKey: Uint8Array;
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

/** Reusable scratch buffers for zero-allocation `#fillCell`. */
const SCRATCH_LO = new Float64Array(3);
const SCRATCH_HI = new Float64Array(3);
const SCRATCH_CENTER = new Float64Array(3);
const SCRATCH_TLO = new Float64Array(3);
const SCRATCH_THI = new Float64Array(3);
const SCRATCH_TCENTER = new Float64Array(3);
const SCRATCH_FARTHEST = new Float64Array(256);
const SCRATCH_CANDIDATES = new Uint16Array(256);
const SCRATCH_TANGENT_OFF = new Float64Array(3);
const SCRATCH_TANGENT_SLOPE = new Float64Array(3);
const SCRATCH_CHORD_OFF = new Float64Array(3);
const SCRATCH_CHORD_SLOPE = new Float64Array(3);
const SCRATCH_SNAP = new Float64Array(3);

function initOklabCellScratch(): void {
  for (let k = 0; k < 3; k++) {
    const row = LMS_FROM_LINEAR[k];
    const uLo = row[0] * SCRATCH_LO[0] + row[1] * SCRATCH_LO[1] + row[2] * SCRATCH_LO[2];
    const uHi = row[0] * SCRATCH_HI[0] + row[1] * SCRATCH_HI[1] + row[2] * SCRATCH_HI[2];
    const uCenter = row[0] * SCRATCH_CENTER[0] + row[1] * SCRATCH_CENTER[1] + row[2] * SCRATCH_CENTER[2];
    const qLo = cbrt(uLo);
    const qHi = cbrt(uHi);
    const qCenter = cbrt(uCenter);
    const tangentSlope = 1 / (3 * qCenter * qCenter);
    const chordSlope = (qHi - qLo) / (uHi - uLo);
    SCRATCH_TANGENT_OFF[k] = qCenter - tangentSlope * uCenter;
    SCRATCH_TANGENT_SLOPE[k] = tangentSlope;
    SCRATCH_CHORD_OFF[k] = qLo - chordSlope * uLo;
    SCRATCH_CHORD_SLOPE[k] = chordSlope;
    SCRATCH_SNAP[k] = uLo <= 2 * CBRT_ZERO_BELOW ? SNAP_CBRT : 0;
    // Temporarily store qLo, qHi, qCenter in unused locals via second loop below? Keep 3 tiny arrays:
    SCRATCH_QLO[k] = qLo;
    SCRATCH_QHI[k] = qHi;
    SCRATCH_QCENTER[k] = qCenter;
  }
  for (let axis = 0; axis < 3; axis++) {
    const row = OKLAB_FROM_LMS[axis];
    let tLo = -OKLAB_ERROR;
    let tHi = OKLAB_ERROR;
    let tCenter = 0;
    for (let k = 0; k < 3; k++) {
      const coefficient = row[k];
      const a = coefficient * (SCRATCH_QLO[k] - SCRATCH_SNAP[k]);
      const b = coefficient * SCRATCH_QHI[k];
      tLo += a < b ? a : b;
      tHi += a > b ? a : b;
      tCenter += coefficient * SCRATCH_QCENTER[k];
    }
    SCRATCH_TLO[axis] = tLo;
    SCRATCH_THI[axis] = tHi;
    SCRATCH_TCENTER[axis] = tCenter;
  }
}

const SCRATCH_QLO = new Float64Array(3);
const SCRATCH_QHI = new Float64Array(3);
const SCRATCH_QCENTER = new Float64Array(3);

function rulesOut(points: Float32Array, norms: Float64Array, isOklab: boolean, k: number, j: number): boolean {
  const ko = k * 3;
  const jo = j * 3;
  const d0 = points[ko] - points[jo];
  const d1 = points[ko + 1] - points[jo + 1];
  const d2 = points[ko + 2] - points[jo + 2];
  let constant = 0;
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  let rounding = 0;
  if (isOklab) {
    rounding = 2 * OKLAB_ERROR * (Math.abs(d0) + Math.abs(d1) + Math.abs(d2));
    for (let m = 0; m < 3; m++) {
      const row = LMS_FROM_LINEAR[m];
      const weight = -2 * (OKLAB_FROM_LMS[0][m] * d0 + OKLAB_FROM_LMS[1][m] * d1 + OKLAB_FROM_LMS[2][m] * d2);
      let offset: number;
      let perResponse: number;
      if (weight >= 0) {
        offset = SCRATCH_TANGENT_OFF[m];
        perResponse = SCRATCH_TANGENT_SLOPE[m];
      } else {
        rounding += -weight * SCRATCH_SNAP[m];
        offset = SCRATCH_CHORD_OFF[m];
        perResponse = SCRATCH_CHORD_SLOPE[m];
      }
      constant += weight * offset;
      const wp = weight * perResponse;
      s0 += wp * row[0];
      s1 += wp * row[1];
      s2 += wp * row[2];
    }
  } else {
    s0 = -2 * d0;
    s1 = -2 * d1;
    s2 = -2 * d2;
  }
  const a0 = s0 * SCRATCH_LO[0], b0 = s0 * SCRATCH_HI[0];
  const a1 = s1 * SCRATCH_LO[1], b1 = s1 * SCRATCH_HI[1];
  const a2 = s2 * SCRATCH_LO[2], b2 = s2 * SCRATCH_HI[2];
  const maxGap = norms[k] - norms[j] + constant + rounding + (a0 > b0 ? a0 : b0) + (a1 > b1 ? a1 : b1) + (a2 > b2 ? a2 : b2);
  return maxGap < -DISTANCE_ERROR * (SCRATCH_FARTHEST[k] + SCRATCH_FARTHEST[j]) - 1e-12;
}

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
  readonly #isOklab: boolean;
  readonly #lens: Uint8Array | null;
  readonly #indices: Uint8Array;
  readonly #cellOfKey: Uint8Array;
  readonly #edges: Float64Array;
  readonly #table: Float32Array;
  readonly #norms: Float64Array;

  constructor(palette: Palette, space: ColorSpace) {
    this.#palette = palette;
    this.#space = space;
    this.#isOklab = space === "oklab";
    const axis = space === "srgb" ? (uniformAxis ??= makeAxis((v) => v)) : (cbrtAxis ??= makeAxis(cbrt));
    this.#cellOfKey = axis.cellOfKey;
    this.#edges = axis.edges;
    const grid = palette.length <= Matcher.MAX_PALETTE;
    this.#lens = grid ? new Uint8Array(CELLS) : null;
    this.#indices = new Uint8Array(grid ? CELLS * MAX_SHORTLIST : 0);
    const table = space === "oklab" ? palette.oklab : space === "linear" ? palette.linear : palette.srgb;
    this.#table = table;
    const n = palette.length;
    const norms = new Float64Array(grid ? n : 0);
    if (grid) {
      for (let p = 0; p < n; p++) {
        const o = p * 3;
        const x = table[o];
        const y = table[o + 1];
        const z = table[o + 2];
        norms[p] = x * x + y * y + z * z;
      }
    }
    this.#norms = norms;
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
      if (((cx | cy | cz) & OUTSIDE) === 0 && r <= 1 && g <= 1 && b <= 1) {
        const index = cx | (cy << 5) | (cz << 10);
        let len = lens[index];
        if (len === 1) return this.#indices[index * MAX_SHORTLIST];
        if (len === UNSET) {
          len = this.#fillCell(index);
          if (len === 1) return this.#indices[index * MAX_SHORTLIST];
        }
        if (len !== FULL_SCAN) return this.#scanShortlist(r, g, b, index * MAX_SHORTLIST, len);
      }
    }
    return this.#scanAll(r, g, b);
  }

  /** The reference full scan. */
  #scanAll(r: number, g: number, b: number): number {
    return this.#space === "srgb"
      ? this.#palette.nearestIndexFromSrgb(r, g, b)
      : this.#palette.nearestIndexFromLinear(r, g, b, this.#space);
  }

  /** The reference scan restricted to a cell's candidates: same distances, first minimum wins. */
  #scanShortlist(r: number, g: number, b: number, base: number, len: number): number {
    if (this.#isOklab) {
      const rr = r > 0 ? r : 0;
      const gg = g > 0 ? g : 0;
      const bb = b > 0 ? b : 0;
      const l_ = fastCbrtNonneg(f32(f32(f32(L0 * rr) + f32(L1 * gg)) + f32(L2 * bb)));
      const m_ = fastCbrtNonneg(f32(f32(f32(M0 * rr) + f32(M1 * gg)) + f32(M2 * bb)));
      const s_ = fastCbrtNonneg(f32(f32(f32(S0 * rr) + f32(S1 * gg)) + f32(S2 * bb)));
      r = f32(f32(f32(A0 * l_) + f32(A1 * m_)) - f32(A2 * s_));
      g = f32(f32(f32(B0 * l_) - f32(B1 * m_)) + f32(B2 * s_));
      b = f32(f32(f32(C0 * l_) + f32(C1 * m_)) - f32(C2 * s_));
    }
    const table = this.#table;
    const indices = this.#indices;
    if (len === 2) {
      const i0 = indices[base];
      const i1 = indices[base + 1];
      const o0 = i0 * 3;
      const o1 = i1 * 3;
      const dr0 = f32(r - table[o0]), dg0 = f32(g - table[o0 + 1]), db0 = f32(b - table[o0 + 2]);
      const dr1 = f32(r - table[o1]), dg1 = f32(g - table[o1 + 1]), db1 = f32(b - table[o1 + 2]);
      const d0 = f32(f32(f32(dr0 * dr0) + f32(dg0 * dg0)) + f32(db0 * db0));
      const d1 = f32(f32(f32(dr1 * dr1) + f32(dg1 * dg1)) + f32(db1 * db1));
      return d1 < d0 ? i1 : i0;
    }
    let best = 0;
    let bestDist = Infinity;
    for (let slot = base, end = base + len; slot < end; slot++) {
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

  /** Zero-allocation cell fill (nearest.rs Matcher::fill_cell). */
  #fillCell(index: number): number {
    const edges = this.#edges;
    const cx = index & 31;
    const cy = (index >>> 5) & 31;
    const cz = index >>> 10;
    SCRATCH_LO[0] = edges[cx];
    SCRATCH_LO[1] = edges[cy];
    SCRATCH_LO[2] = edges[cz];
    SCRATCH_HI[0] = edges[cx + 1];
    SCRATCH_HI[1] = edges[cy + 1];
    SCRATCH_HI[2] = edges[cz + 1];
    SCRATCH_CENTER[0] = (SCRATCH_LO[0] + SCRATCH_HI[0]) * 0.5;
    SCRATCH_CENTER[1] = (SCRATCH_LO[1] + SCRATCH_HI[1]) * 0.5;
    SCRATCH_CENTER[2] = (SCRATCH_LO[2] + SCRATCH_HI[2]) * 0.5;

    const points = this.#table;
    const norms = this.#norms;
    const n = points.length / 3;
    const isOklab = this.#isOklab;

    let tLo: Float64Array;
    let tHi: Float64Array;
    let tCenter: Float64Array;
    if (isOklab) {
      initOklabCellScratch();
      tLo = SCRATCH_TLO;
      tHi = SCRATCH_THI;
      tCenter = SCRATCH_TCENTER;
    } else {
      tLo = SCRATCH_LO;
      tHi = SCRATCH_HI;
      tCenter = SCRATCH_CENTER;
    }

    const tLo0 = tLo[0], tLo1 = tLo[1], tLo2 = tLo[2];
    const tHi0 = tHi[0], tHi1 = tHi[1], tHi2 = tHi[2];
    const tc0 = tCenter[0], tc1 = tCenter[1], tc2 = tCenter[2];

    let anchor = 0;
    let anchorDist = Infinity;
    for (let p = 0, o = 0; p < n; p++, o += 3) {
      const px = points[o];
      const py = points[o + 1];
      const pz = points[o + 2];
      const ax = tLo0 - px, bx = tHi0 - px;
      const ay = tLo1 - py, by = tHi1 - py;
      const az = tLo2 - pz, bz = tHi2 - pz;
      const fx = ax * ax, gx = bx * bx;
      const fy = ay * ay, gy = by * by;
      const fz = az * az, gz = bz * bz;
      SCRATCH_FARTHEST[p] = (fx > gx ? fx : gx) + (fy > gy ? fy : gy) + (fz > gz ? fz : gz);
      const d0 = tc0 - px;
      const d1 = tc1 - py;
      const d2 = tc2 - pz;
      const d = d0 * d0 + d1 * d1 + d2 * d2;
      if (d < anchorDist) {
        anchorDist = d;
        anchor = p;
      }
    }

    let count = 0;
    for (let j = 0; j < n; j++) {
      if (j === anchor || !rulesOut(points, norms, isOklab, anchor, j)) {
        SCRATCH_CANDIDATES[count++] = j;
      }
    }
    if (count > 2 && count <= MAX_PRUNE_SET) {
      let i = 0;
      while (i < count) {
        const j = SCRATCH_CANDIDATES[i];
        let eliminated = false;
        for (let m = 0; m < count; m++) {
          const k = SCRATCH_CANDIDATES[m];
          if (k !== j && rulesOut(points, norms, isOklab, k, j)) {
            eliminated = true;
            break;
          }
        }
        if (eliminated) {
          count--;
          for (let s = i; s < count; s++) SCRATCH_CANDIDATES[s] = SCRATCH_CANDIDATES[s + 1];
        } else {
          i++;
        }
      }
    }

    const lens = this.#lens!;
    if (count > MAX_SHORTLIST) {
      lens[index] = FULL_SCAN;
      return FULL_SCAN;
    }
    const base = index * MAX_SHORTLIST;
    const indices = this.#indices;
    for (let i = 0; i < count; i++) indices[base + i] = SCRATCH_CANDIDATES[i];
    lens[index] = count;
    return count;
  }
}
