/**
 * The `dith animate` command without the file system (commands/animate.rs): resolve the source,
 * recipe, timing and animation options from the CLI's flags, load or generate the raw frames, dither
 * them, encode the container (shrinking frames for --max-size) and build the report the CLI prints.
 * The host reads files through `AnimateHost` and writes the returned files.
 */

import { decodeImage, encodeImage } from "../codecs/index.ts";
import { DithError, invalidAsset, notPorted, validation } from "../errors.ts";
import { resolveRecipeOptions, hexPalette } from "../flags.ts";
import { inflateParams, type GenerateCommandOptions } from "../generate/command.ts";
import { PATTERNS, type GenerateOptions, type Pattern } from "../generate/index.ts";
import { loadInflateShape } from "../generate/inflate.ts";
import { displayF32, f32, jsonF64, round } from "../math/f32.ts";
import { resolvePalette } from "../pipeline.ts";
import { planDimensions, type PreprocessOptions } from "../preprocess/index.ts";
import { cloneRecipe, RECIPE_FLOATS, recipeRecord } from "../recipe.ts";
import { JsonReader, readContent, toJson, type Content } from "../serde.ts";
import type { ColorUsage, Frame, Image, ResolvedRecipe } from "../types.ts";
import { encodeApng } from "../codecs/apng.ts";
import { encodeGif, gifDelayCentis } from "./encode-gif.ts";
import { applyHolds, applyPingPong, composeSpritesheet, decodeAnimatedFrames, generateProceduralFrames } from "./frames.ts";
import { ANIM_FORMATS, EASINGS, inferAnimFormat, parseFloatRange, parseScreenDrift, parseU32Range, SWEEP_MODES, TEMPORAL_MODES, type AnimatedOutput, type AnimDitherOptions, type AnimFormat, type Easing, type FloatRange, type ScreenDrift, type SweepMode, type TemporalMode, type U32Range } from "./options.ts";
import { ditherAnimationFrames, type AnimOverlays } from "./temporal.ts";

/** Files the CLI reads, as the host provides them. Paths are passed through as written. */
export interface AnimateHost {
  exists(path: string): boolean;
  /** The file's bytes; throw (the CLI reports a runtime error) when it cannot be read. */
  read(path: string): Uint8Array;
  /** Image files directly inside `dir` in name order, or null when `dir` is not a directory. */
  listImageFiles?(dir: string): string[] | null;
  /** Decode an image file (SVG needs the host's rasterizer); defaults to the raster decoders. */
  decode?(path: string, bytes: Uint8Array): Image;
}

/** `dith animate` flags, camelCased: the recipe and generate flags plus the animation flags. */
export interface AnimateCommandOptions extends GenerateCommandOptions {
  /** `--timings` JSON file path. */
  timings?: string;
  pattern?: string;
  output?: string;
  animFormat?: AnimFormat;
  framesDir?: string;
  frames?: number;
  duration?: number;
  fps?: number;
  loops?: number;
  temporal?: TemporalMode;
  diffThreshold?: number;
  diffMargin?: number;
  boilRate?: number;
  boilAmount?: number;
  screenDrift?: string | ScreenDrift;
  easing?: Easing;
  easingSteps?: number;
  cycles?: number;
  phaseOffset?: number;
  reverse?: boolean;
  pingPong?: boolean;
  holdStart?: number;
  holdEnd?: number;
  sweepMode?: SweepMode;
  sweepBias?: string | FloatRange;
  sweepContrast?: string | FloatRange;
  sweepBrightness?: string | FloatRange;
  sweepGamma?: string | FloatRange;
  sweepStrength?: string | FloatRange;
  sweepPixelSize?: string | U32Range;
  cyclePalette?: boolean;
  perFramePalette?: boolean;
  maxFrames?: number;
  sheetCols?: number;
  /** Bytes, or a size like "2MB", "500KB", "1.5MiB". */
  maxSize?: number | string;
  noClobber?: boolean;
  dryRun?: boolean;
  emitRecipe?: boolean;
  savePreset?: string;
  view?: boolean;
  fullscreen?: boolean;
  /** `--overlay-frames`: a directory of overlay files (name order) or a comma list. */
  overlayFrames?: string;
}

/** How long one frame shows: milliseconds or a number of frames at --fps. */
export type FrameTime = { ms: number } | { frames: number };

/** Where the raw frames come from. */
export type AnimateSource =
  | { kind: "procedural"; pattern: Pattern }
  | { kind: "gif"; path: string }
  | { kind: "static-boil"; path: string }
  | { kind: "sequence"; files: { path: string; time: FrameTime | null }[] };

