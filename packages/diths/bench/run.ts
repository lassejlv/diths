#!/usr/bin/env node
/**
 * Benchmark the pure-TypeScript core against dith v0.8.1 native on DITH-13's corpus and matrix
 * (scripts/bench/cases.json, corpus from scripts/bench/fetch-corpus.py).
 *
 *   node bench/run.ts --corpus ../../bench-corpus [--runs 5] [--filter fs-,png]
 *                     [--markdown bench.md] [--workers 4]
 *
 * The native side is frozen data, bench/native-v0.8.1.json: the Rust dith v0.8.1 timed once on one
 * machine, with the recipe each apply case resolves to. Its machine, run count and commit are in
 * the file, and the header of the output repeats them, because the TS numbers come from whatever
 * machine runs this script, so a ratio is only as good as the two machines are alike.
 *
 * Two tables, medians of --runs after one warm-up for ts:
 *
 * 1. End to end, per case of the matrix: decode -> pipeline -> encode. native is the dith CLI's
 *    wall clock (process start included, as scripts/bench/time-cli.py measures it); ts is the TS
 *    core in this process, decoding the input and encoding the output format as the CLI does.
 * 2. Engine only: the apply cases on RGBA decoded once. native is the Rust pipeline in process, on
 *    one thread and on all cores; ts is single-threaded, and with --workers N a further column
 *    runs the TS core with its row-parallel stages on N worker threads.
 *
 * "n/p" is a case the TS core cannot run yet (a feature still throws notPorted); "-" is a command
 * the library has no equivalent for (batch and CLI startup).
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { composeContactSheet, NOT_PORTED, renderAnimate, renderCompare, renderGenerate, resolveAnimate, resolveCompare, resolveGenerate, resolveRecipe, runPipeline, runPipelineParallel, type AnimateCommandOptions, type CompareOptions, type Image, type ResolvedRecipe } from "../src/core/index.ts";
import { decodeImage, encodeImage, formatFromPath } from "../src/core/codecs/index.ts";
import { parseArgv } from "../test/parity/argv.ts";
import { threadPool } from "../test/parity/thread-pool.ts";

const args = process.argv.slice(2);
const opt = (name: string, fallback?: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const here = import.meta.dirname;
const root = resolve(here, "../../..");
const corpus = resolve(opt("--corpus", join(root, "bench-corpus"))!);
const runs = Number(opt("--runs", "5"));
const filters = opt("--filter", "")!.split(",").filter(Boolean);
const workerCount = Number(opt("--workers", "0"));
const pool = workerCount > 0 ? threadPool(workerCount) : undefined;
const cases: Record<string, string[]> = JSON.parse(readFileSync(join(root, "scripts/bench/cases.json"), "utf8"));
const frozen: {
  commit: string;
  runs: number;
  machine: { cpu: string; cores: number; os: string; rustc: string };
  cases: Record<string, { e2e_ms: number; recipe?: ResolvedRecipe; engine?: { width: number; height: number; one_ms: number; all_ms: number } }>;
} = JSON.parse(readFileSync(join(here, "native-v0.8.1.json"), "utf8"));
const work = mkdtempSync(join(tmpdir(), "dith-bench-ts-"));
const fill = (argv: string[]) => argv.map((a) => a.replaceAll("{C}", corpus).replaceAll("{O}", work));
const selected = Object.entries(cases).filter(([name]) => !filters.length || filters.some((f) => name.includes(f)));
if (!existsSync(join(corpus, "tapestry-4000.jpg"))) throw new Error(`no corpus at ${corpus}: run scripts/bench/fetch-corpus.py first`);

/** Median milliseconds of `runs` calls after one warm-up, or the reason it cannot run. */
async function time(fn: () => unknown): Promise<number | string> {
  try {
    await fn();
  } catch (err) {
    const e = err as { code?: string; message?: string };
    if (e?.code === NOT_PORTED) return "n/p";
    throw err;
  }
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    await fn();
    times.push(performance.now() - t);
  }
  return times.sort((a, b) => a - b)[times.length >> 1];
}

const recipeOf = (name: string): ResolvedRecipe => frozen.cases[name].recipe!;

const flag = (argv: string[], name: string) => argv[argv.indexOf(name) + 1];
const ms = (v: number | string | undefined) => (v === undefined ? "-" : typeof v === "string" ? v : v < 10 ? v.toFixed(1) : v.toFixed(0));
const ratio = (a: number | string | undefined, b: number | string | undefined) => (typeof a === "number" && typeof b === "number" ? (a / b).toFixed(2) + "x" : "");

