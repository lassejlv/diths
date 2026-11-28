/**
 * overlay.rs: ink overlays, exact line work composited over a finished dither. Overlay pixels are
 * never dithered: each block snaps to the nearest palette colour (or one fixed colour), with
 * transparency cut at 50% or screened by a 4x4 Bayer matrix, whole --pixel-size blocks at a time.
 * Layers are files in a recipe; the host decodes them (SVG through the browser) and passes images.
 */

import { invalidAsset } from "./errors.ts";
import { f32 } from "./math/f32.ts";
import type { Palette } from "./palette/palette.ts";
import { resizeNearest } from "./preprocess/resample.ts";
import type { Image, OverlayOptions } from "./types.ts";

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const BAYER_THRESHOLD = BAYER4.map((v) => f32(f32(v + 0.5) / 16));
const HALF = f32(0.5);

/** load_overlay after decoding: a layer at exactly width x height (nearest-neighbour, so edges stay hard). */
export function overlayAtSize(img: Image, width: number, height: number): Image {
  return img.width === width && img.height === height ? img : resizeNearest(img, width, height);
}

/** composite_overlay: ink every block of \`target\` the overlay covers enough. */
export function compositeOverlay(target: Image, overlay: Image, palette: Palette, opts: OverlayOptions, pixelSize: number): void {
  const { width: w, height: h, data: dst } = target;
  const src = overlay.data;
  const ps = Math.max(pixelSize, 1);
  for (let by = 0; by < Math.ceil(h / ps); by++) {
    for (let bx = 0; bx < Math.ceil(w / ps); bx++) {
      const x0 = bx * ps;
      const y0 = by * ps;
      const x1 = Math.min(x0 + ps, w);
      const y1 = Math.min(y0 + ps, h);
      let alpha = 0;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * w + x) * 4;
          const a = src[i + 3];
          alpha += a;
          r += src[i] * a;
          g += src[i + 1] * a;
          b += src[i + 2] * a;
        }
      }
      const coverage = f32(f32(alpha) / f32((x1 - x0) * (y1 - y0) * 255));
      const threshold = opts.alpha === "dither" ? BAYER_THRESHOLD[(by & 3) * 4 + (bx & 3)] : HALF;
      if (alpha === 0 || coverage < threshold) continue;
      let ink = opts.color;
      if (!ink) {
        const mr = Math.floor(r / alpha);
        const mg = Math.floor(g / alpha);
        const mb = Math.floor(b / alpha);
        ink = palette.colors[palette.nearestIndexFromSrgb(f32(mr / 255), f32(mg / 255), f32(mb / 255))];
      }
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * w + x) * 4;
          dst[i] = ink.r;
          dst[i + 1] = ink.g;
          dst[i + 2] = ink.b;
          dst[i + 3] = 255;
        }
      }
    }
  }
}

/** apply_overlays: every layer in order; \`layers[i]\` is the decoded image of \`opts.layers[i]\`. */
export function applyOverlays(target: Image, opts: OverlayOptions, layers: readonly Image[], palette: Palette, pixelSize: number): void {
  opts.layers.forEach((path, i) => {
    const img = layers[i];
    if (!img) throw invalidAsset("overlay", path, "no image was passed for this layer");
    compositeOverlay(target, overlayAtSize(img, target.width, target.height), palette, opts, pixelSize);
  });
}