/** Everything handle_animate resolves before it loads frames. `recipe` is updated as rendering moves width/height to the canvas or shrinks for --max-size. */
export interface AnimatePlan {
  options: AnimateCommandOptions;
  source: AnimateSource;
  sourceLabel: string;
  recipe: ResolvedRecipe;
  anim: AnimDitherOptions;
  format: AnimFormat;
  temporal: TemporalMode;
  fps: number;
  requestedFrames: number;
  timings: FrameTime[] | null;
  overlayFrames: string[] | null;
  maxSize: number | null;
}

/** One output frame in the report. */
export interface FrameEntry {
  index: number;
  delay_ms: number;
  encoded_delay_ms?: number;
  changed_pixels?: number;
}

/** AnimateReport, with Rust's field order; optional fields are omitted when Rust skips them. */
export interface AnimateReport {
  status: "ok";
  dry_run: boolean;
  source: string;
  output: string | null;
  frames_dir: string | null;
  anim_format: AnimFormat;
  temporal: TemporalMode;
  frame_count: number;
  fps: number | null;
  total_duration_ms: number;
  loops: number;
  preset: string | null;
  algorithm: string;
  color_space: string;
  palette_name: string;
  palette_colors: string[] | null;
  source_dimensions: [number, number];
  frame_dimensions: [number, number];
  spritesheet_grid?: [number, number];
  max_size_bytes?: number;
  size_fit_scale?: number;
  bytes_written: number;
  elapsed_ms: number;
  color_usage: ColorUsage[];
  frames: FrameEntry[];
  changed_pixels_total?: number;
  timing_note?: string;
  saved_preset_path?: string;
  recipe?: ResolvedRecipe;
}

/** A file to write: the -o output or one frames-directory PNG. */
export interface AnimateFile {
  path: string;
  bytes: Uint8Array;
}

export interface AnimateResult {
  report: AnimateReport;
  files: AnimateFile[];
  /** The dithered animation (null for a dry run). */
  animation: AnimatedOutput | null;
}

/** The raw frames after timings, ping-pong and holds, and their dithered animation. */
export interface AnimateFrames {
  raw: Frame[];
  animation: AnimatedOutput;
  /** Milliseconds spent dithering. */
  elapsedMs: number;
  /** Decoded overlay layers and per-frame overlays, reused when --max-size re-renders. */
  overlays: AnimOverlays;
}

/** Extra renders --max-size spends searching upward after the first shrink that fits. */
const MAX_SIZE_REFINE_STEPS = 3;

/** FrameTime::parse: "4200ms" or "84f". */
export function parseFrameTime(spec: string): FrameTime | null {
  const s = spec.trim();
  const int = (t: string) => (/^\+?\d+$/.test(t.trim()) && Number(t.trim()) <= 0xffffffff ? Number(t.trim()) : null);
  if (s.endsWith("ms")) {
    const ms = int(s.slice(0, -2));
    return ms === null ? null : { ms };
  }
  if (s.endsWith("f")) {
    const frames = int(s.slice(0, -1));
    return frames === null ? null : { frames };
  }
  return null;
}

/** FrameTime::to_ms: frames round to the nearest millisecond at `fps`; 10..=65535 ms. */
export function frameTimeMs(t: FrameTime, fps: number): number {
  const ms = "ms" in t ? t.ms : Math.floor((t.frames * 1000 + Math.floor(fps / 2)) / Math.max(fps, 1));
  if (!(ms >= 10 && ms <= 65535)) throw validation("timings", `frame times must be 10..=65535 ms (got ${ms} ms)`);
  return ms;
}

/** default_delay_ms: one frame at `fps`, at least 16 ms. */
export function defaultDelayMs(fps: number): number {
  return Math.max(Math.floor(1000 / (fps === 0 ? 1 : fps)), 16);
}

/** parse_byte_size: "2MB", "500KB", "1.5MiB" or plain bytes (decimal units are 1000-based). */
export function parseByteSize(raw: string): number {
  const trimmed = raw.trim();
  let split = 0;
  while (split < trimmed.length && /[0-9.]/.test(trimmed[split])) split++;
  const num = trimmed.slice(0, split);
  const unit = trimmed.slice(split);
  const value = /^(?:\d+\.?\d*|\.\d+)$/.test(num) ? Number(num) : NaN;
  if (Number.isNaN(value)) throw validation("max-size", `invalid size '${raw}' (expected e.g. 2MB, 500KB, or 750000)`);
  const units: Record<string, number> = { "": 1, b: 1, k: 1e3, kb: 1e3, kib: 1024, m: 1e6, mb: 1e6, mib: 1024 * 1024, g: 1e9, gb: 1e9, gib: 1024 * 1024 * 1024 };
  const key = unit.trim().toLowerCase();
  const multiplier = units[key];
  if (multiplier === undefined) throw validation("max-size", `unknown size unit '${key}' (use B, KB, MB, GB, KiB, MiB, or GiB)`);
  const bytes = Math.round(value * multiplier);
  if (bytes < 1) throw validation("max-size", `size '${raw}' must be at least 1 byte`);
  return bytes;
}

