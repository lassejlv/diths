/**
 * Animated dithering public entry point (thin wrapper; the animation engine loads on first call).
 */

import type { Easing, FloatRange, ScreenDrift, SweepMode, TemporalMode, U32Range } from "./core/animate/index.ts";
import { colorHistogram } from "./core/pipeline.ts";
import type { Palette as CorePalette } from "./core/palette/palette.ts";
import type { Frame, Image } from "./core/types.ts";
import { invalid, toDithError } from "./errors.ts";
import type { GenerateOptions, Generator } from "./generated.ts";
import { DitherResult } from "./result.ts";
import type { ColorUsage, Input, Recipe } from "./types.ts";

export type { Easing, FloatRange, ScreenDrift, SweepMode, TemporalMode, U32Range };

/** One rendered animation frame. */
export interface AnimatedFrame {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
  readonly delayMs: number;
}

/** Explicit frame entry when animating a sequence of inputs. */
export interface FrameInput {
  input: Input;
  delayMs?: number;
}

/** Sources `animate()` accepts: a generator name, a single image / animated GIF / APNG / animated WebP, or an array of frames. */
export type AnimateSource = Generator | Input | readonly (Input | FrameInput)[];

/** Container formats `AnimateResult.toBlob()` and `.toDataURL()` support. */
export type AnimateOutputFormat = "gif" | "apng" | "webp" | "spritesheet";

/** Options for `animate()`. */
export interface AnimateOptions extends GenerateOptions {
  /** Number of frames to render for procedural loops or still-image animations. */
  frames?: number;
  /** Duration in seconds (used with `fps` when `frames` is omitted). */
  duration?: number;
  /** Target frames per second (1..=60). Defaults to 15 for procedural/still loops; preserves delays for GIF/APNG/WebP inputs when omitted. */
  fps?: number;
  /** Maximum number of frames to decode from an animated GIF, APNG, or WebP input. */
  maxFrames?: number;
  /** Number of procedural cycles across the loop (default 1). */
  cycles?: number;
  /** Starting procedural phase offset in [0, 1) (default 0). */
  phaseOffset?: number;
  /** Reverse procedural motion direction (default false). */
  reverse?: boolean;
  /** Append interior frames in reverse to form a seamless ping-pong loop (default false). */
  pingPong?: boolean;
  /** Repeat the first frame N extra times (default 0). */
  holdStart?: number;
  /** Repeat the last frame N extra times (default 0). */
  holdEnd?: number;
  /** Loop count for GIF, APNG, and WebP output (0 = loop forever, default 0). */
  loops?: number;
  /** Temporal dithering mode (default `"locked"`). */
  temporal?: TemporalMode;
  /** Frames between seed changes in `"boil"` or `"grain"` mode (default 1). */
  boilRate?: number;
  /** Perturbation amplitude for `"boil"` mode (0..=0.5). */
  boilAmount?: number;
  /** Per-frame ordered-screen drift vector `{ dx, dy }` or `"DX,DY"` string. */
  screenDrift?: ScreenDrift | string;
  /** Easing curve for procedural phase and parameter sweeps (default `"linear"`). */
  easing?: Easing;
  /** Step count when `easing: "steps"` (default 6). */
  easingSteps?: number;
  /** Sweep shape across frames: `"linear"` or `"pulse"` (default `"linear"`). */
  sweepMode?: SweepMode;
  /** Sweep dither bias across frames (e.g. `{ start: -0.3, end: 0.3 }` or `"-0.3..0.3"`). */
  sweepBias?: FloatRange | string;
  /** Sweep contrast across frames. */
  sweepContrast?: FloatRange | string;
  /** Sweep brightness across frames. */
  sweepBrightness?: FloatRange | string;
  /** Sweep gamma across frames. */
  sweepGamma?: FloatRange | string;
  /** Sweep dither strength across frames. */
  sweepStrength?: FloatRange | string;
  /** Sweep pixel size across frames (e.g. `{ start: 8, end: 1 }` or `"8..1"`). */
  sweepPixelSize?: U32Range | string;
  /** Rotate palette colors by one entry per frame (default false). */
  cyclePalette?: boolean;
  /** Extract a fresh adaptive palette per frame instead of sharing one across the animation (default false). */
  perFramePalette?: boolean;
  /** Luminance diff threshold (0..=1) for `"locked-diff"` temporal mode (default 0). */
  diffThreshold?: number;
  /** Halo margin in pixels (0..=256) around changed pixels in `"locked-diff"` mode (default 4). */
  diffMargin?: number;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/**
 * A dithered animation. Inspect `frames` directly, draw frames to a `<canvas>`, or encode
 * to animated WebP (smallest), lossless APNG, animated GIF, or a PNG spritesheet.
 */
export class AnimateResult {
  readonly frames: AnimatedFrame[];
  readonly width: number;
  readonly height: number;
  readonly palette: string[];
  readonly paletteName: string;
  readonly histogram: ColorUsage[];
  readonly source: { width: number; height: number };
  readonly changedPixels: number[];
  readonly recipe: Recipe;
  readonly loops: number;

  private readonly coreFrames: Frame[];
  private readonly corePalette: CorePalette;
  private readonly perFramePalette: boolean;
  private readonly optimizeDefault: boolean;
  private readonly makeSpritesheet: (frames: readonly Frame[], columns: number | null) => { image: Image; columns: number; rows: number };

