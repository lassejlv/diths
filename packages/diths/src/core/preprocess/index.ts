/**
 * Port of dith-core v0.8.1 src/preprocess.rs: size planning, resize (contain, cover, stretch),
 * the pixel-size downscale and upscale, alpha flattening, blur, sharpen, auto-levels, the tonal
 * adjustments and the post-dither alpha modes.
 */

import { asU32, clamp, f32, round } from "../math/f32.ts";
import type { Image, ResolvedRecipe } from "../types.ts";
import { applyUnsharpMask, gaussianBlur } from "./blur.ts";
import { crop, resizeLanczos3, resizeNearest } from "./resample.ts";
import { applyAutoLevels, applyTonalAdjustments, flattenAlpha } from "./tone.ts";

export type PreprocessOptions = ResolvedRecipe["preprocess"];

/** The image to dither plus the size the result is scaled back to (`pixel_size`). */
export interface PreparedImage {
  working: Image;
  finalWidth: number;
  finalHeight: number;
}

const C_001 = f32(0.01);
const C_01 = f32(0.1);
const C_1E4 = f32(1e-4);

/** preprocess.rs plan_dimensions: the output size for a source size. */
export function planDimensions(srcW: number, srcH: number, opts: PreprocessOptions): [number, number] {
  let w = Math.max(srcW, 1);
  let h = Math.max(srcH, 1);
  const scaled = (v: number, ratio: number) => asU32(Math.max(round(f32(f32(v) * ratio)), 1));
  if (opts.scale != null) {
    const s = Math.min(Math.max(opts.scale, C_001), 16);
    w = scaled(w, s);
    h = scaled(h, s);
  }
  const { width: tw, height: th } = opts;
  if (tw != null && th != null) {
    if (opts.fit === "contain") {
      const ratio = Math.min(f32(f32(tw) / f32(w)), f32(f32(th) / f32(h)));
      w = scaled(w, ratio);
      h = scaled(h, ratio);
    } else {
      w = Math.max(tw, 1);
      h = Math.max(th, 1);
    }
  } else if (tw != null) {
    const ratio = f32(f32(tw) / f32(w));
    w = Math.max(tw, 1);
    h = scaled(h, ratio);
  } else if (th != null) {
    const ratio = f32(f32(th) / f32(h));
    h = Math.max(th, 1);
    w = scaled(w, ratio);
  }
  if (opts.max_dim != null) {
    const maxD = Math.max(opts.max_dim, 1);
    const longest = Math.max(w, h);
    if (longest > maxD) {
      const ratio = f32(f32(maxD) / f32(longest));
      w = scaled(w, ratio);
      h = scaled(h, ratio);
    }
  }
  return [Math.max(w, 1), Math.max(h, 1)];
}

/** preprocess.rs prepare: resize, pixel-size downscale, flatten, blur, sharpen, levels, tone. */
export function prepare(src: Image, opts: PreprocessOptions): PreparedImage {
  const [finalWidth, finalHeight] = planDimensions(src.width, src.height, opts);
  let img = src;
  if (finalWidth !== src.width || finalHeight !== src.height) {
    img = opts.width != null && opts.height != null && opts.fit === "cover" ? resizeCover(src, finalWidth, finalHeight) : resizeLanczos3(src, finalWidth, finalHeight);
  }
  const ps = Math.max(opts.pixel_size, 1);
  if (ps > 1) img = resizeLanczos3(img, Math.max(Math.floor(finalWidth / ps), 1), Math.max(Math.floor(finalHeight / ps), 1));
  if (opts.alpha_mode === "flatten") {
    img = owned(img, src);
    flattenAlpha(img, opts.background);
  }
  if (opts.blur > C_001) img = gaussianBlur(img, clamp(opts.blur, C_01, 20));
  if (opts.sharpen > C_001) {
    img = owned(img, src);
    applyUnsharpMask(img, clamp(opts.sharpen, 0, 5));
  }
  if (opts.auto_levels) {
    img = owned(img, src);
    applyAutoLevels(img);
  }
  const tonal = Math.abs(opts.brightness) > C_1E4 || Math.abs(opts.contrast) > C_1E4 || Math.abs(f32(opts.gamma - 1)) > C_1E4 || Math.abs(f32(opts.saturation - 1)) > C_1E4 || opts.grayscale || opts.invert;
  if (tonal) {
    img = owned(img, src);
    applyTonalAdjustments(img, opts);
  }
  return { working: img, finalWidth, finalHeight };
}

/** `img` when prepare made it, else a copy of the caller's `src` to change in place (Rust's `Cow::into_owned`). */
function owned(img: Image, src: Image): Image {
  return img === src ? { width: src.width, height: src.height, data: src.data.slice() } : img;
}

/** preprocess.rs resize_cover: scale to cover the target, then crop its centre. */
function resizeCover(src: Image, targetW: number, targetH: number): Image {
  const ratio = Math.max(f32(targetW / src.width), f32(targetH / src.height));
  const scaledW = asU32(Math.max(Math.ceil(f32(src.width * ratio)), targetW));
  const scaledH = asU32(Math.max(Math.ceil(f32(src.height * ratio)), targetH));
  const scaled = resizeLanczos3(src, scaledW, scaledH);
  return crop(scaled, (scaledW - targetW) >>> 1, (scaledH - targetH) >>> 1, targetW, targetH);
}

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/** preprocess.rs finalize_image: post-dither alpha mode, then the nearest-neighbour upscale. */
export function finalizeImage(dithered: Image, prepared: PreparedImage, opts: PreprocessOptions): Image {
  const px = dithered.data;
  if (opts.alpha_mode === "threshold") {
    for (let i = 3; i < px.length; i += 4) px[i] = px[i] >= 128 ? 255 : 0;
  } else if (opts.alpha_mode === "dither") {
    const { width, height } = dithered;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4 + 3;
        const threshold = (BAYER4[(y & 3) * 4 + (x & 3)] + 0.5) / 16;
        px[i] = f32(px[i] / 255) >= threshold ? 255 : 0;
      }
    }
  }
  if (dithered.width !== prepared.finalWidth || dithered.height !== prepared.finalHeight) return resizeNearest(dithered, prepared.finalWidth, prepared.finalHeight);
  return dithered;
}