/** serde_json's compact Display of a JSON value. */
function contentJson(c: Content): string {
  switch (c.kind) {
    case "unit":
      return "null";
    case "bool":
      return String(c.value);
    case "u64":
    case "i64":
      return c.value.toString();
    case "f64":
      return jsonF64(c.value);
    case "str":
      return JSON.stringify(c.value);
    case "seq":
      return "[" + c.value.map(contentJson).join(",") + "]";
    case "map": {
      const entries = c.value.map(([k, v]) => [(k as { value: string }).value, contentJson(v)] as const);
      entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      return "{" + entries.map(([k, v]) => JSON.stringify(k) + ":" + v).join(",") + "}";
    }
  }
}

/** read_timings: a JSON list of milliseconds or "4200ms" / "84f" strings. */
export function parseTimings(text: string | Uint8Array, path: string): FrameTime[] {
  let value: Content;
  try {
    const r = new JsonReader(text);
    value = readContent(r);
    r.end();
  } catch (err) {
    throw validation("timings", `'${path}': ${(err as Error).message}`);
  }
  if (value.kind !== "seq") throw validation("timings", 'expected a JSON list such as [4200, 50, "100ms", "1f"]');
  return value.value.map((entry) => {
    const time = entry.kind === "u64" && entry.value <= 0xffffffffn ? { ms: Number(entry.value) } : entry.kind === "str" ? parseFrameTime(entry.value) : null;
    if (!time) throw validation("timings", `unreadable frame time ${contentJson(entry)} (use milliseconds, "4200ms" or "84f")`);
    return time;
  });
}

/** timings_for: exactly one time per frame. */
function timingsFor(timings: readonly FrameTime[], frameCount: number, fps: number): number[] {
  if (timings.length !== frameCount) throw validation("timings", `lists ${timings.length} frame times but the animation has ${frameCount} frames`);
  return timings.map((t) => frameTimeMs(t, fps));
}

/** gif_timing_note: how GIF's 10 ms steps rounded the delays, or undefined when every delay is exact. */
export function gifTimingNote(delays: readonly number[]): string | undefined {
  const rounded = delays.map((d, i) => [i, d, gifDelayCentis(d) * 10] as const).filter(([, d, stored]) => d !== stored);
  if (!rounded.length) return undefined;
  const [i, d, stored] = rounded[0];
  return `GIF stores frame delays in 10 ms steps (20 ms minimum), so it rounded ${rounded.length} of ${delays.length} delays (first: frame ${i}, ${d} ms -> ${stored} ms); use .apng for exact timing`;
}

/** uniform_fps: the playback rate when every frame shows equally long (1..=60), else null. */
export function uniformFps(delays: readonly number[]): number | null {
  const first = delays[0];
  if (first === undefined || first === 0 || first > 1000 || delays.some((d) => d !== first)) return null;
  return Math.min(Math.max(Math.round(1000 / first), 1), 60);
}

function frameEntries(delays: readonly number[], changed: readonly number[] | null, gif: boolean): FrameEntry[] {
  return delays.map((delay_ms, index) => ({
    index,
    delay_ms,
    encoded_delay_ms: gif ? gifDelayCentis(delay_ms) * 10 : undefined,
    changed_pixels: changed ? changed[index] : undefined,
  }));
}

function decodeWith(host: AnimateHost, path: string): Image {
  const bytes = host.read(path);
  if (host.decode) return host.decode(path, bytes);
  if (/\.svg$/i.test(path)) return notPorted("input:svg");
  return decodeImage(bytes);
}

function choice<T extends string>(field: string, value: string, valid: readonly T[]): T {
  if (!(valid as readonly string[]).includes(value)) throw validation(field, `'${value}' is not one of the choices`);
  return value as T;
}

/** Pattern::from_str with clap's ignore_case. */
function patternNamed(name: string): Pattern | null {
  const lower = name.toLowerCase();
  return (PATTERNS as readonly string[]).includes(lower) ? (lower as Pattern) : null;
}

/** split_timed_input: `frame.png:4200ms` / `frame.png:84f` (a path that exists is never split). */
function splitTimedInput(input: string, host: AnimateHost): { path: string; time: FrameTime | null } {
  if (!host.exists(input)) {
    const at = input.lastIndexOf(":");
    const time = at >= 0 ? parseFrameTime(input.slice(at + 1)) : null;
    if (time) return { path: input.slice(0, at), time };
  }
  return { path: input, time: null };
}

