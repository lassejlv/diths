/**
 * Error diffusion with a fixed kernel (dither.rs diffuse_kernel): Floyd-Steinberg, Atkinson,
 * Jarvis-Judice-Ninke, Stucki, Burkes, Sierra, Sierra two-row and Sierra lite. Three working rows of
 * f32 values receive each error in the same order as Rust's, so every sum has the same bits.
 */

import { f32, f32Bits } from "../math/f32.ts";
import { SplitMix64 } from "../math/splitmix.ts";
import type { Palette } from "../palette/palette.ts";
import type { Image, ResolvedRecipe } from "../types.ts";
import { newImage } from "../types.ts";
import { paletteBytes, workTable } from "./shared.ts";

/** `same`: weights for 1, 2, ... pixels ahead; `next`/`after`: [dx, weight] taps one and two rows down. */
interface Kernel {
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

/** Columns of padding on each side of a working row, so edge taps land in cells nothing reads. */
const ROW_PAD = 2;
const ONE_BITS = f32Bits(1);
const NOISE_MIN = f32(1e-5);

/**
 * DiffusionRows::load: reset `row` to the working-space values of source row `y` (through
 * `table`, see workTable); past the last row it is left as a scratch target. Only the pad
 * sentinels at each end need zeroing because every interior pixel is overwritten.
 */
function loadRow(src: Uint8Array, width: number, height: number, table: Float32Array, y: number, row: Float32Array): void {
  if (y >= height) return;
  row[0] = row[1] = row[2] = row[3] = row[4] = row[5] = 0;
  let o = ROW_PAD * 3;
  for (let p = y * width * 4, end = p + width * 4; p < end; p += 4, o += 3) {
    row[o] = table[src[p]];
    row[o + 1] = table[src[p + 1]];
    row[o + 2] = table[src[p + 2]];
  }
  row[o] = row[o + 1] = row[o + 2] = row[o + 3] = row[o + 4] = row[o + 5] = 0;
}

const FS_7 = f32(7 / 16);
const FS_3 = f32(3 / 16);
const FS_5 = f32(5 / 16);
const FS_1 = f32(1 / 16);
const ATK_W = f32(1 / 8);

export function diffuseKernel(img: Image, palette: Palette, opts: ResolvedRecipe["dither"], kernel: Kernel): Image {
  const { width: w, height: h, data: src } = img;
  const out = newImage(w, h);
  const dst = out.data;
  const strength = Math.min(Math.max(opts.strength, 0), 1.5);
  const unitStrength = f32Bits(strength) === ONE_BITS;
  const bias = Math.min(Math.max(opts.bias, -0.5), 0.5);
  const noise = Math.min(Math.max(opts.noise, 0), 0.5);
  const noisy = noise > NOISE_MIN;
  const rng = noisy ? new SplitMix64(opts.seed, 0xd174e800, 0x12345678) : null;
  const space = opts.color_space;
  const table = workTable(space);
  const matcher = palette.matcher(space);
  const work = palette.workColors(space);
  const rgb = paletteBytes(palette);
  const rowLen = (w + 2 * ROW_PAD) * 3;

  // Unrolled fast path for Floyd-Steinberg (2 working rows, zero inner tap loops).
  if (kernel === KERNELS["floyd-steinberg"]) {
    let cur = new Float32Array(rowLen);
    let nxt = new Float32Array(rowLen);
    loadRow(src, w, h, table, 0, cur);
    for (let y = 0; y < h; y++) {
      loadRow(src, w, h, table, y + 1, nxt);
      const reverse = opts.serpentine && (y & 1) === 1;
      const d3 = reverse ? -3 : 3;
      const rowBase = y * w * 4;
      let a0 = 0, a1 = 0, a2 = 0;
      for (let step = 0; step < w; step++) {
        const x = reverse ? w - 1 - step : step;
        const p = rowBase + x * 4;
        const alpha = src[p + 3];
        if (alpha === 0) {
          a0 = a1 = a2 = 0;
          continue;
        }
        const o = (x + ROW_PAD) * 3;
        const b0 = f32(cur[o] + a0);
        const b1 = f32(cur[o + 1] + a1);
        const b2 = f32(cur[o + 2] + a2);
        let s0 = b0, s1 = b1, s2 = b2;
        if (noisy) {
          const jitter = f32(f32(rng!.nextF32() - 0.5) * noise);
          s0 = f32(f32(b0 + bias) + jitter);
          s1 = f32(f32(b1 + bias) + jitter);
          s2 = f32(f32(b2 + bias) + jitter);
        } else if (bias !== 0) {
          s0 = f32(b0 + bias);
          s1 = f32(b1 + bias);
          s2 = f32(b2 + bias);
        }
        const idx = matcher.nearest(s0 < 0 ? 0 : s0 > 1 ? 1 : s0, s1 < 0 ? 0 : s1 > 1 ? 1 : s1, s2 < 0 ? 0 : s2 > 1 ? 1 : s2);
        const c = idx * 3;
        dst[p] = rgb[c];
        dst[p + 1] = rgb[c + 1];
        dst[p + 2] = rgb[c + 2];
        dst[p + 3] = alpha;
        let e0 = f32(b0 - work[c]);
        let e1 = f32(b1 - work[c + 1]);
        let e2 = f32(b2 - work[c + 2]);
        if (!unitStrength) {
          e0 = f32(e0 * strength);
          e1 = f32(e1 * strength);
          e2 = f32(e2 * strength);
        }
        a0 = f32(e0 * FS_7);
        a1 = f32(e1 * FS_7);
        a2 = f32(e2 * FS_7);
        const nm = o - d3;
        nxt[nm] = f32(nxt[nm] + f32(e0 * FS_3));
        nxt[nm + 1] = f32(nxt[nm + 1] + f32(e1 * FS_3));
        nxt[nm + 2] = f32(nxt[nm + 2] + f32(e2 * FS_3));
        nxt[o] = f32(nxt[o] + f32(e0 * FS_5));
        nxt[o + 1] = f32(nxt[o + 1] + f32(e1 * FS_5));
        nxt[o + 2] = f32(nxt[o + 2] + f32(e2 * FS_5));
        const np = o + d3;
        nxt[np] = f32(nxt[np] + f32(e0 * FS_1));
        nxt[np + 1] = f32(nxt[np + 1] + f32(e1 * FS_1));
        nxt[np + 2] = f32(nxt[np + 2] + f32(e2 * FS_1));
      }
      const tmp = cur;
      cur = nxt;
      nxt = tmp;
    }
    return out;
  }

  // Unrolled fast path for Atkinson (all 6 taps share weight 1/8 = 0.125 exact in f32).
  if (kernel === KERNELS.atkinson) {
    let cur = new Float32Array(rowLen);
    let nxt = new Float32Array(rowLen);
    let aft = new Float32Array(rowLen);
    loadRow(src, w, h, table, 0, cur);
    loadRow(src, w, h, table, 1, nxt);
    for (let y = 0; y < h; y++) {
      loadRow(src, w, h, table, y + 2, aft);
      const reverse = opts.serpentine && (y & 1) === 1;
      const d3 = reverse ? -3 : 3;
      const d6 = reverse ? -6 : 6;
      const rowBase = y * w * 4;
      let a0 = 0, a1 = 0, a2 = 0;
      for (let step = 0; step < w; step++) {
        const x = reverse ? w - 1 - step : step;
        const p = rowBase + x * 4;
        const alpha = src[p + 3];
        if (alpha === 0) {
          a0 = a1 = a2 = 0;
          continue;
        }
        const o = (x + ROW_PAD) * 3;
        const b0 = f32(cur[o] + a0);
        const b1 = f32(cur[o + 1] + a1);
        const b2 = f32(cur[o + 2] + a2);
        let s0 = b0, s1 = b1, s2 = b2;
        if (noisy) {
          const jitter = f32(f32(rng!.nextF32() - 0.5) * noise);
          s0 = f32(f32(b0 + bias) + jitter);
          s1 = f32(f32(b1 + bias) + jitter);
          s2 = f32(f32(b2 + bias) + jitter);
        } else if (bias !== 0) {
          s0 = f32(b0 + bias);
          s1 = f32(b1 + bias);
          s2 = f32(b2 + bias);
        }
        const idx = matcher.nearest(s0 < 0 ? 0 : s0 > 1 ? 1 : s0, s1 < 0 ? 0 : s1 > 1 ? 1 : s1, s2 < 0 ? 0 : s2 > 1 ? 1 : s2);
        const c = idx * 3;
        dst[p] = rgb[c];
        dst[p + 1] = rgb[c + 1];
        dst[p + 2] = rgb[c + 2];
        dst[p + 3] = alpha;
        let e0 = f32(b0 - work[c]);
        let e1 = f32(b1 - work[c + 1]);
        let e2 = f32(b2 - work[c + 2]);
        if (!unitStrength) {
          e0 = f32(e0 * strength);
          e1 = f32(e1 * strength);
          e2 = f32(e2 * strength);
        }
        const q0 = f32(e0 * ATK_W);
        const q1 = f32(e1 * ATK_W);
        const q2 = f32(e2 * ATK_W);
        a0 = q0;
        a1 = q1;
        a2 = q2;
        const n2 = o + d6;
        cur[n2] = f32(cur[n2] + q0);
        cur[n2 + 1] = f32(cur[n2 + 1] + q1);
        cur[n2 + 2] = f32(cur[n2 + 2] + q2);
        const nm = o - d3;
        nxt[nm] = f32(nxt[nm] + q0);
        nxt[nm + 1] = f32(nxt[nm + 1] + q1);
        nxt[nm + 2] = f32(nxt[nm + 2] + q2);
        nxt[o] = f32(nxt[o] + q0);
        nxt[o + 1] = f32(nxt[o + 1] + q1);
        nxt[o + 2] = f32(nxt[o + 2] + q2);
        const np = o + d3;
        nxt[np] = f32(nxt[np] + q0);
        nxt[np + 1] = f32(nxt[np + 1] + q1);
        nxt[np + 2] = f32(nxt[np + 2] + q2);
        aft[o] = f32(aft[o] + q0);
        aft[o + 1] = f32(aft[o + 1] + q1);
        aft[o + 2] = f32(aft[o + 2] + q2);
      }
      const tmp = cur;
      cur = nxt;
      nxt = aft;
      aft = tmp;
    }
    return out;
  }

  const divisor = kernel.divisor;
  const same = Float64Array.from(kernel.same, (weight) => f32(weight / divisor));
  const nextCount = kernel.next.length;
  const nextOffset = Int32Array.from(kernel.next, ([dx]) => dx * 3);
  const nextWeight = Float64Array.from(kernel.next, ([, weight]) => f32(weight / divisor));
  const afterCount = kernel.after.length;
  const afterOffset = Int32Array.from(kernel.after, ([dx]) => dx * 3);
  const afterWeight = Float64Array.from(kernel.after, ([, weight]) => f32(weight / divisor));
  const sameCount = same.length;
  const same0 = same[0];
  let cur = new Float32Array(rowLen);
  let nxt = new Float32Array(rowLen);
  let aft = new Float32Array(rowLen);
  loadRow(src, w, h, table, 0, cur);
  loadRow(src, w, h, table, 1, nxt);

  for (let y = 0; y < h; y++) {
    loadRow(src, w, h, table, y + 2, aft);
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
      const o = (x + ROW_PAD) * 3;
      const b0 = f32(cur[o] + a0);
      const b1 = f32(cur[o + 1] + a1);
      const b2 = f32(cur[o + 2] + a2);
      let s0: number;
      let s1: number;
      let s2: number;
      if (noisy) {
        const jitter = f32(f32(rng!.nextF32() - 0.5) * noise);
        s0 = f32(f32(b0 + bias) + jitter);
        s1 = f32(f32(b1 + bias) + jitter);
        s2 = f32(f32(b2 + bias) + jitter);
      } else if (bias === 0) {
        s0 = b0;
        s1 = b1;
        s2 = b2;
      } else {
        s0 = f32(b0 + bias);
        s1 = f32(b1 + bias);
        s2 = f32(b2 + bias);
      }
      const idx = matcher.nearest(s0 < 0 ? 0 : s0 > 1 ? 1 : s0, s1 < 0 ? 0 : s1 > 1 ? 1 : s1, s2 < 0 ? 0 : s2 > 1 ? 1 : s2);
      const c = idx * 3;
      dst[p] = rgb[c];
      dst[p + 1] = rgb[c + 1];
      dst[p + 2] = rgb[c + 2];
      dst[p + 3] = alpha;
      let e0 = f32(b0 - work[c]);
      let e1 = f32(b1 - work[c + 1]);
      let e2 = f32(b2 - work[c + 2]);
      if (!unitStrength) {
        e0 = f32(e0 * strength);
        e1 = f32(e1 * strength);
        e2 = f32(e2 * strength);
      }
      a0 = f32(e0 * same0);
      a1 = f32(e1 * same0);
      a2 = f32(e2 * same0);
      for (let d = 1; d < sameCount; d++) {
        const n = o + (d + 1) * dir * 3;
        const f = same[d];
        cur[n] = f32(cur[n] + f32(e0 * f));
        cur[n + 1] = f32(cur[n + 1] + f32(e1 * f));
        cur[n + 2] = f32(cur[n + 2] + f32(e2 * f));
      }
      for (let t = 0; t < nextCount; t++) {
        const n = o + nextOffset[t] * dir;
        const f = nextWeight[t];
        nxt[n] = f32(nxt[n] + f32(e0 * f));
        nxt[n + 1] = f32(nxt[n + 1] + f32(e1 * f));
        nxt[n + 2] = f32(nxt[n + 2] + f32(e2 * f));
      }
      for (let t = 0; t < afterCount; t++) {
        const n = o + afterOffset[t] * dir;
        const f = afterWeight[t];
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
