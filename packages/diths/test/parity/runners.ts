/**
 * How each oracle case runs on the TS core. Cases are dith CLI invocations; until apps/cli exists
 * the runners parse the argv into the core's options (argv.ts), resolve the recipe through the core
 * and check it against the recipe the oracle recorded, then render. Add a runner (or extend one)
 * when a port makes a command runnable: everything not covered throws notPorted.
 */

import { ALGORITHMS, DEFAULT_RECIPE, DithError, GENERATORS, listPresets, NOT_PORTED, notPorted, OUTPUT_FORMATS, Palette, PALETTE_CATALOG, PARAMETER_RANGES, planDimensions, presetSummaryRecord, RECIPE_FLOATS, recipeToJson, resolvePalette, renderGenerate, resolveGenerate, resolveRecipe, resolveRecipeOptions, runPipeline, runPipelineParallel, toJson, type GenerateCommandOptions, type Image, type PipelineAssets, type PipelineOutput, type RecipeOptions, type ResolvedRecipe, type WorkerPool } from "../../src/core/index.ts";
import { encodeApng } from "../../src/core/codecs/apng.ts";
import { decodeGifFrames } from "../../src/core/codecs/gif.ts";
import { decodeImage, encodeImage, formatFromPath, type ExportOptions, type OutputFormatId } from "../../src/core/codecs/index.ts";
import { compareSource, composeContactSheet, renderCompare, resolveCompare, variantFileName, type CompareOptions } from "../../src/core/compare.ts";
import { decodeAnimatedFrames } from "../../src/core/animate/frames.ts";
import { changedMask, diffFrames, diffFromMask, highlightChanges } from "../../src/core/diff.ts";
import { loadInflateShape } from "../../src/core/generate/inflate.ts";
import { inspectImage } from "../../src/core/inspect.ts";
import { parseArgv, type ParsedArgv } from "./argv.ts";
import { runAnimate } from "./run-animate.ts";
import { comparePixels, referencePixels, sha256, type Manifest, type OracleCase, type OracleOutput, type Result, type Source } from "./harness.ts";

let workers: WorkerPool | undefined;

/** Run pipelines with row-parallel stages on `pool` (run.ts --workers); the output must not change. */
export function useWorkers(pool: WorkerPool | undefined): void {
  workers = pool;
}

/** A parity failure: the harness reports its message without a stack. */
export class Mismatch extends Error {}

const decoded = new Map<string, Promise<Image>>();

/** Decode an oracle input with the TS decoders (cached across cases). */
export function decodeInput(source: Source, name: string): Promise<Image> {
  let img = decoded.get(name);
  if (!img) {
    img = source.read("inputs/" + name).then(decodeImage);
    decoded.set(name, img);
  }
  return img;
}

/** The files a recipe names, read from oracle/inputs (recipes name them as "{in}/brand.gpl"), and its decoded overlay layers. */
async function recipeAssets(source: Source, recipe: ResolvedRecipe): Promise<PipelineAssets> {
  const overlays = await overlayImages(source, recipe);
  if (recipe.palette.mode !== "file") return { overlays };
  const bytes = await source.read("inputs/" + recipe.palette.value.replace("{in}/", ""));
  return { paletteFile: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes), overlays };
}

function merge(base: unknown, delta: unknown): unknown {
  if (!delta || typeof delta !== "object" || Array.isArray(delta) || !base || typeof base !== "object" || Array.isArray(base)) return delta === undefined ? base : delta;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(delta)) out[k] = merge(out[k], v);
  return out;
}

/** The full recipe a case rendered with: the manifest stores only its difference from the default. */
export function caseRecipe(manifest: Manifest, c: OracleCase): ResolvedRecipe {
  return resolveRecipe(merge(manifest.default_recipe, c.recipe) as ResolvedRecipe);
}

export function same(a: unknown, b: unknown, what: string): void {
  const x = typeof a === "string" ? a : JSON.stringify(a);
  const y = typeof b === "string" ? b : JSON.stringify(b);
  if (x !== y) {
    let i = 0;
    while (i < x.length && x[i] === y[i]) i++;
    throw new Mismatch(`${what} differs at char ${i}: got …${x.slice(Math.max(0, i - 40), i + 60)}… want …${y.slice(Math.max(0, i - 40), i + 60)}…`);
  }
}

