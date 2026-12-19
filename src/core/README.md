# src/core

The dithering engine: preprocessing, palettes, dither algorithms, generators and the image codecs, in plain TypeScript with no platform APIs.

## Where it comes from

The core is a TypeScript port of dith-core v0.8.1. Rust filenames in the source refer to the original [dith engine](https://github.com/lassejlv/diths/tree/v0.8.1/crates/dith-core/src).

Comments that say a file matches dith v0.8.1 "byte for byte" or "bit-exact" describe what it was ported to reproduce. Each was checked against v0.8.1's output when it was ported. Those reference outputs are no longer in the repository.

## What keeps the output stable now

The tests in `test/render.test.ts` compare encoded output with the SHA-256 hashes frozen in `test/fixtures/fixtures.json`. Run `bun run test` for Node, then `bun test` for Bun.

To keep results identical across platforms, the core never calls `Math.pow`, `Math.exp`, `Math.sin` or `Math.cos`. It uses its own `math/detmath.ts`, and rounds to f32 where the Rust code used f32 (`math/f32.ts`).
