/**
 * Port of dith-core v0.8.1 src/ink.rs: solid ink and clean paper. The darkest tones and the
 * source's outlines become the darkest palette colour, the lightest tones the lightest, on top of
 * any dither algorithm. The masks come from the prepared (pre-dither) image in integer fixed point,
 * so they depend only on the source pixels and the settings.
 */

import { expF64 } from "./math/detmath.ts";
import { f32, round } from "./math/f32.ts";
import type { Palette } from "./palette/palette.ts";
import type { Image, ResolvedRecipe, Rgb } from "./types.ts";

/** SolidInk: every field is off when unset. */
export type SolidInk = Pick<ResolvedRecipe["dither"], "ink_below" | "paper_above" | "ink_lines">;

/** Row-major per-pixel decisions (1 = set) for one image; `ink` wins over `paper` where both are set. */
export interface InkMasks {
  ink: Uint8Array;
  paper: Uint8Array;
}

/** Long side, in pixels, at which outline detection blurs with a 3 px Gaussian. */
const REFERENCE_LONG_SIDE = 3024;
/** Fixed-point scale for blur weights and blurred luminance. */
const FIXED_ONE = 65536;

/** SolidInk::is_active: whether any setting would change a render. */
export function inkActive(settings: SolidInk): boolean {
  return (
    (settings.ink_below != null && settings.ink_below > 0) ||
    (settings.paper_above != null && settings.paper_above < 1) ||
    (settings.ink_lines != null && settings.ink_lines > 0)
  );
}

/**
 * InkMasks::compute: the ink mask (dark tones or outlines, cleaned with a 3x3 median) and the paper
 * mask (light tones) from the prepared pre-dither image.
 */
export function computeInkMasks(img: Image, settings: SolidInk): InkMasks {
  const w = img.width;
  const h = img.height;
  const n = w * h;
  const px = img.data;
  const luma = new Uint8Array(n);
  for (let i = 0, o = 0; i < n; i++, o += 4) luma[i] = Math.floor((2126 * px[o] + 7152 * px[o + 1] + 722 * px[o + 2] + 5000) / 10000);

  let ink: Uint8Array = new Uint8Array(n);
  let anyInk = false;
  const below = settings.ink_below;
  if (below != null && below > 0) {
    const limit = f32(below * 255);
    for (let i = 0; i < n; i++) {
      if (luma[i] < limit) {
        ink[i] = 1;
        anyInk = true;
      }
    }
  }
  const lines = settings.ink_lines;
  if (lines != null && lines > 0) anyInk = outlineMask(luma, w, h, lines, ink) || anyInk;
  if (anyInk) ink = median3(ink, w, h);

  const paper = new Uint8Array(n);
  const above = settings.paper_above;
  if (above != null && above < 1) {
    const limit = f32(above * 255);
    for (let i = 0; i < n; i++) if (luma[i] > limit) paper[i] = 1;
  }
  return { ink, paper };
}

/** apply_solid_ink: force masked pixels of `dithered` (in place) to ink or paper. `source` is the image that was dithered. */
export function applySolidInk(source: Image, dithered: Image, palette: Palette, settings: SolidInk): void {
  if (!inkActive(settings) || palette.length === 0) return;
  const masks = computeInkMasks(source, settings);
  const [inkColor, paperColor] = inkAndPaper(palette);
  const { ink, paper } = masks;
  const out = dithered.data;
  const n = dithered.width * dithered.height;
  for (let i = 0, o = 0; i < n; i++, o += 4) {
    if (out[o + 3] === 0) continue;
    const color = ink[i] ? inkColor : paper[i] ? paperColor : undefined;
    if (color === undefined) continue;
    out[o] = color.r;
    out[o + 1] = color.g;
    out[o + 2] = color.b;
  }
}

/** ink_and_paper: the darkest (first minimum) and lightest (last maximum) palette colours by Oklab lightness. */
export function inkAndPaper(palette: Palette): [Rgb, Rgb] {
  const colors = palette.colors;
  if (colors.length === 0)
    return [
      { r: 0, g: 0, b: 0 },
      { r: 255, g: 255, b: 255 },
    ];
  const lightness = palette.oklab;
  let ink = 0;
  let paper = 0;
  for (let i = 1; i < colors.length; i++) {
    if (totalCmp(lightness[i * 3], lightness[ink * 3]) < 0) ink = i;
    if (totalCmp(lightness[i * 3], lightness[paper * 3]) >= 0) paper = i;
  }
  return [colors[ink], colors[paper]];
}

