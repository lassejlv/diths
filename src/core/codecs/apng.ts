/**
 * animate.rs encode_apng: dithered animation frames as a lossless Animated PNG. All frames share
 * one PngLayout; every frame after the first stores only the bounding box of pixels that changed,
 * and may instead be blended Over the canvas with its unchanged pixels transparent when a fast
 * trial says that is clearly smaller. Streams are compressed as png_optimize's Search::Fast does:
 * indexed scanlines unfiltered, truecolor ones with the MinSum filter, deflate.ts at default effort.
 */

import { DithError } from "../errors.ts";
import { crop } from "../preprocess/resample.ts";
import type { Frame, Image } from "../types.ts";
import { EFFORT_DEFAULT, EFFORT_TRIAL, zlibCompress } from "./deflate.ts";
import { concatBytes, decodePngRaster, isPng, pngChunk, pngHeader, pngLayout, pngScanlines, type PngLayout } from "./png.ts";

/** The CLI's suggestion for runtime errors. */
const RETRY = "Verify input/output paths and permissions, or retry with --dry-run --json.";

/** Over blending is kept only where its trial size is below this many 1024ths of the Source frame's. */
const OVER_MARGIN = 819;

interface StoredFrame {
  x: number;
  y: number;
  pixels: Image;
  over: boolean;
}

/** Bounding box (x, y, width, height) of pixels that differ; a single pixel at the origin when none do. */
function changedRegion(prev: Image, cur: Image): [number, number, number, number] {
  const a = new Uint32Array(prev.data.buffer, prev.data.byteOffset, prev.width * prev.height);
  const b = new Uint32Array(cur.data.buffer, cur.data.byteOffset, cur.width * cur.height);
  const w = cur.width;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = 0;
  let y1 = 0;
  for (let p = 0; p < b.length; p++) {
    if (a[p] !== b[p]) {
      const x = p % w;
      const y = (p - x) / w;
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
    }
  }
  return x0 === Infinity ? [0, 0, 1, 1] : [x0, y0, x1 - x0 + 1, y1 - y0 + 1];
}

/** Raw scanlines of img in layout, without filter-type bytes. */
function pixelData(img: Image, layout: PngLayout): { raw: Uint8Array; rowLen: number } {
  const lines = pngScanlines(img, layout);
  const stride = img.height ? lines.length / img.height : 0;
  const rowLen = Math.max(stride - 1, 0);
  const raw = new Uint8Array(rowLen * img.height);
  for (let y = 0; y < img.height; y++) raw.set(lines.subarray(y * stride + 1, (y + 1) * stride), y * rowLen);
  return { raw, rowLen };
}

/** Size of img in layout after a fast DEFLATE pass, as a cheap stand-in for its final size. */
function trialSize(layout: PngLayout, img: Image): number {
  const { raw, rowLen } = pixelData(img, layout);
  return zlibCompress(raw, rowLen, EFFORT_TRIAL).length;
}

