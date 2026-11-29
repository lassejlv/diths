# diths

Dithering for JavaScript that gives the same pixels in every runtime: browsers, Node, Bun, Deno and Cloudflare Workers. Pure TypeScript, zero dependencies, fully typed.

<p>
  <img src="docs/sphere-mac-classic.png" width="240" alt="A sphere dithered with the mac-classic preset: white dots on near-black">
  <img src="docs/sphere-risograph.png" width="240" alt="A sphere dithered with the risograph preset: cream dots on blue">
  <img src="docs/sphere-gameboy.png" width="240" alt="A sphere dithered with the gameboy preset: four greens in chunky pixels">
</p>

<sub><code>mac-classic</code>, <code>risograph</code> and <code>gameboy</code>, drawn by <code>generate("sphere", { preset })</code>. Made with <a href="scripts/readme-images.mjs">scripts/readme-images.mjs</a>.</sub>

## Install

```bash
npm install diths   # or: bun add diths, deno add npm:diths
```

## Use

In a browser, through a bundler or a CDN:

```js
import { dither } from "diths";

const out = await dither(document.querySelector("img"), "manga");
document.body.append(Object.assign(new Image(), { src: await out.toDataURL() }));
```

On a server:

```js
import { dither } from "diths";
import { writeFile } from "node:fs/promises";

const out = await dither("photo.jpg", { preset: "risograph", maxDim: 960 });
await writeFile("out.png", await out.toPNG());
```

The same input and options give the same pixels and the same file bytes everywhere. Save `out.recipe` as JSON and pass it back as `{ recipe }` to get the exact look again.

[llms.txt](llms.txt) has the whole API on one page for agents.

### Off the main thread

Dithering a large photo takes a moment, and on the main thread the page waits for it. Run diths in a Web Worker instead:

```js
// dither.worker.js
import { serveWorker } from "diths";
serveWorker();
```

```js
import { connectWorker } from "diths";

const worker = connectWorker(new Worker(new URL("./dither.worker.js", import.meta.url), { type: "module" }));
const out = await worker.dither(document.querySelector("img"), "manga");
```

`worker.dither` and `worker.generate` take the same arguments and give the same results as `dither` and `generate`. Image elements and canvases are read on the page, then the work happens in the worker.

## API

| Call | Returns |
| --- | --- |
| `dither(input, options?)` | `Promise<DitherResult>`. `options` is a preset name or an options object. |
| `generate(kind, options?)` | `Promise<DitherResult>`: a procedural image (`sphere`, `mesh`, `noise`, ...), dithered. |
| `recipe(options?)` | `Promise<Recipe>`: the complete recipe the options resolve to. |
| `presets()`, `palettes()`, `algorithms()`, `generators()` | The built-in catalogs. |
| `version` | The package version. |
| `connectWorker(worker)`, `serveWorker()` | Run `dither` and `generate` in a Web Worker. See [Off the main thread](#off-the-main-thread). |

### Inputs

- RGBA pixels: `ImageData`, `{ data, width, height }` or a previous result.
- Encoded PNG, JPEG, GIF, WebP, BMP or TIFF as `Uint8Array`, `ArrayBuffer`, `Blob`, `File` or `Response`.
- A URL string or `URL`, which is fetched. On Node, Bun and Deno, a file path or `file:` URL, which is read.
- In browsers: `HTMLImageElement`, `HTMLCanvasElement`, `HTMLVideoElement`, `ImageBitmap`, `OffscreenCanvas` or `VideoFrame`. An `<img>` is waited for until it has loaded.

### `DitherResult`

`{ data, width, height }` RGBA pixels, plus:

| Member | |
| --- | --- |
| `palette`, `histogram` | Hex colors, and how many pixels use each. |
| `source`, `working` | The input size, and the size the dither ran at (smaller with `pixelSize`). |
| `recipe` | The complete recipe used. |
| `toPNG()`, `toGIF()`, `toSVG(options?)` | Async. File bytes, or an SVG string. `toSVG({ svgShape: "circle" })` gives halftone dots. |
| `encode(format)` | Async. Bytes as `"png"`, `"gif"`, `"svg"`, `"webp"`, `"jpeg"`, `"bmp"` or `"tiff"`. |
| `toBlob(format?)`, `toDataURL(format?)` | Async. For downloads, uploads and `<img src>`. PNG by default. |
| `toImageData()` | `ImageData` where the runtime has it, else `{ data, width, height }`. |
| `drawTo(canvas, { scale?, x?, y? })` | Paints into a canvas or 2D context, crisp at whole-number scales. |

### Errors

Every failure is a `DithError` with a `code`, a `message`, a `suggestion` and, when the set is known, `validValues`. That includes misspelt options, values of the wrong type and inputs that cannot be read, such as a `null` from `document.querySelector`, an image that failed to load or a failed fetch. The original error is in `err.cause`.

```js
try {
  await dither(file, { preset: "mangaa" });
} catch (err) {
  err.code;        // "UNKNOWN_PRESET"
  err.validValues; // ["blueprint", "crt-amber", ..., "manga", ...]
}
```

## Looks

Start from a preset and override single options. The [dith skill](skills/dith/SKILL.md#choose-a-look) has more.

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

Render at the final display size (`maxDim`, or `width` and `height` with `fit`). Don't scale the result afterwards, because dither patterns are per pixel.

## Options

Options are camelCase: `pixelSize: 3`, `serpentine: false`, `colors: ["#111", "#eee"]`. They apply in a fixed order: `recipe`, then `preset`, which replaces it, then every other option on top. Each option shows its type, range and default in your editor.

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

## Runtimes

diths is plain ES modules, so bundlers, a `<script type="module">`, Node ≥ 20.16, Bun, Deno and Cloudflare Workers need no setup. CI checks every one of them against the same output hashes.

PNG, JPEG, GIF, WebP, BMP and TIFF are decoded by diths itself, so an image decodes to the same pixels everywhere. PNG is in the main module; the other decoders and encoders, the PNG optimizer and the generators load the first time they are needed. Browsers also decode formats diths doesn't (SVG, AVIF). Elsewhere those fail with `INVALID_ARGUMENT`, so decode them yourself and pass pixels.

## Develop

```bash
bun install
bun run build
bun run typecheck && bun run lint
bun run test && bun run test:bun && bun run test:deno && bun run test:workers && bun run test:cdn
```

The tests compare each runtime's output with frozen SHA-256 hashes in `test/fixtures/fixtures.json`, so a pass means byte-identical output across runtimes. [src/core/README.md](src/core/README.md) covers where the engine came from, and [RELEASING.md](RELEASING.md) covers releases.

## Upgrading from 1.x

- The encoders are async: `await out.toPNG()`, and the same for `toGIF`, `toSVG`, `encode`, `toBlob` and `toDataURL`. They load on first use, which keeps the main module small.
- `init()` is gone. Nothing needs loading; use `version` for the package version.
- `generate()` no longer accepts both `width` and `canvasWidth` (or `height` and `canvasHeight`); pass one.

## License

[MIT](LICENSE-MIT)
