#!/usr/bin/env node
/**
 * Run the TS core against the v0.8.1 oracle from Node, Bun or Deno.
 *
 *   node test/parity/run.ts                                   every case
 *   node test/parity/run.ts --tag dither:floyd-steinberg      only cases with that tag
 *   node test/parity/run.ts --tag dither: --tag colorspace:srgb   tag groups AND, commas OR
 *   node test/parity/run.ts --grep preset/manga --verbose     id substrings; list every result
 *   node test/parity/run.ts --decode                          also check every input fixture decodes
 *   node test/parity/run.ts --encode                          also re-encode every lossless output from its reference pixels
 *   node test/parity/run.ts --refs                            check every stored reference decodes to its hash
 *   node test/parity/run.ts --markdown summary.md             write a summary table
 *   node test/parity/run.ts --workers 4                       row-parallel stages on 4 worker threads, 7-row bands (same pixels)
 *
 * Exit status 1 when any case fails. Skipped cases (features still throwing notPorted) are listed by
 * feature, most-blocking first.
 */

import { readFile, writeFile } from "node:fs/promises";
import { check, decodeCases, encodeCases, loadManifest, referencePixels, select, summarize, type Result, type Source } from "./harness.ts";
import { useWorkers } from "./runners.ts";
import { threadPool } from "./thread-pool.ts";

const args = process.argv.slice(2);
const all = (flag: string) => args.flatMap((a, i) => (a === flag ? [args[i + 1]] : []));
const oracleDir = new URL("../../oracle/", import.meta.url);
const source: Source = { read: async (path) => new Uint8Array(await readFile(new URL(path, oracleDir))) };

const manifest = await loadManifest(source);
const workerCount = Number(all("--workers")[0] ?? 0);
// Oracle images are small: split every image into odd 7-row bands so band seams are exercised.
const workers = workerCount > 0 ? threadPool(workerCount, { bandRows: 7, minPixels: 0 }) : undefined;
useWorkers(workers);
if (args.includes("--refs")) {
  const images = [...Object.values(manifest.inputs), ...manifest.cases.flatMap((c) => c.outputs)].flatMap((o) => (o.image?.ref ? [o.image] : []));
  const unique = [...new Map(images.map((i) => [i.ref, i])).values()];
  for (const image of unique) await referencePixels(source, image);
  console.log(`${unique.length} reference images decode to their recorded hashes`);
}
const pool = [
  ...(args.includes("--decode") || all("--tag").some((t) => t.startsWith("decode")) ? decodeCases(manifest) : []),
  ...(args.includes("--encode") || all("--tag").some((t) => t.startsWith("encode")) ? encodeCases(manifest) : []),
  ...manifest.cases,
];
const cases = select(pool, { tags: all("--tag"), grep: all("--grep") });
const started = performance.now();
const results: Result[] = [];
for (const c of cases) results.push(await check(source, manifest, c));
const s = summarize(results);
const runtime = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "Bun" : typeof (globalThis as { Deno?: unknown }).Deno !== "undefined" ? "Deno" : "Node " + process.versions.node;

const lines: string[] = [];
lines.push(`oracle ${manifest.dith} (${manifest.commit.slice(0, 9)}) on ${runtime}${workers ? ` with ${workers.size} workers` : ""}: ${s.total} cases, ${s.pass} pass, ${s.fail} fail, ${s.skip} not ported (${((performance.now() - started) / 1000).toFixed(1)} s)`);
const sized = results.filter((r) => r.sizes?.length);
if (sized.length) {
  const ours = sized.reduce((n, r) => n + r.sizes![0].bytes, 0);
  const theirs = sized.reduce((n, r) => n + r.sizes![0].oracle, 0);
  lines.push(`encoded size vs v0.8.1 over ${sized.length} cases: ${((ours / theirs) * 100).toFixed(1)}% (${ours} vs ${theirs} bytes)`);
  const identical = sized.filter((r) => r.checks.includes("bytes")).length;
  lines.push(`byte-identical to v0.8.1: ${identical} of ${sized.length} encoded outputs`);
}
for (const r of results.filter((r) => r.status === "fail").slice(0, 50)) lines.push(`  FAIL ${r.id}: ${r.detail}`);
if (args.includes("--verbose")) for (const r of results.filter((r) => r.status !== "fail")) lines.push(`  ${r.status.toUpperCase()} ${r.id}${r.feature ? ` (${r.feature})` : ` [${r.checks.join(", ")}]`}`);
if (s.blockers.length) lines.push("not ported, by cases blocked: " + s.blockers.slice(0, 20).map(([f, n]) => `${f} ${n}`).join(", "));
console.log(lines.join("\n"));

const md = all("--markdown")[0];
if (md) {
  const table = ["| | cases |", "| --- | ---: |", `| pass | ${s.pass} |`, `| fail | ${s.fail} |`, `| not ported | ${s.skip} |`, "", "| blocking feature | cases |", "| --- | ---: |", ...s.blockers.map(([f, n]) => `| ${f} | ${n} |`)];
  await writeFile(md, `### Parity with dith ${manifest.dith}\n\n${lines[0]}\n\n${table.join("\n")}\n`);
}
workers?.close();
process.exitCode = s.fail ? 1 : 0;
