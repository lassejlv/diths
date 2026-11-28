/**
 * What the per-pixel dithers share: dither.rs pixel_to_work as a 256-entry table, the palette's RGB
 * bytes for output writes, and the per-row SplitMix64 seeds `seed ^ k ^ (y as u64).wrapping_mul(m)`.
 */

import { SRGB_TO_LINEAR } from "../color.ts";
import { mulHi, type SplitMix64 } from "../math/splitmix.ts";
import type { Palette } from "../palette/palette.ts";
import type { ColorSpace } from "../types.ts";

const U8_TO_UNIT = new Float32Array(256);
for (let i = 0; i < 256; i++) U8_TO_UNIT[i] = i / 255;

/** pixel_to_work for one channel: linear light for oklab and linear, `v as f32 / 255.0` for srgb. */
export function workTable(space: ColorSpace): Float32Array {
  return space === "srgb" ? U8_TO_UNIT : SRGB_TO_LINEAR;
}

/** The palette colours as consecutive r, g, b bytes. */
export function paletteBytes(palette: Palette): Uint8Array {
  const colors = palette.colors;
  const out = new Uint8Array(colors.length * 3);
  for (let i = 0; i < colors.length; i++) {
    out[i * 3] = colors[i].r;
    out[i * 3 + 1] = colors[i].g;
    out[i * 3 + 2] = colors[i].b;
  }
  return out;
}

/** The u64 recipe seed as [high, low] u32 halves. */
export function seedHalves(seed: number | bigint): [number, number] {
  const s = BigInt.asUintN(64, BigInt(seed));
  return [Number(s >> 32n), Number(s & 0xffffffffn)];
}

/** Reseed `rng` with `base ^ (y as u64).wrapping_mul(m)` for a u32 row `y`; `base` and `m` are u32 halves. */
export function reseedRow(rng: SplitMix64, baseHi: number, baseLo: number, mHi: number, mLo: number, y: number): void {
  rng.reseed(baseHi ^ (mulHi(y, mLo) + Math.imul(y, mHi)), baseLo ^ Math.imul(y, mLo));
}
