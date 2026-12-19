/**
 * Ordered dithering with a threshold screen (dither.rs ordered_dither): the Bayer matrices, the
 * halftone, clustered-dot, line and crosshatch rank tables, and the 64x64 blue-noise mask. Each
 * pixel's sample is its working value plus `(threshold + jitter) * spread * strength + bias`;
 * without noise the jitter is 0.0, so that offset is fixed per screen cell and computed once.
 */

import { clamp, f32 } from "../math/f32.ts";
import { SplitMix64 } from "../math/splitmix.ts";
import type { Palette } from "../palette/palette.ts";
import type { Image, ResolvedRecipe } from "../types.ts";
import { newImage } from "../types.ts";
import { paletteBytes, reseedRow, seedHalves, workTable } from "./shared.ts";

/** A square threshold matrix in [0, 1), row-major, `size` cells a side. */
interface Screen {
  matrix: Float32Array;
  size: number;
}

const HALF = f32(0.5);
const NOISE_MIN = f32(1e-5);

/** bayer_matrix: the normalized `n x n` Bayer matrix (`n` a power of two). */
export function bayerMatrix(n: number): Float32Array {
  let mat = new Uint32Array(n * n);
  let size = 1;
  while (size < n) {
    const next = size * 2;
    const nextMat = new Uint32Array(next * next);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const base = mat[y * size + x] * 4;
        nextMat[y * next + x] = base;
        nextMat[y * next + (x + size)] = base + 2;
        nextMat[(y + size) * next + x] = base + 3;
        nextMat[(y + size) * next + (x + size)] = base + 1;
      }
    }
    mat = nextMat;
    size = next;
  }
  const denom = n * n;
  const out = new Float32Array(n * n);
  for (let i = 0; i < out.length; i++) out[i] = f32(f32(mat[i] + HALF) / denom);
  return out;
}

/** normalize_rank_64 / normalize_rank_16: `(rank + 0.5) / len`. */
function normalizeRank(ranks: readonly number[]): Float32Array {
  const out = new Float32Array(ranks.length);
  for (let i = 0; i < ranks.length; i++) out[i] = f32(f32(ranks[i] + HALF) / ranks.length);
  return out;
}

const HALFTONE_8X8 = normalizeRank([
  24, 10, 12, 26, 35, 47, 49, 37, 8, 0, 2, 14, 45, 59, 61, 51, 22, 6, 4, 16, 43, 57, 63, 53, 30, 20, 18, 28, 33, 41, 55, 39, 34, 46, 48, 36,
  25, 11, 13, 27, 44, 58, 60, 50, 9, 1, 3, 15, 42, 56, 62, 52, 23, 7, 5, 17, 32, 40, 54, 38, 31, 21, 19, 29,
]);

const CLUSTERED_4X4 = normalizeRank([12, 5, 6, 13, 4, 0, 1, 7, 11, 3, 2, 8, 15, 10, 9, 14]);

const DIAGONAL_8X8 = normalizeRank([
  0, 8, 16, 24, 32, 40, 48, 56, 57, 1, 9, 17, 25, 33, 41, 49, 50, 58, 2, 10, 18, 26, 34, 42, 43, 51, 59, 3, 11, 19, 27, 35, 36, 44, 52, 60,
  4, 12, 20, 28, 29, 37, 45, 53, 61, 5, 13, 21, 22, 30, 38, 46, 54, 62, 6, 14, 15, 23, 31, 39, 47, 55, 63, 7,
]);

const HORIZONTAL_8X8 = normalizeRank([
  56, 58, 60, 62, 63, 61, 59, 57, 40, 42, 44, 46, 47, 45, 43, 41, 24, 26, 28, 30, 31, 29, 27, 25, 8, 10, 12, 14, 15, 13, 11, 9, 0, 2, 4, 6,
  7, 5, 3, 1, 16, 18, 20, 22, 23, 21, 19, 17, 32, 34, 36, 38, 39, 37, 35, 33, 48, 50, 52, 54, 55, 53, 51, 49,
]);

