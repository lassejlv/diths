/**
 * inspect.rs: dimensions, transparency, luminance percentiles, dominant colours and recommended
 * presets for an image. Takes the encoded bytes (for the colour type the decoder reports) or an
 * already decoded image plus that colour type.
 */

import { decodeImage, sniffImageFormat } from "./codecs/index.ts";
import { notPorted } from "./errors.ts";
import { round } from "./math/f32.ts";
import { extractAdaptivePalette } from "./palette/adaptive.ts";
import type { Image } from "./types.ts";

/** One suggested look (DitherRecommendation). */
export interface DitherRecommendation {
  style: string;
  preset: string | null;
  rationale: string;
  example_command: string;
}

/** ImageInspection: what \`dith inspect --json\` prints, field for field. */
export interface ImageInspection {
  path: string;
  width: number;
  height: number;
  aspect_ratio: number;
  color_type: string;
  has_transparency: boolean;
  transparent_percent: number;
  is_grayscale: boolean;
  mean_luminance: number;
  dynamic_range: number;
  p5_luminance: number;
  p50_luminance: number;
  p95_luminance: number;
  dominant_colors: string[];
  recommendations: DitherRecommendation[];
}

/** Keys of ImageInspection that are f64 (for printing with toJson). */
export const INSPECTION_FLOATS = { aspect_ratio: "f64", transparent_percent: "f64", mean_luminance: "f64", dynamic_range: "f64", p5_luminance: "f64", p50_luminance: "f64", p95_luminance: "f64" } as const;

function be32(b: Uint8Array, i: number): number {
  return ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
}

/** The \`DynamicImage::color()\` the image crate reports for these bytes, in its Debug form ("Rgb8", "La16", ...). */
export function decodedColorType(bytes: Uint8Array): string {
  switch (sniffImageFormat(bytes)) {
    case "png": {
      const depth = bytes[24];
      const type = bytes[25];
      let trns = false;
      for (let i = 8; i + 8 <= bytes.length; ) {
        const len = be32(bytes, i);
        const name = String.fromCharCode(bytes[i + 4], bytes[i + 5], bytes[i + 6], bytes[i + 7]);
        if (name === "IDAT" || name === "IEND") break;
        if (name === "tRNS") trns = true;
        i += 12 + len;
      }
      const wide = depth === 16 ? "16" : "8";
      if (type === 0) return (trns ? "La" : "L") + wide;
      if (type === 2) return (trns ? "Rgba" : "Rgb") + wide;
      if (type === 3) return trns ? "Rgba8" : "Rgb8";
      if (type === 4) return "La" + wide;
      return "Rgba" + wide;
    }
    case "gif":
      return "Rgba8";
    case "jpeg": {
      for (let i = 2; i + 9 < bytes.length; ) {
        if (bytes[i] !== 0xff) return notPorted("inspect:jpeg");
        const marker = bytes[i + 1];
        if ((marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)) return bytes[i + 9] === 1 ? "L8" : "Rgb8";
        i += 2 + ((bytes[i + 2] << 8) | bytes[i + 3]);
      }
      return notPorted("inspect:jpeg");
    }
    default:
      return notPorted("inspect:" + (sniffImageFormat(bytes) ?? "unknown"));
  }
}

const round2 = (v: number) => round(v * 100) / 100;
const round3 = (v: number) => round(v * 1000) / 1000;

function percentile(hist: Float64Array, total: number, frac: number): number {
  if (total === 0) return 0;
  const target = Math.ceil(total * frac);
  let acc = 0;
  for (let i = 0; i < 256; i++) {
    acc += hist[i];
    if (acc >= target) return i / 255;
  }
  return 1;
}

