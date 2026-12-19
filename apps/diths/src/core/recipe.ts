/**
 * Compact recipe resolution, JSON validation, and plain-object formatting.
 */

import { CHOICES } from "../generated.ts";
import { DEFAULT_RECIPE } from "./builtin-data.ts";
import { DithError } from "./errors.ts";
import { displayF32, f32 } from "./math/f32.ts";
import type { OverlayOptions, ResolvedRecipe, Rgb } from "./types.ts";

type Partial2<T> = { [K in keyof T]?: T[K] extends object ? Partial<T[K]> : T[K] };
type Rec = Record<string, unknown>;

const SETS: Record<string, Set<string>> = {
  algorithm: new Set<string>(CHOICES.algorithm),
  color_space: new Set<string>(CHOICES.colorSpace),
  fit: new Set<string>(CHOICES.fit),
  alpha_mode: new Set<string>(CHOICES.alphaMode),
  svg_shape: new Set<string>(CHOICES.svgShape),
  format: new Set<string>(["png", "webp", "jpeg", "gif", "bmp", "tiff", "svg", "kitty", "braille", "ascii"]),
};

const DITHER_F32 = ["strength", "bias", "noise"] as const;
const INK_F32 = ["ink_below", "paper_above", "ink_lines"] as const;
const PREP_F32 = ["brightness", "contrast", "gamma", "saturation", "sharpen", "blur"] as const;
const PREP_OPT_U32 = ["width", "height", "max_dim"] as const;
const PREP_BOOL = ["auto_levels", "grayscale", "invert"] as const;
const EXP_OPT_U32 = ["text_width", "view_cols", "view_rows"] as const;

const overlayIsOff = (o: OverlayOptions | undefined): boolean => !o || (o.layers.length === 0 && o.color == null && o.alpha === "threshold");
const isObj = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
function badJson(msg: string, cause?: unknown): never {
  throw new DithError("INVALID_RECIPE_JSON", `failed to parse JSON recipe: ${msg}`, "Pass a recipe as result.recipe gives it; recipe() shows a complete one.", undefined, cause !== undefined ? { cause } : undefined);
}
const chkEnum = (k: string, v: unknown, s: Set<string>): string => (typeof v === "string" && s.has(v) ? v : badJson(`invalid '${k}'`));
const chkNum = (k: string, v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : badJson(`expected finite number for '${k}'`));
const chkU32 = (k: string, v: unknown): number => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 0xffffffff ? v : badJson(`expected u32 for '${k}'`));
const chkU8 = (k: string, v: unknown): number => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 255 ? v : badJson(`expected u8 for '${k}'`));
const chkBool = (k: string, v: unknown): boolean => (typeof v === "boolean" ? v : badJson(`expected boolean for '${k}'`));
const chkRgb = (k: string, v: unknown): Rgb => (isObj(v) ? { r: chkU8(`${k}.r`, v.r), g: chkU8(`${k}.g`, v.g), b: chkU8(`${k}.b`, v.b) } : badJson(`expected RGB object for '${k}'`));

/** A recipe with every missing field taken from the default, and its f32 fields rounded to f32. */
export function resolveRecipe(partial: Partial2<ResolvedRecipe> = {}): ResolvedRecipe {
  const d = DEFAULT_RECIPE;
  const pal = (partial.palette as ResolvedRecipe["palette"]) ?? d.palette;
  const recipe: ResolvedRecipe = {
    preset: partial.preset ?? d.preset,
    palette: pal.mode === "colors" ? { mode: "colors", value: pal.value.map((c) => ({ r: c.r, g: c.g, b: c.b })) } : { ...pal },
    dither: {
      ...d.dither,
      ...partial.dither,
      pattern_offset: partial.dither?.pattern_offset ? [partial.dither.pattern_offset[0], partial.dither.pattern_offset[1]] : [d.dither.pattern_offset[0], d.dither.pattern_offset[1]],
    },
    preprocess: {
      ...d.preprocess,
      ...partial.preprocess,
      background: partial.preprocess?.background ? { ...partial.preprocess.background } : { ...d.preprocess.background },
    },
    export: { ...d.export, ...partial.export },
  };
  const ov = partial.overlay as Partial<OverlayOptions> | undefined;
  if (ov != null) {
    const full: OverlayOptions = { layers: ov.layers ? [...ov.layers] : [], color: ov.color ? { ...ov.color } : null, alpha: ov.alpha ?? "threshold" };
    if (!overlayIsOff(full)) recipe.overlay = full;
  }
  const dr = recipe.dither as unknown as Rec;
  for (const k of DITHER_F32) dr[k] = f32(dr[k] as number);
  for (const k of INK_F32) {
    if (dr[k] != null) dr[k] = f32(dr[k] as number);
    else delete dr[k];
  }
  const pr = recipe.preprocess as unknown as Rec;
  for (const k of PREP_F32) pr[k] = f32(pr[k] as number);
  if (pr.scale != null) pr.scale = f32(pr.scale as number);
  return recipe;
}

