---
name: dith
description: >-
  Craft deterministic dithered images, vector SVGs, and procedural dither art from JavaScript or TypeScript with the diths npm library (browsers, Node, Bun, Deno, Cloudflare Workers).
  Use when code needs to dither photos, logos, or other assets; generate procedural dither graphics (hero backgrounds, orbs, mesh gradients, textures) with no input image;
  make 1-bit, Risograph, halftone, manga screentone, Game Boy, PICO-8, CRT, or other retro/print looks; apply exact brand palettes;
  export PNG, GIF, SVG, WebP, or canvas output; or save reusable, replayable JSON recipes.
---

# diths

`diths` is a deterministic dithering library in pure TypeScript: no native code, zero dependencies, ESM only, fully typed. One call, `dither(input, options)`, returns the pixels plus encoders. The same input and options always produce the same pixels and the same file bytes, in every runtime.

## Setup

```sh
npm install diths     # or: bun add diths, deno add npm:diths
```

```ts
import { dither, generate, recipe, presets, palettes, algorithms, generators, DithError } from "diths";
```

Nothing needs loading or configuring. It runs as is in bundlers (Vite and others), a plain `<script type="module">`, Node 20.16 or newer, Bun, Deno (with read permission for local files), and Cloudflare Workers. All functions are async, and so are the encoders (`await out.toPNG()`); the result's fields, `toImageData()` and `drawTo()` are synchronous.

Do not rely on memorized catalogs when the exact set matters. Ask the library: `await presets()`, `await algorithms()`, `await palettes()`, `await generators()`. The TypeScript types `Preset`, `Algorithm`, `Palette`, and `Generator` are the same lists as string unions, so the editor autocompletes them.

## Core workflow

