# diths

Deterministic dithering for browsers, Node, Bun, Deno and Cloudflare Workers: the whole engine in pure TypeScript behind one typed call, with zero dependencies. The same input and options give the same pixels in every runtime, byte for byte.

```bash
npm install diths   # or: bun add diths, deno add npm:diths
```

**Browser**

```html
<script type="module">
  import { dither } from "./node_modules/diths/dist/index.js"; // or your bundler, or a CDN
  const out = await dither(document.querySelector("img"), { preset: "manga" });
  document.body.append(Object.assign(new Image(), { src: out.toDataURL() }));
</script>
```

**Node, Bun, Deno**

```js
import { dither } from "diths";
import { writeFile } from "node:fs/promises";
const out = await dither("photo.jpg", { preset: "risograph", maxDim: 960 });
await writeFile("out.png", out.toPNG());
```

[llms.txt](llms.txt) is this whole API on one page for agents.

## API

| Call | Returns |
| --- | --- |
| `dither(input, options?)` | `Promise<DitherResult>`. `options` is a preset name or an options object. |
| `generate(kind, options?)` | `Promise<DitherResult>`: a procedural image (`sphere`, `mesh`, `noise`, ...) dithered. |
| `recipe(options?)` | `Promise<Recipe>`: the complete recipe the options resolve to. |
| `presets()`, `palettes()`, `algorithms()`, `generators()` | The catalogs of built-in presets, palettes, algorithms and generators. |
| `init()` | Not needed: there is nothing to load. Kept for code written for 0.8; resolves to `{ version, formats, decoders }` and ignores its options. |

**Inputs.** `input` is any of: `ImageData` or `{ data, width, height }` RGBA pixels (a previous result works too); encoded PNG, JPEG, GIF, WebP, BMP or TIFF as `Uint8Array`, `ArrayBuffer`, `Blob`, `File` or `Response`; a URL string or `URL`, which is fetched, or on Node, Bun and Deno a file path or `file:` URL, which is read; and in browsers `HTMLImageElement`, `HTMLCanvasElement`, `HTMLVideoElement`, `ImageBitmap`, `OffscreenCanvas` or `VideoFrame`.

**`DitherResult`** is `{ data, width, height }` pixels plus:

| Member | |
| --- | --- |
| `palette`, `histogram` | Hex colors, and how many pixels use each. |
| `source`, `working` | Input size, and the size the dither ran at (smaller with `pixelSize`). |
| `recipe` | The complete recipe used. `dither(input, { recipe })` gives the same pixels. |
| `toPNG()`, `toGIF()` | `Uint8Array` file bytes, identical on every runtime. |
| `toSVG(options?)` | An SVG string; `{ svgShape: "circle" }` for halftone dots. |
| `toImageData()` | `ImageData` where the runtime has it (browsers, Deno), else `{ data, width, height }`. |
| `drawTo(canvas, { scale?, x?, y? })` | Paints the pixels into a `<canvas>`, `OffscreenCanvas` or 2D context, crisp at a whole-number scale; a canvas is resized to fit. |
| `toBlob(format?)`, `toDataURL(format?)` | For downloads, uploads and `<img src>`. `format` is `"png"` (default), `"gif"`, `"svg"`, `"webp"`, `"jpeg"`, `"bmp"` or `"tiff"`. |
| `encode(format)` | Bytes in any of those formats, identical on every runtime. |

**Errors.** Every failure is a `DithError` with the fields `code` (`INVALID_ARGUMENT`, `UNKNOWN_PRESET`, `UNKNOWN_PALETTE`, `INVALID_HEX_COLOR`, `INVALID_RECIPE_JSON`, `RUNTIME_ERROR`, ...), `message`, `suggestion` and, when the set is known, `validValues`. A misspelt option fails too, listing the valid names. Inputs that cannot be read fail the same way, never as a raw `DOMException` or `TypeError`: a `null` from `document.querySelector`, an `<img>` that failed to load (the message names its `src`), an empty or non-image file, a failed fetch or a Response with an error status all give `INVALID_ARGUMENT` with a `suggestion` and the original error as `err.cause`. `err.toJSON()` is the envelope itself.

```js
try {
  await dither(file, { preset: "mangaa" });
} catch (err) {
  err.code;        // "UNKNOWN_PRESET"
  err.validValues; // ["blueprint", "crt-amber", ..., "manga", ...]
}
```

## Options

Options are camelCase names: `pixelSize: 3`, `serpentine: false`, and `colors: "#111,#eee"` or `colors: ["#111", "#eee"]`. They layer in a fixed order: `recipe` first, then `preset`, which replaces it, then every other option on top. Every option is typed, with its range and default in the editor; presets, palettes, algorithms and generators are string unions. This table and the types are generated from `oracle/capabilities.json` by `bun run gen`.

