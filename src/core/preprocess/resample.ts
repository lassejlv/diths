/**
 * Port of dith-core v0.8.1 src/resample.rs and of image 0.25's `imageops::resize`, which it
 * mirrors: a vertical pass into `f32` column sums, then a horizontal pass, with image's window
 * bounds, normalized weights and order of every `f32` addition. Lanczos3 takes its sine from
 * detmath (dith's own `resize_lanczos3`); Triangle and Nearest are image's filters exactly.
 */

import { sin } from "../math/detmath.ts";
import { f32 } from "../math/f32.ts";
import { newImage, type Image } from "../types.ts";

const NEAREST = 0;
const TRIANGLE = 1;
const LANCZOS3 = 2;

const PI = f32(Math.PI);

/**
 * One axis of a resize: for each output index, the first source index of its window, its number of
 * taps and where its normalized weights start in `weights`. `identity` is set when every window is
 * one tap of weight exactly 1, which makes that axis a copy of single source pixels.
 */
interface Windows {
  first: Int32Array;
  count: Int32Array;
  at: Int32Array;
  weights: Float32Array;
  identity: boolean;
}

function sinc(t: number): number {
  const a = f32(t * PI);
  return t === 0 ? 1 : f32(sin(a) / a);
}

function kernel(filter: number, x: number): number {
  if (filter === LANCZOS3) return Math.abs(x) < 3 ? f32(sinc(x) * sinc(f32(x / 3))) : 0;
  if (filter === TRIANGLE) return Math.abs(x) < 1 ? f32(1 - Math.abs(x)) : 0;
  return 1;
}

/** image's windows (`vertical_sample`/`horizontal_sample`) for `srcLen` -> `dstLen` pixels. */
function windows(srcLen: number, dstLen: number, filter: number): Windows {
  const support = filter === LANCZOS3 ? 3 : filter === TRIANGLE ? 1 : 0;
  const ratio = f32(srcLen / dstLen);
  const sratio = ratio < 1 ? 1 : ratio;
  const srcSupport = f32(support * sratio);
  const first = new Int32Array(dstLen);
  const count = new Int32Array(dstLen);
  const at = new Int32Array(dstLen);
  let total = 0;
  for (let out = 0; out < dstLen; out++) {
    const input = f32(f32(out + 0.5) * ratio);
    const left = Math.min(Math.max(Math.floor(f32(input - srcSupport)), 0), srcLen - 1);
    const right = Math.min(Math.max(Math.ceil(f32(input + srcSupport)), left + 1), srcLen);
    first[out] = left;
    count[out] = right - left;
    at[out] = total;
    total += right - left;
  }
  const weights = new Float32Array(total);
  let identity = true;
  for (let out = 0; out < dstLen; out++) {
    const input = f32(f32(f32(out + 0.5) * ratio) - 0.5);
    const left = first[out];
    const n = count[out];
    const base = at[out];
    let sum = 0;
    for (let k = 0; k < n; k++) {
      const w = kernel(filter, f32(f32(left + k - input) / sratio));
      weights[base + k] = w;
      sum = f32(sum + w);
    }
    for (let k = 0; k < n; k++) weights[base + k] = weights[base + k] / sum;
    if (n !== 1 || weights[base] !== 1) identity = false;
  }
  return { first, count, at, weights, identity };
}

/** Every output pixel is one source pixel: copy them, and copy the previous row when it repeats. */
function gather(src: Image, width: number, height: number, rows: Int32Array, columns: Int32Array): Image {
  const dst = newImage(width, height);
  const out = dst.data;
  const raw = src.data;
  const srcWidth = src.width;
  const from = (raw.byteOffset & 3) === 0 ? new Uint32Array(raw.buffer, raw.byteOffset, raw.length >> 2) : undefined;
  const to = new Uint32Array(out.buffer, 0, out.length >> 2);
  for (let y = 0; y < height; y++) {
    const o = y * width;
    if (y > 0 && rows[y] === rows[y - 1]) {
      out.copyWithin(o * 4, (o - width) * 4, o * 4);
      continue;
    }
    const row = rows[y] * srcWidth;
    if (from) {
      for (let x = 0; x < width; x++) to[o + x] = from[row + columns[x]];
      continue;
    }
    for (let x = 0; x < width; x++) {
      const s = (row + columns[x]) * 4;
      const d = (o + x) * 4;
      out[d] = raw[s];
      out[d + 1] = raw[s + 1];
      out[d + 2] = raw[s + 2];
      out[d + 3] = raw[s + 3];
    }
  }
  return dst;
}

