/**
 * Port of palette.rs extract_adaptive_palette / _from_frames / _from_images: deterministic
 * k-means++ in Oklab over up to ~8192 strided opaque samples, seeded by SplitMix64. Distances are
 * f32 and accumulators f64, in Rust's order; ties keep the first minimum like Rust's strict `<`.
 */

import { linearToOklab, linearToSrgbU8, oklabToLinear, SRGB_TO_LINEAR } from "../color.ts";
import { f32 } from "../math/f32.ts";
import { SplitMix64 } from "../math/splitmix.ts";
import type { Image, Rgb } from "../types.ts";
import { Palette, tooFewColors } from "./palette.ts";

const TARGET_SAMPLES = 8192;
const LLOYD_ITERATIONS = 14;
const MIN_SHIFT = f32(1e-6);
const WORDS = new Uint32Array(2);
const LIN = new Float32Array(3);

/** extract_adaptive_palette: a `count`-colour palette for one image. */
export function extractAdaptivePalette(img: Image, count: number, seed: number | bigint): Palette {
  return extractAdaptivePaletteFromFrames([img], count, seed);
}

/**
 * extract_adaptive_palette_from_frames: one shared `count`-colour palette across animation frames,
 * sampling every pixel whose index across all frames is a multiple of the stride.
 */
export function extractAdaptivePaletteFromFrames(frames: readonly Image[], count: number, seed: number | bigint): Palette {
  if (count < 2) throw tooFewColors(count);

  let total = 0;
  for (const img of frames) total += img.width * img.height;
  const stride = Math.max(Math.floor(total / TARGET_SAMPLES), 1);
  const samples = new Float32Array(Math.ceil(total / stride) * 3);
  let n = 0;
  let frameStart = 0;
  for (const img of frames) {
    const len = img.data.length >> 2;
    n = sampleFrame(img.data, len, (stride - (frameStart % stride)) % stride, stride, samples, n);
    frameStart += len;
  }
  if (n === 0) return Palette.byName("bw");

  const k = Math.min(count, n);
  const cent = new Float32Array(k * 3);
  const kc = seedCentroids(samples, n, k, new SplitMix64(seed, 0x9e3779b9, 0x7f4a7c15), cent);

  const sums = new Float64Array(kc * 3);
  const counts = new Int32Array(kc);
  for (let iter = 0; iter < LLOYD_ITERATIONS; iter++) {
    sums.fill(0);
    counts.fill(0);
    assignSamples(samples, n, cent, kc, sums, counts);
    if (moveCentroids(cent, kc, sums, counts) < MIN_SHIFT) break;
  }

  const order = Array.from({ length: kc }, (_, i) => i).sort((i, j) => totalCmp(cent[i * 3], cent[j * 3]));
  let colors: Rgb[] = [];
  for (const i of order) {
    oklabToLinear(cent[i * 3], cent[i * 3 + 1], cent[i * 3 + 2], LIN);
    const r = linearToSrgbU8(LIN[0]);
    const g = linearToSrgbU8(LIN[1]);
    const b = linearToSrgbU8(LIN[2]);
    if (!colors.some((c) => c.r === r && c.g === g && c.b === b)) colors.push({ r, g, b });
  }
  if (colors.length < 2) {
    colors = [
      { r: 0, g: 0, b: 0 },
      { r: 255, g: 255, b: 255 },
    ];
  }
  return new Palette(`auto-${count}`, `Adaptive ${colors.length}-color palette extracted via Oklab k-means++`, colors);
}

/*
 * The phases below are separate functions so each hot loop is optimized on its own with complete
 * type feedback; one long function with several loops keeps deoptimizing in V8.
 */

/** Oklab of every `stride`-th pixel from `first` with alpha >= 16, appended at sample `n`; returns the new count. */
function sampleFrame(px: Uint8Array, len: number, first: number, stride: number, samples: Float32Array, n: number): number {
  for (let i = first; i < len; i += stride) {
    const o = i << 2;
    if (px[o + 3] >= 16) {
      linearToOklab(SRGB_TO_LINEAR[px[o]], SRGB_TO_LINEAR[px[o + 1]], SRGB_TO_LINEAR[px[o + 2]], samples, n * 3);
      n++;
    }
  }
  return n;
}

