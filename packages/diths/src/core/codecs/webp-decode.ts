/**
 * WebP decoding as dith v0.8.1 reads its inputs (image::load_from_memory(bytes).into_rgba8(), which
 * runs image-webp 0.2.4): the RIFF container (simple VP8 and VP8L files and the extended VP8X layout
 * with ALPH, ANIM and ANMF chunks), alpha planes with their filters, and the first animation frame
 * composited the way image-webp composites it. Lossless and lossy bitstreams live in vp8l-decode.ts
 * and vp8-decode.ts.
 *
 * image-webp's rules that reach the pixels are kept: a simple VP8L file whose header says it has no
 * alpha decodes opaque whatever its alpha samples say, a VP8X file is opaque unless its alpha flag is
 * set, and a frame is blended over transparent black (image never sets a background colour).
 */

import { DithError } from "../errors.ts";
import type { Frame, Image } from "../types.ts";
import { decodeVp8, vp8ToRgba } from "./vp8-decode.ts";
import { BitReader, LosslessDecoder } from "./vp8l-decode.ts";

function bad(reason: string): never {
  throw new DithError(
    "INVALID_ARGUMENT",
    "invalid argument 'input': not a valid WebP (" + reason + ")",
    "Pass PNG, JPEG, GIF, WebP, BMP or TIFF bytes, or RGBA pixels.",
  );
}

/** RIFF....WEBP, the signature image::guess_format routes to the WebP decoder. */
export function isWebp(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  );
}

interface Range {
  start: number;
  /** May run past the end of the file; readers stop at the file's end, as image-webp's do. */
  end: number;
}

interface Container {
  width: number;
  height: number;
  hasAlpha: boolean;
  animated: boolean;
  numFrames: number;
  chunks: Map<string, Range>;
}

const u16 = (b: Uint8Array, at: number): number => b[at] | (b[at + 1] << 8);
const u24 = (b: Uint8Array, at: number): number => b[at] | (b[at + 1] << 8) | (b[at + 2] << 16);
const u32 = (b: Uint8Array, at: number): number => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;
const fourcc = (b: Uint8Array, at: number): string => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);
const KNOWN = new Set(["RIFF", "WEBP", "VP8 ", "VP8L", "VP8X", "ANIM", "ANMF", "ALPH", "ICCP", "EXIF", "XMP "]);

function need(bytes: Uint8Array, at: number, n: number): void {
  if (at + n > bytes.length) bad("unexpected end of file");
}

/** read_chunk_header: fourcc, size and size rounded up to even (saturating like Rust's u32). */
function chunkHeader(bytes: Uint8Array, at: number): { id: string; size: number; rounded: number } {
  need(bytes, at, 8);
  const size = u32(bytes, at + 4);
  return { id: fourcc(bytes, at), size, rounded: Math.min(size + (size & 1), 0xffffffff) };
}

