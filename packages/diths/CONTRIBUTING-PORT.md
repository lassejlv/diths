# Porting dith-core to TypeScript

`packages/diths` is becoming a pure-TypeScript implementation of the dith engine, with zero runtime dependencies, pixel-identical to dith v0.8.1. The Rust crates stay until the port matches the frozen oracle. The public API in `src/index.ts` runs on this core (`src/engine.ts`); there is no WebAssembly build any more.

## The parity bar

- **Pixels:** every oracle case renders the exact RGBA dith v0.8.1 rendered, in Node, Bun, Deno and browsers.
- **Encoders:** files decode to the same pixels. Sizes should land within about 1% of v0.8.1 (byte-identical is the goal where we port dith's own encoder), and `--optimize` must never be larger than v0.8.1's.
- **Reports and errors:** histograms, palettes, dimensions, frame timings, inspect/diff JSON and error codes match the CLI's JSON.

## Layout and ownership

The core lives in `src/core/`. Phase 1 runs three threads on disjoint files: **(a)** pixels, **(b)** codecs and outputs, **(c)** generators, animation and the rest. **P0** files exist already; extend them rather than starting over.

| Path | Owner | Contents |
| --- | --- | --- |
| `types.ts`, `errors.ts`, `index.ts` | shared | `Image` (RGBA8), `Frame`, `ResolvedRecipe`, `notPorted`, the internal entry. Add exports; don't reshape types without telling the other threads. |
| `catalog.ts` | generated | Presets, palettes, algorithms, generators, formats, parameter ranges and the default recipe from `dith capabilities` (`bun run gen`). Frozen once Rust is gone. |
| `math/f32.ts`, `math/detmath.ts`, `math/splitmix.ts` | P0 | f32 helpers, bit-exact detmath, SplitMix64. |
| `color.ts` | P0 | sRGB/linear/Oklab, hex parsing (all of color.rs). |
| `palette/palette.ts`, `palette/nearest.ts` | P0, a | Palettes, reference nearest-colour scans; (a) adds palette files and the exact 32³ grid from nearest.rs. |
| `palette/adaptive.ts` | a | k-means++ auto-palette. |
| `preprocess/index.ts`, `resample.ts`, `blur.ts`, `tone.ts` | P0, a | Size planning and the identity path exist; (a) ports resize, blur, sharpen, levels, tone, flatten and pixel size. |
| `dither/index.ts`, `dither/diffusion.ts` | P0, a | The eight kernel diffusers are done; (a) adds `ordered.ts`, `riemersma.ts`, ostromoukhov, stochastic and threshold. |
| `ink.ts`, `parallel/*` | a | Solid ink; the worker pool. |
| `pipeline.ts` | P0, a | `runPipeline`; (a) owns it, (c) adds the overlay call. |
| `codecs/*`, `render/canvas.ts` | b | Every encoder and decoder of dith v0.8.1, dispatched by `codecs/index.ts` (`encodeImage`/`decodeImage`): PNG (deflate.rs, APNG, --optimize with `zopfli.ts`), GIF (dith LZW plus the gif-crate writer; NeuQuant from (c)), WebP (VP8L encode; VP8L/VP8/ALPH decode), JPEG (zune-jpeg scalar decode, image encode, optimal Huffman), BMP, TIFF, SVG, braille/ascii, kitty; `render/canvas.ts` is `drawTo`. Each module names what is byte-identical and what only decodes identically. |
| `recipe.ts`, `preset.ts`, `overlay.ts`, `generate/*`, `animate/*`, `compare.ts`, `inspect.ts`, `diff.ts` | c | Options→recipe (the CLI flag rules), presets, overlays, generators, inflate, animation, compare, inspect, diff. |

There is no CLI in this phase, and there never is one in this package. The `dith` CLI comes in phase 2 as `apps/cli`, a drop-in for today's Rust `dith` (same commands, flags, aliases, `--json` reports, error envelopes and exit codes; the oracle's `cli/*` cases are its contract). It is a consumer of this library, built with the latest Bun canary as single-file binaries (`bun build --compile --aot`). Keep `src/core` free of CLI concerns: no `process`, file system, terminal or argument-parsing code. The core takes bytes, pixels and recipes and returns pixels, bytes and plain objects.

## Workflow

