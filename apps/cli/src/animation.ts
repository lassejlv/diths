import { existsSync, readdirSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { DithError, diff, type AnimateOptions, type AnimateResult, type AnimateSource, type Recipe, type RgbaPixels } from "diths";
import { prepareAnimation } from "../../diths/src/animate-runner.ts";
import { applyHolds, applyPingPong, decodeAnimatedBytes, fpsDelayMs } from "../../diths/src/core/animate/index.ts";
import { gifDelayCentis } from "../../diths/src/core/codecs/gif.ts";
import { diffFrames, highlightChanges } from "../../diths/src/core/diff.ts";
import { resolvePalette, validateRecipe } from "../../diths/src/core/pipeline.ts";
import { planDimensions } from "../../diths/src/core/preprocess/index.ts";
import { asImage, encode, resolvePlainRecipe } from "../../diths/src/engine.ts";
import { invalid } from "../../diths/src/errors.ts";
import { GENERATORS } from "../../diths/src/generated.ts";
import { toPixels } from "../../diths/src/input.ts";
import { buildRecipe } from "../../diths/src/options.ts";
import { applyOverlays, loadAsset } from "./assets.ts";
import { view } from "./terminal.ts";
import { write as writeFile } from "./presets.ts";
import type { Flags } from "./flags.ts";

function image({ data, width, height }: RgbaPixels) {
  return asImage(data, width, height);
}

async function load(path: string, options?: AnimateOptions) {
  if (/\.svg$/i.test(path)) return loadAsset(path, options?.width, options?.height);
  try {
    return await toPixels(path === "-" ? await Bun.stdin.bytes() : await Bun.file(path).bytes());
  } catch (error) {
    throw new DithError("RUNTIME_ERROR", `reading '${path}': ${error}`, "Pass a readable image file.");
  }
}

function directory(path: string) {
  if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) return;
  const files = readdirSync(path).filter(f => /\.(png|gif|jpe?g|webp|bmp|tiff?|svg)$/i.test(f)).sort();
  if (!files.length) throw invalid("frames", `'${path}' holds no image files`);
  return files.map(f => join(path, f));
}

function ensureNew(path: string) {
  if (existsSync(path)) throw new DithError("OUTPUT_EXISTS", `output '${path}' already exists`, "Choose another path or omit --no-clobber.");
}

async function write(path: string, bytes: Uint8Array, noClobber = false) {
  if (path === "-") await Bun.write(Bun.stdout, bytes);
  else await writeFile(path, bytes, noClobber);
}

export async function runDiff(inputs: string[], flags: Flags): Promise<Record<string, unknown>> {
  const { tolerance = 0, loop = false, output, dryRun = false } = flags;
  const source = typeof flags.frames === "string" ? flags.frames : undefined;
  const base = { status: "ok", dry_run: dryRun, tolerance, output };
  if (!Number.isInteger(tolerance) || tolerance < 0 || tolerance > 255) throw invalid("tolerance", "must be in 0..=255");
  if (source ? inputs.length : inputs.length !== 2 || loop) throw invalid("input", "pass two images or --frames <anim> [--loop]");
  if (!source) {
    const [a, b] = inputs;
    const pair = { ...base, mode: "images", a, b };
    const before = await load(a), after = await load(b);
    if (before.width !== after.width || before.height !== after.height) {
      throw invalid("input", `images must share one size to diff, got ${before.width}x${before.height} and ${after.width}x${after.height}`);
    }
    if (dryRun) return { ...pair, summary: `Dry run: would diff ${a} and ${b} (${before.width}x${before.height})` };
    const delta = await diff(before, after, { tolerance });
    if (output) await write(output, await delta.highlight().toPNG());
    const { width, height, changedPixels, totalPixels, changedPercent, bbox, changedRows, changedColumns } = delta;
    return {
      ...pair, width, height, bbox, changed_pixels: changedPixels, total_pixels: totalPixels,
      changed_percent: changedPercent, changed_rows: changedRows, changed_columns: changedColumns,
      summary: JSON.stringify({ changedPixels, totalPixels, changedPercent, bbox }),
    };
  }
  const files = directory(source);
  const frames = files
    ? await Promise.all(files.map(async path => ({ image: image(await load(path)) })))
    : await decodeAnimatedBytes(await Bun.file(source).bytes(), null, null);
  if (!frames) throw invalid("frames", `'${source}' is not an animation with several frames (expected GIF, APNG, animated WebP, or a frames directory)`);
  const { width, height } = frames[0].image;
  const report = { ...base, mode: "frames", source, loop, width, height, frame_count: frames.length };
  if (dryRun) {
    if (frames.some(f => f.image.width !== width || f.image.height !== height)) throw invalid("frames", "all frames must share one size");
    return { ...report, frames: [], unchanged_frames: 0, changed_pixels_total: 0, summary: `Dry run: would diff ${frames.length - 1} consecutive frame pairs of ${source} (${width}x${height})` };
  }
  const { unionMask, ...changes } = diffFrames(frames, tolerance, loop);
  if (output) await write(output, await encode(highlightChanges(frames[0].image, unionMask).data, width, height, "png"));
  return { ...report, ...changes, summary: JSON.stringify(changes) };
}

