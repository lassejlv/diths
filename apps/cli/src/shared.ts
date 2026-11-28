/**
 * commands/shared.rs: input loading (paths, `-` for stdin), output destinations (`-o -`, --no-clobber),
 * the render report `apply` and `generate` print, and the inline Kitty preview.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  decodeImage,
  DithError,
  invalidAsset,
  isTextFormat,
  RECIPE_FLOATS,
  recipeRecord,
  recipeToJson,
  renderKitty,
  sniffImageFormat,
  toJson,
  type ColorUsage,
  type ExportOptions,
  type Image,
  type OutputFormatId,
  type PaletteSpec,
  type ResolvedRecipe,
} from "diths/core";
import { ioError, isTerminal, readStdin, RuntimeError, writeErr, writeOut } from "./io.ts";
import { decodeSvg, svgSize } from "./svg.ts";

/** Rust's `Path::extension`: the part after the file name's last dot (none for ".bashrc"). */
export function extension(path: string): string | undefined {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1) : undefined;
}

/** Rust's `Path::parent` as a string ("" for a bare file name). */
export function parentDir(path: string): string {
  const at = path.replace(/\/+$/, "").lastIndexOf("/");
  return at < 0 ? "" : at === 0 ? "/" : path.slice(0, at);
}

/** OutputFormat::infer_from_path. */
export function formatFromPath(path: string): OutputFormatId {
  switch (extension(path)?.toLowerCase()) {
    case "webp":
      return "webp";
    case "jpg":
    case "jpeg":
      return "jpeg";
    case "gif":
      return "gif";
    case "bmp":
      return "bmp";
    case "tif":
    case "tiff":
      return "tiff";
    case "svg":
      return "svg";
    case "kitty":
      return "kitty";
    case "braille":
      return "braille";
    case "txt":
    case "asc":
    case "ascii":
      return "ascii";
    default:
      return "png";
  }
}

const IMAGE_EXTENSIONS: Record<string, string> = {
  png: "Png",
  apng: "Png",
  jpg: "Jpeg",
  jpeg: "Jpeg",
  jfif: "Jpeg",
  gif: "Gif",
  webp: "WebP",
  bmp: "Bmp",
  tif: "Tiff",
  tiff: "Tiff",
};
const OTHER_IMAGE_EXTENSIONS: Record<string, string> = {
  avif: "Avif",
  tga: "Tga",
  dds: "Dds",
  ico: "Ico",
  hdr: "Hdr",
  exr: "OpenExr",
  pbm: "Pnm",
  pam: "Pnm",
  ppm: "Pnm",
  pgm: "Pnm",
  pnm: "Pnm",
  ff: "Farbfeld",
  qoi: "Qoi",
  pcx: "Pcx",
};

const isSvgPath = (path: string) => extension(path)?.toLowerCase() === "svg";

/** The size plan an input is decoded for: SVGs rasterize straight at the planned size. */
export type Plan = ResolvedRecipe["preprocess"];

function readSvg(path: string): Uint8Array {
  try {
    return readFileSync(path);
  } catch (err) {
    throw ioError(`reading SVG '${path}'`, err);
  }
}

/**
 * image::open: the format comes from the extension, then the bytes decode. Errors are the image
 * crate's wording after `label`, the anyhow context (`opening input image '<path>'`).
 */
