# The v0.8.1 oracle

Frozen reference output of dith v0.8.1 (commit in `manifest.json`) for the pure-TypeScript port. The parity harness in `../test/parity/` runs the TS core against it; see `../CONTRIBUTING-PORT.md`.

## Files

- `manifest.json`: one JSON object, with one case per line so a regeneration diffs case by case.
- `inputs/`: every fixture the cases read (about 0.5 MB).
- `refs/`: decoded reference pixels, named by the first 20 hex digits of their RGBA SHA-256 (about 3.3 MB). Image outputs are PNGs (indexed at 1–8 bits when they have at most 256 colours, else RGBA; animation frames stacked top to bottom). Text outputs up to 64 KB (SVG, braille, ASCII, kitty) are stored as written.
- Nothing else: the scripts that made it needed the Rust crates and are gone (see Provenance).

## manifest.json

```ts
{
  format: 1,
  dith: "dith 0.8.1",
  commit: string,                    // the Rust commit that rendered it
  default_recipe: Recipe,            // what every case's recipe delta merges onto
  inputs: { [file]: Output },        // every fixture; images also carry their decoded pixels' hash
  cases: Case[],                     // sorted by id
}
Case = {
  id: string,                        // "dither/floyd-steinberg/pico8/oklab"
  tags: string[],                    // see below
  argv: string[],                    // the dith CLI call; "{in}/" = inputs/, "{out}/" = a fresh output directory
  inputs: string[],                  // fixtures it reads
  recipe?: object,                   // apply/generate/animate: the resolved recipe as a delta; deep-merge it onto default_recipe
  exit: number,                      // CLI exit status (error cases are tagged "error")
  report: object | null,             // the CLI's --json output, with paths as {in}/{out} and elapsed_ms removed;
                                     // color_usage as "#rrggbb:pixels" in the CLI's order (percent is the share rounded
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

`image.rgba_sha256` hashes the decoded RGBA of every frame, fully composited, frame after frame, as the `image` crate dith v0.8.1 uses decodes it. For lossless formats that is exactly the pipeline's output.

## CLI cases

`cli/*` cases (about 150) are the contract for the TypeScript `dith` in `apps/cli` (phase 2): they run exactly as written, in human and `--json` form, and store the CLI's exact `stdout` and `stderr` text and exit status (0 ok, 1 runtime error, 2 usage and recipe errors) instead of a parsed report. Paths read `{in}/` and `{out}/`, `"elapsed_ms": N` reads `"elapsed_ms": "<ms>"` and human timings read `<ms>ms`; normalize the new CLI's output the same way before comparing. Binary stdout (`-o -`) is described like an output file. `env` adds environment variables (`DITH_PRESETS_DIR`) and `stdin` names the file piped in. Every case runs with `HOME`, `XDG_CONFIG_HOME` and the working directory inside its output directory, so presets saved by a case land in its outputs. They cover `--version`, help for every command, `capabilities` and `list` verbatim, every command and alias (`anim`, `view`, `schema`), dry runs, `--emit-recipe`, recipes from files and stdin, presets saved, listed, shown, applied and deleted, terminal previews, stdout output and the error envelopes. `dith update` needs the network, so only its help is recorded.

The other cases' `report` is the parsed `--json` output compacted as described above; the `cli/*` cases are the verbatim reference for its formatting.

## Tags

`apply`, `generate`, `animate`, `compare`, `batch`, `inspect`, `diff`, `list`, `capabilities`, `preset`, `preview` (the command); `cli` for the CLI-level cases; the case group (`dither`, `flags`, `preset`, `palette`, `format`, `input`, `inflate`, `overlay`, `recipe`, `error`, `catalog`); `dither:<algorithm>`, `colorspace:<space>`, `palette:<builtin|colors|file|adaptive>`, `adaptive`, `ink`, `preprocess`, `resize`, `blur`, `tone`, `alpha`, `overlay`, `generate:<pattern>`, `inflate`, `temporal:<mode>`, `timing`, `locked-diff`, `optimize`, `preset:<id>`, `format:<png|gif|webp|jpeg|bmp|tiff|svg|text|kitty>`, `input:<png|jpeg|gif|webp|bmp|tiff|svg|hex|gpl|json>`. `browser-only` marks cases with SVG input: the port rasterizes SVG through the browser, which will not match resvg's pixels, so those cases are informational.

## Inputs

All are synthetic or derived from this repository's own images: `photo.png` and `alpha.png` are the determinism fixtures (crops of `assets/intro-poster.jpg`); the other photo variants are `photo-small.png` (120x81) re-encoded by ImageMagick into every container and PNG layout dith reads (JPEG baseline 4:2:0 and 4:4:4, progressive and grayscale; lossless and lossy WebP; GIF; BMP; TIFF LZW and Zip; PNG gray, gray+alpha, palette, 16-bit, Adam7, 1-bit); `seq-0*.png` are crops; `loop.gif` is a dith animation and `im-anim.gif` an ImageMagick one with disposal and transparency; `svg/` holds the cat icon from `examples/cat-icon` and `*-128.png` its resvg rasterizations (so inflate and overlays have exact PNG cases); the palette files, timings and recipes were written by the generator.

## Provenance

The oracle is frozen. It was rendered by dith v0.8.1 (the commit in `manifest.json`, tag `v0.8.1`) with `oracle/generate.mjs`, which drove that Rust CLI and a small helper built from `crates/dith-core/examples/oracle.rs`. The Rust crates and the generator are gone from the tree; to regenerate, check out the commit before their removal (`git log --diff-filter=D -- packages/diths/oracle/generate.mjs` names the removing commit, and its parent has everything) and follow the header of `generate.mjs`. A regeneration from the same commit is byte-identical. JPEG input goes through zune-jpeg, which picks SIMD code paths at runtime; the oracle was generated on x86-64.