1. **Pick the input.** `dither()` takes encoded image bytes (`Uint8Array`, `ArrayBuffer`, `Blob`, `File`, `Response`), RGBA pixels (`ImageData`, `{ data, width, height }`, or a previous result), a URL string or `URL` (fetched), a file path on Node, Bun, and Deno, or in browsers an `<img>`, `<canvas>`, `<video>`, `ImageBitmap`, `OffscreenCanvas`, or `VideoFrame`. With no input image, use `generate(kind, options)`.
2. **Pick a starting point** from the [style guide](#choose-a-look) below. When the direction is open, render a few candidates and look at them before committing (see the contact-sheet recipe in [references/recipes.md](references/recipes.md#compare-looks-side-by-side)).
3. **Render.**
   ```ts
   const out = await dither(bytes, { preset: "risograph", maxDim: 1200 });
   await writeFile("out.png", await out.toPNG());
   ```
   A bare preset name works too: `await dither(bytes, "mac-classic")`.
4. **Verify before reporting success.** See [Verify the result](#verify-the-result).
5. **Make it reproducible** when the look will be reused: store `out.recipe` as JSON and replay it with `dither(input, { recipe })` (see [references/recipes.md](references/recipes.md#freeze-a-look-as-a-recipe-and-replay-it)).

## Choose a look

Start from a preset, then override individual options. Explicit options always win over the preset: `{ preset: "risograph", contrast: 0.2 }`.

| Goal | Start with | Notes |
| --- | --- | --- |
| Classic 1-bit Mac / editorial portrait | `{ preset: "mac-classic" }` (atkinson) | Atkinson drops 2/8 of the error, so highlights stay airy. Add `sharpen: 0.4` on soft photos. |
| Refined monochrome print / newspaper | `{ preset: "editorial-print" }` (ostromoukhov) | Smoothest gradients of the error-diffusion family. |
| Filmic stipple, no grid artifacts | `{ preset: "film-stipple" }` (blue-noise) | Best general modern look. |
| Risograph poster | `{ preset: "risograph" }`, `"risograph-red"`, `"risograph-duo"` | Duotone and two-drum overprint looks on warm paper. |
| Comic / zine halftone | `{ preset: "halftone-zine" }` | Pair with `toSVG({ svgShape: "circle" })` for vector dots. |
| Manga / screentone from an illustration | `{ preset: "manga" }` | Solid black outlines and shadows, halftone mid-tones, clean white highlights. Render at the final size and check a 1:1 crop. Tune with `inkBelow`, `inkLines`, `paperAbove`. |
| Game Boy / pixel art | `{ preset: "gameboy" }`, `"pico8"` | Ordered Bayer plus chunky `pixelSize`. |
| CRT / terminal glow | `{ preset: "crt-amber" }`, `"phosphor"` | Dark-key images suit these best. |
| Engraving / woodcut | `{ preset: "woodcut" }`, or `{ algorithm: "crosshatch" }` | Line screens; tune with `patternScale`. |
| Blueprint / technical | `{ preset: "blueprint" }` | Prussian blue and chalk duotone. |
| Keep the photo's own colors | `{ preset: "lo-fi-photo" }` or `{ autoPalette: 8 }` | Extracts N Oklab colors (2 to 64) from the image. |
| Exact brand colors | `{ colors: ["#0f172a", "#2563eb", "#f5efe6"] }` | Combine with any algorithm or preset. A comma-separated string works too. |
| Neon hero gradients / dark UI | `generate("mesh", { preset: "vapor-mesh" })` | No input image. |

[references/catalog.md](references/catalog.md) has every preset, palette, algorithm, and generator with when to use each.

## Craft rules

- **Tone before dithering.** Dithering amplifies flat or muddy input.
  - Flat, low-contrast image or a narrow tonal range: add `autoLevels: true` or `contrast: 0.1..0.3`.
  - Soft photo going to 1-bit or Atkinson: `sharpen: 0.3..0.6`.
  - Dark midtones: `gamma: 0.7..0.9` (values under 1 brighten). Bright, washed-out input: `gamma: 1.2..1.5`.
  - Nudging overall density: `bias` (negative is darker, positive is lighter, range ±0.5).
- **Size first.** Cap with `maxDim` (or `width` and `height` plus `fit: "contain" | "cover" | "stretch"`). Dither patterns are per pixel, so a dithered image must never be resized afterwards. Render at the final display size instead. In a browser, draw the result with `drawTo(canvas, { scale: 2 })` (whole-number scale only) or CSS `image-rendering: pixelated`.
- **Chunky pixels.** `pixelSize: N` downsamples, dithers, then nearest-upscales, so output dimensions are unchanged.
- **Solid ink and clean paper.** Any algorithm dithers every tone into dots. For print looks (manga, comics, zines, woodcut, Risograph) add `inkBelow: 0.15..0.3` so deep shadows print as solid ink, `paperAbove: 0.85..0.95` so skies and highlights stay clean paper, and `inkLines: 0.3..0.8` to trace the source's outlines in solid ink (higher picks up fainter lines). Ink is the darkest palette color and paper the lightest. Outlines need line art at a decent resolution; they are tuned for images around 3000 px wide and scale with size.
- **Ordered screen size.** `patternScale: 2..4` enlarges Bayer, halftone, line, and blue-noise cells for bolder, more graphic texture.
- **Color space.** Keep the default `"oklab"`. Use `"srgb"` only to mimic legacy hardware math; `"linear"` is physically linear light.
- **Seeds.** Stochastic algorithms (`blue-noise`, `random`, `ign`), `noise`, and `autoPalette` use `seed` (default 42). Change the seed for variations and keep it fixed for reproducibility.
- **Transparency.** Logos and icons with alpha: `alphaMode: "preserve"` keeps the alpha channel (the default), `"threshold"` gives a crisp 1-bit mask, `"dither"` gives a stippled fade, and `"flatten"` with `background: "#hex"` composites onto a color.
- **Turning off preset parts.** Most monochrome presets turn on `grayscale` and `autoLevels`. Pass `grayscale: false`, `autoLevels: false`, or `serpentine: false` to disable what a preset turned on.
- **Presets on procedural sources.** Presets are tuned for photos. In `generate()` they skip their auto-levels, contrast, and sharpen, because those clip clean gradients into flat patches. Pass those options explicitly to apply them anyway.
- **Procedural colors.** Without `stops`, generators use a plain near-black to near-white ramp. Pass `stops` to choose the source tones deliberately; it usually looks better, especially with a colored palette. `stops` colors the source image; the dither palette (`palette`, `colors`, or the preset's palette) decides the final ink colors, so pass the same hexes to `colors` to keep the stops' hues.

## Output formats

Encoding is a method on the result, not an option of `dither()`.

| Call | Gives |
| --- | --- |
| `await out.toPNG()` | `Uint8Array`. The default and almost always the right choice: lossless, pixel-exact, indexed at the smallest bit depth the palette allows. |
| `await out.toGIF()` | `Uint8Array`, a single frame, quantized to 256 colors when the image has more. |
| `await out.toSVG(options?)` | A string of vector shapes. `svgShape` is `"rect"` (run-length merged rectangles, smallest), `"circle"` (halftone dots), or `"dot"` (inset dots). `svgSkipBg: true` drops the dominant background color for overlays. |
| `await out.encode(format)` | Bytes in `"png"`, `"gif"`, `"svg"`, `"webp"`, `"jpeg"`, `"bmp"`, or `"tiff"`. |
| `await out.toBlob(format?)`, `await out.toDataURL(format?)` | For downloads, uploads, and `<img src>`. Default `"png"`. |
| `out.toImageData()` | `ImageData` where the runtime has it, else `{ data, width, height }`. |
| `out.drawTo(canvas, { scale?, x?, y? })` | Paints pixels into a `<canvas>`, `OffscreenCanvas`, or 2D context with no encoding round trip. |

- Add `optimize: true` to the options when PNG size matters more than encode time: it searches palette orders and PNG filters and compresses with Zopfli, giving typically 3 to 25% smaller files with identical pixels, at several times the encode time.
- WebP is lossless, palette-indexed, and typically a bit smaller than PNG for dithered output, but slower to encode. BMP and TIFF are lossless but larger than PNG. JPEG destroys dither patterns, so never use it for dithered output unless asked.
- SVG grows with pixel count, and circles are much larger than rects, so keep `maxDim` around 120 to 320 for SVG. Set `svgShape` and `svgSkipBg` either in the `dither()` options or in the `toSVG()` call.
- `out.data` is plain RGBA, so a result can go straight back into `dither()` or into your own encoder.

## Determinism

- The same input and options give the same pixels in Node, Bun, Deno, Workers, and browsers, and `toPNG()`/`toGIF()` give the same bytes. Tests compare every runtime against reference hashes.
- This holds when the input is encoded bytes (PNG, JPEG, GIF first frame, WebP, BMP, TIFF) or RGBA pixels, because the library decodes those itself. A browser source (`<img>`, `<canvas>`, `<video>`, SVG, AVIF) is decoded by the browser, so its pixels can differ between browsers. For byte-exact output, pass bytes or pixels.
- Stochastic parts use `seed` (default 42). Fix it for reproducibility, change it for variations.
- `result.recipe` is the complete recipe a render used. Passing it back as `{ recipe }` to the same input reproduces the same pixels.

## Verify the result

Read the result rather than assuming success:

- `out.width` and `out.height` match the intent. `out.source` is the input size, `out.working` the size the dither ran at (smaller than the output when `pixelSize` is above 1).
- `out.palette` holds the palette as hex colors, and `out.histogram` is `{ hex, pixels, percent }[]` with `percent` from 0 to 100. If one color covers more than about 95% of pixels, the image is nearly blank: adjust `bias`, `gamma`, or `contrast`, or try `invert: true`.
- The encoded bytes are non-empty: `(await out.toPNG()).length > 0`.

```ts
const out = await dither(bytes, { preset: "mac-classic", maxDim: 800 });
const top = Math.max(...out.histogram.map((c) => c.percent));
if (top > 95) throw new Error("nearly blank: adjust bias, gamma or contrast");
```

When aesthetics matter, look at the output. Write the PNG to disk and open it with an image-viewing tool if you have one. For SVGs, render a PNG with the same options and view that.

## Errors

Every failure throws a `DithError` (`err instanceof DithError`) with:

- `code`: `INVALID_ARGUMENT` (out-of-range value with the range in the message, unknown option name, unknown choice, unreadable input), `UNKNOWN_PRESET`, `UNKNOWN_PALETTE`, `INVALID_HEX_COLOR`, `PALETTE_TOO_FEW_COLORS`, `INVALID_RECIPE_JSON`, or `RUNTIME_ERROR` (such as corrupt image data).
- `message`, and `suggestion` with the recovery step.
- `validValues`, when the accepted set is finite (preset names, algorithm names, and so on).
- `err.toJSON()` returns `{ status: "error", code, message, suggestion, valid_values? }`.

```ts
try {
  await dither(file, { preset: "mangaa" });
} catch (err) {
  if (!(err instanceof DithError)) throw err;
  err.code;        // "UNKNOWN_PRESET"
  err.validValues; // ["blueprint", "crt-amber", ..., "manga", ...]
}
```

A misspelt option name fails too and lists the valid names. Inputs that cannot be read (a `null` from `document.querySelector`, an `<img>` that failed to load, an empty file, a failed fetch or a Response with an error status) also give `INVALID_ARGUMENT` with a `suggestion`, and the original error is `err.cause`. Fix the option or input named in the message and retry.

## References

- [references/api.md](references/api.md): install, imports, inputs, every option group with ranges and defaults, results and encoders, errors, and runtime notes.
- [references/catalog.md](references/catalog.md): presets, palettes, algorithms, and generators, and when to choose each.
- [references/recipes.md](references/recipes.md): copy-ready code for common jobs (web hero, avatar, logo SVG, social card, browser canvas, Worker response, brand look, batch export, replaying recipes).
