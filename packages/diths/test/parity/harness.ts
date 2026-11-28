/**
 * Parity harness: runs the pure-TS core against the frozen v0.8.1 oracle (packages/diths/oracle).
 * Runtime-agnostic: give it a Source that reads oracle files (fs on Node/Bun/Deno, fetch in
 * browsers). Each case passes, fails with a pixel diff, or is skipped because a feature it needs
 * still throws notPorted (reported by feature, so a port thread sees what is left).
 */

import { NOT_PORTED } from "../../src/core/index.ts";
import { decodePng } from "../../src/core/codecs/png.ts";
import { Mismatch, run as runCase } from "./runners.ts";

export interface Source {
  /** Bytes of a file under oracle/, e.g. "manifest.json", "inputs/photo.png", "refs/ab12.png". */
  read(path: string): Promise<Uint8Array>;
}

export interface OracleImage {
  width: number;
  height: number;
  frames: number;
  delays_ms: number[];
  rgba_sha256: string;
  ref?: string;
}

export interface OracleOutput {
  path: string;
  bytes: number;
  sha256: string;
  format: string;
  ref?: string;
  image?: OracleImage;
}

export interface OracleCase {
  id: string;
  tags: string[];
  argv: string[];
  inputs: string[];
  recipe?: Record<string, unknown>;
  exit: number;
  report: Record<string, unknown> | null;
  /** cli/* cases: the exact stdout and stderr (paths as {in}/{out}, timings as <ms>; binary stdout described like an output file), extra environment and stdin file. */
  stdout?: string | OracleOutput;
  stderr?: string;
  env?: Record<string, string>;
  stdin?: string;
  outputs: OracleOutput[];
}

export interface Manifest {
  format: number;
  dith: string;
  commit: string;
  default_recipe: Record<string, unknown>;
  inputs: Record<string, OracleOutput>;
  cases: OracleCase[];
}

export type Status = "pass" | "fail" | "skip";

export interface Result {
  id: string;
  status: Status;
  /** For skips: the first unported feature the case reached. */
  feature?: string;
  /** For failures: what differed. */
  detail?: string;
  /** Checks that ran, e.g. "pixels", "decode", "png-roundtrip", "report". */
  checks: string[];
  /** Encoded size against v0.8.1's, for each encoder check. */
  sizes?: { format: string; bytes: number; oracle: number }[];
  ms: number;
}

export interface Filter {
  /** Every group must match: each group is a comma list of tags or tag prefixes ("dither:" or "dither"), any of which matches. */
  tags?: string[];
  /** Case id substrings, any of which matches. */
  grep?: string[];
}

export async function loadManifest(source: Source): Promise<Manifest> {
  return JSON.parse(new TextDecoder().decode(await source.read("manifest.json")));
}

/** Formats whose stored reference pixels are exactly what dith encoded, so they can be re-encoded. */
const LOSSLESS = new Set(["png", "gif", "webp", "bmp", "tiff"]);

/**
 * Encode-only pseudo-cases: every distinct still image (and APNG) the oracle wrote in a lossless
 * format, re-encoded from its reference pixels. The encoder must write the same bytes, or at least bytes
 * that decode to the same pixels. Independent of the pixel pipeline, so encoders can be checked
 * before every dither path is ported.
 */
export function encodeCases(manifest: Manifest): OracleCase[] {
  const seen = new Set<string>();
  const out: OracleCase[] = [];
  for (const c of manifest.cases) {
    for (const output of c.outputs) {
      if (!LOSSLESS.has(output.format) || !output.image?.ref || seen.has(output.sha256)) continue;
      if (output.image.frames !== 1 && output.format !== "png") continue;
      seen.add(output.sha256);
      const optimize = c.argv.includes("--optimize");
      out.push({
        id: "encode/" + c.id + "/" + output.path,
        tags: ["encode", "format:" + output.format, ...(optimize ? ["optimize"] : [])],
        argv: c.argv.filter((a, i) => a === "--optimize" || a === "--loops" || c.argv[i - 1] === "--loops"),
        inputs: [],
        exit: 0,
        report: null,
        outputs: [output],
      });
    }
  }
  return out;
}

