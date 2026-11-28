/**
 * The CLI's acceptance test: every `cli/*` case of the v0.8.1 oracle (packages/diths/oracle), plus
 * the error cases that are CLI behaviour, run against this CLI exactly as the oracle ran the Rust
 * one (oracle/generate.mjs runCase): same argv, stdin, env, HOME and working directory. Stdout,
 * stderr and the exit status must match after the oracle's normalization ({in}/, {out}/, <ms>), and
 * every file written must have the oracle's bytes (or, for images, decode to its pixels).
 *
 *   bun test/oracle.ts                     run with `bun src/main.ts`
 *   bun test/oracle.ts --bin dist/dith     run a compiled binary
 *   bun test/oracle.ts --grep preset --verbose
 */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { decodeImage } from "diths/core";
import { decodeGifFrames } from "../../../packages/diths/src/core/codecs/gif.ts";

interface OracleImage {
  width: number;
  height: number;
  frames: number;
  delays_ms: number[];
  rgba_sha256: string;
}
interface OracleOutput {
  path: string;
  bytes: number;
  sha256: string;
  format: string;
  ref?: string;
  image?: OracleImage;
}
interface OracleCase {
  id: string;
  tags: string[];
  argv: string[];
  env?: Record<string, string>;
  stdin?: string;
  exit: number;
  stdout?: string | OracleOutput;
  stderr?: string;
  report: Record<string, unknown> | null;
  outputs: OracleOutput[];
}

const here = import.meta.dirname;
const oracle = resolve(here, "../../../packages/diths/oracle");
const inputsDir = join(oracle, "inputs");
const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args[i + 1];
};
const bin = opt("--bin");
const command = bin ? [resolve(bin)] : [process.execPath, resolve(here, "../src/main.ts")];
const grep = opt("--grep");
const verbose = args.includes("--verbose");
const jobs = Number(opt("--jobs") ?? 8);

const manifest = JSON.parse(readFileSync(join(oracle, "manifest.json"), "utf8")) as { cases: OracleCase[] };
/** CLI-level cases, and error cases that only a CLI can produce (file system, argument parser). */
const CLI_ERRORS = new Set(["error/missing-input", "error/not-an-image", "error/frames-and-duration"]);
const RECIPE_COMMANDS = new Set(["apply", "generate", "animate"]);
const cases = manifest.cases.filter((c) => (c.tags.includes("cli") || CLI_ERRORS.has(c.id)) && (!grep || c.id.includes(grep)));

const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

function normalizeText(text: string, out: string): string {
  return text
    .split(inputsDir)
    .join("{in}")
    .split(out)
    .join("{out}")
    .replace(/"elapsed_ms": \d+/g, '"elapsed_ms": "<ms>"')
    .replace(/\b\d+ms\b/g, "<ms>ms");
}

function normalize(value: unknown, out: string): unknown {
  if (typeof value === "string") return value.split(inputsDir).join("{in}").split(out).join("{out}");
  if (Array.isArray(value)) return value.map((v) => normalize(v, out));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(([k]) => k !== "elapsed_ms")
        .map(([k, v]) => [k, normalize(v, out)]),
    );
  return value;
}

function listFiles(dir: string): string[] {
  return (readdirSync(dir, { recursive: true }) as string[]).filter((f) => statSync(join(dir, f)).isFile()).sort();
}

function firstDiff(got: string, want: string): string {
  let i = 0;
  while (i < got.length && got[i] === want[i]) i++;
  return `at char ${i}: got ${JSON.stringify(got.slice(Math.max(0, i - 40), i + 80))} want ${JSON.stringify(want.slice(Math.max(0, i - 40), i + 80))}`;
}

/** The oracle's decoded-RGBA hash of an image file: every frame, composited, one after another. */
function rgbaSha(bytes: Uint8Array, format: string): string {
  if (format === "gif") {
    const frames = decodeGifFrames(bytes);
    const total = new Uint8Array(frames.reduce((n, f) => n + f.image.data.length, 0));
    let at = 0;
    for (const f of frames) {
      total.set(f.image.data, at);
      at += f.image.data.length;
    }
    return sha256(total);
  }
  return sha256(decodeImage(bytes).data);
}

function checkFile(bytes: Uint8Array, want: OracleOutput, what: string): string | undefined {
  if (sha256(bytes) === want.sha256) return undefined;
  if (want.image) {
    try {
      if (rgbaSha(bytes, want.format) === want.image.rgba_sha256) return undefined;
    } catch (err) {
      return `${what}: ${bytes.length} bytes (oracle ${want.bytes}) and it does not decode: ${(err as Error).message}`;
    }
    return `${what}: ${bytes.length} bytes (oracle ${want.bytes}), decodes to different pixels`;
  }
  if (want.ref) return `${what}: text differs ${firstDiff(new TextDecoder().decode(bytes), readFileSync(join(oracle, want.ref), "utf8"))}`;
  return `${what}: ${bytes.length} bytes differ from the oracle's ${want.bytes}`;
}

