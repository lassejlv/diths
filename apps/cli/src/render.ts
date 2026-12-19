import { extname, join, parse } from "node:path";
import {
  animate, dither, generate, inspect, type CompareOptions, type DitherOptions, type DitherResult,
  type Format, type GenerateOptions, type Generator, type Recipe, type RgbaPixels,
} from "diths";
import { renderSvg } from "../../diths/src/core/codecs/svg.ts";
import { decodeAnimatedBytes } from "../../diths/src/core/animate/frames.ts";
import { planComparison, runCompare } from "../../diths/src/compare-runner.ts";
import { recipeToPlain } from "../../diths/src/core/recipe.ts";
import { generatePattern } from "../../diths/src/core/generate/index.ts";
import { inflateParams } from "../../diths/src/core/generate/command.ts";
import { resolvePalette, validateRecipe } from "../../diths/src/core/pipeline.ts";
import { planDimensions } from "../../diths/src/core/preprocess/index.ts";
import { asImage, resolvePlainRecipe } from "../../diths/src/engine.ts";
import { GENERATORS } from "../../diths/src/generated.ts";
import { toPixels } from "../../diths/src/input.ts";
import { buildGenerate, buildRecipe } from "../../diths/src/options.ts";
import { applyOverlays, loadAsset, prepareShape } from "./assets.ts";
import { invalid, type Flags } from "./flags.ts";
import { availablePresets, savePreset, write } from "./presets.ts";
import { terminalOutput, view } from "./terminal.ts";
import manifest from "./manifest.json";

function outputFormat(path?: string, flags?: Flags) {
  const ext = path === "-" ? "png" : path ? extname(path).slice(1).toLowerCase() : undefined;
  const format = flags?.format ?? (ext === "jpg" ? "jpeg" : ext === "tif" ? "tiff" : ext) ?? (flags?.view ? "kitty" : undefined);
  if (!format || !manifest.output_formats.some(f => f.id === format)) invalid("Specify an output file with -o or use --format ascii|braille|kitty|svg");
  if (!path && !["ascii", "braille", "kitty", "svg"].includes(format)) invalid(`Binary ${format} output needs -o <file> or -o -`);
  return format;
}

async function encode(result: DitherResult, format: string, flags: Flags) {
  if (["kitty", "braille", "ascii"].includes(format)) return terminalOutput(result, format, flags);
  if (format === "svg") {
    const exp = result.recipe.export;
    return renderSvg(asImage(result.data, result.width, result.height), exp?.svg_shape ?? "rect", !!exp?.svg_skip_bg, true);
  }
  return result.encode(format as Format);
}

function paletteName(recipe: Recipe) {
  const spec = recipe.palette;
  if (spec?.mode === "colors") return "custom";
  if (spec?.mode === "adaptive") return `auto-${spec.value}`;
  return spec?.value ?? "bw";
}

async function readImage(path: string, options: DitherOptions = {}) {
  if (/^https?:|^data:/i.test(path)) return toPixels(path);
  if (/\.svg$/i.test(path)) return loadAsset(path, options.width, options.height);
  return loadAsset(path);
}

export async function inspectImage(path: string, flags: Flags) {
  const data = await inspect(await readImage(path), { dominantColors: Number(flags.colors ?? 6) });
  if (!flags.json) return data;
  const fields = Object.fromEntries(Object.entries(data).map(([key, value]) => [key.replace(/[A-Z]/g, c => "_" + c.toLowerCase()), value]));
  return {
    path, ...fields, color_type: data.hasTransparency ? "Rgba8" : "Rgb8",
    recommendations: data.recommendations.map(({ style, preset, rationale }) => ({
      style, preset, rationale, example_command: `dith apply ${JSON.stringify(path)} -o out-${preset}.png --preset ${preset}`,
    })),
  };
}

async function plan(input: RgbaPixels | string, options: GenerateOptions) {
  const built = typeof input === "string" ? buildGenerate(input, options) : null;
  const recipe = built?.recipe ?? buildRecipe(options, false);
  const resolved = resolvePlainRecipe(recipe);
  validateRecipe(resolved);
  const palette = resolved.palette.mode === "adaptive" ? null : await resolvePalette(resolved);
  const { width, height } = typeof input === "string" ? built!.source : input;
  const [w, h] = planDimensions(Number(width), Number(height), resolved.preprocess);
  const ps = resolved.preprocess.pixel_size;
  return {
    recipe, palette: palette?.hexColors() ?? null, source: { width, height }, width: w, height: h,
    working: { width: Math.max(1, Math.floor(w / ps)), height: Math.max(1, Math.floor(h / ps)) }, histogram: [],
  };
}

