/** Hard nearest-palette posterization with no dithering (dither.rs threshold_dither). */

import { clamp, f32 } from "../math/f32.ts";
import type { Palette } from "../palette/palette.ts";
import type { Image, ResolvedRecipe } from "../types.ts";
import { newImage } from "../types.ts";
import { paletteBytes, workTable } from "./shared.ts";

export function thresholdDither(img: Image, palette: Palette, opts: ResolvedRecipe["dither"]): Image {
  const src = img.data;
  const out = newImage(img.width, img.height);
  const dst = out.data;
  const bias = clamp(opts.bias, -0.5, 0.5);
  const toWork = workTable(opts.color_space);
  const rgb = paletteBytes(palette);
  const matcher = palette.matcher(opts.color_space);
  for (let p = 0; p < src.length; p += 4) {
    const alpha = src[p + 3];
    if (alpha === 0) continue;
    const idx = matcher.nearest(
      clamp(f32(toWork[src[p]] + bias), 0, 1),
      clamp(f32(toWork[src[p + 1]] + bias), 0, 1),
      clamp(f32(toWork[src[p + 2]] + bias), 0, 1),
    );
    const c = idx * 3;
    dst[p] = rgb[c];
    dst[p + 1] = rgb[c + 1];
    dst[p + 2] = rgb[c + 2];
    dst[p + 3] = alpha;
  }
  return out;
}