/** WebPDecoder::new: read the container's layout (image-webp's read_data). */
function readContainer(bytes: Uint8Array): Container {
  const riff = chunkHeader(bytes, 0);
  if (riff.id !== "RIFF") bad("chunk header RIFF");
  need(bytes, 8, 4);
  if (fourcc(bytes, 8) !== "WEBP") bad("WebP signature");
  const first = chunkHeader(bytes, 12);
  const start = 20;
  const chunks = new Map<string, Range>();
  const c: Container = { width: 0, height: 0, hasAlpha: false, animated: false, numFrames: 0, chunks };
  if (first.id === "VP8 ") {
    need(bytes, start, 3);
    if ((u24(bytes, start) & 1) !== 0) bad("unsupported feature: non-keyframe frames");
    need(bytes, start + 3, 7);
    if (bytes[start + 3] !== 0x9d || bytes[start + 4] !== 0x01 || bytes[start + 5] !== 0x2a) bad("VP8 magic");
    c.width = u16(bytes, start + 6) & 0x3fff;
    c.height = u16(bytes, start + 8) & 0x3fff;
    if (c.width === 0 || c.height === 0) bad("inconsistent image sizes");
    chunks.set("VP8 ", { start, end: start + first.size });
  } else if (first.id === "VP8L") {
    need(bytes, start, 1);
    if (bytes[start] !== 0x2f) bad("lossless signature " + bytes[start]);
    need(bytes, start + 1, 4);
    const header = u32(bytes, start + 1);
    if (header >>> 29 !== 0) bad("lossless version " + (header >>> 29));
    c.width = (1 + header) & 0x3fff;
    c.height = (1 + (header >>> 14)) & 0x3fff;
    c.hasAlpha = ((header >>> 28) & 1) !== 0;
    chunks.set("VP8L", { start, end: start + first.size });
  } else if (first.id === "VP8X") {
    need(bytes, start, 10);
    const flags = bytes[start];
    const icc = (flags & 0b00100000) !== 0;
    const alpha = (flags & 0b00010000) !== 0;
    const exif = (flags & 0b00001000) !== 0;
    const xmp = (flags & 0b00000100) !== 0;
    const animation = (flags & 0b00000010) !== 0;
    void icc;
    c.width = u24(bytes, start + 4) + 1;
    c.height = u24(bytes, start + 7) + 1;
    if (c.width * c.height > 0xffffffff) bad("image too large");

    let position = start + first.rounded;
    const maxPosition = position + Math.max(riff.size - 12, 0);
    let lossy = false;
    while (position < maxPosition) {
      if (position + 8 > bytes.length) break;
      const h = chunkHeader(bytes, position);
      const range = { start: position + 8, end: position + 8 + h.size };
      position += 8 + h.rounded;
      if (KNOWN.has(h.id) && !chunks.has(h.id)) chunks.set(h.id, range);
      if (h.id === "ANMF") {
        c.numFrames++;
        if (h.size < 24) bad("invalid chunk size");
        need(bytes, range.start + 12, 4);
        if (!lossy) {
          const sub = chunkHeader(bytes, range.start + 16);
          if (sub.id === "VP8 " || sub.id === "ALPH") lossy = true;
        }
      }
    }
    if (
      (animation && (!chunks.has("ANIM") || !chunks.has("ANMF"))) ||
      (exif && !chunks.has("EXIF")) ||
      (xmp && !chunks.has("XMP ")) ||
      (!animation && chunks.has("VP8 ") === chunks.has("VP8L"))
    ) {
      bad("an expected chunk was missing");
    }
    if (animation) {
      const anim = chunks.get("ANIM")!;
      if (anim.end - anim.start > 6) bad("invalid chunk size");
      need(bytes, anim.start, anim.end - anim.start);
      if (anim.end - anim.start < 6) bad("unexpected end of file");
    }
    const anmf = chunks.get("ANMF");
    if (anmf !== undefined) {
      let p = anmf.start + 16;
      for (let i = 0; i < 2; i++) {
        const sub = chunkHeader(bytes, p);
        if (!chunks.has(sub.id)) chunks.set(sub.id, { start: p + 8, end: p + 8 + sub.size });
        p += 8 + sub.rounded;
        if (p + 8 > anmf.end) break;
      }
    }
    c.hasAlpha = alpha;
    c.animated = animation;
  } else {
    bad("chunk header " + JSON.stringify(first.id));
  }
  return c;
}

function decodeLossless(bytes: Uint8Array, r: Range, width: number, height: number, out: Uint8Array): void {
  new LosslessDecoder(new BitReader(bytes, r.start, Math.min(r.end, bytes.length))).decodeFrame(width, height, false, out);
}

/** read_alpha_chunk: the filter and the raw (still filtered) alpha plane. */
function readAlpha(bytes: Uint8Array, r: Range, width: number, height: number): { filter: number; data: Uint8Array } {
  const end = Math.min(r.end, bytes.length);
  if (r.start >= end) bad("unexpected end of file");
  const info = bytes[r.start];
  if (((info >> 4) & 3) > 1) bad("alpha chunk preprocessing flag invalid");
  const compression = info & 3;
  if (compression > 1) bad("invalid compression method");
  const n = width * height;
  const data = new Uint8Array(n);
  if (compression === 1) {
    const argb = new Uint8Array(n * 4);
    new LosslessDecoder(new BitReader(bytes, r.start + 1, end)).decodeFrame(width, height, true, argb);
    for (let i = 0; i < n; i++) data[i] = argb[i * 4 + 1];
  } else {
    if (end - (r.start + 1) < n) bad("unexpected end of file");
    data.set(bytes.subarray(r.start + 1, r.start + 1 + n));
  }
  return { filter: (info >> 2) & 3, data };
}