async function render(input: RgbaPixels | string, flags: Flags, options: GenerateOptions) {
  const result = typeof input === "string" ? await generate(input as Generator, options) : await dither(input, options);
  await applyOverlays(result, flags);
  return result;
}

export async function still(source: string, procedural: boolean, flags: Flags, options: GenerateOptions) {
  const start = performance.now();
  const { output, dryRun, json } = flags;
  const format = outputFormat(output, flags);
  if (procedural) {
    if (!GENERATORS.includes(source)) invalid(`Unknown generator '${source}'`);
    await prepareShape(source, flags, options);
  }
  const input = procedural ? source : await readImage(source, options);
  const result = dryRun ? await plan(input, options) : await render(input, flags, options);
  const { recipe, width, height, working } = result;
  let bytes = 0, text, preview, saved;
  if ("data" in result) {
    const payload = await encode(result, format, flags);
    bytes = typeof payload === "string" ? Buffer.byteLength(payload) : payload.byteLength;
    if (output && output !== "-") await write(output, payload, flags.noClobber);
    else if (json) {
      if (typeof payload !== "string") invalid("Use a file for binary output with --json");
      text = payload;
    } else if (!flags.view || output === "-") await Bun.write(Bun.stdout, payload);
    if (flags.preview) preview = terminalOutput(result, "braille", { textWidth: 48 });
    if (flags.savePreset) saved = (await savePreset(flags.savePreset, recipe, flags)).path;
    if (flags.view && !json) await view(result, { ...flags, rawSource: typeof input === "string" ? undefined : input });
  }
  const report = {
    status: "ok", dry_run: !!dryRun, source: procedural ? `generate:${source}` : source, output: output ?? null,
    format, preset: recipe.preset, algorithm: recipe.dither?.algorithm, color_space: recipe.dither?.color_space,
    palette_name: paletteName(recipe), palette_colors: result.palette, source_dimensions: [result.source.width, result.source.height],
    working_dimensions: [working.width, working.height], output_dimensions: [width, height], bytes_written: bytes,
    elapsed_ms: Math.round(performance.now() - start), color_usage: result.histogram,
    preview_braille: preview, text_output: text, saved_preset_path: saved, recipe: flags.emitRecipe || dryRun ? recipe : undefined,
  };
  if (!json && (dryRun || (output && output !== "-"))) {
    console.log(`${dryRun ? "Dry run:" : "Wrote"} ${output ?? "<stdout>"} (${width}x${height}, ${bytes} bytes, algo=${report.algorithm}, palette=${report.palette_name})`);
    if (preview) console.log(preview);
    if (report.recipe) console.log(`Recipe JSON:\n${JSON.stringify(recipe, null, 2)}`);
  }
  return report;
}

export async function batch(paths: string[], flags: Flags, options: DitherOptions) {
  const { outDir, suffix = "-dithered", format = "png", dryRun } = flags;
  if (!outDir || !paths.length) invalid("batch requires inputs and --out-dir");
  if (/[/\\]/.test(suffix)) invalid("A filename suffix cannot contain path separators");
  const items = [];
  for (const input of paths) {
    const output = join(outDir, `${parse(input).name}${suffix}.${format}`);
    try {
      const { output_dimensions, bytes_written, elapsed_ms } = await still(input, false, { ...flags, json: true, format, output }, options);
      items.push({ input, output, status: "ok", output_dimensions, bytes_written, elapsed_ms });
    } catch (error) {
      items.push({ input, output, status: "error", error: (error as Error).message, bytes_written: 0, elapsed_ms: 0, output_dimensions: null });
    }
  }
  const failed = items.filter(item => item.error).length;
  return { status: failed ? "partial_failure" : "ok", dry_run: !!dryRun, out_dir: outDir, total: paths.length, succeeded: paths.length - failed, failed, items };
}

