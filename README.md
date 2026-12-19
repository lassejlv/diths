# diths

Dither photos, generate patterns and make looping animations. The [TypeScript library](apps/diths) and [CLI](apps/cli) share the same engine.

<p>
  <img src="apps/diths/docs/sphere-mac-classic.png" width="200" alt="Mac Classic">
  <img src="apps/diths/docs/sphere-risograph.png" width="200" alt="Risograph">
  <img src="apps/diths/docs/sphere-gameboy.png" width="200" alt="Game Boy">
</p>

## CLI

Install on macOS or Linux (x64 or arm64) without Bun:

```sh
curl -fsSL https://raw.githubusercontent.com/lassejlv/diths/main/install.sh | sh
```

The installer verifies SHA-256 and installs `diths` with a `dith` alias in `~/.local/bin`. An existing `dith` is left alone unless you pass `--yes`. Use `--dir PATH` or `--version TAG` to change the destination or release. On Windows x64, download `diths-windows-x64.exe` from [Releases](https://github.com/lassejlv/diths/releases).

```sh
diths apply photo.jpg -P mac-classic -o print.png
diths generate sphere -P risograph --canvas-width 480 --canvas-height 480 -o sphere.png
diths compare photo.jpg --presets mac-classic,gameboy,manga -o sheet.png
diths animate waves -P gameboy --frames 24 -o loop.gif
diths diff --frames loop.gif --loop --json
diths preview photo.jpg --mode braille --cols 60
diths batch a.png b.png --out-dir prints -a atkinson -p bw
diths list algorithms --category ordered --json
diths capabilities
```

`-P` selects a preset; `-p` selects a palette. Pipe pixels through `dith apply - -o -`, or pass `--json` for structured reports and errors. `--dry-run` plans the render without writing files. Reuse the `recipe` field from `--emit-recipe --json` with `--recipe file.json`, or save a project preset:

```sh
dith preset save print -a atkinson --colors '#161616,#eee8d8'
dith apply photo.png -P print -o out.png --no-clobber --json
```

Run `dith <command> --help` for options. `dith update --check` checks GitHub Releases. The installer and updater manage the binary only, not editor or agent skills.

## Library

```ts
import { dither } from "diths";

const image = await dither("photo.jpg", { preset: "gameboy", maxDim: 640 });
await Bun.write("out.png", await image.toPNG());
```

[Installation, API examples, React and workers](apps/diths/README.md)

## Development

```sh
bun install --frozen-lockfile
bun run cli --help        # run from source
bun run build             # library + native CLI
bun run test              # build, then test with Bun and Node
```

`bun run build:lib` builds `apps/diths/dist`. `bun run build:cli` uses Bun 1.5's experimental `bun compile` AOT compiler to produce `apps/cli/dist/diths` for the host platform.

Publishing a GitHub release from this tree runs native builds and CLI tests on each target. The workflow attaches the binaries, library tarball, installer and `SHA256SUMS` to the release. It does not publish to npm.
