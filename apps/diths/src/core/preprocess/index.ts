/**
 * Port of dith-core v0.8.1 src/preprocess.rs: size planning, resize (contain, cover, stretch),
 * the pixel-size downscale and upscale, alpha flattening, blur, sharpen, auto-levels, the tonal
 * adjustments and the post-dither alpha modes.
 */

import { asU32, clamp, f32, round } from "../math/f32.ts";
import type { Image, ResolvedRecipe, Rgb } from "../types.ts";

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

/**
 * One stage of prepare. `resize` (Lanczos3), `crop` and `blur` make a new image; the others change
 * their image in place.
 */
type PrepareStep =
  | { kind: "resize"; width: number; height: number }
  | { kind: "crop"; x: number; y: number; width: number; height: number }
  | { kind: "flatten"; background: Rgb }
  | { kind: "blur"; sigma: number }
  | { kind: "sharpen"; amount: number }
  | { kind: "levels" }
  | { kind: "tone"; opts: PreprocessOptions };

/** What prepare does to a `srcWidth` x `srcHeight` image, in order, and the size it is finally scaled to. */
interface PreparePlan {
  steps: PrepareStep[];
  finalWidth: number;
  finalHeight: number;
}

/**
 * preprocess.rs prepare's stages and their conditions: resize (cover is a resize and a centre crop),
 * pixel-size downscale, flatten, blur, sharpen, auto-levels, tone. Every executor runs these steps.
 */
function planPrepare(srcWidth: number, srcHeight: number, opts: PreprocessOptions): PreparePlan {
  const [finalWidth, finalHeight] = planDimensions(srcWidth, srcHeight, opts);
  const steps: PrepareStep[] = [];
  if (finalWidth !== srcWidth || finalHeight !== srcHeight) {
    if (opts.width != null && opts.height != null && opts.fit === "cover") {
      const ratio = Math.max(f32(finalWidth / srcWidth), f32(finalHeight / srcHeight));
      const scaledW = asU32(Math.max(Math.ceil(f32(srcWidth * ratio)), finalWidth));
      const scaledH = asU32(Math.max(Math.ceil(f32(srcHeight * ratio)), finalHeight));
      steps.push({ kind: "resize", width: scaledW, height: scaledH });
      steps.push({ kind: "crop", x: (scaledW - finalWidth) >>> 1, y: (scaledH - finalHeight) >>> 1, width: finalWidth, height: finalHeight });
    } else {
      steps.push({ kind: "resize", width: finalWidth, height: finalHeight });
    }
  }
  const ps = Math.max(opts.pixel_size, 1);
  if (ps > 1) steps.push({ kind: "resize", width: Math.max(Math.floor(finalWidth / ps), 1), height: Math.max(Math.floor(finalHeight / ps), 1) });
  if (opts.alpha_mode === "flatten") steps.push({ kind: "flatten", background: opts.background });
  if (opts.blur > C_001) steps.push({ kind: "blur", sigma: clamp(opts.blur, C_01, 20) });
  if (opts.sharpen > C_001) steps.push({ kind: "sharpen", amount: clamp(opts.sharpen, 0, 5) });
  if (opts.auto_levels) steps.push({ kind: "levels" });
  const tonal = Math.abs(opts.brightness) > C_1E4 || Math.abs(opts.contrast) > C_1E4 || Math.abs(f32(opts.gamma - 1)) > C_1E4 || Math.abs(f32(opts.saturation - 1)) > C_1E4 || opts.grayscale || opts.invert;
  if (tonal) steps.push({ kind: "tone", opts });
  return { steps, finalWidth, finalHeight };
}

/** preprocess.rs prepare: planPrepare's steps on the calling thread. `src` is never changed. */
export async function prepare(src: Image, opts: PreprocessOptions): Promise<PreparedImage> {
  const { steps, finalWidth, finalHeight } = planPrepare(src.width, src.height, opts);
  let img = src;
  for (const step of steps) img = await runStep(img, src, step);
  return { working: img, finalWidth, finalHeight };
}

/** One step of prepare on `img`; a step that works in place first copies the caller's `src`. */
async function runStep(img: Image, src: Image, step: PrepareStep): Promise<Image> {
  if (step.kind === "resize") return (await import("./resample.ts")).resizeLanczos3(img, step.width, step.height);
  if (step.kind === "crop") return (await import("./resample.ts")).crop(img, step.x, step.y, step.width, step.height);
  if (step.kind === "blur") return (await import("./blur.ts")).gaussianBlur(img, step.sigma);
  const out = owned(img, src);
  if (step.kind === "flatten") (await import("./tone.ts")).flattenAlpha(out, step.background);
  else if (step.kind === "sharpen") (await import("./blur.ts")).applyUnsharpMask(out, step.amount);
  else if (step.kind === "levels") (await import("./tone.ts")).applyAutoLevels(out);
  else (await import("./tone.ts")).applyTonalAdjustments(out, step.opts);
  return out;
}

/** `img` when prepare made it, else a copy of the caller's `src` to change in place (Rust's `Cow::into_owned`). */
function owned(img: Image, src: Image): Image {
  return img === src ? { width: src.width, height: src.height, data: src.data.slice() } : img;
}

const BAYER4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/** preprocess.rs finalize_image: post-dither alpha mode, then the nearest-neighbour upscale. */
export async function finalizeImage(dithered: Image, prepared: PreparedImage, opts: PreprocessOptions): Promise<Image> {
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
  if (dithered.width !== prepared.finalWidth || dithered.height !== prepared.finalHeight) {
    return (await import("./resample.ts")).resizeNearest(dithered, prepared.finalWidth, prepared.finalHeight);
  }
  return dithered;
}