const inPath = (path: string) => path.replace("{in}/", "");

/** A case's argv as core options; a `--recipe` file is read in as JSON text, as the CLI reads it. */
export async function caseOptions(source: Source, argv: readonly string[]): Promise<ParsedArgv> {
  const parsed = parseArgv(argv);
  const recipe = parsed.options.recipe;
  if (typeof recipe === "string") {
    if (recipe === "-") notPorted("cli");
    parsed.options.recipe = new TextDecoder().decode(await source.read("inputs/" + inPath(recipe)));
  }
  return parsed;
}

/** The decoded overlay layers of a recipe (SVG layers rasterize in the browser only). */
function overlayImages(source: Source, recipe: ResolvedRecipe): Promise<Image[]> {
  return Promise.all((recipe.overlay?.layers ?? []).map((path) => (path.endsWith(".svg") ? notPorted("input:svg") : decodeInput(source, inPath(path)))));
}

/** Our resolved recipe against the one the oracle recorded, as the CLI prints them. */
export function checkRecipe(manifest: Manifest, c: OracleCase, recipe: ResolvedRecipe, result: Result): void {
  if (c.recipe === undefined) return;
  same(recipeToJson(recipe), recipeToJson(caseRecipe(manifest, c)), "recipe");
  result.checks.push("recipe");
}

/** An error case: running it must throw the CLI's error envelope. */
export async function expectError(c: OracleCase, run: () => Promise<void>, result: Result): Promise<void> {
  const want = c.report as Record<string, unknown>;
  // File system and argument-parser errors (opening inputs, clap usage) belong to apps/cli.
  if (want.code === "RUNTIME_ERROR" || want.code === "CLI_USAGE_ERROR") notPorted("cli");
  try {
    await run();
  } catch (err) {
    if ((err as DithError)?.code === NOT_PORTED || !(err instanceof DithError)) throw err;
    same(err.toJSON(), want, "error");
    result.checks.push("error");
    return;
  }
  throw new Mismatch(`expected ${String(want.code)}, but the case ran`);
}

/** palette_spec_label: how a dry run names the palette. */
function paletteLabel(recipe: ResolvedRecipe): string {
  const p = recipe.palette;
  return p.mode === "builtin" ? p.value : p.mode === "colors" ? `custom(${p.value.length} colors)` : p.mode === "file" ? `file:${p.value}` : `auto-${p.value}`;
}

/** A dry run's report: the planned dimensions, after checking a static palette resolves. */
function checkDryRun(c: OracleCase, recipe: ResolvedRecipe, assets: PipelineAssets, srcW: number, srcH: number, result: Result): void {
  if (recipe.palette.mode !== "adaptive") resolvePalette(recipe, undefined, assets);
  const [w, h] = planDimensions(srcW, srcH, recipe.preprocess);
  const ps = Math.max(recipe.preprocess.pixel_size, 1);
  const report = c.report ?? {};
  same([srcW, srcH], report.source_dimensions, "source_dimensions");
  same([Math.max(Math.floor(w / ps), 1), Math.max(Math.floor(h / ps), 1)], report.working_dimensions, "working_dimensions");
  same([w, h], report.output_dimensions, "output_dimensions");
  same(paletteLabel(recipe), report.palette_name, "palette_name");
  result.checks.push("dry-run");
}

/**
 * Check encoded bytes against an oracle output: the same bytes, or (for image formats) bytes that
 * decode to the same pixels the oracle's file decodes to.
 */
