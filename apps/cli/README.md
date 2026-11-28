# apps/cli

`dith`, the command-line tool, rebuilt on the pure-TypeScript library in `packages/diths` and compiled to a single-file executable with Bun's ahead-of-time compiler. It is a drop-in for the Rust `dith` v0.8.1: the same commands, flags and aliases, help and version text, `--json` reports, error envelopes and exit codes (0 ok, 2 usage and recipe errors, 1 runtime errors). The Rust CLI in `crates/dith-cli` stays the shipped binary until this one replaces it.

It is a consumer of `diths` like any other app. Argument parsing, the file system, `process`, terminal output and the JSON envelopes live here, never in `packages/diths`.

## Run, test, build

```sh
bun src/main.ts --help                  # run from source
bun test/oracle.ts                      # the oracle's cli/* cases against `bun src/main.ts`
bun test/oracle.ts --grep preset --verbose
bun scripts/build.ts                    # dist/dith: bun build --compile --aot (needs a Bun canary)
bun test/oracle.ts --bin dist/dith      # the same cases against the compiled binary
bun run typecheck
```

`bun build --aot` only exists on canary builds (`bun upgrade --canary`, or `BUN=/path/to/canary/bun bun scripts/build.ts`), and it cannot cross-compile: each release target (x86_64 and aarch64 Linux, aarch64 macOS) is built on its own runner.

## The contract

The `cli/*` cases in `packages/diths/oracle/manifest.json`, plus `error/missing-input`, `error/not-an-image` and `error/frames-and-duration`, are the acceptance test: exact stdout, stderr and exit status after the oracle's normalization (`{in}/`, `{out}/`, `<ms>`), and every file written byte-identical (or, for images, decoding to the same pixels). A case whose command still throws `notPorted` is reported as skipped; zero failures is the gate.

## Layout

| Path | What it is |
| --- | --- |
| `src/main.ts` | Entry: parse, dispatch, error envelopes, exit codes. |
| `src/spec.ts` | Every command, argument, default, possible value and help text, as clap defined them in the Rust CLI. The source of truth for the CLI's surface. |
| `src/args/` | The argument parser and clap 4.6's help, usage and error rendering, so `--help` and usage errors match the Rust CLI byte for byte. |
| `src/flags.ts` | The shared recipe flags: `--recipe` (file or stdin), `--preset` (saved or built-in), every explicit flag, overlays. |
| `src/store.ts` | The preset store on disk: `$DITH_PRESETS_DIR`, `.dith/presets/`, `~/.config/dith/presets/`; saving presets. |
| `src/shared.ts` | Input loading (`-` for stdin), output destinations (`-o -`, `--no-clobber`), the render report, inline Kitty output. |
| `src/io.ts` | Blocking stdout/stderr writes, stdin, and Rust-worded I/O errors. |
| `src/commands/<name>.ts` | One file per command (`handle<Name>(matches)`), dispatched from `src/commands/index.ts`. |
| `test/oracle.ts` | The oracle runner. |
| `scripts/build.ts` | `bun build --compile --aot`; any `src/*.worker.ts` is compiled in as a worker entrypoint. |

The core is imported as `diths/core` (its `src/core/index.ts`) or `diths/core/<module>.ts`, mapped in `tsconfig.json`.

## Conventions

- Port each command from `crates/dith-cli/src/commands/<name>.rs` line by line: the same checks in the same order, so the same error wins.
- Errors: a core `DithError` (recipe and validation errors) exits 2 with its code; a `RuntimeError` from `src/io.ts` exits 1 as `RUNTIME_ERROR`, worded like anyhow's `{err:#}` (`context: cause`, with Rust's `No such file or directory (os error 2)` for I/O).
- JSON goes through the core's `toJson` with a float map (`REPORT_FLOATS`), so f32 and f64 fields print as serde printed them.
- Paths print as given (no `path.join` normalization), like Rust's `Path::display`.
