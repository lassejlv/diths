# The v0.8.1 oracle

Frozen reference output of dith v0.8.1 (commit in `manifest.json`), the implementation the TypeScript core reproduces byte for byte. The parity harness in `../test/parity/` runs the core against it (`bun run parity`).

## Files

- `manifest.json`: one JSON object, with one case per line so a regeneration diffs case by case.
- `inputs/`: every fixture the cases read (about 0.5 MB).
- `refs/`: decoded reference pixels, named by the first 20 hex digits of their RGBA SHA-256 (about 3.3 MB). Image outputs are PNGs (indexed at 1–8 bits when they have at most 256 colours, else RGBA; animation frames stacked top to bottom). Text outputs up to 64 KB (SVG, braille, ASCII, kitty) are stored as written.
- `capabilities.json`: the reference's catalogs (presets, palettes, algorithms, generators), parameter ranges and default recipe. `scripts/gen.mjs` generates `src/generated.ts`, `src/core/catalog.ts` and the option tables from it.
- Nothing else: the scripts that made it are gone (see Provenance).

## manifest.json

```ts
{
  format: 1,
  dith: "dith 0.8.1",
  commit: string,                    // the commit that rendered it
  default_recipe: Recipe,            // what every case's recipe delta merges onto
  inputs: { [file]: Output },        // every fixture; images also carry their decoded pixels' hash
  cases: Case[],                     // sorted by id
}
Case = {
  id: string,                        // "dither/floyd-steinberg/pico8/oklab"
  tags: string[],                    // see below
  argv: string[],                    // the reference call, as arguments; "{in}/" = inputs/, "{out}/" = a fresh output directory
  inputs: string[],                  // fixtures it reads
  recipe?: object,                   // apply/generate/animate: the resolved recipe as a delta; deep-merge it onto default_recipe
  exit: number,                      // exit status of the reference call (error cases are tagged "error")
  report: object | null,             // the reference's JSON report, with paths as {in}/{out} and elapsed_ms removed;
                                     // color_usage as "#rrggbb:pixels" in the reference's order (percent is the share rounded
                                     // to 2 decimals, verified before it was dropped); palette_colors only for
                                     // non-built-in palettes; fields the recipe repeats removed
  outputs: Output[],                 // every file the case wrote, sorted by path
}
Output = {
  path: string, bytes: number, sha256: string, format: string,
  ref?: string,                      // text outputs up to 64 KB
  image?: { width, height, frames, delays_ms: number[], rgba_sha256: string, ref?: string },
}
```

`image.rgba_sha256` hashes the decoded RGBA of every frame, fully composited, frame after frame, as the reference's decoder decodes it. For lossless formats that is exactly the pipeline's output.

## Tags

`apply`, `generate`, `animate`, `compare`, `batch`, `inspect`, `diff`, `list`, `capabilities`, `preset`, `preview` (the command); the case group (`dither`, `flags`, `preset`, `palette`, `format`, `input`, `inflate`, `overlay`, `recipe`, `error`, `catalog`); `dither:<algorithm>`, `colorspace:<space>`, `palette:<builtin|colors|file|adaptive>`, `adaptive`, `ink`, `preprocess`, `resize`, `blur`, `tone`, `alpha`, `overlay`, `generate:<pattern>`, `inflate`, `temporal:<mode>`, `timing`, `locked-diff`, `optimize`, `preset:<id>`, `format:<png|gif|webp|jpeg|bmp|tiff|svg|text|kitty>`, `input:<png|jpeg|gif|webp|bmp|tiff|svg|hex|gpl|json>`. `browser-only` marks cases with SVG input: the core cannot rasterize SVG itself, so those cases are reported as not ported.

## Inputs

All are synthetic. `photo.png` and `alpha.png` are the determinism fixtures; the other photo variants are `photo-small.png` (120x81) re-encoded by ImageMagick into every container and PNG layout the decoders read (JPEG baseline 4:2:0 and 4:4:4, progressive and grayscale; lossless and lossy WebP; GIF; BMP; TIFF LZW and Zip; PNG gray, gray+alpha, palette, 16-bit, Adam7, 1-bit); `seq-0*.png` are crops; `loop.gif` is a reference animation and `im-anim.gif` an ImageMagick one with disposal and transparency; `svg/` holds SVG icons and `*-128.png` their rasterizations (so inflate and overlays have exact PNG cases); the palette files, timings and recipes were written by the generator.

## Provenance

The oracle is frozen. It was rendered by dith v0.8.1 (the commit in `manifest.json`, tag `v0.8.1`). The generator and the reference implementation were removed from the tree; the git history before that removal has them. A regeneration from the same commit is byte-identical. JPEG input goes through a decoder that picks SIMD code paths at runtime; the oracle was generated on x86-64.
