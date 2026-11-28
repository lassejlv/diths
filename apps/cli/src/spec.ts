/**
 * Every command, argument and help text of dith v0.8.1, as clap 4.6 defined them in crates/dith-cli.
 * Extracted once from clap's own Command tree (display order, value names, defaults, possible values,
 * conflicts), so help, usage and errors render byte for byte like the Rust CLI. This file is now the
 * source of truth for the CLI's surface: edit it by hand.
 */

import type { Arg, Command, PossibleValue } from "./args/types.ts";
const PRESET_SCOPE_VALUES: readonly PossibleValue[] = [
  { name: "project", help: "Save inside the current workspace at `.dith/presets/<name>.json`" },
  { name: "user", help: "Save globally for the current user at `~/.config/dith/presets/<name>.json`" },
];
const OVERLAY_ALPHA_VALUES: readonly PossibleValue[] = [
  { name: "threshold", help: "Hard cut: pixels (or pixel-size blocks) at least 50% opaque are drawn, the rest are not" },
  { name: "dither", help: "Ordered 4x4 Bayer screen: partial transparency becomes an even stipple of ink" },
];
const ALGORITHM_VALUES: readonly PossibleValue[] = [
  { name: "floyd-steinberg", aliases: ["fs"], help: "Classic Floyd-Steinberg 4-neighbor error diffusion (balanced, detailed)" },
  { name: "atkinson", help: "Bill Atkinson's `MacPaint` diffusion (6/8 diffused: crisp, airy, editorial)" },
  { name: "jarvis-judice-ninke", aliases: ["jjn"], help: "Jarvis-Judice-Ninke 12-neighbor error diffusion (silky smooth gradients)" },
  { name: "stucki", help: "Stucki 12-neighbor diffusion (crisper variant of JJN)" },
  { name: "burkes", help: "Burkes 2-row 7-neighbor diffusion (fast, clean midtones)" },
  { name: "sierra", help: "Sierra 3-row error diffusion (smooth photographic grain)" },
  { name: "sierra-two-row", help: "Sierra Two-Row error diffusion (clean and fast)" },
  { name: "sierra-lite", help: "Sierra Lite 3-neighbor diffusion (minimalist airy texture)" },
  { name: "ostromoukhov", help: "Ostromoukhov variable-coefficient diffusion (artifact-free, filmic midtones)" },
  { name: "bayer2", help: "Ordered 2x2 Bayer matrix (bold micro-checkerboard)" },
  { name: "bayer4", help: "Ordered 4x4 Bayer matrix (iconic retro crosshatch)" },
  { name: "bayer8", help: "Ordered 8x8 Bayer matrix (smooth retro display dithering)" },
  { name: "bayer16", help: "Ordered 16x16 Bayer matrix (ultra-fine ordered gradations)" },
  { name: "halftone", help: "8x8 rotated clustered-dot print halftone screen" },
  { name: "clustered-dot", help: "4x4 tight clustered-dot screen (bold zine dots)" },
  { name: "diagonal-lines", help: "Diagonal engraving line screen" },
  { name: "horizontal-lines", help: "Horizontal CRT scanline screen" },
  { name: "vertical-lines", help: "Vertical line etching screen" },
  { name: "crosshatch", help: "Pen-and-ink multi-stage crosshatch screen" },
  { name: "blue-noise", help: "64x64 Void-and-Cluster blue-noise stipple (photographic, zero grid artifacts)" },
  { name: "ign", help: "Interleaved Gradient Noise (Jimenez 2014 — ultra-crisp non-repeating grain)" },
  { name: "riemersma", help: "Riemersma Hilbert-curve space-filling error diffusion (organic, isotropic)" },
  { name: "random", help: "Deterministic seeded white-noise threshold dithering" },
  { name: "threshold", help: "Hard nearest-palette posterization without dithering" },
];
const COLOR_SPACE_VALUES: readonly PossibleValue[] = [
  { name: "oklab", help: "Perceptually uniform Oklab matching with linear-light error diffusion (recommended)" },
  { name: "linear", help: "Physically linear RGB light for both diffusion and distance matching" },
  { name: "srgb", help: "Classic gamma-encoded sRGB math (retro/nostalgic look)" },
];
const FIT_MODE_VALUES: readonly PossibleValue[] = [
  { name: "contain", help: "Fit inside target dimensions while preserving aspect ratio" },
  { name: "cover", help: "Fill target dimensions by center-cropping while preserving aspect ratio" },
  { name: "stretch", help: "Stretch directly to exact target dimensions" },
];
const ALPHA_MODE_VALUES: readonly PossibleValue[] = [
  { name: "preserve", help: "Keep original alpha channel intact; fully transparent pixels do not diffuse error" },
  { name: "flatten", help: "Composite transparent pixels onto a solid background color before dithering" },
  { name: "threshold", help: "Hard-threshold alpha at 50% (crisp 1-bit transparency mask)" },
  { name: "dither", help: "Dither the alpha channel itself using an ordered Bayer 4x4 screen for stippled fadeouts!" },
];
const OUTPUT_FORMAT_VALUES: readonly PossibleValue[] = [
  { name: "png", help: "Lossless PNG (recommended for crisp pixel-exact dithers)" },
  { name: "webp", help: "Lossless WebP" },
  { name: "jpeg", help: "JPEG (flattens alpha)" },
  { name: "gif", help: "Animated-capable GIF (crisp indexed output)" },
  { name: "bmp", help: "Lossless BMP (palettized 1/4/8-bit when opaque with at most 256 colors)" },
  { name: "tiff", help: "Lossless Deflate-compressed TIFF" },
  { name: "svg", help: "Crisp vector SVG (run-length merged rects or halftone circles/dots)" },
  { name: "kitty", help: "Pixel-exact inline terminal preview using the Kitty graphics protocol (Kitty, Ghostty, `WezTerm`)" },
  { name: "braille", help: "High-density Unicode Braille text art (2x4 subpixels per glyph)" },
  { name: "ascii", help: "Classic shaded ASCII text art" },
];
const SVG_SHAPE_VALUES: readonly PossibleValue[] = [
  { name: "rect", help: "Run-length merged crisp pixel runs, layered by color, horizontal or vertical per color (smallest file size)" },
  { name: "circle", help: "Circular stipple/halftone dots per non-background pixel" },
  { name: "dot", help: "Slightly inset rounded dots with delicate spacing" },
];
const PATTERN_VALUES: readonly PossibleValue[] = [
  { name: "linear-gradient", help: "Smooth multi-stop linear gradient interpolated in Oklab" },
  { name: "radial-gradient", help: "Glowing radial spotlight / orb gradient interpolated in Oklab" },
  { name: "mesh", help: "Organic multi-anchor smooth aurora/mesh gradient" },
  { name: "sphere", help: "Softly lit 3D matte/specular sphere on a shaded studio backdrop" },
  { name: "waves", help: "Layered topographic silk interference waves" },
  { name: "noise", help: "Multi-octave fractal Brownian motion (fBm) organic clouds/terrain" },
  { name: "rings", help: "Concentric rippled wave rings" },
  { name: "plasma", help: "Smooth multi-frequency psychedelic plasma field" },
  { name: "checkerboard", help: "Soft shaded geometric perspective checkerboard" },
  { name: "inflate", help: "A drawn shape (`--shape` SVG or PNG) puffed up like a pillow and lit like `sphere`" },
];
const SHAPE_CHANNEL_VALUES: readonly PossibleValue[] = [
  { name: "alpha", help: "Opaque pixels are filled (SVG shapes, transparent PNGs)" },
  { name: "luminance", help: "Light pixels are filled (white-on-black masks)" },
  { name: "darkness", help: "Dark pixels are filled (black-on-white drawings)" },
];
const ANIM_FORMAT_VALUES: readonly PossibleValue[] = [
  { name: "gif", help: "Lossless exact-palette looping GIF (direct global color table, tiny file size)" },
  { name: "apng", help: "Lossless Animated PNG (indexed palette, delta-encoded frames, alpha, crisp web playback)" },
  { name: "spritesheet", help: "Single packed PNG sprite sheet (for CSS `steps()` or game engines)" },
  { name: "frames", help: "Directory of numbered lossless PNG frames (`frame_0001.png`, ...)" },
];
const TEMPORAL_MODE_VALUES: readonly PossibleValue[] = [
  {
    name: "locked",
    help: "Fixed screen & seed across frames. Ordered, blue-noise, ign, and random algorithms leave unchanged pixels identical; error diffusion still shimmers downstream of anything that moves",
  },
  { name: "boil", help: "Hand-drawn Risograph / 16mm film boil using golden-ratio shifted screen offsets & subtle jitter" },
  { name: "grain", help: "Energetic animated newsprint/photocopy stipple grain every frame" },
  {
    name: "locked-diff",
    help: "Locked, and only pixels near a source change are redrawn: everything else keeps the previous output frame, so error diffusion cannot ripple a small change across the picture",
  },
];
const EASING_VALUES: readonly PossibleValue[] = [
  { name: "linear", help: "Constant steady velocity across the loop" },
  { name: "ease-in-out", help: "Smooth sinusoidal acceleration and deceleration" },
  { name: "ease-in", help: "Accelerating quadratic ease-in" },
  { name: "ease-out", help: "Decelerating quadratic ease-out (ideal for dissolves & focus-in reveals)" },
  { name: "smoothstep", help: "Classic cubic Hermite S-curve" },
  { name: "bounce", help: "Playful elastic bounce landing" },
  { name: "steps", help: "Quantized stop-motion steps (controlled by `--easing-steps`)" },
];
const SWEEP_MODE_VALUES: readonly PossibleValue[] = [
  { name: "linear", help: "Progress cleanly from `start` on frame 0 to `end` on the final frame" },
  { name: "pulse", help: "Smoothly breathe `start -> end -> start` over a seamless loop (`sin^2(pi * t)`)" },
];
const PREVIEW_MODE_VALUES: readonly PossibleValue[] = [
  { name: "kitty", help: "Pixel-exact inline graphics via the Kitty graphics protocol (Kitty, Ghostty, `WezTerm`)" },
  { name: "braille", help: "High-density Unicode Braille text preview (works in any UTF-8 terminal)" },
  { name: "ascii", help: "Classic shaded ASCII text preview" },
];
const PRESET_SOURCE_FILTER_VALUES: readonly PossibleValue[] = [
  { name: "all", help: "Both saved local presets and built-in presets" },
  { name: "local", help: "Only locally saved presets (env, project, user)" },
  { name: "project", help: "Only project-local presets (.dith/presets/)" },
  { name: "user", help: "Only user-global presets (~/.config/dith/presets/)" },
  { name: "builtin", help: "Only built-in presets" },
];
const LIST_KIND_VALUES: readonly PossibleValue[] = [
  { name: "algorithms" },
  { name: "palettes" },
  { name: "presets" },
  { name: "generators" },
  { name: "formats" },
];