function duration(value: unknown, fps: number) {
  const match = typeof value === "string" && /^(\d+)\s*(ms|f)$/.exec(value.trim());
  const ms = match ? match[2] === "f" ? Math.round(+match[1] * 1000 / fps) : +match[1] : value;
  if (typeof ms !== "number" || !Number.isInteger(ms)) throw invalid("timings", `unreadable frame time ${JSON.stringify(value)} (use milliseconds, "4200ms" or "84f")`);
  if (ms < 10 || ms > 65535) throw invalid("timings", `frame times must be 10..=65535 ms (got ${ms} ms)`);
  return ms;
}

function byteLimit(raw: string) {
  const match = /^([\d.]+)\s*([kmg]?i?b?)$/i.exec(String(raw).trim());
  const units: Record<string, number> = { "": 1, b: 1, k: 1e3, kb: 1e3, kib: 1024, m: 1e6, mb: 1e6, mib: 1024 ** 2, g: 1e9, gb: 1e9, gib: 1024 ** 3 };
  const bytes = match && Math.round(+match[1] * units[match[2].toLowerCase()]);
  if (!bytes || !Number.isSafeInteger(bytes)) throw invalid("max-size", `invalid size '${raw}' (expected e.g. 2MB, 500KB, or 750000)`);
  return bytes;
}

async function planSource(inputs: string[], flags: Flags, options: AnimateOptions) {
  const { fps = 15, frames = 24 } = options;
  const pattern = flags.pattern ?? (!inputs.length ? "sphere" : inputs.length === 1 && !existsSync(inputs[0]) && GENERATORS.includes(inputs[0].toLowerCase()) ? inputs[0].toLowerCase() : undefined);
  const recipe = buildRecipe(options, !!pattern);
  const pre = recipe.preprocess!;
  const delay = fpsDelayMs(fps);
  let source: AnimateSource, label: string, width: number, height: number;
  let delays = Array<number>(frames).fill(delay);
  if (pattern) {
    if (!GENERATORS.includes(pattern)) throw invalid("pattern", `unknown generator '${pattern}'`, GENERATORS);
    source = pattern;
    label = `animate:${pattern}`;
    width = pre.width ?? options.canvasWidth ?? 480;
    height = pre.height ?? options.canvasHeight ?? 360;
    if (width < 1 || height < 1 || width > 16384 || height > 16384) throw invalid("canvas", "dimensions must be in 1..=16384");
    pre.width = pre.height = null;
    options.canvasWidth = width;
    options.canvasHeight = height;
    delete options.width;
    delete options.height;
  } else {
    const list = inputs.map(input => {
      const match = !existsSync(input) && /^(.*):\s*(\d+\s*(?:ms|f))\s*$/.exec(input);
      return match ? { path: match[1], time: duration(match[2], fps) } : { path: input };
    });
    if (list.length > 1 || list[0].time != null) {
      if (flags.timings && list.some(f => f.time != null)) throw invalid("timings", "set frame times either with --timings or with file:4200ms inputs, not both");
      label = `sequence(${list.length} files)`;
      const sequence = [];
      for (const { path, time } of list) sequence.push({ input: await load(path, options), delayMs: time ?? delay });
      ({ width, height } = sequence[0].input);
      if (options.reverse) sequence.reverse();
      delays = sequence.map(f => f.delayMs);
      source = sequence;
    } else {
      label = inputs[0];
      const decoded = /\.(gif|a?png|webp)$/i.test(label)
        ? await decodeAnimatedBytes(await Bun.file(label).bytes(), options.fps ?? null, null).catch(() => null)
        : null;
      if (decoded) {
        const selected = decoded.slice(0, options.maxFrames);
        if (selected.length < 2) throw new DithError("RUNTIME_ERROR", `'${label}' does not contain multiple animation frames`, "Use --max-frames of at least 2.");
        if (options.reverse) selected.reverse();
        ({ width, height } = selected[0].image);
        source = selected.map(f => ({ input: f.image, delayMs: f.delayMs }));
        delays = selected.map(f => f.delayMs);
      } else {
        const input = await load(label, options);
        ({ width, height } = input);
        source = Array(frames).fill(input);
        const sweep = Object.entries(options).some(([key, v]) => key.startsWith("sweep") && key !== "sweepMode" && v != null);
        if (!sweep && !options.screenDrift && !options.cyclePalette) options.temporal ??= "boil";
      }
    }
  }
  if (flags.timings) {
    const times = await Bun.file(flags.timings).json().catch(error => { throw invalid("timings", `${flags.timings}: ${error}`); });
    if (!Array.isArray(times)) throw invalid("timings", "expected a JSON list of frame times");
    if (times.length !== delays.length) throw invalid("timings", `lists ${times.length} frame times but the animation has ${delays.length} frames`);
    delays = times.map(t => duration(t, fps));
  }
  return { source, label, width, height, delays, recipe };
}

