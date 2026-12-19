import { parseArgs, type ParseArgsConfig } from "node:util";
import { DithError, palettes, presets, version, type AnimateOptions } from "diths";
import manifest from "./manifest.json";

const common = "recipe preset algorithm palette colors palette-file auto-palette color-space strength serpentine no-serpentine bias noise pattern-scale seed ink-below paper-above ink-lines pixel-size width height max-dim scale fit brightness contrast gamma saturation sharpen blur auto-levels no-auto-levels grayscale no-grayscale invert alpha-mode background format svg-shape svg-skip-bg text-width view-cols view-rows optimize";
const canvas = "canvas-width canvas-height angle frequency stops";
const shape = "shape shape-channel blend depth specular rim ambient ground-shadow paint";
const motion = "frames duration fps loops temporal diff-threshold diff-margin boil-rate boil-amount screen-drift easing easing-steps cycles phase-offset motion-amplitude reverse ping-pong hold-start hold-end sweep-mode sweep-bias sweep-contrast sweep-brightness sweep-gamma sweep-strength sweep-pixel-size cycle-palette per-frame-palette max-frames";
const viewer = "view fullscreen inline";
const render = `${common} ${viewer} output no-clobber dry-run emit-recipe save-preset preset-scope overlay overlay-color overlay-alpha`;
const commands: Record<string, string> = {
  apply: `${render} overwrite preview`,
  generate: `${render} preview ${canvas} ${shape}`,
  animate: `${render} ${canvas} ${shape} ${motion} timings pattern anim-format frames-dir sheet-cols max-size view-mode overlay-frames`,
  compare: `${common} ${viewer} pattern output out-dir algorithms presets palettes columns tile-max-dim light dry-run`,
  batch: `${common} out-dir suffix dry-run no-clobber`,
  preview: `${common} ${canvas} pattern mode raw inline fullscreen cols rows`,
  diff: "frames loop tolerance output dry-run",
  inspect: "colors",
  list: "tag category",
  preset: `${common} title description tags scope dir no-clobber source tag`,
  capabilities: "",
  update: "check force version no-skills",
};
const switches = new Set("help json dry-run no-clobber overwrite emit-recipe preview serpentine no-serpentine auto-levels no-auto-levels grayscale no-grayscale invert svg-skip-bg optimize view inline fullscreen light raw reverse ping-pong cycle-palette per-frame-palette loop check force no-skills".split(" "));
const numbers = new Set("strength noise bias brightness contrast saturation gamma sharpen blur ink-below paper-above ink-lines scale angle frequency blend depth specular rim ambient ground-shadow duration cycles phase-offset motion-amplitude diff-threshold boil-amount".split(" "));
const integers = new Set("seed width height max-dim pixel-size auto-palette pattern-scale text-width view-cols view-rows canvas-width canvas-height cols rows columns tile-max-dim sheet-cols fps loops hold-start hold-end easing-steps max-frames diff-margin boil-rate tolerance".split(" "));
const shorts: Record<string, string> = { output: "o", preset: "P", palette: "p", algorithm: "a", format: "f", fullscreen: "F", mode: "m", "out-dir": "d", help: "h" };

export type Flags = Omit<AnimateOptions, "frames" | "recipe"> & {
  output?: string; format?: string; recipe?: string; paletteFile?: string; textWidth?: number;
  dryRun?: boolean; noClobber?: boolean; emitRecipe?: boolean; savePreset?: string; presetScope?: string;
  pattern?: string; frames?: number | string; overlay?: string[]; overlayColor?: string; overlayAlpha?: "threshold" | "dither";
  overlayFrames?: string; shape?: string[]; shapeChannel?: "alpha" | "luminance" | "darkness"; paint?: string;
  timings?: string; animFormat?: string; maxSize?: string; framesDir?: string; sheetCols?: number;
  loop?: boolean; tolerance?: number; fullscreen?: boolean; viewMode?: string; cols?: number; rows?: number;
  dir?: string; scope?: string; title?: string; description?: string; tags?: string; source?: string;
  outDir?: string; suffix?: string; tag?: string; category?: string; algorithms?: string; palettes?: string;
  presets?: string; columns?: number; tileMaxDim?: number; light?: boolean;
  json?: boolean; view?: boolean; inline?: boolean; mode?: string; raw?: boolean; preview?: boolean;
  viewCols?: number; viewRows?: number; check?: boolean; version?: string; force?: boolean;
};

export function invalid(message: string): never {
  throw new DithError("INVALID_ARGUMENT", message, "Check the command's --help or run dith capabilities.");
}

function usage(message: string): never {
  throw new DithError("CLI_USAGE_ERROR", message, "Run dith --help to see the available commands.");
}

