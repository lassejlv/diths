/**
 * Image analysis and dithering recommendations (ported from Rust inspect.rs).
 */

import { round } from "./math/f32.ts";
import { extractAdaptivePalette } from "./palette/adaptive.ts";
import type { Image } from "./types.ts";

/** One suggested dithering style for an analyzed image. */
export interface DitherRecommendation {
  style: string;
  preset: string;
  rationale: string;
  options: Record<string, unknown>;
}

/** Structured image analysis returned by `inspect()`. */
export interface ImageInspection {
  width: number;
  height: number;
  aspectRatio: number;
  hasTransparency: boolean;
  transparentPercent: number;
  isGrayscale: boolean;
  meanLuminance: number;
  dynamicRange: number;
  p5Luminance: number;
  p50Luminance: number;
  p95Luminance: number;
  dominantColors: string[];
  recommendations: DitherRecommendation[];
}

const round2 = (v: number): number => round(v * 100) / 100;
const round3 = (v: number): number => round(v * 1000) / 1000;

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

/** Analyze decoded RGBA pixels: luminance distribution, transparency, dominant palette, and preset recommendations. */
export function inspectPixels(img: Image, dominantCount = 6): ImageInspection {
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
  } catch {
    dominant = ["#000000", "#ffffff"];
  }
  return {
    width,
    height,
    aspectRatio: round3(width / Math.max(height, 1)),
    hasTransparency,
    transparentPercent: round2((transparent / Math.max(total, 1)) * 100),
    isGrayscale,
    meanLuminance,
    dynamicRange,
    p5Luminance: round3(p5),
    p50Luminance: round3(p50),
    p95Luminance: round3(p95),
    dominantColors: dominant,
    recommendations: buildRecommendations(width, height, isGrayscale, hasTransparency, dynamicRange, meanLuminance),
  };
}

function buildRecommendations(
  width: number,
  height: number,
  isGrayscale: boolean,
  hasTransparency: boolean,
  dynamicRange: number,
  meanLuminance: number,
): DitherRecommendation[] {
  const shared: Record<string, unknown> = {};
  if (Math.max(width, height) > 1200) shared.maxDim = 960;
  if (hasTransparency) shared.alphaMode = "preserve";

  const recs: DitherRecommendation[] = [
    {
      style: "Editorial Print",
      preset: "editorial-print",
      rationale:
        dynamicRange < 0.65
          ? "Low dynamic range image benefits from autoLevels and Ostromoukhov variable diffusion."
          : "Smooth tonal range pairs cleanly with Ostromoukhov diffusion on archival newsprint.",
      options: { preset: "editorial-print", ...shared, ...(dynamicRange < 0.65 ? { autoLevels: true } : {}) },
    },
    {
      style: "Crisp 1-Bit Macintosh",
      preset: "mac-classic",
      rationale: "Atkinson diffusion keeps highlights airy and preserves facial/edge structure.",
      options: { preset: "mac-classic", ...shared },
    },
  ];
  if (!isGrayscale) {
    recs.push({
      style: "Adaptive Full-Color Lo-Fi",
      preset: "lo-fi-photo",
      rationale: "Colorful source preserves its mood best with an Oklab-extracted 8-color adaptive palette.",
      options: { preset: "lo-fi-photo", ...shared },
    });
  }
  if (meanLuminance < 0.35) {
    recs.push({
      style: "Moody CRT Glow",
      preset: "crt-amber",
      rationale: "Dark-key image works naturally on a dark phosphor CRT palette.",
      options: { preset: "crt-amber", ...shared },
    });
  } else {
    recs.push({
      style: "Risograph Print",
      preset: "risograph",
      rationale: "Bright/balanced tones print boldly in soy cobalt blue on warm cream paper.",
      options: { preset: "risograph", ...shared },
    });
  }
  return recs;
}
