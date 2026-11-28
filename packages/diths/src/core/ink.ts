/**
 * Port of crates/dith-core/src/ink.rs: solid ink and clean paper. The darkest tones and the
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
  return inkMaskRows(img.data, img.width, img.height, 0, 0, img.height, settings);
}

/** The rows the masks of one row read on each side: the outline blur's radius (with ink lines), plus one for the median. */
export function inkHalo(width: number, height: number, settings: SolidInk): number {
  const lines = settings.ink_lines != null && settings.ink_lines > 0;
  return (lines ? gaussianKernel(outlineSigma(width, height)).length >> 1 : 0) + 1;
}

/**
 * computeInkMasks for rows `y0 .. y0 + rows` of a `width` x `height` image, from `band`, its rows
 * `top ..`, which reach inkHalo rows beyond those rows where the image has them. Blur and median taps
 * clamp to the whole image, so the masks equal those rows of the whole image's masks.
 */
export function inkMaskRows(
  band: Uint8Array,
  width: number,
  height: number,
  top: number,
  y0: number,
  rows: number,
  settings: SolidInk,
): InkMasks {
  const w = width;
  const luma = new Uint8Array(band.length >> 2);
  for (let i = 0, o = 0; i < luma.length; i++, o += 4)
    luma[i] = Math.floor((2126 * band[o] + 7152 * band[o + 1] + 722 * band[o + 2] + 5000) / 10000);

  const inkTop = Math.max(y0 - 1, 0);
  const ink = new Uint8Array((Math.min(y0 + rows + 1, height) - inkTop) * w);
  let anyInk = false;
  const below = settings.ink_below;
  if (below != null && below > 0) {
    const limit = f32(below * 255);
    for (let i = 0, l = (inkTop - top) * w; i < ink.length; i++, l++) {
      if (luma[l] < limit) {
        ink[i] = 1;
        anyInk = true;
      }
    }
  }
  const lines = settings.ink_lines;
  if (lines != null && lines > 0) anyInk = outlineMask(luma, w, height, top, lines, ink, inkTop) || anyInk;

  const paper = new Uint8Array(rows * w);
  const above = settings.paper_above;
  if (above != null && above < 1) {
    const limit = f32(above * 255);
    for (let i = 0, l = (y0 - top) * w; i < paper.length; i++, l++) if (luma[l] > limit) paper[i] = 1;
  }
  return { ink: anyInk ? median3(ink, w, height, inkTop, y0, rows) : new Uint8Array(rows * w), paper };
}

/** apply_solid_ink: force masked pixels of `dithered` (in place) to ink or paper. `source` is the image that was dithered. */
export function applySolidInk(source: Image, dithered: Image, palette: Palette, settings: SolidInk): void {
  if (!inkActive(settings) || palette.length === 0) return;
  applyInkMasks(dithered, computeInkMasks(source, settings), palette);
}

/** apply_solid_ink's second half: force the pixels of `dithered` (in place) that `masks` set to ink or paper. */
export function applyInkMasks(dithered: Image, masks: InkMasks, palette: Palette): void {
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

/** The outline blur's sigma for a `w` x `h` image. */
function outlineSigma(w: number, h: number): number {
  return Math.max((3 * Math.max(w, h)) / REFERENCE_LONG_SIDE, 1);
}

/**
 * outline_mask, OR-ed into `ink`: pixels whose Gaussian-blurred surroundings are brighter than
 * themselves by more than a threshold falling from 40/255 (sensitivity near 0) to 8/255
 * (sensitivity 1). The separable clamp-to-edge blur is exact integer arithmetic (every partial sum
 * stays below 2^53), so summation order is free and the symmetric kernel's mirrored taps share one
 * multiply. `luma` holds rows `lumaTop ..` of the `w` x `h` image, `ink` rows `inkTop ..`, and
 * vertical taps clamp to the whole image. Returns whether it set any pixel.
 */
function outlineMask(
  luma: Uint8Array,
  w: number,
  h: number,
  lumaTop: number,
  sensitivity: number,
  ink: Uint8Array,
  inkTop: number,
): boolean {
  const kernel = gaussianKernel(outlineSigma(w, h));
  const taps = kernel.length;
  const radius = taps >> 1;
  const threshold = 40 - 32 * (sensitivity < 0 ? 0 : sensitivity > 1 ? 1 : sensitivity);
  const thresholdFixed = round(threshold * FIXED_ONE);

  const horizontal = new Int32Array(luma.length);
  const lastX = w - 1;
  for (let row = 0; row < luma.length; row += w) {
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
  for (let y = inkTop, out = 0; out < ink.length; y++, out += w) {
    const center = (y - lumaTop) * w;
    const wc = kernel[radius];
    for (let x = 0; x < w; x++) sums[x] = wc * horizontal[center + x];
    for (let k = 0; k < radius; k++) {
      const above = y + k - radius;
      const below = y + radius - k;
      const a = ((above < 0 ? 0 : above) - lumaTop) * w;
      const b = ((below > lastY ? lastY : below) - lumaTop) * w;
      const wt = kernel[k];
      for (let x = 0; x < w; x++) sums[x] += wt * (horizontal[a + x] + horizontal[b + x]);
    }
    for (let x = 0; x < w; x++) {
      const blurred = Math.floor((sums[x] + FIXED_ONE / 2) / FIXED_ONE);
      if (blurred > luma[center + x] * FIXED_ONE + thresholdFixed) {
        ink[out + x] = 1;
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

/**
 * median3: 3x3 clamp-to-edge median of a binary mask, set where at least 5 of the 9 cells are set, for
 * rows `y0 .. y0 + rows` of a `w` x `h` image. `mask` holds rows `maskTop ..`, one beyond those rows
 * where the image has them.
 */
function median3(mask: Uint8Array, w: number, h: number, maskTop: number, y0: number, rows: number): Uint8Array {
  const out = new Uint8Array(w * rows);
  const columns = new Uint8Array(w);
  const lastX = w - 1;
  for (let y = y0, o = 0; y < y0 + rows; y++, o += w) {
    const r0 = ((y > 0 ? y - 1 : 0) - maskTop) * w;
    const r1 = (y - maskTop) * w;
    const r2 = ((y < h - 1 ? y + 1 : h - 1) - maskTop) * w;
    for (let x = 0; x < w; x++) columns[x] = mask[r0 + x] + mask[r1 + x] + mask[r2 + x];
    for (let x = 0; x < w; x++) {
      const set = columns[x > 0 ? x - 1 : 0] + columns[x] + columns[x < lastX ? x + 1 : lastX];
      if (set >= 5) out[o + x] = 1;
    }
  }
  return out;
}
