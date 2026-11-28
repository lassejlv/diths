/**
 * Port of preprocess.rs gaussian_blur, gaussian_kernel and apply_unsharp_mask. The blur is dith's
 * own (image's kernel size and tap order, detmath's exp, separate f32 multiply and add), not
 * `imageops::blur`; the unsharp mask is integer [1, 2, 1] / 4 tents and a tabulated f32 sharpen.
 */

import { exp } from "../math/detmath.ts";
import { asU32, f32 } from "../math/f32.ts";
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

/** One row of the horizontal pass: `padded` holds the row with `half` clamped pixels on each side. */
function blurRow(padded: Float32Array, kernel: Float32Array, half: number, dst: Float32Array, at: number, stride: number): void {
  const center = kernel[half];
  const shift = half * 4;
  for (let j = 0; j < stride; j++) dst[at + j] = padded[shift + j] * center;
  for (let i = 0; i < half; i++) {
    const k = kernel[i];
    const fw = i * 4;
    const bw = (kernel.length - 1 - i) * 4;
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

/** One output row of the vertical pass, rounded and clamped to bytes. */
function blurColumn(
  rows: Float32Array,
  kernel: Float32Array,
  y: number,
  height: number,
  stride: number,
  acc: Float32Array,
  out: Uint8Array,
): void {
  const half = kernel.length >> 1;
  const center = kernel[half];
  const mid = y * stride;
  for (let j = 0; j < stride; j++) acc[j] = rows[mid + j] * center;
  for (let i = 0; i < half; i++) {
    const k = kernel[i];
    const fw = Math.min(Math.max(y + i - half, 0), height - 1) * stride;
    const bw = Math.min(y + half - i, height - 1) * stride;
    for (let j = 0; j < stride; j++) acc[j] += f32(f32(rows[fw + j] + rows[bw + j]) * k);
  }
  for (let j = 0, o = mid; j < stride; j++, o++) {
    const v = acc[j];
    out[o] = v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
  }
}

/** preprocess.rs gaussian_blur: separable Gaussian blur with clamped edges. */
export function gaussianBlur(img: Image, sigma: number): Image {
  const { width: w, height: h } = img;
  if (w === 0 || h === 0) return { width: w, height: h, data: img.data.slice() };
  const kernel = gaussianKernel(sigma);
  const half = kernel.length >> 1;
  const stride = w * 4;
  const rows = new Float32Array(stride * h);
  const padded = new Float32Array(stride + 8 * half);
  for (let y = 0; y < h; y++) {
    padRow(img.data, y * stride, w, half, padded);
    blurRow(padded, kernel, half, rows, y * stride, stride);
  }
  const out = new Uint8Array(stride * h);
  const acc = new Float32Array(stride);
  for (let y = 0; y < h; y++) blurColumn(rows, kernel, y, h, stride, acc, out);
  return { width: w, height: h, data: out };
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
  for (let x = 0; x < width; x++) {
    for (let c = 0; c < 3; c++) {
      const hx = x * 3 + c;
      const blurred = (horiz[r0 + hx] + horiz[r1 + hx] * 2 + horiz[r2 + hx] + 2) >> 2;
      const d = at + x * 4 + c;
      px[d] = sharpened[(px[d] << 8) | blurred];
    }
  }
}

/** preprocess.rs apply_unsharp_mask, in place: integer tent blur and a tabulated f32 sharpen. */
export function applyUnsharpMask(img: Image, amount: number): void {
  const { width: w, height: h, data: px } = img;
  if (w < 3 || h < 3) return;
  const stride = w * 4;
  const horiz = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) tentRow(px, y * stride, w, horiz, y * w * 3);
  const sharpened = new Uint8Array(65536);
  for (let orig = 0; orig < 256; orig++) {
    for (let blurred = 0; blurred < 256; blurred++) {
      const sharp = f32(orig + f32((orig - blurred) * amount));
      sharpened[(orig << 8) | blurred] = Math.round(sharp < 0 ? 0 : sharp > 255 ? 255 : sharp);
    }
  }
  const row = w * 3;
  for (let y = 0; y < h; y++) {
    sharpenRow(px, y * stride, w, horiz, (y > 0 ? y - 1 : 0) * row, y * row, (y + 1 < h ? y + 1 : h - 1) * row, sharpened);
  }
}
