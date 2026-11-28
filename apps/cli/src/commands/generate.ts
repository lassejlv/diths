/** `dith generate` (crates/dith-cli/src/commands/generate.rs, with cli.rs InflateFlags). */

import { generatePattern, hexPalette, inflateParams, type OutputFormatId, type Pattern, type ShapeChannel } from "diths/core";
import { defaultGenerateOptions, type GenerateOptions } from "diths/core/generate/index.ts";
import type { Matches } from "../args/parse.ts";
import { loadShape, staticPaletteColors } from "../assets.ts";
import { resolveFlags } from "../flags.ts";
import { deliverStill, dryRunReport, savePresetFlag, viewFlags } from "../output.ts";
import { closePools, ditherPool } from "../pool.ts";
import { render } from "../render.ts";
import { checkAsset, emitRenderReport, ensureOutputDestination, resolveOutputFormat } from "../shared.ts";

/** Default stops: smooth dark to light, so every palette spans its full tonal range. */
const DEFAULT_STOPS = [
  { r: 0x0a, g: 0x0a, b: 0x0d },
  { r: 0xf7, g: 0xf7, b: 0xf9 },
];

export async function handleGenerate(m: Matches): Promise<void> {
  const pattern = m.get<Pattern>("pattern")!;
  const output = m.get<string>("output");
  const recipe = resolveFlags(m, { allowStdinRecipe: true, procedural: true });
  const shapes = m.all<string>("shape");
  const paint = m.get<string>("paint");
  const inflate = inflateParams(pattern, {
    shape: shapes,
    paint,
    depth: m.get<number>("depth"),
    specular: m.get<number>("specular"),
    rim: m.get<number>("rim"),
    ambient: m.get<number>("ambient"),
    blend: m.get<number>("blend"),
    groundShadow: m.get<number>("ground_shadow"),
  });
  for (const path of shapes) checkAsset("shape", path);
  if (paint !== undefined) checkAsset("paint", paint);
  const format = resolveOutputFormat(output, recipe.export.format as OutputFormatId | null, viewFlags(m).view);
  ensureOutputDestination(output, format, m.flag("no_clobber"), m.flag("dry_run"));

  const stops = m.has("stops") ? hexPalette(m.get<string>("stops")!) : DEFAULT_STOPS;
  const width = Math.max(recipe.preprocess.width ?? m.get<number>("canvas_width")!, 1);
  const height = Math.max(recipe.preprocess.height ?? m.get<number>("canvas_height")!, 1);
  // The canvas already has the requested size, so the pipeline must not resize it again.
  recipe.preprocess.width = null;
  recipe.preprocess.height = null;
  const options: GenerateOptions = {
    ...defaultGenerateOptions(),
    pattern,
    width,
    height,
    angle: m.get<number>("angle")!,
    frequency: m.get<number>("frequency")!,
    stops,
    seed: recipe.dither.seed,
    inflate,
  };
  const source = `generate:${pattern}`;

  if (m.flag("dry_run")) {
    const paletteColors = staticPaletteColors(recipe);
    emitRenderReport(dryRunReport(source, output, format, recipe, paletteColors, [width, height]), m.json, false);
    return;
  }

  const savedPresetPath = savePresetFlag(m, recipe);
  if (pattern === "inflate") options.shape = loadShape(shapes, m.get<ShapeChannel>("shape_channel")!, paint, width, height);
  const src = generatePattern(options);
  try {
    const out = await render(src, recipe, ditherPool);
    await deliverStill({ m, source, title: pattern, output, format, recipe, out, rawSource: src, savedPresetPath });
  } finally {
    closePools();
  }
}