const json: Arg = {
  id: "json",
  long: "json",
  action: "flag",
  global: true,
  help: "Emit stable machine-readable JSON output (and structured JSON errors on failure)",
};
const helpArg: Arg = {
  id: "help",
  short: "h",
  long: "help",
  action: "help",
  help: "Print help (see more with '--help')",
  longHelp: "Print help (see a summary with '-h')",
};
const versionArg: Arg = { id: "version", short: "V", long: "version", action: "version", help: "Print version" };
const output: Arg = {
  id: "output",
  short: "o",
  long: "output",
  value: "PATH|-",
  type: "path",
  help: "Output path, or '-' to write encoded bytes to stdout. Optional for braille/ascii formats",
};
const overwrite: Arg = {
  id: "overwrite",
  long: "overwrite",
  action: "flag",
  conflicts: ["no_clobber"],
  help: "Replace an existing output file (by default, existing files are overwritten unless --no-clobber is set)",
};
const noClobber: Arg = {
  id: "no_clobber",
  long: "no-clobber",
  action: "flag",
  conflicts: ["overwrite"],
  help: "Refuse to overwrite an existing output file (safe mode for automated pipelines)",
};
const dryRun: Arg = {
  id: "dry_run",
  long: "dry-run",
  action: "flag",
  help: "Validate settings and compute planned output dimensions without writing any file",
};
const emitRecipe: Arg = {
  id: "emit_recipe",
  long: "emit-recipe",
  action: "flag",
  help: "Print the fully resolved JSON recipe (instead of or alongside execution)",
};
const savePreset: Arg = {
  id: "save_preset",
  long: "save-preset",
  value: "NAME",
  type: "string",
  help: "Save the resolved settings as a reusable local preset in `.dith/presets/<NAME>.json`",
};
const presetScope: Arg = {
  id: "preset_scope",
  long: "preset-scope",
  value: "PRESET_SCOPE",
  type: "enum",
  values: PRESET_SCOPE_VALUES,
  default: "project",
  help: "Target scope when using --save-preset (project = .dith/presets, user = ~/.config/dith/presets)",
};
const preview: Arg = {
  id: "preview",
  long: "preview",
  action: "flag",
  help: "Include a compact Unicode Braille visual preview in output (great for terminal agents)",
};
const view: Arg = {
  id: "view",
  long: "view",
  action: "flag",
  help: "Open a fullscreen terminal preview via Kitty graphics protocol (works with or without -o; add --inline for scrollback)",
};
const inline: Arg = {
  id: "inline",
  long: "inline",
  action: "flag",
  conflicts: ["fullscreen"],
  help: "Render --view inline in terminal scrollback instead of fullscreen",
};
const fullscreen: Arg = {
  id: "fullscreen",
  short: "F",
  long: "fullscreen",
  action: "flag",
  conflicts: ["inline"],
  help: "Open a fullscreen terminal preview via Kitty graphics protocol (implies --view; fullscreen is already the default for --view)",
};
const overlays: Arg = {
  id: "overlays",
  long: "overlay",
  action: "append",
  value: "SVG|PNG",
  type: "path",
  help: "Ink overlay (SVG or PNG) composited after dithering as exact, undithered pixels: each pixel snaps to the nearest palette color. Repeat to stack layers in order",
};
const overlayColor: Arg = {
  id: "overlay_color",
  long: "overlay-color",
  value: "HEX",
  type: "hex",
  help: "Paint every drawn overlay pixel this hex color instead of snapping it to the palette",
};
const overlayAlpha: Arg = {
  id: "overlay_alpha",
  long: "overlay-alpha",
  value: "OVERLAY_ALPHA",
  type: "enum",
  values: OVERLAY_ALPHA_VALUES,
  help: "How overlay transparency becomes pixels: threshold (hard cut at 50%, default) or dither (4x4 Bayer stipple)",
};
const recipe: Arg = {
  id: "recipe",
  long: "recipe",
  value: "PATH|-",
  type: "path",
  help: "Load base settings from a JSON recipe file (or '-' to read JSON from stdin)",
};
const preset: Arg = {
  id: "preset",
  short: "P",
  long: "preset",
  value: "PRESET",
  type: "string",
  help: "Start from a curated artistic preset (individual flags override preset defaults)",
};
const algorithm: Arg = {
  id: "algorithm",
  short: "a",
  long: "algorithm",
  value: "ALGORITHM",
  type: "enum",
  values: ALGORITHM_VALUES,
  help: "Dithering algorithm (e.g. floyd-steinberg, atkinson, ostromoukhov, bayer4, halftone, blue-noise, riemersma)",
};
const palette: Arg = {
  id: "palette",
  short: "p",
  long: "palette",
  value: "NAME",
  type: "string",
  help: "Built-in palette slug (e.g. bw, newsprint, risograph-blue, gameboy, pico8, gray6)",
};
const colors: Arg = {
  id: "colors",
  long: "colors",
  value: "HEX,HEX,...",
  type: "string",
  help: 'Custom comma-separated hex palette (e.g. "#111111,#f5efe6" or "#0f172a,#2563eb,#f8fafc")',
};
const paletteFile: Arg = {
  id: "palette_file",
  long: "palette-file",
  value: "PATH",
  type: "path",
  help: "Load custom palette from a .hex, .txt, .gpl (GIMP), or .json file",
};
const autoPalette: Arg = {
  id: "auto_palette",
  long: "auto-palette",
  value: "N",
  type: "usize",
  help: "Adaptively extract N perceptual colors from the image using Oklab k-means++ (2..=64)",
};
const colorSpace: Arg = {
  id: "color_space",
  long: "color-space",
  value: "COLOR_SPACE",
  type: "enum",
  values: COLOR_SPACE_VALUES,
  help: "Color space for error diffusion and nearest-color matching",
};
const strength: Arg = {
  id: "strength",
  long: "strength",
  value: "STRENGTH",
  type: "f32",
  help: "Dither / diffusion strength multiplier (0.0..=1.5, default 1.0)",
};
const serpentine: Arg = {
  id: "serpentine",
  long: "serpentine",
  action: "flag",
  conflicts: ["no_serpentine"],
  help: "Enable serpentine scanline alternation for error diffusion (default true)",
};
const noSerpentine: Arg = {
  id: "no_serpentine",
  long: "no-serpentine",
  action: "flag",
  conflicts: ["serpentine"],
  help: "Disable serpentine scanning (classic left-to-right diffusion)",
};
const bias: Arg = {
  id: "bias",
  long: "bias",
  value: "BIAS",
  type: "f32",
  hyphen: true,
  help: "Midtone threshold bias (-0.5..=0.5, negative = darker, positive = lighter)",
};
const noise: Arg = {
  id: "noise",
  long: "noise",
  value: "NOISE",
  type: "f32",
  help: "Deterministic jitter amplitude (0.0..=0.5) to soften grid patterns or break banding",
};
const patternScale: Arg = {
  id: "pattern_scale",
  long: "pattern-scale",
  value: "PATTERN_SCALE",
  type: "u32",
  help: "Scale multiplier for ordered/halftone/blue-noise screen cells (1..=32)",
};
const seed: Arg = {
  id: "seed",
  long: "seed",
  value: "SEED",
  type: "u64",
  help: "Deterministic PRNG seed (for blue-noise/random/ign/noise/auto-palette)",
};
const inkBelow: Arg = {
  id: "ink_below",
  long: "ink-below",
  value: "INK_BELOW",
  type: "f32",
  hyphen: true,
  help: "Tones darker than this luminance become solid ink, the darkest palette color (0.0..=1.0, 0 = off)",
};
const paperAbove: Arg = {
  id: "paper_above",
  long: "paper-above",
  value: "PAPER_ABOVE",
  type: "f32",
  hyphen: true,
  help: "Tones lighter than this luminance stay clean paper, the lightest palette color (0.0..=1.0, 1 = off)",
};
const inkLines: Arg = {
  id: "ink_lines",
  long: "ink-lines",
  value: "INK_LINES",
  type: "f32",
  hyphen: true,
  help: "Find the source's outlines and draw them as solid ink (0.0..=1.0, higher picks up fainter lines, 0 = off)",
};
const pixelSize: Arg = {
  id: "pixel_size",
  long: "pixel-size",
  value: "PIXEL_SIZE",
  type: "u32",
  help: "Chunky pixel block size (1..=64: downscales by N, dithers, then nearest-upscales)",
};
const width: Arg = { id: "width", long: "width", value: "WIDTH", type: "u32", help: "Target output width in pixels" };
const height: Arg = { id: "height", long: "height", value: "HEIGHT", type: "u32", help: "Target output height in pixels" };
const maxDim: Arg = {
  id: "max_dim",
  long: "max-dim",
  value: "MAX_DIM",
  type: "u32",
  help: "Cap the longest side to at most N pixels (preserving aspect ratio)",
};
const scale: Arg = { id: "scale", long: "scale", value: "SCALE", type: "f32", help: "Uniform resize multiplier (e.g. 0.5 or 2.0)" };
const fit: Arg = {
  id: "fit",
  long: "fit",
  value: "FIT",
  type: "enum",
  values: FIT_MODE_VALUES,
  help: "Fit mode when both --width and --height are set",
};
const brightness: Arg = {
  id: "brightness",
  long: "brightness",
  value: "BRIGHTNESS",
  type: "f32",
  hyphen: true,
  help: "Brightness adjustment before dithering (-1.0..=1.0)",
};
const contrast: Arg = {
  id: "contrast",
  long: "contrast",
  value: "CONTRAST",
  type: "f32",
  hyphen: true,
  help: "Contrast adjustment before dithering (-1.0..=1.0)",
};
const gamma: Arg = {
  id: "gamma",
  long: "gamma",
  value: "GAMMA",
  type: "f32",
  help: "Gamma exponent before dithering (0.1..=5.0, <1 brightens midtones)",
};
const saturation: Arg = {
  id: "saturation",
  long: "saturation",
  value: "SATURATION",
  type: "f32",
  help: "Saturation multiplier (0.0 = grayscale, 1.0 = neutral, 2.0 = vivid)",
};
const sharpen: Arg = {
  id: "sharpen",
  long: "sharpen",
  value: "SHARPEN",
  type: "f32",
  help: "Unsharp mask edge sharpening before dithering (0.0..=5.0)",
};
const blur: Arg = { id: "blur", long: "blur", value: "BLUR", type: "f32", help: "Pre-dither Gaussian blur sigma (0.0..=20.0)" };
const autoLevels: Arg = {
  id: "auto_levels",
  long: "auto-levels",
  action: "flag",
  conflicts: ["no_auto_levels"],
  help: "Auto-stretch luminance histogram (1st..99th percentile) before dithering",
};
const noAutoLevels: Arg = {
  id: "no_auto_levels",
  long: "no-auto-levels",
  action: "flag",
  conflicts: ["auto_levels"],
  help: "Disable auto-levels (useful to override a preset)",
};
const grayscale: Arg = {
  id: "grayscale",
  long: "grayscale",
  action: "flag",
  conflicts: ["no_grayscale"],
  help: "Convert to perceptual grayscale before dithering",
};
const noGrayscale: Arg = {
  id: "no_grayscale",
  long: "no-grayscale",
  action: "flag",
  conflicts: ["grayscale"],
  help: "Keep full color (useful to override a monochrome preset)",
};
const invert: Arg = { id: "invert", long: "invert", action: "flag", help: "Invert tonal values before dithering" };
const alphaMode: Arg = {
  id: "alpha_mode",
  long: "alpha-mode",
  value: "ALPHA_MODE",
  type: "enum",
  values: ALPHA_MODE_VALUES,
  help: "How to handle transparency (preserve, flatten, threshold, dither)",
};
const background: Arg = {
  id: "background",
  long: "background",
  value: "HEX",
  type: "hex",
  help: "Background hex color used when --alpha-mode flatten is set (default #ffffff)",
};
const format: Arg = {
  id: "format",
  short: "f",
  long: "format",
  value: "FORMAT",
  type: "enum",
  values: OUTPUT_FORMAT_VALUES,
  help: "Output format (auto-inferred from output extension if omitted)",
};
const svgShape: Arg = {
  id: "svg_shape",
  long: "svg-shape",
  value: "SVG_SHAPE",
  type: "enum",
  values: SVG_SHAPE_VALUES,
  help: "Vector shape primitive when exporting SVG (rect, circle, dot)",
};
const svgSkipBg: Arg = {
  id: "svg_skip_bg",
  long: "svg-skip-bg",
  action: "flag",
  help: "Omit the dominant background color in SVG output for transparent overlays",
};
const textWidth: Arg = {
  id: "text_width",
  long: "text-width",
  value: "TEXT_WIDTH",
  type: "u32",
  help: "Maximum character columns when exporting braille or ascii",
};
const viewCols: Arg = {
  id: "view_cols",
  long: "view-cols",
  value: "VIEW_COLS",
  type: "u32",
  help: "Display width in terminal columns when using --view or --format kitty",
};
const viewRows: Arg = {
  id: "view_rows",
  long: "view-rows",
  value: "VIEW_ROWS",
  type: "u32",
  help: "Display height in terminal rows when using --view or --format kitty",
};
const optimize: Arg = {
  id: "optimize",
  long: "optimize",
  action: "flag",
  help: "Spend extra CPU for the smallest PNG/APNG (palette, filter, and Zopfli search) and JPEG (Huffman tables fitted to the image). Decoded pixels are identical",
};
const input: Arg = {
  id: "input",
  value: "INPUT",
  type: "path",
  index: 1,
  required: true,
  help: "Input image path, or '-' to read image bytes from stdin",
};
const outputGenerate: Arg = {
  id: "output",
  short: "o",
  long: "output",
  value: "PATH|-",
  type: "path",
  help: "Output path, or '-' for stdout. Optional for --view or text/terminal formats",
};
const canvasWidth: Arg = {
  id: "canvas_width",
  long: "canvas-width",
  value: "CANVAS_WIDTH",
  type: "u32",
  default: "640",
  help: "Canvas width in pixels (default 640)",
};
const canvasHeight: Arg = {
  id: "canvas_height",
  long: "canvas-height",
  value: "CANVAS_HEIGHT",
  type: "u32",
  default: "480",
  help: "Canvas height in pixels (default 480)",
};
const angle: Arg = {
  id: "angle",
  long: "angle",
  value: "ANGLE",
  type: "f32",
  default: "135",
  hyphen: true,
  help: "Direction / light angle in degrees (default 135)",
};
const frequency: Arg = {
  id: "frequency",
  long: "frequency",
  value: "FREQUENCY",
  type: "f32",
  default: "1",
  help: "Pattern frequency / scale factor (default 1.0)",
};
const stops: Arg = {
  id: "stops",
  long: "stops",
  value: "HEX,HEX,...",
  type: "string",
  help: 'Comma-separated source gradient stops interpolated in Oklab (e.g. "#0f172a,#38bdf8,#f8fafc")',
};
const noClobberGenerate: Arg = {
  id: "no_clobber",
  long: "no-clobber",
  action: "flag",
  help: "Refuse to overwrite an existing output file",
};
const dryRunGenerate: Arg = {
  id: "dry_run",
  long: "dry-run",
  action: "flag",
  help: "Validate settings and plan output without writing files",
};
const emitRecipeGenerate: Arg = { id: "emit_recipe", long: "emit-recipe", action: "flag", help: "Print the fully resolved JSON recipe" };
const previewGenerate: Arg = {
  id: "preview",
  long: "preview",
  action: "flag",
  help: "Include a compact Unicode Braille visual preview in output",
};
const shape: Arg = {
  id: "shape",
  long: "shape",
  action: "append",
  value: "SVG|PNG",
  type: "path",
  help: "Shape to inflate: an SVG (each top-level element is its own shape) or a PNG. Repeatable. The shape is stretched to the canvas, so draw it with the canvas's aspect ratio",
};
const shapeChannel: Arg = {
  id: "shape_channel",
  long: "shape-channel",
  value: "SHAPE_CHANNEL",
  type: "enum",
  values: SHAPE_CHANNEL_VALUES,
  default: "alpha",
  help: "Which channel marks a shape's filled area: alpha (default), luminance (light = filled), or darkness (dark = filled)",
};
const depth: Arg = {
  id: "depth",
  long: "depth",
  value: "DEPTH",
  type: "f32",
  default: "1",
  help: "How puffed up the surface is (0.05..=4.0, 1.0 = a disc becomes a hemisphere)",
};
const specular: Arg = {
  id: "specular",
  long: "specular",
  value: "SPECULAR",
  type: "f32",
  default: "0.42",
  help: "Glossy highlight strength (0.0..=2.0, default 0.42 as on sphere)",
};
const rim: Arg = {
  id: "rim",
  long: "rim",
  value: "RIM",
  type: "f32",
  default: "0.28",
  help: "Rim light strength along the outline (0.0..=2.0, default 0.28)",
};
const ambient: Arg = {
  id: "ambient",
  long: "ambient",
  value: "AMBIENT",
  type: "f32",
  default: "0.08",
  help: "Floor brightness of surfaces facing away from the light (0.0..=1.0, default 0.08)",
};
const blend: Arg = {
  id: "blend",
  long: "blend",
  value: "BLEND",
  type: "f32",
  default: "0",
  help: "Smooth-union width in pixels that melts several shapes into one soft body (0 = hard union)",
};
const groundShadow: Arg = {
  id: "ground_shadow",
  long: "ground-shadow",
  value: "DARKNESS",
  type: "f32",
  num: [0, 1],
  missing: "0.35",
  help: "Draw a soft elliptical shadow under the shape, optionally with its darkness (0.0..=1.0, default 0.35)",
};
const paint: Arg = {
  id: "paint",
  long: "paint",
  value: "SVG|PNG",
  type: "path",
  help: "Surface paint (SVG or PNG over the same canvas): darker paint darkens the lit surface, so blush, patches and stripes stay part of the dither. Transparent = unpainted",
};
const pattern: Arg = {
  id: "pattern",
  value: "PATTERN",
  type: "enum",
  values: PATTERN_VALUES,
  index: 1,
  required: true,
  help: "Procedural source pattern to generate before dithering",
};
const timings: Arg = {
  id: "timings",
  long: "timings",
  value: "JSON",
  type: "path",
  help: 'JSON list with one display time per frame (before --ping-pong and holds): milliseconds, or "4200ms" / "84f" strings, e.g. [4200, 50, "2f", 50]',
};
const patternAnimate: Arg = {
  id: "pattern",
  long: "pattern",
  value: "PATTERN",
  type: "enum",
  values: PATTERN_VALUES,
  help: "Explicitly generate a seamless procedural loop instead of reading input files",
};
const outputAnimate: Arg = {
  id: "output",
  short: "o",
  long: "output",
  value: "PATH",
  type: "path",
  help: "Output path (.gif, .apng, or .png sprite sheet). Optional when using --view or --frames-dir",
};
const animFormat: Arg = {
  id: "anim_format",
  long: "anim-format",
  value: "ANIM_FORMAT",
  type: "enum",
  values: ANIM_FORMAT_VALUES,
  help: "Output animation container (auto-inferred from -o extension if omitted)",
};
const framesDir: Arg = {
  id: "frames_dir",
  long: "frames-dir",
  value: "DIR",
  type: "path",
  help: "Also (or instead) write numbered lossless PNG frames (`frame_0001.png`, ...) into this directory",
};
const frames: Arg = {
  id: "frames",
  long: "frames",
  value: "FRAMES",
  type: "usize",
  help: "Number of frames for procedural loops or static-photo film boil (2..=240, default 24)",
};
const duration: Arg = {
  id: "duration",
  long: "duration",
  value: "DURATION",
  type: "f32",
  conflicts: ["frames"],
  help: "Target loop duration in seconds (alternative to --frames; computes frames = duration * fps)",
};
const fps: Arg = {
  id: "fps",
  long: "fps",
  value: "FPS",
  type: "u32",
  help: "Playback frame rate in FPS (1..=60, default 15; also overrides input GIF timing when passed explicitly)",
};
const loops: Arg = {
  id: "loops",
  long: "loops",
  value: "LOOPS",
  type: "u16",
  default: "0",
  help: "Loop count for GIF / APNG (0 = infinite loop, default 0)",
};
const temporal: Arg = {
  id: "temporal",
  long: "temporal",
  value: "TEMPORAL",
  type: "enum",
  values: TEMPORAL_MODE_VALUES,
  help: "Temporal dither mode across frames (locked = fixed screen, boil = Risograph film boil, grain = lively stipple, locked-diff = locked plus only redrawing pixels near a source change). Locked is only flicker-free with per-pixel algorithms (ordered screens, blue-noise, ign, random); error diffusion propagates motion into static areas, which locked-diff stops",
};
const diffThreshold: Arg = {
  id: "diff_threshold",
  long: "diff-threshold",
  value: "DIFF_THRESHOLD",
  type: "f32",
  help: "With --temporal locked-diff: luminance change (0.0..=1.0) a source pixel needs to count as changed (default 0 = any change)",
};
const diffMargin: Arg = {
  id: "diff_margin",
  long: "diff-margin",
  value: "DIFF_MARGIN",
  type: "u32",
  help: "With --temporal locked-diff: pixels the changed area grows by before it is redrawn (0..=256, default 4, rounded up to whole --pixel-size cells)",
};
const boilRate: Arg = {
  id: "boil_rate",
  long: "boil-rate",
  value: "BOIL_RATE",
  type: "u32",
  default: "1",
  help: "Film-boil cadence: update boil pattern every N frames (1 = every frame, 2 = on twos, 3 = on threes)",
};
const boilAmount: Arg = {
  id: "boil_amount",
  long: "boil-amount",
  value: "BOIL_AMOUNT",
  type: "f32",
  help: "Explicit boil/grain jitter intensity in 0.0..=0.5 (overrides temporal default)",
};
const screenDrift: Arg = {
  id: "screen_drift",
  long: "screen-drift",
  value: "DX,DY",
  type: "drift",
  hyphen: true,
  help: 'Per-frame ordered/halftone/scanline screen drift in cells, e.g. "1,0" or "0,-1"',
};
const easing: Arg = {
  id: "easing",
  long: "easing",
  value: "EASING",
  type: "enum",
  values: EASING_VALUES,
  default: "linear",
  help: "Motion & sweep easing curve (linear, ease-in-out, ease-in, ease-out, smoothstep, bounce, steps)",
};
const easingSteps: Arg = {
  id: "easing_steps",
  long: "easing-steps",
  value: "EASING_STEPS",
  type: "u32",
  default: "6",
  help: "Quantized step count when --easing steps is selected (default 6)",
};
const cycles: Arg = {
  id: "cycles",
  long: "cycles",
  value: "CYCLES",
  type: "f32",
  default: "1",
  help: "Number of full procedural motion cycles per loop (default 1.0)",
};
const phaseOffset: Arg = {
  id: "phase_offset",
  long: "phase-offset",
  value: "PHASE_OFFSET",
  type: "f32",
  default: "0",
  help: "Starting loop phase offset in 0.0..=1.0 (default 0.0, useful to sync multiple animations)",
};
const motionAmplitude: Arg = {
  id: "motion_amplitude",
  long: "motion-amplitude",
  value: "MOTION_AMPLITUDE",
  type: "f32",
  default: "1",
  help: "Procedural motion travel/orbit amplitude multiplier (0.0 = still, 1.0 = default, 2.0 = dramatic)",
};
const reverse: Arg = { id: "reverse", long: "reverse", action: "flag", help: "Play procedural motion or input frames in reverse" };
const pingPong: Arg = {
  id: "ping_pong",
  long: "ping-pong",
  action: "flag",
  help: "Append reversed interior frames for a seamless boomerang ping-pong loop",
};
const holdStart: Arg = {
  id: "hold_start",
  long: "hold-start",
  value: "HOLD_START",
  type: "usize",
  default: "0",
  help: "Extra copies of the first frame, each at that frame's own delay (any source, frame sequences included). For one long frame, set its time instead (file.png:4200ms or --timings)",
};
const holdEnd: Arg = {
  id: "hold_end",
  long: "hold-end",
  value: "HOLD_END",
  type: "usize",
  default: "0",
  help: "Extra copies of the final frame, each at that frame's own delay (any source)",
};
const sweepMode: Arg = {
  id: "sweep_mode",
  long: "sweep-mode",
  value: "SWEEP_MODE",
  type: "enum",
  values: SWEEP_MODE_VALUES,
  default: "linear",
  help: "How --sweep-* parameters evolve over frames (linear = start->end, pulse = start->end->start)",
};
const sweepBias: Arg = {
  id: "sweep_bias",
  long: "sweep-bias",
  value: "START..END",
  type: "float-range",
  hyphen: true,
  help: 'Animate dither threshold bias across frames, e.g. "-0.45..0.0" (ink-wash dissolve reveal!)',
};
const sweepContrast: Arg = {
  id: "sweep_contrast",
  long: "sweep-contrast",
  value: "START..END",
  type: "float-range",
  hyphen: true,
  help: 'Animate contrast across frames, e.g. "-0.2..0.35"',
};
const sweepBrightness: Arg = {
  id: "sweep_brightness",
  long: "sweep-brightness",
  value: "START..END",
  type: "float-range",
  hyphen: true,
  help: 'Animate brightness across frames, e.g. "-0.7..0.0" (dithered fade-in!)',
};
const sweepGamma: Arg = {
  id: "sweep_gamma",
  long: "sweep-gamma",
  value: "START..END",
  type: "float-range",
  help: 'Animate gamma across frames, e.g. "2.2..0.8"',
};
const sweepStrength: Arg = {
  id: "sweep_strength",
  long: "sweep-strength",
  value: "START..END",
  type: "float-range",
  help: 'Animate dither strength across frames, e.g. "0.0..1.2" (stencil posterize -> full stipple!)',
};
const sweepPixelSize: Arg = {
  id: "sweep_pixel_size",
  long: "sweep-pixel-size",
  value: "START..END",
  type: "u32-range",
  help: 'Animate chunky pixel-size across frames, e.g. "12..1" (mosaic focus-in reveal!)',
};
const cyclePalette: Arg = {
  id: "cycle_palette",
  long: "cycle-palette",
  action: "flag",
  help: "Classic 90s VGA/Amiga palette color-cycling across frames!",
};
const perFramePalette: Arg = {
  id: "per_frame_palette",
  long: "per-frame-palette",
  action: "flag",
  help: "Extract adaptive palettes per frame instead of locking one shared global palette",
};
const maxFrames: Arg = {
  id: "max_frames",
  long: "max-frames",
  value: "MAX_FRAMES",
  type: "usize",
  help: "Cap the number of decoded frames when reading an input GIF",
};
const sheetCols: Arg = {
  id: "sheet_cols",
  long: "sheet-cols",
  value: "SHEET_COLS",
  type: "u32",
  help: "Number of columns when exporting --anim-format spritesheet",
};
const maxSize: Arg = {
  id: "max_size",
  long: "max-size",
  value: "SIZE",
  type: "u64",
  help: 'Maximum output file size, e.g. "2MB", "500KB", "1.5MiB", or plain bytes. Shrinks frame dimensions (keeping frame count, fps, and look) until the GIF / APNG / spritesheet fits',
};
const canvasWidthAnimate: Arg = {
  id: "canvas_width",
  long: "canvas-width",
  value: "CANVAS_WIDTH",
  type: "u32",
  default: "480",
  help: "Canvas width in pixels for procedural animations (default 480)",
};
const canvasHeightAnimate: Arg = {
  id: "canvas_height",
  long: "canvas-height",
  value: "CANVAS_HEIGHT",
  type: "u32",
  default: "360",
  help: "Canvas height in pixels for procedural animations (default 360)",
};
const angleAnimate: Arg = {
  id: "angle",
  long: "angle",
  value: "ANGLE",
  type: "f32",
  default: "135",
  hyphen: true,
  help: "Base direction / light angle in degrees for procedural animations (default 135)",
};
const stopsAnimate: Arg = {
  id: "stops",
  long: "stops",
  value: "HEX,HEX,...",
  type: "string",
  help: "Comma-separated Oklab gradient stops for procedural animations",
};
const dryRunAnimate: Arg = {
  id: "dry_run",
  long: "dry-run",
  action: "flag",
  help: "Validate animation settings and plan dimensions/frames without writing files",
};
const savePresetAnimate: Arg = {
  id: "save_preset",
  long: "save-preset",
  value: "NAME",
  type: "string",
  help: "Save the resolved dithering settings as a reusable local preset",
};
const presetScopeAnimate: Arg = {
  id: "preset_scope",
  long: "preset-scope",
  value: "PRESET_SCOPE",
  type: "enum",
  values: PRESET_SCOPE_VALUES,
  default: "project",
  help: "Target scope when using --save-preset",
};
const viewAnimate: Arg = {
  id: "view",
  long: "view",
  action: "flag",
  help: "Play the dithered animation live in the fullscreen terminal player (Kitty graphics protocol by default)",
};
const viewMode: Arg = {
  id: "view_mode",
  long: "view-mode",
  value: "VIEW_MODE",
  type: "enum",
  values: PREVIEW_MODE_VALUES,
  default: "kitty",
  help: "Terminal renderer for --view playback (kitty, braille, or ascii)",
};
const inlineAnimate: Arg = {
  id: "inline",
  long: "inline",
  action: "flag",
  conflicts: ["fullscreen"],
  help: "Print first frame inline in scrollback instead of live fullscreen playback when --view is set",
};
const fullscreenAnimate: Arg = {
  id: "fullscreen",
  short: "F",
  long: "fullscreen",
  action: "flag",
  conflicts: ["inline"],
  help: "Open the live fullscreen animation player (implies --view; fullscreen is default for --view)",
};
const overlayFrames: Arg = {
  id: "overlay_frames",
  long: "overlay-frames",
  value: "DIR|LIST",
  type: "string",
  help: "One ink overlay per frame, composited like --overlay: a directory of SVG/PNG files (name order) or a comma-separated list, one file per frame before --ping-pong and holds",
};
const inputs: Arg = {
  id: "inputs",
  action: "append",
  value: "INPUTS",
  type: "path",
  num: [1, null],
  index: 1,
  help: 'Input GIF, static photo (for animated film-boil), image sequence, or procedural pattern name (e.g. "sphere", "waves", "mesh"). Append ":4200ms" or ":84f" (84 frames at --fps) to a sequence file to set how long it shows',
};
const patternPreview: Arg = {
  id: "pattern",
  long: "pattern",
  value: "PATTERN",
  type: "enum",
  values: PATTERN_VALUES,
  help: "Generate a procedural pattern to preview instead of loading a file",
};
const mode: Arg = {
  id: "mode",
  short: "m",
  long: "mode",
  value: "MODE",
  type: "enum",
  values: PREVIEW_MODE_VALUES,
  default: "kitty",
  help: "Terminal preview renderer (default: kitty graphics protocol)",
};
const raw: Arg = {
  id: "raw",
  long: "raw",
  action: "flag",
  help: "Preview the image directly without running dithering (useful for before/after comparison)",
};
const inlinePreview: Arg = {
  id: "inline",
  long: "inline",
  action: "flag",
  conflicts: ["fullscreen"],
  help: "Render inline in terminal scrollback instead of the default fullscreen alternate-screen viewer",
};
const fullscreenPreview: Arg = {
  id: "fullscreen",
  short: "F",
  long: "fullscreen",
  action: "flag",
  conflicts: ["inline"],
  help: "Explicitly request fullscreen alternate-screen viewer (enabled by default on interactive TTYs)",
};
const cols: Arg = { id: "cols", long: "cols", value: "COLS", type: "u32", help: "Display width in terminal columns (inline mode)" };
const rows: Arg = { id: "rows", long: "rows", value: "ROWS", type: "u32", help: "Display height in terminal rows (inline Kitty mode)" };
const canvasWidthPreview: Arg = {
  id: "canvas_width",
  long: "canvas-width",
  value: "CANVAS_WIDTH",
  type: "u32",
  default: "640",
  help: "Canvas width in pixels when using --pattern (default 640)",
};
const canvasHeightPreview: Arg = {
  id: "canvas_height",
  long: "canvas-height",
  value: "CANVAS_HEIGHT",
  type: "u32",
  default: "480",
  help: "Canvas height in pixels when using --pattern (default 480)",
};
const anglePreview: Arg = {
  id: "angle",
  long: "angle",
  value: "ANGLE",
  type: "f32",
  default: "135",
  hyphen: true,
  help: "Direction / light angle in degrees when using --pattern (default 135)",
};
const frequencyPreview: Arg = {
  id: "frequency",
  long: "frequency",
  value: "FREQUENCY",
  type: "f32",
  default: "1",
  help: "Pattern frequency / scale factor when using --pattern (default 1.0)",
};
const stopsPreview: Arg = {
  id: "stops",
  long: "stops",
  value: "HEX,HEX,...",
  type: "string",
  help: "Comma-separated source gradient stops when using --pattern",
};
const inputPreview: Arg = {
  id: "input",
  value: "INPUT",
  type: "path",
  index: 1,
  help: "Input image path, or '-' for stdin (omit when using --pattern)",
};
const helpPreset: Arg = { id: "help", short: "h", long: "help", action: "help", help: "Print help" };
const title: Arg = {
  id: "title",
  long: "title",
  value: "TITLE",
  type: "string",
  help: "Human-readable display title (auto-generated from slug if omitted)",
};
const description: Arg = {
  id: "description",
  long: "description",
  value: "DESCRIPTION",
  type: "string",
  help: "Short artistic description of what this preset is for",
};
const tags: Arg = {
  id: "tags",
  long: "tags",
  action: "append",
  value: "TAGS",
  type: "string",
  delimiter: ",",
  help: 'Comma-separated discovery tags (e.g. "brand,hero,risograph")',
};
const scope: Arg = {
  id: "scope",
  long: "scope",
  value: "SCOPE",
  type: "enum",
  values: PRESET_SCOPE_VALUES,
  default: "project",
  help: "Where to store the preset (project = .dith/presets, user = ~/.config/dith/presets)",
};
const dir: Arg = {
  id: "dir",
  long: "dir",
  value: "DIR",
  type: "path",
  help: "Explicit directory path to store the preset JSON file (overrides --scope)",
};
const noClobberPresetSave: Arg = {
  id: "no_clobber",
  long: "no-clobber",
  action: "flag",
  help: "Refuse to overwrite an existing saved preset with the same name",
};
const name: Arg = {
  id: "name",
  value: "NAME",
  type: "string",
  index: 1,
  required: true,
  help: 'Preset slug name (e.g. "brand-hero" or "zine-v2"; lowercase letters, digits, hyphens)',
};
const source: Arg = {
  id: "source",
  long: "source",
  value: "SOURCE",
  type: "enum",
  values: PRESET_SOURCE_FILTER_VALUES,
  default: "all",
  help: "Filter presets by storage origin",
};
const tag: Arg = { id: "tag", long: "tag", value: "TAG", type: "string", help: "Filter presets by tag substring (case-insensitive)" };
const namePresetShow: Arg = {
  id: "name",
  value: "NAME",
  type: "string",
  index: 1,
  required: true,
  help: "Preset slug to inspect (checks local presets first, then built-ins)",
};
const scopePresetDelete: Arg = {
  id: "scope",
  long: "scope",
  value: "SCOPE",
  type: "enum",
  values: PRESET_SCOPE_VALUES,
  default: "project",
  help: "Storage scope to delete from (project = .dith/presets, user = ~/.config/dith/presets)",
};
const dirPresetDelete: Arg = {
  id: "dir",
  long: "dir",
  value: "DIR",
  type: "path",
  help: "Explicit preset directory path (overrides --scope)",
};
const namePresetDelete: Arg = {
  id: "name",
  value: "NAME",
  type: "string",
  index: 1,
  required: true,
  help: "Saved local preset slug to delete",
};
const patternCompare: Arg = {
  id: "pattern",
  long: "pattern",
  value: "PATTERN",
  type: "enum",
  values: PATTERN_VALUES,
  help: "Generate a procedural pattern as the comparison source instead of an input file",
};
const outputCompare: Arg = {
  id: "output",
  short: "o",
  long: "output",
  value: "PATH",
  type: "path",
  help: "Output path for the labeled contact sheet PNG/WebP",
};
const outDir: Arg = {
  id: "out_dir",
  long: "out-dir",
  value: "DIR",
  type: "path",
  help: "Also (or instead) write each variant as its own individual image in this directory",
};
const algorithms: Arg = {
  id: "algorithms",
  long: "algorithms",
  action: "append",
  value: "ALGORITHMS",
  type: "enum",
  values: ALGORITHM_VALUES,
  delimiter: ",",
  help: 'Comma-separated algorithms to compare (e.g. "floyd-steinberg,atkinson,ostromoukhov,bayer4,blue-noise")',
};
const presets: Arg = {
  id: "presets",
  long: "presets",
  action: "append",
  value: "PRESETS",
  type: "string",
  delimiter: ",",
  help: 'Comma-separated preset slugs to compare (e.g. "mac-classic,editorial-print,risograph,film-stipple")',
};
const palettes: Arg = {
  id: "palettes",
  long: "palettes",
  action: "append",
  value: "PALETTES",
  type: "string",
  delimiter: ",",
  help: 'Comma-separated built-in palette slugs to compare (e.g. "bw,newsprint,risograph-blue,gameboy")',
};
const columns: Arg = {
  id: "columns",
  long: "columns",
  value: "COLUMNS",
  type: "u32",
  help: "Number of columns in the contact sheet (auto square grid if omitted)",
};
const tileMaxDim: Arg = {
  id: "tile_max_dim",
  long: "tile-max-dim",
  value: "TILE_MAX_DIM",
  type: "u32",
  default: "360",
  help: "Maximum longest dimension per tile on the contact sheet (default 360)",
};
const light: Arg = {
  id: "light",
  long: "light",
  action: "flag",
  help: "Use a light warm paper contact-sheet frame instead of dark studio matte",
};
const viewCompare: Arg = {
  id: "view",
  long: "view",
  action: "flag",
  help: "Open the labeled contact sheet in a fullscreen terminal viewer (works with or without -o; add --inline for scrollback)",
};
const fullscreenCompare: Arg = {
  id: "fullscreen",
  short: "F",
  long: "fullscreen",
  action: "flag",
  conflicts: ["inline"],
  help: "Open the labeled contact sheet in a fullscreen terminal viewer (implies --view; fullscreen is default for --view)",
};
const dryRunCompare: Arg = { id: "dry_run", long: "dry-run", action: "flag", help: "Validate comparison plan without writing files" };
const inputCompare: Arg = {
  id: "input",
  value: "INPUT",
  type: "path",
  index: 1,
  help: "Input image path (omit when using --pattern to compare procedural art)",
};
const outDirBatch: Arg = {
  id: "out_dir",
  short: "d",
  long: "out-dir",
  value: "DIR",
  type: "path",
  required: true,
  help: "Output directory where dithered files will be written",
};
const suffix: Arg = {
  id: "suffix",
  long: "suffix",
  value: "SUFFIX",
  type: "string",
  default: "-dithered",
  help: 'Suffix appended to each output filename stem (default "-dithered")',
};
const noClobberBatch: Arg = {
  id: "no_clobber",
  long: "no-clobber",
  action: "flag",
  help: "Refuse to overwrite existing files in --out-dir",
};
const dryRunBatch: Arg = { id: "dry_run", long: "dry-run", action: "flag", help: "Validate and plan all batch jobs without writing files" };
const inputsBatch: Arg = {
  id: "inputs",
  action: "append",
  value: "INPUTS",
  type: "path",
  num: [1, null],
  index: 1,
  required: true,
  help: "One or more input image paths to process in parallel",
};
const framesDiff: Arg = {
  id: "frames",
  long: "frames",
  value: "ANIM|DIR",
  type: "path",
  help: "Compare each frame of an animation (GIF, APNG, animated WebP, or a directory of frame images) with the frame before it",
};
const wrap: Arg = {
  id: "wrap",
  long: "loop",
  action: "flag",
  help: "With --frames, also compare the last frame with the first (the loop seam)",
};
const tolerance: Arg = {
  id: "tolerance",
  long: "tolerance",
  value: "TOLERANCE",
  type: "u8",
  default: "0",
  help: "Per-channel difference (0..=255) a pixel may have and still count as unchanged",
};
const outputDiff: Arg = {
  id: "output",
  short: "o",
  long: "output",
  value: "PATH",
  type: "path",
  help: "Write a PNG that fades the (last) image and paints every changed pixel red",
};
const dryRunDiff: Arg = {
  id: "dry_run",
  long: "dry-run",
  action: "flag",
  help: "Validate inputs and report what would be compared without diffing or writing anything",
};
const a: Arg = {
  id: "a",
  value: "A",
  type: "path",
  index: 1,
  requiredUnless: ["frames"],
  conflicts: ["frames"],
  help: "First image (PNG, GIF, WebP, SVG, ...)",
};
const b: Arg = {
  id: "b",
  value: "B",
  type: "path",
  index: 2,
  requiredUnless: ["frames"],
  help: "Second image, the same size as the first",
};
const colorsInspect: Arg = {
  id: "colors",
  long: "colors",
  value: "COLORS",
  type: "usize",
  default: "6",
  help: "Number of dominant colors to extract via Oklab k-means++ (2..=16, default 6)",
};
const inputInspect: Arg = {
  id: "input",
  value: "INPUT",
  type: "path",
  index: 1,
  required: true,
  help: "Path to the image file to analyze",
};
const tagList: Arg = { id: "tag", long: "tag", value: "TAG", type: "string", help: "Filter entries by tag substring (case-insensitive)" };
const category: Arg = {
  id: "category",
  long: "category",
  value: "CATEGORY",
  type: "string",
  help: "Filter entries by category (e.g. error-diffusion, ordered, stochastic, print, retro)",
};
const kind: Arg = {
  id: "kind",
  value: "KIND",
  type: "enum",
  values: LIST_KIND_VALUES,
  index: 1,
  required: true,
  help: "Catalog section to inspect",
};
const check: Arg = {
  id: "check",
  long: "check",
  action: "flag",
  help: "Check if a newer release is available without modifying the installed binary",
};
const versionUpdate: Arg = {
  id: "version",
  long: "version",
  value: "TAG",
  type: "string",
  help: 'Install a specific release tag (e.g. "v0.2.0") instead of the latest release',
};
const force: Arg = { id: "force", long: "force", action: "flag", help: "Reinstall even when already running the target release version" };
const noSkills: Arg = { id: "no_skills", long: "no-skills", action: "flag", help: "Skip refreshing installed agent skills after updating" };

