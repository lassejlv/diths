/**
 * animate.rs encode_gif's frame planning: exact palette indices per frame, the delta region and
 * disposal of every frame against what a decoder's canvas shows, which unchanged pixels may be
 * stored transparent, and the fill rule chosen on the largest frames. Frames whose colours do not
 * fit one table go through NeuQuant (encode_quantized_gif). The byte writers are codecs/gif.ts.
 */

import { DithError } from "../errors.ts";
import { f32 } from "../math/f32.ts";
import type { Palette } from "../palette/palette.ts";
import type { Frame } from "../types.ts";
import { encodeGifQuantized, gifDelayCentis, lzwCompress, writeGif, type GifDisposal, type GifFrame } from "../codecs/gif.ts";
import { neuquantQuantizer } from "../codecs/neuquant.ts";

/** An anyhow error of the Rust encoder (the CLI reports RUNTIME_ERROR). */
function runtime(message: string): DithError {
  return new DithError("RUNTIME_ERROR", message, "Check the input and options; the same recipe should fail the same way in the dith CLI.");
}

export { gifDelayCentis };

/** Rectangle of the canvas one GIF frame covers. */
export interface GifRegion {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** What a decoder's canvas shows before a frame: the previous frame's indices minus the area it cleared. */
export class GifCanvas {
  readonly prev: Uint8Array | null;
  readonly cleared: GifRegion | null;
  readonly width: number;
  /** The reserved index, or 256 without one: a transparent canvas pixel. */
  readonly blank: number;

  constructor(prev: Uint8Array | null, cleared: GifRegion | null, width: number, blank: number) {
    this.prev = prev;
    this.cleared = cleared;
    this.width = width;
    this.blank = blank;
  }

  at(x: number, y: number): number {
    const c = this.cleared;
    if (this.prev && !(c && x >= c.x && x < c.x + c.w && y >= c.y && y < c.y + c.h)) return this.prev[y * this.width + x];
    return this.blank;
  }

  /** GifCanvas::plan: the region frame `cur` stores and whether it is cleared after display. */
  plan(cur: Uint8Array, next: Uint8Array | null): { region: GifRegion; disposal: GifDisposal } {
    const { width, blank, prev, cleared: c } = this;
    let x0 = -1;
    let y0 = 0;
    let x1 = 0;
    let y1 = 0;
    let mustClear = false;
    const rows = cur.length / width;
    for (let y = 0; y < rows; y++) {
      const row = y * width;
      if (prev !== null && c === null && next === null) {
        let first = 0;
        while (first < width && cur[row + first] === prev[row + first]) first++;
        if (first === width) continue;
        let last = width - 1;
        while (cur[row + last] === prev[row + last]) last--;
        if (x0 < 0) {
          x0 = first;
          y0 = y;
        } else if (first < x0) x0 = first;
        if (last > x1) x1 = last;
        y1 = y;
        continue;
      }
      const clearedRow = c !== null && y >= c.y && y < c.y + c.h;
      const cx0 = clearedRow ? c.x : width;
      const cx1 = clearedRow ? c.x + c.w : width;
      let first = -1;
      let last = -1;
      for (let x = 0; x < width; x++) {
        const v = cur[row + x];
        const shown = prev === null ? -1 : x >= cx0 && x < cx1 ? blank : prev[row + x];
        if (shown !== v || (next !== null && next[row + x] === blank && v !== blank)) {
          if (first < 0) first = x;
          last = x;
        }
      }
      if (first < 0) continue;
      if (x0 < 0) {
        x0 = first;
        y0 = y;
      } else if (first < x0) x0 = first;
      if (last > x1) x1 = last;
      y1 = y;
      if (!mustClear && next !== null) {
        for (let x = first; x <= last; x++) {
          if (next[row + x] === blank && cur[row + x] !== blank) {
            mustClear = true;
            break;
          }
        }
      }
    }
    if (x0 < 0) return { region: { x: 0, y: 0, w: 1, h: 1 }, disposal: "keep" };
    return { region: { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }, disposal: mustClear ? "background" : "keep" };
  }

