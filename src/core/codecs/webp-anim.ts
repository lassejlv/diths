/**
 * Lossless Animated WebP encoder (VP8X + ANIM + ANMF with VP8L delta subframes).
 *
 * Each frame after the first stores only the even-aligned bounding box of pixels that changed
 * relative to the previous frame, and compares SOURCE (overwrite) vs OVER (setting unchanged
 * pixels transparent so VP8L compresses long runs) to pick the smaller bitstream per frame.
 */

import { DithError } from "../errors.ts";
import { crop } from "../preprocess/resample.ts";
import type { Frame, Image } from "../types.ts";
import { concatBytes } from "./png.ts";
import { encodeVp8lPayload } from "./webp.ts";

const MAX_DIM = 16384;

function putU24LE(out: Uint8Array, at: number, v: number): void {
  out[at] = v & 0xff;
  out[at + 1] = (v >>> 8) & 0xff;
  out[at + 2] = (v >>> 16) & 0xff;
}

function putFourCC(out: Uint8Array, at: number, cc: string): void {
  out[at] = cc.charCodeAt(0);
  out[at + 1] = cc.charCodeAt(1);
  out[at + 2] = cc.charCodeAt(2);
  out[at + 3] = cc.charCodeAt(3);
}

/** Even-aligned bounding box `[x, y, width, height]` of pixels differing between `prev` and `cur`. */
function changedRegionEven(prev: Image, cur: Image): [number, number, number, number] {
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
  if (x0 === Infinity) return [0, 0, 1, 1];
  // WebP ANMF stores offsets divided by 2, so frame origin must be even.
  const ex = x0 & ~1;
  const ey = y0 & ~1;
  return [ex, ey, x1 - ex + 1, y1 - ey + 1];
}

/**
 * Try building an OVER-blended delta subframe where unchanged pixels become transparent (0).
 * Returns null if any changed pixel is non-opaque (OVER would blend instead of replacing) or
 * if fewer than 15% of pixels in the bounding box are unchanged.
 */
function buildOverSubframe(prev: Image, sub: Image, fx: number, fy: number): Image | null {
  const out = new Uint8Array(sub.data);
  const px = new Uint32Array(out.buffer, 0, sub.width * sub.height);
  const shown = new Uint32Array(prev.data.buffer, prev.data.byteOffset, prev.width * prev.height);
  let unchanged = 0;
  for (let y = 0; y < sub.height; y++) {
    const rowStart = (fy + y) * prev.width + fx;
    for (let x = 0; x < sub.width; x++) {
      const p = y * sub.width + x;
      if (px[p] === shown[rowStart + x]) {
        px[p] = 0;
        unchanged++;
      } else if (px[p] >>> 24 !== 255) {
        return null;
      }
    }
  }
  if (unchanged * 100 < px.length * 15) return null;
  return { width: sub.width, height: sub.height, data: out };
}

function makeAnmfChunk(fx: number, fy: number, fw: number, fh: number, durationMs: number, blendOver: boolean, vp8l: Uint8Array): Uint8Array {
  const paddedVp8lLen = vp8l.length + (vp8l.length & 1);
  const bodyLen = 16 + 8 + paddedVp8lLen;
  const out = new Uint8Array(8 + bodyLen);
  const view = new DataView(out.buffer);
  putFourCC(out, 0, "ANMF");
  view.setUint32(4, bodyLen, true);
  // ANMF 16-byte header
  putU24LE(out, 8, fx >>> 1);
  putU24LE(out, 11, fy >>> 1);
  putU24LE(out, 14, fw - 1);
  putU24LE(out, 17, fh - 1);
  putU24LE(out, 20, Math.min(Math.max(Math.round(durationMs), 0), 0xffffff));
  // bit 1: 0 = alpha-blend (OVER), 1 = no blend (SOURCE); bit 0: 0 = no dispose
  out[23] = blendOver ? 0 : 0b10;
  // Nested VP8L chunk
  putFourCC(out, 24, "VP8L");
  view.setUint32(28, vp8l.length, true);
  out.set(vp8l, 32);
  return out;
}