export async function checkEncoded(source: Source, output: OracleOutput, format: OutputFormatId, bytes: Uint8Array, result: Result, noLarger = false): Promise<void> {
  result.sizes = [{ format, bytes: bytes.length, oracle: output.bytes }];
  if (noLarger && bytes.length > output.bytes) throw new Mismatch("--optimize output is " + bytes.length + " bytes, larger than v0.8.1's " + output.bytes);
  if ((await sha256(bytes)) === output.sha256) {
    result.checks.push("bytes");
    return;
  }
  if (output.image) {
    const back = decodeImage(bytes);
    const diff = await comparePixels(source, output.image, back.width, back.height, back.data);
    if (diff) throw new Mismatch(`${format} output decodes to different pixels: ${diff}`);
    result.checks.push("decoded");
    return;
  }
  if (format === "kitty" && output.ref) {
    // The PNG inside differs (v0.8.1 used fdeflate), so compare the escape keys and the payload's pixels.
    const ours = parseKitty(new TextDecoder().decode(bytes));
    const theirs = parseKitty(new TextDecoder().decode(await source.read(output.ref)));
    if (ours.keys !== theirs.keys || ours.trailer !== theirs.trailer) throw new Mismatch("kitty escapes differ: got " + JSON.stringify(ours.keys + ours.trailer) + " want " + JSON.stringify(theirs.keys + theirs.trailer));
    const a = decodeImage(ours.png);
    const b = decodeImage(theirs.png);
    if (a.width !== b.width || a.height !== b.height || !a.data.every((v, i) => v === b.data[i])) throw new Mismatch("kitty PNG payload decodes to different pixels");
    result.checks.push("decoded");
    return;
  }
  if (!output.ref) throw new Mismatch(`${format} output differs (${bytes.length} bytes, oracle ${output.bytes}; no reference stored)`);
  const got = new TextDecoder().decode(bytes);
  const want = new TextDecoder().decode(await source.read(output.ref));
  let i = 0;
  while (i < got.length && got[i] === want[i]) i++;
  throw new Mismatch(`${format} output differs at char ${i}: got ${JSON.stringify(got.slice(Math.max(0, i - 20), i + 40))} want ${JSON.stringify(want.slice(Math.max(0, i - 20), i + 40))}`);
}

const ESC = String.fromCharCode(27);

/** The first escape's keys (without m=), what follows the last escape, and the PNG the chunks carry. */
function parseKitty(text: string): { keys: string; trailer: string; png: Uint8Array } {
  const chunks = [...text.matchAll(new RegExp(ESC + "_G([^;]*);([^" + ESC + "]*)", "g"))];
  const keys = (chunks[0]?.[1] ?? "").replace(/(^|,)m=\d$/, "");
  const last = chunks.at(-1);
  const trailer = last ? text.slice(text.indexOf(ESC, (last.index ?? 0) + last[0].length)) : text;
  const payload = atob(chunks.map((c) => c[2]).join(""));
  return { keys, trailer, png: Uint8Array.from(payload, (ch) => ch.charCodeAt(0)) };
}

/** An encode/* pseudo-case: re-encode the oracle's reference pixels and compare the file. */
async function runEncode(source: Source, manifest: Manifest, c: OracleCase, result: Result): Promise<void> {
  const output = c.outputs[0];
  const strip = await referencePixels(source, output.image!);
  const { width, height, frames, delays_ms } = output.image!;
  if (frames > 1) {
    const size = width * height * 4;
    const loops = c.argv.indexOf("--loops");
    const anim = delays_ms.map((delayMs, i) => ({ image: { width, height, data: strip.slice(i * size, (i + 1) * size) }, delayMs }));
    await checkEncoded(source, output, "png", encodeApng(anim, loops < 0 ? 0 : Number(c.argv[loops + 1]), c.argv.includes("--optimize")), result, c.argv.includes("--optimize"));
    return;
  }
  const img = { width, height, data: strip };
  const options: ExportOptions = { ...(manifest.default_recipe.export as ExportOptions), optimize: c.argv.includes("--optimize") };
  await checkEncoded(source, output, output.format as OutputFormatId, encodeImage(img, output.format as OutputFormatId, options), result, options.optimize);
}

/**
 * Formats whose files hold the pipeline's pixels exactly, so the oracle's decoded output is the
 * pipeline output. GIF keeps 1-bit alpha and JPEG is lossy: their pixels are checked through the
 * encoder instead.
 */
const STORES_PIXELS_EXACTLY = new Set<OutputFormatId>(["png", "webp", "bmp", "tiff"]);

