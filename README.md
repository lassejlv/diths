# diths

Dither photos, generate patterns and make looping animations. The [TypeScript library](apps/diths) and [CLI](apps/cli) share the same engine.

<p>
  <img src="apps/diths/docs/sphere-mac-classic.png" width="200" alt="Mac Classic">
  <img src="apps/diths/docs/sphere-risograph.png" width="200" alt="Risograph">
  <img src="apps/diths/docs/sphere-gameboy.png" width="200" alt="Game Boy">
</p>

## CLI

After the first TypeScript [release](https://github.com/lassejlv/diths/releases), install on macOS or Linux (x64 or arm64) without Bun:

```sh
curl -fsSL https://raw.githubusercontent.com/lassejlv/diths/main/install.sh | sh
```

The installer checks the SHA-256 digest and puts `diths` in `~/.local/bin`. Set `DITHS_INSTALL_DIR` to change the directory or `DITHS_VERSION` to select an exact release tag. On Windows x64, download `diths-windows-x64.exe` from the release.

```sh
diths apply photo.jpg -p mac-classic -o print.png
diths generate sphere -p risograph --width 480 --height 480 -o sphere.png
diths compare photo.jpg --presets mac-classic,gameboy,manga -o sheet.png
diths animate waves -p gameboy --frames 24 -o loop.gif
diths list algorithms
diths --help
```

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
