/**
 * The oracle's dith CLI argv as the core's camelCase options, until apps/cli parses them itself.
 * Mirrors the argument parser that generated the oracle (see oracle/README.md): `--flag value`, `--flag=value`, the short aliases, booleans and the
 * repeatable flags; numbers become numbers and `--no-*` switches become `false`.
 */

export interface ParsedArgv {
  command: string;
  positionals: string[];
  options: Record<string, unknown>;
}

const BOOLEAN = new Set(["json", "overwrite", "no-clobber", "dry-run", "emit-recipe", "preview", "view", "inline", "fullscreen", "serpentine", "no-serpentine", "auto-levels", "no-auto-levels", "grayscale", "no-grayscale", "invert", "svg-skip-bg", "optimize", "ground-shadow", "reverse", "ping-pong", "cycle-palette", "per-frame-palette", "light", "loop"]);
const SHORT: Record<string, string> = { o: "output", P: "preset", a: "algorithm", p: "palette", f: "format", d: "out-dir", F: "fullscreen" };
const REPEATED = new Set(["shape", "overlay"]);
const NUMERIC = new Set(["strength", "bias", "noise", "patternScale", "seed", "inkBelow", "paperAbove", "inkLines", "pixelSize", "width", "height", "maxDim", "scale", "brightness", "contrast", "gamma", "saturation", "sharpen", "blur", "autoPalette", "textWidth", "viewCols", "viewRows", "canvasWidth", "canvasHeight", "angle", "frequency", "depth", "specular", "rim", "ambient", "blend", "frames", "fps", "duration", "cycles", "phaseOffset", "motionAmplitude", "holdStart", "holdEnd", "loops", "easingSteps", "boilRate", "boilAmount", "diffThreshold", "diffMargin", "maxFrames", "sheetCols", "tileMaxDim", "columns", "tolerance", "colorsCount"]);
const NEGATED: Record<string, string> = { noSerpentine: "serpentine", noAutoLevels: "autoLevels", noGrayscale: "grayscale" };
const camel = (s: string) => s.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

export function parseArgv(argv: readonly string[]): ParsedArgv {
  const [command, ...rest] = argv;
  const positionals: string[] = [];
  const options: Record<string, unknown> = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith("-") || a === "-") {
      positionals.push(a);
      continue;
    }
    let [name, value] = a.startsWith("--") ? (a.slice(2).split(/=(.*)/s) as [string, string | undefined]) : [SHORT[a.slice(1)], undefined];
    const boolean = BOOLEAN.has(name) || (command === "diff" && name === "frames");
    if (!boolean && value === undefined) value = rest[++i];
    let key = camel(name);
    if (command === "inspect" && key === "colors") key = "colorsCount";
    if (boolean) {
      if (NEGATED[key]) options[NEGATED[key]] = false;
      else options[key] = key === "groundShadow" ? 0.35 : true;
    } else if (REPEATED.has(name)) {
      ((options[key] ??= []) as string[]).push(value!);
    } else {
      options[key] = NUMERIC.has(key) ? Number(value) : value;
    }
  }
  return { command, positionals, options };
}
