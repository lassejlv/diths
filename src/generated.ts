// Catalogs, option types and defaults for the public API. Edit by hand; the tables in README.md and llms.txt mirror them.

import type { Recipe } from "./types.ts";

/** Built-in presets. `presets()` returns each with its description and recipe. */
export type Preset = "blueprint" | "crt-amber" | "editorial-print" | "film-stipple" | "gameboy" | "halftone-zine" | "lo-fi-photo" | "mac-classic" | "manga" | "phosphor" | "pico8" | "risograph" | "risograph-duo" | "risograph-red" | "vapor-mesh" | "woodcut";
/** Dither algorithms. `algorithms()` describes each. */
export type Algorithm = "floyd-steinberg" | "atkinson" | "jarvis-judice-ninke" | "stucki" | "burkes" | "sierra" | "sierra-two-row" | "sierra-lite" | "ostromoukhov" | "bayer2" | "bayer4" | "bayer8" | "bayer16" | "halftone" | "clustered-dot" | "diagonal-lines" | "horizontal-lines" | "vertical-lines" | "crosshatch" | "blue-noise" | "ign" | "riemersma" | "random" | "threshold";
/** Built-in palettes, plus `grayN` for N evenly spaced grays. `palettes()` lists their colors. */
export type Palette = "bw" | "mac-1bit" | "newsprint" | "ink-cream" | "risograph-blue" | "risograph-red" | "risograph-duo" | "blueprint" | "sepia" | "amber-crt" | "phosphor-green" | "gameboy" | "gameboy-pocket" | "cobalt-sand" | "vermilion-paper" | "forest-mint" | "sunset-dusk" | "cyber-magenta" | "cga" | "c64" | "pico8" | "nord" | "gruvbox" | "catppuccin" | "cmyk" | "gray4" | "gray8" | "rgb332" | "web216" | `gray${number}`;
/** Procedural generators for `generate()`. `generators()` describes each. */
export type Generator = "linear-gradient" | "radial-gradient" | "mesh" | "sphere" | "waves" | "noise" | "rings" | "plasma" | "checkerboard" | "inflate";
/** `oklab`: Linear-light diffusion with perceptual Oklab palette matching (most accurate tones). `linear`: Physically linear RGB diffusion and Euclidean distance. `srgb`: Classic gamma-encoded sRGB arithmetic (authentic retro behavior). */
export type ColorSpace = "oklab" | "linear" | "srgb";
export type Fit = "contain" | "cover" | "stretch";
export type AlphaMode = "preserve" | "flatten" | "threshold" | "dither";
export type SvgShape = "rect" | "circle" | "dot";