const VERTICAL_8X8 = normalizeRank([
  56, 40, 24, 8, 0, 16, 32, 48, 58, 42, 26, 10, 2, 18, 34, 50, 60, 44, 28, 12, 4, 20, 36, 52, 62, 46, 30, 14, 6, 22, 38, 54, 63, 47, 31, 15,
  7, 23, 39, 55, 61, 45, 29, 13, 5, 21, 37, 53, 59, 43, 27, 11, 3, 19, 35, 51, 57, 41, 25, 9, 1, 17, 33, 49,
]);

const CROSSHATCH_8X8 = normalizeRank([
  0, 16, 32, 48, 24, 49, 33, 17, 18, 1, 19, 34, 50, 35, 25, 51, 36, 20, 2, 21, 37, 26, 52, 38, 53, 39, 22, 3, 27, 40, 54, 55, 28, 56, 41,
  23, 4, 12, 42, 57, 58, 29, 59, 43, 13, 5, 14, 44, 45, 60, 30, 61, 46, 15, 6, 11, 10, 47, 62, 31, 63, 9, 8, 7,
]);

const SCREENS: Record<string, Screen> = {
  bayer2: { matrix: bayerMatrix(2), size: 2 },
  bayer4: { matrix: bayerMatrix(4), size: 4 },
  bayer8: { matrix: bayerMatrix(8), size: 8 },
  bayer16: { matrix: bayerMatrix(16), size: 16 },
  halftone: { matrix: HALFTONE_8X8, size: 8 },
  "clustered-dot": { matrix: CLUSTERED_4X4, size: 4 },
  "diagonal-lines": { matrix: DIAGONAL_8X8, size: 8 },
  "horizontal-lines": { matrix: HORIZONTAL_8X8, size: 8 },
  "vertical-lines": { matrix: VERTICAL_8X8, size: 8 },
  crosshatch: { matrix: CROSSHATCH_8X8, size: 8 },
};

/** The threshold screen an ordered algorithm uses, or null when the algorithm is not ordered. */
export async function orderedScreen(algorithm: string): Promise<Screen | null> {
  if (algorithm === "blue-noise") return { matrix: (await import("./blue-noise.ts")).blueNoise64(), size: 64 };
  return Object.hasOwn(SCREENS, algorithm) ? SCREENS[algorithm] : null;
}

