/**
 * Palette resolution, per-space color tables, ordered-dither spread estimation,
 * and reference nearest-color scans (built-ins cached for zero-allocation reuse).
 */

import { BUILTIN_PALETTE_PACKED } from "../builtin-data.ts";
import { linearToOklab, linearToSrgbU8, parseHex, SRGB_TO_LINEAR, toHex } from "../color.ts";
import { DithError } from "../errors.ts";
import { cbrt } from "../math/detmath.ts";
import { asU8, f32 } from "../math/f32.ts";
import type { ColorSpace, Rgb } from "../types.ts";
import { Matcher } from "./nearest.ts";

const BUILTIN_IDS = [...Object.keys(BUILTIN_PALETTE_PACKED), "gray4", "gray8", "gray16", "rgb332", "web216"];
/** Immutable cache for built-in/computed palettes so their Oklab tables and 32^3 Matcher grids are reused. */
const BUILTIN_CACHE = new Map<string, Palette>();

function unpackHexPalette(packed: string): Rgb[] {
  const colors: Rgb[] = [];
  for (let i = 0; i < packed.length; i += 6) {
    const v = parseInt(packed.slice(i, i + 6), 16);
    colors.push({ r: (v >>> 16) & 255, g: (v >>> 8) & 255, b: v & 255 });
  }
  return colors;
}

/** PaletteError::TooFewColors. */
export function tooFewColors(count: number): DithError {
  return new DithError("PALETTE_TOO_FEW_COLORS", `palette must contain at least 2 colors (got ${count})`, "Provide at least 2 distinct colors.");
}

export class Palette {
  readonly name: string;
  readonly description: string;
  readonly colors: readonly Rgb[];
  readonly srgb: Float32Array;
  readonly linear: Float32Array;
  readonly oklab: Float32Array;
  readonly orderedSpreadLinear: Float32Array;
  readonly orderedSpreadSrgb: Float32Array;
  readonly #matchers: (Matcher | undefined)[] = [undefined, undefined, undefined];