/** resolve_animate_source: --pattern, a pattern name, an animated file, a still to boil, or a sequence. */
export function resolveAnimateSource(inputs: readonly string[], o: AnimateCommandOptions, host: AnimateHost): AnimateSource {
  if (o.pattern !== undefined) {
    const pattern = patternNamed(o.pattern);
    if (!pattern) throw validation("pattern", `'${o.pattern}' is not one of the choices`);
    return { kind: "procedural", pattern };
  }
  if (!inputs.length) return { kind: "procedural", pattern: "sphere" };
  const timed = inputs.map((p) => splitTimedInput(p, host));
  if (inputs.length === 1 && timed[0].time === null) {
    const first = inputs[0];
    if (!host.exists(first)) {
      const pattern = patternNamed(first);
      if (pattern) return { kind: "procedural", pattern };
    }
    let animated = false;
    try {
      animated = decodeAnimatedFrames(host.read(first), first, null, 2) !== null;
    } catch (err) {
      if ((err as DithError).code === "NOT_PORTED") throw err;
    }
    return animated ? { kind: "gif", path: first } : { kind: "static-boil", path: first };
  }
  return { kind: "sequence", files: timed };
}

/** parse_overlay_frames: a directory's image files in name order, or a comma list; each must be an image. */
function parseOverlayFrames(spec: string, host: AnimateHost): string[] {
  const listed = host.listImageFiles?.(spec) ?? null;
  if (listed && !listed.length) throw validation("frames", `'${spec}' holds no image files`);
  const files = listed ?? spec.split(",").map((s) => s.trim()).filter(Boolean);
  for (const file of files) {
    if (!host.exists(file)) throw invalidAsset("overlay", file, "No such file or directory (os error 2)");
  }
  return files;
}

/** expand_overlay_frames: one overlay per source frame, repeated like ping-pong and holds repeat frames. */
function expandOverlayFrames(list: readonly string[], frameCount: number, o: AnimateCommandOptions): string[] {
  if (list.length !== frameCount) throw validation("overlay-frames", `lists ${list.length} overlays but the animation has ${frameCount} frames`);
  const expanded = [...list];
  if (o.pingPong) applyPingPong(expanded);
  applyHolds(expanded, o.holdStart ?? 0, o.holdEnd ?? 0);
  return expanded;
}

const range = (v: string | FloatRange | undefined): FloatRange | null => (v === undefined ? null : typeof v === "string" ? parseFloatRange(v) : { start: f32(v.start), end: f32(v.end) });

