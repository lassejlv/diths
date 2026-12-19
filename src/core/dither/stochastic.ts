/**
 * Per-pixel noise thresholds (dither.rs stochastic_dither): Jimenez's interleaved gradient noise
 * (`ign`) and seeded white noise (`random`, one SplitMix64 per row). Each pixel's sample is its
 * working value plus `t * spread * strength + bias` for a noise value `t` in [-0.5, 0.5).
 */

import { clamp, f32 } from "../math/f32.ts";
import { SplitMix64 } from "../math/splitmix.ts";
import type { Palette } from "../palette/palette.ts";
import type { Image, ResolvedRecipe } from "../types.ts";
import { newImage } from "../types.ts";
import { paletteBytes, reseedRow, seedHalves, workTable } from "./shared.ts";

const HALF = f32(0.5);
const IGN_SCALE = f32(52.982918);
const IGN_X = f32(0.06711056);
const IGN_Y = f32(0.00583715);

/** `img` holds rows `y0..` of the whole image (a band for a worker); noise and seeds follow the whole-image row. */
export function stochasticDither(img: Image, palette: Palette, opts: ResolvedRecipe["dither"], ign: boolean, y0 = 0): Image {
  const w = img.width;
  const h = img.height;
  const src = img.data;
  const out = newImage(w, h);
  const dst = out.data;
  const space = opts.color_space;
  const spread = palette.orderedSpread(space);
  const s0 = spread[0];
  const s1 = spread[1];
  const s2 = spread[2];
  const strength = clamp(opts.strength, 0, 1.5);
  const bias = clamp(opts.bias, -0.5, 0.5);
  const scale = Math.max(opts.pattern_scale, 1);
  const toWork = workTable(space);
  const rgb = paletteBytes(palette);
  const matcher = palette.matcher(space);
  const seed = BigInt.asUintN(64, BigInt(opts.seed));
  const seedOffsetX = f32(Number(seed % 1021n) + f32(opts.pattern_offset[0]));
  const seedOffsetY = f32(Number((seed / 1021n) % 1031n) + f32(opts.pattern_offset[1]));

  if (ign) {
    const ignX = new Float32Array(w);
    for (let x = 0; x < w; x++) ignX[x] = f32(IGN_X * f32(f32(Math.floor(x / scale)) + seedOffsetX));
    for (let y = 0; y < h; y++) {
      const gy = f32(f32(Math.floor((y0 + y) / scale)) + seedOffsetY);
      const ignY = f32(IGN_Y * gy);
      for (let x = 0, p = y * w * 4; x < w; x++, p += 4) {
        const alpha = src[p + 3];
        if (alpha === 0) continue;
        const inner = f32(ignX[x] + ignY);
        const v = f32(IGN_SCALE * f32(inner - Math.trunc(inner)));
        const t = f32(f32(v - Math.trunc(v)) - HALF);
        const idx = matcher.nearest(
          clamp(f32(f32(toWork[src[p]] + f32(f32(t * s0) * strength)) + bias), 0, 1),
          clamp(f32(f32(toWork[src[p + 1]] + f32(f32(t * s1) * strength)) + bias), 0, 1),
          clamp(f32(f32(toWork[src[p + 2]] + f32(f32(t * s2) * strength)) + bias), 0, 1),
        );
        const c = idx * 3;
        dst[p] = rgb[c];
        dst[p + 1] = rgb[c + 1];
        dst[p + 2] = rgb[c + 2];
        dst[p + 3] = alpha;
      }
    }
    return out;
  }

  const [seedHi, seedLo] = seedHalves(opts.seed);
  const baseHi = seedHi ^ 0x570c4a57;
  const baseLo = seedLo ^ 0x1c00beef;
  const rng = new SplitMix64(0);
  for (let y = 0; y < h; y++) {
    reseedRow(rng, baseHi, baseLo, 0xbf58476d, 0x1ce4e5b9, y0 + y);
    for (let x = 0, p = y * w * 4; x < w; x++, p += 4) {
      const alpha = src[p + 3];
      if (alpha === 0) continue;
      const t = f32(rng.nextF32() - HALF);
      const idx = matcher.nearest(
        clamp(f32(f32(toWork[src[p]] + f32(f32(t * s0) * strength)) + bias), 0, 1),
        clamp(f32(f32(toWork[src[p + 1]] + f32(f32(t * s1) * strength)) + bias), 0, 1),
        clamp(f32(f32(toWork[src[p + 2]] + f32(f32(t * s2) * strength)) + bias), 0, 1),
      );
      const c = idx * 3;
      dst[p] = rgb[c];
      dst[p + 1] = rgb[c + 1];
      dst[p + 2] = rgb[c + 2];
      dst[p + 3] = alpha;
    }
  }
  return out;
}