/** inspect_image on decoded pixels: \`path\` is only echoed (and quoted in the example commands). */
export function inspectPixels(img: Image, colorType: string, path: string, dominantCount = 6): ImageInspection {
  const { width, height, data } = img;
  const total = width * height;
  let transparent = 0;
  let opaque = 0;
  let chromaSum = 0;
  let lumaSum = 0;
  const hist = new Float64Array(256);
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a < 250) transparent++;
    if (a < 16) continue;
    opaque++;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    chromaSum += Math.max(r, g, b) - Math.min(r, g, b);
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const luma = l < 0 ? 0 : l > 255 ? 255 : l;
    lumaSum += luma / 255;
    hist[Math.round(luma)]++;
  }
  const denom = Math.max(opaque, 1);
  const meanLuminance = round3(lumaSum / denom);
  const isGrayscale = chromaSum / denom < 4;
  const hasTransparency = transparent > 0;
  const p5 = percentile(hist, opaque, 0.05);
  const p50 = percentile(hist, opaque, 0.5);
  const p95 = percentile(hist, opaque, 0.95);
  const dynamicRange = round3(Math.max(p95 - p5, 0));
  let dominant: string[];
  try {
    dominant = extractAdaptivePalette(img, Math.min(Math.max(dominantCount, 2), 16), 42).hexColors();
  } catch (err) {
    if ((err as { code?: string }).code === "NOT_PORTED") throw err;
    dominant = ["#000000", "#ffffff"];
  }
  return {
    path,
    width,
    height,
    aspect_ratio: round3(width / Math.max(height, 1)),
    color_type: colorType,
    has_transparency: hasTransparency,
    transparent_percent: round2((transparent / Math.max(total, 1)) * 100),
    is_grayscale: isGrayscale,
    mean_luminance: meanLuminance,
    dynamic_range: dynamicRange,
    p5_luminance: round3(p5),
    p50_luminance: round3(p50),
    p95_luminance: round3(p95),
    dominant_colors: dominant,
    recommendations: recommendations(path, width, height, isGrayscale, hasTransparency, dynamicRange, meanLuminance),
  };
}

/** inspect_image: decode \`bytes\` and analyze them. */
export function inspectImage(bytes: Uint8Array, path: string, dominantCount = 6): ImageInspection {
  const colorType = decodedColorType(bytes);
  return inspectPixels(decodeImage(bytes), colorType, path, dominantCount);
}

function recommendations(path: string, width: number, height: number, isGrayscale: boolean, hasTransparency: boolean, dynamicRange: number, meanLuminance: number): DitherRecommendation[] {
  const resize = Math.max(width, height) > 1200 ? " --max-dim 960" : "";
  const levels = dynamicRange < 0.65 ? " --auto-levels" : "";
  const alpha = hasTransparency ? " --alpha-mode preserve" : "";
  const recs: DitherRecommendation[] = [
    {
      style: "Editorial Print",
      preset: "editorial-print",
      rationale: dynamicRange < 0.65 ? "Low dynamic range image benefits from --auto-levels and Ostromoukhov variable diffusion." : "Smooth tonal range pairs cleanly with Ostromoukhov diffusion on archival newsprint.",
      example_command: `dith apply "${path}" -o out-editorial.png --preset editorial-print${resize}${levels}${alpha}`,
    },
    {
      style: "Crisp 1-Bit Macintosh",
      preset: "mac-classic",
      rationale: "Atkinson diffusion keeps highlights airy and preserves facial/edge structure.",
      example_command: `dith apply "${path}" -o out-mac.png --preset mac-classic${resize}${alpha}`,
    },
  ];
  if (!isGrayscale) {
    recs.push({
      style: "Adaptive Full-Color Lo-Fi",
      preset: "lo-fi-photo",
      rationale: "Colorful source preserves its mood best with an Oklab-extracted 8-color adaptive palette.",
      example_command: `dith apply "${path}" -o out-lofi.png --preset lo-fi-photo${resize}${alpha}`,
    });
  }
  if (meanLuminance < 0.35) {
    recs.push({
      style: "Moody CRT Glow",
      preset: "crt-amber",
      rationale: "Dark-key image works naturally on a dark phosphor CRT palette.",
      example_command: `dith apply "${path}" -o out-crt.png --preset crt-amber${resize}`,
    });
  } else {
    recs.push({
      style: "Risograph Print",
      preset: "risograph",
      rationale: "Bright/balanced tones print boldly in soy cobalt blue on warm cream paper.",
      example_command: `dith apply "${path}" -o out-riso.png --preset risograph${resize}${alpha}`,
    });
  }
  return recs;
}
