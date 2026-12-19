/**
 * diff.rs: pixel-exact comparison of two images or of consecutive animation frames: how many
 * pixels changed, where (box, row and column runs), and a highlight image that marks them.
 */

import { invalid } from "./errors.ts";
import type { Image } from "./types.ts";

/** Axis-aligned pixel rectangle. */
export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** ImageDiff: the pixels that differ between two equally sized images. */
export interface ImageDiff {
  width: number;
  height: number;
  changed_pixels: number;
  total_pixels: number;
  /** Share of changed pixels in percent, rounded to four decimals (f64). */
  changed_percent: number;
  /** Smallest rectangle holding every changed pixel, null when nothing changed. */
  bbox: PixelRect | null;
  /** Inclusive [first, last] runs of rows holding at least one changed pixel. */
  changed_rows: [number, number][];
  changed_columns: [number, number][];
}

function sizeMismatch(aw: number, ah: number, bw: number, bh: number): Error {
  return invalid("input", `images must share one size to diff, got ${aw}x${ah} and ${bw}x${bh}`);
}

/** Per-pixel change mask (1 = changed): any channel differs by more than \`tolerance\`; two fully transparent pixels are equal. */
export function changedMask(a: Image, b: Image, tolerance: number): Uint8Array {
  if (a.width !== b.width || a.height !== b.height) throw sizeMismatch(a.width, a.height, b.width, b.height);
  const pa = a.data;
  const pb = b.data;
  const mask = new Uint8Array(a.width * a.height);
  for (let p = 0, i = 0; p < mask.length; p++, i += 4) {
    if (pa[i + 3] === 0 && pb[i + 3] === 0) continue;
    if (Math.abs(pa[i] - pb[i]) > tolerance || Math.abs(pa[i + 1] - pb[i + 1]) > tolerance || Math.abs(pa[i + 2] - pb[i + 2]) > tolerance || Math.abs(pa[i + 3] - pb[i + 3]) > tolerance) mask[p] = 1;
  }
  return mask;
}

/** Pixels that differ at all (every pixel of \`b\` when the sizes differ). */
export function countChangedPixels(a: Image, b: Image): number {
  if (a.width !== b.width || a.height !== b.height) return b.width * b.height;
  const pa = a.data;
  const pb = b.data;
  let n = 0;
  if (pa.byteOffset % 4 !== 0 || pb.byteOffset % 4 !== 0) {
    for (const m of changedMask(a, b, 0)) n += m;
    return n;
  }
  const x = new Uint32Array(pa.buffer, pa.byteOffset, pa.length >> 2);
  const y = new Uint32Array(pb.buffer, pb.byteOffset, pb.length >> 2);
  const alpha = new Uint32Array(new Uint8Array([0, 0, 0, 255]).buffer)[0];
  for (let p = 0; p < x.length; p++) n += +(x[p] !== y[p]) & +(((x[p] | y[p]) & alpha) !== 0);
  return n;
}

function runs(flags: Uint8Array): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < flags.length; i++) {
    if (!flags[i]) continue;
    const last = out[out.length - 1];
    if (last && last[1] + 1 === i) last[1] = i;
    else out.push([i, i]);
  }
  return out;
}

/** diff_from_mask: summarize a row-major change mask of a width x height canvas. */
export function diffFromMask(width: number, height: number, mask: Uint8Array): ImageDiff {
  const rows = new Uint8Array(height);
  const cols = new Uint8Array(width);
  let changed = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    changed++;
    rows[Math.floor(i / width)] = 1;
    cols[i % width] = 1;
  }
  const changedRows = runs(rows);
  const changedColumns = runs(cols);
  const bbox = changedRows.length && changedColumns.length ? { x: changedColumns[0][0], y: changedRows[0][0], width: changedColumns[changedColumns.length - 1][1] - changedColumns[0][0] + 1, height: changedRows[changedRows.length - 1][1] - changedRows[0][0] + 1 } : null;
  const total = width * height;
  const percent = total === 0 ? 0 : Math.round(((changed * 100) / total) * 10000) / 10000;
  return { width, height, changed_pixels: changed, total_pixels: total, changed_percent: percent, bbox, changed_rows: changedRows, changed_columns: changedColumns };
}

/** diff_images: compare two equally sized images. */
export function diffImages(a: Image, b: Image, tolerance: number): ImageDiff {
  return diffFromMask(a.width, a.height, changedMask(a, b, tolerance));
}

/** highlight_changes: \`after\` faded towards white, every changed pixel painted [230, 40, 70]. */
export function highlightChanges(after: Image, mask: Uint8Array): Image {
  const src = after.data;
  const data = new Uint8Array(src.length);
  for (let p = 0, i = 0; p < mask.length; p++, i += 4) {
    if (mask[p]) {
      data[i] = 230;
      data[i + 1] = 40;
      data[i + 2] = 70;
      data[i + 3] = 255;
      continue;
    }
    const a = src[i + 3];
    const luma = Math.floor((src[i] * 2126 + src[i + 1] * 7152 + src[i + 2] * 722) / 10000);
    const faded = 255 - Math.floor((255 - Math.floor((luma * a + 255 * (255 - a)) / 255)) / 4);
    data[i] = faded;
    data[i + 1] = faded;
    data[i + 2] = faded;
    data[i + 3] = 255;
  }
  return { width: after.width, height: after.height, data };
}

/** One frame pair of \`diff --frames\`. */
export interface FrameDiff extends ImageDiff {
  index: number;
  previous: number;
  delay_ms?: number;
}

/** The comparison \`dith diff --frames\` reports (without the CLI's paths and status fields). */
export interface FramesDiff {
  frame_count: number;
  width: number;
  height: number;
  unchanged_frames: number;
  changed_pixels_total: number;
  frames: FrameDiff[];
  union: ImageDiff;
  /** The highlight of every pixel any pair changed, over frame 0. */
  unionMask: Uint8Array;
}

/** diff_frames: each frame against the previous one (and the last against the first with \`wrap\`), plus their union. */
export function diffFrames(frames: readonly { image: Image; delayMs?: number }[], tolerance: number, wrap: boolean): FramesDiff {
  const { width, height } = frames[0].image;
  frames.forEach((f, i) => {
    if (f.image.width !== width || f.image.height !== height) throw invalid("frames", `frame ${i} is ${f.image.width}x${f.image.height} but frame 0 is ${width}x${height}`);
  });
  const pairs: [number, number][] = [];
  for (let i = 1; i < frames.length; i++) pairs.push([i - 1, i]);
  if (wrap && frames.length > 1) pairs.push([frames.length - 1, 0]);
  const unionMask = new Uint8Array(width * height);
  const out: FrameDiff[] = [];
  let total = 0;
  let unchanged = 0;
  for (const [prev, index] of pairs) {
    const mask = changedMask(frames[prev].image, frames[index].image, tolerance);
    for (let i = 0; i < mask.length; i++) unionMask[i] |= mask[i];
    const d = diffFromMask(width, height, mask);
    total += d.changed_pixels;
    if (d.changed_pixels === 0) unchanged++;
    out.push({ index, previous: prev, ...(frames[index].delayMs !== undefined && { delay_ms: frames[index].delayMs }), ...d });
  }
  return { frame_count: frames.length, width, height, unchanged_frames: unchanged, changed_pixels_total: total, frames: out, union: diffFromMask(width, height, unionMask), unionMask };
}