/** animate.rs blend_unchanged_over: switch delta frames to Over where a trial says it is clearly smaller; returns the layout to encode with. */
function blendUnchangedOver(plain: PngLayout, frames: readonly Frame[], stored: StoredFrame[]): PngLayout {
  if (plain.kind !== "indexed") return plain;
  const palette = plain.palette;
  let existing = -1;
  for (let i = 0; i < palette.length; i++) {
    if (palette[i] >>> 24 === 0) {
      existing = palette[i];
      break;
    }
  }
  if (existing === -1 && palette.length === 256) return plain;
  const clear = existing === -1 ? 0 : existing;
  let extended: PngLayout | null = null;
  if (existing === -1) {
    let at = 0;
    while (at < palette.length && palette[at] >>> 24 < 255) at++;
    const colors = new Uint32Array(palette.length + 1);
    colors.set(palette.subarray(0, at));
    colors[at] = clear;
    colors.set(palette.subarray(at), at + 1);
    extended = { kind: "indexed", palette: colors };
  }
  const layout = extended ?? plain;

  const trial = (i: number): { source?: number; over?: { size: number; pixels: Image } } => {
    const part = stored[i];
    if (i === 0) return {};
    const canvas = frames[i - 1].image;
    const over = { width: part.pixels.width, height: part.pixels.height, data: part.pixels.data.slice() };
    const px = new Uint32Array(over.data.buffer, 0, over.width * over.height);
    const shown = new Uint32Array(canvas.data.buffer, canvas.data.byteOffset, canvas.width * canvas.height);
    let unchanged = 0;
    for (let y = 0; y < over.height; y++) {
      const start = (part.y + y) * canvas.width + part.x;
      for (let x = 0; x < over.width; x++) {
        const p = y * over.width + x;
        if (px[p] === shown[start + x]) {
          px[p] = clear;
          unchanged++;
        } else if (px[p] >>> 24 !== 255) {
          return {};
        }
      }
    }
    if (unchanged * 4 * 1024 < over.data.length * (1024 - OVER_MARGIN)) return {};
    const source = trialSize(layout, part.pixels);
    const size = trialSize(layout, over);
    return { source, over: size * 1024 < source * OVER_MARGIN ? { size, pixels: over } : undefined };
  };

  const probes = Array.from({ length: Math.max(stored.length - 1, 0) }, (_, k) => k + 1);
  probes.sort((a, b) => stored[b].pixels.data.length - stored[a].pixels.data.length);
  if (probes.slice(0, 2).every((i) => trial(i).over === undefined)) return plain;
  const trials = stored.map((_, i) => trial(i));
  if (trials.every((t) => t.over === undefined)) return plain;
  if (extended) {
    let total = 0;
    let plainTotal = 0;
    stored.forEach((part, i) => {
      const t = trials[i];
      total += t.over ? t.over.size : (t.source ?? trialSize(layout, part.pixels));
      plainTotal += trialSize(plain, part.pixels);
    });
    if (total * 1024 >= plainTotal * OVER_MARGIN) return plain;
  }
  stored.forEach((part, i) => {
    const over = trials[i].over;
    if (over) {
      part.pixels = over.pixels;
      part.over = true;
    }
  });
  return layout;
}

/** png_optimize filter_row: the filter type byte and filtered bytes of row (prev is the row above). */
function filterRow(kind: number, bpp: number, raw: Uint8Array, row: number, prev: number, len: number, out: Uint8Array, at: number): void {
  out[at] = kind;
  for (let i = 0; i < len; i++) {
    const a = i >= bpp ? raw[row + i - bpp] : 0;
    const b = prev >= 0 ? raw[prev + i] : 0;
    const c = i >= bpp && prev >= 0 ? raw[prev + i - bpp] : 0;
    let predicted = 0;
    if (kind === 1) predicted = a;
    else if (kind === 2) predicted = b;
    else if (kind === 3) predicted = (a + b) >> 1;
    else if (kind === 4) {
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      predicted = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    }
    out[at + 1 + i] = (raw[row + i] - predicted) & 255;
  }
}

/** png_optimize apply_strategy for Fixed(0) (indexed) or MinSum (truecolor): filtered scanlines with type bytes. */
export function filterScanlines(raw: Uint8Array, rowLen: number, bpp: number, minSum: boolean): Uint8Array {
  const rows = rowLen ? raw.length / rowLen : 0;
  const out = new Uint8Array(rows * (rowLen + 1));
  const candidate = new Uint8Array(rowLen + 1);
  for (let y = 0; y < rows; y++) {
    const at = y * (rowLen + 1);
    const prev = y > 0 ? (y - 1) * rowLen : -1;
    if (!minSum) {
      filterRow(0, bpp, raw, y * rowLen, prev, rowLen, out, at);
      continue;
    }
    let best = Infinity;
    for (let kind = 0; kind < 5; kind++) {
      filterRow(kind, bpp, raw, y * rowLen, prev, rowLen, candidate, 0);
      let score = 0;
      for (let i = 1; i <= rowLen; i++) score += candidate[i] < 128 ? candidate[i] : 256 - candidate[i];
      if (score < best) {
        best = score;
        out.set(candidate, at);
      }
    }
  }
  return out;
}