export async function compareImages(input: string | undefined, flags: Flags, options: DitherOptions) {
  if (!flags.output && !flags.outDir && !flags.view && !flags.dryRun) invalid("compare needs -o, --out-dir or --view");
  const config: CompareOptions = {
    ...options, pattern: flags.pattern as Generator, tileMaxDim: flags.tileMaxDim, columns: flags.columns,
    theme: flags.light ? "light" : "dark", presets: flags.presets?.split(",") as CompareOptions["presets"],
    algorithms: flags.algorithms?.split(",") as CompareOptions["algorithms"], palettes: flags.palettes?.split(",") as CompareOptions["palettes"],
  };
  const saved = flags.presets ? new Map((await availablePresets()).map(p => [p.id, p.recipe])) : undefined;
  const plan = planComparison(config, !input, saved);
  const sheet = flags.dryRun ? null : await runCompare(input ? await readImage(input) : null, config, plan);
  const variants = [];
  for (const [index, { label, recipe }] of plan.variants.entries()) {
    const fmt = flags.format ?? "png";
    const file = flags.outDir ? join(flags.outDir, `${label.replace(/[^a-z0-9-]/gi, "_")}.${fmt}`) : null;
    const tile = sheet?.tiles[index];
    if (file && tile) await write(file, await encode(tile.result, fmt, flags));
    variants.push({ label, algorithm: recipe.dither.algorithm, palette: paletteName(recipeToPlain(recipe)), preset: recipe.preset, file, elapsed_ms: tile?.elapsedMs ?? 0 });
  }
  if (sheet) {
    if (flags.output) {
      const data = await encode(sheet, outputFormat(flags.output), flags);
      if (flags.output === "-") await Bun.write(Bun.stdout, data);
      else await write(flags.output, data);
    }
    if (flags.view && !flags.json) await view(sheet, flags);
  }
  return {
    status: "ok", dry_run: !!flags.dryRun, source: input ?? `generate:${flags.pattern ?? "sphere"}`,
    sheet_output: flags.output ?? null, sheet_dimensions: sheet ? [sheet.width, sheet.height] : [0, 0],
    out_dir: flags.outDir ?? null, variants,
  };
}

export async function preview(input: string | undefined, flags: Flags, options: GenerateOptions) {
  const pattern = flags.pattern ?? "sphere";
  const mode = flags.mode ?? "kitty";
  if (!["kitty", "braille", "ascii"].includes(mode)) invalid("Expected --mode kitty, braille or ascii");
  const start = performance.now();
  if (!flags.inline && !flags.json && process.stdin.isTTY && process.stdout.isTTY && input && /\.(gif|a?png|webp)$/i.test(input)) {
    const frames = await decodeAnimatedBytes(await Bun.file(input).bytes(), null, 180);
    if (frames) {
      const result = await animate(frames.map(f => ({ input: f.image, delayMs: f.delayMs })), options);
      return view(result, { ...flags, rawFrames: frames.map(f => f.image) });
    }
  }
  const src = input ? await readImage(input) : pattern;
  let raw: RgbaPixels | undefined;
  if (typeof src !== "string") raw = src;
  else if (flags.raw) {
    if (!GENERATORS.includes(pattern)) invalid(`Unknown generator '${pattern}'`);
    const { source } = buildGenerate(pattern, options);
    raw = generatePattern({
      pattern: pattern as Generator, width: Number(source.width), height: Number(source.height),
      stops: source.stops as { r: number; g: number; b: number }[], angle: options.angle ?? 135,
      frequency: options.frequency ?? 1, seed: options.seed ?? 42, phase: 0, motion_amplitude: 1, inflate: inflateParams(options),
    });
  }
  const result = flags.raw ? null : await render(src, flags, options);
  const image = result ?? raw!;
  if (!flags.json) return view(image, { ...flags, rawSource: raw });
  return {
    status: "ok", mode, fullscreen: !flags.inline, source: input ?? `generate:${pattern}`, raw: !!flags.raw,
    preset: result?.recipe.preset ?? null, algorithm: result?.recipe.dither?.algorithm ?? null,
    palette_name: result ? paletteName(result.recipe) : null, palette_colors: result?.palette ?? null,
    dimensions: [image.width, image.height], elapsed_ms: result ? Math.round(performance.now() - start) : 0,
    color_usage: result?.histogram ?? [], preview_payload: terminalOutput(image, mode, flags),
  };
}
