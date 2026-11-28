/** `dith apply` (crates/dith-cli/src/commands/apply.rs). */

import type { OutputFormatId } from "diths/core";
import type { Matches } from "../args/parse.ts";
import { staticPaletteColors } from "../assets.ts";
import { resolveFlags } from "../flags.ts";
import { deliverStill, dryRunReport, savePresetFlag, viewFlags } from "../output.ts";
import { closePools, ditherPool } from "../pool.ts";
import { render } from "../render.ts";
import { emitRenderReport, ensureOutputDestination, imageDimensions, loadInputImage, resolveOutputFormat } from "../shared.ts";

export async function handleApply(m: Matches): Promise<void> {
  const input = m.get<string>("input")!;
  const output = m.get<string>("output");
  const readingStdin = input === "-";
  const recipe = resolveFlags(m, { allowStdinRecipe: !readingStdin });
  const format = resolveOutputFormat(output, recipe.export.format as OutputFormatId | null, viewFlags(m).view);
  ensureOutputDestination(output, format, m.flag("no_clobber"), m.flag("dry_run"));

  if (m.flag("dry_run")) {
    const paletteColors = staticPaletteColors(recipe);
    const size = readingStdin ? ([0, 0] as [number, number]) : imageDimensions(input);
    emitRenderReport(dryRunReport(input, output, format, recipe, paletteColors, size), m.json, false);
    return;
  }

  const savedPresetPath = savePresetFlag(m, recipe);
  const src = loadInputImage(input, recipe.preprocess);
  try {
    const out = await render(src, recipe, ditherPool);
    await deliverStill({ m, source: input, title: input, output, format, recipe, out, rawSource: src, savedPresetPath });
  } finally {
    closePools();
  }
}
