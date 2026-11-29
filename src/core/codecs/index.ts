/**
 * Encoder and decoder dispatch (output.rs encode_image, input.rs decode_image_bytes). Each format
 * lives in its own module. PNG, the common case, is in the main chunk; every other encoder and
 * decoder, and the PNG optimizer, is a separate chunk loaded the first time it is needed.
 */

import { notPorted } from "../errors.ts";
import type { Image, ResolvedRecipe } from "../types.ts";
import { decodePng, encodePng, isPng } from "./png.ts";

const utf8 = new TextEncoder();

/** Output formats of `encode()`. */
export type OutputFormatId = "png" | "webp" | "jpeg" | "gif" | "bmp" | "tiff" | "svg";

/** Export options as a recipe holds them. */
type ExportOptions = ResolvedRecipe["export"];

/** output.rs encode_image: the bytes dith writes for img in format. */
export async function encodeImage(img: Image, format: OutputFormatId, options: ExportOptions): Promise<Uint8Array> {
  switch (format) {
    case "png":
      return options.optimize ? (await import("./png-optimize.ts")).encodeOptimizedPng(img) : encodePng(img);
    case "bmp":
      return (await import("./bmp.ts")).encodeBmp(img);
    case "jpeg":
      return (await import("./jpeg.ts")).encodeJpeg(img, options.optimize);
    case "gif": {
      const [{ encodeGifStill, encodeGifFallback }, { neuquantQuantizer }] = await Promise.all([import("./gif.ts"), import("./neuquant.ts")]);
      return encodeGifStill(img) ?? encodeGifFallback(img, neuquantQuantizer);
    }
    case "webp":
      return (await import("./webp.ts")).encodeWebp(img);
    case "tiff":
      return (await import("./tiff.ts")).encodeTiff(img);
    case "svg":
      return utf8.encode((await import("./svg.ts")).renderSvg(img, options.svg_shape, options.svg_skip_bg));
    default:
      return notPorted("format:" + format);
  }
}

/** Image container formats dith decodes. */
type ImageFormatId = "png" | "jpeg" | "gif" | "webp" | "bmp" | "tiff";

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

/**
 * input.rs decode_image_bytes for raster formats: the first frame as RGBA8, as image::load_from_memory
 * decodes it. PNG is in the main chunk; the other decoders load the first time an image of that
 * format comes in.
 */
export async function decodeImage(bytes: Uint8Array): Promise<Image> {
  const format = sniffImageFormat(bytes);
  switch (format) {
    case "png":
      return decodePng(bytes);
    case "jpeg":
      return (await import("./jpeg-decode.ts")).decodeJpeg(bytes);
    case "gif":
      return (await import("./gif.ts")).decodeGif(bytes);
    case "webp":
      return (await import("./webp-decode.ts")).decodeWebp(bytes);
    case "bmp":
      return (await import("./bmp-decode.ts")).decodeBmp(bytes);
    case "tiff":
      return (await import("./tiff-decode.ts")).decodeTiff(bytes);
    case null:
      return notPorted("input:unknown");
    default:
      return notPorted("input:" + format);
  }
}