1. Pick your tags and see what blocks them:
   ```sh
   node test/parity/run.ts --tag dither:,colorspace:      # tag groups AND, commas OR, "dither:" is a prefix
   node test/parity/run.ts --grep preset/manga --verbose
   node test/parity/run.ts --decode --encode --refs       # everything, plus input decoding, re-encoding and reference checks
   ```
   `--encode` adds one `encode/*` pseudo-case per distinct lossless still output: its reference pixels are re-encoded and must give the oracle's bytes (`bytes`) or at least decode to its pixels (`decoded`), so encoders are tested before every dither path is ported. Each case passes, fails with a pixel diff (count, first coordinates, both values), or is skipped because the first feature it reached throws `notPorted`. The run lists skipped features by how many cases they block.
2. Port the Rust code it names, case by case. A new feature replaces its `notPorted("…")` call. Name new `notPorted` features after oracle tags.
3. Run the harness on Node, Bun and Deno (`bun test/parity/run.ts`, `deno run --no-lock --allow-read --allow-write test/parity/run.ts`). The browser smoke is `test/browser/parity.ts` in `bun run test:browser`; widen its tags when your cases pass.
4. Extend `test/parity/runners.ts` when a command becomes runnable (generate, animate, compare, other formats). Never edit `oracle/`: it is frozen data. A case you believe the oracle got wrong goes to the Captain, not into the manifest.
5. `bun run typecheck`, `bun run check` (from the root) and `bun run parity` before you push. Zero failures is the gate; fewer skips is the progress.

## Code conventions

- **Pure TypeScript, zero runtime dependencies.** Erasable syntax only (Node runs these files by stripping types): no `enum`, `namespace` or constructor parameter properties. Imports end in `.ts`. Exported functions declare their return types (`isolatedDeclarations`).
- **Images are `Image`:** `{ width, height, data: Uint8Array }`, RGBA8, row-major, no padding, like Rust's `RgbaImage`. Animations are `Frame[]`.
- **No per-pixel allocation.** No arrays, objects, closures or destructuring inside pixel loops. Pass channels as scalars, write into preallocated typed arrays, keep working rows like `dither/diffusion.ts` does, and build lookup tables once at module load.
- **Typed arrays carry the types.** `Float32Array` stores round to f32 for free; `Uint8Array` stores wrap, so clamp first; `Uint32Array` holds packed pixels (`r | g << 8 | b << 16 | a << 24` on little-endian hosts, as `pngLayout` uses).
- **Synchronous encoders.** `DitherResult.encode()`/`toPNG()` are synchronous, so CompressionStream (async only) cannot back them. Use `codecs/zlib.ts`.

### f32 arithmetic, bit for bit

Rust does most pixel math in `f32`. A JS number is an `f64`; an f32 operation is the f64 operation rounded by `Math.fround` (exactly, because f64 has more than twice the precision). So:

- Wrap **every** f32 `+ - * /` in `f32()` (from `math/f32.ts`), in Rust's order. `a * b + c` is `f32(f32(a * b) + c)`. Rust never fuses into FMA and neither may we.
- Write every f32 literal as `f32(0.055)` (hoist it to a module constant). `1.0 / 2.4` in an f32 context is `f32(1 / f32(2.4))`.
- Integer to float is exact below 2^24; `u8 as f32 / 255.0` is `f32(v / 255)`.
- Mirror Rust's semantics: `clamp` keeps NaN; `f32::max(NaN, x)` is `x`; `v as u8`/`as u32` saturate and truncate (`asU8`, `asU32`); `round()` is half away from zero (`round`); `to_bits`/`from_bits` are `f32Bits`/`f32FromBits`.
- f64 code is plain JS arithmetic in the same order. Integer code: u32 with `>>> 0` and `Math.imul`; u64 in two u32 halves (see `math/splitmix.ts`), or `BigInt` off hot paths only.
- Rust's `{}` and serde print f32 as the shortest decimal that round-trips **as f32** (`displayF32`), not as JS prints the f64.

### Transcendentals: detmath only

`Math.pow`, `exp`, `log`, `sin`, `cos`, `cbrt` and `hypot` differ across engines and CPUs in the last bit. Rust's `detmath.rs` fixed that with f64 code that uses only `+ - * /` and `sqrt`; `math/detmath.ts` is its line-by-line port and returns the same bits (`powf`, `exp`, `expF64`, `sin`, `cos`, `sinF64`, `cosF64`, `powi`, `hypot`, `cbrt`). Its bit tricks (`to_bits`, the 2^52+2^51 rounding shift, exponent arithmetic) become `f64Hi`/`f64Lo`/`f64FromWords` and an exact power-of-two table, and its compile-time tables are built at load with the same operations. Never call `Math.*` transcendentals on an output path; `Math.sqrt`, `Math.abs`, `Math.floor`/`trunc`, `min`/`max` on numbers are exact and fine.