  /** GifCanvas::frame_pixels: indices inside `region`, and per pixel whether the canvas already shows it (empty when none does). */
  framePixels(cur: Uint8Array, region: GifRegion): { pixels: Uint8Array; optional: Uint8Array } {
    const { width, blank, prev, cleared: c } = this;
    const pixels = new Uint8Array(region.w * region.h);
    const optional = new Uint8Array(region.w * region.h);
    let any = false;
    for (let y = region.y, k = 0; y < region.y + region.h; y++, k += region.w) {
      const row = y * width;
      pixels.set(cur.subarray(row + region.x, row + region.x + region.w), k);
      if (blank >= 256 || prev === null) continue;
      const clearedRow = c !== null && y >= c.y && y < c.y + c.h;
      const cx0 = clearedRow ? c.x : width;
      const cx1 = clearedRow ? c.x + c.w : width;
      let shown = 0;
      for (let x = region.x, j = k; x < region.x + region.w; x++, j++) {
        if (x >= cx0 && x < cx1) continue;
        const index = cur[row + x];
        const same = (((index ^ prev[row + x]) - 1) >>> 31) & ~(((index ^ blank) - 1) >>> 31);
        optional[j] = same;
        shown |= same;
      }
      if (shown) any = true;
    }
    return { pixels, optional: any ? optional : new Uint8Array(0) };
  }
}

/** UnchangedFill: how a delta frame stores pixels the canvas already shows. */
export const UNCHANGED_FILLS = ["color", "transparent", "mixed"] as const;
export type UnchangedFill = (typeof UNCHANGED_FILLS)[number];

/** Runs of at least this many unchanged pixels are transparent under `mixed`. */
const GIF_TRANSPARENT_RUN = 16;

/** UnchangedFill::compress. */
export function compressWithFill(fill: UnchangedFill, pixels: Uint8Array, optional: Uint8Array, transparent: number): { minCodeSize: number; lzw: Uint8Array } {
  if (fill === "color") return lzwCompress({ pixels, optional: new Uint8Array(0), transparent });
  const filled = pixels.slice();
  let still = optional.slice();
  let any = false;
  for (let start = 0; start < optional.length; ) {
    let end = start + 1;
    while (end < optional.length && optional[end] === optional[start]) end++;
    if (optional[start] && (fill === "transparent" || end - start >= GIF_TRANSPARENT_RUN)) {
      filled.fill(transparent, start, end);
      still.fill(0, start, end);
    } else if (optional[start]) any = true;
    start = end;
  }
  if (!any) still = new Uint8Array(0);
  return lzwCompress({ pixels: filled, optional: still, transparent });
}

/** Open-addressing slots for the exact colour -> index lookup (at most 256 colours, so under a quarter full), and for the direct-mapped cache of RGBA words already indexed. */
const LOOKUP_SLOTS = 1024;
const UNSEEN = 0xffff;

function lookupSlot(rgb: number): number {
  return Math.imul(rgb, 0x9e3779b1) >>> 22;
}

/** encode_gif: an exact-palette, delta-encoded looping GIF (`loops` 0 = forever), or a NeuQuant one when the palette does not fit. */
export function encodeGif(frames: readonly Frame[], palette: Palette, loops: number, perFramePalette: boolean): Uint8Array {
  if (!frames.length) throw runtime("cannot encode animated GIF from empty frame list");
  const { width: w, height: h } = frames[0].image;
  if (w > 65535) throw runtime("GIF width exceeds 65535 pixels");
  if (h > 65535) throw runtime("GIF height exceeds 65535 pixels");
  let hasTransparency = false;
  for (const f of frames) {
    const px = f.image.data;
    for (let i = 3; i < px.length && !hasTransparency; i += 4) if (px[i] < 128) hasTransparency = true;
    if (hasTransparency) break;
  }
  if (perFramePalette || palette.length > (hasTransparency ? 255 : 256)) return encodeGifQuantized(frames, loops, neuquantQuantizer);

  const n = palette.length;
  const reserved = n < 256 ? n : null;
  const table = new Uint8Array((n + (reserved === null ? 0 : 1)) * 3);
  const keys = new Int32Array(LOOKUP_SLOTS).fill(-1);
  const values = new Uint8Array(LOOKUP_SLOTS);
  palette.colors.forEach((c, i) => {
    table.set([c.r, c.g, c.b], i * 3);
    const rgb = (c.r << 16) | (c.g << 8) | c.b;
    let s = lookupSlot(rgb);
    while (keys[s] !== -1 && keys[s] !== rgb) s = (s + 1) & (LOOKUP_SLOTS - 1);
    keys[s] = rgb;
    values[s] = i;
  });
  const transparentIdx = hasTransparency ? reserved : null;

  const seenWords = new Uint32Array(LOOKUP_SLOTS);
  const seenIndex = new Uint16Array(LOOKUP_SLOTS).fill(UNSEEN);
  const indexFrames = frames.map((frame) => {
    const px = frame.image.data.byteOffset % 4 === 0 ? frame.image.data : frame.image.data.slice();
    const words = new Uint32Array(px.buffer, px.byteOffset, px.length >> 2);
    const out = new Uint8Array(words.length);
    for (let p = 0; p < out.length; p++) {
      const word = words[p];
      const slot = lookupSlot(word);
      let index = seenIndex[slot];
      if (index === UNSEEN || seenWords[slot] !== word) {
        const i = p * 4;
        if (transparentIdx !== null && px[i + 3] < 128) index = transparentIdx;
        else {
          const rgb = (px[i] << 16) | (px[i + 1] << 8) | px[i + 2];
          let s = lookupSlot(rgb);
          while (keys[s] !== rgb && keys[s] !== -1) s = (s + 1) & (LOOKUP_SLOTS - 1);
          index = keys[s] === rgb ? values[s] : palette.nearestIndexFromSrgb(f32(px[i] / 255), f32(px[i + 1] / 255), f32(px[i + 2] / 255));
        }
        seenWords[slot] = word;
        seenIndex[slot] = index;
      }
      out[p] = index;
    }
    return out;
  });

  const blank = reserved ?? 256;
  const plans: { canvas: GifCanvas; region: GifRegion; disposal: GifDisposal }[] = [];
  let cleared: GifRegion | null = null;
  for (let i = 0; i < frames.length; i++) {
    const canvas = new GifCanvas(i > 0 ? indexFrames[i - 1] : null, hasTransparency ? cleared : null, w, blank);
    const next = hasTransparency ? indexFrames[(i + 1) % indexFrames.length] : null;
    const { region, disposal } = canvas.plan(indexFrames[i], next);
    cleared = disposal === "background" ? region : null;
    plans.push({ canvas, region, disposal });
  }

  const transparent = reserved ?? 0;
  const stored = plans.map((p, i) => p.canvas.framePixels(indexFrames[i], p.region));

  const probes = stored.map((_, i) => i).filter((i) => stored[i].optional.length > 0);
  probes.sort((a, b) => stored[b].pixels.length - stored[a].pixels.length);
  const probeResults: { frame: number; fill: UnchangedFill; out: { minCodeSize: number; lzw: Uint8Array } }[] = [];
  for (const i of probes.slice(0, 2)) for (const fill of UNCHANGED_FILLS) probeResults.push({ frame: i, fill, out: compressWithFill(fill, stored[i].pixels, stored[i].optional, transparent) });
  let chosen: UnchangedFill = "color";
  let chosenSize = Infinity;
  for (const fill of UNCHANGED_FILLS) {
    let size = 0;
    for (const r of probeResults) if (r.fill === fill) size += r.out.lzw.length;
    if (size < chosenSize) {
      chosenSize = size;
      chosen = fill;
    }
  }

  const gifFrames: GifFrame[] = plans.map((p, i) => {
    let best: { minCodeSize: number; lzw: Uint8Array } | null = null;
    for (const r of probeResults) if (r.frame === i && (!best || r.out.lzw.length < best.lzw.length)) best = r.out;
    const { pixels, optional } = stored[i];
    const { minCodeSize, lzw } = best ?? compressWithFill(chosen, pixels, optional, transparent);
    return {
      left: p.region.x,
      top: p.region.y,
      width: p.region.w,
      height: p.region.h,
      delay: gifDelayCentis(frames[i].delayMs),
      disposal: p.disposal,
      transparent: reserved !== null && (hasTransparency || optional.length > 0) ? reserved : null,
      minCodeSize,
      lzw,
    };
  });
  return writeGif(w, h, table, loops, gifFrames);
}