/** A rendered still against the oracle's pixels and report, then the encoded file. */
async function checkRender(source: Source, c: OracleCase, recipe: ResolvedRecipe, out: PipelineOutput, result: Result): Promise<void> {
  const output = c.outputs[0];
  const format = (recipe.export.format as OutputFormatId | null) ?? formatFromPath(output.path);
  if (output.image && STORES_PIXELS_EXACTLY.has(format)) {
    const diff = await comparePixels(source, output.image, out.image.width, out.image.height, out.image.data);
    if (diff) throw new Mismatch(diff);
    result.checks.push("pixels");
  }
  const report = c.report ?? {};
  same([out.sourceWidth, out.sourceHeight], report.source_dimensions, "source_dimensions");
  same([out.workingWidth, out.workingHeight], report.working_dimensions, "working_dimensions");
  same([out.image.width, out.image.height], report.output_dimensions, "output_dimensions");
  if (report.palette_name) same(out.palette.name, report.palette_name, "palette_name");
  if (report.palette_colors) same(out.palette.hexColors(), report.palette_colors, "palette_colors");
  same(out.histogram.map((u) => u.hex + ":" + u.pixels), report.color_usage, "color_usage");
  result.checks.push("report");
  await checkEncoded(source, output, format, encodeImage(out.image, format, recipe.export), result, recipe.export.optimize);
}

async function runDecode(source: Source, c: OracleCase, result: Result): Promise<void> {
  const expected = c.outputs[0].image!;
  if (c.outputs[0].format === "gif") {
    // The oracle decoded GIF fixtures with image's into_frames: every frame, composited.
    const frames = decodeGifFrames(await source.read("inputs/" + c.inputs[0]));
    const data = new Uint8Array(frames.reduce((n, f) => n + f.image.data.length, 0));
    frames.forEach((f, i) => data.set(f.image.data, i * f.image.data.length));
    const diff = await comparePixels(source, expected, frames[0].image.width, frames[0].image.height, data);
    if (diff) throw new Mismatch(diff);
    if (expected.frames > 1) same(frames.map((f) => f.delayMs), expected.delays_ms, "delays_ms");
    result.checks.push("decode");
    return;
  }
  const img = await decodeInput(source, c.inputs[0]);
  const diff = await comparePixels(source, expected, img.width, img.height, img.data);
  if (diff) throw new Mismatch(diff);
  result.checks.push("decode");
}

async function runCatalog(c: OracleCase, result: Result): Promise<void> {
  const report = c.report as unknown;
  const presets = listPresets().map((p) => JSON.parse(toJson(presetSummaryRecord(p), RECIPE_FLOATS, false)));
  if (c.argv[0] === "list") {
    const ours = { algorithms: ALGORITHMS, palettes: PALETTE_CATALOG, presets, generators: GENERATORS, formats: OUTPUT_FORMATS }[c.argv[1]];
    same(ours, report, c.argv[1] + " catalog");
  } else {
    const caps = report as Record<string, unknown>;
    same(DEFAULT_RECIPE, caps.default_recipe, "default_recipe");
    same(PARAMETER_RANGES, caps.parameter_ranges, "parameter_ranges");
    same(ALGORITHMS, caps.algorithms, "algorithms");
    same(presets, caps.presets, "presets");
  }
  result.checks.push("catalog");
}

async function runApply(source: Source, manifest: Manifest, c: OracleCase, result: Result): Promise<void> {
  const { positionals, options } = await caseOptions(source, c.argv);
  const run = async () => {
    const recipe = resolveRecipeOptions(options as RecipeOptions);
    checkRecipe(manifest, c, recipe, result);
    const assets = await recipeAssets(source, recipe);
    const src = await decodeInput(source, inPath(positionals[0]));
    if (options.dryRun) return checkDryRun(c, recipe, assets, src.width, src.height, result);
    await checkRender(source, c, recipe, workers ? await runPipelineParallel(src, recipe, workers, assets) : runPipeline(src, recipe, assets), result);
  };
  return c.exit !== 0 ? expectError(c, run, result) : run();
}