### Ordering

- `slice::sort`/`sort_by` are stable, like `Array.prototype.sort`. `sort_unstable` is not: make ties impossible (compare a tie-breaker) or reproduce the exact algorithm.
- `f32::total_cmp` sorts -0 before +0 and NaN last; `Float32Array.prototype.sort` matches.
- Rust's `max_by`/`max_by_key` return the **last** maximum, `min_by`/`min_by_key` the **first** minimum.
- A Rust `HashMap` iterates in no fixed order; dith never lets that reach output. A JS `Map` iterates in insertion order, so build it in the same order if the order matters anywhere.

## Determinism with workers

dith uses rayon, but never in a way that changes output: per-pixel and per-row work writes disjoint rows, histograms add integer counts, and error diffusion is sequential. The TS core is single-threaded first; `parallel/*` (thread a) adds a worker pool (`worker_threads` / Web Workers) under three rules:

1. **Split by fixed boundaries, never by worker count.** Chunks are rows or tiles of a fixed size (as Rust's `par_chunks(N)`), so 1, 4 or 16 workers compute the same values.
2. **Reduce in a fixed order.** Integer sums are order-free. Float reductions must combine chunk results in chunk order with the same chunking as Rust, or stay sequential.
3. **Sequential algorithms stay sequential.** Serpentine error diffusion depends on the whole previous row. (A row-lagged wavefront is exact only for `serpentine: false`.)

The single-threaded path is the reference; the parity harness must pass with and without workers, and the result must never depend on whether `SharedArrayBuffer` is available.

`parallel/` implements this for `prepare`'s stages and the row-independent dithers (ordered screens, blue noise, ign, random, threshold): `runPipelineParallel(src, recipe, pool)` returns exactly `runPipeline`'s output. `prepare` is a plan of steps (`planPrepare`) that the single-threaded loop and `prepareParallel` both run, so they share order and conditions. Each step is split into bands of `pool.bandRows` output rows, and each band is sent the input rows it reads: a Lanczos resize band the source rows its vertical windows touch (windows always follow the whole image), a blur band half the kernel of halo, an unsharp-mask band one row, flatten, tone and the auto-levels table none; taps clamp to the whole image's rows, never the band's. Auto-levels' integer histograms are summed on the calling thread, cover's crop runs there after a parallel resize, and so does every step on an image under `pool.minPixels`. `ditherBand` seeds and screens from the whole-image row, while error diffusion, ostromoukhov and riemersma stay in the calling thread; solid ink's masks are banded for every algorithm (a halo of the outline blur's radius plus one row for the median). The core never creates threads: the host builds a `WorkerPool` from workers it spawns, each running `serve()` (`parallel/web.ts` for Web Workers in browsers, Deno and Bun; `test/parity/worker.ts` shows the `node:worker_threads` version). Bands are copied and transferred, never shared. `node test/parity/run.ts --workers 3` runs every case through a pool with 7-row bands and no size threshold, so band seams are exercised on the small fixtures; CI runs it on Node.

## The oracle

`oracle/` holds v0.8.1 frozen: `manifest.json` (every case's argv, tags, resolved recipe as a delta from `default_recipe`, the CLI's JSON report, and per output file its size, SHA-256 and decoded-RGBA SHA-256), `inputs/` (the fixtures) and `refs/` (decoded reference pixels as PNG, content-addressed, so failures can be located). See `oracle/README.md`. `oracle/generate.mjs` rebuilds it from the Rust CLI while Rust exists; afterwards nothing regenerates it.

## Benchmarks

`bench/run.ts` times the TS core against dith v0.8.1 native on DITH-13's corpus and matrix (`scripts/bench/cases.json`, corpus from `scripts/bench/fetch-corpus.py`), end to end and engine only, as Markdown tables. Run it on an idle machine:

```sh
python3 scripts/bench/fetch-corpus.py bench-corpus      # needs Pillow
cargo build --release -p dith-cli
cd packages/diths && node bench/run.ts --corpus ../../bench-corpus --markdown bench.md
```