/** Encode dithered animation frames as a lossless Animated WebP (`loops = 0` repeats forever). */
export function encodeAnimatedWebp(frames: readonly Frame[], loops = 0): Uint8Array {
  if (frames.length === 0) {
    throw new DithError("RUNTIME_ERROR", "cannot encode animated WebP from empty frame list", "Provide at least one animation frame.");
  }
  const { width: w, height: h } = frames[0].image;
  if (w > MAX_DIM || h > MAX_DIM) {
    throw new DithError("RUNTIME_ERROR", `WebP supports at most ${MAX_DIM}x${MAX_DIM} pixels, got ${w}x${h}`, "Encode a smaller animation (maxDim) or use another format.");
  }
  for (let i = 1; i < frames.length; i++) {
    if (frames[i].image.width !== w || frames[i].image.height !== h) {
      throw new DithError(
        "RUNTIME_ERROR",
        `cannot encode animated WebP: frame ${i + 1} is ${frames[i].image.width}x${frames[i].image.height} but frame 1 is ${w}x${h}`,
        "All animation frames must share one size.",
      );
    }
  }

  let hasAlpha = false;
  for (const f of frames) {
    const d = f.image.data;
    for (let i = 3; i < d.length; i += 4) {
      if (d[i] < 255) {
        hasAlpha = true;
        break;
      }
    }
    if (hasAlpha) break;
  }

  const anmfChunks: Uint8Array[] = [];
  for (let i = 0; i < frames.length; i++) {
    const cur = frames[i].image;
    let fx = 0;
    let fy = 0;
    let sub = cur;
    let blendOver = false;
    let vp8l: Uint8Array;

    if (i === 0) {
      vp8l = encodeVp8lPayload(cur);
    } else {
      const prev = frames[i - 1].image;
      const [rx, ry, rw, rh] = changedRegionEven(prev, cur);
      fx = rx;
      fy = ry;
      sub = rx === 0 && ry === 0 && rw === w && rh === h ? cur : crop(cur, rx, ry, rw, rh);
      vp8l = encodeVp8lPayload(sub);
      const overSub = buildOverSubframe(prev, sub, fx, fy);
      if (overSub) {
        const overVp8l = encodeVp8lPayload(overSub);
        if (overVp8l.length < vp8l.length) {
          vp8l = overVp8l;
          blendOver = true;
          hasAlpha = true;
        }
      }
    }
    anmfChunks.push(makeAnmfChunk(fx, fy, sub.width, sub.height, frames[i].delayMs, blendOver, vp8l));
  }

  // VP8X (18 bytes) + ANIM (14 bytes) + ANMF chunks
  const vp8x = new Uint8Array(18);
  const vp8xView = new DataView(vp8x.buffer);
  putFourCC(vp8x, 0, "VP8X");
  vp8xView.setUint32(4, 10, true);
  // bit 1 = Animation (0x02), bit 4 = Alpha (0x10)
  vp8x[8] = 0x02 | (hasAlpha ? 0x10 : 0);
  putU24LE(vp8x, 12, w - 1);
  putU24LE(vp8x, 15, h - 1);

  const anim = new Uint8Array(14);
  const animView = new DataView(anim.buffer);
  putFourCC(anim, 0, "ANIM");
  animView.setUint32(4, 6, true);
  // Background color BGRA = 0,0,0,0; loop count u16 LE
  animView.setUint16(12, Math.min(Math.max(loops, 0), 0xffff), true);

  let payloadLen = 4 + vp8x.length + anim.length;
  for (const c of anmfChunks) payloadLen += c.length;

  const riffHeader = new Uint8Array(12);
  putFourCC(riffHeader, 0, "RIFF");
  new DataView(riffHeader.buffer).setUint32(4, payloadLen, true);
  putFourCC(riffHeader, 8, "WEBP");

  return concatBytes([riffHeader, vp8x, anim, ...anmfChunks]);
}
