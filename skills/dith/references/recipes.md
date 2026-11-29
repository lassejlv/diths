# diths recipes

Copy-ready code for common jobs. Swap in real paths, sizes, and brand colors. After each render, verify the result as described in [SKILL.md](../SKILL.md#verify-the-result). The Node snippets assume:

```ts
import { dither, generate, recipe, presets, DithError } from "diths";
import { readFile, writeFile } from "node:fs/promises";
```

## Web and UI assets

### Hero background with no source image

```ts
const hero = await generate("mesh", {
  preset: "vapor-mesh",
  canvasWidth: 1600,
  canvasHeight: 900,
  stops: ["#0f172a", "#3b82f6", "#f43f5e", "#f8fafc"],
  seed: 7,
});
await writeFile("hero.png", await hero.toPNG());
```

- Change `seed` for a different mesh layout and `angle` for the light direction.
- For a lighter, editorial feel, use `preset: "film-stipple"` or `"editorial-print"`.

### Brand-colored gradient banner

```ts
const banner = await generate("linear-gradient", {
  algorithm: "bayer8",
  colors: ["#0f172a", "#2563eb", "#f5efe6"],
  canvasWidth: 1500,
  canvasHeight: 500,
  angle: 90,
  patternScale: 2,
});
await writeFile("banner.png", await banner.toPNG());
```

`patternScale: 2` doubles the Bayer cell size so the texture survives retina downscaling and reads as deliberate.

### Square avatar or profile photo (1-bit Mac look)

```ts
const avatar = await dither(await readFile("portrait.jpg"), {
  preset: "mac-classic",
  width: 512,
  height: 512,
  fit: "cover",
  sharpen: 0.5,
});
await writeFile("avatar.png", await avatar.toPNG());
```

`fit: "cover"` center-crops to the exact size. If the face goes too dark, add `gamma: 0.8` or `bias: 0.1`.

### Social / Open Graph card (1200×630) in brand colors

```ts
const og = await dither("photo.jpg", {
  width: 1200,
  height: 630,
  fit: "cover",
  algorithm: "blue-noise",
  colors: ["#0f172a", "#2563eb", "#f5efe6"],
  autoLevels: true,
});
await writeFile("og.png", await og.toPNG());
```

A string input is a file path on Node, Bun, and Deno, and a URL to fetch elsewhere.

### Logo or icon as a transparent vector SVG

```ts
const logo = await readFile("logo.png");

// Halftone dots, background removed
const dots = await dither(logo, { preset: "halftone-zine", maxDim: 160, alphaMode: "preserve" });
await writeFile("logo.svg", await dots.toSVG({ svgShape: "circle", svgSkipBg: true }));

// Crisp pixel-art SVG with a 1-bit alpha mask
const px = await dither(logo, {
  algorithm: "bayer4",
  colors: ["#1e3cc8", "#f5efe6"],
  maxDim: 64,
  alphaMode: "threshold",
});
await writeFile("logo-px.svg", await px.toSVG({ svgShape: "rect", svgSkipBg: true }));
```

- SVG size scales with pixel count, so keep `maxDim` small.
- `rect` gives the smallest files.
- The SVG has a `viewBox` and `crispEdges` rendering, so you can size it freely with CSS `width` and it stays sharp.

### Browser: dither an image or an uploaded file onto a canvas

```ts
const canvas = document.querySelector("canvas")!;
const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
input.addEventListener("change", async () => {
  const file = input.files?.[0];
  if (!file) return;
  const out = await dither(file, { preset: "manga", maxDim: 480 });
  out.drawTo(canvas, { scale: 2 }); // resizes the canvas, crisp at a whole-number scale
});
```

- A `File` or `Blob` is decoded by the library, so the pixels match every other runtime. An `<img>` or `<canvas>` is decoded by the browser.
- For a download link: `a.href = URL.createObjectURL(await out.toBlob("png"))`. For an `<img>`: `img.src = await out.toDataURL()`.
- Large images block the main thread while they dither. Run `dither()` in a web worker and post back `out.data`.

### Cloudflare Worker: dither on request

```ts
export default {
  async fetch(request: Request): Promise<Response> {
    const src = new URL(request.url).searchParams.get("src");
    if (!src) return new Response("missing ?src=", { status: 400 });
    try {
      const out = await dither(src, { preset: "risograph", maxDim: 800 });
      return new Response(await out.toPNG(), { headers: { "content-type": "image/png" } });
    } catch (err) {
      if (err instanceof DithError) return Response.json(err.toJSON(), { status: 400 });
      throw err;
    }
  },
};
```

## Exploration and review

### Compare looks side by side

There is no contact-sheet call. Render each candidate to its own file (or draw each into its own canvas) and look at them together.

```ts
const bytes = await readFile("photo.jpg");
for (const preset of ["mac-classic", "editorial-print", "risograph", "film-stipple"] as const) {
  const out = await dither(bytes, { preset, maxDim: 400 });
  await writeFile(`variants/${preset}.png`, await out.toPNG());
}
```

### Compare algorithms on the same palette

```ts
const algorithms = ["floyd-steinberg", "atkinson", "ostromoukhov", "bayer8", "blue-noise", "halftone"] as const;
for (const algorithm of algorithms) {
  const out = await dither(bytes, { algorithm, palette: "newsprint", maxDim: 300 });
  await writeFile(`variants/${algorithm}.png`, await out.toPNG());
}
```

### Compare procedural art with no input

```ts
for (const preset of ["mac-classic", "halftone-zine", "risograph", "gameboy", "crt-amber", "woodcut"] as const) {
  const out = await generate("sphere", { preset });
  await writeFile(`variants/sphere-${preset}.png`, await out.toPNG());
}
```

### Browse the catalogs

```ts
const all = await presets();
console.table(all.map((p) => ({ id: p.id, algorithm: p.algorithm, description: p.description })));
```

## Reuse and scale

### Save a brand look as a shared options object

A look is just an options object. Keep it in one module and every render uses it.

```ts
// brand.ts
import type { DitherOptions } from "diths";
export const brandStipple: DitherOptions = {
  algorithm: "blue-noise",
  colors: ["#0f172a", "#2563eb", "#f5efe6"],
  contrast: 0.12,
  sharpen: 0.3,
  autoLevels: true,
};

// anywhere
const out = await dither(bytes, { ...brandStipple, maxDim: 1200 });
```

Spread the object first and put per-render overrides after it.

### Batch a folder

```ts
import { readdir, mkdir } from "node:fs/promises";
await mkdir("dithered", { recursive: true });
const names = (await readdir("assets")).filter((n) => n.endsWith(".png"));
for (const name of names) {
  try {
    const out = await dither(`assets/${name}`, { ...brandStipple, maxDim: 1200 });
    await writeFile(`dithered/${name}`, await out.toPNG());
  } catch (err) {
    if (!(err instanceof DithError)) throw err;
    console.error(name, err.code, err.message);
  }
}
```

- Render in a loop (or a small pool) rather than `Promise.all` over hundreds of files: dithering is CPU-bound and large images hold a lot of memory.
- A bad file throws a `DithError`; catching per file keeps the rest of the batch going.

### Freeze a look as a recipe and replay it

```ts
const first = await dither(photo, { preset: "gameboy", contrast: 0.2 });
await writeFile("look.recipe.json", JSON.stringify(first.recipe, null, 2));

const recipeJson = await readFile("look.recipe.json", "utf8");
const other = await dither(otherPhoto, { recipe: recipeJson });   // JSON text or the object
const same = await dither(photo, { recipe: first.recipe });       // same pixels as `first`
```

- Replaying a recipe on the same input gives byte-identical output.
- Precedence is `recipe`, then `preset` (which replaces it), then every other option, so `{ recipe, maxDim: 600 }` replays the look at a different size.
- `await recipe({ preset: "gameboy", pixelSize: 3 })` returns the complete recipe for a set of options without rendering anything.
- Recipes are plain JSON with snake_case fields, so they are easy to store, diff, and commit. Fields you leave out take the defaults.

### Check that two renders are the same

```ts
const pngA = await (await dither(bytes, "film-stipple")).toPNG();
const pngB = await (await dither(bytes, "film-stipple")).toPNG();
Buffer.compare(pngA, pngB) === 0;   // true: same input and options, same bytes
```

Change `seed` to get a different stipple from the same options.

### Fetch and dither a remote image

```ts
const out = await dither("https://example.com/img.png", { preset: "mac-classic", maxDim: 800 });
await writeFile("out.png", await out.toPNG());
```

A `Response` works too (`await dither(await fetch(url), ...)`); one with an error status throws `INVALID_ARGUMENT`.
