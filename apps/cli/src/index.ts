import { extname } from "node:path";
import { parseArgs } from "node:util";
import {
  algorithms, animate, compare, diff, dither, generate, generators, inspect, palettes, presets, version,
  type DitherOptions, type DitherResult, type Format, type Generator, type Preset,
} from "diths";

const help = `diths ${version} — dither images and generate art

  diths apply <image> -o <file>             Dither a photo or illustration
  diths generate <pattern> -o <file>        Render a procedural pattern
  diths animate <pattern|image> -o <file>   Make a GIF, APNG or animated WebP
  diths compare [image] -o <file>           Compare presets (defaults to a sphere)
  diths diff <before> <after> [-o <file>]   Report changes and optionally save a heatmap
  diths inspect <image>                     Print image metadata and recommendations
  diths list <catalog> [--json]             presets, palettes, algorithms or generators

  -p, --preset <id>      Start from a preset, e.g. mac-classic or gameboy
  -a, --algorithm <id>   Override the dithering algorithm
      --palette <id>     Choose a built-in palette
      --colors <hex,…>   Use custom colors, e.g. '#161616,#f6f2de'
      --auto-palette <n> Extract 2–64 colors from the image
      --width, --height, --max-dim, --pixel-size, --seed, --strength <n>
      --frames, --fps <n>          Animation timing
      --presets <id,…>            Presets to compare
  -o, --output <file>    PNG, SVG, GIF, WebP, JPEG, BMP or TIFF for stills
  -h, --help             Show help
  -v, --version          Show version

  diths generate sphere -p risograph --width 480 --height 480 -o sphere.png
  diths apply photo.jpg -a atkinson --palette bw -o print.png`;

const text = { type: "string" } as const;
const flag = { type: "boolean" } as const;
const output = { output: { ...text, short: "o" } };
const render = {
  ...output,
  preset: { ...text, short: "p" },
  algorithm: { ...text, short: "a" },
  palette: text, colors: text, "auto-palette": text,
  width: text, height: text, "max-dim": text, "pixel-size": text, seed: text, strength: text,
};

const animation = { frames: text, fps: text };
const comparison = { presets: text };
const listing = { json: flag };
const commands = {
  apply: render,
  generate: render,
  animate: { ...render, ...animation },
  compare: { ...render, ...comparison },
  diff: output,
  inspect: {},
  list: listing,
};
const catalogs = { presets, palettes, algorithms, generators };

function numberOption(key: string, value: string | undefined): number | undefined {
  if (value === undefined) return;
  const n = Number(value);
  if (!value.trim() || !Number.isFinite(n)) throw new Error(`--${key} expects a number`);
  if (key !== "strength" && (!Number.isSafeInteger(n) || n < (key === "seed" ? 0 : 1))) {
    throw new Error(`Invalid --${key}: ${value}`);
  }
  return n;
}

async function save(path: string, result: DitherResult, quiet = false): Promise<void> {
  const ext = extname(path).slice(1).toLowerCase();
  const format = ext === "jpg" ? "jpeg" : ext === "tif" ? "tiff" : ext;
  const bytes = await result.encode(format as Format);
  await Bun.write(path, bytes);
  if (!quiet) console.log(`${path} (${result.width}×${result.height})`);
}

async function main([command, ...args]: string[]) {
  if (!command || command === "help" || command === "-h" || command === "--help") return console.log(help);
  if (command === "--version" || command === "-v") return console.log(version);
  if (!Object.hasOwn(commands, command)) throw new Error(`Unknown command '${command}'. Try diths --help`);

  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: { ...render, ...animation, ...comparison, ...listing, help: { ...flag, short: "h" } },
  });
  if (values.help) return console.log(help);
  for (const key of Object.keys(values)) {
    if (!Object.hasOwn(commands[command as keyof typeof commands], key)) throw new Error(`--${key} is not valid for ${command}`);
  }
  const [input, after] = positionals;
  const count = command === "diff" ? 2 : 1;
  if (positionals.length !== count && !(command === "compare" && !input)) {
    throw new Error(`${command} expects ${count} argument${count === 1 ? "" : "s"}. Try diths --help`);
  }

  if (command === "list") {
    if (!Object.hasOwn(catalogs, input)) throw new Error(`Choose a catalog: ${Object.keys(catalogs).join(", ")}`);
    const items = await catalogs[input as keyof typeof catalogs]();
    return console.log(values.json ? JSON.stringify(items) : items.map(item => `${item.id.padEnd(24)}${item.description}`).join("\n"));
  }
  if (command === "inspect") return console.log(JSON.stringify(await inspect(input), null, 2));

  const path = values.output;
  if (command === "diff") {
    const delta = await diff(input, after);
    if (path) await save(path, delta.highlight(), true);
    const { changedPixels, totalPixels, changedPercent, bbox } = delta;
    return console.log(JSON.stringify({ changedPixels, totalPixels, changedPercent, bbox }));
  }
  if (!path) throw new Error("Specify an output file with -o <file>");

  const options: DitherOptions = {
    preset: values.preset as Preset | undefined,
    algorithm: values.algorithm as DitherOptions["algorithm"],
    palette: values.palette as DitherOptions["palette"],
    colors: values.colors,
    autoPalette: numberOption("auto-palette", values["auto-palette"]),
    width: numberOption("width", values.width),
    height: numberOption("height", values.height),
    maxDim: numberOption("max-dim", values["max-dim"]),
    pixelSize: numberOption("pixel-size", values["pixel-size"]),
    seed: numberOption("seed", values.seed),
    strength: numberOption("strength", values.strength),
  };

  switch (command) {
    case "apply":
      return save(path, await dither(input, options));
    case "generate":
      return save(path, await generate(input as Generator, options));
    case "compare":
      return save(path, await compare(input, { ...options, presets: values.presets?.split(",") as Preset[] | undefined }));
    case "animate": {
      const ext = extname(path).toLowerCase();
      if (![".gif", ".apng", ".webp"].includes(ext)) throw new Error("Animation output must be .gif, .apng or .webp");
      const loop = await animate(input, {
        ...options,
        frames: numberOption("frames", values.frames),
        fps: numberOption("fps", values.fps),
      });
      const bytes = ext === ".gif" ? await loop.toGIF() : ext === ".webp" ? await loop.toWebP() : await loop.toAPNG();
      await Bun.write(path, bytes);
      console.log(`${path} (${loop.frames.length} frames)`);
    }
  }
}

try {
  await main(Bun.argv.slice(2));
} catch (error) {
  console.error(`diths: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