/** handle_animate up to loading frames: validation, the recipe, the source, timing and animation options. */
export function resolveAnimate(inputs: readonly string[], o: AnimateCommandOptions, host: AnimateHost): AnimatePlan {
  const source = resolveAnimateSource(inputs, o, host);
  const procedural = source.kind === "procedural";
  const recipe = resolveRecipeOptions(o, { procedural });
  const overlayFrames = o.overlayFrames !== undefined ? parseOverlayFrames(o.overlayFrames, host) : null;
  const wantsView = !!(o.view || o.fullscreen);
  if (o.output === undefined && o.framesDir === undefined && !wantsView && !o.dryRun) throw validation("output", "pass -o <out.gif|out.apng|sheet.png>, --frames-dir <DIR>, or --view");
  const fps = o.fps ?? 15;
  let requestedFrames: number;
  if (o.duration !== undefined) {
    const dur = f32(o.duration);
    if (!(dur >= f32(0.1) && dur <= 30)) throw validation("duration", `must be in 0.1..=30.0 seconds (got ${displayF32(dur)})`);
    requestedFrames = Math.min(Math.max(round(f32(dur * f32(fps))), 2), 240);
  } else {
    requestedFrames = o.frames ?? 24;
  }
  if (!(requestedFrames >= 2 && requestedFrames <= 240)) throw validation("frames", `must be in 2..=240 (got ${requestedFrames})`);
  if (o.fps !== undefined && !(o.fps >= 1 && o.fps <= 60)) throw validation("fps", `must be in 1..=60 (got ${o.fps})`);
  const format: AnimFormat = o.animFormat !== undefined ? choice("anim-format", o.animFormat, ANIM_FORMATS) : o.output !== undefined ? inferAnimFormat(o.output) : o.framesDir !== undefined ? "frames" : "gif";
  if (o.noClobber && !o.dryRun && o.output !== undefined && host.exists(o.output)) {
    throw new DithError("OUTPUT_EXISTS", `output file already exists at '${o.output}' (pass --overwrite to replace it)`, "Pass --overwrite or choose a different output path.");
  }
  const maxSize = o.maxSize === undefined ? null : typeof o.maxSize === "number" ? o.maxSize : parseByteSize(o.maxSize);
  if (maxSize !== null && (o.output === undefined || format === "frames")) throw validation("max-size", "needs -o with a .gif, .apng, or spritesheet .png output");

  const sweep = {
    bias: range(o.sweepBias),
    contrast: range(o.sweepContrast),
    brightness: range(o.sweepBrightness),
    gamma: range(o.sweepGamma),
    strength: range(o.sweepStrength),
    pixelSize: o.sweepPixelSize === undefined ? null : typeof o.sweepPixelSize === "string" ? parseU32Range(o.sweepPixelSize) : o.sweepPixelSize,
  };
  const drift = o.screenDrift === undefined ? null : typeof o.screenDrift === "string" ? parseScreenDrift(o.screenDrift) : o.screenDrift;
  const hasAnySweep = !!(sweep.bias || sweep.contrast || sweep.brightness || sweep.gamma || sweep.strength || sweep.pixelSize || drift || o.cyclePalette);
  const temporal: TemporalMode = o.temporal !== undefined ? choice("temporal", o.temporal, TEMPORAL_MODES) : source.kind === "static-boil" && !hasAnySweep ? "boil" : "locked";
  const anim: AnimDitherOptions = {
    temporal,
    boil_rate: o.boilRate ?? 1,
    boil_amount: o.boilAmount === undefined ? null : f32(o.boilAmount),
    screen_drift: drift,
    easing: o.easing !== undefined ? choice("easing", o.easing, EASINGS) : "linear",
    easing_steps: o.easingSteps ?? 6,
    sweep_mode: o.sweepMode !== undefined ? choice("sweep-mode", o.sweepMode, SWEEP_MODES) : "linear",
    sweep_bias: sweep.bias,
    sweep_contrast: sweep.contrast,
    sweep_brightness: sweep.brightness,
    sweep_gamma: sweep.gamma,
    sweep_strength: sweep.strength,
    sweep_pixel_size: sweep.pixelSize,
    cycle_palette: !!o.cyclePalette,
    per_frame_palette: !!o.perFramePalette,
    overlay_frames: [],
    diff_threshold: f32(o.diffThreshold ?? 0),
    diff_margin: o.diffMargin ?? 4,
  };
  if (temporal !== "locked-diff" && (o.diffThreshold !== undefined || o.diffMargin !== undefined)) throw validation("diff-threshold", "--diff-threshold and --diff-margin need --temporal locked-diff");

  const sourceLabel = source.kind === "procedural" ? `animate:${source.pattern}` : source.kind === "sequence" ? `sequence(${source.files.length} files)` : source.path;
  if (source.kind === "procedural") inflateParams(source.pattern, o);
  else if (o.shape?.length || o.paint !== undefined) throw validation("shape", "--shape and --paint only apply to `dith animate inflate`");
  const timings = o.timings !== undefined ? parseTimings(host.read(o.timings), o.timings) : null;
  if (timings && source.kind === "sequence" && source.files.some((f) => f.time)) throw validation("timings", "set frame times either with --timings or with file:4200ms inputs, not both");
  return { options: o, source, sourceLabel, recipe, anim, format, temporal, fps, requestedFrames, timings, overlayFrames, maxSize };
}

/** The canvas of a procedural source: recipe width/height (then cleared) or --canvas-width/height. */
function takeCanvas(recipe: ResolvedRecipe, o: AnimateCommandOptions): [number, number] {
  const w = Math.max(recipe.preprocess.width ?? o.canvasWidth ?? 480, 1);
  const h = Math.max(recipe.preprocess.height ?? o.canvasHeight ?? 360, 1);
  recipe.preprocess.width = null;
  recipe.preprocess.height = null;
  return [w, h];
}