function be32(out: Uint8Array, at: number, v: number): void {
  out[at] = v >>> 24;
  out[at + 1] = (v >>> 16) & 255;
  out[at + 2] = (v >>> 8) & 255;
  out[at + 3] = v & 255;
}

/**
 * animate.rs encode_apng (loops 0 = infinite). Throws for an empty list or frames of different
 * sizes, with dith's wording.
 */
export async function encodeApng(frames: readonly Frame[], loops: number, optimize: boolean): Promise<Uint8Array> {
  if (frames.length === 0) throw new DithError("RUNTIME_ERROR", "cannot encode APNG from empty frame list", RETRY);
  const { width: w, height: h } = frames[0].image;
  frames.forEach((f, i) => {
    if (f.image.width !== w || f.image.height !== h) {
      throw new DithError("RUNTIME_ERROR", "cannot encode APNG: frame " + (i + 1) + " is " + f.image.width + "x" + f.image.height + " but frame 1 is " + w + "x" + h + "; all frames must share one size", RETRY);
    }
  });
  const stored: StoredFrame[] = frames.map((f, i) => {
    const [x, y, rw, rh] = i === 0 ? [0, 0, w, h] : changedRegion(frames[i - 1].image, f.image);
    return { x, y, pixels: i === 0 && rw === w && rh === h ? f.image : crop(f.image, x, y, rw, rh), over: false };
  });
  let layout = blendUnchangedOver(
    pngLayout(frames.map((f) => f.image)),
    frames,
    stored,
  );
  const bpp = layout.kind === "indexed" ? 1 : layout.kind === "rgb" ? 3 : 4;
  const streams = stored.map((part) => ({ ...pixelData(part.pixels, layout), width: part.pixels.width }));
  let zlibs: Uint8Array[];
  if (optimize) {
    const depth = layout.kind === "indexed" ? (layout.palette.length <= 2 ? 1 : layout.palette.length <= 4 ? 2 : layout.palette.length <= 16 ? 4 : 8) : 8;
    const { recompressMax } = await import("./png-optimize.ts");
    const result = recompressMax(streams, layout.kind === "indexed" ? layout.palette : null, depth, bpp);
    if (result.palette) layout = { kind: "indexed", palette: result.palette };
    zlibs = result.zlib;
  } else {
    zlibs = streams.map((s) => zlibCompress(filterScanlines(s.raw, s.rowLen, bpp, layout.kind !== "indexed"), s.rowLen + 1, EFFORT_DEFAULT));
  }

  const parts = pngHeader(w, h, layout);
  const actl = new Uint8Array(8);
  be32(actl, 0, frames.length);
  be32(actl, 4, loops);
  parts.splice(2, 0, pngChunk("acTL", actl));
  let sequence = 0;
  stored.forEach((part, i) => {
    const fctl = new Uint8Array(26);
    be32(fctl, 0, sequence++);
    be32(fctl, 4, part.pixels.width);
    be32(fctl, 8, part.pixels.height);
    be32(fctl, 12, part.x);
    be32(fctl, 16, part.y);
    const delay = Math.min(Math.max(frames[i].delayMs, 10), 65535);
    fctl[20] = delay >>> 8;
    fctl[21] = delay & 255;
    fctl[22] = 1000 >>> 8;
    fctl[23] = 1000 & 255;
    fctl[24] = 0;
    fctl[25] = part.over ? 1 : 0;
    parts.push(pngChunk("fcTL", fctl));
    const zlib = zlibs[i];
    if (i === 0) {
      parts.push(pngChunk("IDAT", zlib));
    } else {
      const data = new Uint8Array(4 + zlib.length);
      be32(data, 0, sequence++);
      data.set(zlib, 4);
      parts.push(pngChunk("fdAT", data));
    }
  });
  parts.push(pngChunk("IEND", new Uint8Array(0)));
  return concatBytes(parts);
}

