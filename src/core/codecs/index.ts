/**
 * Encoder and decoder dispatch (output.rs encode_image, input.rs decode_image_bytes). Every codec
 * lives in its own module and loads on first use, so browser users drawing to `<canvas>` never
 * download encoders/decoders they do not call.
 */

import { notPorted } from "../errors.ts";
import type { Image, ResolvedRecipe } from "../types.ts";

const utf8 = new TextEncoder();

/** Output formats of `encode()`. */
export type OutputFormatId = "png" | "webp" | "jpeg" | "gif" | "bmp" | "tiff" | "svg";

/** Export options as a recipe holds them. */
type ExportOptions = ResolvedRecipe["export"];

/** output.rs encode_image: the bytes dith writes for img in format. */
export async function encodeImage(img: Image, format: OutputFormatId, options: ExportOptions): Promise<Uint8Array> {
  switch (format) {
    case "png":
      return options.optimize ? (await import("./png-optimize.ts")).encodeOptimizedPng(img) : (await import("./png.ts")).encodePng(img);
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
  if (bytes.length > 8 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71 && bytes[4] === 13 && bytes[5] === 10 && bytes[6] === 26 && bytes[7] === 10) return "png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return "gif";
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "webp";
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return "bmp";
  if (bytes.length >= 4 && ((bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) || (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a))) return "tiff";
  return null;
}

/**
 * input.rs decode_image_bytes for raster formats: the first frame as RGBA8, as image::load_from_memory
 * decodes it. Every decoder loads the first time an image of that format comes in.
 */
export async function decodeImage(bytes: Uint8Array): Promise<Image> {
  const format = sniffImageFormat(bytes);
  switch (format) {
    case "png":
      return (await import("./png.ts")).decodePng(bytes);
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
