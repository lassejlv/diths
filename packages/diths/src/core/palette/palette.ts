/**
 * Port of the Palette half of crates/dith-core/src/palette.rs: resolving built-in, computed and
 * custom palettes, their per-space colour tables, the ordered-dither spread estimate and the
 * reference nearest-colour scans. Adaptive (k-means) palettes are palette/adaptive.ts.
 */

import { BUILTIN_PALETTES } from "../catalog.ts";
import { linearToOklab, linearToSrgbU8, parseHex, SRGB_TO_LINEAR, toHex } from "../color.ts";
import { DithError } from "../errors.ts";
import { cbrt } from "../math/detmath.ts";
import { asU8, f32 } from "../math/f32.ts";
import type { ColorSpace, Rgb } from "../types.ts";
import { type Matcher, ScanMatcher } from "./nearest.ts";

const BUILTIN_IDS = [...BUILTIN_PALETTES.map((p) => p.id), "gray4", "gray8", "gray16", "rgb332", "web216"];

/** PaletteError::TooFewColors. */
export function tooFewColors(count: number): DithError {
  return new DithError("PALETTE_TOO_FEW_COLORS", `palette must contain at least 2 colors (got ${count})`, "Provide at least 2 distinct colors.");
}

export class Palette {
  readonly name: string;
  readonly description: string;
  readonly colors: readonly Rgb[];
  /** Normalized sRGB [r, g, b] per entry (f32 values). */
  readonly srgb: Float32Array;
  /** Linear-light [r, g, b] per entry. */
  readonly linear: Float32Array;
  /** Oklab [L, a, b] per entry. */
  readonly oklab: Float32Array;
  /** Per-channel dither spread for ordered/stochastic algorithms, linear and sRGB. */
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
      this.srgb.set([f32(r / 255), f32(g / 255), f32(b / 255)], i * 3);
      this.linear.set([SRGB_TO_LINEAR[r], SRGB_TO_LINEAR[g], SRGB_TO_LINEAR[b]], i * 3);
      linearToOklab(this.linear[i * 3], this.linear[i * 3 + 1], this.linear[i * 3 + 2], this.oklab, i * 3);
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

  /** The dither spread for a colour space. */
  orderedSpread(space: ColorSpace): Float32Array {
    return space === "srgb" ? this.orderedSpreadSrgb : this.orderedSpreadLinear;
  }

  /** The working-space colour of entry `i`: linear light for oklab and linear, sRGB for srgb. */
  workColors(space: ColorSpace): Float32Array {
    return space === "srgb" ? this.srgb : this.linear;
  }

  /** Nearest-colour lookups for a working space, returning exactly what the reference scans return. */
  matcher(space: ColorSpace): Matcher {
    const slot = space === "oklab" ? 0 : space === "linear" ? 1 : 2;
    return (this.#matchers[slot] ??= new ScanMatcher(this, space));
  }

  /** Palette::nearest_index_from_linear. */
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

  /** Palette::nearest_index_from_srgb. */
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
    const def = BUILTIN_PALETTES.find((p) => p.id === key);
    if (def) return new Palette(def.id, def.description, def.colors.map(parseHex));
    if (key === "rgb332") return Palette.rgb332();
    if (key === "web216") return Palette.web216();
    const gray = /^gray\+?(\d+)$/.exec(key);
    if (gray) {
      const levels = Number(gray[1]);
      if (levels >= 2 && levels <= 64) return Palette.grayscale(levels);
    }
    throw new DithError("UNKNOWN_PALETTE", `unknown built-in palette '${name}'`, 'Run `dith list palettes --json`, use `grayN` (e.g. gray4), or pass --colors "#111,#eee".', BUILTIN_IDS);
  }

  /** Palette::from_hex_list: comma, semicolon or whitespace separated hex colours. */
  static fromHexList(spec: string): Palette {
    return new Palette("custom", "Custom hex color palette", spec.split(/[,;\s]/).filter(Boolean).map(parseHex));
  }

