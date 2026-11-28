/**
 * Browser render target: draw pixels straight into a canvas, crisp (nearest neighbour) at an
 * integer scale, without an encode/decode round trip. SVG output is codecs/svg.ts renderSvg.
 */

import { invalid } from "../errors.ts";

/** What drawTo can paint into: a canvas (resized to fit) or a 2D context (drawn at x, y). */
export type DrawTarget = HTMLCanvasElement | OffscreenCanvas | CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Where and how large drawTo paints. */
export interface DrawOptions {
  /** Whole-number upscale, each pixel becoming a scale x scale block. Default 1. */
  scale?: number;
  /** Left edge in the target, in target pixels. Default 0. */
  x?: number;
  /** Top edge in the target, in target pixels. Default 0. */
  y?: number;
}

/** RGBA pixels as drawTo reads them. */
export interface DrawablePixels {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
}

function isContext(target: DrawTarget): target is CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D {
  return typeof (target as CanvasRenderingContext2D).putImageData === "function";
}

/** Nearest-neighbour upscale of RGBA pixels by a whole number. */
export function scalePixels(img: DrawablePixels, scale: number): Uint8ClampedArray {
  const { width, height, data } = img;
  const src = new Uint32Array(data.buffer, data.byteOffset, width * height);
  const outWidth = width * scale;
  const out = new Uint32Array(outWidth * height * scale);
  for (let y = 0; y < height; y++) {
    const row = y * scale * outWidth;
    for (let x = 0; x < width; x++) out.fill(src[y * width + x], row + x * scale, row + (x + 1) * scale);
    for (let k = 1; k < scale; k++) out.copyWithin(row + k * outWidth, row, row + outWidth);
  }
  return new Uint8ClampedArray(out.buffer);
}

/**
 * Paint img into a canvas or 2D context. A canvas is resized to the image times scale; a
 * context is painted at (x, y) as is. Pixels are copied exactly (putImageData), so translucent
 * pixels replace what was there instead of blending over it.
 */
export function drawTo(target: DrawTarget, img: DrawablePixels, options: DrawOptions = {}): void {
  const scale = options.scale ?? 1;
  if (!Number.isInteger(scale) || scale < 1 || scale > 64) throw invalid("scale", "must be a whole number in 1..=64 (got " + scale + ")");
  let ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  if (isContext(target)) {
    ctx = target;
  } else {
    target.width = img.width * scale;
    target.height = img.height * scale;
    const context = target.getContext("2d") as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!context) throw invalid("target", "this canvas has no 2D context");
    ctx = context;
  }
  if (img.width === 0 || img.height === 0) return;
  const pixels = scale === 1 ? new Uint8ClampedArray(img.data.buffer, img.data.byteOffset, img.width * img.height * 4) : scalePixels(img, scale);
  ctx.putImageData(new ImageData(pixels as Uint8ClampedArray<ArrayBuffer>, img.width * scale, img.height * scale), options.x ?? 0, options.y ?? 0);
}