export function help(command?: string) {
  if (!command) {
    const list = manifest.commands.map(c => `  ${c.name.padEnd(15)}${c.summary}`).join("\n");
    return `diths ${version} — image dithering and procedural art\n\nUsage: dith <command> [options]\n\n${list}\n\nUse dith <command> --help for options. All commands accept --json.`;
  }
  const entry = manifest.commands.find(c => c.name === command);
  if (!entry) return usage(`Unknown command '${command}'`);
  const opts = commands[command].split(" ").filter(Boolean).map(name => {
    const prefix = shorts[name] ? `-${shorts[name]}, ` : "    ";
    const range = manifest.parameter_ranges.find(r => r.flag === `--${name}`);
    return `  ${prefix}--${name}${switches.has(name) ? "" : " <value>"}${range ? `  ${range.range}` : ""}`;
  });
  return `${entry.summary}\n\nExample: ${entry.example}\n\n${[...opts, "      --json", "  -h, --help"].join("\n")}`;
}

const camel = (name: string) => name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());

export async function parse(command: string, args: string[]) {
  if (!Object.hasOwn(commands, command)) usage(`Unknown command '${command}'`);
  const spec: NonNullable<ParseArgsConfig["options"]> = {};
  for (const key of ["json", "help", ...commands[command].split(" ").filter(Boolean)]) {
    spec[key] = { type: switches.has(key) ? "boolean" : "string", ...(shorts[key] && { short: shorts[key] }), multiple: key === "overlay" || key === "shape" };
  }
  const argv: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i], next = args[i + 1];
    if (arg === "--") { argv.push(...args.slice(i)); break; }
    if (arg === "--ground-shadow" && (!next || !Number.isFinite(Number(next)))) argv.push("--ground-shadow=0.35");
    else if (arg.startsWith("--") && spec[arg.slice(2)]?.type === "string" && /^-\d|^-\./.test(next)) {
      argv.push(`${arg}=${next}`);
      i++;
    } else argv.push(arg);
  }
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: spec });
  } catch (error) {
    return usage((error as Error).message);
  }
  const raw: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(parsed.values)) {
    if (name === "overlay-alpha" && value !== "threshold" && value !== "dither") invalid("Expected --overlay-alpha threshold or dither");
    if (name === "shape-channel" && !["alpha", "luminance", "darkness"].includes(String(value))) invalid("Expected --shape-channel alpha, luminance or darkness");
    if (name === "view-mode" && !["ascii", "braille", "kitty"].includes(String(value))) invalid("Expected --view-mode ascii, braille or kitty");
    const integer = integers.has(name) || (name === "frames" && command === "animate") || (name === "colors" && command === "inspect");
    if (integer || numbers.has(name)) {
      const n = Number(value);
      if (!String(value).trim() || !Number.isFinite(n) || (integer && (!Number.isSafeInteger(n) || n < 0))) invalid(`Invalid --${name}: ${value}`);
      raw[camel(name)] = n;
    } else raw[camel(name)] = value;
  }
  for (const group of ["palette colors paletteFile autoPalette", "inline fullscreen", "overwrite noClobber", "presets palettes algorithms"]) {
    if (group.split(" ").filter(key => key in raw).length > 1) usage(`Choose only one of: ${group}`);
  }
  for (const key of ["serpentine", "autoLevels", "grayscale"]) {
    if (raw["no" + key[0].toUpperCase() + key.slice(1)]) {
      if (raw[key]) usage(`Conflicting switches for ${key}`);
      raw[key] = false;
    }
  }
  if (raw.fullscreen) raw.view = true;
  if (raw.format && !manifest.output_formats.some(f => f.id === raw.format)) invalid(`Unknown format '${raw.format}'`);
  if (raw.width && raw.canvasWidth) delete raw.canvasWidth;
  if (raw.height && raw.canvasHeight) delete raw.canvasHeight;
  if (raw.palette && !raw.preset && args.includes("-p") && !(await palettes()).some(p => p.id === raw.palette) && (await presets()).some(p => p.id === raw.palette)) {
    raw.preset = raw.palette;
    delete raw.palette;
  }
  const options: Record<string, unknown> = {};
  for (const name of `${common} ${canvas} ${shape} ${motion}`.split(" ")) {
    if (name.startsWith("no-") || ["recipe", "palette-file", "format", "text-width", "view-cols", "view-rows", "shape", "shape-channel", "paint"].includes(name)) continue;
    const key = camel(name);
    if (key in raw) options[key] = raw[key];
  }
  return { inputs: parsed.positionals, flags: raw as Flags, options: options as AnimateOptions };
}
