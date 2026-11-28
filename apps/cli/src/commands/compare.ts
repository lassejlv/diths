/** `dith compare` (crates/dith-cli/src/commands/compare.rs): a labeled contact sheet and/or a folder of variants. */

import {
  applyInkOptions,
  cloneRecipe,
  compareSource,
  composeContactSheet,
  DEFAULT_RECIPE,
  DithError,
  encodeImage,
  Palette,
  planDimensions,
  presetRecipe,
  stripPhotoPrep,
  toJson,
  variantFileName,
  type Image,
  type OutputFormatId,
  type Pattern,
  type ResolvedRecipe,
} from "diths/core";
import { resizeLanczos3 } from "diths/core/preprocess/resample.ts";
import type { Algorithm } from "diths/core/types.ts";
import type { Matches } from "../args/parse.ts";
import { recipeOptions, resolveFlags } from "../flags.ts";
import { isTerminal, writeOut } from "../io.ts";
import { viewFlags } from "../output.ts";
import { closePools, ditherPool } from "../pool.ts";
import { render, type Rendered } from "../render.ts";
import { emitInlineKitty, formatFromPath, loadInputImage, paletteSpecLabel, tmuxPassthrough, writeOutputFile } from "../shared.ts";
import { joinPath, presetFiles } from "../store.ts";
import { runFullscreenViewer } from "../viewer.ts";

interface Variant {
  label: string;
  recipe: ResolvedRecipe;
}

const SHOWCASE: readonly Algorithm[] = ["floyd-steinberg", "atkinson", "ostromoukhov", "bayer4", "halftone", "blue-noise"];

/** build_compare_variants: presets, else algorithms, else palettes, else the showcase algorithms. */
function buildVariants(m: Matches, base: ResolvedRecipe, procedural: boolean): Variant[] {
  const presets = m.all<string>("presets");
  if (presets.length) {
    const files = presetFiles();
    const ink = recipeOptions(m);
    return presets.map((name) => {
      const recipe = presetRecipe(name, files);
      if (procedural) stripPhotoPrep(recipe);
      recipe.export.optimize ||= base.export.optimize;
      applyInkOptions(recipe, ink);
      return { label: recipe.preset ?? name, recipe };
    });
  }
  const withBase = (label: string, edit: (recipe: ResolvedRecipe) => void): Variant => {
    const recipe = cloneRecipe(base);
    edit(recipe);
    return { label, recipe };
  };
  const algorithms = m.all<Algorithm>("algorithms");
  if (algorithms.length) return algorithms.map((a) => withBase(a, (r) => (r.dither.algorithm = a)));
  const palettes = m.all<string>("palettes");
  if (palettes.length)
    return palettes.map((name) => {
      Palette.byName(name);
      return withBase(name, (r) => (r.palette = { mode: "builtin", value: name }));
    });
  return SHOWCASE.map((a) => withBase(a, (r) => (r.dither.algorithm = a)));
}

/**
 * Every variant rendered on `src`. Variants that only shrink the source to a tile size share one
 * Lanczos resize per size: prepare() keeps an image already at its planned size, so their output
 * is unchanged.
 */
async function renderVariants(src: Image, variants: Variant[]): Promise<(Variant & { out: Rendered })[]> {
  const tileSize = (recipe: ResolvedRecipe): [number, number] | undefined => {
    const p = recipe.preprocess;
    const planned = planDimensions(src.width, src.height, p);
    const cover = p.width != null && p.height != null && p.fit === "cover";
    if (cover || (planned[0] === src.width && planned[1] === src.height)) return undefined;
    const again = planDimensions(planned[0], planned[1], p);
    return again[0] === planned[0] && again[1] === planned[1] ? planned : undefined;
  };
  const sources = new Map<string, Image>();
  const rendered = [];
  for (const v of variants) {
    const size = tileSize(v.recipe);
    let source = src;
    if (size) {
      const key = size.join("x");
      if (!sources.has(key)) sources.set(key, resizeLanczos3(src, size[0], size[1]));
      source = sources.get(key)!;
    }
    rendered.push({ ...v, out: await render(source, v.recipe, ditherPool) });
  }
  return rendered;
}