export function cloneRecipe(recipe: ResolvedRecipe): ResolvedRecipe {
  return resolveRecipe(recipe);
}

export function stripPhotoPrep(recipe: ResolvedRecipe): void {
  recipe.preprocess.auto_levels = false;
  recipe.preprocess.contrast = 0;
  recipe.preprocess.sharpen = 0;
}

/** Validate a plain recipe object and return a normalized `ResolvedRecipe`. */
export function validateAndResolveRecipe(raw: unknown): ResolvedRecipe {
  if (!isObj(raw)) badJson("expected a JSON object");
  const base = DEFAULT_RECIPE;
  if (raw.preset !== undefined && raw.preset !== null && typeof raw.preset !== "string") badJson("expected string or null for 'preset'");

  let palette = base.palette;
  if (raw.palette !== undefined) {
    if (!isObj(raw.palette)) badJson("expected object for 'palette'");
    const { mode, value } = raw.palette;
    if (mode === "builtin" || mode === "file") {
      if (typeof value !== "string") badJson("expected string for 'palette.value'");
      palette = { mode, value };
    } else if (mode === "colors") {
      if (!Array.isArray(value)) badJson("expected array for 'palette.value'");
      palette = { mode: "colors", value: value.map((c, i) => chkRgb(`palette.value[${i}]`, c)) };
    } else if (mode === "adaptive") {
      palette = { mode: "adaptive", value: chkU32("palette.value", value) };
    } else badJson(`unknown palette mode '${String(mode)}'`);
  }

  const di = raw.dither !== undefined ? (isObj(raw.dither) ? raw.dither : badJson("expected object for 'dither'")) : {};
  const d: Rec = { ...base.dither, pattern_offset: [...base.dither.pattern_offset] };
  if (di.algorithm !== undefined) d.algorithm = chkEnum("dither.algorithm", di.algorithm, SETS.algorithm);
  if (di.color_space !== undefined) d.color_space = chkEnum("dither.color_space", di.color_space, SETS.color_space);
  if (di.serpentine !== undefined) d.serpentine = chkBool("dither.serpentine", di.serpentine);
  if (di.pattern_scale !== undefined) d.pattern_scale = chkU32("dither.pattern_scale", di.pattern_scale);
  if (di.pattern_offset !== undefined) {
    if (!Array.isArray(di.pattern_offset) || di.pattern_offset.length !== 2) badJson("expected [u32, u32] for 'dither.pattern_offset'");
    d.pattern_offset = [chkU32("dither.pattern_offset[0]", di.pattern_offset[0]), chkU32("dither.pattern_offset[1]", di.pattern_offset[1])];
  }
  if (di.seed !== undefined) {
    if (typeof di.seed !== "number" || !Number.isInteger(di.seed) || di.seed < 0) badJson("expected non-negative integer for 'dither.seed'");
    d.seed = di.seed;
  }
  for (const k of DITHER_F32) if (di[k] !== undefined) d[k] = f32(chkNum(`dither.${k}`, di[k]));
  for (const k of INK_F32) if (di[k] != null) d[k] = f32(chkNum(`dither.${k}`, di[k]));

  const pi = raw.preprocess !== undefined ? (isObj(raw.preprocess) ? raw.preprocess : badJson("expected object for 'preprocess'")) : {};
  const p: Rec = { ...base.preprocess, background: { ...base.preprocess.background } };
  for (const k of PREP_OPT_U32) p[k] = pi[k] != null ? chkU32(`preprocess.${k}`, pi[k]) : null;
  p.scale = pi.scale != null ? f32(chkNum("preprocess.scale", pi.scale)) : null;
  if (pi.fit !== undefined) p.fit = chkEnum("preprocess.fit", pi.fit, SETS.fit);
  if (pi.pixel_size !== undefined) p.pixel_size = chkU32("preprocess.pixel_size", pi.pixel_size);
  for (const k of PREP_F32) if (pi[k] !== undefined) p[k] = f32(chkNum(`preprocess.${k}`, pi[k]));
  for (const k of PREP_BOOL) if (pi[k] !== undefined) p[k] = chkBool(`preprocess.${k}`, pi[k]);
  if (pi.alpha_mode !== undefined) p.alpha_mode = chkEnum("preprocess.alpha_mode", pi.alpha_mode, SETS.alpha_mode);
  if (pi.background !== undefined) p.background = chkRgb("preprocess.background", pi.background);

  const ei = raw.export !== undefined ? (isObj(raw.export) ? raw.export : badJson("expected object for 'export'")) : {};
  const e: Rec = { ...base.export };
  e.format = ei.format != null ? chkEnum("export.format", ei.format, SETS.format) : null;
  if (ei.svg_shape !== undefined) e.svg_shape = chkEnum("export.svg_shape", ei.svg_shape, SETS.svg_shape);
  if (ei.svg_skip_bg !== undefined) e.svg_skip_bg = chkBool("export.svg_skip_bg", ei.svg_skip_bg);
  if (ei.optimize !== undefined) e.optimize = chkBool("export.optimize", ei.optimize);
  for (const k of EXP_OPT_U32) e[k] = ei[k] != null ? chkU32(`export.${k}`, ei[k]) : null;

  const out: ResolvedRecipe = {
    preset: (raw.preset as string | null | undefined) ?? null,
    palette,
    dither: d as unknown as ResolvedRecipe["dither"],
    preprocess: p as unknown as ResolvedRecipe["preprocess"],
    export: e as unknown as ResolvedRecipe["export"],
  };
  if (raw.overlay !== undefined) {
    if (!isObj(raw.overlay)) badJson("expected object for 'overlay'");
    const layers = raw.overlay.layers !== undefined ? (Array.isArray(raw.overlay.layers) && raw.overlay.layers.every((s) => typeof s === "string") ? [...raw.overlay.layers] : badJson("expected string[] for 'overlay.layers'")) : [];
    const color = raw.overlay.color != null ? chkRgb("overlay.color", raw.overlay.color) : null;
    const alpha = raw.overlay.alpha !== undefined ? (raw.overlay.alpha === "threshold" || raw.overlay.alpha === "dither" ? raw.overlay.alpha : badJson("invalid overlay.alpha")) : "threshold";
    const ov: OverlayOptions = { layers, color, alpha };
    if (!overlayIsOff(ov)) out.overlay = ov;
  }
  return out;
}

