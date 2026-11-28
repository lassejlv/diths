/**
 * How each oracle case runs on the TS core. Cases are dith CLI invocations; until a TS CLI exists
 * the runners call the core directly with the resolved recipe the oracle recorded. Add a runner (or
 * extend one) when a port makes a command runnable: everything not covered throws notPorted.
 */

import { ALGORITHMS, DEFAULT_RECIPE, GENERATORS, OUTPUT_FORMATS, PALETTE_CATALOG, PARAMETER_RANGES, PRESETS, notPorted, resolveRecipe, runPipeline, type Image, type PipelineAssets, type ResolvedRecipe } from "../../src/core/index.ts";
import { encodeApng } from "../../src/core/codecs/apng.ts";
import { decodeImage, encodeImage, formatFromPath, type ExportOptions, type OutputFormatId } from "../../src/core/codecs/index.ts";
import { comparePixels, referencePixels, sha256, type Manifest, type OracleCase, type OracleOutput, type Result, type Source } from "./harness.ts";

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

/** The files a recipe names, read from oracle/inputs (recipes name them as "{in}/brand.gpl"). */
async function recipeAssets(source: Source, recipe: ResolvedRecipe): Promise<PipelineAssets> {
  if (recipe.palette.mode !== "file") return {};
  const bytes = await source.read("inputs/" + recipe.palette.value.replace("{in}/", ""));
  return { paletteFile: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) };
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

function same(a: unknown, b: unknown, what: string): void {
  const x = JSON.stringify(a);
  const y = JSON.stringify(b);
  if (x !== y) {
    let i = 0;
    while (i < x.length && x[i] === y[i]) i++;
    throw new Mismatch(`${what} differs at char ${i}: got …${x.slice(Math.max(0, i - 40), i + 60)}… want …${y.slice(Math.max(0, i - 40), i + 60)}…`);
  }
}

async function runDecode(source: Source, c: OracleCase, result: Result): Promise<void> {
  const img = await decodeInput(source, c.inputs[0]);
  const diff = await comparePixels(source, c.outputs[0].image!, img.width, img.height, img.data);
  if (diff) throw new Mismatch(diff);
  result.checks.push("decode");
}

/**
 * Check encoded bytes against an oracle output: the same bytes, or (for image formats) bytes that
 * decode to the same pixels the oracle's file decodes to.
 */
async function checkEncoded(source: Source, output: OracleOutput, format: OutputFormatId, bytes: Uint8Array, result: Result): Promise<void> {
  result.sizes = [{ format, bytes: bytes.length, oracle: output.bytes }];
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
    await checkEncoded(source, output, "png", encodeApng(anim, loops < 0 ? 0 : Number(c.argv[loops + 1]), c.argv.includes("--optimize")), result);
    return;
  }
  const img = { width, height, data: strip };
  const options: ExportOptions = { ...(manifest.default_recipe.export as ExportOptions), optimize: c.argv.includes("--optimize") };
  await checkEncoded(source, output, output.format as OutputFormatId, encodeImage(img, output.format as OutputFormatId, options), result);
}

async function runCatalog(c: OracleCase, result: Result): Promise<void> {
  const report = c.report as unknown;
  if (c.argv[0] === "list") {
    const ours = { algorithms: ALGORITHMS, palettes: PALETTE_CATALOG, presets: PRESETS, generators: GENERATORS, formats: OUTPUT_FORMATS }[c.argv[1]];
    same(ours, report, c.argv[1] + " catalog");
  } else {
    const caps = report as Record<string, unknown>;
    same(DEFAULT_RECIPE, caps.default_recipe, "default_recipe");
    same(PARAMETER_RANGES, caps.parameter_ranges, "parameter_ranges");
    same(ALGORITHMS, caps.algorithms, "algorithms");
    same(PRESETS, caps.presets, "presets");
  }
  result.checks.push("catalog");
}

/**
 * Formats whose files hold the pipeline's pixels exactly, so the oracle's decoded output is the
 * pipeline output. GIF keeps 1-bit alpha and JPEG is lossy: their pixels are checked through the
 * encoder instead.
 */
const STORES_PIXELS_EXACTLY = new Set<OutputFormatId>(["png", "webp", "bmp", "tiff"]);

async function runApply(source: Source, manifest: Manifest, c: OracleCase, result: Result): Promise<void> {
  if (c.exit !== 0) notPorted("options:errors");
  if (!c.outputs.length) notPorted("recipe:dry-run");
  if (c.argv.some((a) => a === "--overlay")) notPorted("overlay");
  const src = await decodeInput(source, c.argv[1].replace("{in}/", ""));
  const recipe = caseRecipe(manifest, c);
  const out = runPipeline(src, recipe, await recipeAssets(source, recipe));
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
  await checkEncoded(source, output, format, encodeImage(out.image, format, recipe.export), result);
}

export async function run(source: Source, manifest: Manifest, c: OracleCase, result: Result): Promise<void> {
  if (c.tags.includes("cli")) notPorted("cli");
  if (c.tags.includes("browser-only")) notPorted("input:svg");
  if (c.id.startsWith("decode/")) return runDecode(source, c, result);
  if (c.id.startsWith("encode/")) return runEncode(source, manifest, c, result);
  const command = c.argv[0];
  if (command === "list" || command === "capabilities") return runCatalog(c, result);
  if (command === "apply") return runApply(source, manifest, c, result);
  notPorted(command);
}