async function runGenerate(source: Source, manifest: Manifest, c: OracleCase, result: Result): Promise<void> {
  const { positionals, options } = await caseOptions(source, c.argv);
  const run = async () => {
    const { recipe, source: gen } = resolveGenerate(positionals[0], options as GenerateCommandOptions);
    checkRecipe(manifest, c, recipe, result);
    const assets = await recipeAssets(source, recipe);
    if (options.dryRun) return checkDryRun(c, recipe, assets, gen.width, gen.height, result);
    if (gen.pattern === "inflate") {
      const o = options as GenerateCommandOptions;
      const load = (path: string) => (path.endsWith(".svg") ? notPorted("input:svg") : decodeInput(source, inPath(path)));
      const shapes = await Promise.all(o.shape!.map(load));
      const paint = o.paint ? await load(o.paint) : null;
      gen.shape = loadInflateShape(shapes, o.shapeChannel ?? "alpha", paint, gen.width, gen.height, o.shape![0]);
    }
    await checkRender(source, c, recipe, renderGenerate(gen, recipe, assets), result);
  };
  return c.exit !== 0 ? expectError(c, run, result) : run();
}

async function runCompare(source: Source, c: OracleCase, result: Result): Promise<void> {
  const { positionals, options } = await caseOptions(source, c.argv);
  const o = options as CompareOptions;
  const input = positionals[0];
  const { base, variants } = resolveCompare(o, input !== undefined);
  const src = input !== undefined ? await decodeInput(source, inPath(input)) : compareSource(o, base);
  const rendered = renderCompare(src, variants, o.tileMaxDim ?? 360);
  const sheetOut = options.output as string | undefined;
  const outDir = options.outDir as string | undefined;
  const sheet = sheetOut ? composeContactSheet(rendered.map((v) => ({ label: v.label, image: v.output.image })), o.columns ?? null, !o.light) : null;
  const files = rendered.map((v) => (outDir ? outDir + "/" + variantFileName(v.label, v.recipe.export.format ?? "png") : null));
  const report = {
    status: "ok",
    dry_run: false,
    source: input ?? "generate:" + (o.pattern ?? "sphere"),
    sheet_output: sheetOut ?? null,
    sheet_dimensions: sheet ? [sheet.width, sheet.height] : [0, 0],
    out_dir: outDir ?? null,
    variants: rendered.map((v, i) => ({ label: v.label, algorithm: v.recipe.dither.algorithm, palette: v.output.palette.name, preset: v.recipe.preset, file: files[i] })),
  };
  same(report, c.report, "report");
  result.checks.push("report");
  for (const output of c.outputs) {
    const path = "{out}/" + output.path;
    const i = files.indexOf(path);
    const img = path === sheetOut ? sheet! : i >= 0 ? rendered[i].output.image : null;
    if (!img) throw new Mismatch(`no image for output ${output.path}`);
    const format = formatFromPath(output.path);
    const exportOptions = path === sheetOut ? { ...DEFAULT_RECIPE.export, optimize: base.export.optimize } : rendered[i].recipe.export;
    await checkEncoded(source, output, format, encodeImage(img, format, exportOptions), result);
  }
}

/** `dith batch`: the recipe once, then every input through the pipeline into `<stem><suffix>.<format>`. */
async function runBatch(source: Source, c: OracleCase, result: Result): Promise<void> {
  const { positionals, options } = await caseOptions(source, c.argv);
  const recipe = resolveRecipeOptions(options as RecipeOptions);
  if (recipe.palette.mode === "builtin") Palette.byName(recipe.palette.value);
  const format = (recipe.export.format ?? "png") as OutputFormatId;
  const outDir = options.outDir as string;
  const suffix = (options.suffix as string | undefined) ?? "-dithered";
  const items = [];
  for (const input of positionals) {
    const name = input.slice(input.lastIndexOf("/") + 1);
    const stem = name.includes(".") ? name.slice(0, name.lastIndexOf(".")) : name;
    const output = `${outDir}/${stem}${suffix}.${format}`;
    const out = runPipeline(await decodeInput(source, inPath(input)), recipe);
    const bytes = encodeImage(out.image, format, recipe.export);
    const oracle = c.outputs.find((o) => "{out}/" + o.path === output);
    if (!oracle) throw new Mismatch(`the oracle wrote no ${output}`);
    if (oracle.image && STORES_PIXELS_EXACTLY.has(format)) {
      const diff = await comparePixels(source, oracle.image, out.image.width, out.image.height, out.image.data);
      if (diff) throw new Mismatch(`${output}: ${diff}`);
    }
    await checkEncoded(source, oracle, format, bytes, result);
    const exact = (await sha256(bytes)) === oracle.sha256;
    items.push({ input, output, status: "ok", output_dimensions: [out.image.width, out.image.height], bytes_written: exact ? bytes.length : oracle.bytes });
  }
  same({ status: "ok", dry_run: false, out_dir: outDir, total: items.length, succeeded: items.length, failed: 0, items }, c.report, "report");
  result.checks.push("report");
}

