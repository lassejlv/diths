/**
 * Ostromoukhov's tone-adaptive error diffusion (dither.rs diffuse_ostromoukhov, after SIGGRAPH 2001):
 * each pixel's error goes right, down-left and down with weights looked up by the source pixel's
 * rounded luma. The weight table is built in f32 exactly like Rust's OSTROMOUKHOV_LUT. Nothing reaches
 * two rows down, so two working rows replace Rust's three with the same sums.
 */

import { SRGB_TO_LINEAR } from "../color.ts";
import { asU8, clamp, f32, f32Bits, round } from "../math/f32.ts";
import { SplitMix64 } from "../math/splitmix.ts";
import type { Palette } from "../palette/palette.ts";
import type { Image, ResolvedRecipe } from "../types.ts";
import { newImage } from "../types.ts";

const KEYS: readonly (readonly [number, number, number, number])[] = [
  [0, 13, 0, 5],
  [1, 13, 0, 5],
  [2, 21, 0, 10],
  [3, 7, 0, 4],
  [4, 8, 0, 5],
  [6, 47, 3, 28],
  [8, 23, 3, 13],
  [10, 15, 3, 8],
  [14, 22, 6, 11],
  [18, 43, 15, 20],
  [24, 7, 3, 3],
  [30, 501, 224, 211],
  [36, 249, 116, 103],
  [44, 165, 80, 67],
  [52, 123, 62, 49],
  [64, 489, 256, 200],
  [76, 81, 44, 31],
  [88, 483, 268, 181],
  [96, 60, 35, 23],
  [104, 53, 33, 19],
  [112, 237, 157, 80],
  [120, 471, 323, 153],
  [127, 7, 5, 3],
];

/** [right, down-left, down] weights per luma level. */
const WEIGHTS = new Float32Array(256 * 3);
for (let level = 0; level < 256; level++) {
  const i = level > 127 ? 255 - level : level;
  let lo = KEYS[0];
  let hi = KEYS[KEYS.length - 1];
  for (let k = 0; k + 1 < KEYS.length; k++) {
    if (i >= KEYS[k][0] && i <= KEYS[k + 1][0]) {
      lo = KEYS[k];
      hi = KEYS[k + 1];
      break;
    }
  }
  const span = Math.max(Math.max(hi[0] - lo[0], 0), 1);
  const t = f32(Math.max(i - lo[0], 0) / span);
  const loSum = f32(f32(lo[1] + lo[2]) + lo[3]);
  const hiSum = f32(f32(hi[1] + hi[2]) + hi[3]);
  const w0 = f32(f32(f32(lo[1] / loSum) * f32(1 - t)) + f32(f32(hi[1] / hiSum) * t));
  const w1 = f32(f32(f32(lo[2] / loSum) * f32(1 - t)) + f32(f32(hi[2] / hiSum) * t));
  const w2 = f32(f32(f32(lo[3] / loSum) * f32(1 - t)) + f32(f32(hi[3] / hiSum) * t));
  const norm = f32(f32(w0 + w1) + w2);
  WEIGHTS[level * 3] = f32(w0 / norm);
  WEIGHTS[level * 3 + 1] = f32(w1 / norm);
  WEIGHTS[level * 3 + 2] = f32(w2 / norm);
}

const PAD = 2;
const ONE_BITS = f32Bits(1);
const NOISE_MIN = f32(1e-5);
const LUMA_R = f32(0.2126);
const LUMA_G = f32(0.7152);
const LUMA_B = f32(0.0722);
const U8_TO_UNIT = new Float32Array(256);
for (let i = 0; i < 256; i++) U8_TO_UNIT[i] = i / 255;

/** DiffusionRows::load: the working values of source row `y`; past the last row `row` is left as scratch. */
function loadRow(src: Uint8Array, width: number, height: number, toWork: Float32Array, y: number, row: Float32Array): void {
  if (y >= height) return;
  row.fill(0);
  for (let x = 0, p = y * width * 4, o = PAD * 3; x < width; x++, p += 4, o += 3) {
    row[o] = toWork[src[p]];
    row[o + 1] = toWork[src[p + 1]];
    row[o + 2] = toWork[src[p + 2]];
  }
}