/** load_source_frames: generate, decode or load the raw frames. */
function loadSourceFrames(plan: AnimatePlan, host: AnimateHost): Frame[] {
  const { source, options: o, recipe, fps } = plan;
  const delayMs = defaultDelayMs(fps);
  switch (source.kind) {
    case "procedural": {
      const stops = o.stops !== undefined ? hexPalette(o.stops) : [{ r: 0x0a, g: 0x0a, b: 0x0d }, { r: 0xf7, g: 0xf7, b: 0xf9 }];
      const [w, h] = takeCanvas(recipe, o);
      const gen: GenerateOptions = {
        pattern: source.pattern,
        width: w,
        height: h,
        angle: f32(o.angle ?? 135),
        frequency: f32(o.frequency ?? 1),
        stops,
        seed: recipe.dither.seed,
        phase: 0,
        motion_amplitude: f32(o.motionAmplitude ?? 1),
        inflate: inflateParams(source.pattern, o),
      };
      if (source.pattern === "inflate") {
        const shapes = o.shape!.map((p) => decodeWith(host, p));
        const paint = o.paint !== undefined ? decodeWith(host, o.paint) : null;
        gen.shape = loadInflateShape(shapes, o.shapeChannel ?? "alpha", paint, w, h, o.shape![0]);
      }
      return generateProceduralFrames(gen, {
        frame_count: plan.requestedFrames,
        fps,
        cycles: f32(o.cycles ?? 1),
        phase_offset: f32(o.phaseOffset ?? 0),
        easing: plan.anim.easing,
        easing_steps: plan.anim.easing_steps,
        reverse: !!o.reverse,
      });
    }
    case "gif": {
      const decoded = decodeAnimatedFrames(host.read(source.path), source.path, o.fps ?? null, o.maxFrames ?? null);
      if (!decoded) throw new DithError("RUNTIME_ERROR", `'${source.path}' does not contain multiple animation frames`, "Pass an animated GIF, APNG or WebP, or a still image to boil.");
      if (o.reverse) decoded.reverse();
      return decoded;
    }
    case "static-boil": {
      const image = decodeWith(host, source.path);
      return Array.from({ length: plan.requestedFrames }, () => ({ image, delayMs }));
    }
    case "sequence": {
      const loaded = source.files.map((f) => ({ image: decodeWith(host, f.path), delayMs: f.time ? frameTimeMs(f.time, fps) : delayMs }));
      if (o.reverse) loaded.reverse();
      return loaded;
    }
  }
}

function decodedOverlays(plan: AnimatePlan, host: AnimateHost): { layers: Image[]; frames: Image[] } {
  const layers = (plan.recipe.overlay?.layers ?? []).map((p) => decodeWith(host, p));
  const cache = new Map<string, Image>();
  const frames = plan.anim.overlay_frames.map((p) => {
    let img = cache.get(p);
    if (!img) cache.set(p, (img = decodeWith(host, p)));
    return img;
  });
  return { layers, frames };
}

/** handle_animate's frame stage: load the raw frames, apply --timings, overlay frames, ping-pong and holds, and dither. */
export function animateFrames(plan: AnimatePlan, host: AnimateHost): AnimateFrames {
  const o = plan.options;
  const raw = loadSourceFrames(plan, host);
  if (plan.timings) {
    const delays = timingsFor(plan.timings, raw.length, plan.fps);
    raw.forEach((f, i) => (raw[i] = { image: f.image, delayMs: delays[i] }));
  }
  if (plan.overlayFrames) plan.anim.overlay_frames = expandOverlayFrames(plan.overlayFrames, raw.length, o);
  if (o.pingPong) applyPingPong(raw);
  applyHolds(raw, o.holdStart ?? 0, o.holdEnd ?? 0);
  const overlays = decodedOverlays(plan, host);
  const started = performance.now();
  const animation = ditherAnimationFrames(raw, plan.recipe, plan.anim, overlays);
  return { raw, animation, elapsedMs: Math.floor(performance.now() - started), overlays };
}

/** The container bytes for one dithered animation, and the sprite-sheet grid. */
export function encodeAnimation(plan: AnimatePlan, animation: AnimatedOutput): { bytes: Uint8Array; grid: [number, number] | null } {
  const o = plan.options;
  const loops = o.loops ?? 0;
  switch (plan.format) {
    case "gif":
      return { bytes: encodeGif(animation.frames, animation.palette, loops, !!o.perFramePalette), grid: null };
    case "apng":
      return { bytes: encodeApng(animation.frames, loops, plan.recipe.export.optimize), grid: null };
    case "spritesheet": {
      const sheet = composeSpritesheet(animation.frames, o.sheetCols ?? null);
      return { bytes: encodeImage(sheet.image, "png", plan.recipe.export), grid: [sheet.columns, sheet.rows] };
    }
    case "frames":
      return { bytes: new Uint8Array(0), grid: null };
  }
}

/** write_frames_directory without the file system: `dir/frame_0001.png`, ... */
export function frameFiles(frames: readonly Frame[], dir: string, recipe: ResolvedRecipe): AnimateFile[] {
  return frames.map((f, i) => ({ path: `${dir}/frame_${String(i + 1).padStart(4, "0")}.png`, bytes: encodeImage(f.image, "png", recipe.export) }));
}

function resizeTo(pre: PreprocessOptions, [width, height]: [number, number]): void {
  if (pre.width == null || pre.height == null) pre.fit = "stretch";
  pre.width = width;
  pre.height = height;
  pre.max_dim = null;
  pre.scale = null;
}

