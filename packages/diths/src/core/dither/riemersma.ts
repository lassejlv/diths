/**
 * Riemersma dithering (dither.rs riemersma_dither): error diffusion along a Hilbert curve, where each
 * pixel adds the last 16 errors weighted by an exponential decay (ratio 1/16, detmath powf). The
 * queue stores every entry twice, 16 apart, so its window never wraps; `hilbertWalk` visits the
 * cells in the same order as Rust's recursive hilbert_walk.
 */

import { SRGB_TO_LINEAR } from "../color.ts";
import { powf } from "../math/detmath.ts";
import { clamp, f32 } from "../math/f32.ts";
import type { Matcher } from "../palette/nearest.ts";
import type { Palette } from "../palette/palette.ts";
import type { Image, ResolvedRecipe, Rgb } from "../types.ts";
import { newImage } from "../types.ts";

const QUEUE_LEN = 16;
const RATIO = f32(1 / 16);

/** The normalized queue weights, oldest first. */
const WEIGHTS = new Float32Array(QUEUE_LEN);
{
  let sum = 0;
  for (let i = 0; i < QUEUE_LEN; i++) {
    const exponent = f32(i / (QUEUE_LEN - 1));
    WEIGHTS[i] = powf(RATIO, f32(1 - exponent));
    sum = f32(sum + WEIGHTS[i]);
  }
  for (let i = 0; i < QUEUE_LEN; i++) WEIGHTS[i] = f32(WEIGHTS[i] / sum);
}

const U8_TO_UNIT = new Float32Array(256);
for (let i = 0; i < 256; i++) U8_TO_UNIT[i] = i / 255;

/** Receives the cells of a Hilbert walk in curve order. */
export interface HilbertVisitor {
  visit(x: number, y: number): void;
}

/**
 * hilbert_walk: visit the cells of the `side x side` Hilbert curve (`side` a power of two) that fall
 * inside `width x height`, in curve order, skipping sub-squares wholly outside. A call covers the
 * square `origin + lx * a + ly * b` for local coordinates in [0, size). A 2x2 square is visited
 * inline: its cells come as origin, origin + b, origin + a + b, origin + a.
 */
export function hilbertWalk(side: number, width: number, height: number, visitor: HilbertVisitor): void {
  walk(side, 0, 0, 1, 0, 0, 1, width, height, visitor);
}

function walk(
  size: number,
  ox: number,
  oy: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  width: number,
  height: number,
  visitor: HilbertVisitor,
): void {
  const farX = ox + (size - 1) * (ax + bx);
  const farY = oy + (size - 1) * (ay + by);
  if (Math.min(ox, farX) >= width || Math.min(oy, farY) >= height) return;
  if (size === 1) {
    visitor.visit(ox, oy);
    return;
  }
  if (size === 2) {
    if (ox < width && oy < height) visitor.visit(ox, oy);
    if (ox + bx < width && oy + by < height) visitor.visit(ox + bx, oy + by);
    if (ox + ax + bx < width && oy + ay + by < height) visitor.visit(ox + ax + bx, oy + ay + by);
    if (ox + ax < width && oy + ay < height) visitor.visit(ox + ax, oy + ay);
    return;
  }
  const half = size / 2;
  walk(half, ox, oy, bx, by, ax, ay, width, height, visitor);
  walk(half, ox + half * bx, oy + half * by, ax, ay, bx, by, width, height, visitor);
  walk(half, ox + half * ax + half * bx, oy + half * ay + half * by, ax, ay, bx, by, width, height, visitor);
  const lx = 2 * half - 1;
  const ly = half - 1;
  walk(half, ox + lx * ax + ly * bx, oy + lx * ay + ly * by, -bx, -by, -ax, -ay, width, height, visitor);
}

class Riemersma implements HilbertVisitor {
  readonly src: Uint8Array;
  readonly dst: Uint8Array;
  readonly width: number;
  readonly toWork: Float32Array;
  readonly work: Float32Array;
  readonly rgb: readonly Rgb[];
  readonly matcher: Matcher;
  readonly strength: number;
  readonly bias: number;
  readonly queue: Float32Array = new Float32Array(2 * QUEUE_LEN * 3);
  oldest = 0;

  constructor(img: Image, dst: Uint8Array, palette: Palette, opts: ResolvedRecipe["dither"]) {
    this.src = img.data;
    this.dst = dst;
    this.width = img.width;
    this.toWork = opts.color_space === "srgb" ? U8_TO_UNIT : SRGB_TO_LINEAR;
    this.work = palette.workColors(opts.color_space);
    this.rgb = palette.colors;
    this.matcher = palette.matcher(opts.color_space);
    this.strength = clamp(opts.strength, 0, 1.5);
    this.bias = clamp(opts.bias, -0.5, 0.5);
  }

  visit(x: number, y: number): void {
    const src = this.src;
    const p = (y * this.width + x) * 4;
    const alpha = src[p + 3];
    if (alpha === 0) return;
    const queue = this.queue;
    let a0 = 0;
    let a1 = 0;
    let a2 = 0;
    for (let k = 0, q = this.oldest * 3; k < QUEUE_LEN; k++, q += 3) {
      const wt = WEIGHTS[k];
      a0 = f32(a0 + f32(queue[q] * wt));
      a1 = f32(a1 + f32(queue[q + 1] * wt));
      a2 = f32(a2 + f32(queue[q + 2] * wt));
    }
    const toWork = this.toWork;
    const w0 = toWork[src[p]];
    const w1 = toWork[src[p + 1]];
    const w2 = toWork[src[p + 2]];
    const strength = this.strength;
    const bias = this.bias;
    const idx = this.matcher.nearest(
      clamp(f32(f32(w0 + f32(a0 * strength)) + bias), 0, 1),
      clamp(f32(f32(w1 + f32(a1 * strength)) + bias), 0, 1),
      clamp(f32(f32(w2 + f32(a2 * strength)) + bias), 0, 1),
    );
    const c = this.rgb[idx];
    const dst = this.dst;
    dst[p] = c.r;
    dst[p + 1] = c.g;
    dst[p + 2] = c.b;
    dst[p + 3] = alpha;
    const work = this.work;
    const e0 = f32(w0 - work[idx * 3]);
    const e1 = f32(w1 - work[idx * 3 + 1]);
    const e2 = f32(w2 - work[idx * 3 + 2]);
    const o = this.oldest * 3;
    queue[o] = e0;
    queue[o + 1] = e1;
    queue[o + 2] = e2;
    queue[o + QUEUE_LEN * 3] = e0;
    queue[o + QUEUE_LEN * 3 + 1] = e1;
    queue[o + QUEUE_LEN * 3 + 2] = e2;
    this.oldest = (this.oldest + 1) % QUEUE_LEN;
  }
}

export function riemersmaDither(img: Image, palette: Palette, opts: ResolvedRecipe["dither"]): Image {
  const out = newImage(img.width, img.height);
  let side = 1;
  while (side < Math.max(img.width, img.height)) side *= 2;
  hilbertWalk(side, img.width, img.height, new Riemersma(img, out.data, palette, opts));
  return out;
}
