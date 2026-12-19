/**
 * animate.rs dither_animation_frames: per-frame preprocessing with tonal and pixel-size sweeps,
 * one shared palette, per-frame dither sweeps, film boil and grain cadence, screen drift, palette
 * cycling, locked-diff redraw masks, finalizing and ink overlays.
 */

import { ditherImage } from "../dither/index.ts";
import { notPorted, validation } from "../errors.ts";
import { clamp, displayF32, f32 } from "../math/f32.ts";
import type { Palette } from "../palette/palette.ts";
import { colorHistogram, resolvePalette, validateRecipe, type PipelineAssets } from "../pipeline.ts";
import { finalizeImage, prepare, type PreparedImage, type PreprocessOptions } from "../preprocess/index.ts";
import { countChangedPixels } from "../diff.ts";
import type { Frame, Image, ResolvedRecipe } from "../types.ts";
import { applyEasing, sampleFloat, sampleU32, sweepShape, type AnimDitherOptions, type AnimatedOutput } from "./options.ts";

/** Decoded overlay images: one per recipe overlay layer, and one per frame for overlay_frames (same order as the paths). */
export interface AnimOverlays {
  layers: readonly Image[];
  frames: readonly Image[];
}

const C_045 = f32(0.045);
const C_011 = f32(0.11);
const C_G0 = f32(0.1);
const C_HALF = f32(0.5);
const C_15 = f32(1.5);
const BOIL_SEED = 0x9e3779b97f4a7c15n;
const GRAIN_SEED = 0xbf58476d1ce4e5b9n;
const LUMA_R = f32(0.2126);
const LUMA_G = f32(0.7152);
const LUMA_B = f32(0.0722);

/** frame_sweep_t: linear progress through the frames, shaped by the sweep mode, then eased. */
export function frameSweepT(frameIdx: number, total: number, opts: AnimDitherOptions): number {
  const raw = total <= 1 ? 0 : f32(frameIdx / (total - 1));
  return applyEasing(opts.easing, sweepShape(opts.sweep_mode, raw), opts.easing_steps);
}

function samePrep(a: PreprocessOptions, b: PreprocessOptions): boolean {
  for (const k of Object.keys(a) as (keyof PreprocessOptions)[]) {
    const x = a[k];
    const y = b[k];
    if (k === "background") {
      const p = x as PreprocessOptions["background"];
      const q = y as PreprocessOptions["background"];
      if (p.r !== q.r || p.g !== q.g || p.b !== q.b) return false;
    } else if (x !== y) return false;
  }
  return true;
}