/** Options for `dither()` and `generate()`: every field is optional. */
export interface DitherOptions {
  /** Start from a built-in preset (see `presets()`). It replaces `recipe`, and every other option overrides it. Default: unset. */
  preset?: Preset;
  /** Base settings: a recipe object or its JSON text, as `result.recipe` gives it. Missing fields take the defaults. Default: unset. */
  recipe?: Recipe | string;
  /** Dithering algorithm (see `algorithms()`). Default `"floyd-steinberg"`. recipe `dither.algorithm`. */
  algorithm?: Algorithm;
  /** Built-in palette id (see `palettes()`), or `grayN` for N gray levels. Default `"bw"`. */
  palette?: Palette;
  /** Custom palette as hex colors: `"#111111,#f5efe6"` or `["#111", "#eee"]`. Wins over `palette`. Default: unset. */
  colors?: string | string[];
  /** Extracts N perceptual colors from the image using Oklab k-means++. Range `2..=64`. Default: unset. */
  autoPalette?: number;
  /** Color space for error diffusion and nearest-color matching. Default `"oklab"`. recipe `dither.color_space`. */
  colorSpace?: ColorSpace;
  /** Scales error diffusion or ordered screen amplitude. Range `0.0..=1.5`. Default `1`. recipe `dither.strength`. */
  strength?: number;
  /** Alternate scan direction each row for error diffusion. Default `true`. recipe `dither.serpentine`. */
  serpentine?: boolean;
  /** Shifts dither threshold darker (<0) or lighter (>0) Range `-0.5..=0.5`. Default `0`. recipe `dither.bias`. */
  bias?: number;
  /** Injects seeded jitter to break regular patterns or banding. Range `0.0..=0.5`. Default `0`. recipe `dither.noise`. */
  noise?: number;
  /** Enlarges ordered/halftone/blue-noise screen cells. Range `1..=32`. Default `1`. recipe `dither.pattern_scale`. */
  patternScale?: number;
  /** Shift of ordered and halftone screens in pixels, `[x, y]`. Default `[0,0]`. recipe `dither.pattern_offset`. */
  patternOffset?: [number, number];
  /** Deterministic seed for blue-noise, random, ign, noise and auto-palette. Default `42`. recipe `dither.seed`. */
  seed?: number;
  /** Tones darker than this luminance become solid ink (the darkest palette color) instead of dots. Range `0.0..=1.0`. Default: unset. recipe `dither.ink_below`. */
  inkBelow?: number;
  /** Tones lighter than this luminance stay clean paper (the lightest palette color), so skies get no stray dots. Range `0.0..=1.0`. Default: unset. recipe `dither.paper_above`. */
  paperAbove?: number;
  /** Finds the source's outlines and draws them as solid ink; higher values pick up fainter lines. Range `0.0..=1.0`. Default: unset. recipe `dither.ink_lines`. */
  inkLines?: number;
  /** Target output width in pixels. Default: unset. recipe `preprocess.width`. */
  width?: number;
  /** Target output height in pixels. Default: unset. recipe `preprocess.height`. */
  height?: number;
  /** Cap the longest side at N pixels, keeping the aspect ratio. Default: unset. recipe `preprocess.max_dim`. */
  maxDim?: number;
  /** Uniform resize multiplier, for example 0.5 or 2. Default: unset. recipe `preprocess.scale`. */
  scale?: number;
  /** How to fit when both `width` and `height` are set. Default `"contain"`. recipe `preprocess.fit`. */
  fit?: Fit;
  /** Downscales before dithering then nearest-upscales for crisp chunky pixels. Range `1..=64`. Default `1`. recipe `preprocess.pixel_size`. */
  pixelSize?: number;
  /** Linear brightness shift before dithering. Range `-1.0..=1.0`. Default `0`. recipe `preprocess.brightness`. */
  brightness?: number;
  /** Contrast curve around midtones before dithering. Range `-1.0..=1.0`. Default `0`. recipe `preprocess.contrast`. */
  contrast?: number;
  /** Midtone gamma (<1 brightens, >1 darkens) Range `0.1..=5.0`. Default `1`. recipe `preprocess.gamma`. */
  gamma?: number;
  /** Color saturation multiplier in linear light. Range `0.0..=3.0`. Default `1`. recipe `preprocess.saturation`. */
  saturation?: number;
  /** Unsharp mask intensity before dithering (great for 1-bit edges) Range `0.0..=5.0`. Default `0`. recipe `preprocess.sharpen`. */
  sharpen?: number;
  /** Pre-dither Gaussian blur sigma to calm sensor noise. Range `0.0..=20.0`. Default `0`. recipe `preprocess.blur`. */
  blur?: number;
  /** Stretch the luminance histogram (1st to 99th percentile) before dithering. Default `false`. recipe `preprocess.auto_levels`. */
  autoLevels?: boolean;
  /** Convert to perceptual grayscale before dithering. Default `false`. recipe `preprocess.grayscale`. */
  grayscale?: boolean;
  /** Invert tones before dithering. Default `false`. recipe `preprocess.invert`. */
  invert?: boolean;
  /** How transparency is handled. Default `"preserve"`. recipe `preprocess.alpha_mode`. */
  alphaMode?: AlphaMode;
  /** Hex color transparent pixels are flattened onto with `alphaMode: "flatten"`. Default `"#ffffff"`. recipe `preprocess.background`. */
  background?: string;
  /** Vector primitive for `toSVG()`. Default `"rect"`. recipe `export.svg_shape`. */
  svgShape?: SvgShape;
  /** Leave the dominant background color out of `toSVG()`. Default `false`. recipe `export.svg_skip_bg`. */
  svgSkipBg?: boolean;
  /** Smallest lossless PNG from `toPNG()` (palette, filter and Zopfli search); pixels are identical. Default `false`. recipe `export.optimize`. */
  optimize?: boolean;
}

