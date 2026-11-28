/**
 * Port of preprocess.rs gaussian_blur, gaussian_kernel and apply_unsharp_mask. The blur is dith's
 * own (image's kernel size and tap order, detmath's exp, separate f32 multiply and add), not
 * `imageops::blur`; the unsharp mask is integer [1, 2, 1] / 4 tents and a tabulated f32 sharpen.
 */

import { exp } from "../math/detmath.ts";
import { asU32, f32, roundNonNegative } from "../math/f32.ts";
import type { Image } from "../types.ts";

const C_08 = f32(0.8);
const C_03 = f32(0.3);
const C_NEG_05 = f32(-0.5);
const SQRT_2PI = f32(Math.sqrt(f32(2 * f32(Math.PI))));

/** Normalized Gaussian kernel, sized and scaled as image 0.25 sizes and scales its own. */
export function gaussianKernel(sigma: number): Float32Array {
  const size = asU32(Math.max(f32(f32(f32(f32(f32(sigma - C_08) / C_03) + 1) * 2) + 1), 3)) | 1;
  const scale = f32(1 / f32(SQRT_2PI * sigma));
  const mean = Math.floor(size / 2);
  const kernel = new Float32Array(size);
  let sum = 0;
  for (let x = 0; x < size; x++) {
    const d = f32((x - mean) / sigma);
    kernel[x] = exp(f32(C_NEG_05 * f32(d * d))) * scale;
    sum = f32(sum + kernel[x]);
  }
  if (sum !== 0) {
    const inv = f32(1 / sum);
    for (let x = 0; x < size; x++) kernel[x] = kernel[x] * inv;
  }
  return kernel;
}

/**
 * One row of the horizontal pass: `padded` holds the row with `half` clamped pixels on each side.
 * Tap pairs go two per sweep, each product added and rounded in turn.
 */
function blurRow(padded: Float32Array, kernel: Float32Array, half: number, dst: Float32Array, at: number, stride: number): void {
  const center = kernel[half];
  const shift = half * 4;
  const last = (kernel.length - 1) * 4;
  for (let j = 0; j < stride; j++) dst[at + j] = padded[shift + j] * center;
  let i = 0;
  for (; i + 1 < half; i += 2) {
    const k0 = kernel[i];
    const k1 = kernel[i + 1];
    const f0 = i * 4;
    const b0 = last - f0;
    const f1 = f0 + 4;
    const b1 = b0 - 4;
    for (let j = 0; j < stride; j++) {
      dst[at + j] = f32(dst[at + j] + f32(f32(padded[f0 + j] + padded[b0 + j]) * k0)) + f32(f32(padded[f1 + j] + padded[b1 + j]) * k1);
    }
  }
  if (i < half) {
    const k = kernel[i];
    const fw = i * 4;
    const bw = last - fw;
    for (let j = 0; j < stride; j++) dst[at + j] += f32(f32(padded[fw + j] + padded[bw + j]) * k);
  }
}

/** Fill `padded` with row `y` of `src` as f32, edge pixels repeated `half` times on each side. */
function padRow(src: Uint8Array, at: number, width: number, half: number, padded: Float32Array): void {
  const pixels = padded.length >> 2;
  for (let x = 0; x < pixels; x++) {
    const s = at + (x < half ? 0 : Math.min(x - half, width - 1)) * 4;
    const o = x * 4;
    padded[o] = src[s];
    padded[o + 1] = src[s + 1];
    padded[o + 2] = src[s + 2];
    padded[o + 3] = src[s + 3];
  }
}

/**
 * Output row `y` of the vertical pass into `out` at `o`, rounded and clamped to bytes. `rows` holds
 * the horizontal pass of image rows `top ..`; taps clamp to the whole image's `height` rows.
 */
function blurColumn(
  rows: Float32Array,
  kernel: Float32Array,
  y: number,
  height: number,
  top: number,
  stride: number,
  acc: Float32Array,
  out: Uint8Array,
  o: number,
): void {
  const half = kernel.length >> 1;
  const center = kernel[half];
  const mid = (y - top) * stride;
  for (let j = 0; j < stride; j++) acc[j] = rows[mid + j] * center;
  let i = 0;
  for (; i + 1 < half; i += 2) {
    const k0 = kernel[i];
    const k1 = kernel[i + 1];
    const f0 = (Math.min(Math.max(y + i - half, 0), height - 1) - top) * stride;
    const b0 = (Math.min(y + half - i, height - 1) - top) * stride;
    const f1 = (Math.min(Math.max(y + i + 1 - half, 0), height - 1) - top) * stride;
    const b1 = (Math.min(y + half - i - 1, height - 1) - top) * stride;
    for (let j = 0; j < stride; j++)
      acc[j] = f32(acc[j] + f32(f32(rows[f0 + j] + rows[b0 + j]) * k0)) + f32(f32(rows[f1 + j] + rows[b1 + j]) * k1);
  }
  if (i < half) {
    const k = kernel[i];
    const fw = (Math.min(Math.max(y + i - half, 0), height - 1) - top) * stride;
    const bw = (Math.min(y + half - i, height - 1) - top) * stride;
    for (let j = 0; j < stride; j++) acc[j] += f32(f32(rows[fw + j] + rows[bw + j]) * k);
  }
  for (let j = 0; j < stride; j++, o++) {
    const v = acc[j];
    out[o] = v <= 0 ? 0 : v >= 255 ? 255 : roundNonNegative(v);
  }
}

