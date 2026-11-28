/**
 * What `apply` and `generate` do with a render (apply.rs and generate.rs after run_pipeline): encode,
 * write the destination, add the Braille preview and text output, then print the report, open the
 * fullscreen viewer or draw the inline Kitty preview. Also their dry-run report and --save-preset.
 */

import { encodeImage, isTextFormat, planDimensions, renderBraille, type Image, type OutputFormatId, type ResolvedRecipe } from "diths/core";
import type { Matches } from "./args/parse.ts";
import { isTerminal } from "./io.ts";
import type { Rendered } from "./render.ts";
import { emitInlineKitty, emitRenderReport, paletteSpecLabel, tmuxPassthrough, writeDestination, type RenderReport } from "./shared.ts";
import { saveLocalPreset, type PresetScope } from "./store.ts";
import { runFullscreenViewer } from "./viewer.ts";

/** `--view` / `--fullscreen` and `--inline`. */
export function viewFlags(m: Matches): { view: boolean; fullscreen: boolean } {
  const view = m.flag("view") || m.flag("fullscreen");
  return { view, fullscreen: view && !m.flag("inline") };
}

/** The --dry-run report: planned dimensions for a `srcWidth` x `srcHeight` source (0 x 0 when unknown). */
export function dryRunReport(
  source: string,
  output: string | undefined,
  format: OutputFormatId,
  recipe: ResolvedRecipe,
  paletteColors: string[] | null,
  [srcW, srcH]: [number, number],
): RenderReport {
  const [outW, outH] = srcW > 0 && srcH > 0 ? planDimensions(srcW, srcH, recipe.preprocess) : [0, 0];
  const ps = Math.max(recipe.preprocess.pixel_size, 1);
  return {
    status: "ok",
    dry_run: true,
    source,
    output: output ?? null,
    format,
    preset: recipe.preset,
    algorithm: recipe.dither.algorithm,
    color_space: recipe.dither.color_space,
    palette_name: paletteSpecLabel(recipe.palette),
    palette_colors: paletteColors,
    source_dimensions: [srcW, srcH],
    working_dimensions: [Math.max(Math.floor(outW / ps), 1), Math.max(Math.floor(outH / ps), 1)],
    output_dimensions: [outW, outH],
    bytes_written: 0,
    elapsed_ms: 0,
    color_usage: [],
    recipe,
  };
}

/** --save-preset <NAME> (replacing an existing one): the saved file's path. */
export function savePresetFlag(m: Matches, recipe: ResolvedRecipe): string | undefined {
  const name = m.get<string>("save_preset");
  if (name === undefined) return undefined;
  return saveLocalPreset({ slug: name, recipe, scope: m.get<PresetScope>("preset_scope")! }).path;
}

export interface Still {
  m: Matches;
  /** The report's source: the input path, or `generate:<pattern>`. */
  source: string;
  /** The viewer title's first part: the input path or the pattern. */
  title: string;
  output: string | undefined;
  format: OutputFormatId;
  recipe: ResolvedRecipe;
  out: Rendered;
  /** The undithered source, for the fullscreen viewer. */
  rawSource: Image;
  savedPresetPath: string | undefined;
}

/** Everything apply and generate do after the pipeline. */
export async function deliverStill(s: Still): Promise<void> {
  const { m, output, format, recipe, out } = s;
  const asJson = m.json;
  const { view, fullscreen } = viewFlags(m);
  const interactive = fullscreen && !asJson && isTerminal(1);
  const encoded = encodeImage(out.image, format, recipe.export, { tmuxPassthrough: tmuxPassthrough() });
  const bytesWritten = interactive && output === undefined ? 0 : writeDestination(output, encoded, format, asJson);
  const report: RenderReport = {
    status: "ok",
    dry_run: false,
    source: s.source,
    output: output ?? null,
    format,
    preset: recipe.preset,
    algorithm: recipe.dither.algorithm,
    color_space: recipe.dither.color_space,
    palette_name: out.palette.name,
    palette_colors: out.palette.hexColors(),
    source_dimensions: [out.sourceWidth, out.sourceHeight],
    working_dimensions: [out.workingWidth, out.workingHeight],
    output_dimensions: [out.image.width, out.image.height],
    bytes_written: bytesWritten,
    elapsed_ms: out.elapsedMs,
    color_usage: out.histogram,
    preview_braille: m.flag("preview") ? renderBraille(out.image, 48) : undefined,
    text_output: asJson && output === undefined && isTextFormat(format) ? new TextDecoder().decode(encoded) : undefined,
    saved_preset_path: s.savedPresetPath,
    recipe: m.flag("emit_recipe") ? recipe : undefined,
  };
  if (interactive) {
    await runFullscreenViewer({
      primary: out.image,
      rawSource: s.rawSource,
      title: `${s.title} · ${recipe.preset ?? recipe.dither.algorithm} · ${out.palette.name}`,
      startRaw: false,
      backend: "kitty",
    });
    if (output !== undefined) emitRenderReport(report, false, false);
    return;
  }
  emitRenderReport(report, asJson, !asJson && (output === "-" || output === undefined));
  if (view && output !== undefined && format !== "kitty") emitInlineKitty(out.image, recipe.export, asJson);
}