// 1. End to end.
const e2e: string[] = [];
for (const [name, template] of selected) {
  const argv = fill(template);
  const native = frozen.cases[name].e2e_ms;
  let ts: number | string | undefined;
  const output = argv[argv.indexOf("-o") + 1];
  if (argv[0] === "apply") {
    const bytes = new Uint8Array(readFileSync(argv[1]));
    const recipe = resolveRecipe(recipeOf(name));
    ts = await time(() => {
      const out = runPipeline(decodeImage(bytes), recipe);
      if (output) encodeImage(out.image, recipe.export.format ?? formatFromPath(output), recipe.export);
    });
  } else if (argv[0] === "generate") {
    const size = { canvasWidth: Number(flag(argv, "--canvas-width")), canvasHeight: Number(flag(argv, "--canvas-height")) };
    ts = await time(() => {
      const { recipe, source } = resolveGenerate(argv[1], size);
      renderGenerate(source, recipe);
    });
  } else if (argv[0] === "animate") {
    const { positionals, options } = parseArgv(argv);
    const host = { exists: existsSync, read: (path: string) => new Uint8Array(readFileSync(path)) };
    ts = await time(() => renderAnimate(resolveAnimate(positionals, options as AnimateCommandOptions, host), host));
  } else if (argv[0] === "compare") {
    const { positionals, options } = parseArgv(argv);
    const o = options as CompareOptions;
    ts = await time(() => {
      const { base, variants } = resolveCompare(o, true);
      const tiles = renderCompare(decodeImage(new Uint8Array(readFileSync(positionals[0]))), variants, o.tileMaxDim ?? 360);
      const sheet = composeContactSheet(tiles.map((t) => ({ label: t.label, image: t.output.image })), o.columns ?? null, !o.light);
      encodeImage(sheet, "png", { ...base.export, format: null, optimize: base.export.optimize });
    });
  }
  e2e.push(`| ${name} | ${ms(native)} | ${ms(ts)} | ${ratio(ts, native)} |`);
  console.error(e2e.at(-1));
}

// 2. Engine only, on pixels decoded once per input.
const decoded = new Map<string, Image>();
function pixels(input: string): Image {
  if (!decoded.has(input)) {
    const { width, height, data } = decodeImage(new Uint8Array(readFileSync(input)));
    decoded.set(input, { width, height, data });
  }
  return decoded.get(input)!;
}
const applies = selected.filter(([, t]) => t[0] === "apply");
const engine: string[] = [];
for (const [name, template] of applies) {
  const image = pixels(fill(template)[1]);
  const recipe = recipeOf(name);
  const ts = await time(() => runPipeline(image, resolveRecipe(recipe)));
  const par = pool ? await time(() => runPipelineParallel(image, resolveRecipe(recipe), pool)) : undefined;
  const n = { one: frozen.cases[name].engine!.one_ms, all: frozen.cases[name].engine!.all_ms };
  const parCells = pool ? ` ${ms(par)} | ${ratio(par, n.all)} |` : "";
  engine.push(`| ${name} | ${image.width}x${image.height} | ${ms(n.one)} | ${ms(n.all)} | ${ms(ts)} | ${ratio(ts, n.one)} |${parCells}`);
  console.error(engine.at(-1));
}
rmSync(work, { recursive: true, force: true });
pool?.close();

const cpu = (() => {
  try {
    return readFileSync("/proc/cpuinfo", "utf8").match(/model name\s*:\s*(.*)/)?.[1] ?? "";
  } catch {
    return "";
  }
})();
const md = [
  `dith v0.8.1 native vs the TS core, milliseconds. ts: Node ${process.versions.node}, ${cpu || process.arch}, median of ${runs} runs. native: frozen in bench/native-v0.8.1.json (${frozen.machine.cpu}, ${frozen.machine.cores} cores, ${frozen.machine.os}, ${frozen.machine.rustc}, median of ${frozen.runs} runs, commit ${frozen.commit.slice(0, 9)}).`,
  "",
  "**End to end** (decode, pipeline, encode; native includes process start)",
  "",
  "| case | native CLI | ts | ts / native |",
  "| --- | ---: | ---: | ---: |",
  ...e2e,
  "",
  "**Engine only** (preprocess, palette, dither, finalize on decoded RGBA)",
  "",
  `| case | size | native 1 thread | native all cores | ts | ts / native 1T |${pool ? ` ts ${pool.size} workers | ts ${pool.size}w / native all |` : ""}`,
  `| --- | --- | ---: | ---: | ---: | ---: |${pool ? " ---: | ---: |" : ""}`,
  ...engine,
].join("\n");
console.log(md);
const out = opt("--markdown");
if (out) writeFileSync(out, md + "\n");
