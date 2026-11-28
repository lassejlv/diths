/**
 * Test-only mirror of dith-core v0.8.1 src/animate.rs `encode_gif` (the exact-palette path, about
 * lines 981-1215: index frames, the delta canvas plan, unchanged-pixel fills and their probes), so the
 * oracle's animated GIFs can check `lzwCompress` and `writeGif` byte for byte. The real animation
 * port is thread (c)'s; frames over 255/256 colors (`encode_quantized_gif`) are not mirrored.
 */

import { ColorIndex, lzwCompress, writeGif } from "../../src/core/codecs/gif.ts";
import type { GifDisposal, GifFrame, GifLzw } from "../../src/core/codecs/gif.ts";
import type { Image, Rgb } from "../../src/core/types.ts";

interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
}

const NONE = new Uint8Array(0);

/** What a decoder's canvas shows just before a frame is drawn (Rust's `GifCanvas`). */
class GifCanvas {
  prev: Uint8Array | null;
  cleared: Region | null;
  width: number;
  /** The reserved index, or 256 without one. */
  blank: number;

  constructor(prev: Uint8Array | null, cleared: Region | null, width: number, blank: number) {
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

  plan(cur: Uint8Array, next: Uint8Array | null): [Region, GifDisposal] {
    const w = this.width;
    const h = cur.length / w;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = 0;
    let y1 = 0;
    let mustClear = false;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      const erased = (x: number): boolean => next !== null && next[row + x] === this.blank && cur[row + x] !== this.blank;
      const stored = (x: number): boolean => this.prev === null || this.at(x, y) !== cur[row + x] || erased(x);
      let first = -1;
      for (let x = 0; x < w; x++) {
        if (stored(x)) {
          first = x;
          break;
        }
      }
      if (first < 0) continue;
      let last = first;
      for (let x = w - 1; x >= 0; x--) {
        if (stored(x)) {
          last = x;
          break;
        }
      }
      x0 = Math.min(x0, first);
      x1 = Math.max(x1, last);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
      if (!mustClear) for (let x = first; x <= last && !mustClear; x++) mustClear = erased(x);
    }
    if (x0 === Infinity) return [{ x: 0, y: 0, w: 1, h: 1 }, "keep"];
    return [{ x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }, mustClear ? "background" : "keep"];
  }

  framePixels(cur: Uint8Array, r: Region): [Uint8Array, Uint8Array] {
    const pixels = new Uint8Array(r.w * r.h);
    const optional = new Uint8Array(r.w * r.h);
    let any = false;
    let i = 0;
    for (let y = r.y; y < r.y + r.h; y++) {
      for (let x = r.x; x < r.x + r.w; x++) {
        const index = cur[y * this.width + x];
        pixels[i] = index;
        const flag = this.blank < 256 && index !== this.blank && this.at(x, y) === index;
        optional[i++] = flag ? 1 : 0;
        any ||= flag;
      }
    }
    return [pixels, any ? optional : NONE];
  }
}

const COLOR = 0;
const TRANSPARENT = 1;
const MIXED = 2;
const FILLS = [COLOR, TRANSPARENT, MIXED];
const GIF_TRANSPARENT_RUN = 16;

/** `UnchangedFill::compress`. */
function fillCompress(fill: number, pixels: Uint8Array, optional: Uint8Array, transparent: number): GifLzw {
  if (fill === COLOR) return lzwCompress({ pixels, optional: NONE, transparent });
  const filled = pixels.slice();
  const still = optional.slice();
  for (let start = 0; start < optional.length;) {
    let end = start + 1;
    while (end < optional.length && optional[end] === optional[start]) end++;
    if (optional[start] && (fill === TRANSPARENT || end - start >= GIF_TRANSPARENT_RUN)) {
      filled.fill(transparent, start, end);
      still.fill(0, start, end);
    }
    start = end;
  }
  return lzwCompress({ pixels: filled, optional: still.includes(1) ? still : NONE, transparent });
}

/** `gif_delay_centis`. */
export function gifDelayCentis(delayMs: number): number {
  return Math.min(Math.max(Math.floor((delayMs + 5) / 10), 2), 0xffff);
}

/** Lookups that missed the exact palette and took the nearest color (none should, for oracle frames). */
export let nearestFallbacks = 0;