async function runInspect(source: Source, c: OracleCase, result: Result): Promise<void> {
  const { positionals, options } = parseArgv(c.argv);
  const path = positionals[0];
  if (path.endsWith(".svg")) notPorted("input:svg");
  const bytes = await source.read("inputs/" + inPath(path));
  same(inspectImage(bytes, path, (options.colorsCount as number | undefined) ?? 6), c.report, "report");
  result.checks.push("report");
}

async function runDiff(source: Source, c: OracleCase, result: Result): Promise<void> {
  const { positionals, options } = parseArgv(c.argv);
  const tolerance = (options.tolerance as number | undefined) ?? 0;
  const output = options.output as string | undefined;
  if (options.frames) {
    const anim = positionals[0];
    const frames = decodeAnimatedFrames(await source.read("inputs/" + inPath(anim)), anim, null, null);
    if (!frames) throw new Mismatch(`${anim} decodes to a single frame`);
    const d = diffFrames(frames, tolerance, !!options.loop);
    if (output) {
      const highlight = highlightChanges(frames[0].image, d.unionMask);
      await checkEncoded(source, c.outputs[0], "png", encodeImage(highlight, "png", DEFAULT_RECIPE.export), result);
    }
    const report = { status: "ok", mode: "frames", dry_run: false, source: anim, frame_count: d.frame_count, width: d.width, height: d.height, tolerance, loop: !!options.loop, unchanged_frames: d.unchanged_frames, changed_pixels_total: d.changed_pixels_total, frames: d.frames, union: d.union, output };
    same(report, c.report, "report");
    result.checks.push("report");
    return;
  }
  const [a, b] = positionals;
  const [imgA, imgB] = await Promise.all([decodeInput(source, inPath(a)), decodeInput(source, inPath(b))]);
  const mask = changedMask(imgA, imgB, tolerance);
  if (output) {
    const highlight = highlightChanges(imgB, mask);
    const diff = await comparePixels(source, c.outputs[0].image!, highlight.width, highlight.height, highlight.data);
    if (diff) throw new Mismatch(diff);
    await checkEncoded(source, c.outputs[0], "png", encodeImage(highlight, "png", DEFAULT_RECIPE.export), result);
  }
  same({ status: "ok", mode: "images", dry_run: false, a, b, tolerance, output, ...diffFromMask(imgB.width, imgB.height, mask) }, c.report, "report");
  result.checks.push("report");
}

export async function run(source: Source, manifest: Manifest, c: OracleCase, result: Result): Promise<void> {
  if (c.tags.includes("cli")) notPorted("cli");
  if (c.tags.includes("browser-only")) notPorted("input:svg");
  if (c.id.startsWith("decode/")) return runDecode(source, c, result);
  if (c.id.startsWith("encode/")) return runEncode(source, manifest, c, result);
  const command = c.argv[0];
  if (command === "list" || command === "capabilities") return runCatalog(c, result);
  if (command === "apply") return runApply(source, manifest, c, result);
  if (command === "generate") return runGenerate(source, manifest, c, result);
  if (command === "diff") return runDiff(source, c, result);
  if (command === "compare") return runCompare(source, c, result);
  if (command === "batch") return runBatch(source, c, result);
  if (command === "inspect") return runInspect(source, c, result);
  if (command === "animate") return runAnimate(source, manifest, c, result);
  notPorted(command);
}
