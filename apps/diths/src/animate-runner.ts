/**
 * Lazy-loaded animation runner (pulled in only when `animate()` is called).
 */

import {
  applyHolds,
  applyPingPong,
  composeSpritesheet,
  decodeAnimatedBytes,
  defaultAnimDitherOptions,
  ditherAnimationFrames,
  EASINGS,
  fpsDelayMs,
  generateProceduralFrames,
  parseFloatRange,
  parseScreenDrift,
  parseU32Range,
  SWEEP_MODES,
  TEMPORAL_MODES,
  type AnimDitherOptions,
  type FloatRange,
  type ScreenDrift,
  type U32Range,
} from "./core/animate/index.ts";
import type { GenerateOptions as CoreGenerateOptions, Pattern } from "./core/generate/index.ts";
import { f32 } from "./core/math/f32.ts";
import type { Frame, Image } from "./core/types.ts";
import * as engine from "./engine.ts";
import { invalid, toDithError } from "./errors.ts";
import { GENERATORS, type GenerateOptions } from "./generated.ts";
import { toEncodedBytes, toPixels } from "./input.ts";
import { apiError, buildGenerate, buildRecipe } from "./options.ts";
import type { Input, Recipe, Rgb } from "./types.ts";
import { AnimateResult, type AnimateOptions, type AnimateSource, type FrameInput } from "./animate.ts";

const ANIMATE_ONLY_KEYS = new Set([
  "frames",
  "duration",
  "fps",
  "maxFrames",
  "cycles",
  "phaseOffset",
  "reverse",
  "pingPong",
  "holdStart",
  "holdEnd",
  "loops",
  "temporal",
  "boilRate",
  "boilAmount",
  "screenDrift",
  "easing",
  "easingSteps",
  "sweepMode",
  "sweepBias",
  "sweepContrast",
  "sweepBrightness",
  "sweepGamma",
  "sweepStrength",
  "sweepPixelSize",
  "cyclePalette",
  "perFramePalette",
  "diffThreshold",
  "diffMargin",
]);

function splitBaseOptions(options: AnimateOptions): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options)) {
    if (!ANIMATE_ONLY_KEYS.has(key) && value !== undefined) out[key] = value;
  }
  return out;
}

function isFrameInput(item: Input | FrameInput): item is FrameInput {
  return typeof item === "object" && item !== null && "input" in item && !("data" in item);
}

export async function runAnimate(source: AnimateSource, options: AnimateOptions): Promise<AnimateResult> {
  const prepared = await prepareAnimation(source, options);
  return prepared.render();
}