export async function handleCompare(m: Matches): Promise<void> {
  const asJson = m.json;
  const input = m.get<string>("input");
  const pattern = m.get<Pattern>("pattern");
  const output = m.get<string>("output");
  const outDir = m.get<string>("out_dir");
  const tileMaxDim = m.get<number>("tile_max_dim")!;
  const { view, fullscreen } = viewFlags(m);
  const dryRun = m.flag("dry_run");
  if (output === undefined && outDir === undefined && !view && !dryRun) {
    throw new DithError(
      "INVALID_ARGUMENT",
      "invalid argument 'output': specify -o <sheet.png>, --out-dir <dir>, --view, --fullscreen, or a combination",
      "Run `dith capabilities` to inspect valid parameter names and value ranges.",
    );
  }

  const procedural = input === undefined && pattern !== undefined;
  const base = resolveFlags(m, { allowStdinRecipe: true, procedural, overlays: false });
  const specs = buildVariants(m, base, procedural);
  const source = input ?? `generate:${pattern ?? "sphere"}`;

  if (dryRun) {
    const report = {
      status: "ok",
      dry_run: true,
      source,
      sheet_output: output ?? null,
      sheet_dimensions: [0, 0],
      out_dir: outDir ?? null,
      variants: specs.map((v) => ({
        label: v.label,
        algorithm: v.recipe.dither.algorithm,
        palette: paletteSpecLabel(v.recipe.palette),
        preset: v.recipe.preset,
        file: outDir === undefined ? null : joinPath(outDir, `${v.label}.png`),
        elapsed_ms: 0,
      })),
    };
    writeOut(asJson ? toJson(report) + "\n" : `Dry run: would render ${report.variants.length} comparison variants from ${source}\n`);
    return;
  }

  const src = input !== undefined ? loadInputImage(input, base.preprocess) : compareSource({ pattern, tileMaxDim }, base);
  for (const v of specs) {
    const p = v.recipe.preprocess;
    if (p.max_dim == null && p.width == null && p.height == null) p.max_dim = Math.max(tileMaxDim, 32);
  }
  let rendered;
  try {
    rendered = await renderVariants(src, specs);
  } finally {
    closePools();
  }
  const env = { tmuxPassthrough: tmuxPassthrough() };

  const variants = rendered.map(({ label, recipe, out }) => {
    let file: string | null = null;
    if (outDir !== undefined) {
      const format = (recipe.export.format ?? "png") as OutputFormatId;
      file = joinPath(outDir, variantFileName(label, format));
      writeOutputFile(file, encodeImage(out.image, format, recipe.export, env));
    }
    return { label, algorithm: recipe.dither.algorithm, palette: out.palette.name, preset: recipe.preset, file, elapsed_ms: out.elapsedMs };
  });

  let sheet: Image | undefined;
  if (output !== undefined || view) {
    sheet = composeContactSheet(
      rendered.map((v) => ({ label: v.label, image: v.out.image })),
      m.get<number>("columns") ?? null,
      !m.flag("light"),
    );
    const exportOptions = { ...DEFAULT_RECIPE.export, optimize: base.export.optimize };
    if (output !== undefined) writeOutputFile(output, encodeImage(sheet, formatFromPath(output), exportOptions, env));
  }
  const sheetDims = sheet ? [sheet.width, sheet.height] : [0, 0];
  const wroteSheet =
    output === undefined ? "" : `Wrote contact sheet ${output} (${sheetDims[0]}x${sheetDims[1]}, ${variants.length} variants)\n`;

  if (sheet && fullscreen && !asJson && isTerminal(1)) {
    await runFullscreenViewer({
      primary: sheet,
      rawSource: src,
      title: `compare · ${source} (${variants.length} variants)`,
      startRaw: false,
      backend: "kitty",
    });
    writeOut(wroteSheet);
    return;
  }
  if (asJson) {
    const report = {
      status: "ok",
      dry_run: false,
      source,
      sheet_output: output ?? null,
      sheet_dimensions: sheetDims,
      out_dir: outDir ?? null,
      variants,
    };
    writeOut(toJson(report) + "\n");
  } else {
    writeOut(wroteSheet + (outDir === undefined ? "" : `Wrote ${variants.length} individual variants to ${outDir}\n`));
  }
  if (view && sheet) emitInlineKitty(sheet, base.export, asJson);
}
