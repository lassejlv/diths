/**
 * output.rs render_braille and render_ascii: dithered pixels as Unicode Braille (2x4 dots per
 * glyph) or a density-ramp ASCII text, the same characters dith v0.8.1 prints.
 */

import { SRGB_TO_LINEAR, linearToOklab } from "../color.ts";
import { f32, round } from "../math/f32.ts";
import { resizeNearest } from "../preprocess/resample.ts";
import type { Image } from "../types.ts";

const oklab = new Float32Array(3);
const lightnessCache = new Map<number, number>();

/** Rgb::lightness: Oklab L of an sRGB colour. */
function lightness(r: number, g: number, b: number): number {
  const key = (r << 16) | (g << 8) | b;
  let l = lightnessCache.get(key);
  if (l === undefined) {
    linearToOklab(SRGB_TO_LINEAR[r], SRGB_TO_LINEAR[g], SRGB_TO_LINEAR[b], oklab);
    l = oklab[0];
    if (lightnessCache.size < 65536) lightnessCache.set(key, l);
  }
  return l;
}

/** Standard Braille dot bit for (dx, dy) in a 2x4 cell. */
const DOT_BITS = [
  [0x01, 0x02, 0x04, 0x40],
  [0x08, 0x10, 0x20, 0x80],
];

/** output.rs render_braille: maxCols (default 60) Braille columns, dots lit where lightness is above the image's midpoint. */
export function renderBraille(img: Image, maxCols: number | null): string {
  const targetCols = Math.min(Math.max(maxCols ?? 60, 4), 240);
  const targetW = targetCols * 2;
  let src = img;
  if (img.width > targetW) {
    const ratio = f32(targetW / img.width);
    const targetH = Math.max(round(f32(img.height * ratio)), 4);
    src = resizeNearest(img, targetW, targetH);
  }
  const { width: w, height: h, data } = src;
  let minL = 1;
  let maxL = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] >= 128) {
      const l = lightness(data[i], data[i + 1], data[i + 2]);
      if (l < minL) minL = l;
      if (l > maxL) maxL = l;
    }
  }
  const mid = f32((minL + maxL) / 2);
  const lines: string[] = [];
  const codes = new Uint16Array(Math.ceil(w / 2));
  for (let cy = 0; cy < h; cy += 4) {
    for (let cx = 0, k = 0; cx < w; cx += 2, k++) {
      let mask = 0;
      for (let dx = 0; dx < 2; dx++) {
        for (let dy = 0; dy < 4; dy++) {
          const x = cx + dx;
          const y = cy + dy;
          if (x < w && y < h) {
            const i = (y * w + x) * 4;
            if (data[i + 3] >= 128 && lightness(data[i], data[i + 1], data[i + 2]) > mid) mask |= DOT_BITS[dx][dy];
          }
        }
      }
      codes[k] = 0x2800 + mask;
    }
    lines.push(String.fromCharCode(...codes) + "\n");
  }
  return lines.join("");
}

const RAMP = " .:-=+*#%@";

/** output.rs render_ascii: maxCols (default 80) columns at half height for the 2:1 terminal cell. */
export function renderAscii(img: Image, maxCols: number | null): string {
  const targetW = Math.min(Math.max(maxCols ?? 80, 8), 240);
  const ratio = f32(targetW / Math.max(img.width, 1));
  const targetH = Math.max(round(f32(f32(img.height * ratio) * 0.5)), 1);
  const { width: w, height: h, data } = resizeNearest(img, targetW, targetH);
  const top = f32(RAMP.length - 1);
  const lines: string[] = [];
  for (let y = 0; y < h; y++) {
    let line = "";
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (data[i + 3] < 64) {
        line += " ";
      } else {
        const l = Math.min(Math.max(lightness(data[i], data[i + 1], data[i + 2]), 0), 1);
        line += RAMP[Math.min(round(f32(l * top)), RAMP.length - 1)];
      }
    }
    lines.push(line + "\n");
  }
  return lines.join("");
}