/** f32::total_cmp for finite values: -0 sorts before +0. */
function totalCmp(a: number, b: number): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return (Object.is(b, -0) ? 1 : 0) - (Object.is(a, -0) ? 1 : 0);
}

/**
 * outline_mask, OR-ed into `ink`: pixels whose Gaussian-blurred surroundings are brighter than
 * themselves by more than a threshold falling from 40/255 (sensitivity near 0) to 8/255
 * (sensitivity 1). The separable clamp-to-edge blur is exact integer arithmetic (every partial sum
 * stays below 2^53), so summation order is free and the symmetric kernel's mirrored taps share one
 * multiply. Returns whether it set any pixel.
 */
function outlineMask(luma: Uint8Array, w: number, h: number, sensitivity: number, ink: Uint8Array): boolean {
  const sigma = Math.max((3 * Math.max(w, h)) / REFERENCE_LONG_SIDE, 1);
  const kernel = gaussianKernel(sigma);
  const taps = kernel.length;
  const radius = taps >> 1;
  const threshold = 40 - 32 * (sensitivity < 0 ? 0 : sensitivity > 1 ? 1 : sensitivity);
  const thresholdFixed = round(threshold * FIXED_ONE);

  const horizontal = new Int32Array(w * h);
  const lastX = w - 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let sum = 0;
      if (x >= radius && x + radius <= lastX) {
        const left = row + x - radius;
        const right = row + x + radius;
        for (let k = 0; k < radius; k++) sum += kernel[k] * (luma[left + k] + luma[right - k]);
        sum += kernel[radius] * luma[row + x];
      } else {
        for (let k = 0; k < taps; k++) {
          const sx = x + k - radius;
          sum += kernel[k] * luma[row + (sx < 0 ? 0 : sx > lastX ? lastX : sx)];
        }
      }
      horizontal[row + x] = sum;
    }
  }

  const sums = new Float64Array(w);
  const lastY = h - 1;
  let any = false;
  for (let y = 0; y < h; y++) {
    const center = y * w;
    const wc = kernel[radius];
    for (let x = 0; x < w; x++) sums[x] = wc * horizontal[center + x];
    for (let k = 0; k < radius; k++) {
      const above = y + k - radius;
      const below = y + radius - k;
      const a = (above < 0 ? 0 : above) * w;
      const b = (below > lastY ? lastY : below) * w;
      const wt = kernel[k];
      for (let x = 0; x < w; x++) sums[x] += wt * (horizontal[a + x] + horizontal[b + x]);
    }
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const blurred = Math.floor((sums[x] + FIXED_ONE / 2) / FIXED_ONE);
      if (blurred > luma[row + x] * FIXED_ONE + thresholdFixed) {
        ink[row + x] = 1;
        any = true;
      }
    }
  }
  return any;
}

/** gaussian_kernel: integer Gaussian weights summing exactly to FIXED_ONE. */
function gaussianKernel(sigma: number): Int32Array {
  const radius = Math.ceil(3 * sigma);
  const raw = new Float64Array(2 * radius + 1);
  let total = 0;
  for (let i = -radius; i <= radius; i++) {
    const v = expF64(-(i * i) / (2 * sigma * sigma));
    raw[i + radius] = v;
    total += v;
  }
  const weights = new Int32Array(raw.length);
  let sum = 0;
  for (let i = 0; i < raw.length; i++) {
    weights[i] = round((raw[i] / total) * FIXED_ONE);
    sum += weights[i];
  }
  weights[radius] = weights[radius] + FIXED_ONE - sum;
  return weights;
}

/** median3: 3x3 clamp-to-edge median of a binary mask, set where at least 5 of the 9 cells are set. */
function median3(mask: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  const columns = new Uint8Array(w);
  const lastX = w - 1;
  for (let y = 0; y < h; y++) {
    const r0 = (y > 0 ? y - 1 : 0) * w;
    const r1 = y * w;
    const r2 = (y < h - 1 ? y + 1 : h - 1) * w;
    for (let x = 0; x < w; x++) columns[x] = mask[r0 + x] + mask[r1 + x] + mask[r2 + x];
    for (let x = 0; x < w; x++) {
      const set = columns[x > 0 ? x - 1 : 0] + columns[x] + columns[x < lastX ? x + 1 : lastX];
      if (set >= 5) out[r1 + x] = 1;
    }
  }
  return out;
}