/** preprocess.rs gaussian_blur: separable Gaussian blur with clamped edges. */
export function gaussianBlur(img: Image, sigma: number): Image {
  const { width: w, height: h } = img;
  if (w === 0 || h === 0) return { width: w, height: h, data: img.data.slice() };
  return { width: w, height: h, data: gaussianBlurRows(img.data, w, h, 0, 0, h, sigma) };
}

/**
 * Rows `y0 .. y0 + rows` of gaussianBlur on a non-empty `width` x `height` image, from `band`, its rows
 * `top ..`, which reach half the kernel (blurHalo) beyond those rows where the image has them.
 */
export function gaussianBlurRows(
  band: Uint8Array,
  width: number,
  height: number,
  top: number,
  y0: number,
  rows: number,
  sigma: number,
): Uint8Array {
  const kernel = gaussianKernel(sigma);
  const half = kernel.length >> 1;
  const stride = width * 4;
  const horizontal = new Float32Array(band.length);
  const padded = new Float32Array(stride + 8 * half);
  for (let at = 0; at < band.length; at += stride) {
    padRow(band, at, width, half, padded);
    blurRow(padded, kernel, half, horizontal, at, stride);
  }
  const out = new Uint8Array(stride * rows);
  const acc = new Float32Array(stride);
  for (let y = y0; y < y0 + rows; y++) blurColumn(horizontal, kernel, y, height, top, stride, acc, out, (y - y0) * stride);
  return out;
}

/** The rows gaussianBlur reads on each side of an output row: half its kernel. */
export function blurHalo(sigma: number): number {
  return gaussianKernel(sigma).length >> 1;
}

/** One row of [1, 2, 1] / 4 horizontal tents over R, G and B (three bytes per pixel). */
function tentRow(src: Uint8Array, at: number, width: number, dst: Uint8Array, to: number): void {
  for (let x = 0; x < width; x++) {
    const i0 = at + (x > 0 ? x - 1 : 0) * 4;
    const i1 = at + x * 4;
    const i2 = at + (x + 1 < width ? x + 1 : width - 1) * 4;
    const d = to + x * 3;
    dst[d] = (src[i0] + src[i1] * 2 + src[i2] + 2) >> 2;
    dst[d + 1] = (src[i0 + 1] + src[i1 + 1] * 2 + src[i2 + 1] + 2) >> 2;
    dst[d + 2] = (src[i0 + 2] + src[i1 + 2] * 2 + src[i2 + 2] + 2) >> 2;
  }
}

/** One row of the sharpen: the vertical tent of three tent rows, then `sharpened[orig << 8 | blurred]`. */
function sharpenRow(
  px: Uint8Array,
  at: number,
  width: number,
  horiz: Uint8Array,
  r0: number,
  r1: number,
  r2: number,
  sharpened: Uint8Array,
): void {
  for (let x = 0, h = 0, d = at; x < width; x++, h += 3, d += 4) {
    px[d] = sharpened[(px[d] << 8) | ((horiz[r0 + h] + horiz[r1 + h] * 2 + horiz[r2 + h] + 2) >> 2)];
    px[d + 1] = sharpened[(px[d + 1] << 8) | ((horiz[r0 + h + 1] + horiz[r1 + h + 1] * 2 + horiz[r2 + h + 1] + 2) >> 2)];
    px[d + 2] = sharpened[(px[d + 2] << 8) | ((horiz[r0 + h + 2] + horiz[r1 + h + 2] * 2 + horiz[r2 + h + 2] + 2) >> 2)];
  }
}

/** `sharpened[orig << 8 | blurred]` for the last `amount` asked for: workers sharpen many bands with one amount. */
let sharpenTable: { amount: number; sharpened: Uint8Array } | undefined;

function sharpened(amount: number): Uint8Array {
  if (sharpenTable?.amount === amount) return sharpenTable.sharpened;
  const table = new Uint8Array(65536);
  for (let orig = 0; orig < 256; orig++) {
    for (let blurred = 0; blurred < 256; blurred++) {
      const sharp = f32(orig + f32((orig - blurred) * amount));
      table[(orig << 8) | blurred] = Math.round(sharp < 0 ? 0 : sharp > 255 ? 255 : sharp);
    }
  }
  sharpenTable = { amount, sharpened: table };
  return table;
}

/** preprocess.rs apply_unsharp_mask, in place: integer tent blur and a tabulated f32 sharpen. */
export function applyUnsharpMask(img: Image, amount: number): void {
  unsharpMaskRows(img.data, img.width, img.height, 0, 0, img.height, amount);
}

/**
 * applyUnsharpMask on rows `y0 .. y0 + rows` of a `width` x `height` image, in place in `band`, its rows
 * `top ..`, which reach one row beyond those rows where the image has them. Returns those rows of `band`.
 */
export function unsharpMaskRows(
  band: Uint8Array,
  width: number,
  height: number,
  top: number,
  y0: number,
  rows: number,
  amount: number,
): Uint8Array {
  const stride = width * 4;
  const out = band.subarray((y0 - top) * stride, (y0 - top + rows) * stride);
  if (width < 3 || height < 3) return out;
  const row = width * 3;
  const horiz = new Uint8Array((band.length / stride) * row);
  for (let at = 0, to = 0; at < band.length; at += stride, to += row) tentRow(band, at, width, horiz, to);
  const table = sharpened(amount);
  for (let y = y0; y < y0 + rows; y++) {
    sharpenRow(
      band,
      (y - top) * stride,
      width,
      horiz,
      ((y > 0 ? y - 1 : 0) - top) * row,
      (y - top) * row,
      ((y + 1 < height ? y + 1 : height - 1) - top) * row,
      table,
    );
  }
  return out;
}
