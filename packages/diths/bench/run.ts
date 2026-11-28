#!/usr/bin/env node
/**
 * Benchmark the pure-TypeScript core against dith v0.8.1 native and diths@0.8.1 (WebAssembly) on
 * DITH-13's corpus and matrix (scripts/bench/cases.json, corpus from scripts/bench/fetch-corpus.py).
 *
 *   node bench/run.ts --corpus ../../bench-corpus [--dith ../../target/release/dith] [--runs 5]
 *                     [--filter fs-,png] [--markdown bench.md] [--wasm-dir ~/.cache/dith-bench] [--workers 4]
 *
 * Two tables, medians of --runs after one warm-up:
 *
 * 1. End to end, per case of the matrix: decode -> pipeline -> encode. native is the dith CLI's
 *    wall clock (process start included, as scripts/bench/time-cli.py measures it); wasm is
 *    diths@0.8.1 in this Node process; ts is the TS core. Most cases write BMP so they time the
 *    pipeline; wasm and TS have no BMP encoder and skip that step (native's BMP write is a few ms).
 * 2. Engine only: the apply cases on RGBA decoded once by dith's own decoder, so JPEG input works
 *    for every engine. native runs in-process through crates/dith-wasm/examples/native.rs, on one
 *    thread and on all cores; wasm and ts are single-threaded, and with --workers N a further
 *    column runs the TS core with its row-parallel stages on N worker threads.
 *
 * "n/p" is a case the TS core cannot run yet (a feature still throws notPorted); "-" is a command
 * an engine has no equivalent for (wasm: animate and compare; both: batch and CLI startup).
 */

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { composeContactSheet, decodePng, encodePng, NOT_PORTED, renderAnimate, renderCompare, renderGenerate, resolveAnimate, resolveCompare, resolveGenerate, resolveRecipe, runPipeline, runPipelineParallel, type AnimateCommandOptions, type CompareOptions, type Image, type ResolvedRecipe } from "../src/core/index.ts";
import { decodeImage, encodeImage } from "../src/core/codecs/index.ts";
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
const dith = resolve(opt("--dith", join(root, "target/release/dith"))!);
const runs = Number(opt("--runs", "5"));
const filters = opt("--filter", "")!.split(",").filter(Boolean);
const wasmDir = resolve(opt("--wasm-dir", join(homedir(), ".cache/dith-bench"))!);
const workerCount = Number(opt("--workers", "0"));
const pool = workerCount > 0 ? threadPool(workerCount) : undefined;
const cases: Record<string, string[]> = JSON.parse(readFileSync(join(root, "scripts/bench/cases.json"), "utf8"));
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

// diths@0.8.1 from npm, installed once outside the repo.
if (!existsSync(join(wasmDir, "node_modules/diths/package.json"))) {
  execFileSync("npm", ["install", "--prefix", wasmDir, "--no-save", "--no-audit", "--no-fund", "diths@0.8.1"], { stdio: "inherit" });
}
const wasm = (await import(pathToFileURL(join(wasmDir, "node_modules/diths/dist/index.js")).href)) as {
  dither(input: unknown, options: unknown): Promise<{ encode(f: string): Uint8Array }>;
  generate(kind: string, options: unknown): Promise<{ encode(f: string): Uint8Array }>;
};

const recipes = new Map<string, ResolvedRecipe>();
function recipeOf(name: string, argv: string[]): ResolvedRecipe {
  if (!recipes.has(name)) {
    const out = execFileSync(dith, ["--json", ...fill(argv), "--dry-run", "--emit-recipe"], { encoding: "utf8" });
    recipes.set(name, JSON.parse(out).recipe);
  }
  return recipes.get(name)!;
}

const flag = (argv: string[], name: string) => argv[argv.indexOf(name) + 1];
const ms = (v: number | string | undefined) => (v === undefined ? "-" : typeof v === "string" ? v : v < 10 ? v.toFixed(1) : v.toFixed(0));
const ratio = (a: number | string | undefined, b: number | string | undefined) => (typeof a === "number" && typeof b === "number" ? (a / b).toFixed(2) + "x" : "");