<!-- options:start -->
| Option | Type | Recipe field | Range | Default |
| --- | --- | --- | --- | --- |
| `preset` | `Preset` |  |  |  |
| `recipe` | `Recipe \| string` |  |  |  |
| `algorithm` | `Algorithm` | `dither.algorithm` |  | `"floyd-steinberg"` |
| `palette` | `Palette` | `palette` |  | `"bw"` |
| `colors` | `string \| string[]` | `palette` |  |  |
| `autoPalette` | `number` | `palette` | `2..=64` |  |
| `colorSpace` | `ColorSpace` | `dither.color_space` |  | `"oklab"` |
| `strength` | `number` | `dither.strength` | `0.0..=1.5` | `1` |
| `serpentine` | `boolean` | `dither.serpentine` |  | `true` |
| `bias` | `number` | `dither.bias` | `-0.5..=0.5` | `0` |
| `noise` | `number` | `dither.noise` | `0.0..=0.5` | `0` |
| `patternScale` | `number` | `dither.pattern_scale` | `1..=32` | `1` |
| `patternOffset` | `[number, number]` | `dither.pattern_offset` |  | `[0,0]` |
| `seed` | `number` | `dither.seed` |  | `42` |
| `inkBelow` | `number` | `dither.ink_below` | `0.0..=1.0` |  |
| `paperAbove` | `number` | `dither.paper_above` | `0.0..=1.0` |  |
| `inkLines` | `number` | `dither.ink_lines` | `0.0..=1.0` |  |
| `width` | `number` | `preprocess.width` |  |  |
| `height` | `number` | `preprocess.height` |  |  |
| `maxDim` | `number` | `preprocess.max_dim` |  |  |
| `scale` | `number` | `preprocess.scale` |  |  |
| `fit` | `Fit` | `preprocess.fit` |  | `"contain"` |
| `pixelSize` | `number` | `preprocess.pixel_size` | `1..=64` | `1` |
| `brightness` | `number` | `preprocess.brightness` | `-1.0..=1.0` | `0` |
| `contrast` | `number` | `preprocess.contrast` | `-1.0..=1.0` | `0` |
| `gamma` | `number` | `preprocess.gamma` | `0.1..=5.0` | `1` |
| `saturation` | `number` | `preprocess.saturation` | `0.0..=3.0` | `1` |
| `sharpen` | `number` | `preprocess.sharpen` | `0.0..=5.0` | `0` |
| `blur` | `number` | `preprocess.blur` | `0.0..=20.0` | `0` |
| `autoLevels` | `boolean` | `preprocess.auto_levels` |  | `false` |
| `grayscale` | `boolean` | `preprocess.grayscale` |  | `false` |
| `invert` | `boolean` | `preprocess.invert` |  | `false` |
| `alphaMode` | `AlphaMode` | `preprocess.alpha_mode` |  | `"preserve"` |
| `background` | `string` | `preprocess.background` |  | `"#ffffff"` |
| `svgShape` | `SvgShape` | `export.svg_shape` |  | `"rect"` |
| `svgSkipBg` | `boolean` | `export.svg_skip_bg` |  | `false` |
| `optimize` | `boolean` | `export.optimize` |  | `false` |

`generate(kind, options)` also takes:

| Option | Type | Recipe field | Range | Default |
| --- | --- | --- | --- | --- |
| `canvasWidth` | `number` | `width` (generator) |  | `640` |
| `canvasHeight` | `number` | `height` (generator) |  | `480` |
| `angle` | `number` | `angle` (generator) |  | `135` |
| `frequency` | `number` | `frequency` (generator) |  | `1` |
| `stops` | `string \| string[]` | `stops` (generator) |  | `"#0a0a0d,#f7f7f9"` |
| `phase` | `number` | `phase` (generator) |  | `0` |
| `motionAmplitude` | `number` | `motion_amplitude` (generator) |  | `1` |
| `depth` | `number` | `inflate.depth` (generator) | `0.05..=4.0` | `1.0` |
| `specular` | `number` | `inflate.specular` (generator) | `0.0..=2.0` | `0.42` |
| `rim` | `number` | `inflate.rim` (generator) | `0.0..=2.0` | `0.28` |
| `ambient` | `number` | `inflate.ambient` (generator) | `0.0..=1.0` | `0.08` |
| `blend` | `number` | `inflate.blend` (generator) | `0..=512` | `0` |
| `groundShadow` | `number` | `inflate.ground_shadow` (generator) | `0.0..=1.0` | `0` |
<!-- options:end -->

Recipe fields with no option: `export.format` (pick the method instead) and the terminal-only `text_width`, `view_cols` and `view_rows`.

## Looks