/** Undo the alpha filter into the alpha bytes of rgba (get_alpha_predictor plus the stored value). */
function applyAlpha(rgba: Uint8Array, width: number, height: number, filter: number, data: Uint8Array): void {
  const w4 = width * 4;
  for (let y = 0; y < height; y++) {
    const row = y * w4 + 3;
    const src = y * width;
    for (let x = 0; x < width; x++) {
      const i = row + x * 4;
      let pred = 0;
      if (filter !== 0 && (x !== 0 || y !== 0)) {
        if (filter === 1) pred = x === 0 ? rgba[i - w4] : rgba[i - 4];
        else if (filter === 2) pred = y === 0 ? rgba[i - 4] : rgba[i - w4];
        else if (x === 0) pred = rgba[i - w4];
        else if (y === 0) pred = rgba[i - 4];
        else {
          const g = rgba[i - 4] + rgba[i - w4] - rgba[i - w4 - 4];
          pred = g < 0 ? 0 : g > 255 ? 255 : g;
        }
      }
      rgba[i] = pred + data[src + x];
    }
  }
}

const IMAGE_MAX_ALLOC = 512 * 1024 * 1024;

const divBy255 = (v: number): number => (((v + 0x80) >> 8) + v + 0x80) >> 8;

/** extended::composite_frame with no clear colour, frame pixels as RGBA (opaque frames at alpha 255). */
function composite(
  canvas: Uint8Array,
  cw: number,
  ch: number,
  frame: Uint8Array,
  fx: number,
  fy: number,
  fw: number,
  fh: number,
  frameHasAlpha: boolean,
  blend: boolean,
): void {
  if (fx === 0 && fy === 0 && fw === cw && fh === ch && !blend) {
    canvas.set(frame);
    return;
  }
  const width = Math.min(fw, Math.max(cw - fx, 0));
  const height = Math.min(fh, Math.max(ch - fy, 0));
  if (!(frameHasAlpha && blend)) {
    for (let y = 0; y < height; y++) canvas.set(frame.subarray(y * fw * 4, (y * fw + width) * 4), (fx + (y + fy) * cw) * 4);
    return;
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const s = (x + y * fw) * 4;
      const d = (x + fx + (y + fy) * cw) * 4;
      const srcA = frame[s + 3];
      if (srcA === 0) continue;
      const dstA = divBy255(canvas[d + 3] * (255 - srcA));
      const blendA = srcA + dstA;
      const scale = Math.floor((1 << 24) / blendA);
      canvas[d] = ((frame[s] * srcA + canvas[d] * dstA) * scale) >>> 24;
      canvas[d + 1] = ((frame[s + 1] * srcA + canvas[d + 1] * dstA) * scale) >>> 24;
      canvas[d + 2] = ((frame[s + 2] * srcA + canvas[d + 2] * dstA) * scale) >>> 24;
      canvas[d + 3] = blendA;
    }
  }
}

interface Animation {
  next: number;
  canvas: Uint8Array;
}

/** read_frame: decode the ANMF chunk at a.next, composite it onto a.canvas and return its duration. */
function readFrame(bytes: Uint8Array, c: Container, a: Animation): number {
  const h = chunkHeader(bytes, a.next);
  if (h.id !== "ANMF" || h.size < 32) bad("chunk header ANMF");
  const p = a.next + 8;
  need(bytes, p, 16);
  const fx = u24(bytes, p) * 2;
  const fy = u24(bytes, p + 3) * 2;
  const fw = u24(bytes, p + 6) + 1;
  const fh = u24(bytes, p + 9) + 1;
  if (fw > 16384 || fh > 16384) bad("image too large");
  if (fx + fw > c.width || fy + fh > c.height) bad("frame outside image");
  const duration = u24(bytes, p + 12);
  const flags = bytes[p + 15];
  const blend = (flags & 0b10) === 0;

  const sub = chunkHeader(bytes, p + 16);
  if (sub.rounded + 24 > h.size) bad("chunk header " + JSON.stringify(sub.id));
  const s = p + 24;
  const frame = new Uint8Array(fw * fh * 4);
  let frameHasAlpha = true;
  if (sub.id === "VP8 ") {
    const vp8 = decodeVp8(bytes, s, Math.min(s + sub.size, bytes.length));
    if (vp8.width !== fw || vp8.height !== fh) bad("inconsistent image sizes");
    vp8ToRgba(vp8, frame);
    frameHasAlpha = false;
  } else if (sub.id === "VP8L") {
    decodeLossless(bytes, { start: s, end: s + sub.size }, fw, fh, frame);
  } else if (sub.id === "ALPH") {
    if (sub.rounded + 32 > h.size) bad("chunk header ALPH");
    const alpha = readAlpha(bytes, { start: s, end: s + sub.size }, fw & 0xffff, fh & 0xffff);
    const next = s + sub.rounded;
    const image = chunkHeader(bytes, next);
    if (sub.size + image.size + 32 > h.size) bad("chunk header " + JSON.stringify(image.id));
    const vp8 = decodeVp8(bytes, next + 8, Math.min(next + 8 + image.size, bytes.length));
    // image-webp does not compare these sizes and writes a mismatched frame out of place or panics.
    if (vp8.width !== fw || vp8.height !== fh) bad("inconsistent image sizes");
    vp8ToRgba(vp8, frame);
    applyAlpha(frame, fw, fh, alpha.filter, alpha.data);
  } else {
    bad("chunk header " + JSON.stringify(sub.id));
  }
  composite(a.canvas, c.width, c.height, frame, fx, fy, fw, fh, frameHasAlpha, blend);
  a.next += h.size + 8;
  return duration;
}