/** Decode-only pseudo-cases: every image fixture must decode to the pixels dith decoded it to. */
export function decodeCases(manifest: Manifest): OracleCase[] {
  return Object.values(manifest.inputs)
    .filter((input) => input.image)
    .map((input) => ({
      id: "decode/" + input.path,
      tags: ["decode", "input:" + ({ jpg: "jpeg", tif: "tiff" }[input.path.split(".").pop()!] ?? input.path.split(".").pop()!)],
      argv: [],
      inputs: [input.path],
      exit: 0,
      report: null,
      outputs: [{ ...input, path: input.path }],
    }));
}

function tagMatches(tags: string[], want: string): boolean {
  return tags.some((t) => t === want || (want.endsWith(":") ? t.startsWith(want) : t.startsWith(want + ":")));
}

export function select(cases: OracleCase[], filter: Filter = {}): OracleCase[] {
  return cases.filter((c) => {
    if (filter.grep?.length && !filter.grep.some((g) => c.id.includes(g))) return false;
    return (filter.tags ?? []).every((group) => group.split(",").some((t) => tagMatches(c.tags, t.trim())));
  });
}

export async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** RGBA frames (stacked vertically) the oracle recorded for an output, from its reference PNG. */
export async function referencePixels(source: Source, image: OracleImage): Promise<Uint8Array> {
  if (!image.ref) throw new Error("no reference pixels stored");
  const strip = decodePng(await source.read(image.ref));
  if ((await sha256(strip.data)) !== image.rgba_sha256) throw new Error(`reference ${image.ref} does not decode to its recorded hash (PNG decoder bug?)`);
  return strip.data;
}

/** Compare RGBA frames with the oracle: hash first, then a pixel diff from the reference on mismatch. */
export async function comparePixels(source: Source, expected: OracleImage, width: number, height: number, frames: Uint8Array): Promise<string | undefined> {
  if (width !== expected.width || height !== expected.height || frames.length !== expected.width * expected.height * 4 * expected.frames) {
    return `size ${width}x${height}x${frames.length / (width * height * 4)} frames, oracle ${expected.width}x${expected.height}x${expected.frames}`;
  }
  if ((await sha256(frames)) === expected.rgba_sha256) return undefined;
  if (!expected.ref) return "pixels differ (no reference stored to locate them)";
  const want = await referencePixels(source, expected);
  let count = 0;
  let first = "";
  let maxDelta = 0;
  for (let i = 0; i < want.length; i += 4) {
    let differs = false;
    for (let k = 0; k < 4; k++) {
      const d = Math.abs(want[i + k] - frames[i + k]);
      if (d) {
        differs = true;
        if (d > maxDelta) maxDelta = d;
      }
    }
    if (differs && count++ === 0) {
      const p = i / 4;
      const frame = Math.floor(p / (width * height));
      const x = p % width;
      const y = Math.floor(p / width) % height;
      first = `(${x}, ${y}${expected.frames > 1 ? `, frame ${frame}` : ""}) got [${frames.subarray(i, i + 4).join(",")}] want [${want.subarray(i, i + 4).join(",")}]`;
    }
  }
  return `${count} of ${want.length / 4} pixels differ (max channel delta ${maxDelta}); first at ${first}`;
}

/** Run one case and classify it. */
export async function check(source: Source, manifest: Manifest, c: OracleCase): Promise<Result> {
  const started = performance.now();
  const result: Result = { id: c.id, status: "pass", checks: [], ms: 0 };
  try {
    await runCase(source, manifest, c, result);
  } catch (err) {
    const e = err as { code?: string; validValues?: string[]; message?: string; stack?: string };
    if (e?.code === NOT_PORTED) {
      result.status = "skip";
      result.feature = e.validValues?.[0] ?? e.message;
    } else {
      result.status = "fail";
      result.detail = err instanceof Mismatch ? err.message : "threw " + (e?.stack ?? e?.message ?? String(err)).split("\n").slice(0, 3).join(" | ");
    }
  }
  result.ms = performance.now() - started;
  return result;
}

export interface Summary {
  total: number;
  pass: number;
  fail: number;
  skip: number;
  /** Unported features, most-blocking first. */
  blockers: [string, number][];
}

export function summarize(results: Result[]): Summary {
  const blockers = new Map<string, number>();
  for (const r of results) if (r.status === "skip") blockers.set(r.feature!, (blockers.get(r.feature!) ?? 0) + 1);
  return {
    total: results.length,
    pass: results.filter((r) => r.status === "pass").length,
    fail: results.filter((r) => r.status === "fail").length,
    skip: results.filter((r) => r.status === "skip").length,
    blockers: [...blockers].sort((a, b) => b[1] - a[1]),
  };
}
