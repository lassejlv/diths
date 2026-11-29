# src/core

The dithering engine: preprocessing, palettes, dither algorithms, generators and the image codecs, in plain TypeScript with no platform APIs.

## Where it comes from

The core is a port of dith-core v0.8.1, the Rust engine this repository used to hold. When a file names a Rust source (`preprocess.rs`, `gif_lzw.rs`, `deflate.rs`), that file is in `crates/dith-core/src/` at commit `05d4cc0`, the last commit before the Rust crates were removed:

```bash
git show 05d4cc0:crates/dith-core/src/preprocess.rs
```

Comments that say a file matches dith v0.8.1 "byte for byte" or "bit-exact" describe what it was ported to reproduce. Each was checked against v0.8.1's output when it was ported. Those reference outputs are no longer in the repository.

## What keeps the output stable now

The tests in `test/render.test.ts` compare every runtime's output with the SHA-256 hashes frozen in `test/fixtures/fixtures.json`, and CI runs them in Node, Bun, Deno, workerd and Chromium. A change that moves a single pixel or byte fails them.

To keep results identical across platforms, the core never calls `Math.pow`, `Math.exp`, `Math.sin` or `Math.cos`. It uses its own `math/detmath.ts`, and rounds to f32 where the Rust code used f32 (`math/f32.ts`).