function opaque(rgba: Uint8Array): void {
  const px = new Uint32Array(rgba.buffer, rgba.byteOffset, rgba.length >> 2);
  for (let i = 0; i < px.length; i++) px[i] |= 0xff000000;
}

/** Decode a WebP to RGBA8 exactly as dith v0.8.1 does (the first frame of an animation). */
export function decodeWebp(bytes: Uint8Array): Image {
  if (!isWebp(bytes)) bad("signature");
  const c = readContainer(bytes);
  const { width, height } = c;
  // ImageReader::decode reserves the decoder's buffer (Rgb8 or Rgba8) against image's default
  // 512 MiB allocation limit before decoding.
  if (width * height * (c.hasAlpha ? 4 : 3) > IMAGE_MAX_ALLOC) bad("memory limit exceeded");
  if (c.animated) {
    const a: Animation = { next: c.chunks.get("ANMF")!.start - 8, canvas: new Uint8Array(width * height * 4) };
    readFrame(bytes, c, a);
    if (!c.hasAlpha) opaque(a.canvas);
    return { width, height, data: a.canvas };
  }
  const data = new Uint8Array(width * height * 4);
  const lossless = c.chunks.get("VP8L");
  if (lossless !== undefined) {
    decodeLossless(bytes, lossless, width, height, data);
    if (!c.hasAlpha) opaque(data);
    return { width, height, data };
  }
  const lossy = c.chunks.get("VP8 ");
  if (lossy === undefined) bad("an expected chunk was missing");
  const vp8 = decodeVp8(bytes, lossy.start, Math.min(lossy.end, bytes.length));
  if (vp8.width !== width || vp8.height !== height) bad("inconsistent image sizes");
  vp8ToRgba(vp8, data);
  if (c.hasAlpha) {
    const alphaChunk = c.chunks.get("ALPH");
    if (alphaChunk === undefined) bad("an expected chunk was missing");
    const alpha = readAlpha(bytes, alphaChunk, width & 0xffff, height & 0xffff);
    applyAlpha(data, vp8.width, vp8.height, alpha.filter, alpha.data);
  }
  return { width, height, data };
}

/**
 * Every frame of an animated WebP, composited, with its duration (image's AnimationDecoder for
 * WebP, as dith's animate command reads one). A still WebP is one frame with no delay.
 */
export function decodeWebpFrames(bytes: Uint8Array): Frame[] {
  if (!isWebp(bytes)) bad("signature");
  const c = readContainer(bytes);
  if (!c.animated) return [{ image: decodeWebp(bytes), delayMs: 0 }];
  const a: Animation = { next: c.chunks.get("ANMF")!.start - 8, canvas: new Uint8Array(c.width * c.height * 4) };
  const frames: Frame[] = [];
  for (let i = 0; i < c.numFrames; i++) {
    const delayMs = readFrame(bytes, c, a);
    const data = a.canvas.slice();
    if (!c.hasAlpha) opaque(data);
    frames.push({ image: { width: c.width, height: c.height, data }, delayMs });
  }
  return frames;
}
