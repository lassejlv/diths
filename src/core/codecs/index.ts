/**
 * Encoder and decoder dispatch (output.rs encode_image, input.rs decode_image_bytes). Each format
 * lives in its own module; formats still being ported throw notPorted("format:<id>") or
 * notPorted("input:<id>").
 */

import { notPorted } from "../errors.ts";
import type { Image, ResolvedRecipe } from "../types.ts";
import { encodeBmp } from "./bmp.ts";
import { neuquantQuantizer } from "../animate/neuquant.ts";
import { decodeGif, encodeGifFallback, encodeGifStill } from "./gif.ts";
import { decodeBmp } from "./bmp-decode.ts";
import { encodeJpeg } from "./jpeg.ts";
import { decodeJpeg } from "./jpeg-decode.ts";
import { renderKitty } from "./kitty.ts";
import { decodePng, encodeOptimizedPng, encodePng, isPng } from "./png.ts";
import { renderSvg } from "./svg.ts";
import { renderAscii, renderBraille } from "./text.ts";
import { encodeTiff } from "./tiff.ts";
import { decodeTiff } from "./tiff-decode.ts";
import { encodeWebp } from "./webp.ts";
import { decodeWebp } from "./webp-decode.ts";

const utf8 = new TextEncoder();

/** Output formats, as the CLI's --format slugs. */
export type OutputFormatId = "png" | "webp" | "jpeg" | "gif" | "bmp" | "tiff" | "svg" | "kitty" | "braille" | "ascii";

/** Export options as a recipe holds them. */
export type ExportOptions = ResolvedRecipe["export"];

/** Options that come from the environment in the CLI rather than from the recipe. */
export interface EncodeEnvironment {
  /** Wrap Kitty graphics escapes in tmux DCS passthrough (the CLI sets this inside tmux). */
  tmuxPassthrough?: boolean;
}

/** output.rs OutputFormat::infer_from_path, by file name or extension. */
export function formatFromPath(path: string): OutputFormatId {
  const dot = path.lastIndexOf(".");
  const ext = dot < 0 ? "" : path.slice(dot + 1).toLowerCase();
  switch (ext) {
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

/** Whether a format writes UTF-8 text or terminal escapes rather than an image file. */
export function isTextFormat(format: OutputFormatId): boolean {
  return format === "svg" || format === "kitty" || format === "braille" || format === "ascii";
}

/** output.rs encode_image: the bytes dith writes for img in format. */
export function encodeImage(img: Image, format: OutputFormatId, options: ExportOptions, env: EncodeEnvironment = {}): Uint8Array {
  switch (format) {
    case "png":
      return options.optimize ? encodeOptimizedPng(img) : encodePng(img);
    case "bmp":
      return encodeBmp(img);
    case "jpeg":
      return encodeJpeg(img, options.optimize);
    case "gif":
      return encodeGifStill(img) ?? encodeGifFallback(img, neuquantQuantizer);
    case "webp":
      return encodeWebp(img);
    case "tiff":
      return encodeTiff(img);
    case "svg":
      return utf8.encode(renderSvg(img, options.svg_shape, options.svg_skip_bg));
    case "kitty":
      return utf8.encode(renderKitty(img, { cols: options.view_cols ?? options.text_width, rows: options.view_rows, tmuxPassthrough: env.tmuxPassthrough ?? false }));
    case "braille":
      return utf8.encode(renderBraille(img, options.text_width));
    case "ascii":
      return utf8.encode(renderAscii(img, options.text_width));
    default:
      return notPorted("format:" + format);
  }
}

/** Image container formats dith decodes. */
export type ImageFormatId = "png" | "jpeg" | "gif" | "webp" | "bmp" | "tiff";

/** The container format of encoded image bytes, by magic number as image::guess_format does. */
export function sniffImageFormat(bytes: Uint8Array): ImageFormatId | null {
  const at = (i: number, ...sig: number[]) => sig.every((b, k) => bytes[i + k] === b);
  if (isPng(bytes)) return "png";
  if (at(0, 0xff, 0xd8, 0xff)) return "jpeg";
  if (at(0, 0x47, 0x49, 0x46, 0x38) && (at(4, 0x37, 0x61) || at(4, 0x39, 0x61))) return "gif";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "webp";
  if (at(0, 0x42, 0x4d)) return "bmp";
  if (at(0, 0x49, 0x49, 0x2a, 0x00) || at(0, 0x4d, 0x4d, 0x00, 0x2a)) return "tiff";
  return null;
}

/** input.rs decode_image_bytes for raster formats: the first frame as RGBA8, as image::load_from_memory decodes it. */
export function decodeImage(bytes: Uint8Array): Image {
  const format = sniffImageFormat(bytes);
  switch (format) {
    case "png":
      return decodePng(bytes);
    case "jpeg":
      return decodeJpeg(bytes);
    case "gif":
      return decodeGif(bytes);
    case "webp":
      return decodeWebp(bytes);
    case "bmp":
      return decodeBmp(bytes);
    case "tiff":
      return decodeTiff(bytes);
    case null:
      return notPorted("input:unknown");
    default:
      return notPorted("input:" + format);
  }
}