/** One decoded APNG frame with its composited RGBA pixels and rational delay (in milliseconds). */
export interface DecodedApngFrame {
  image: Image;
  delayNumerMs: number;
  delayDenomMs: number;
}

interface FrameControl {
  width: number;
  height: number;
  xOffset: number;
  yOffset: number;
  delayNum: number;
  delayDen: number;
  disposeOp: number;
  blendOp: number;
  chunks: Uint8Array[];
}

function badApng(reason: string): never {
  throw new DithError("INVALID_ARGUMENT", `invalid argument 'input': not a valid APNG (${reason})`, "Pass a valid APNG, GIF, WebP, or still image.");
}

function compositeApngSubframe(canvas: Uint8Array, canvasW: number, sub: Image, xOffset: number, yOffset: number, blendOp: number): void {
  const src = sub.data;
  const sw = sub.width;
  const sh = sub.height;
  for (let y = 0; y < sh; y++) {
    const dstRow = (yOffset + y) * canvasW + xOffset;
    const srcRow = y * sw;
    for (let x = 0; x < sw; x++) {
      const si = (srcRow + x) * 4;
      const di = (dstRow + x) * 4;
      if (blendOp === 0) {
        // APNG_BLEND_OP_SOURCE: replace destination pixel directly.
        canvas[di] = src[si];
        canvas[di + 1] = src[si + 1];
        canvas[di + 2] = src[si + 2];
        canvas[di + 3] = src[si + 3];
      } else {
        // APNG_BLEND_OP_OVER: Porter-Duff source-over compositing.
        const sa = src[si + 3];
        if (sa === 0) continue;
        const da = canvas[di + 3];
        if (sa === 255 || da === 0) {
          canvas[di] = src[si];
          canvas[di + 1] = src[si + 1];
          canvas[di + 2] = src[si + 2];
          canvas[di + 3] = sa;
        } else {
          const saF = sa / 255;
          const daF = da / 255;
          const outA = saF + daF * (1 - saF);
          const invOutA = 1 / outA;
          canvas[di] = Math.round((src[si] * saF + canvas[di] * daF * (1 - saF)) * invOutA);
          canvas[di + 1] = Math.round((src[si + 1] * saF + canvas[di + 1] * daF * (1 - saF)) * invOutA);
          canvas[di + 2] = Math.round((src[si + 2] * saF + canvas[di + 2] * daF * (1 - saF)) * invOutA);
          canvas[di + 3] = Math.round(outA * 255);
        }
      }
    }
  }
}

function clearRegion(canvas: Uint8Array, canvasW: number, xOffset: number, yOffset: number, width: number, height: number): void {
  for (let y = 0; y < height; y++) {
    const start = ((yOffset + y) * canvasW + xOffset) * 4;
    canvas.fill(0, start, start + width * 4);
  }
}

/**
 * Decode every composited frame of an APNG (supporting IDAT-as-frame-0, IDAT-as-fallback,
 * all dispose_op modes, SOURCE & OVER blending, and rational delays).
 */