export function parseRecipeJson(text: string | Uint8Array): ResolvedRecipe {
  const str = typeof text === "string" ? text : new TextDecoder().decode(text);
  let parsed: unknown;
  try {
    parsed = JSON.parse(str);
  } catch (err) {
    badJson((err as Error).message, err);
  }
  return validateAndResolveRecipe(parsed);
}

const cleanF32 = (v: number): number => Number(displayF32(v));

export function recipeToPlain(recipe: ResolvedRecipe): Rec {
  const d = { ...recipe.dither, pattern_offset: [...recipe.dither.pattern_offset] } as Rec;
  for (const k of DITHER_F32) d[k] = cleanF32(d[k] as number);
  for (const k of INK_F32) {
    if (d[k] != null) d[k] = cleanF32(d[k] as number);
    else delete d[k];
  }
  const p = { ...recipe.preprocess, background: { ...recipe.preprocess.background } } as Rec;
  for (const k of PREP_F32) p[k] = cleanF32(p[k] as number);
  if (p.scale != null) p.scale = cleanF32(p.scale as number);

  const out: Rec = {
    preset: recipe.preset,
    palette: recipe.palette.mode === "colors" ? { mode: "colors", value: recipe.palette.value.map((c) => ({ ...c })) } : { ...recipe.palette },
    dither: d,
    preprocess: p,
    export: { ...recipe.export },
  };
  const o = recipe.overlay;
  if (!overlayIsOff(o)) {
    const ov: Rec = { alpha: o!.alpha };
    if (o!.layers.length) ov.layers = [...o!.layers];
    if (o!.color != null) ov.color = { ...o!.color };
    out.overlay = ov;
  }
  return out;
}