export function diffuseOstromoukhov(img: Image, palette: Palette, opts: ResolvedRecipe["dither"]): Image {
  const w = img.width;
  const h = img.height;
  const src = img.data;
  const out = newImage(w, h);
  const dst = out.data;
  const strength = clamp(opts.strength, 0, 1.5);
  const unitStrength = f32Bits(strength) === ONE_BITS;
  const bias = clamp(opts.bias, -0.5, 0.5);
  const noise = clamp(opts.noise, 0, 0.5);
  const rng = new SplitMix64(opts.seed, 0x05780300, 0xabcdef01);
  const space = opts.color_space;
  const toWork = space === "srgb" ? U8_TO_UNIT : SRGB_TO_LINEAR;
  const matcher = palette.matcher(space);
  const work = palette.workColors(space);
  const rgb = palette.colors;
  const rowLen = (w + 2 * PAD) * 3;
  let cur = new Float32Array(rowLen);
  let nxt = new Float32Array(rowLen);
  loadRow(src, w, h, toWork, 0, cur);
  loadRow(src, w, h, toWork, 1, nxt);

  for (let y = 0; y < h; y++) {
    const reverse = opts.serpentine && y % 2 === 1;
    const dir = reverse ? -1 : 1;
    const rowBase = y * w * 4;
    let a0 = 0;
    let a1 = 0;
    let a2 = 0;
    for (let step = 0; step < w; step++) {
      const x = reverse ? w - 1 - step : step;
      const p = rowBase + x * 4;
      const alpha = src[p + 3];
      if (alpha === 0) {
        a0 = a1 = a2 = 0;
        continue;
      }
      const o = (x + PAD) * 3;
      const b0 = f32(cur[o] + a0);
      const b1 = f32(cur[o + 1] + a1);
      const b2 = f32(cur[o + 2] + a2);
      let s0: number;
      let s1: number;
      let s2: number;
      if (noise > NOISE_MIN) {
        const jitter = f32(f32(rng.nextF32() - 0.5) * noise);
        s0 = clamp(f32(f32(b0 + bias) + jitter), 0, 1);
        s1 = clamp(f32(f32(b1 + bias) + jitter), 0, 1);
        s2 = clamp(f32(f32(b2 + bias) + jitter), 0, 1);
      } else if (bias === 0) {
        s0 = clamp(b0, 0, 1);
        s1 = clamp(b1, 0, 1);
        s2 = clamp(b2, 0, 1);
      } else {
        s0 = clamp(f32(f32(b0 + bias) + 0), 0, 1);
        s1 = clamp(f32(f32(b1 + bias) + 0), 0, 1);
        s2 = clamp(f32(f32(b2 + bias) + 0), 0, 1);
      }
      const idx = matcher.nearest(s0, s1, s2);
      const c = rgb[idx];
      dst[p] = c.r;
      dst[p + 1] = c.g;
      dst[p + 2] = c.b;
      dst[p + 3] = alpha;
      let e0 = f32(b0 - work[idx * 3]);
      let e1 = f32(b1 - work[idx * 3 + 1]);
      let e2 = f32(b2 - work[idx * 3 + 2]);
      if (!unitStrength) {
        e0 = f32(e0 * strength);
        e1 = f32(e1 * strength);
        e2 = f32(e2 * strength);
      }
      const luma = asU8(clamp(round(f32(f32(f32(LUMA_R * src[p]) + f32(LUMA_G * src[p + 1])) + f32(LUMA_B * src[p + 2]))), 0, 255));
      const k = luma * 3;
      const right = WEIGHTS[k];
      const downLeft = WEIGHTS[k + 1];
      const down = WEIGHTS[k + 2];
      a0 = f32(e0 * right);
      a1 = f32(e1 * right);
      a2 = f32(e2 * right);
      const n = o - dir * 3;
      nxt[n] = f32(nxt[n] + f32(e0 * downLeft));
      nxt[n + 1] = f32(nxt[n + 1] + f32(e1 * downLeft));
      nxt[n + 2] = f32(nxt[n + 2] + f32(e2 * downLeft));
      nxt[o] = f32(nxt[o] + f32(e0 * down));
      nxt[o + 1] = f32(nxt[o + 1] + f32(e1 * down));
      nxt[o + 2] = f32(nxt[o + 2] + f32(e2 * down));
    }
    const done = cur;
    cur = nxt;
    nxt = done;
    loadRow(src, w, h, toWork, y + 2, nxt);
  }
  return out;
}
