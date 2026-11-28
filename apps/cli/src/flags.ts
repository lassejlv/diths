/**
 * The shared recipe flags (cli.rs DitherFlags and OverlayFlags) as the core's RecipeOptions, and
 * `resolve_recipe_for`: `--recipe` file or stdin, then `--preset` (saved or built-in), then every
 * explicit flag, validated. Overlay layer files must exist (OverlayFlags::apply).
 */

import { readFileSync } from "node:fs";
import { DithError, resolveRecipeOptions, type RecipeOptions, type ResolvedRecipe } from "diths/core";
import type { Matches } from "./args/parse.ts";
import { ioMessage, readStdin } from "./io.ts";
import { checkAsset } from "./shared.ts";
import { presetFiles } from "./store.ts";

const RECIPE_SUGGESTION = "Run `dith capabilities` to inspect valid parameter names and value ranges.";

/** The value of every flag that was passed, keyed like RecipeOptions. */
export function recipeOptions(m: Matches): RecipeOptions {
  const o: Record<string, unknown> = {};
  const take = (key: keyof RecipeOptions, id: string) => {
    if (m.has(id)) o[key] = m.get(id);
  };
  take("preset", "preset");
  take("algorithm", "algorithm");
  take("palette", "palette");
  take("colors", "colors");
  take("paletteFile", "palette_file");
  take("autoPalette", "auto_palette");
  take("colorSpace", "color_space");
  take("strength", "strength");
  if (m.flag("serpentine")) o.serpentine = true;
  else if (m.flag("no_serpentine")) o.serpentine = false;
  take("bias", "bias");
  take("noise", "noise");
  take("patternScale", "pattern_scale");
  take("seed", "seed");
  take("inkBelow", "ink_below");
  take("paperAbove", "paper_above");
  take("inkLines", "ink_lines");
  take("pixelSize", "pixel_size");
  take("width", "width");
  take("height", "height");
  take("maxDim", "max_dim");
  take("scale", "scale");
  take("fit", "fit");
  take("brightness", "brightness");
  take("contrast", "contrast");
  take("gamma", "gamma");
  take("saturation", "saturation");
  take("sharpen", "sharpen");
  take("blur", "blur");
  if (m.flag("auto_levels")) o.autoLevels = true;
  else if (m.flag("no_auto_levels")) o.autoLevels = false;
  if (m.flag("grayscale")) o.grayscale = true;
  else if (m.flag("no_grayscale")) o.grayscale = false;
  if (m.flag("invert")) o.invert = true;
  take("alphaMode", "alpha_mode");
  take("background", "background");
  take("format", "format");
  take("svgShape", "svg_shape");
  if (m.flag("svg_skip_bg")) o.svgSkipBg = true;
  take("textWidth", "text_width");
  take("viewCols", "view_cols");
  take("viewRows", "view_rows");
  if (m.flag("optimize")) o.optimize = true;
  if (m.has("overlays")) o.overlay = m.all<string>("overlays");
  take("overlayColor", "overlay_color");
  take("overlayAlpha", "overlay_alpha");
  return o as RecipeOptions;
}

/** `--recipe <PATH|->` as JSON text, read the way DitherFlags::resolve_recipe_for reads it. */
function recipeText(path: string, allowStdin: boolean): string {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  if (path === "-") {
    if (!allowStdin)
      throw new DithError(
        "INVALID_ARGUMENT",
        "invalid argument 'recipe': cannot read both image input and --recipe from stdin ('-')",
        RECIPE_SUGGESTION,
      );
    try {
      return decoder.decode(readStdin());
    } catch (err) {
      throw new DithError(
        "INVALID_RECIPE_JSON",
        "failed to parse JSON recipe: " + (err instanceof TypeError ? "stream did not contain valid UTF-8" : ioMessage(err)),
        RECIPE_SUGGESTION,
      );
    }
  }
  try {
    return decoder.decode(readFileSync(path));
  } catch (err) {
    const reason = err instanceof TypeError ? "stream did not contain valid UTF-8" : ioMessage(err);
    throw new DithError("INVALID_RECIPE_JSON", `failed to parse JSON recipe: reading '${path}': ${reason}`, RECIPE_SUGGESTION);
  }
}

export interface ResolveFlags {
  /** `--recipe -` may read stdin (false when the image itself comes from stdin). */
  allowStdinRecipe: boolean;
  /** A procedural source: a preset's photo preparation is dropped. */
  procedural?: boolean;
  /** The command has OverlayFlags (apply, generate, animate), so every overlay layer is checked up front. Default true. */
  overlays?: boolean;
}

/** resolve_recipe_for plus OverlayFlags::apply (unless `overlays: false`): the validated recipe the flags describe. */
export function resolveFlags(m: Matches, ctx: ResolveFlags): ResolvedRecipe {
  const o = recipeOptions(m);
  const path = m.get<string>("recipe");
  if (path !== undefined) o.recipe = recipeText(path, ctx.allowStdinRecipe);
  const recipe = resolveRecipeOptions(o, { procedural: ctx.procedural, presets: o.preset !== undefined ? presetFiles() : [] });
  if (ctx.overlays !== false) for (const layer of recipe.overlay?.layers ?? []) checkAsset("overlay", layer);
  return recipe;
}