function sameImage(a: Image, b: Image): boolean {
  if (a === b) return true;
  if (a.width !== b.width || a.height !== b.height) return false;
  const x = a.data;
  const y = b.data;
  if (x.length % 4 === 0 && x.byteOffset % 4 === 0 && y.byteOffset % 4 === 0) {
    const p = new Uint32Array(x.buffer, x.byteOffset, x.length >> 2);
    const q = new Uint32Array(y.buffer, y.byteOffset, y.length >> 2);
    for (let i = 0; i < p.length; i++) if (p[i] !== q[i]) return false;
    return true;
  }
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

/** Rust's saturating i32 multiply. */
function saturatingMul(a: number, b: number): number {
  return Math.min(Math.max(a * b, -2147483648), 2147483647);
}

/**
 * dither_animation_frames. `overlays` holds the decoded recipe overlay layers and, when
 * `opts.overlay_frames` is set, one decoded image per frame (paths and images in the same order).
 */
export async function ditherAnimationFrames(raw: readonly Frame[], recipe: ResolvedRecipe, opts: AnimDitherOptions, overlays: AnimOverlays = { layers: [], frames: [] }, assets: PipelineAssets = {}): Promise<AnimatedOutput> {
  validateRecipe(recipe);
  if (!raw.length) throw validation("frames", "animation contains zero frames");
  if (opts.boil_rate === 0) throw validation("boil-rate", "must be >= 1");
  if (opts.boil_amount != null && !(opts.boil_amount >= 0 && opts.boil_amount <= C_HALF)) throw validation("boil-amount", `must be in 0.0..=0.5 (got ${displayF32(opts.boil_amount)})`);
  if (!(opts.diff_threshold >= 0 && opts.diff_threshold <= 1)) throw validation("diff-threshold", `must be in 0.0..=1.0 (got ${displayF32(opts.diff_threshold)})`);
  if (opts.diff_margin > 256) throw validation("diff-margin", `must be in 0..=256 (got ${opts.diff_margin})`);
  const total = raw.length;
  if (opts.overlay_frames.length && opts.overlay_frames.length !== total) throw validation("overlay-frames", `lists ${opts.overlay_frames.length} overlays but the animation has ${total} frames`);
  const sourceDimensions: [number, number] = [raw[0].image.width, raw[0].image.height];

  const sweepT = Array.from({ length: total }, (_, i) => frameSweepT(i, total, opts));
  const prepOpts: PreprocessOptions[] = sweepT.map((t) => {
    const p = { ...recipe.preprocess };
    if (opts.sweep_contrast) p.contrast = clamp(sampleFloat(opts.sweep_contrast, t), -1, 1);
    if (opts.sweep_brightness) p.brightness = clamp(sampleFloat(opts.sweep_brightness, t), -1, 1);
    if (opts.sweep_gamma) p.gamma = clamp(sampleFloat(opts.sweep_gamma, t), C_G0, 5);
    if (opts.sweep_pixel_size) p.pixel_size = Math.min(Math.max(sampleU32(opts.sweep_pixel_size, t), 1), 64);
    return p;
  });

  const prepared: PreparedImage[] = [];
  const slot: number[] = [];
  for (let i = 0; i < total; i++) {
    const repeats = i > 0 && samePrep(prepOpts[i], prepOpts[i - 1]) && sameImage(raw[i].image, raw[i - 1].image);
    if (!repeats) prepared.push(await prepare(raw[i].image, prepOpts[i]));
    slot.push(prepared.length - 1);
  }
  const preparedOf = (i: number) => prepared[slot[i]];

  const spec = recipe.palette;
  const perFrame = spec.mode === "adaptive" && opts.per_frame_palette;
  const adaptiveMod = spec.mode === "adaptive" ? await import("../palette/adaptive.ts") : null;
  const sharedPalette =
    spec.mode === "adaptive" && !perFrame
      ? adaptiveMod!.extractAdaptivePaletteFromFrames(
          Array.from({ length: total }, (_, i) => preparedOf(i).working),
          spec.value,
          recipe.dither.seed,
        )
      : await resolvePalette(recipe, prepared[0].working, assets);
  const framePalettes: Palette[] = [];
  const boilRate = Math.max(opts.boil_rate, 1);

  const dithered: Image[] = [];
  for (let i = 0; i < total; i++) {
    const t = sweepT[i];
    const d: ResolvedRecipe["dither"] = { ...recipe.dither, pattern_offset: [recipe.dither.pattern_offset[0], recipe.dither.pattern_offset[1]] };
    if (opts.sweep_bias) d.bias = clamp(sampleFloat(opts.sweep_bias, t), -C_HALF, C_HALF);
    if (opts.sweep_strength) d.strength = clamp(sampleFloat(opts.sweep_strength, t), 0, C_15);
    const tick = Math.floor(i / boilRate);
    if (opts.temporal === "boil" || opts.temporal === "grain") {
      const boil = opts.temporal === "boil";
      d.pattern_offset = [Math.imul(tick, boil ? 19 : 29) >>> 0, Math.imul(tick, boil ? 31 : 47) >>> 0];
      d.seed = BigInt.asUintN(64, BigInt(d.seed) + BigInt(tick) * (boil ? BOIL_SEED : GRAIN_SEED));
      d.noise = opts.boil_amount ?? Math.max(d.noise, boil ? C_045 : C_011);
    }
    if (opts.screen_drift) {
      const dx = (((d.pattern_offset[0] | 0) + saturatingMul(i, opts.screen_drift.dx)) | 0) % 1024;
      const dy = (((d.pattern_offset[1] | 0) + saturatingMul(i, opts.screen_drift.dy)) | 0) % 1024;
      d.pattern_offset = [dx < 0 ? dx + 1024 : dx, dy < 0 ? dy + 1024 : dy];
    }
    const palette = perFrame ? adaptiveMod!.extractAdaptivePalette(preparedOf(i).working, spec.value as number, d.seed) : sharedPalette;
    const img = await ditherImage(preparedOf(i).working, palette, d);
    if (opts.cycle_palette && palette.length >= 2) applyPaletteCycle(img, palette, i, total);
    dithered.push(img);
    framePalettes.push(palette);
  }

  if (opts.temporal === "locked-diff") {
    for (let i = 1; i < total; i++) {
      const previous = dithered[i - 1];
      const current = dithered[i];
      const before = preparedOf(i - 1).working;
      const after = preparedOf(i).working;
      if (previous.width !== current.width || previous.height !== current.height || before.width !== after.width || before.height !== after.height || before.width !== current.width || before.height !== current.height) continue;
      const cell = Math.max(prepOpts[i].pixel_size, 1);
      const mask = sourceChangeMask(before, after, opts.diff_threshold, Math.ceil(opts.diff_margin / cell));
      const cur = new Uint32Array(current.data.buffer, current.data.byteOffset, mask.length);
      const old = new Uint32Array(previous.data.buffer, previous.data.byteOffset, mask.length);
      for (let p = 0; p < mask.length; p++) if (!mask[p]) cur[p] = old[p];
    }
  }

  const hasOverlays = (recipe.overlay && recipe.overlay.layers.length > 0) || opts.overlay_frames.length > 0;
  const overlayMod = hasOverlays ? await import("../overlay.ts") : null;
  const frames: Frame[] = [];
  for (let i = 0; i < dithered.length; i++) {
    const image = await finalizeImage(dithered[i], preparedOf(i), prepOpts[i]);
    if (overlayMod) {
      const layers = recipe.overlay ? recipe.overlay.layers.map((_, k) => overlays.layers[k]) : [];
      if (i < opts.overlay_frames.length) layers.push(overlays.frames[i]);
      for (const layer of layers) {
        if (!layer) notPorted("overlay");
        overlayMod.compositeOverlay(image, overlayMod.overlayAtSize(layer, image.width, image.height), framePalettes[i], recipe.overlay ?? { layers: [], color: null, alpha: "threshold" }, prepOpts[i].pixel_size);
      }
    }
    frames.push({ image, delayMs: raw[i].delayMs });
  }

  const changed = [0];
  for (let i = 1; i < total; i++) changed.push(countChangedPixels(frames[i - 1].image, frames[i].image));
  return {
    frames,
    palette: sharedPalette,
    source_dimensions: sourceDimensions,
    output_dimensions: [frames[0].image.width, frames[0].image.height],
    histogram: colorHistogram(frames[0].image),
    changed_pixels: changed,
  };
}

/**
 * source_change_mask: 1 where the source changed between two prepared frames (any RGBA change, or
 * a luminance or alpha move above `threshold`), grown by `grow` pixels in a square.
 */
export function sourceChangeMask(before: Image, after: Image, threshold: number, grow: number): Uint8Array {
  const { width: w, height: h } = before;
  const a = before.data;
  const b = after.data;
  const changed = new Uint8Array(w * h);
  for (let p = 0, i = 0; p < changed.length; p++, i += 4) {
    if (threshold <= 0) {
      changed[p] = a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3] ? 1 : 0;
    } else {
      const la = f32(f32(f32(f32(LUMA_R * a[i]) + f32(LUMA_G * a[i + 1])) + f32(LUMA_B * a[i + 2])) / 255);
      const lb = f32(f32(f32(f32(LUMA_R * b[i]) + f32(LUMA_G * b[i + 1])) + f32(LUMA_B * b[i + 2])) / 255);
      changed[p] = Math.abs(f32(la - lb)) > threshold || f32(Math.abs(a[i + 3] - b[i + 3]) / 255) > threshold ? 1 : 0;
    }
  }
  if (grow === 0) return changed;
  const rows = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) dilateLine(changed, rows, y * w, 1, w, grow);
  const grown = new Uint8Array(w * h);
  for (let x = 0; x < w; x++) dilateLine(rows, grown, x, w, h, grow);
  return grown;
}