export function decodeApngFrames(bytes: Uint8Array): DecodedApngFrame[] {
  if (!isPng(bytes)) badApng("signature");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0;
  let height = 0;
  let depth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Uint8Array | undefined;
  let trns: Uint8Array | undefined;
  let hasActl = false;
  let expectedSeq = 0;
  let seenIdat = false;

  const controls: FrameControl[] = [];
  let current: FrameControl | null = null;
  let idatIsFirstFrame = false;

  for (let pos = 8; pos + 8 <= bytes.length; ) {
    const len = view.getUint32(pos);
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
    const body = bytes.subarray(pos + 8, pos + 8 + len);
    if (body.length !== len) badApng("truncated chunk");

    if (type === "IHDR") {
      if (len < 13) badApng("truncated IHDR");
      width = view.getUint32(pos + 8);
      height = view.getUint32(pos + 12);
      depth = body[8];
      colorType = body[9];
      interlace = body[12];
    } else if (type === "PLTE") {
      palette = body;
    } else if (type === "tRNS") {
      trns = body;
    } else if (type === "acTL") {
      if (seenIdat) badApng("acTL after IDAT");
      if (len !== 8) badApng("invalid acTL length");
      hasActl = true;
    } else if (type === "fcTL") {
      if (len !== 26) badApng("invalid fcTL length");
      const seq = view.getUint32(pos + 8);
      if (seq !== expectedSeq) badApng(`unexpected sequence number ${seq} (expected ${expectedSeq})`);
      expectedSeq++;
      const fw = view.getUint32(pos + 12);
      const fh = view.getUint32(pos + 16);
      const fx = view.getUint32(pos + 20);
      const fy = view.getUint32(pos + 24);
      const delayNum = view.getUint16(pos + 28);
      const delayDen = view.getUint16(pos + 30);
      const disposeOp = body[24];
      const blendOp = body[25];
      if (fw < 1 || fh < 1 || fx + fw > width || fy + fh > height) badApng("frame bounds exceed canvas");
      if (disposeOp > 2) badApng(`unknown dispose_op ${disposeOp}`);
      if (blendOp > 1) badApng(`unknown blend_op ${blendOp}`);
      current = { width: fw, height: fh, xOffset: fx, yOffset: fy, delayNum, delayDen, disposeOp, blendOp, chunks: [] };
      controls.push(current);
      if (!seenIdat && controls.length === 1) idatIsFirstFrame = true;
    } else if (type === "IDAT") {
      seenIdat = true;
      if (idatIsFirstFrame && controls.length === 1 && current) {
        current.chunks.push(body);
      }
    } else if (type === "fdAT") {
      if (len < 4) badApng("truncated fdAT");
      const seq = view.getUint32(pos + 8);
      if (seq !== expectedSeq) badApng(`unexpected fdAT sequence number ${seq} (expected ${expectedSeq})`);
      expectedSeq++;
      if (!current) badApng("fdAT before fcTL");
      current.chunks.push(body.subarray(4));
    } else if (type === "IEND") {
      break;
    }
    pos += 12 + len;
  }

  if (!hasActl || controls.length === 0) badApng("missing acTL or fcTL frames");

  const canvas = new Uint8Array(width * height * 4);
  const out: DecodedApngFrame[] = [];

  for (let i = 0; i < controls.length; i++) {
    const fc = controls[i];
    if (fc.chunks.length === 0) badApng(`frame ${i} has no image data`);
    const sub = decodePngRaster(
      { width: fc.width, height: fc.height, depth, colorType, interlace, palette, trns },
      fc.chunks,
    );

    // APNG spec: APNG_DISPOSE_OP_PREVIOUS on the first frame behaves like APNG_DISPOSE_OP_BACKGROUND.
    const prevSnapshot = fc.disposeOp === 2 && i > 0 ? canvas.slice() : null;
    compositeApngSubframe(canvas, width, sub, fc.xOffset, fc.yOffset, fc.blendOp);

    const denom = fc.delayDen === 0 ? 100 : fc.delayDen;
    out.push({
      image: { width, height, data: canvas.slice() },
      delayNumerMs: fc.delayNum * 1000,
      delayDenomMs: denom,
    });

    if (fc.disposeOp === 1 || (fc.disposeOp === 2 && i === 0)) {
      clearRegion(canvas, width, fc.xOffset, fc.yOffset, fc.width, fc.height);
    } else if (prevSnapshot) {
      canvas.set(prevSnapshot);
    }
  }

  return out;
}