/** The first vertical tap of an output row: `sums[j] = raw[from + j] * w`. */
function firstTap(sums: Float32Array, raw: Uint8Array, from: number, w: number): void {
  for (let j = 0; j < sums.length; j++) sums[j] = raw[from + j] * w;
}

/** A further vertical tap, added in Rust's order: `sums[j] += raw[from + j] * w` in `f32`. */
function addTap(sums: Float32Array, raw: Uint8Array, from: number, w: number): void {
  for (let j = 0; j < sums.length; j++) sums[j] += f32(raw[from + j] * w);
}

/** The horizontal taps of one output row from its column sums, rounded and clamped to bytes. */
function sampleRow(sums: Float32Array, columns: Windows, out: Uint8Array, o: number): void {
  const first = columns.first;
  const count = columns.count;
  const at = columns.at;
  const weights = columns.weights;
  for (let x = 0; x < first.length; x++, o += 4) {
    const n = count[x];
    const base = at[x];
    let s = first[x] * 4;
    let t0 = 0;
    let t1 = 0;
    let t2 = 0;
    let t3 = 0;
    for (let k = 0; k < n; k++, s += 4) {
      const w = weights[base + k];
      t0 = f32(t0 + f32(sums[s] * w));
      t1 = f32(t1 + f32(sums[s + 1] * w));
      t2 = f32(t2 + f32(sums[s + 2] * w));
      t3 = f32(t3 + f32(sums[s + 3] * w));
    }
    out[o] = Math.round(t0 < 0 ? 0 : t0 > 255 ? 255 : t0);
    out[o + 1] = Math.round(t1 < 0 ? 0 : t1 > 255 ? 255 : t1);
    out[o + 2] = Math.round(t2 < 0 ? 0 : t2 > 255 ? 255 : t2);
    out[o + 3] = Math.round(t3 < 0 ? 0 : t3 > 255 ? 255 : t3);
  }
}

/**
 * The two-pass `f32` resample: per output row, its vertical taps into column sums, then its
 * horizontal taps. Each row loop is its own function so engines optimize it whole instead of
 * on-stack-replacing nested loops.
 */
function convolve(src: Image, width: number, height: number, rows: Windows, columns: Windows): Image {
  const dst = newImage(width, height);
  const stride = src.width * 4;
  const sums = new Float32Array(stride);
  for (let y = 0; y < height; y++) {
    const top = rows.first[y];
    const at = rows.at[y];
    firstTap(sums, src.data, top * stride, rows.weights[at]);
    for (let k = 1; k < rows.count[y]; k++) addTap(sums, src.data, (top + k) * stride, rows.weights[at + k]);
    sampleRow(sums, columns, dst.data, y * width * 4);
  }
  return dst;
}

/** `imageops::resize` with `filter`: an empty source gives a blank image, the same size a copy. */
function resample(src: Image, width: number, height: number, filter: number): Image {
  if (src.width === 0 || src.height === 0) return newImage(width, height);
  if (width === src.width && height === src.height) return { width, height, data: src.data.slice() };
  const rows = windows(src.height, height, filter);
  const columns = windows(src.width, width, filter);
  return rows.identity && columns.identity
    ? gather(src, width, height, rows.first, columns.first)
    : convolve(src, width, height, rows, columns);
}

/** resample.rs resize_lanczos3: image's Lanczos3 resize with detmath's sine. */
export function resizeLanczos3(src: Image, width: number, height: number): Image {
  return resample(src, width, height, LANCZOS3);
}

/** resample.rs resize_nearest: `imageops::resize(.., FilterType::Nearest)`. */
export function resizeNearest(src: Image, width: number, height: number): Image {
  return resample(src, width, height, NEAREST);
}

/** `imageops::resize(.., FilterType::Triangle)`, as inflate.rs fits its assets. */
export function resizeTriangle(src: Image, width: number, height: number): Image {
  return resample(src, width, height, TRIANGLE);
}

/** `imageops::crop_imm(src, x, y, width, height).to_image()`: the rectangle is clamped to the image. */
export function crop(src: Image, x: number, y: number, width: number, height: number): Image {
  x = Math.min(x, src.width);
  y = Math.min(y, src.height);
  width = Math.min(width, src.width - x);
  height = Math.min(height, src.height - y);
  const dst = newImage(width, height);
  const rowBytes = width * 4;
  for (let r = 0; r < height; r++) {
    const s = ((y + r) * src.width + x) * 4;
    dst.data.set(src.data.subarray(s, s + rowBytes), r * rowBytes);
  }
  return dst;
}