/** out[k] = any of src over [k - r, k + r] along one line of `n` cells `step` apart. */
function dilateLine(src: Uint8Array, out: Uint8Array, start: number, step: number, n: number, r: number): void {
  let count = 0;
  for (let k = 0; k <= Math.min(r, n - 1); k++) count += src[start + k * step];
  for (let k = 0; k < n; k++) {
    out[start + k * step] = count > 0 ? 1 : 0;
    const enter = k + r + 1;
    const leave = k - r;
    if (enter < n) count += src[start + enter * step];
    if (leave >= 0) count -= src[start + leave * step];
  }
}

/** apply_palette_cycle: rotate every palette colour by `frame * n / total` entries. */
export function applyPaletteCycle(img: Image, palette: Palette, frameIdx: number, total: number): void {
  const colors = palette.colors;
  const n = colors.length;
  const shift = Math.floor((frameIdx * n) / Math.max(total, 1)) % n;
  if (shift === 0) return;
  const lut = new Map<number, number>();
  colors.forEach((c, i) => {
    const to = colors[(i + shift) % n];
    lut.set((c.r << 16) | (c.g << 8) | c.b, (to.r << 16) | (to.g << 8) | to.b);
  });
  const px = img.data;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] === 0) continue;
    const mapped = lut.get((px[i] << 16) | (px[i + 1] << 8) | px[i + 2]);
    if (mapped === undefined) continue;
    px[i] = mapped >>> 16;
    px[i + 1] = (mapped >>> 8) & 255;
    px[i + 2] = mapped & 255;
  }
}
