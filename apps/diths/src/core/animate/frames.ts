/**
 * animate.rs frame sources and sequencing: procedural loops, decoded animations (GIF, APNG, and
 * animated WebP through the lazy-loaded codecs), ping-pong, holds and sprite sheets.
 */

import type { GenerateOptions } from "../generate/index.ts";
import { f32 } from "../math/f32.ts";
import { newImage, type Frame, type Image } from "../types.ts";
import { applyEasing, type ProceduralMotion } from "./options.ts";

/** Delay of one frame at `fps` (clamped to 1..=60), at least 16 ms. */
export function fpsDelayMs(fps: number): number {
  return Math.max(Math.floor(1000 / Math.min(Math.max(fps, 1), 60)), 16);
}

/** f32::rem_euclid(1.0). */
function remEuclid1(x: number): number {
  const r = x % 1;
  return r < 0 ? f32(r + 1) : r;
}

/** generate_procedural_frames: one generator render per frame at its eased loop phase. */
export async function generateProceduralFrames(base: GenerateOptions, motion: ProceduralMotion): Promise<Frame[]> {
  const { generatePattern } = await import("../generate/index.ts");
  const count = Math.max(motion.frame_count, 1);
  const delayMs = fpsDelayMs(motion.fps);
  const frames: Frame[] = [];
  for (let i = 0; i < count; i++) {
    const eased = applyEasing(motion.easing, f32(i / count), motion.easing_steps);
    const directed = motion.reverse ? f32(1 - eased) : eased;
    const phase = remEuclid1(f32(motion.phase_offset + f32(directed * motion.cycles)));
    frames.push({ image: generatePattern({ ...base, phase }), delayMs });
  }
  return frames;
}

/** A decoded animation frame: composited RGBA and its delay as a fraction of milliseconds (image::Delay). */
export interface DecodedFrame {
  image: Image;
  delayNumerMs: number;
  delayDenomMs: number;
}

/** convert_image_frames: keep at most `maxFrames`, take delays from the file (under 20 ms becomes 100 ms) unless `fps` overrides them. */
export function convertImageFrames(raw: readonly DecodedFrame[], fps: number | null, maxFrames: number | null): Frame[] {
  const limit = Math.max(maxFrames ?? Number.MAX_SAFE_INTEGER, 1);
  const override = fps == null ? null : fpsDelayMs(fps);
  return raw.slice(0, limit).map((f) => {
    const rawMs = f.delayDenomMs === 0 ? 100 : Math.floor(f.delayNumerMs / f.delayDenomMs);
    return { image: f.image, delayMs: override ?? (rawMs < 20 ? 100 : rawMs) };
  });
}

/** Container kinds decode_animated_frames reads, by file extension. */
export type AnimatedContainer = "gif" | "png" | "webp";

/**
 * Decode every composited frame of an animated GIF, APNG, or animated WebP, or return null when the
 * bytes hold a single still image. GIF always returns its frames, even one.
 */
export async function decodeContainerFrames(bytes: Uint8Array, container: AnimatedContainer): Promise<DecodedFrame[] | null> {
  if (container === "png" && !isApng(bytes)) return null;
  if (container === "webp" && !isAnimatedWebp(bytes)) return null;
  if (container === "png") {
    return (await import("../codecs/apng.ts")).decodeApngFrames(bytes);
  }
  const frames = container === "gif" ? (await import("../codecs/gif.ts")).decodeGifFrames(bytes) : (await import("../codecs/webp-decode.ts")).decodeWebpFrames(bytes);
  return frames.map((f) => ({ image: f.image, delayNumerMs: f.delayMs, delayDenomMs: 1 }));
}

/** Whether PNG bytes carry an acTL chunk before their image data (PngDecoder::is_apng). */
function isApng(bytes: Uint8Array): boolean {
  if (bytes.length < 8 || bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return false;
  let at = 8;
  while (at + 8 <= bytes.length) {
    const len = ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    if (type === "acTL") return true;
    if (type === "IDAT" || type === "IEND") return false;
    at += 12 + len;
  }
  return false;
}

/** Whether WebP bytes are an extended file with the animation flag set. */
function isAnimatedWebp(bytes: Uint8Array): boolean {
  return bytes.length > 20 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]) === "WEBP" && String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]) === "VP8X" && (bytes[20] & 2) !== 0;
}

/** Sniff animated container bytes (GIF, animated WebP, or APNG) and decode multi-frame animations, or return null for stills. */
export async function decodeAnimatedBytes(bytes: Uint8Array, fps: number | null, maxFrames: number | null): Promise<Frame[] | null> {
  const isGifBytes = bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61;
  const container: AnimatedContainer | null = isGifBytes ? "gif" : isAnimatedWebp(bytes) ? "webp" : isApng(bytes) ? "png" : null;
  if (!container) return null;
  const raw = await decodeContainerFrames(bytes, container);
  if (!raw) return null;
  const frames = convertImageFrames(raw, fps, maxFrames);
  return frames.length > 1 ? frames : null;
}

/** apply_ping_pong: append the interior frames in reverse. */
export function applyPingPong<T>(frames: T[]): void {
  if (frames.length <= 2) return;
  frames.push(...frames.slice(1, -1).reverse());
}

/** apply_holds: extra copies of the first and last frame, each keeping that frame's delay. */
export function applyHolds<T>(frames: T[], holdStart: number, holdEnd: number): void {
  if (!frames.length) return;
  if (holdStart > 0) frames.unshift(...Array<T>(holdStart).fill(frames[0]));
  if (holdEnd > 0) frames.push(...Array<T>(holdEnd).fill(frames[frames.length - 1]));
}

/** compose_spritesheet: frames left to right, top to bottom, on a transparent sheet; with the grid. */
export function composeSpritesheet(frames: readonly Frame[], columns: number | null): { image: Image; columns: number; rows: number } {
  if (!frames.length) return { image: newImage(1, 1), columns: 1, rows: 1 };
  const count = frames.length;
  const cols = Math.min(Math.max(columns ?? count, 1), count);
  const rows = Math.ceil(count / cols);
  const fw = frames[0].image.width;
  const fh = frames[0].image.height;
  const sheet = newImage(fw * cols, fh * rows);
  const sheetRow = sheet.width * 4;
  frames.forEach((frame, idx) => {
    const ox = (idx % cols) * fw;
    const oy = Math.floor(idx / cols) * fh;
    const { width, height, data } = frame.image;
    const w = Math.min(width, sheet.width - ox);
    const h = Math.min(height, sheet.height - oy);
    for (let y = 0; y < h; y++) sheet.data.set(data.subarray(y * width * 4, (y * width + w) * 4), (oy + y) * sheetRow + ox * 4);
  });
  return { image: sheet, columns: cols, rows };
}