/** Options for `generate()`: the dither options plus the canvas and pattern options. */
export interface GenerateOptions extends DitherOptions {
  /** Canvas width in pixels; `width` does the same, and setting both is an error. Default `640`. generator `width`. */
  canvasWidth?: number;
  /** Canvas height in pixels; `height` does the same, and setting both is an error. Default `480`. generator `height`. */
  canvasHeight?: number;
  /** Direction or light angle in degrees. Default `135`. generator `angle`. */
  angle?: number;
  /** Pattern frequency or scale factor. Default `1`. generator `frequency`. */
  frequency?: number;
  /** Source gradient stops as hex colors, interpolated in Oklab. Default `"#0a0a0d,#f7f7f9"`. generator `stops`. */
  stops?: string | string[];
  /** Loop phase in [0, 1): one frame of a seamless loop. Default `0`. generator `phase`. */
  phase?: number;
  /** Scales how far procedural motion travels with `phase` (0 = still, 2 = dramatic). Default `1`. generator `motion_amplitude`. */
  motionAmplitude?: number;
  /** Inflate: how puffed up the surface is (1.0 turns a disc into a hemisphere) Range `0.05..=4.0`. Default `1.0`. generator `inflate.depth`. */
  depth?: number;
  /** Inflate: strength of the glossy highlight. Range `0.0..=2.0`. Default `0.42`. generator `inflate.specular`. */
  specular?: number;
  /** Inflate: strength of the rim light along the outline. Range `0.0..=2.0`. Default `0.28`. generator `inflate.rim`. */
  rim?: number;
  /** Inflate: floor brightness of surfaces facing away from the light. Range `0.0..=1.0`. Default `0.08`. generator `inflate.ambient`. */
  ambient?: number;
  /** Inflate: smooth-union width that melts several shapes into one body. Range `0..=512`. Default `0`. generator `inflate.blend`. */
  blend?: number;
  /** Inflate: darkness of a soft elliptical shadow under the shape (0 = none). Range `0.0..=1.0`. Default `0`. generator `inflate.ground_shadow`. */
  groundShadow?: number;
}

/** @internal Option name to recipe path (dither options) or generator field (generate options). */
export const DITHER_FIELDS: Record<string, string | null> = {"preset":null,"recipe":null,"algorithm":"dither.algorithm","palette":"palette","colors":"palette","autoPalette":"palette","colorSpace":"dither.color_space","strength":"dither.strength","serpentine":"dither.serpentine","bias":"dither.bias","noise":"dither.noise","patternScale":"dither.pattern_scale","patternOffset":"dither.pattern_offset","seed":"dither.seed","inkBelow":"dither.ink_below","paperAbove":"dither.paper_above","inkLines":"dither.ink_lines","width":"preprocess.width","height":"preprocess.height","maxDim":"preprocess.max_dim","scale":"preprocess.scale","fit":"preprocess.fit","pixelSize":"preprocess.pixel_size","brightness":"preprocess.brightness","contrast":"preprocess.contrast","gamma":"preprocess.gamma","saturation":"preprocess.saturation","sharpen":"preprocess.sharpen","blur":"preprocess.blur","autoLevels":"preprocess.auto_levels","grayscale":"preprocess.grayscale","invert":"preprocess.invert","alphaMode":"preprocess.alpha_mode","background":"preprocess.background","svgShape":"export.svg_shape","svgSkipBg":"export.svg_skip_bg","optimize":"export.optimize"};
/** @internal */
export const GENERATE_FIELDS: Record<string, string> = {"canvasWidth":"width","canvasHeight":"height","angle":"angle","frequency":"frequency","stops":"stops","phase":"phase","motionAmplitude":"motion_amplitude","depth":"inflate.depth","specular":"inflate.specular","rim":"inflate.rim","ambient":"inflate.ambient","blend":"inflate.blend","groundShadow":"inflate.ground_shadow"};
/** @internal Allowed values of the enum options, for errors with `validValues`. */
export const CHOICES: Record<string, readonly string[]> = {"algorithm":["floyd-steinberg","atkinson","jarvis-judice-ninke","stucki","burkes","sierra","sierra-two-row","sierra-lite","ostromoukhov","bayer2","bayer4","bayer8","bayer16","halftone","clustered-dot","diagonal-lines","horizontal-lines","vertical-lines","crosshatch","blue-noise","ign","riemersma","random","threshold"],"colorSpace":["oklab","linear","srgb"],"fit":["contain","cover","stretch"],"alphaMode":["preserve","flatten","threshold","dither"],"svgShape":["rect","circle","dot"]};
/** @internal */
export const GENERATORS: readonly string[] = ["linear-gradient","radial-gradient","mesh","sphere","waves","noise","rings","plasma","checkerboard","inflate"];