/** k-means++ initialization; returns how many centroids it placed (fewer than `k` once every sample is covered). */
function seedCentroids(samples: Float32Array, n: number, k: number, rng: SplitMix64, cent: Float32Array): number {
  rng.nextU64(WORDS);
  let pick = (((WORDS[0] % n) * 4294967296 + WORDS[1]) % n) * 3;
  let cl = samples[pick];
  let ca = samples[pick + 1];
  let cb = samples[pick + 2];
  cent[0] = cl;
  cent[1] = ca;
  cent[2] = cb;
  let kc = 1;
  const minDists = new Float32Array(n).fill(Infinity);
  for (let step = 1; step < k; step++) {
    let sum = 0;
    for (let s = 0, o = 0; s < n; s++, o += 3) {
      const dl = f32(samples[o] - cl);
      const da = f32(samples[o + 1] - ca);
      const db = f32(samples[o + 2] - cb);
      const cand = f32(f32(f32(dl * dl) + f32(da * da)) + f32(db * db));
      let d = minDists[s];
      if (cand < d) {
        minDists[s] = cand;
        d = cand;
      }
      sum += d;
    }
    if (sum <= 1e-12) break;
    const threshold = rng.nextF64() * sum;
    let acc = 0;
    let chosen = n - 1;
    for (let s = 0; s < n; s++) {
      acc += minDists[s];
      if (acc >= threshold) {
        chosen = s;
        break;
      }
    }
    pick = chosen * 3;
    cl = samples[pick];
    ca = samples[pick + 1];
    cb = samples[pick + 2];
    cent[kc * 3] = cl;
    cent[kc * 3 + 1] = ca;
    cent[kc * 3 + 2] = cb;
    kc++;
  }
  return kc;
}

/** One Lloyd assignment pass: add every sample to its nearest centroid's sums (first minimum wins). */
function assignSamples(samples: Float32Array, n: number, cent: Float32Array, kc: number, sums: Float64Array, counts: Int32Array): void {
  const end = n * 3;
  for (let o = 0; o < end; o += 3) {
    const sl = samples[o];
    const sa = samples[o + 1];
    const sb = samples[o + 2];
    let best = 0;
    let bestD = Infinity;
    for (let c = 0, q = 0; c < kc; c++, q += 3) {
      const dl = f32(sl - cent[q]);
      const da = f32(sa - cent[q + 1]);
      const db = f32(sb - cent[q + 2]);
      const d = f32(f32(f32(dl * dl) + f32(da * da)) + f32(db * db));
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    const q = best * 3;
    sums[q] += sl;
    sums[q + 1] += sa;
    sums[q + 2] += sb;
    counts[best]++;
  }
}

/** Move each non-empty centroid to its mean; returns the largest squared move. */
function moveCentroids(cent: Float32Array, kc: number, sums: Float64Array, counts: Int32Array): number {
  let maxShift = 0;
  for (let c = 0, q = 0; c < kc; c++, q += 3) {
    if (counts[c] === 0) continue;
    const inv = 1 / counts[c];
    const nl = f32(sums[q] * inv);
    const na = f32(sums[q + 1] * inv);
    const nb = f32(sums[q + 2] * inv);
    const dl = f32(cent[q] - nl);
    const da = f32(cent[q + 1] - na);
    const db = f32(cent[q + 2] - nb);
    const shift = f32(f32(f32(dl * dl) + f32(da * da)) + f32(db * db));
    if (shift > maxShift) maxShift = shift;
    cent[q] = nl;
    cent[q + 1] = na;
    cent[q + 2] = nb;
  }
  return maxShift;
}

/** f32::total_cmp for the finite values k-means produces: -0 sorts before +0. */
function totalCmp(a: number, b: number): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return (Object.is(b, -0) ? 1 : 0) - (Object.is(a, -0) ? 1 : 0);
}