  /** @internal */
  constructor(
    coreFrames: Frame[],
    corePalette: CorePalette,
    histogram: ColorUsage[],
    sourceDimensions: [number, number],
    changedPixels: number[],
    recipe: Recipe,
    loops: number,
    perFramePalette: boolean,
    makeSpritesheet: (frames: readonly Frame[], columns: number | null) => { image: Image; columns: number; rows: number },
  ) {
    this.coreFrames = coreFrames;
    this.corePalette = corePalette;
    this.perFramePalette = perFramePalette;
    this.optimizeDefault = Boolean(recipe.export?.optimize);
    this.makeSpritesheet = makeSpritesheet;
    this.frames = coreFrames.map((f) => ({
      data: new Uint8ClampedArray(f.image.data.buffer, f.image.data.byteOffset, f.image.data.byteLength),
      width: f.image.width,
      height: f.image.height,
      delayMs: f.delayMs,
    }));
    this.width = coreFrames[0]?.image.width ?? 0;
    this.height = coreFrames[0]?.image.height ?? 0;
    this.palette = corePalette.hexColors();
    this.paletteName = corePalette.name;
    this.histogram = histogram;
    this.source = { width: sourceDimensions[0], height: sourceDimensions[1] };
    this.changedPixels = changedPixels;
    this.recipe = recipe;
    this.loops = loops;
  }

  /** Encode as an animated GIF (exact palette delta-compressed, or NeuQuant quantized when >256 colors). */
  async toGIF(options: { loops?: number } = {}): Promise<Uint8Array> {
    try {
      const { encodeGif } = await import("./core/animate/encode-gif.ts");
      return encodeGif(this.coreFrames, this.corePalette, options.loops ?? this.loops, this.perFramePalette);
    } catch (err) {
      throw toDithError(err);
    }
  }

  /** Encode as a lossless Animated PNG (APNG) with delta bounding boxes and Over blending. */
  async toAPNG(options: { loops?: number; optimize?: boolean } = {}): Promise<Uint8Array> {
    try {
      const { encodeApng } = await import("./core/codecs/apng.ts");
      return await encodeApng(this.coreFrames, options.loops ?? this.loops, options.optimize ?? this.optimizeDefault);
    } catch (err) {
      throw toDithError(err);
    }
  }

  /** Encode as a lossless Animated WebP (VP8L delta subframes + OVER blending — typically smallest). */
  async toWebP(options: { loops?: number } = {}): Promise<Uint8Array> {
    try {
      const { encodeAnimatedWebp } = await import("./core/codecs/webp-anim.ts");
      return encodeAnimatedWebp(this.coreFrames, options.loops ?? this.loops);
    } catch (err) {
      throw toDithError(err);
    }
  }

  /** Compose all frames left-to-right, top-to-bottom into a single spritesheet `DitherResult`. */
  toSpritesheet(options: { columns?: number } = {}): DitherResult {
    const { image } = this.makeSpritesheet(this.coreFrames, options.columns ?? null);
    const rgba = new Uint8ClampedArray(image.data.buffer, image.data.byteOffset, image.data.byteLength);
    return new DitherResult(
      {
        rgba,
        width: image.width,
        height: image.height,
        palette: this.palette,
        histogram: colorHistogram(image),
        source: this.source,
        working: { width: image.width, height: image.height },
      },
      this.recipe,
    );
  }

  /** Encode as a `Blob` (`"gif"` by default, or `"apng"` / `"webp"` / `"spritesheet"`). */
  async toBlob(format: AnimateOutputFormat = "gif"): Promise<Blob> {
    const [bytes, mime] = await this.encodeFormat(format);
    return new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime });
  }

  /** Encode as a `data:` URL (`"gif"` by default, or `"apng"` / `"webp"` / `"spritesheet"`). */
  async toDataURL(format: AnimateOutputFormat = "gif"): Promise<string> {
    const [bytes, mime] = await this.encodeFormat(format);
    return `data:${mime};base64,${toBase64(bytes)}`;
  }

  private async encodeFormat(format: AnimateOutputFormat): Promise<[Uint8Array, string]> {
    if (format === "gif") return [await this.toGIF(), "image/gif"];
    if (format === "apng") return [await this.toAPNG(), "image/png"];
    if (format === "webp") return [await this.toWebP(), "image/webp"];
    if (format === "spritesheet") return [await this.toSpritesheet().toPNG(), "image/png"];
    throw invalid("format", `'${String(format)}' is not an animation format`, ["gif", "apng", "webp", "spritesheet"]);
  }
}

/**
 * Create a dithered animation from:
 * - a procedural generator name (e.g. `"sphere"`, `"mesh"`, `"waves"`, `"plasma"`),
 * - an animated GIF, APNG, or animated WebP (re-dithered across all frames),
 * - a still image (animated via film boil, grain, screen drift, palette cycling, or sweeps), or
 * - an explicit array of frame inputs.
 */
export async function animate(source: AnimateSource, options: AnimateOptions = {}): Promise<AnimateResult> {
  return (await import("./animate-runner.ts")).runAnimate(source, options);
}
