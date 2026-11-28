# apps/cli

The `dith` command-line tool will live here, rebuilt on the pure-TypeScript library in `packages/diths`. Nothing is here yet: the Rust `dith` in `crates/dith-cli` stays the shipped CLI until this one replaces it, after the core port and before the Rust crates are deleted.

When it comes:

- It is a drop-in for today's `dith`: the same commands, flags and aliases, `--json` reports, error envelopes, exit codes, `capabilities` and `list` output, `--dry-run`, recipes, presets on disk, terminal preview and viewer, and `update`. The `cli/*` cases in `packages/diths/oracle/manifest.json` are its contract.
- It is a consumer of `diths` like any other app. Flag parsing, file system access, `process`, terminal output and the JSON envelopes live here, never in `packages/diths`, which stays a pure library with no CLI-specific code.
- It is built with the latest Bun canary as single-file binaries: `bun build --compile --aot`.