const REPORT_KEYS = ["status", "dry_run", "source", "output", "frames_dir", "anim_format", "temporal", "frame_count", "fps", "total_duration_ms", "loops", "preset", "algorithm", "color_space", "palette_name", "palette_colors", "source_dimensions", "frame_dimensions", "spritesheet_grid", "max_size_bytes", "size_fit_scale", "bytes_written", "elapsed_ms", "color_usage", "frames", "changed_pixels_total", "timing_note", "saved_preset_path", "recipe"] as const;

/** The report with its keys in AnimateReport's field order and skipped fields left out. */
function ordered(report: AnimateReport): AnimateReport {
  const out: Record<string, unknown> = {};
  for (const k of REPORT_KEYS) if (report[k] !== undefined) out[k] = report[k];
  return out as unknown as AnimateReport;
}

function baseReport(plan: AnimatePlan): Omit<AnimateReport, "frame_count" | "fps" | "total_duration_ms" | "palette_name" | "palette_colors" | "source_dimensions" | "frame_dimensions" | "bytes_written" | "elapsed_ms" | "color_usage" | "frames" | "dry_run"> {
  const o = plan.options;
  return {
    status: "ok",
    source: plan.sourceLabel,
    output: o.output ?? null,
    frames_dir: o.framesDir ?? null,
    anim_format: plan.format,
    temporal: plan.temporal,
    loops: o.loops ?? 0,
    preset: plan.recipe.preset,
    algorithm: plan.recipe.dither.algorithm,
    color_space: plan.recipe.dither.color_space,
  };
}

/** palette_spec_label: how a dry run names the palette. */
function paletteLabel(recipe: ResolvedRecipe): string {
  const p = recipe.palette;
  return p.mode === "builtin" ? p.value : p.mode === "colors" ? `custom(${p.value.length} colors)` : p.mode === "file" ? `file:${p.value}` : `auto-${p.value}`;
}

/** The --dry-run report: planned dimensions, frame count and timing, without rendering. */
export function dryRunAnimate(plan: AnimatePlan, host: AnimateHost): AnimateReport {
  const { recipe, source, options: o, fps } = plan;
  const paletteColors = recipe.palette.mode === "adaptive" ? null : resolvePalette(recipe).hexColors();
  let src: [number, number];
  let planned = plan.requestedFrames;
  if (source.kind === "procedural") src = takeCanvas(recipe, o);
  else {
    const img = decodeWith(host, source.kind === "sequence" ? source.files[0].path : source.path);
    src = [img.width, img.height];
    if (source.kind === "sequence") planned = source.files.length;
  }
  const out = planDimensions(src[0], src[1], recipe.preprocess);
  if (plan.overlayFrames) expandOverlayFrames(plan.overlayFrames, planned, o);
  const delays = plan.timings ? timingsFor(plan.timings, planned, fps) : source.kind === "sequence" ? source.files.map((f) => (f.time ? frameTimeMs(f.time, fps) : defaultDelayMs(fps))) : Array<number>(planned).fill(defaultDelayMs(fps));
  if (o.reverse) delays.reverse();
  if (o.pingPong) applyPingPong(delays);
  applyHolds(delays, o.holdStart ?? 0, o.holdEnd ?? 0);
  const gif = plan.format === "gif";
  return ordered({
    ...baseReport(plan),
    dry_run: true,
    frame_count: delays.length,
    fps: uniformFps(delays),
    total_duration_ms: delays.reduce((a, b) => a + b, 0),
    palette_name: paletteLabel(recipe),
    palette_colors: paletteColors,
    source_dimensions: src,
    frame_dimensions: out,
    max_size_bytes: plan.maxSize ?? undefined,
    bytes_written: 0,
    elapsed_ms: 0,
    color_usage: [],
    frames: frameEntries(delays, null, gif),
    timing_note: gif ? gifTimingNote(delays) : undefined,
    recipe: cloneRecipe(recipe),
  });
}

