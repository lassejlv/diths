/**
 * compare.rs and the \`dith compare\` command without the file system: labeled contact sheets with
 * the built-in 5x7 pixel font, and the variants (presets, algorithms, palettes or the default
 * showcase) they show.
 */

import { ALGORITHMS } from "./catalog.ts";
import { invalid } from "./errors.ts";
import { applyInkOptions, resolveRecipeOptions, type RecipeOptions, type ResolveOptions } from "./flags.ts";
import { defaultGenerateOptions, generatePattern, PATTERNS, type Pattern } from "./generate/index.ts";
import { asU8, f32 } from "./math/f32.ts";
import { Palette } from "./palette/palette.ts";
import { runPipeline, type PipelineOutput } from "./pipeline.ts";
import { planDimensions } from "./preprocess/index.ts";
import { resizeLanczos3 } from "./preprocess/resample.ts";
import { presetRecipe } from "./preset.ts";
import { cloneRecipe, stripPhotoPrep } from "./recipe.ts";
import type { Algorithm, Image, ResolvedRecipe } from "./types.ts";

/** One labeled tile of a contact sheet. */
export interface CompareTile {
  label: string;
  image: Image;
}

/** 5x7 glyphs, bits 4..0 left to right; anything else is blank. */
const GLYPHS: Record<string, readonly number[]> = {
  A: [0x0e, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  B: [0x1e, 0x11, 0x11, 0x1e, 0x11, 0x11, 0x1e],
  C: [0x0e, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0e],
  D: [0x1e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x1e],
  E: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x1f],
  F: [0x1f, 0x10, 0x10, 0x1e, 0x10, 0x10, 0x10],
  G: [0x0e, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0f],
  H: [0x11, 0x11, 0x11, 0x1f, 0x11, 0x11, 0x11],
  I: [0x0e, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0e],
  J: [0x07, 0x02, 0x02, 0x02, 0x12, 0x12, 0x0c],
  K: [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
  L: [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1f],
  M: [0x11, 0x1b, 0x15, 0x15, 0x11, 0x11, 0x11],
  N: [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
  O: [0x0e, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  P: [0x1e, 0x11, 0x11, 0x1e, 0x10, 0x10, 0x10],
  Q: [0x0e, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0d],
  R: [0x1e, 0x11, 0x11, 0x1e, 0x14, 0x12, 0x11],
  S: [0x0f, 0x10, 0x10, 0x0e, 0x01, 0x01, 0x1e],
  T: [0x1f, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
  U: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0e],
  V: [0x11, 0x11, 0x11, 0x11, 0x11, 0x0a, 0x04],
  W: [0x11, 0x11, 0x11, 0x15, 0x15, 0x1b, 0x11],
  X: [0x11, 0x11, 0x0a, 0x04, 0x0a, 0x11, 0x11],
  Y: [0x11, 0x11, 0x0a, 0x04, 0x04, 0x04, 0x04],
  Z: [0x1f, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1f],
  "0": [0x0e, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0e],
  "1": [0x04, 0x0c, 0x04, 0x04, 0x04, 0x04, 0x0e],
  "2": [0x0e, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1f],
  "3": [0x1e, 0x01, 0x01, 0x0e, 0x01, 0x01, 0x1e],
  "4": [0x02, 0x06, 0x0a, 0x12, 0x1f, 0x02, 0x02],
  "5": [0x1f, 0x10, 0x1e, 0x01, 0x01, 0x11, 0x0e],
  "6": [0x06, 0x08, 0x10, 0x1e, 0x11, 0x11, 0x0e],
  "7": [0x1f, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
  "8": [0x0e, 0x11, 0x11, 0x0e, 0x11, 0x11, 0x0e],
  "9": [0x0e, 0x11, 0x11, 0x0f, 0x01, 0x02, 0x0c],
  "-": [0x00, 0x00, 0x00, 0x1f, 0x00, 0x00, 0x00],
  _: [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1f],
  ".": [0x00, 0x00, 0x00, 0x00, 0x00, 0x0c, 0x0c],
  ":": [0x00, 0x0c, 0x0c, 0x00, 0x0c, 0x0c, 0x00],
  "/": [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
  "#": [0x0a, 0x0a, 0x1f, 0x0a, 0x1f, 0x0a, 0x0a],
  "+": [0x00, 0x04, 0x04, 0x1f, 0x04, 0x04, 0x00],
};

const C_255 = f32(255);

function fill(px: Uint32Array, w: number, h: number, x: number, y: number, color: number): void {
  if (x < w && y < h) px[y * w + x] = color;
}

function packed(r: number, g: number, b: number): number {
  return (r | (g << 8) | (b << 16) | (255 << 24)) >>> 0;
}

/** compose_contact_sheet: tiles in a grid on a dark or light ground, each framed and labeled underneath. */
export function composeContactSheet(tiles: readonly CompareTile[], columns: number | null, dark: boolean): Image {
  if (!tiles.length) return { width: 1, height: 1, data: new Uint8Array([0, 0, 0, 255]) };
  const count = tiles.length;
  const cols = Math.min(Math.max(columns ?? Math.ceil(f32(Math.sqrt(count))), 1), count);
  const rows = Math.ceil(count / cols);
  let tileW = 1;
  let tileH = 1;
  for (const t of tiles) {
    tileW = Math.max(tileW, t.image.width);
    tileH = Math.max(tileH, t.image.height);
  }
  const padding = 16;
  const labelH = 28;
  const cellW = tileW + padding;
  const cellH = tileH + labelH + padding;
  const w = cols * cellW + padding;
  const h = rows * cellH + padding;
  const [bg, frame, text] = dark ? [packed(0x11, 0x12, 0x15), packed(0x28, 0x2b, 0x32), packed(0xe8, 0xea, 0xef)] : [packed(0xf5, 0xf3, 0xee), packed(0xd8, 0xd3, 0xc8), packed(0x1b, 0x19, 0x17)];
  const data = new Uint8Array(w * h * 4);
  const px = new Uint32Array(data.buffer);
  px.fill(bg);
  tiles.forEach((tile, idx) => {
    const ox = padding + (idx % cols) * cellW;
    const oy = padding + Math.floor(idx / cols) * cellH;
    const { width: tw, height: th, data: src } = tile.image;
    // 1px hairline border.
    const bx = Math.max(ox - 1, 0);
    const by = Math.max(oy - 1, 0);
    const bw = tw + 2;
    const bh = th + 2;
    for (let dx = 0; dx < bw; dx++) {
      fill(px, w, h, bx + dx, by, frame);
      fill(px, w, h, bx + dx, by + bh - 1, frame);
    }
    for (let dy = 0; dy < bh; dy++) {
      fill(px, w, h, bx, by + dy, frame);
      fill(px, w, h, bx + bw - 1, by + dy, frame);
    }
    for (let ty = 0; ty < th; ty++) {
      const sy = oy + ty;
      if (sy >= h) break;
      for (let tx = 0; tx < tw; tx++) {
        const sx = ox + tx;
        if (sx >= w) break;
        const s = (ty * tw + tx) * 4;
        const a = src[s + 3];
        const d = (sy * w + sx) * 4;
        if (a === 255) {
          data[d] = src[s];
          data[d + 1] = src[s + 1];
          data[d + 2] = src[s + 2];
          data[d + 3] = 255;
        } else if (a > 0) {
          const af = f32(a / C_255);
          const inv = f32(1 - af);
          data[d] = asU8(f32(f32(src[s] * af) + f32(data[d] * inv)));
          data[d + 1] = asU8(f32(f32(src[s + 1] * af) + f32(data[d + 1] * inv)));
          data[d + 2] = asU8(f32(f32(src[s + 2] * af) + f32(data[d + 2] * inv)));
        }
      }
    }
    drawText(px, w, h, ox, oy + tileH + 7, tile.label, text, 2, tileW);
  });
  return { width: w, height: h, data };
}

function drawText(px: Uint32Array, w: number, h: number, startX: number, startY: number, text: string, color: number, scale: number, maxWidth: number): void {
  let cursor = startX;
  for (const ch of text) {
    if (cursor + 5 * scale > startX + maxWidth) break;
    const glyph = GLYPHS[ch.length === 1 && ch >= "a" && ch <= "z" ? ch.toUpperCase() : ch];
    if (glyph) {
      for (let row = 0; row < 7; row++) {
        for (let col = 0; col < 5; col++) {
          if (!(glyph[row] & (1 << (4 - col)))) continue;
          for (let sy = 0; sy < scale; sy++) for (let sx = 0; sx < scale; sx++) fill(px, w, h, cursor + col * scale + sx, startY + row * scale + sy, color);
        }
      }
    }
    cursor += 6 * scale;
  }
}

// ---- the compare command ----

/** \`dith compare\` flags: the recipe flags plus the variant axes and sheet layout. */
export interface CompareOptions extends RecipeOptions {
  pattern?: string;
  algorithms?: string | readonly string[];
  presets?: string | readonly string[];
  palettes?: string | readonly string[];
  columns?: number;
  tileMaxDim?: number;
  light?: boolean;
}

/** A variant to render: its label and recipe. */
export interface CompareVariant {
  label: string;
  recipe: ResolvedRecipe;
}

const list = (v: string | readonly string[] | undefined): string[] => (v === undefined ? [] : typeof v === "string" ? v.split(",") : [...v]);

const SHOWCASE: readonly Algorithm[] = ["floyd-steinberg", "atkinson", "ostromoukhov", "bayer4", "halftone", "blue-noise"];

/** handle_compare up to rendering: the base recipe and every variant (build_compare_variants). \`hasInput\` is false for a pattern source. */
export function resolveCompare(o: CompareOptions, hasInput: boolean, ctx: ResolveOptions = {}): { base: ResolvedRecipe; variants: CompareVariant[]; procedural: boolean } {
  if (o.pattern !== undefined && !(PATTERNS as readonly string[]).includes(o.pattern)) throw invalid("pattern", `'${o.pattern}' is not one of the choices`, PATTERNS);
  const procedural = !hasInput && o.pattern !== undefined;
  const base = resolveRecipeOptions(o, { ...ctx, procedural });
  const presets = list(o.presets);
  const algorithms = list(o.algorithms);
  const palettes = list(o.palettes);
  let variants: CompareVariant[];
  if (presets.length) {
    variants = presets.map((name) => {
      const recipe = presetRecipe(name, ctx.presets);
      if (procedural) stripPhotoPrep(recipe);
      recipe.export.optimize ||= base.export.optimize;
      applyInkOptions(recipe, o);
      return { label: recipe.preset ?? name, recipe };
    });
  } else if (algorithms.length) {
    const ids = ALGORITHMS.map((a) => a.id);
    variants = algorithms.map((algorithm) => {
      if (!ids.includes(algorithm)) throw invalid("algorithms", `'${algorithm}' is not one of the choices`, ids);
      const recipe = cloneRecipe(base);
      recipe.dither.algorithm = algorithm as Algorithm;
      return { label: algorithm, recipe };
    });
  } else if (palettes.length) {
    variants = palettes.map((name) => {
      Palette.byName(name);
      const recipe = cloneRecipe(base);
      recipe.palette = { mode: "builtin", value: name };
      return { label: name, recipe };
    });
  } else {
    variants = SHOWCASE.map((algorithm) => {
      const recipe = cloneRecipe(base);
      recipe.dither.algorithm = algorithm;
      return { label: algorithm, recipe };
    });
  }
  return { base, variants, procedural };
}

/** The source a compare renders without an input image: the pattern (sphere by default) at max(tile, 240) square. */
export function compareSource(o: CompareOptions, base: ResolvedRecipe): Image {
  const side = Math.max(o.tileMaxDim ?? 360, 240);
  return generatePattern({ ...defaultGenerateOptions(), pattern: (o.pattern ?? "sphere") as Pattern, width: side, height: side, seed: base.dither.seed });
}

/** Render every variant on \`src\` (each capped at the tile size unless it sets its own size). */
export function renderCompare(src: Image, variants: readonly CompareVariant[], tileMaxDim = 360): (CompareVariant & { output: PipelineOutput })[] {
  const sized = variants.map((v) => {
    const recipe = cloneRecipe(v.recipe);
    const p = recipe.preprocess;
    if (p.max_dim == null && p.width == null && p.height == null) p.max_dim = Math.max(tileMaxDim, 32);
    return { ...v, recipe };
  });
  // Resize the source once per tile size; prepare() keeps an image already at its planned size, so the output is the same.
  const tileSize = (r: ResolvedRecipe): [number, number] | null => {
    const p = r.preprocess;
    const [w, h] = planDimensions(src.width, src.height, p);
    const cover = p.width != null && p.height != null && p.fit === "cover";
    if (cover || (w === src.width && h === src.height)) return null;
    const [w2, h2] = planDimensions(w, h, p);
    return w2 === w && h2 === h ? [w, h] : null;
  };
  const sources = new Map<string, Image>();
  return sized.map((v) => {
    const size = tileSize(v.recipe);
    let source = src;
    if (size) {
      const key = size.join("x");
      if (!sources.has(key)) sources.set(key, resizeLanczos3(src, size[0], size[1]));
      source = sources.get(key)!;
    }
    return { ...v, output: runPipeline(source, v.recipe) };
  });
}

/** The file name a variant gets in --out-dir: non-alphanumerics (except '-') become '_'. */
export function variantFileName(label: string, format: string): string {
  return label.replace(/[^A-Za-z0-9-]/gu, "_") + "." + format;
}