Start from a preset and override single options, as in the [dith skill](skills/dith/SKILL.md#choose-a-look).

| Goal | Options |
| --- | --- |
| Classic 1-bit Mac or editorial portrait | `{ preset: "mac-classic" }`, plus `sharpen: 0.4` on soft photos |
| Refined monochrome print | `{ preset: "editorial-print" }` |
| Filmic stipple with no grid | `{ preset: "film-stipple" }` |
| Risograph poster | `{ preset: "risograph" }`, `"risograph-red"` or `"risograph-duo"` |
| Comic or zine halftone, as vector dots | `{ preset: "halftone-zine", maxDim: 240 }`, then `toSVG({ svgShape: "circle" })` |
| Manga screentone | `{ preset: "manga" }`; tune `inkBelow`, `inkLines`, `paperAbove` |
| Game Boy or pixel art | `{ preset: "gameboy", pixelSize: 3 }` or `"pico8"` |
| CRT or terminal glow | `{ preset: "crt-amber" }` or `"phosphor"` |
| Exact brand colors | `{ algorithm: "atkinson", colors: ["#0f172a", "#2563eb", "#f5efe6"] }` |
| Keep the photo's own colors | `{ preset: "lo-fi-photo" }` or `{ autoPalette: 8 }` |
| Neon hero background, no input | `generate("mesh", { preset: "vapor-mesh", canvasWidth: 1200, canvasHeight: 630 })` |
| Dithered orb | `generate("sphere", { preset: "risograph", stops: ["#0b1020", "#5b3cc4", "#f7d488"] })` |

Render at the final display size (`maxDim`, or `width`/`height` with `fit`) and never scale the result afterwards: dither patterns are per pixel. Recipes are plain JSON: keep `result.recipe` and pass it back as `{ recipe }` to reproduce a look.

## Runtimes

diths is plain ES modules with no runtime dependencies, so it loads like any other package: bundlers, a plain `<script type="module">`, Node, Bun, Deno and Cloudflare Workers need no configuration.

| Runtime | Encoded images are decoded by | Checked in CI |
| --- | --- | --- |
| Browsers and web workers | diths' own decoders for PNG, JPEG, GIF, WebP, BMP and TIFF; anything else (SVG, AVIF) by the browser | Chromium, from a plain `<script type="module">` |
| Node ≥ 20.16, Bun | diths' own decoders | Node 24, Bun |
| Deno | dith's own decoders; needs read permission for local files | Deno 2 |
| Cloudflare Workers | diths' own decoders | workerd, through Miniflare |

The decoders are plain TypeScript, so an encoded image decodes to the same pixels in every runtime, JPEG and translucent PNG included. Outside browsers, formats they do not read fail with `INVALID_ARGUMENT`; decode those yourself and pass pixels.

## Develop

```bash
bun install
bun run gen        # regenerate src/generated.ts, src/core/catalog.ts and the options tables from oracle/capabilities.json
bun run build      # tsdown: dist/ (ESM and .d.ts)
bun run typecheck && bun run lint
bun run test && bun run test:bun && bun run test:deno && bun run test:workers && bun run test:cdn
bun run parity     # the TypeScript core against the frozen v0.8.1 oracle
```

The tests compare every runtime's output with SHA-256 hashes (`test/fixtures/fixtures.json`, frozen) of what the v0.8.1 reference implementation wrote for the same cases, so a pass means byte-identical output across runtimes and with that reference. They include the paths that use `powf`, `exp`, `sin` and `cos` (gamma, saturation, grayscale, blur, resizing, adaptive palettes, Ostromoukhov and the curved generators), which the reference computed with its own deterministic `detmath` and the TypeScript core ports bit for bit.

## Publish

Publishing is the `npm` workflow ([.github/workflows/npm.yml](.github/workflows/npm.yml)). It runs when a GitHub release is published, or by hand with a tag (Actions → npm → Run workflow). It checks out the tag, fails unless the tag, `package.json` and `src/version.ts` agree (`bun run check:version` checks the last two locally), builds `dist/`, runs every test above and then runs `npm publish --provenance --access public`. A version already on npm is skipped without failing, so re-running a release is safe. `prepublishOnly` rebuilds `dist/` on every publish, so a stale build cannot ship, and `publishConfig.provenance` asks for a provenance attestation, which only a CI provider such as GitHub Actions can produce.

The workflow authenticates in one of two ways, and tries the first before the second:

1. **Trusted publishing (OIDC), the normal path.** On npmjs.com, under the package's Settings → Trusted Publisher, add GitHub Actions with owner `lassejlv`, repository `diths`, workflow `npm.yml` and no environment, and allow `npm publish`. The job's `id-token: write` permission does the rest, with no secret. npm only offers this for a package that already exists.
2. **An `NPM_TOKEN` repository secret, for the first publish.** Create a granular access token on npmjs.com with read and write access to all packages (`diths` does not exist yet to scope it to), a short expiry and Bypass two-factor authentication ticked (CI cannot answer a 2FA prompt), save it as the `NPM_TOKEN` secret in the repository's Settings → Secrets and variables → Actions, and publish the release. Once the package exists, configure trusted publishing, delete the secret and revoke the token, and set the package's publishing access to require two-factor authentication and disallow tokens.