// 1. End to end.
const e2e: string[] = [];
for (const [name, template] of selected) {
  const argv = fill(template);
  const native = await time(() => {
    const run = spawnSync(dith, argv, { stdio: "ignore" });
    if (run.status !== 0) throw new Error(`${name}: dith exited ${run.status}`);
  });
  let w: number | string | undefined;
  let ts: number | string | undefined;
  const png = (argv[argv.indexOf("-o") + 1] ?? "").endsWith(".png");
  if (argv[0] === "apply") {
    const input = argv[1];
    const bytes = new Uint8Array(readFileSync(input));
    const recipe = recipeOf(name, template);
    w = await time(async () => {
      const r = await wasm.dither(bytes, { recipe });
      if (png) r.encode("png");
    });
    ts = await time(() => {
      if (!input.endsWith(".png")) throw Object.assign(new Error("input"), { code: NOT_PORTED });
      const out = runPipeline(decodePng(bytes), resolveRecipe(recipe));
      if (png) encodePng(out.image);
    });
  } else if (argv[0] === "generate") {
    const size = { canvasWidth: Number(flag(argv, "--canvas-width")), canvasHeight: Number(flag(argv, "--canvas-height")) };
    w = await time(() => wasm.generate(argv[1], size));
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
  e2e.push(`| ${name} | ${ms(native)} | ${ms(w)} | ${ms(ts)} | ${ratio(ts, native)} | ${ratio(ts, w)} |`);
  console.error(e2e.at(-1));
}

// 2. Engine only, on pixels decoded by dith itself.
const decoded = new Map<string, { image: Image; file: string }>();
const cargo = ["run", "--quiet", "--release", "--locked", "-p", "dith-wasm", "--example", "native", "--"];
const native = (cargoArgs: string[], env: Record<string, string> = {}) => execFileSync("cargo", [...cargo, ...cargoArgs], { cwd: root, encoding: "utf8", env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "inherit"] });
function pixels(input: string) {
  if (!decoded.has(input)) {
    const file = join(work, decoded.size + ".rgba");
    const { width, height } = JSON.parse(native(["fixture", input, file]));
    decoded.set(input, { file, image: { width, height, data: new Uint8Array(readFileSync(file)) } });
  }
  return decoded.get(input)!;
}
const applies = selected.filter(([, t]) => t[0] === "apply");
const byInput = new Map<string, [string, string[]][]>();
for (const entry of applies) {
  const input = fill(entry[1])[1];
  byInput.set(input, [...(byInput.get(input) ?? []), entry]);
}
const nativeTimes: Record<string, { one: number; all: number }> = {};
for (const [input, group] of byInput) {
  const { file, image } = pixels(input);
  const caseFile = join(work, "cases.json");
  writeFileSync(caseFile, JSON.stringify(group.map(([name, t]) => ({ id: name, recipe: recipeOf(name, t) }))));
  const benchArgs = ["bench", caseFile, file, String(image.width), String(image.height), String(runs)];
  const one = JSON.parse(native(benchArgs, { RAYON_NUM_THREADS: "1" }));
  const all = JSON.parse(native(benchArgs));
  for (const [name] of group) nativeTimes[name] = { one: one[name], all: all[name] };
}
const engine: string[] = [];
for (const [name, template] of applies) {
  const { image } = pixels(fill(template)[1]);
  const recipe = recipeOf(name, template);
  const w = await time(() => wasm.dither(image, { recipe }));
  const ts = await time(() => runPipeline(image, resolveRecipe(recipe)));
  const par = pool ? await time(() => runPipelineParallel(image, resolveRecipe(recipe), pool)) : undefined;
  const n = nativeTimes[name];
  const parCells = pool ? ` ${ms(par)} | ${ratio(par, n.all)} |` : "";
  engine.push(`| ${name} | ${image.width}x${image.height} | ${ms(n.one)} | ${ms(n.all)} | ${ms(w)} | ${ms(ts)} | ${ratio(ts, n.one)} | ${ratio(ts, w)} |${parCells}`);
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
  `dith v0.8.1 native vs diths@0.8.1 (WebAssembly) vs the TS core, Node ${process.versions.node}, ${cpu || process.arch}, median of ${runs} runs, milliseconds.`,
  "",
  "**End to end** (decode, pipeline, encode; native includes process start)",
  "",
  "| case | native CLI | wasm | ts | ts / native | ts / wasm |",
  "| --- | ---: | ---: | ---: | ---: | ---: |",
  ...e2e,
  "",
  "**Engine only** (preprocess, palette, dither, finalize on decoded RGBA)",
  "",
  `| case | size | native 1 thread | native all cores | wasm | ts | ts / native 1T | ts / wasm |${pool ? ` ts ${pool.size} workers | ts ${pool.size}w / native all |` : ""}`,
  `| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |${pool ? " ---: | ---: |" : ""}`,
  ...engine,
].join("\n");
console.log(md);
const out = opt("--markdown");
if (out) writeFileSync(out, md + "\n");
