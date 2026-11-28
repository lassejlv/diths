/**
 * Port of preprocess.rs flatten_alpha, apply_auto_levels, apply_channel_table,
 * apply_tonal_adjustments and SteppedByteMap. Per-byte work is tabulated as in Rust; every f32
 * operation is rounded with `f32()` in Rust's order.
 */

import { floatToU8, linearToSrgbF32, linearToSrgbU8, SRGB_TO_LINEAR, srgbF32ToLinear } from "../color.ts";
import { powf } from "../math/detmath.ts";
import { clamp, f32, f32Bits, f32FromBits, round, roundNonNegative } from "../math/f32.ts";
import type { Image, Rgb } from "../types.ts";
import type { PreprocessOptions } from "./index.ts";

const C_0999 = f32(0.999);
const C_1E4 = f32(1e-4);
const C_2_5 = f32(2.5);
const C_01 = f32(0.1);
const LUM_R = f32(0.2126);
const LUM_G = f32(0.7152);
const LUM_B = f32(0.0722);

/** `0.2126 * v`, `0.7152 * v` and `0.0722 * v` for every byte, as auto-levels weighs its luma. */
const LUMA_R = new Float32Array(256);
const LUMA_G = new Float32Array(256);
const LUMA_B = new Float32Array(256);
for (let v = 0; v < 256; v++) {
  LUMA_R[v] = LUM_R * v;
  LUMA_G[v] = LUM_G * v;
  LUMA_B[v] = LUM_B * v;
}

/** preprocess.rs flatten_alpha, in place: composite onto `bg` in linear light, alpha becomes 255. */
export function flattenAlpha(img: Image, bg: Rgb): void {
  const alpha = new Float32Array(256);
  const bgR = new Float32Array(256);
  const bgG = new Float32Array(256);
  const bgB = new Float32Array(256);
  for (let v = 0; v < 256; v++) {
    const a = f32(v / 255);
    const inv = f32(1 - a);
    alpha[v] = a;
    bgR[v] = SRGB_TO_LINEAR[bg.r] * inv;
    bgG[v] = SRGB_TO_LINEAR[bg.g] * inv;
    bgB[v] = SRGB_TO_LINEAR[bg.b] * inv;
  }
  const px = img.data;
  for (let i = 0; i < px.length; i += 4) {
    const av = px[i + 3];
    const a = alpha[av];
    if (a >= C_0999) {
      px[i + 3] = 255;
      continue;
    }
    px[i] = linearToSrgbU8(f32(f32(SRGB_TO_LINEAR[px[i]] * a) + bgR[av]));
    px[i + 1] = linearToSrgbU8(f32(f32(SRGB_TO_LINEAR[px[i + 1]] * a) + bgG[av]));
    px[i + 2] = linearToSrgbU8(f32(f32(SRGB_TO_LINEAR[px[i + 2]] * a) + bgB[av]));
    px[i + 3] = 255;
  }
}

/** preprocess.rs apply_auto_levels, in place: stretch the 1st..99th luma percentiles to the full range. */
export function applyAutoLevels(img: Image): void {
  const hist = new Uint32Array(256);
  addLevelsHistogram(img.data, hist);
  const levels = levelsTable(hist);
  if (levels) applyChannelTable(img, levels);
}

/** Add the luma counts of the RGBA pixels `px` that auto-levels measures (alpha 16 and up) to `hist`. */
export function addLevelsHistogram(px: Uint8Array, hist: Uint32Array): void {
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 16) continue;
    const luma = roundNonNegative(f32(f32(LUMA_R[px[i]] + LUMA_G[px[i + 1]]) + LUMA_B[px[i + 2]]));
    hist[luma > 255 ? 255 : luma]++;
  }
}

/** The auto-levels table for a whole image's luma histogram, or undefined when levels leave it unchanged. */
export function levelsTable(hist: Uint32Array): Uint8Array | undefined {
  let total = 0;
  for (let i = 0; i < 256; i++) total += hist[i];
  if (total === 0) return undefined;
  const lowCut = Math.max(Math.floor(total / 100), 1);
  const highCut = Math.max(total - lowCut, 0);
  let lo = 0;
  let hi = 255;
  let acc = 0;
  for (let i = 0; i < 256; i++) {
    acc += hist[i];
    if (acc >= lowCut) {
      lo = i;
      break;
    }
  }
  acc = 0;
  for (let i = 0; i < 256; i++) {
    acc += hist[i];
    if (acc >= highCut) {
      hi = i;
      break;
    }
  }
  if (hi <= Math.min(lo + 4, 255)) return undefined;
  const loF = f32(lo / 255);
  const invSpan = f32(255 / (hi - lo));
  const levels = new Uint8Array(256);
  for (let v = 0; v < 256; v++) levels[v] = round(f32(clamp(f32(f32(f32(v / 255) - loF) * invSpan), 0, 1) * 255));
  return levels;
}

/** preprocess.rs apply_channel_table: replace the R, G and B bytes of every pixel through `table`. */
export function applyChannelTable(img: Image, table: Uint8Array): void {
  const px = img.data;
  for (let i = 0; i < px.length; i += 4) {
    px[i] = table[px[i]];
    px[i + 1] = table[px[i + 1]];
    px[i + 2] = table[px[i + 2]];
  }
}

