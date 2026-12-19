# diths

Turn images or raw RGBA pixels into palette-limited artwork. The engine and codecs are TypeScript, with no native modules, WebAssembly, or required runtime dependencies. Bun builds the ESM package for browsers, Bun, and Node.

<p>
  <img src="docs/sphere-mac-classic.png" width="240" alt="A sphere dithered with the mac-classic preset: white dots on near-black">
  <img src="docs/sphere-risograph.png" width="240" alt="A sphere dithered with the risograph preset: cream dots on blue">
  <img src="docs/sphere-gameboy.png" width="240" alt="A sphere dithered with the gameboy preset: four greens in chunky pixels">
</p>

## Install

Build the package from this checkout until the Bun build is published on npm:

```bash
git clone https://github.com/lassejlv/diths.git
cd diths
bun install --frozen-lockfile
bun pm pack
```

Copy the resulting tarball into your project and install it there:

```bash
bun add ./diths-0.2.0.tgz
# or: npm install ./diths-0.2.0.tgz
```

## Build from source

Use Bun 1.4.4 or newer. `bun run build` bundles the three entry points with `Bun.build` and emits declarations with TypeScript. The example writes `dithered.png` in the working directory.

```bash
bun install --frozen-lockfile
bun run build
bun run example                 # procedural sphere
bun run example ./photo.jpg     # your own image
bun test                        # run against the build in Bun
bun run test                    # rebuild and run in Node with Vitest
bun run typecheck
bun run lint
bun pm pack
```

## Pick a look

Pass a preset name for a ready-made look, or override its settings. `algorithms()`, `palettes()`, `presets()` and `generators()` return the full catalogs. The returned `data` is RGBA; the input pixels aren't modified.

```ts
import { dither } from "diths";

const result = await dither("photo.jpg", {
  algorithm: "atkinson",
  colors: ["#101827", "#f9f2da"],
  maxDim: 960,
  alphaMode: "preserve",
});
await Bun.write("print.png", await result.toPNG());
await Bun.write("recipe.json", JSON.stringify(result.recipe));
const next = await dither("second.jpg", { recipe: result.recipe });
```

## Quick Start

### Vanilla Browser

```ts
import { dither, generate } from "diths";

// Dither an <img>, <canvas>, File/Blob, ImageData, or URL
const out = await dither(document.querySelector("img")!, "risograph");

// Draw directly onto a canvas (no PNG round trip)
out.drawTo(document.querySelector("canvas")!, { scale: 2 });

// Or export to PNG, GIF, SVG, WebP, JPEG, BMP, TIFF, Blob, or data URL
const blob = await out.toBlob("png");
const svg = await out.toSVG({ svgShape: "circle" });

// Generate procedural dither art with no input image
const orb = await generate("sphere", { preset: "mac-classic", canvasWidth: 640, canvasHeight: 640 });
```

### React (`diths/react`)

`react` is an optional peer dependency (`>=18`) — vanilla browser, Bun, and Node users never pull React.

```tsx
import { DitherCanvas, DitherImage, useDither, useGenerate } from "diths/react";

// Direct canvas rendering (fast interactive updates)
export function PhotoPreview({ file }: { file: File }) {
  return <DitherCanvas src={file} options={{ preset: "risograph", maxDim: 640 }} scale={2} />;
}

// Encoded <img> rendering with fallback
export function ProceduralBadge() {
  return (
    <DitherImage
      pattern="sphere"
      options={{ preset: "gameboy", canvasWidth: 240, canvasHeight: 240 }}
      format="png"
      alt="Game Boy sphere"
      fallback={<span>Rendering…</span>}
    />
  );
}

// Hooks for custom UIs (with automatic race-condition cancellation & stable options)
export function Inspector({ src }: { src: string }) {
  const { result, loading, error } = useDither(src, { algorithm: "atkinson", palette: "bw" });
  if (loading) return <p>Dithering…</p>;
  if (error) return <p>{error.message}</p>;
  return <p>Colors: {result?.palette.join(", ")}</p>;
}
```

### Bun & Node

```ts
import { animate, compare, diff, dither, inspect } from "diths";
import { writeFile } from "node:fs/promises";

// Dither a local file and save as PNG
const out = await dither("photo.jpg", { preset: "risograph", maxDim: 960 });
await writeFile("out.png", await out.toPNG());

// Render a seamless looping procedural GIF, APNG, or Animated WebP (smallest)
const loop = await animate("sphere", { preset: "mac-classic", canvasWidth: 320, canvasHeight: 320, frames: 24, fps: 16 });
await writeFile("loop.webp", await loop.toWebP());
await writeFile("loop.apng", await loop.toAPNG());
await writeFile("loop.gif", await loop.toGIF());

// Build a labeled contact sheet comparing presets
const sheet = await compare("photo.jpg", { presets: ["mac-classic", "risograph", "gameboy", "manga"] });
await writeFile("sheet.png", await sheet.toPNG());

// Diff two images and generate a highlight heatmap
const delta = await diff(before, after);
await writeFile("diff.png", await delta.highlight().toPNG());

// Analyze an image and get preset recommendations
const info = await inspect("photo.jpg");
```

### Web Worker (`diths/worker`)

Keep large images off the main thread in browsers:

```ts
// dither.worker.ts
import { serveWorker } from "diths/worker";
serveWorker();
```

```ts
import { connectWorker } from "diths/worker";

const worker = connectWorker(new Worker(new URL("./dither.worker.ts", import.meta.url), { type: "module" }));
const out = await worker.dither(document.querySelector("img")!, "manga");
// Works with React too: <DitherCanvas src={file} options="manga" worker={worker} />
```

## Entry Points

| Import | Purpose |
| --- | --- |
| `diths` | Core library (`dither`, `generate`, `animate`, `compare`, `diff`, `inspect`, `recipe`, catalogs, codecs, worker helpers) |
| `diths/react` | React hooks (`useDither`, `useGenerate`) and components (`<DitherCanvas />`, `<DitherImage />`) |
| `diths/worker` | Web Worker bridge (`connectWorker`, `serveWorker`) |

## What's Inside

- **24 Dithering Algorithms**: Floyd-Steinberg, Atkinson, Jarvis-Judice-Ninke, Stucki, Burkes, Sierra, Sierra Two-Row, Sierra Lite, Ostromoukhov, Bayer 2×2 / 4×4 / 8×8 / 16×16, Halftone, Clustered Dot, Diagonal / Horizontal / Vertical Lines, Crosshatch, Blue Noise, Interleaved Gradient Noise (IGN), Riemersma, Random, Threshold.
- **29 Built-in Palettes** + custom hex arrays + Oklab adaptive palette extraction (`autoPalette`).
- **16 Curated Presets**: `mac-classic`, `risograph`, `gameboy`, `manga`, `woodcut`, `editorial-print`, `crt-amber`, `blueprint`, `halftone-zine`, `lo-fi-photo`, and more.
- **10 Procedural Generators**: `linear-gradient`, `radial-gradient`, `mesh`, `sphere`, `waves`, `noise`, `rings`, `plasma`, `checkerboard`, `inflate`.
- **Pure-TS Codecs (Lazy-Loaded)**: PNG (with optional Zopfli + grayscale optimization), APNG (encode & decode), GIF (still & animated), WebP (lossless still & animated VP8L encode & decode), JPEG, BMP, TIFF, and compact vector SVG.

## License

[MIT](LICENSE-MIT). Based on the [TypeScript source of diths 0.1.0](https://github.com/lassejlv/diths/tree/50232a29cf0f0d5949b4092908a05d294a799fed). This distribution builds with Bun instead of tsdown.