  constructor(name: string, description: string, colors: readonly Rgb[]) {
    if (colors.length < 2) throw tooFewColors(colors.length);
    const n = colors.length;
    this.name = name;
    this.description = description;
    this.colors = colors;
    this.srgb = new Float32Array(n * 3);
    this.linear = new Float32Array(n * 3);
    this.oklab = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const { r, g, b } = colors[i];
      const o = i * 3;
      this.srgb[o] = f32(r / 255);
      this.srgb[o + 1] = f32(g / 255);
      this.srgb[o + 2] = f32(b / 255);
      this.linear[o] = SRGB_TO_LINEAR[r];
      this.linear[o + 1] = SRGB_TO_LINEAR[g];
      this.linear[o + 2] = SRGB_TO_LINEAR[b];
      linearToOklab(this.linear[o], this.linear[o + 1], this.linear[o + 2], this.oklab, o);
    }
    this.orderedSpreadLinear = channelSpread(this.linear, n);
    this.orderedSpreadSrgb = channelSpread(this.srgb, n);
  }

  get length(): number {
    return this.colors.length;
  }

  hexColors(): string[] {
    return this.colors.map(toHex);
  }

  orderedSpread(space: ColorSpace): Float32Array {
    return space === "srgb" ? this.orderedSpreadSrgb : this.orderedSpreadLinear;
  }

  workColors(space: ColorSpace): Float32Array {
    return space === "srgb" ? this.srgb : this.linear;
  }

  matcher(space: ColorSpace): Matcher {
    const slot = space === "oklab" ? 0 : space === "linear" ? 1 : 2;
    return (this.#matchers[slot] ??= new Matcher(this, space));
  }

  nearestIndexFromLinear(r: number, g: number, b: number, space: ColorSpace): number {
    if (space === "srgb") return this.nearestIndexFromSrgb(f32(linearToSrgbU8(r) / 255), f32(linearToSrgbU8(g) / 255), f32(linearToSrgbU8(b) / 255));
    const table = space === "oklab" ? this.oklab : this.linear;
    if (space === "oklab") {
      linearToOklab(r, g, b, TARGET);
      r = TARGET[0];
      g = TARGET[1];
      b = TARGET[2];
    }
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0, o = 0; o < table.length; i++, o += 3) {
      const dr = f32(r - table[o]);
      const dg = f32(g - table[o + 1]);
      const db = f32(b - table[o + 2]);
      const d = f32(f32(f32(dr * dr) + f32(dg * dg)) + f32(db * db));
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    return best;
  }

  nearestIndexFromSrgb(r: number, g: number, b: number): number {
    const table = this.srgb;
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0, o = 0; o < table.length; i++, o += 3) {
      const dr = f32(r - table[o]);
      const dg = f32(g - table[o + 1]);
      const db = f32(b - table[o + 2]);
      const d = f32(f32(f32(dr * dr) + f32(dg * dg)) + f32(db * db));
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    return best;
  }

  /** Palette::by_name: built-ins, rgb332, web216 and gray2..gray64 (case-insensitive, '_' for '-'). */
  static byName(name: string): Palette {
    const key = name.trim().toLowerCase().replaceAll("_", "-");
    const hit = BUILTIN_CACHE.get(key);
    if (hit) return hit;
    const packed = BUILTIN_PALETTE_PACKED[key];
    if (packed) {
      const pal = new Palette(key, key, unpackHexPalette(packed));
      BUILTIN_CACHE.set(key, pal);
      return pal;
    }
    if (key === "rgb332") {
      const pal = Palette.rgb332();
      BUILTIN_CACHE.set(key, pal);
      return pal;
    }
    if (key === "web216") {
      const pal = Palette.web216();
      BUILTIN_CACHE.set(key, pal);
      return pal;
    }
    const gray = /^gray\+?(\d+)$/.exec(key);
    if (gray) {
      const levels = Number(gray[1]);
      if (levels >= 2 && levels <= 64) {
        const pal = Palette.grayscale(levels);
        BUILTIN_CACHE.set(key, pal);
        return pal;
      }
    }
    throw new DithError("UNKNOWN_PALETTE", `unknown built-in palette '${name}'`, 'Use a built-in palette (palettes() lists them), grayN such as gray4, or colors: ["#111", "#eee"].', BUILTIN_IDS);
  }

  /** Palette::from_hex_list: comma, semicolon or whitespace separated hex colours. */
  static fromHexList(spec: string): Palette {
    return new Palette("custom", "Custom hex color palette", spec.split(/[,;\s]/).filter(Boolean).map(parseHex));
  }

  /** Palette::grayscale: `levels` evenly spaced grays. */
  static grayscale(levels: number): Palette {
    if (levels < 2) throw tooFewColors(levels);
    const colors: Rgb[] = [];
    for (let i = 0; i < levels; i++) {
      const v = asU8(f32(f32(f32(i / (levels - 1)) * 255) + 0.5));
      colors.push({ r: v, g: v, b: v });
    }
    return new Palette(`gray${levels}`, `${levels}-tone monochrome grayscale ramp`, colors);
  }

  /** The 8-bit 3-3-2 RGB cube. */
  static rgb332(): Palette {
    const colors: Rgb[] = [];
    for (let r = 0; r < 8; r++) for (let g = 0; g < 8; g++) for (let b = 0; b < 4; b++) colors.push({ r: Math.floor((r * 255) / 7), g: Math.floor((g * 255) / 7), b: Math.floor((b * 255) / 3) });
    return new Palette("rgb332", "8-bit 3-3-2 RGB color cube (256 colors)", colors);
  }

  /** The 6x6x6 web-safe cube. */
  static web216(): Palette {
    const steps = [0, 51, 102, 153, 204, 255];
    const colors: Rgb[] = [];
    for (const r of steps) for (const g of steps) for (const b of steps) colors.push({ r, g, b });
    return new Palette("web216", "Classic 6x6x6 web-safe palette (216 colors)", colors);
  }
}

const TARGET = new Float32Array(3);
const C_1E4 = f32(1e-4);
const C_0015 = f32(0.015);
const C_065 = f32(0.65);

/** palette.rs estimate_channel_spread. */
function channelSpread(entries: Float32Array, count: number): Float32Array {
  const n = f32(Math.max(count, 2));
  const root = Math.max(f32(cbrt(n)), 1);
  const out = new Float32Array(3);
  for (let ch = 0; ch < 3; ch++) {
    const vals = Float32Array.from({ length: count }, (_, i) => entries[i * 3 + ch]).sort();
    const range = Math.max(f32(vals[count - 1] - vals[0]), 0);
    if (range < C_1E4) continue;
    const gaps: number[] = [];
    for (let i = 1; i < count; i++) {
      const gap = f32(vals[i] - vals[i - 1]);
      if (gap > C_0015) gaps.push(gap);
    }
    const cubeStep = f32(range / root);
    if (!gaps.length) {
      out[ch] = cubeStep;
      continue;
    }
    gaps.sort((a, b) => a - b);
    out[ch] = Math.min(Math.max(gaps[gaps.length >> 1], f32(cubeStep * C_065)), range);
  }
  return out;
}
