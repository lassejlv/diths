/**
 * How each oracle case runs on the TS core. Cases are dith CLI invocations; until a TS CLI exists
 * the runners call the core directly with the resolved recipe the oracle recorded. Add a runner (or
 * extend one) when a port makes a command runnable: everything not covered throws notPorted.
 */

import { ALGORITHMS, DEFAULT_RECIPE, GENERATORS, OUTPUT_FORMATS, PALETTE_CATALOG, PARAMETER_RANGES, PRESETS, notPorted, resolveRecipe, runPipeline, type Image, type ResolvedRecipe } from "../../src/core/index.ts";
import { decodePng, encodePng } from "../../src/core/codecs/png.ts";
import { comparePixels, type Manifest, type OracleCase, type Result, type Source } from "./harness.ts";

/** A parity failure: the harness reports its message without a stack. */
export class Mismatch extends Error {}

const decoded = new Map<string, Promise<Image>>();

/** Decode an oracle input with the TS decoders (cached across cases). */
export function decodeInput(source: Source, name: string): Promise<Image> {
  let img = decoded.get(name);
  if (!img) {
    const ext = name.split(".").pop()!.toLowerCase();
    img = ext === "png" ? source.read("inputs/" + name).then(decodePng) : Promise.reject(notPortedError(`input:${{ jpg: "jpeg", tif: "tiff" }[ext] ?? ext}`));
    decoded.set(name, img);
  }
  return img;
}

function notPortedError(feature: string): unknown {
  try {
    notPorted(feature);
  } catch (err) {
    return err;
  }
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

async function runApply(source: Source, manifest: Manifest, c: OracleCase, result: Result): Promise<void> {
  if (c.exit !== 0) notPorted("options:errors");
  if (!c.outputs.length) notPorted("recipe:dry-run");
  if (c.argv.some((a) => a === "--overlay")) notPorted("overlay");
  const src = await decodeInput(source, c.argv[1].replace("{in}/", ""));
  const out = runPipeline(src, caseRecipe(manifest, c));
  const output = c.outputs[0];
  if (output.format !== "png" || !output.image) notPorted(`format:${output.format}`);
  const diff = await comparePixels(source, output.image, out.image.width, out.image.height, out.image.data);
  if (diff) throw new Mismatch(diff);
  result.checks.push("pixels");
  const report = c.report ?? {};
  same([out.sourceWidth, out.sourceHeight], report.source_dimensions, "source_dimensions");
  same([out.workingWidth, out.workingHeight], report.working_dimensions, "working_dimensions");
  same([out.image.width, out.image.height], report.output_dimensions, "output_dimensions");
  if (report.palette_colors) same(out.palette.hexColors(), report.palette_colors, "palette_colors");
  same(out.histogram.map((u) => u.hex + ":" + u.pixels), report.color_usage, "color_usage");
  result.checks.push("report");
  const png = encodePng(out.image);
  const back = decodePng(png);
  if (back.width !== out.image.width || back.height !== out.image.height || !back.data.every((v, i) => v === out.image.data[i])) throw new Mismatch("PNG round trip changed the pixels");
  result.checks.push("png-roundtrip");
  result.sizes = [{ format: "png", bytes: png.length, oracle: output.bytes }];
}

export async function run(source: Source, manifest: Manifest, c: OracleCase, result: Result): Promise<void> {
  if (c.tags.includes("cli")) notPorted("cli");
  if (c.tags.includes("browser-only")) notPorted("input:svg");
  if (c.id.startsWith("decode/")) return runDecode(source, c, result);
  const command = c.argv[0];
  if (command === "list" || command === "capabilities") return runCatalog(c, result);
  if (command === "apply") return runApply(source, manifest, c, result);
  notPorted(command);
}