  /**
   * Palette::from_file on a file the caller has read: `text` is its contents (UTF-8, keeping any
   * BOM, as fs::read_to_string reads it) and `path` the path it came from, which names the palette
   * (its stem), picks the format (`.json`, `.gpl` or a "GIMP Palette" header, else hex lines) and
   * appears in errors. The core never reads the file system.
   */
  static fromFileText(text: string, path: string): Palette {
    const [stem, ext] = stemAndExtension(path);
    let colors: Rgb[];
    if (ext === "json") {
      colors = parseJsonPalette(text, path);
    } else if (ext === "gpl" || text.startsWith("GIMP Palette")) {
      colors = parseGplPalette(text, path);
    } else {
      colors = [];
      for (const line of text.split("\n")) {
        const cut = line.indexOf("//");
        const body = rustTrim(cut < 0 ? line : line.slice(0, cut));
        if (body === "" || body.startsWith(";")) continue;
        for (const token of body.split(COMMA_OR_WHITESPACE)) {
          if (token !== "") colors.push(parsePaletteColor(token));
        }
      }
    }
    return new Palette(stem ?? "file-palette", `Loaded from ${path}`, colors);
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

/** Rust's char::is_whitespace (Unicode White_Space), which differs from JS `\s` (U+0085, U+FEFF). */
const RUST_WHITESPACE = "\\t\\n\\v\\f\\r \\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const TRIM = new RegExp(`^[${RUST_WHITESPACE}]+|[${RUST_WHITESPACE}]+$`, "g");
const WHITESPACE = new RegExp(`[${RUST_WHITESPACE}]`);
const COMMA_OR_WHITESPACE = new RegExp(`[,${RUST_WHITESPACE}]`);
const PALETTE_FILE_HINT = "Supported palette files are .hex/.txt (hex colors), .gpl (GIMP Palette), and .json (array of hex strings).";

/** str::trim. */
function rustTrim(s: string): string {
  return s.replace(TRIM, "");
}

/** PaletteError::ParseFile. */
function parseFileError(path: string, reason: string): DithError {
  return new DithError("PALETTE_PARSE_ERROR", `could not parse palette file '${path}': ${reason}`, PALETTE_FILE_HINT);
}

/**
 * `str::parse::<Rgb>`: parseHex trims like JS, which also strips U+FEFF (a BOM) and keeps U+0085,
 * so trim like Rust first and reject a BOM left at either end the way Rust does.
 */
function parseRgb(s: string): Rgb {
  const trimmed = rustTrim(s);
  if (trimmed.startsWith("\uFEFF") || trimmed.endsWith("\uFEFF")) {
    throw new DithError("INVALID_HEX_COLOR", `invalid hex color '${trimmed}': expected #RGB, #RRGGBB, or #RRGGBBAA`, "Use hex format like #111111, #f5efe6, or shorthand #000.");
  }
  return parseHex(trimmed);
}

/** `str::parse::<Rgb>` behind `?` into PaletteError::InvalidColor. */
function parsePaletteColor(token: string): Rgb {
  try {
    return parseRgb(token);
  } catch (err) {
    if (!(err instanceof DithError)) throw err;
    throw new DithError(err.code, `failed to parse palette color: ${err.message}`, err.suggestion);
  }
}

/** Path::file_stem and Path::extension (ASCII-lowercased) of a '/'-separated path. */
function stemAndExtension(path: string): [string | undefined, string] {
  const parts = path.split("/").filter((p) => p !== "" && p !== ".");
  const name = parts[parts.length - 1];
  if (name === undefined || name === "..") return [undefined, ""];
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return [name, ""];
  return [name.slice(0, dot), name.slice(dot + 1).replace(/[A-Z]/g, (c) => c.toLowerCase())];
}

/** palette.rs parse_json_palette: a JSON array of hex strings or `{ "colors": [...] }` (serde untagged). */
function parseJsonPalette(raw: string, path: string): Rgb[] {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (err) {
    throw parseFileError(path, `invalid JSON palette: ${(err as Error).message}`);
  }
  const hexes = stringList(value) ?? (value !== null && typeof value === "object" && !Array.isArray(value) ? stringList((value as { colors?: unknown }).colors) : undefined);
  if (!hexes) throw parseFileError(path, "invalid JSON palette: data did not match any variant of untagged enum JsonPaletteFile");
  return hexes.map((hex) => {
    try {
      return parseRgb(hex);
    } catch (err) {
      throw err instanceof DithError ? parseFileError(path, err.message) : err;
    }
  });
}

function stringList(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((v) => typeof v === "string") ? value : undefined;
}

/** Rust's `u8::from_str`: an optional '+', decimal digits, at most 255; -1 when invalid. */
function parseU8(s: string): number {
  if (!/^\+?[0-9]+$/.test(s)) return -1;
  const v = Number(s);
  return v <= 255 ? v : -1;
}

/** palette.rs parse_gpl_palette: "R G B [name]" rows, skipping comments and the header lines. */
function parseGplPalette(raw: string, path: string): Rgb[] {
  const colors: Rgb[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = rustTrim(line);
    if (trimmed === "" || trimmed.startsWith("#") || trimmed.startsWith("GIMP") || trimmed.startsWith("Name:") || trimmed.startsWith("Columns:")) continue;
    const parts = trimmed.split(WHITESPACE).filter((p) => p !== "");
    if (parts.length < 3) continue;
    const r = parseU8(parts[0]);
    if (r < 0) throw parseFileError(path, `invalid red channel '${parts[0]}'`);
    const g = parseU8(parts[1]);
    if (g < 0) throw parseFileError(path, `invalid green channel '${parts[1]}'`);
    const b = parseU8(parts[2]);
    if (b < 0) throw parseFileError(path, `invalid blue channel '${parts[2]}'`);
    colors.push({ r, g, b });
  }
  if (colors.length < 2) throw parseFileError(path, "fewer than 2 RGB entries found in GPL file");
  return colors;
}