/** handle_animate after the frame stage: encode (shrinking until --max-size fits), collect the files and build the report. */
export function finishAnimate(plan: AnimatePlan, stage: AnimateFrames): AnimateResult {
  const o = plan.options;
  const recipe = plan.recipe;
  let { animation, elapsedMs } = stage;
  let encoded = o.output !== undefined ? encodeAnimation(plan, animation) : null;
  let sizeFitScale: number | undefined;
  if (plan.maxSize !== null && encoded) {
    const limit = plan.maxSize;
    let size = encoded.bytes.length;
    const base = animation.output_dimensions;
    const dimsAt = (scale: number): [number, number] => [Math.max(Math.round(base[0] * scale), 1), Math.max(Math.round(base[1] * scale), 1)];
    let scale = 1;
    let tooBig = 1;
    for (let k = 0; k < 8 && size > limit; k++) {
      const shrink = Math.min(Math.max(Math.sqrt(limit / size) * 0.95, 0.3), 0.95);
      const dims = dimsAt(scale * shrink);
      if (Math.min(dims[0], dims[1]) < 8) break;
      tooBig = scale;
      scale *= shrink;
      resizeTo(recipe.preprocess, dims);
      const started = performance.now();
      animation = ditherAnimationFrames(stage.raw, recipe, plan.anim, stage.overlays);
      elapsedMs = Math.floor(performance.now() - started);
      encoded = encodeAnimation(plan, animation);
      size = encoded.bytes.length;
    }
    if (size > limit) {
      throw validation("max-size", `could not fit under ${limit} bytes; the smallest attempt was ${size} bytes at ${animation.output_dimensions[0]}x${animation.output_dimensions[1]}. Reduce --frames or --duration, use an ordered algorithm (e.g. bayer4) with --temporal locked, use fewer palette colors, or raise --max-size`);
    }
    if (scale < 1) {
      for (let k = 0; k < MAX_SIZE_REFINE_STEPS; k++) {
        if (size * 100 >= limit * 99) break;
        const gap = tooBig - scale;
        const attempt = Math.min(Math.max(scale * Math.sqrt(limit / size) * 0.99, scale + gap / 8), tooBig - gap / 8);
        const dims = dimsAt(attempt);
        const at = dimsAt(scale);
        const big = dimsAt(tooBig);
        if ((dims[0] === at[0] && dims[1] === at[1]) || (dims[0] === big[0] && dims[1] === big[1])) break;
        resizeTo(recipe.preprocess, dims);
        const tried = ditherAnimationFrames(stage.raw, recipe, plan.anim, stage.overlays);
        const next = encodeAnimation(plan, tried);
        if (next.bytes.length <= limit) {
          scale = attempt;
          size = next.bytes.length;
          animation = tried;
          encoded = next;
        } else {
          tooBig = attempt;
        }
      }
      resizeTo(recipe.preprocess, dimsAt(scale));
    }
    sizeFitScale = f32(Math.round(scale * 1000) / 1000);
  }

  const delays = animation.frames.map((f) => f.delayMs);
  const files: AnimateFile[] = [];
  if (o.framesDir !== undefined) files.push(...frameFiles(animation.frames, o.framesDir, recipe));
  let bytesWritten = 0;
  let grid: [number, number] | undefined;
  if (o.output !== undefined) {
    if (plan.format === "frames") files.push(...frameFiles(animation.frames, o.output, recipe));
    else if (encoded) {
      grid = encoded.grid ?? undefined;
      files.push({ path: o.output, bytes: encoded.bytes });
      bytesWritten = encoded.bytes.length;
    }
  }
  const gif = plan.format === "gif";
  const report = ordered({
    ...baseReport(plan),
    dry_run: false,
    frame_count: animation.frames.length,
    fps: uniformFps(delays),
    total_duration_ms: delays.reduce((a, b) => a + b, 0),
    palette_name: animation.palette.name,
    palette_colors: animation.palette.hexColors(),
    source_dimensions: animation.source_dimensions,
    frame_dimensions: animation.output_dimensions,
    spritesheet_grid: grid,
    max_size_bytes: plan.maxSize ?? undefined,
    size_fit_scale: sizeFitScale,
    bytes_written: bytesWritten,
    elapsed_ms: elapsedMs,
    color_usage: animation.histogram,
    frames: frameEntries(delays, animation.changed_pixels, gif),
    changed_pixels_total: animation.changed_pixels.reduce((a, b) => a + b, 0),
    timing_note: gif ? gifTimingNote(delays) : undefined,
    recipe: o.emitRecipe ? cloneRecipe(recipe) : undefined,
  });
  return { report, files, animation };
}

/** handle_animate: a dry-run report, or the rendered files and report. */
export function renderAnimate(plan: AnimatePlan, host: AnimateHost): AnimateResult {
  if (plan.options.dryRun) return { report: dryRunAnimate(plan, host), files: [], animation: null };
  if (plan.options.savePreset !== undefined) notPorted("cli");
  return finishAnimate(plan, animateFrames(plan, host));
}

/** The report as `dith animate --json` prints it (`serde_json::to_string_pretty`). */
export function animateReportToJson(report: AnimateReport): string {
  const { recipe, ...rest } = report;
  return toJson({ ...rest, color_usage: report.color_usage, recipe: recipe ? recipeRecord(recipe) : undefined }, { ...RECIPE_FLOATS, size_fit_scale: "f32", percent: "f64" });
}