async function encodeAnimation(result: AnimateResult, format: string, flags: Flags) {
  if (!flags.output || format === "frames") return new Uint8Array();
  if (format === "gif") return result.toGIF();
  if (format === "apng") return result.toAPNG();
  if (format === "webp") return result.toWebP();
  return result.toSpritesheet({ columns: flags.sheetCols }).toPNG();
}

async function render(plan: Awaited<ReturnType<typeof planSource>>, options: AnimateOptions, flags: Flags, format: string, limit?: number) {
  const prepared = await prepareAnimation(plan.source, options);
  prepared.rawFrames.forEach((f, i) => { f.delayMs = plan.delays[i]; });
  async function attempt(recipe: Recipe, scale: number) {
    const result = await prepared.render(recipe);
    await applyOverlays(result, flags);
    const bytes = await encodeAnimation(result, format, flags);
    return { result, bytes, scale };
  }
  let best = await attempt(prepared.recipe, 1);
  if (!limit || best.bytes.length <= limit) return best;
  const { width, height } = best.result;
  const pre = prepared.recipe.preprocess!;
  const resize = (scale: number) => attempt({ ...prepared.recipe, preprocess: {
    ...pre, width: Math.round(width * scale), height: Math.round(height * scale),
    max_dim: null, scale: null, fit: pre.width && pre.height ? pre.fit : "stretch",
  } }, scale);
  let high = 1;
  for (let i = 0; i < 8 && best.bytes.length > limit; i++) {
    high = best.scale;
    const scale = high * Math.max(0.3, Math.sqrt(limit / best.bytes.length) * 0.95);
    if (Math.round(Math.min(width, height) * scale) < 8) break;
    best = await resize(scale);
  }
  if (best.bytes.length > limit) throw invalid("max-size", `could not fit under ${limit} bytes; reduce --frames or --duration, use fewer palette colors, or raise --max-size`);
  for (let i = 0; i < 3 && best.bytes.length < limit * 0.99; i++) {
    const gap = (high - best.scale) / 8;
    const scale = Math.max(best.scale + gap, Math.min(high - gap, best.scale * Math.sqrt(limit / best.bytes.length) * 0.99));
    const trial = await resize(scale);
    if (trial.bytes.length <= limit) best = trial;
    else high = scale;
  }
  return best;
}