export async function prepareAnimation(source: AnimateSource, options: AnimateOptions): Promise<{
  rawFrames: Frame[];
  recipe: Recipe;
  render(recipe?: Recipe): Promise<AnimateResult>;
}> {
  const resolveFloatRange = (v: FloatRange | string | undefined): FloatRange | null =>
    v === undefined ? null : typeof v === "string" ? parseFloatRange(v) : { start: f32(v.start), end: f32(v.end) };
  const resolveU32Range = (v: U32Range | string | undefined): U32Range | null =>
    v === undefined ? null : typeof v === "string" ? parseU32Range(v) : { start: v.start, end: v.end };
  const resolveDrift = (v: ScreenDrift | string | undefined): ScreenDrift | null =>
    v === undefined ? null : typeof v === "string" ? parseScreenDrift(v) : { dx: v.dx, dy: v.dy };

  if (options.temporal !== undefined && !(TEMPORAL_MODES as readonly string[]).includes(options.temporal)) {
    throw invalid("temporal", `'${String(options.temporal)}' is not a temporal mode`, TEMPORAL_MODES);
  }
  if (options.easing !== undefined && !(EASINGS as readonly string[]).includes(options.easing)) {
    throw invalid("easing", `'${String(options.easing)}' is not an easing curve`, EASINGS);
  }
  if (options.sweepMode !== undefined && !(SWEEP_MODES as readonly string[]).includes(options.sweepMode)) {
    throw invalid("sweepMode", `'${String(options.sweepMode)}' is not a sweep mode`, SWEEP_MODES);
  }

  const loops = options.loops ?? 0;
  const animOpts: AnimDitherOptions = {
    ...defaultAnimDitherOptions(),
    ...(options.temporal !== undefined && { temporal: options.temporal }),
    ...(options.boilRate !== undefined && { boil_rate: options.boilRate }),
    ...(options.boilAmount !== undefined && { boil_amount: f32(options.boilAmount) }),
    screen_drift: resolveDrift(options.screenDrift),
    ...(options.easing !== undefined && { easing: options.easing }),
    ...(options.easingSteps !== undefined && { easing_steps: options.easingSteps }),
    ...(options.sweepMode !== undefined && { sweep_mode: options.sweepMode }),
    sweep_bias: resolveFloatRange(options.sweepBias),
    sweep_contrast: resolveFloatRange(options.sweepContrast),
    sweep_brightness: resolveFloatRange(options.sweepBrightness),
    sweep_gamma: resolveFloatRange(options.sweepGamma),
    sweep_strength: resolveFloatRange(options.sweepStrength),
    sweep_pixel_size: resolveU32Range(options.sweepPixelSize),
    cycle_palette: options.cyclePalette ?? false,
    per_frame_palette: options.perFramePalette ?? false,
    ...(options.diffThreshold !== undefined && { diff_threshold: f32(options.diffThreshold) }),
    ...(options.diffMargin !== undefined && { diff_margin: options.diffMargin }),
  };

  const baseOpts = splitBaseOptions(options);
  const isGenerator = typeof source === "string" && (GENERATORS as readonly string[]).includes(source);

  let rawFrames: Frame[];
  let plainRecipe: Recipe;

  try {
    if (isGenerator) {
      const built = buildGenerate(source, baseOpts as GenerateOptions);
      plainRecipe = built.recipe;
      const fps = options.fps ?? 15;
      const frameCount = options.frames ?? (options.duration !== undefined ? Math.max(1, Math.round(options.duration * fps)) : 24);
      const genSource = built.source;
      const inflate = (genSource.inflate ?? {}) as Record<string, number | undefined>;
      const { inflateParams } = await import("./core/generate/command.ts");
      const coreGen: CoreGenerateOptions = {
        pattern: source as Pattern,
        width: (genSource.width as number | undefined) ?? 640,
        height: (genSource.height as number | undefined) ?? 480,
        angle: f32((genSource.angle as number | undefined) ?? 135),
        frequency: f32((genSource.frequency as number | undefined) ?? 1),
        stops: genSource.stops as Rgb[],
        seed: (genSource.seed as number | bigint | undefined) ?? 42,
        phase: f32((genSource.phase as number | undefined) ?? 0),
        motion_amplitude: f32((genSource.motion_amplitude as number | undefined) ?? 1),
        shape: genSource.shape as CoreGenerateOptions["shape"],
        inflate: inflateParams({
          depth: inflate.depth,
          specular: inflate.specular,
          rim: inflate.rim,
          ambient: inflate.ambient,
          blend: inflate.blend,
          groundShadow: inflate.ground_shadow,
        }),
      };
      rawFrames = await generateProceduralFrames(coreGen, {
        frame_count: frameCount,
        fps,
        cycles: f32(options.cycles ?? 1),
        phase_offset: f32(options.phaseOffset ?? 0),
        easing: animOpts.easing,
        easing_steps: animOpts.easing_steps,
        reverse: options.reverse ?? false,
      });
    } else if (Array.isArray(source)) {
      if (source.length === 0) throw invalid("source", "frame array must contain at least one frame");
      plainRecipe = buildRecipe(baseOpts, false);
      const defaultDelay = fpsDelayMs(options.fps ?? 12);
      rawFrames = await Promise.all(
        source.map(async (entry) => {
          const item = isFrameInput(entry) ? entry : { input: entry, delayMs: defaultDelay };
          const pixels = await toPixels(item.input);
          const image = engine.asImage(pixels.data, pixels.width, pixels.height);
          return { image, delayMs: item.delayMs ?? defaultDelay };
        }),
      );
    } else {
      plainRecipe = buildRecipe(baseOpts, false);
      const input = source as Input;
      const encoded = await toEncodedBytes(input);
      const decoded = encoded ? await decodeAnimatedBytes(encoded, options.fps ?? null, options.maxFrames ?? null) : null;
      if (decoded) {
        rawFrames = decoded;
      } else {
        const pixels = await toPixels(input);
        const image: Image = engine.asImage(pixels.data, pixels.width, pixels.height);
        const fps = options.fps ?? 12;
        const count = options.frames ?? (options.duration !== undefined ? Math.max(1, Math.round(options.duration * fps)) : 12);
        const delayMs = fpsDelayMs(fps);
        const hasExplicitMotion =
          options.temporal !== undefined ||
          options.screenDrift !== undefined ||
          options.cyclePalette ||
          options.sweepBias !== undefined ||
          options.sweepContrast !== undefined ||
          options.sweepBrightness !== undefined ||
          options.sweepGamma !== undefined ||
          options.sweepStrength !== undefined ||
          options.sweepPixelSize !== undefined;
        if (!hasExplicitMotion && count > 1) animOpts.temporal = "boil";
        rawFrames = Array.from({ length: Math.max(1, count) }, () => ({ image, delayMs }));
      }
    }
  } catch (err) {
    throw apiError(toDithError(err));
  }

  const frames = rawFrames.slice();
  if (options.pingPong) applyPingPong(frames);
  applyHolds(frames, options.holdStart ?? 0, options.holdEnd ?? 0);
  return {
    rawFrames,
    recipe: plainRecipe,
    async render(recipe = plainRecipe) {
      try {
        const out = await ditherAnimationFrames(frames, engine.resolvePlainRecipe(recipe), animOpts);
        return new AnimateResult(
          out.frames, out.palette, out.histogram, out.source_dimensions, out.changed_pixels,
          recipe, loops, animOpts.per_frame_palette, composeSpritesheet,
        );
      } catch (err) {
        throw apiError(toDithError(err));
      }
    },
  };
}