/**
 * SteppedByteMap: a monotonic f32 -> u8 map on [0, 1] as one bucket per 2^16 f32 bit patterns
 * (1/128 of an octave) from 2^-14 to 1, each holding its first value and the first input where the
 * value steps. A lookup is one load and one comparison.
 */
interface SteppedByteMap {
  steps: Float32Array;
  values: Uint8Array;
  rising: boolean;
}

const SHIFT = 16;
const LOWEST = f32(1 / 16384);
const FIRST_BUCKET = f32Bits(LOWEST) >>> SHIFT;
const ONE_BITS = f32Bits(1);
const MIN_POSITIVE = f32FromBits(0x00800000);

function steppedByteMap(map: (v: number) => number): SteppedByteMap {
  const count = (ONE_BITS >>> SHIFT) - FIRST_BUCKET + 1;
  const steps = new Float32Array(count);
  const values = new Uint8Array(count);
  for (let b = 0; b < count; b++) {
    const start = (FIRST_BUCKET + b) << SHIFT;
    const end = Math.min(start | ((1 << SHIFT) - 1), ONE_BITS);
    const value = map(f32FromBits(start));
    values[b] = value;
    if (map(f32FromBits(end)) === value) {
      steps[b] = Infinity;
      continue;
    }
    let lo = start;
    let hi = end;
    while (lo < hi) {
      const mid = lo + Math.floor((hi - lo) / 2);
      if (map(f32FromBits(mid)) === value) lo = mid + 1;
      else hi = mid;
    }
    steps[b] = f32FromBits(lo);
  }
  return { steps, values, rising: map(1) >= map(0) };
}

/** SteppedByteMap::get. */
function stepped(map: SteppedByteMap, v: number): number {
  v = clamp(v, MIN_POSITIVE, 1);
  const index = Math.max((f32Bits(v) >>> SHIFT) - FIRST_BUCKET, 0);
  const step = v >= map.steps[index] ? 1 : 0;
  return map.rising ? map.values[index] + step : map.values[index] - step;
}

/** The sRGB encoders of apply_tonal_adjustments, which depend only on `invert`: built on first use. */
const ENCODERS: (SteppedByteMap | undefined)[] = [undefined, undefined];

function encoder(invert: boolean): SteppedByteMap {
  const i = invert ? 1 : 0;
  return (ENCODERS[i] ??= steppedByteMap((v) => floatToU8(invert ? f32(1 - linearToSrgbF32(v)) : linearToSrgbF32(v))));
}

/** preprocess.rs apply_tonal_adjustments, in place: brightness, contrast, gamma, saturation, grayscale, invert. */
export function applyTonalAdjustments(img: Image, opts: PreprocessOptions): void {
  const c = clamp(opts.contrast, -1, 1);
  const contrastFactor = c >= 0 ? f32(1 + f32(c * C_2_5)) : f32(1 / f32(1 - f32(c * C_2_5)));
  const brightness = clamp(opts.brightness, -1, 1);
  const gamma = clamp(opts.gamma, C_01, 5);
  const sat = opts.grayscale ? 0 : clamp(opts.saturation, 0, 3);
  const useGamma = Math.abs(f32(gamma - 1)) > C_1E4;
  const curve = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const v = clamp(f32(f32(f32(f32(f32(i / 255) - 0.5) * contrastFactor) + 0.5) + brightness), 0, 1);
    curve[i] = useGamma ? powf(v, gamma) : v;
  }

  if (Math.abs(f32(sat - 1)) <= C_1E4) {
    const table = new Uint8Array(256);
    for (let i = 0; i < 256; i++) table[i] = floatToU8(opts.invert ? f32(1 - curve[i]) : curve[i]);
    applyChannelTable(img, table);
    return;
  }

  const linear = new Float32Array(256);
  for (let i = 0; i < 256; i++) linear[i] = srgbF32ToLinear(curve[i]);
  const encode = encoder(opts.invert);
  const px = img.data;
  if (sat === 0) {
    for (let i = 0; i < px.length; i += 4) {
      const y = f32(f32(f32(LUM_R * linear[px[i]]) + f32(LUM_G * linear[px[i + 1]])) + f32(LUM_B * linear[px[i + 2]]));
      const v = stepped(encode, y);
      px[i] = v;
      px[i + 1] = v;
      px[i + 2] = v;
    }
    return;
  }
  for (let i = 0; i < px.length; i += 4) {
    const lr = linear[px[i]];
    const lg = linear[px[i + 1]];
    const lb = linear[px[i + 2]];
    const y = f32(f32(f32(LUM_R * lr) + f32(LUM_G * lg)) + f32(LUM_B * lb));
    px[i] = stepped(encode, f32(y + f32(f32(lr - y) * sat)));
    px[i + 1] = stepped(encode, f32(y + f32(f32(lg - y) * sat)));
    px[i + 2] = stepped(encode, f32(y + f32(f32(lb - y) * sat)));
  }
}