function nearestSrgb(palette: readonly Rgb[], r: number, g: number, b: number): number {
  const f = Math.fround;
  const sr = f(r / 255);
  const sg = f(g / 255);
  const sb = f(b / 255);
  let best = 0;
  let bestDist = Infinity;
  for (let i = 0; i < palette.length; i++) {
    const dr = f(sr - f(palette[i].r / 255));
    const dg = f(sg - f(palette[i].g / 255));
    const db = f(sb - f(palette[i].b / 255));
    const d = f(f(f(dr * dr) + f(dg * dg)) + f(db * db));
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return best;
}

/** `encode_gif` for exact palettes; null where Rust would quantize each frame instead. */
export function encodeAnimatedGif(
  frames: readonly Image[],
  delaysMs: readonly number[],
  palette: readonly Rgb[],
  loops: number,
  perFramePalette: boolean,
): Uint8Array | null {
  const { width: w, height: h } = frames[0];
  const n = w * h;
  const hasTransparency = frames.some((f) => {
    for (let i = 3; i < f.data.length; i += 4) if (f.data[i] < 128) return true;
    return false;
  });
  if (perFramePalette || palette.length > (hasTransparency ? 255 : 256)) return null;

  const colorTable = palette.flatMap((c) => [c.r, c.g, c.b]);
  const lookup = ColorIndex.fromPalette(Uint32Array.from(palette, (c) => (c.r | (c.g << 8) | (c.b << 16) | (255 << 24)) >>> 0));
  const reserved = palette.length < 256 ? palette.length : null;
  if (reserved !== null) colorTable.push(0, 0, 0);
  const transparentIdx = hasTransparency ? reserved : null;

  const indexFrames = frames.map((frame) => {
    const px = new Uint32Array(frame.data.slice().buffer);
    const out = new Uint8Array(n);
    let last = -1;
    let lastIndex = 0;
    for (let i = 0; i < n; i++) {
      const p = px[i];
      if (p === last) {
        out[i] = lastIndex;
        continue;
      }
      let index: number;
      if (transparentIdx !== null && p >>> 24 < 128) index = transparentIdx;
      else {
        index = lookup.get((p | 0xff000000) >>> 0);
        if (index < 0) {
          nearestFallbacks++;
          index = nearestSrgb(palette, p & 0xff, (p >>> 8) & 0xff, (p >>> 16) & 0xff);
        }
      }
      last = p;
      lastIndex = index;
      out[i] = index;
    }
    return out;
  });

  const blank = reserved ?? 256;
  const plan = (i: number, cleared: Region | null): [GifCanvas, Region, GifDisposal] => {
    const canvas = new GifCanvas(i > 0 ? indexFrames[i - 1] : null, cleared, w, blank);
    const next = hasTransparency ? indexFrames[(i + 1) % indexFrames.length] : null;
    const [region, disposal] = canvas.plan(indexFrames[i], next);
    return [canvas, region, disposal];
  };
  const plans: [GifCanvas, Region, GifDisposal][] = [];
  let cleared: Region | null = null;
  for (let i = 0; i < frames.length; i++) {
    const p = plan(i, hasTransparency ? cleared : null);
    cleared = p[2] === "background" ? p[1] : null;
    plans.push(p);
  }

  const transparent = reserved ?? 0;
  const stored = plans.map(([canvas, region], i) => canvas.framePixels(indexFrames[i], region));
  const probes = stored
    .flatMap((s, i) => (s[1].length ? [i] : []))
    .sort((a, b) => stored[b][0].length - stored[a][0].length)
    .slice(0, 2);
  const probeResults = probes.flatMap((i) =>
    FILLS.map((fill) => ({ i, fill, out: fillCompress(fill, stored[i][0], stored[i][1], transparent) })),
  );
  let chosen = COLOR;
  let chosenSize = Infinity;
  for (const fill of FILLS) {
    const size = probeResults.filter((r) => r.fill === fill).reduce((sum, r) => sum + r.out.lzw.length, 0);
    if (size < chosenSize) {
      chosenSize = size;
      chosen = fill;
    }
  }

  const gifFrames: GifFrame[] = plans.map(([, region, disposal], i) => {
    const [pixels, optional] = stored[i];
    let best: GifLzw | null = null;
    for (const r of probeResults) if (r.i === i && (best === null || r.out.lzw.length < best.lzw.length)) best = r.out;
    const { minCodeSize, lzw } = best ?? fillCompress(chosen, pixels, optional, transparent);
    return {
      left: region.x,
      top: region.y,
      width: region.w,
      height: region.h,
      delay: gifDelayCentis(delaysMs[i]),
      disposal,
      transparent: reserved !== null && (hasTransparency || optional.length > 0) ? reserved : null,
      minCodeSize,
      lzw,
    };
  });
  return writeGif(w, h, Uint8Array.from(colorTable), loops, gifFrames);
}
