/** `dith capabilities` (crates/dith-cli/src/commands/capabilities.rs): the self-describing JSON manifest. */

import {
  ALGORITHMS,
  DEFAULT_RECIPE,
  GENERATORS,
  listPresets,
  OUTPUT_FORMATS,
  PALETTE_CATALOG,
  PARAMETER_RANGES,
  presetSummaryRecord,
  RECIPE_FLOATS,
  recipeRecord,
  toJson,
} from "diths/core";
import { writeOut } from "../io.ts";
import { DITH } from "../spec.ts";
import { presetFiles } from "../store.ts";

const AGENT_WORKFLOW_TIPS = [
  "Pass --json on any command for stable, machine-parseable output and structured errors.",
  "Run `dith inspect <image> --json` first to measure dynamic range, transparency, dominant colors, and get ready-to-run preset recommendations.",
  "Use `dith compare <input> -o sheet.png --presets mac-classic,editorial-print,risograph,film-stipple` to visually compare multiple aesthetics in one grid.",
  "Use `dith generate sphere -o orb.png --preset editorial-print` to craft procedural dither artwork from scratch with zero input files.",
  "Use `dith animate sphere -o orb.gif --preset risograph --frames 24 --fps 16` (or `dith animate photo.png -o boil.gif --temporal boil`) to build seamless animated dithers, or `--view` for live fullscreen terminal playback.",
  "Use `--emit-recipe` and `--recipe <file|->` to save, mutate, and replay exact JSON dithering pipelines.",
  "Save reusable project-local (`.dith/presets/`) or user-global presets with `dith preset save <name> ...` or `--save-preset <name>` on apply/generate.",
  "Use `--dry-run --json` to validate arguments and preview planned dimensions without writing files.",
  "Draw custom characters and icons from hand-written SVGs: `dith generate inflate --shape body.svg --blend 24 --ground-shadow --overlay face.svg -o icon.png` (inflated, lit body plus exact ink line work). Any input image may be an .svg.",
  "Animate a blink without flicker: `dith animate inflate --shape body.svg --cycles 0 --overlay-frames open.svg,shut.svg --timings times.json --temporal locked-diff -o blink.gif`, then prove it with `dith diff --frames blink.gif --loop --json`.",
  "Use `--format svg --svg-shape circle --svg-skip-bg` for crisp transparent-ready web SVGs, or `dith preview` / `--view` for fullscreen Kitty graphics previews (pass `--inline` to print in scrollback instead).",
];

const COMMANDS = [
  {
    name: "apply",
    summary: "Dither an input image (or '-' stdin) with a preset, algorithm, custom/adaptive palette, and tonal controls.",
    example: "dith apply photo.png -o out.png --preset editorial-print --max-dim 960 --json",
  },
  {
    name: "generate",
    summary:
      "Procedurally generate gradients, 3D spheres, aurora meshes, waves, fBm noise, or an inflated custom --shape and dither in one step, with optional exact ink --overlay layers.",
    example: "dith generate sphere -o sphere.png --preset risograph --width 800 --height 600 --json",
  },
  {
    name: "animate",
    summary:
      "Create animated dithers (GIF, APNG, spritesheet, PNG frames, or live fullscreen --view) from procedural loops, GIFs, sequences (with per-frame times like frame.png:4200ms), or boiled photos, with per-frame overlays and flicker-free --temporal locked-diff.",
    example: "dith animate sphere -o orb.gif --preset risograph --frames 24 --fps 16 --temporal locked --json",
  },
  {
    name: "preview",
    summary:
      "Open a fullscreen terminal preview (default on TTY, or --inline) via Kitty graphics protocol, Braille, or ASCII without writing a file.",
    example: "dith preview photo.png --preset risograph",
  },
  {
    name: "preset",
    summary: "Save, list, inspect, or delete persistent local presets in .dith/presets/ (project) or ~/.config/dith/presets/ (user).",
    example: 'dith preset save brand-hero --algorithm blue-noise --colors "#0f172a,#2563eb,#f5efe6" --json',
  },
  {
    name: "compare",
    summary: "Render a labeled contact sheet (to -o, --out-dir, or fullscreen with --view) comparing algorithms, presets, or palettes.",
    example: "dith compare photo.png -o sheet.png --algorithms atkinson,ostromoukhov,bayer4,blue-noise --json",
  },
  {
    name: "batch",
    summary: "Dither many images in parallel into an output directory with structured per-file reporting.",
    example: "dith batch img1.png img2.png --out-dir ./dithered --preset mac-classic --json",
  },
  {
    name: "diff",
    summary:
      "Count, box and highlight the pixels that differ between two images, or between consecutive frames of an animation (--frames), to prove an edit or animation only touches what it should.",
    example: "dith diff --frames blink.gif --json",
  },
  {
    name: "inspect",
    summary: "Analyze dimensions, luminance percentiles, transparency, dominant hex colors, and recommended dithering commands.",
    example: "dith inspect photo.png --json",
  },
  {
    name: "list",
    summary: "List available algorithms, palettes, presets (including saved local presets), generators, or formats.",
    example: "dith list palettes --tag risograph --json",
  },
  {
    name: "update",
    summary: "Update dith from GitHub Releases (macOS ARM & Linux x86_64) and silently refresh agent skills.",
    example: "dith update --check --json",
  },
  {
    name: "capabilities",
    summary: "Emit this complete JSON discovery manifest of all commands, options, ranges, presets, and palettes.",
    example: "dith capabilities",
  },
];

const COLOR_SPACES = [
  { id: "oklab", description: "Linear-light diffusion with perceptual Oklab palette matching (most accurate tones)" },
  { id: "linear", description: "Physically linear RGB diffusion and Euclidean distance" },
  { id: "srgb", description: "Classic gamma-encoded sRGB arithmetic (authentic retro behavior)" },
];

/** build_capabilities: the manifest, with saved local presets listed like list_all_presets. */
export function capabilitiesJson(): string {
  return toJson(
    {
      tool: "dith",
      version: DITH.version,
      description:
        "Agent-friendly dithering toolkit CLI for creating crisp 1-bit, duotone, Risograph, halftone, blue-noise, retro, animated, and vector SVG dithers.",
      agent_workflow_tips: AGENT_WORKFLOW_TIPS,
      commands: COMMANDS,
      algorithms: ALGORITHMS,
      presets: listPresets(presetFiles()).map(presetSummaryRecord),
      palettes: PALETTE_CATALOG,
      generators: GENERATORS,
      color_spaces: COLOR_SPACES,
      output_formats: OUTPUT_FORMATS,
      parameter_ranges: PARAMETER_RANGES,
      default_recipe: recipeRecord(DEFAULT_RECIPE),
    },
    RECIPE_FLOATS,
  );
}

export function handleCapabilities(): void {
  writeOut(capabilitiesJson() + "\n");
}