/** `img` holds rows `y0..` of the whole image (a band for a worker); screens and seeds follow the whole-image row. */
export function orderedDither(img: Image, palette: Palette, opts: ResolvedRecipe["dither"], screen: Screen, y0 = 0): Image {
  const w = img.width;
  const h = img.height;
  const src = img.data;
  const out = newImage(w, h);
  const dst = out.data;
  const matrix = screen.matrix;
  const size = screen.size;
  const space = opts.color_space;
  const spread = palette.orderedSpread(space);
  const s0 = spread[0];
  const s1 = spread[1];
  const s2 = spread[2];
  const strength = clamp(opts.strength, 0, 1.5);
  const bias = clamp(opts.bias, -0.5, 0.5);
  const noise = clamp(opts.noise, 0, 0.5);
  const scale = Math.max(opts.pattern_scale, 1);
  const toWork = workTable(space);
  const rgb = paletteBytes(palette);
  const matcher = palette.matcher(space);
  const cols = new Int32Array(w);
  for (let x = 0; x < w; x++) cols[x] = (Math.floor(x / scale) + opts.pattern_offset[0]) % size;
  const oy = opts.pattern_offset[1];

  if (noise > NOISE_MIN) {
    const [seedHi, seedLo] = seedHalves(opts.seed);
    const baseHi = seedHi ^ 0xba7e2026;
    const baseLo = seedLo ^ 0x11210001;
    const rng = new SplitMix64(0);
    for (let y = 0; y < h; y++) {
      const row = ((Math.floor((y0 + y) / scale) + oy) % size) * size;
      reseedRow(rng, baseHi, baseLo, 0x9e3779b9, 0x7f4a7c15, y0 + y);
      for (let x = 0, p = y * w * 4; x < w; x++, p += 4) {
        const alpha = src[p + 3];
        if (alpha === 0) continue;
        const threshold = f32(matrix[row + cols[x]] - HALF);
        const jitter = f32(f32(rng.nextF32() - HALF) * noise);
        const t = f32(threshold + jitter);
        const idx = matcher.nearest(
          clamp(f32(f32(toWork[src[p]] + f32(f32(t * s0) * strength)) + bias), 0, 1),
          clamp(f32(f32(toWork[src[p + 1]] + f32(f32(t * s1) * strength)) + bias), 0, 1),
          clamp(f32(f32(toWork[src[p + 2]] + f32(f32(t * s2) * strength)) + bias), 0, 1),
        );
        const c = idx * 3;
        dst[p] = rgb[c];
        dst[p + 1] = rgb[c + 1];
        dst[p + 2] = rgb[c + 2];
        dst[p + 3] = alpha;
      }
    }
    return out;
  }

  const cells = size * size;
  const offsets = new Float32Array(cells * 3);
  for (let i = 0; i < cells; i++) {
    const t = f32(matrix[i] - HALF);
    offsets[i * 3] = f32(f32(t * s0) * strength);
    offsets[i * 3 + 1] = f32(f32(t * s1) * strength);
    offsets[i * 3 + 2] = f32(f32(t * s2) * strength);
  }
  const colOff = new Int32Array(w);
  for (let x = 0; x < w; x++) colOff[x] = cols[x] * 3;
  if (bias === 0) {
    for (let y = 0; y < h; y++) {
      const rowOff = ((Math.floor((y0 + y) / scale) + oy) % size) * size * 3;
      for (let x = 0, p = y * w * 4; x < w; x++, p += 4) {
        const alpha = src[p + 3];
        if (alpha === 0) continue;
        const o = rowOff + colOff[x];
        const r0 = f32(toWork[src[p]] + offsets[o]);
        const g0 = f32(toWork[src[p + 1]] + offsets[o + 1]);
        const b0 = f32(toWork[src[p + 2]] + offsets[o + 2]);
        const idx = matcher.nearest(r0 < 0 ? 0 : r0 > 1 ? 1 : r0, g0 < 0 ? 0 : g0 > 1 ? 1 : g0, b0 < 0 ? 0 : b0 > 1 ? 1 : b0);
        const c = idx * 3;
        dst[p] = rgb[c];
        dst[p + 1] = rgb[c + 1];
        dst[p + 2] = rgb[c + 2];
        dst[p + 3] = alpha;
      }
    }
  } else {
    for (let y = 0; y < h; y++) {
      const rowOff = ((Math.floor((y0 + y) / scale) + oy) % size) * size * 3;
      for (let x = 0, p = y * w * 4; x < w; x++, p += 4) {
        const alpha = src[p + 3];
        if (alpha === 0) continue;
        const o = rowOff + colOff[x];
        const r0 = f32(f32(toWork[src[p]] + offsets[o]) + bias);
        const g0 = f32(f32(toWork[src[p + 1]] + offsets[o + 1]) + bias);
        const b0 = f32(f32(toWork[src[p + 2]] + offsets[o + 2]) + bias);
        const idx = matcher.nearest(r0 < 0 ? 0 : r0 > 1 ? 1 : r0, g0 < 0 ? 0 : g0 > 1 ? 1 : g0, b0 < 0 ? 0 : b0 > 1 ? 1 : b0);
        const c = idx * 3;
        dst[p] = rgb[c];
        dst[p + 1] = rgb[c + 1];
        dst[p + 2] = rgb[c + 2];
        dst[p + 3] = alpha;
      }
    }
  }
  return out;
}