export const DITH: Command = {
  name: "dith",
  version: "0.8.1",
  about:
    "Agent-friendly CLI for crafting beautiful dithers, halftones, Risograph prints, procedural art, looping animations, and vector SVGs.",
  longAbout:
    "Dith is a high-craft, deterministic image dithering CLI designed for both AI agents and humans.\n\nQuick discovery for agents:\n  dith capabilities\n  dith list presets --json\n  dith inspect photo.png --json\n  dith generate sphere -o orb.png --preset risograph --json",
  subcommandRequired: true,
  argRequiredElseHelp: true,
  args: [json, helpArg, versionArg],
  subcommands: [
    {
      name: "apply",
      about: "Dither an input image (or '-' for stdin) into PNG, WebP, SVG, Kitty graphics, Braille, or ASCII",
      args: [
        json,
        output,
        overwrite,
        noClobber,
        dryRun,
        emitRecipe,
        savePreset,
        presetScope,
        preview,
        view,
        inline,
        fullscreen,
        overlays,
        overlayColor,
        overlayAlpha,
        recipe,
        preset,
        algorithm,
        palette,
        colors,
        paletteFile,
        autoPalette,
        colorSpace,
        strength,
        serpentine,
        noSerpentine,
        bias,
        noise,
        patternScale,
        seed,
        inkBelow,
        paperAbove,
        inkLines,
        pixelSize,
        width,
        height,
        maxDim,
        scale,
        fit,
        brightness,
        contrast,
        gamma,
        saturation,
        sharpen,
        blur,
        autoLevels,
        noAutoLevels,
        grayscale,
        noGrayscale,
        invert,
        alphaMode,
        background,
        format,
        svgShape,
        svgSkipBg,
        textWidth,
        viewCols,
        viewRows,
        optimize,
        helpArg,
        input,
      ],
    },
    {
      name: "generate",
      about: "Procedurally generate gradients, 3D spheres, meshes, waves, or noise and dither in one step",
      args: [
        json,
        outputGenerate,
        canvasWidth,
        canvasHeight,
        angle,
        frequency,
        stops,
        noClobberGenerate,
        dryRunGenerate,
        emitRecipeGenerate,
        savePreset,
        presetScope,
        previewGenerate,
        view,
        inline,
        fullscreen,
        shape,
        shapeChannel,
        depth,
        specular,
        rim,
        ambient,
        blend,
        groundShadow,
        paint,
        overlays,
        overlayColor,
        overlayAlpha,
        recipe,
        preset,
        algorithm,
        palette,
        colors,
        paletteFile,
        autoPalette,
        colorSpace,
        strength,
        serpentine,
        noSerpentine,
        bias,
        noise,
        patternScale,
        seed,
        inkBelow,
        paperAbove,
        inkLines,
        pixelSize,
        width,
        height,
        maxDim,
        scale,
        fit,
        brightness,
        contrast,
        gamma,
        saturation,
        sharpen,
        blur,
        autoLevels,
        noAutoLevels,
        grayscale,
        noGrayscale,
        invert,
        alphaMode,
        background,
        format,
        svgShape,
        svgSkipBg,
        textWidth,
        viewCols,
        viewRows,
        optimize,
        helpArg,
        pattern,
      ],
    },
    {
      name: "animate",
      about:
        "Create animated dithers from procedural loops, GIFs, frame sequences, or boiled photos (GIF, APNG, spritesheet, or live --view)",
      aliases: ["anim"],
      args: [
        json,
        timings,
        patternAnimate,
        outputAnimate,
        animFormat,
        framesDir,
        frames,
        duration,
        fps,
        loops,
        temporal,
        diffThreshold,
        diffMargin,
        boilRate,
        boilAmount,
        screenDrift,
        easing,
        easingSteps,
        cycles,
        phaseOffset,
        motionAmplitude,
        reverse,
        pingPong,
        holdStart,
        holdEnd,
        sweepMode,
        sweepBias,
        sweepContrast,
        sweepBrightness,
        sweepGamma,
        sweepStrength,
        sweepPixelSize,
        cyclePalette,
        perFramePalette,
        maxFrames,
        sheetCols,
        maxSize,
        canvasWidthAnimate,
        canvasHeightAnimate,
        angleAnimate,
        frequency,
        stopsAnimate,
        noClobberGenerate,
        dryRunAnimate,
        emitRecipeGenerate,
        savePresetAnimate,
        presetScopeAnimate,
        viewAnimate,
        viewMode,
        inlineAnimate,
        fullscreenAnimate,
        overlayFrames,
        shape,
        shapeChannel,
        depth,
        specular,
        rim,
        ambient,
        blend,
        groundShadow,
        paint,
        overlays,
        overlayColor,
        overlayAlpha,
        recipe,
        preset,
        algorithm,
        palette,
        colors,
        paletteFile,
        autoPalette,
        colorSpace,
        strength,
        serpentine,
        noSerpentine,
        bias,
        noise,
        patternScale,
        seed,
        inkBelow,
        paperAbove,
        inkLines,
        pixelSize,
        width,
        height,
        maxDim,
        scale,
        fit,
        brightness,
        contrast,
        gamma,
        saturation,
        sharpen,
        blur,
        autoLevels,
        noAutoLevels,
        grayscale,
        noGrayscale,
        invert,
        alphaMode,
        background,
        format,
        svgShape,
        svgSkipBg,
        textWidth,
        viewCols,
        viewRows,
        optimize,
        helpArg,
        inputs,
      ],
    },
    {
      name: "preview",
      about: "Render a dithered (or raw) fullscreen preview in the terminal via Kitty graphics protocol (or --inline / Braille / ASCII)",
      aliases: ["view"],
      args: [
        json,
        patternPreview,
        mode,
        raw,
        inlinePreview,
        fullscreenPreview,
        cols,
        rows,
        canvasWidthPreview,
        canvasHeightPreview,
        anglePreview,
        frequencyPreview,
        stopsPreview,
        recipe,
        preset,
        algorithm,
        palette,
        colors,
        paletteFile,
        autoPalette,
        colorSpace,
        strength,
        serpentine,
        noSerpentine,
        bias,
        noise,
        patternScale,
        seed,
        inkBelow,
        paperAbove,
        inkLines,
        pixelSize,
        width,
        height,
        maxDim,
        scale,
        fit,
        brightness,
        contrast,
        gamma,
        saturation,
        sharpen,
        blur,
        autoLevels,
        noAutoLevels,
        grayscale,
        noGrayscale,
        invert,
        alphaMode,
        background,
        format,
        svgShape,
        svgSkipBg,
        textWidth,
        viewCols,
        viewRows,
        optimize,
        helpArg,
        inputPreview,
      ],
    },
    {
      name: "preset",
      about: "Save, list, inspect, or delete persistent local presets (.dith/presets/ or ~/.config/dith/presets/)",
      subcommandRequired: true,
      argRequiredElseHelp: true,
      args: [json, helpPreset],
      subcommands: [
        {
          name: "save",
          about: "Save a custom dithering configuration as a reusable local preset",
          args: [
            json,
            title,
            description,
            tags,
            scope,
            dir,
            noClobberPresetSave,
            recipe,
            preset,
            algorithm,
            palette,
            colors,
            paletteFile,
            autoPalette,
            colorSpace,
            strength,
            serpentine,
            noSerpentine,
            bias,
            noise,
            patternScale,
            seed,
            inkBelow,
            paperAbove,
            inkLines,
            pixelSize,
            width,
            height,
            maxDim,
            scale,
            fit,
            brightness,
            contrast,
            gamma,
            saturation,
            sharpen,
            blur,
            autoLevels,
            noAutoLevels,
            grayscale,
            noGrayscale,
            invert,
            alphaMode,
            background,
            format,
            svgShape,
            svgSkipBg,
            textWidth,
            viewCols,
            viewRows,
            optimize,
            helpArg,
            name,
          ],
        },
        { name: "list", about: "List saved local presets (and optionally built-in presets)", args: [json, source, tag, helpArg] },
        {
          name: "show",
          about: "Show the full JSON definition and recipe of any local or built-in preset",
          args: [json, helpPreset, namePresetShow],
        },
        {
          name: "delete",
          about: "Delete a saved local preset file",
          args: [json, scopePresetDelete, dirPresetDelete, helpArg, namePresetDelete],
        },
        {
          name: "help",
          about: "Print this message or the help of the given subcommand(s)",
          args: [],
          subcommands: [
            { name: "save", about: "Save a custom dithering configuration as a reusable local preset", args: [] },
            { name: "list", about: "List saved local presets (and optionally built-in presets)", args: [] },
            { name: "show", about: "Show the full JSON definition and recipe of any local or built-in preset", args: [] },
            { name: "delete", about: "Delete a saved local preset file", args: [] },
            { name: "help", about: "Print this message or the help of the given subcommand(s)", args: [] },
          ],
        },
      ],
    },
    {
      name: "compare",
      about: "Render a labeled contact sheet (or folder of variants, or fullscreen --view) comparing algorithms, presets, or palettes",
      args: [
        json,
        patternCompare,
        outputCompare,
        outDir,
        algorithms,
        presets,
        palettes,
        columns,
        tileMaxDim,
        light,
        viewCompare,
        inline,
        fullscreenCompare,
        dryRunCompare,
        recipe,
        preset,
        algorithm,
        palette,
        colors,
        paletteFile,
        autoPalette,
        colorSpace,
        strength,
        serpentine,
        noSerpentine,
        bias,
        noise,
        patternScale,
        seed,
        inkBelow,
        paperAbove,
        inkLines,
        pixelSize,
        width,
        height,
        maxDim,
        scale,
        fit,
        brightness,
        contrast,
        gamma,
        saturation,
        sharpen,
        blur,
        autoLevels,
        noAutoLevels,
        grayscale,
        noGrayscale,
        invert,
        alphaMode,
        background,
        format,
        svgShape,
        svgSkipBg,
        textWidth,
        viewCols,
        viewRows,
        optimize,
        helpArg,
        inputCompare,
      ],
    },
    {
      name: "batch",
      about: "Dither multiple input images in parallel into an output directory",
      args: [
        outDirBatch,
        json,
        suffix,
        noClobberBatch,
        dryRunBatch,
        recipe,
        preset,
        algorithm,
        palette,
        colors,
        paletteFile,
        autoPalette,
        colorSpace,
        strength,
        serpentine,
        noSerpentine,
        bias,
        noise,
        patternScale,
        seed,
        inkBelow,
        paperAbove,
        inkLines,
        pixelSize,
        width,
        height,
        maxDim,
        scale,
        fit,
        brightness,
        contrast,
        gamma,
        saturation,
        sharpen,
        blur,
        autoLevels,
        noAutoLevels,
        grayscale,
        noGrayscale,
        invert,
        alphaMode,
        background,
        format,
        svgShape,
        svgSkipBg,
        textWidth,
        viewCols,
        viewRows,
        optimize,
        helpArg,
        inputsBatch,
      ],
    },
    {
      name: "diff",
      about: "Count, locate and highlight changed pixels between two images or consecutive animation frames",
      args: [framesDiff, json, wrap, tolerance, outputDiff, dryRunDiff, helpPreset, a, b],
    },
    {
      name: "inspect",
      about: "Analyze an image (dimensions, luminance, dominant colors) and recommend dithering commands",
      args: [colorsInspect, json, helpPreset, inputInspect],
    },
    {
      name: "list",
      about: "List available algorithms, palettes, presets, generators, or formats",
      args: [json, tagList, category, helpPreset, kind],
    },
    {
      name: "update",
      about: "Update dith to the latest GitHub Release binary (and refresh agent skills)",
      args: [check, json, versionUpdate, force, noSkills, helpPreset],
    },
    {
      name: "capabilities",
      about: "Dump a complete self-describing JSON manifest of all commands, options, ranges, presets, and palettes",
      aliases: ["schema"],
      args: [json, helpPreset],
    },
    {
      name: "help",
      about: "Print this message or the help of the given subcommand(s)",
      args: [],
      subcommands: [
        {
          name: "apply",
          about: "Dither an input image (or '-' for stdin) into PNG, WebP, SVG, Kitty graphics, Braille, or ASCII",
          args: [],
        },
        {
          name: "generate",
          about: "Procedurally generate gradients, 3D spheres, meshes, waves, or noise and dither in one step",
          args: [],
        },
        {
          name: "animate",
          about:
            "Create animated dithers from procedural loops, GIFs, frame sequences, or boiled photos (GIF, APNG, spritesheet, or live --view)",
          args: [],
        },
        {
          name: "preview",
          about:
            "Render a dithered (or raw) fullscreen preview in the terminal via Kitty graphics protocol (or --inline / Braille / ASCII)",
          args: [],
        },
        {
          name: "preset",
          about: "Save, list, inspect, or delete persistent local presets (.dith/presets/ or ~/.config/dith/presets/)",
          args: [],
          subcommands: [
            { name: "save", about: "Save a custom dithering configuration as a reusable local preset", args: [] },
            { name: "list", about: "List saved local presets (and optionally built-in presets)", args: [] },
            { name: "show", about: "Show the full JSON definition and recipe of any local or built-in preset", args: [] },
            { name: "delete", about: "Delete a saved local preset file", args: [] },
          ],
        },
        {
          name: "compare",
          about: "Render a labeled contact sheet (or folder of variants, or fullscreen --view) comparing algorithms, presets, or palettes",
          args: [],
        },
        { name: "batch", about: "Dither multiple input images in parallel into an output directory", args: [] },
        { name: "diff", about: "Count, locate and highlight changed pixels between two images or consecutive animation frames", args: [] },
        { name: "inspect", about: "Analyze an image (dimensions, luminance, dominant colors) and recommend dithering commands", args: [] },
        { name: "list", about: "List available algorithms, palettes, presets, generators, or formats", args: [] },
        { name: "update", about: "Update dith to the latest GitHub Release binary (and refresh agent skills)", args: [] },
        {
          name: "capabilities",
          about: "Dump a complete self-describing JSON manifest of all commands, options, ranges, presets, and palettes",
          args: [],
        },
        { name: "help", about: "Print this message or the help of the given subcommand(s)", args: [] },
      ],
    },
  ],
};
