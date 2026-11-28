/**
 * Error diffusion with a fixed kernel (dither.rs diffuse_kernel): Floyd-Steinberg, Atkinson,
 * Jarvis-Judice-Ninke, Stucki, Burkes, Sierra, Sierra two-row and Sierra lite. Three working rows of
 * f32 values receive each error in the same order as Rust's, so every sum has the same bits.
 */

import { SRGB_TO_LINEAR } from "../color.ts";
import { f32, f32Bits } from "../math/f32.ts";
import { SplitMix64 } from "../math/splitmix.ts";
import type { Palette } from "../palette/palette.ts";
import type { ColorSpace, Image, ResolvedRecipe } from "../types.ts";
import { newImage } from "../types.ts";

/** `same`: weights for 1, 2, ... pixels ahead; `next`/`after`: [dx, weight] taps one and two rows down. */
export interface Kernel {
  same: number[];
  next: [number, number][];
  after: [number, number][];
  divisor: number;
}

export const KERNELS: Record<string, Kernel> = {
  "floyd-steinberg": { same: [7], next: [[-1, 3], [0, 5], [1, 1]], after: [], divisor: 16 },
  atkinson: { same: [1, 1], next: [[-1, 1], [0, 1], [1, 1]], after: [[0, 1]], divisor: 8 },
  "jarvis-judice-ninke": { same: [7, 5], next: [[-2, 3], [-1, 5], [0, 7], [1, 5], [2, 3]], after: [[-2, 1], [-1, 3], [0, 5], [1, 3], [2, 1]], divisor: 48 },
  stucki: { same: [8, 4], next: [[-2, 2], [-1, 4], [0, 8], [1, 4], [2, 2]], after: [[-2, 1], [-1, 2], [0, 4], [1, 2], [2, 1]], divisor: 42 },
  burkes: { same: [8, 4], next: [[-2, 2], [-1, 4], [0, 8], [1, 4], [2, 2]], after: [], divisor: 32 },
  sierra: { same: [5, 3], next: [[-2, 2], [-1, 4], [0, 5], [1, 4], [2, 2]], after: [[-1, 2], [0, 3], [1, 2]], divisor: 32 },
  "sierra-two-row": { same: [4, 3], next: [[-2, 1], [-1, 2], [0, 3], [1, 2], [2, 1]], after: [], divisor: 16 },
  "sierra-lite": { same: [2], next: [[-1, 1], [0, 1]], after: [], divisor: 4 },
};

const PAD = 2;
const ONE_BITS = f32Bits(1);
const NOISE_MIN = f32(1e-5);

function loadRow(src: Uint8Array, width: number, height: number, space: ColorSpace, y: number, row: Float32Array): void {
  if (y >= height) return;
  row.fill(0);
  const base = y * width * 4;
  for (let x = 0, o = PAD * 3; x < width; x++, o += 3) {
    const p = base + x * 4;
    if (space === "srgb") {
      row[o] = src[p] / 255;
      row[o + 1] = src[p + 1] / 255;
      row[o + 2] = src[p + 2] / 255;
    } else {
      row[o] = SRGB_TO_LINEAR[src[p]];
      row[o + 1] = SRGB_TO_LINEAR[src[p + 1]];
      row[o + 2] = SRGB_TO_LINEAR[src[p + 2]];
    }
  }
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function diffuseKernel(img: Image, palette: Palette, opts: ResolvedRecipe["dither"], kernel: Kernel): Image {
  const { width: w, height: h, data: src } = img;
  const out = newImage(w, h);
  const dst = out.data;
  const divisor = kernel.divisor;
  const same = kernel.same.map((weight) => f32(weight / divisor));
  const next = kernel.next.map(([dx, weight]) => [dx, f32(weight / divisor)]);
  const after = kernel.after.map(([dx, weight]) => [dx, f32(weight / divisor)]);
  const strength = Math.min(Math.max(opts.strength, 0), 1.5);
  const unitStrength = f32Bits(strength) === ONE_BITS;
  const bias = Math.min(Math.max(opts.bias, -0.5), 0.5);
  const noise = Math.min(Math.max(opts.noise, 0), 0.5);
  const rng = new SplitMix64(opts.seed, 0xd174e800, 0x12345678);
  const space = opts.color_space;
  const matcher = palette.matcher(space);
  const work = palette.workColors(space);
  const rgb = palette.colors;
  const rowLen = (w + 2 * PAD) * 3;
  let cur = new Float32Array(rowLen);
  let nxt = new Float32Array(rowLen);
  let aft = new Float32Array(rowLen);
  loadRow(src, w, h, space, 0, cur);
  loadRow(src, w, h, space, 1, nxt);
  const same0 = same[0];

  for (let y = 0; y < h; y++) {
    loadRow(src, w, h, space, y + 2, aft);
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
      const i = x + PAD;
      const o = i * 3;
      const b0 = f32(cur[o] + a0);
      const b1 = f32(cur[o + 1] + a1);
      const b2 = f32(cur[o + 2] + a2);
      let s0: number;
      let s1: number;
      let s2: number;
      if (noise > NOISE_MIN) {
        const jitter = f32(f32(rng.nextF32() - 0.5) * noise);
        s0 = clamp01(f32(f32(b0 + bias) + jitter));
        s1 = clamp01(f32(f32(b1 + bias) + jitter));
        s2 = clamp01(f32(f32(b2 + bias) + jitter));
      } else if (bias === 0) {
        s0 = clamp01(b0);
        s1 = clamp01(b1);
        s2 = clamp01(b2);
      } else {
        s0 = clamp01(f32(b0 + bias));
        s1 = clamp01(f32(b1 + bias));
        s2 = clamp01(f32(b2 + bias));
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
      a0 = f32(e0 * same0);
      a1 = f32(e1 * same0);
      a2 = f32(e2 * same0);
      for (let d = 1; d < same.length; d++) {
        const n = (i + (d + 1) * dir) * 3;
        const f = same[d];
        cur[n] = f32(cur[n] + f32(e0 * f));
        cur[n + 1] = f32(cur[n + 1] + f32(e1 * f));
        cur[n + 2] = f32(cur[n + 2] + f32(e2 * f));
      }
      for (let t = 0; t < next.length; t++) {
        const n = (i + next[t][0] * dir) * 3;
        const f = next[t][1];
        nxt[n] = f32(nxt[n] + f32(e0 * f));
        nxt[n + 1] = f32(nxt[n + 1] + f32(e1 * f));
        nxt[n + 2] = f32(nxt[n + 2] + f32(e2 * f));
      }
      for (let t = 0; t < after.length; t++) {
        const n = (i + after[t][0] * dir) * 3;
        const f = after[t][1];
        aft[n] = f32(aft[n] + f32(e0 * f));
        aft[n + 1] = f32(aft[n + 1] + f32(e1 * f));
        aft[n + 2] = f32(aft[n + 2] + f32(e2 * f));
      }
    }
    const done = cur;
    cur = nxt;
    nxt = aft;
    aft = done;
  }
  return out;
}