/** The problems a case shows, or null when its command is not ported yet. */
async function runCase(c: OracleCase, work: string): Promise<string[] | null> {
  const slug = c.id.replace(/[^a-z0-9.-]+/gi, "_");
  const out = join(work, slug);
  const home = join(work, "home-" + slug);
  mkdirSync(out, { recursive: true });
  mkdirSync(join(home, ".config"), { recursive: true });
  const fill = (a: string) => a.replaceAll("{in}", inputsDir).replaceAll("{out}", out);
  const raw = c.tags.includes("cli");
  const argv = c.argv.map(fill);
  const extra = raw || !RECIPE_COMMANDS.has(c.argv[0]) ? [] : ["--emit-recipe"];
  const json = raw || c.argv[0] === "capabilities" ? [] : ["--json"];
  const env: Record<string, string | undefined> = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config") };
  for (const k of ["DITH_PRESETS_DIR", "TMUX", "STY", "TERM_PROGRAM", "KITTY_WINDOW_ID", "COLUMNS"]) delete env[k];
  for (const [k, v] of Object.entries(c.env ?? {})) env[k] = fill(v);
  const child = spawn(command[0], [...command.slice(1), ...json, ...argv, ...extra], { cwd: out, env, stdio: ["pipe", "pipe", "pipe"] });
  // A command may exit without reading stdin; the broken pipe is not a test failure.
  child.stdin.on("error", () => {});
  if (c.stdin) createReadStream(fill(c.stdin)).pipe(child.stdin);
  else child.stdin.end();
  const collect = (stream: NodeJS.ReadableStream) =>
    new Promise<Buffer>((done) => {
      const parts: Buffer[] = [];
      stream.on("data", (d: Buffer) => parts.push(d));
      stream.on("end", () => done(Buffer.concat(parts)));
    });
  const [stdoutBytes, stderrBytes, exit] = await Promise.all([
    collect(child.stdout),
    collect(child.stderr),
    new Promise<number>((done) => child.on("close", (code) => done(code ?? 1))),
  ]);
  const stderrText = stderrBytes.toString("utf8");
  if (stderrText.includes("is not ported to the TypeScript CLI yet")) {
    rmSync(out, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
    return null;
  }
  const problems: string[] = [];
  if (exit !== c.exit) problems.push(`exit ${exit}, oracle ${c.exit}`);
  const stderr = normalizeText(stderrText, out);
  if (raw) {
    if (typeof c.stdout === "object") {
      const p = c.stdout ? checkFile(stdoutBytes, c.stdout, "stdout") : undefined;
      if (p) problems.push(p);
    } else {
      const stdout = normalizeText(new TextDecoder().decode(stdoutBytes), out);
      if (stdout !== (c.stdout ?? "")) problems.push("stdout " + firstDiff(stdout, c.stdout ?? ""));
    }
    if (stderr !== (c.stderr ?? "")) problems.push("stderr " + firstDiff(stderr, c.stderr ?? ""));
  } else {
    let text = new TextDecoder().decode(stdoutBytes);
    if (!text && stderrText) text = stderrText;
    let report: unknown;
    try {
      report = normalize(JSON.parse(text), out);
    } catch {
      report = text ? { stdout: normalize(text, out) } : null;
    }
    if (report && typeof report === "object" && "recipe" in report) delete (report as Record<string, unknown>).recipe;
    if (JSON.stringify(report) !== JSON.stringify(c.report))
      problems.push("report " + firstDiff(JSON.stringify(report), JSON.stringify(c.report)));
  }
  const files = listFiles(out);
  const want = c.outputs.map((o) => o.path);
  if (JSON.stringify(files) !== JSON.stringify(want)) problems.push(`files ${JSON.stringify(files)}, oracle ${JSON.stringify(want)}`);
  for (const o of c.outputs) {
    if (!files.includes(o.path)) continue;
    const p = checkFile(readFileSync(join(out, o.path)), o, o.path);
    if (p) problems.push(p);
  }
  rmSync(out, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
  return problems;
}

const work = mkdtempSync(join(tmpdir(), "dith-oracle-"));
const failures: [string, string[]][] = [];
let skipped = 0;
let next = 0;
await Promise.all(
  Array.from({ length: jobs }, async () => {
    while (next < cases.length) {
      const c = cases[next++];
      const problems = await runCase(c, work);
      if (!problems) skipped++;
      else if (problems.length) failures.push([c.id, problems]);
      if (verbose)
        console.log(
          `${!problems ? "skip" : problems.length ? "FAIL" : "pass"} ${c.id}${problems?.length ? "\n  " + problems.join("\n  ") : ""}`,
        );
    }
  }),
);
rmSync(work, { recursive: true, force: true });
failures.sort(([a], [b]) => (a < b ? -1 : 1));
if (!verbose) for (const [id, problems] of failures) console.log(`FAIL ${id}\n  ${problems.join("\n  ")}`);
console.log(
  `\n${cases.length - failures.length - skipped} of ${cases.length} CLI oracle cases pass, ${failures.length} fail, ${skipped} skipped (command not ported yet) (${bin ? bin : "bun src/main.ts"})`,
);
process.exitCode = failures.length ? 1 : 0;
