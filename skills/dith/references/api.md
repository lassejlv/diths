# diths API reference

The whole public surface of the `diths` package. The type declarations in the package are the final authority; every option is typed with its range and default in the editor.

## Install and import

```sh
npm install diths     # or: bun add diths, deno add npm:diths
```

```ts
import { dither, generate, recipe, presets, palettes, algorithms, generators, DithError, DitherResult } from "diths";
import type { DitherOptions, GenerateOptions, Recipe, Preset, Algorithm, Palette, Generator } from "diths";
```

ESM only. In a browser without a bundler: `import { dither } from "./node_modules/diths/dist/index.js"` inside a `<script type="module">`, or from a CDN.

## Functions

| Call | Returns |
| --- | --- |
| `dither(input, options?)` | `Promise<DitherResult>`. `options` is a preset name or an options object. |
| `generate(kind, options?)` | `Promise<DitherResult>`: a procedural image of `kind` (see [catalog.md](catalog.md#generators)), dithered. |
| `recipe(options?)` | `Promise<Recipe>`: the complete recipe the options resolve to, without rendering. |
| `presets()` | `Promise<PresetInfo[]>`: `{ id, name, description, tags, algorithm, recipe }`. |
| `palettes()` | `Promise<PaletteInfo[]>`: `{ id, name, category, description, tags, colors }`. |
| `algorithms()` | `Promise<AlgorithmInfo[]>`: `{ id, name, category, description, best_for, supports_serpentine, supports_seed, temporally_stable }`. |
| `generators()` | `Promise<GeneratorInfo[]>`: `{ id, name, description, best_for, motion }`. |
| `connectWorker(worker)` | `DithWorker`: `{ dither, generate, terminate }`, the same calls run in a Web Worker whose file calls `serveWorker()`. |
| `serveWorker()` | Call once in a worker file; answers `connectWorker()` calls. |

`init()` still exists for code written against diths 0.8. It is not needed: nothing has to be loaded, and it ignores its options.

## Inputs

`dither(input)` accepts any of:

| Input | Notes |
| --- | --- |
| `ImageData`, `{ data, width, height }` | RGBA, 4 bytes per pixel, row by row. A previous `DitherResult` fits this shape. |
| `Uint8Array`, `ArrayBuffer`, any `ArrayBufferView`, `Blob`, `File`, `Response` | Encoded PNG, JPEG, GIF (first frame), WebP, BMP, or TIFF. |
| URL string or `URL` | `http(s):`, `data:`, and `blob:` URLs are fetched. |
| File path string or `file:` URL | Node, Bun, and Deno only; relative paths resolve against the working directory. |
| `HTMLImageElement`, `HTMLCanvasElement`, `HTMLVideoElement`, `ImageBitmap`, `OffscreenCanvas`, `VideoFrame` | Browsers only. An `<img>` is waited for until it loads; a video needs a frame. Cross-origin sources need CORS. |

Encoded formats outside PNG, JPEG, GIF, WebP, BMP, and TIFF (SVG, AVIF) decode only where the browser can; elsewhere they fail with `INVALID_ARGUMENT`. Decode them yourself and pass pixels.

## Options

`options` is a preset name (`dither(input, "manga")`) or an object. They layer in this order: `recipe` first, then `preset` (which replaces the recipe), then every other option on top. Palette precedence is `colors`, then `autoPalette`, then `palette`. Colors are hex strings (`"#111"`, `"#f5efe6"`, `"#rrggbbaa"` with alpha ignored), as an array or a comma-separated string. An unknown option name throws `INVALID_ARGUMENT` listing the valid names. `dither()` rejects the generator-only options below.

### Look: preset, recipe, palette

| Option | Type | Recipe field | Range | Default |
| --- | --- | --- | --- | --- |
| `preset` | `Preset` | | | |
| `recipe` | `Recipe \| string` (object or JSON text) | | | |
| `palette` | `Palette` (built-in id or `grayN`) | `palette` | | `"bw"` |
| `colors` | `string \| string[]` | `palette` | | |
| `autoPalette` | `number` | `palette` | `2..=64` | |

### Dither

| Option | Type | Recipe field | Range | Default |
| --- | --- | --- | --- | --- |
| `algorithm` | `Algorithm` | `dither.algorithm` | | `"floyd-steinberg"` |
| `colorSpace` | `"oklab" \| "linear" \| "srgb"` | `dither.color_space` | | `"oklab"` |
| `strength` | `number` | `dither.strength` | `0.0..=1.5` | `1` |
| `serpentine` | `boolean` | `dither.serpentine` | | `true` |
| `bias` | `number` | `dither.bias` | `-0.5..=0.5` | `0` |
| `noise` | `number` | `dither.noise` | `0.0..=0.5` | `0` |
| `patternScale` | `number` | `dither.pattern_scale` | `1..=32` | `1` |
| `patternOffset` | `[number, number]` | `dither.pattern_offset` | | `[0, 0]` |
| `seed` | `number` | `dither.seed` | | `42` |
| `inkBelow` | `number` | `dither.ink_below` | `0.0..=1.0` | unset |
| `paperAbove` | `number` | `dither.paper_above` | `0.0..=1.0` | unset |
| `inkLines` | `number` | `dither.ink_lines` | `0.0..=1.0` | unset |

`strength` scales error diffusion or ordered-screen amplitude. `patternScale` and `patternOffset` apply to ordered, halftone, line, and blue-noise screens. `inkBelow`, `paperAbove`, and `inkLines` are the print-look controls described in the [skill](../SKILL.md#craft-rules).

### Preprocess

| Option | Type | Recipe field | Range | Default |
| --- | --- | --- | --- | --- |
| `width` | `number` | `preprocess.width` | | unset |
| `height` | `number` | `preprocess.height` | | unset |
| `maxDim` | `number` | `preprocess.max_dim` | | unset |
| `scale` | `number` | `preprocess.scale` | | unset |
| `fit` | `"contain" \| "cover" \| "stretch"` | `preprocess.fit` | | `"contain"` |
| `pixelSize` | `number` | `preprocess.pixel_size` | `1..=64` | `1` |
| `brightness` | `number` | `preprocess.brightness` | `-1.0..=1.0` | `0` |
| `contrast` | `number` | `preprocess.contrast` | `-1.0..=1.0` | `0` |
| `gamma` | `number` | `preprocess.gamma` | `0.1..=5.0` | `1` |
| `saturation` | `number` | `preprocess.saturation` | `0.0..=3.0` | `1` |
| `sharpen` | `number` | `preprocess.sharpen` | `0.0..=5.0` | `0` |
| `blur` | `number` | `preprocess.blur` | `0.0..=20.0` | `0` |
| `autoLevels` | `boolean` | `preprocess.auto_levels` | | `false` |
| `grayscale` | `boolean` | `preprocess.grayscale` | | `false` |
| `invert` | `boolean` | `preprocess.invert` | | `false` |
| `alphaMode` | `"preserve" \| "flatten" \| "threshold" \| "dither"` | `preprocess.alpha_mode` | | `"preserve"` |
| `background` | `string` (hex) | `preprocess.background` | | `"#ffffff"` |

`width` and `height` with `fit` set an exact size; `maxDim` caps the longest side keeping the aspect ratio; `scale` is a uniform multiplier (`0.5`, `2`). `pixelSize` downsamples, dithers, then nearest-upscales. `gamma` below 1 brightens. `background` is the color transparent pixels flatten onto with `alphaMode: "flatten"`.

### Export

| Option | Type | Recipe field | Default |
| --- | --- | --- | --- |
| `svgShape` | `"rect" \| "circle" \| "dot"` | `export.svg_shape` | `"rect"` |
| `svgSkipBg` | `boolean` | `export.svg_skip_bg` | `false` |
| `optimize` | `boolean` | `export.optimize` | `false` |

These set the defaults of `toSVG()` and `toPNG()` for that result. `toSVG({ svgShape, svgSkipBg })` overrides them per call. `optimize` makes `toPNG()` search palette orders and filters and use Zopfli: the smallest lossless PNG, identical pixels, several times the encode time.

### Generator-only options (`generate()`)

`generate(kind, options)` takes everything above plus:

| Option | Type | Range | Default |
| --- | --- | --- | --- |
| `canvasWidth` | `number` | 1..=16384 | `640` |
| `canvasHeight` | `number` | 1..=16384 | `480` |
| `angle` | `number` (degrees) | | `135` |
| `frequency` | `number` | | `1` |
| `stops` | `string \| string[]` (hex) | | `"#0a0a0d,#f7f7f9"` |
| `phase` | `number` | `[0, 1)` | `0` |
| `motionAmplitude` | `number` | | `1` |
| `depth` | `number` | `0.05..=4.0` | `1.0` |
| `specular` | `number` | `0.0..=2.0` | `0.42` |
| `rim` | `number` | `0.0..=2.0` | `0.28` |
| `ambient` | `number` | `0.0..=1.0` | `0.08` |
| `blend` | `number` | `0..=512` | `0` |
| `groundShadow` | `number` | `0.0..=1.0` | `0` |

- `width` and `height` win over `canvasWidth` and `canvasHeight` when set.
- `stops` are the source colors, interpolated in Oklab, before the dither palette applies.
- `phase` selects where in the pattern's cycle to draw (a different still of the same pattern); `motionAmplitude` scales how far the pattern moves with it (0 is still, 2 is dramatic).
- `depth`, `specular`, `rim`, `ambient`, `blend`, and `groundShadow` shape the lit surface of the `inflate` generator. Raise `ambient` or lower `depth` for a lighter, airier drawing.
- A preset in `generate()` skips its auto-levels, contrast, and sharpen; pass them explicitly to keep them.
- An unknown generator name throws `INVALID_ARGUMENT` with `validValues`.

## Results

`DitherResult` is `{ data, width, height }` plus:

| Member | |
| --- | --- |
| `data` | `Uint8ClampedArray` RGBA, 4 bytes per pixel, row by row. |
| `palette` | The palette as hex colors. |
| `histogram` | `{ hex, pixels, percent }[]`: how many pixels use each color; `percent` is 0 to 100. |
| `source` | `{ width, height }` of the input. |
| `working` | `{ width, height }` the dither ran at (smaller than the output with `pixelSize`). |
| `recipe` | The complete recipe used. `dither(input, { recipe })` with it gives the same pixels. |
| `toPNG()` | `Uint8Array` PNG, indexed when the palette allows. |
| `toGIF()` | `Uint8Array` GIF, single frame, quantized to 256 colors when needed. |
| `toSVG(options?)` | SVG string; `options` is `{ svgShape?, svgSkipBg? }`. |
| `encode(format, options?)` | `Uint8Array` in `"png"`, `"gif"`, `"svg"`, `"webp"`, `"jpeg"`, `"bmp"`, or `"tiff"`. WebP is lossless. JPEG drops alpha. |
| `toBlob(format?)` | `Blob` with the right MIME type; default `"png"`. |
| `toDataURL(format?)` | `data:` URL for `<img src>` and CSS; default `"png"`. |
| `toImageData()` | `ImageData` where the runtime has it (browsers, Deno), else `{ data, width, height }`. |
| `drawTo(target, { scale?, x?, y? })` | Paints into a `<canvas>` (resized to fit), an `OffscreenCanvas`, or a 2D context (at `x`, `y`), crisp at a whole-number `scale`. |

## Recipes as data

A recipe is plain JSON. `result.recipe` and `await recipe(options)` return the complete one, shaped like this (every field optional on input; missing ones take the defaults):

```ts
{
  preset?: string | null,                    // label only; use the `preset` option to load one
  palette?: { mode: "builtin", value: Palette } | { mode: "colors", value: { r, g, b }[] } | { mode: "adaptive", value: number },
  dither?: { algorithm, color_space, strength, serpentine, bias, noise, pattern_scale, pattern_offset, seed, ink_below, paper_above, ink_lines },
  preprocess?: { width, height, max_dim, scale, fit, pixel_size, brightness, contrast, gamma, saturation, sharpen, blur, auto_levels, grayscale, invert, alpha_mode, background: { r, g, b } },
  export?: { svg_shape, svg_skip_bg, optimize },
}
```

Recipe field names are snake_case; option names are camelCase. The `recipe` option accepts the object or its JSON text. `await recipe("manga")` resolves a preset name to its complete recipe.

## Errors

`DithError` extends `Error`: `code`, `message`, `suggestion`, optional `validValues`, optional `cause`, and `toJSON()` returning `{ status: "error", code, message, suggestion, valid_values? }`. Codes: `INVALID_ARGUMENT`, `UNKNOWN_PRESET`, `UNKNOWN_PALETTE`, `INVALID_HEX_COLOR`, `PALETTE_TOO_FEW_COLORS`, `INVALID_RECIPE_JSON`, `INVALID_ASSET`, `PALETTE_IO_ERROR`, `RUNTIME_ERROR`. Anything else thrown inside the library is wrapped as `RUNTIME_ERROR` with the original as `cause`.

## Runtime notes

| Runtime | Encoded images are decoded by | Notes |
| --- | --- | --- |
| Browsers and web workers | The library's own decoders for PNG, JPEG, GIF, WebP, BMP, TIFF; the browser for anything else (SVG, AVIF) | DOM sources are read through a canvas. |
| Node 20.16 or newer, Bun | The library's own decoders | File paths and `file:` URLs are read from disk. |
| Deno 2 | The library's own decoders | Needs read permission for local files. |
| Cloudflare Workers | The library's own decoders | No file system: pass bytes, a `Response`, or a URL. |

- One build of plain ES modules, no WebAssembly, no runtime dependencies, nothing to configure.
- The decoders produce the same pixels in every runtime (JPEG and translucent PNG included), so the same bytes in give the same bytes out everywhere.
- The main module is about 510 KB unminified (about 145 KB gzipped); the JPEG, WebP, BMP and TIFF decoders and the generators load the first time they are needed.
- Dithering is CPU work. In a browser, run large images through `connectWorker()` so the page stays responsive.