export async function runAnimation(inputs: string[], flags: Flags, options: AnimateOptions): Promise<Record<string, unknown>> {
  const start = Date.now();
  const { dryRun = false, output = null, framesDir = null, noClobber } = flags;
  const viewing = (flags.view || flags.fullscreen) && !flags.json;
  if (!output && !framesDir && !flags.view && !flags.fullscreen && !dryRun) throw invalid("output", "pass -o <out.gif|out.apng|sheet.png>, --frames-dir <DIR>, or --view");
  const ext = extname(output ?? "").slice(1).toLowerCase();
  const format = flags.animFormat ?? (output ? ext : framesDir ? "frames" : "gif");
  if (!["gif", "apng", "webp", "spritesheet", "frames"].includes(format)) throw invalid("anim-format", "use .gif, .apng, .webp or --anim-format spritesheet for .png");
  if (noClobber && output && !dryRun) ensureNew(output);
  const limit = flags.maxSize == null ? undefined : byteLimit(flags.maxSize);
  if (limit && (!output || format === "frames")) throw invalid("max-size", "needs -o with a .gif, .apng, or spritesheet .png output");
  const { fps = 15, duration } = options;
  if (!Number.isInteger(fps) || fps < 1 || fps > 60) throw invalid("fps", "must be in 1..=60");
  if (duration != null && options.frames != null) throw invalid("duration", "--frames and --duration cannot be used together");
  if (duration != null && !(duration >= 0.1 && duration <= 30)) throw invalid("duration", "must be in 0.1..=30.0 seconds");
  const count = duration == null ? options.frames ?? 24 : Math.max(2, Math.min(240, Math.round(duration * fps)));
  if (!Number.isInteger(count) || count < 2 || count > 240) throw invalid("frames", "must be in 2..=240");
  if (options.temporal !== "locked-diff" && (options.diffMargin != null || options.diffThreshold != null)) throw invalid("diff-threshold", "--diff-threshold and --diff-margin need --temporal locked-diff");
  options = { ...options, frames: count };
  const plan = await planSource(inputs, flags, options);
  const resolved = resolvePlainRecipe(plan.recipe);
  validateRecipe(resolved);
  const palette = resolved.palette.mode === "adaptive" ? null : await resolvePalette(resolved);
  const rendered = dryRun ? undefined : await render(plan, options, flags, format, limit);
  const result = rendered?.result;
  const recipe = result?.recipe ?? plan.recipe;
  const { delays, label: source, width, height } = plan;
  if (options.pingPong) applyPingPong(delays);
  applyHolds(delays, options.holdStart ?? 0, options.holdEnd ?? 0);
  const frameDimensions = result ? [result.width, result.height] : planDimensions(width, height, resolved.preprocess);
  const temporal = options.temporal ?? "locked";
  const bytes = rendered?.bytes.length ?? 0;
  if (result && rendered) {
    const dirs = new Set([framesDir, format === "frames" && output].filter((dir): dir is string => !!dir));
    const framePath = (dir: string, i: number) => join(dir, `frame_${String(i + 1).padStart(4, "0")}.png`);
    if (noClobber) for (const dir of dirs) result.frames.forEach((_, i) => ensureNew(framePath(dir, i)));
    for (const dir of dirs) {
      for (const [i, f] of result.frames.entries()) {
        await write(framePath(dir, i), await encode(f.data, f.width, f.height, "png", recipe.export), noClobber);
      }
    }
    if (output && format !== "frames") await write(output, rendered.bytes, noClobber);
    if (viewing) await view(result, flags);
  }
  const frames = delays.map((delay_ms, index) => ({
    index, delay_ms, encoded_delay_ms: format === "gif" ? gifDelayCentis(delay_ms) * 10 : undefined,
    changed_pixels: result?.changedPixels[index],
  }));
  const rounded = frames.filter(f => f.encoded_delay_ms != null && f.delay_ms !== f.encoded_delay_ms);
  const first = rounded[0];
  const note = first && `GIF stores frame delays in 10 ms steps (20 ms minimum), so it rounded ${rounded.length} of ${frames.length} delays (first: frame ${first.index}, ${first.delay_ms} ms -> ${first.encoded_delay_ms} ms); use .apng for exact timing`;
  const total = delays.reduce((a, b) => a + b, 0);
  const variable = delays.some(d => d !== delays[0]);
  const rate = variable || delays[0] > 1000 ? null : Math.min(60, Math.round(1000 / delays[0]));
  const timing = `${frames.length} frames` + (rate ? ` @ ${rate}fps` : `, ${(total / 1000).toFixed(2)} s${variable ? ", variable timing" : ""}`);
  const elapsed = dryRun ? 0 : Date.now() - start;
  const algorithm = resolved.dither.algorithm;
  const paletteName = result?.paletteName ?? (resolved.palette.mode === "colors" ? `custom(${resolved.palette.value.length} colors)` : palette?.name ?? `auto-${resolved.palette.value}`);
  const cols = Math.max(1, Math.min(flags.sheetCols ?? frames.length, frames.length));
  const summary = dryRun
    ? `Dry run: ${source} (${timing}, ${frameDimensions.join("x")}, algo=${algorithm}, temporal=${temporal}, format=${format})`
    : `Animated ${source} -> ${output ?? framesDir ?? "<viewer>"} (${timing}, ${frameDimensions.join("x")}, ${bytes} bytes, algo=${algorithm}, palette=${paletteName}, temporal=${temporal}, ${elapsed}ms)${note ? `\nnote: ${note}` : ""}`;
  return {
    status: "ok", dry_run: dryRun, source, output, frames_dir: framesDir, anim_format: format, temporal,
    frame_count: frames.length, fps: rate, total_duration_ms: total, loops: options.loops ?? 0,
    preset: recipe.preset ?? null, algorithm, color_space: resolved.dither.color_space, palette_name: paletteName,
    palette_colors: result?.palette ?? palette?.hexColors() ?? null, source_dimensions: [width, height], frame_dimensions: frameDimensions,
    spritesheet_grid: result && format === "spritesheet" ? [cols, Math.ceil(frames.length / cols)] : undefined,
    max_size_bytes: limit, size_fit_scale: limit && rendered ? Math.round(rendered.scale * 1000) / 1000 : undefined,
    bytes_written: bytes, elapsed_ms: elapsed, color_usage: result?.histogram ?? [], frames,
    changed_pixels_total: result?.changedPixels.reduce((a, b) => a + b, 0), timing_note: note,
    recipe: dryRun || flags.emitRecipe || flags.savePreset ? recipe : undefined, summary: viewing && !dryRun ? "" : summary,
  };
}