export function decodeFile(path: string, label: string, plan?: Plan): Image {
  if (isSvgPath(path)) {
    const bytes = readSvg(path);
    try {
      return decodeSvg(bytes, plan);
    } catch (err) {
      throw new RuntimeError(`rasterizing '${path}': ${(err as Error).message}`);
    }
  }
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(path);
  } catch (err) {
    throw ioError(label, err);
  }
  const ext = extension(path);
  if (ext === undefined) throw new RuntimeError(`${label}: The image format could not be determined`);
  const format = IMAGE_EXTENSIONS[ext.toLowerCase()];
  if (!format) {
    const other = OTHER_IMAGE_EXTENSIONS[ext.toLowerCase()];
    throw new RuntimeError(
      `${label}: ${other ? `The image format ${other} is not supported` : `The file extension \`.${JSON.stringify(ext)}\` was not recognized as an image format`}`,
    );
  }
  try {
    return decodeImage(bytes);
  } catch (err) {
    throw new RuntimeError(`${label}: Format error decoding ${format}: ${(err as Error).message}`);
  }
}

/** input::load_image: an image file (`-` is a file name here, not stdin). SVGs rasterize at the size `plan` asks for. */
export function loadImage(path: string, plan?: Plan): Image {
  return decodeFile(path, `opening input image '${path}'`, plan);
}

/** load_input_image: an image file, or `-` for image bytes on stdin. SVGs rasterize at the size `plan` asks for. */
export function loadInputImage(path: string, plan?: Plan): Image {
  if (path !== "-") return decodeFile(path, `opening input image '${path}'`, plan);
  let bytes: Uint8Array;
  try {
    bytes = readStdin();
  } catch (err) {
    throw ioError("reading input image bytes from stdin", err);
  }
  return decodeBytes(bytes, "decoding input image from stdin", plan);
}

/** decode_image_bytes, with an anyhow context on failure. */
export function decodeBytes(bytes: Uint8Array, context: string, plan?: Plan): Image {
  if (!sniffImageFormat(bytes) && new TextDecoder().decode(bytes.subarray(0, 1024)).includes("<svg")) {
    try {
      return decodeSvg(bytes, plan);
    } catch (err) {
      throw new RuntimeError(`${context}: ${(err as Error).message}`);
    }
  }
  try {
    return decodeImage(bytes);
  } catch (err) {
    throw new RuntimeError(
      `${context}: decoding image bytes: ${sniffImageFormat(bytes) ? (err as Error).message : "The image format could not be determined"}`,
    );
  }
}

/** image_dimensions: the natural size of an image file. */
export function imageDimensions(path: string): [number, number] {
  if (isSvgPath(path)) {
    const bytes = readSvg(path);
    try {
      return svgSize(bytes);
    } catch (err) {
      throw new RuntimeError(`reading the size of '${path}': ${(err as Error).message}`);
    }
  }
  const img = decodeFile(path, `reading dimensions of '${path}'`);
  return [img.width, img.height];
}

/** check_overlay and InflateFlags::params: a shape, paint or overlay file must be a readable image. */
export function checkAsset(kind: string, path: string): void {
  try {
    imageDimensions(path);
  } catch (err) {
    throw invalidAsset(kind, path, (err as Error).message);
  }
}

/** list_image_files: image files directly inside `dir`, in name order. */
export function listImageFiles(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (err) {
    throw ioError(`reading directory '${dir}'`, err);
  }
  const files = names
    .filter((n) => ["png", "gif", "jpg", "jpeg", "webp", "bmp", "tif", "tiff", "svg"].includes(extension(n)?.toLowerCase() ?? ""))
    .map((n) => (dir.endsWith("/") ? dir + n : dir + "/" + n))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (!files.length) {
    throw new DithError(
      "INVALID_ARGUMENT",
      `invalid argument 'frames': '${dir}' holds no image files`,
      "Run `dith capabilities` to inspect valid parameter names and value ranges.",
    );
  }
  return files;
}

/** resolve_output_format: `--format`, else the output extension, else PNG for stdout, kitty for --view. */
export function resolveOutputFormat(output: string | undefined, explicit: OutputFormatId | null, view: boolean): OutputFormatId {
  if (explicit) return explicit;
  if (output !== undefined) return output === "-" ? "png" : formatFromPath(output);
  if (view) return "kitty";
  throw new DithError(
    "INVALID_ARGUMENT",
    "invalid argument 'output': pass -o <path>, -o - (stdout), --view, or --format kitty|braille|ascii|svg",
    "Run `dith capabilities` to inspect valid parameter names and value ranges.",
  );
}

/** ensure_output_destination: binary formats need -o; --no-clobber refuses an existing file. */
export function ensureOutputDestination(output: string | undefined, format: OutputFormatId, noClobber: boolean, dryRun: boolean): void {
  if (output === undefined && !isTextFormat(format)) {
    throw new DithError(
      "INVALID_ARGUMENT",
      `invalid argument 'output': binary format '${format}' requires -o <path> (or -o - for stdout)`,
      "Run `dith capabilities` to inspect valid parameter names and value ranges.",
    );
  }
  if (noClobber && !dryRun && output !== undefined && output !== "-" && exists(output)) throw outputExists(output);
}

export function outputExists(path: string): DithError {
  return new DithError(
    "OUTPUT_EXISTS",
    `output file already exists at '${path}' (pass --overwrite to replace it)`,
    "Pass --overwrite to replace the existing file or choose a new -o path.",
  );
}

export function exists(path: string): boolean {
  return existsSync(path);
}

/** write_output_file: create the parent directory, then write. */
export function writeOutputFile(path: string, bytes: Uint8Array | string): void {
  const parent = parentDir(path);
  if (parent) {
    try {
      mkdirSync(parent, { recursive: true });
    } catch (err) {
      throw ioError(`creating parent directory '${parent}'`, err);
    }
  }
  try {
    writeFileSync(path, bytes);
  } catch (err) {
    throw ioError(`writing output file '${path}'`, err);
  }
}

/** write_destination: a file, stdout for `-o -` (not in --json mode), or stdout for text formats without -o. */
export function writeDestination(output: string | undefined, bytes: Uint8Array, format: OutputFormatId, asJson: boolean): number {
  if (output === "-") {
    if (!asJson) writeOut(bytes);
  } else if (output !== undefined) {
    writeOutputFile(output, bytes);
  } else if (isTextFormat(format) && !asJson) {
    writeOut(bytes);
  }
  return bytes.length;
}

/** Whether Kitty output should be wrapped for tmux: TMUX is set and stdout is a terminal. */
export function tmuxPassthrough(): boolean {
  return process.env.TMUX !== undefined && isTerminal(1);
}

/** emit_inline_kitty: the inline preview after a saved file (stderr in --json mode, only on a terminal). */
export function emitInlineKitty(img: Image, exp: ExportOptions, asJson: boolean): void {
  if (asJson && !isTerminal(2)) return;
  const seq = renderKitty(img, {
    cols: exp.view_cols ?? exp.text_width,
    rows: exp.view_rows,
    tmuxPassthrough: asJson ? process.env.TMUX !== undefined && isTerminal(2) : tmuxPassthrough(),
    trailingNewline: true,
    noCursorMove: false,
    imageId: null,
  });
  if (asJson) writeErr(seq);
  else writeOut(seq);
}

/** palette_spec_label: how a dry run names the palette. */
export function paletteSpecLabel(spec: PaletteSpec): string {
  switch (spec.mode) {
    case "builtin":
      return spec.value;
    case "colors":
      return `custom(${spec.value.length} colors)`;
    case "file":
      return `file:${spec.value}`;
    default:
      return `auto-${spec.value}`;
  }
}

/** RenderReport: what `apply` and `generate` print. */
export interface RenderReport {
  status: "ok";
  dry_run: boolean;
  source: string;
  output: string | null;
  format: OutputFormatId;
  preset: string | null;
  algorithm: string;
  color_space: string;
  palette_name: string;
  palette_colors: string[] | null;
  source_dimensions: [number, number];
  working_dimensions: [number, number];
  output_dimensions: [number, number];
  bytes_written: number;
  elapsed_ms: number;
  color_usage: ColorUsage[];
  preview_braille?: string;
  text_output?: string;
  saved_preset_path?: string;
  recipe?: ResolvedRecipe;
}

/** Floats in reports, as serde prints them (f32 recipe fields, f64 percentages). */
export const REPORT_FLOATS = { ...RECIPE_FLOATS, percent: "f64" } as const;

/** serde_json::to_string_pretty of a RenderReport. */
export function renderReportJson(report: RenderReport): string {
  const { recipe, ...rest } = report;
  return toJson({ ...rest, recipe: recipe && recipeRecord(recipe) }, REPORT_FLOATS);
}

/** emit_render_report: JSON, or the one-line summary, preview and recipe. */
export function emitRenderReport(report: RenderReport, asJson: boolean, wroteStdoutPayload: boolean): void {
  if (asJson) {
    writeOut(renderReportJson(report) + "\n");
    return;
  }
  if (wroteStdoutPayload) return;
  const [w, h] = report.output_dimensions;
  const out = report.output ?? "<stdout>";
  let text = report.dry_run
    ? `Dry run: ${report.source} -> ${out} (${w}x${h}, algo=${report.algorithm}, palette=${report.palette_name}, format=${report.format})\n`
    : `Wrote ${out} (${w}x${h}, ${report.bytes_written} bytes, algo=${report.algorithm}, palette=${report.palette_name}, ${report.elapsed_ms}ms)\n`;
  if (report.preview_braille !== undefined) text += `\n${report.preview_braille}\n`;
  if (report.recipe) text += `\nRecipe JSON:\n${recipeToJson(report.recipe)}\n`;
  writeOut(text);
}
