#!/usr/bin/env node
/**
 * GIF codec check against the frozen v0.8.1 oracle, on Node, Bun or Deno:
 *
 *   node test/codecs/gif.ts [--verbose] [--grep <id>]
 *   bun test/codecs/gif.ts
 *   deno run --no-lock --allow-read test/codecs/gif.ts
 *
 * - Still encode: every case writing a one-frame GIF re-encodes its reference pixels with
 *   `encodeGifStill` and must match the oracle file's SHA-256.
 * - Animated encode: every animated GIF case re-encodes its reference frames through a mirror of
 *   animate.rs `encode_gif` (./gif-anim.ts) on `lzwCompress` and `writeGif`; byte-identical is the bar.
 * - gif crate encoder: `encodeGifFallback` and `encodeGifQuantized` on fixed synthetic frames
 *   (./gif-quantized.ts) must write the files v0.8.1's Rust wrote for them.
 * - Decode: the GIF fixtures decode (`decodeGifFrames`, as the oracle decoded them) to their recorded
 *   RGBA, frame count and delays, and every GIF written above round-trips to its case's pixels.
 *
 * Exit status 1 when any check fails. Timings are the median of several runs per fixture.
 */

import { readFile } from "node:fs/promises";
import { decodeGif, decodeGifFrames, encodeGifFallback, encodeGifQuantized, encodeGifStill } from "../../src/core/codecs/gif.ts";
import { decodePng } from "../../src/core/codecs/png.ts";
import { parseHex } from "../../src/core/color.ts";
import { Palette } from "../../src/core/palette/palette.ts";
import type { Frame, Image, Rgb } from "../../src/core/types.ts";
import type { Manifest, OracleCase, OracleOutput } from "../parity/harness.ts";
import { encodeAnimatedGif, nearestFallbacks } from "./gif-anim.ts";
import { QUANTIZED_CASES, quantizedFrames } from "./gif-quantized.ts";

const args = process.argv.slice(2);
const verbose = args.includes("--verbose");
const grep = args.flatMap((a, i) => (a === "--grep" ? [args[i + 1]] : []));
const oracle = new URL("../../oracle/", import.meta.url);
const read = async (path: string): Promise<Uint8Array> => new Uint8Array(await readFile(new URL(path, oracle)));
const manifest = JSON.parse(new TextDecoder().decode(await read("manifest.json"))) as Manifest;

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Median wall time of `fn` in ms over a few runs (after one warm-up), and its last result. */
function timed<T>(fn: () => T, runs = 5): { value: T; ms: number } {
  let value = fn();
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    value = fn();
    times.push(performance.now() - t);
  }
  times.sort((a, b) => a - b);
  return { value, ms: times[times.length >> 1] };
}

function concat(frames: readonly Frame[]): Uint8Array {
  const out = new Uint8Array(frames.reduce((n, f) => n + f.image.data.length, 0));
  let o = 0;
  for (const f of frames) {
    out.set(f.image.data, o);
    o += f.image.data.length;
  }
  return out;
}

function split(strip: Image, width: number, height: number, count: number): Image[] {
  const size = width * height * 4;
  return Array.from({ length: count }, (_, i) => ({ width, height, data: strip.data.slice(i * size, (i + 1) * size) }));
}

type Report = { palette_colors?: string[]; palette_name?: string; loops?: number } | null;

function reportOf(c: OracleCase): Report {
  if (c.report) return c.report as Report;
  if (typeof c.stdout === "string" && c.stdout.trimStart().startsWith("{")) return JSON.parse(c.stdout) as Report;
  return null;
}

function paletteOf(c: OracleCase): Rgb[] {
  const report = reportOf(c);
  if (report?.palette_colors) return report.palette_colors.map(parseHex);
  const spec = (c.recipe?.palette ?? {}) as { mode?: string; value?: unknown };
  if (spec.mode === "colors" && Array.isArray(spec.value)) return spec.value as Rgb[];
  const name =
    report?.palette_name ?? (typeof spec.value === "string" ? spec.value : (manifest.default_recipe.palette as { value: string }).value);
  return [...Palette.byName(name).colors];
}

function loopsOf(c: OracleCase): number {
  const report = reportOf(c);
  if (typeof report?.loops === "number") return report.loops;
  const at = c.argv.indexOf("--loops");
  return at >= 0 ? Number(c.argv[at + 1]) : 0;
}

interface Row {
  id: string;
  ok: boolean;
  detail: string;
  bytes?: number;
  oracle?: number;
  encodeMs?: number;
  decodeMs?: number;
}

const groups: Record<string, Row[]> = {
  "still encode": [],
  "animated encode": [],
  "gif crate encode": [],
  "fixture decode": [],
  "round-trip decode": [],
};
const selected = (id: string): boolean => !grep.length || grep.some((g) => id.includes(g));

async function roundTrip(id: string, bytes: Uint8Array, expected: OracleOutput): Promise<void> {
  const image = expected.image!;
  const { value: frames, ms } = timed(() => decodeGifFrames(bytes));
  const delays = frames.map((f) => f.delayMs);
  const problems: string[] = [];
  if (frames.length !== image.frames) problems.push(`${frames.length} frames, oracle ${image.frames}`);
  if (image.frames > 1 && delays.join() !== image.delays_ms.join()) problems.push(`delays ${delays.join()} vs ${image.delays_ms.join()}`);
  if ((await sha256(concat(frames))) !== image.rgba_sha256) problems.push("RGBA differs");
  const still = decodeGif(bytes);
  const first = frames[0].image.data;
  for (let i = 0; i < first.length; i += 4) {
    const clear = first[i + 3] === 0;
    if (
      clear
        ? still.data[i + 3] !== 0
        : still.data[i] !== first[i] ||
          still.data[i + 1] !== first[i + 1] ||
          still.data[i + 2] !== first[i + 2] ||
          still.data[i + 3] !== first[i + 3]
    ) {
      problems.push(`decodeGif differs from frame 0 at pixel ${i / 4}`);
      break;
    }
  }
  groups["round-trip decode"].push({ id, ok: !problems.length, detail: problems.join("; "), decodeMs: ms });
}

for (const c of manifest.cases) {
  if (!selected(c.id)) continue;
  for (const o of c.outputs) {
    if (o.format !== "gif" || !o.image?.ref) continue;
    const strip = decodePng(await read(o.image.ref));
    const id = c.outputs.length > 1 ? `${c.id}/${o.path}` : c.id;
    if (o.image.frames === 1) {
      const { value: bytes, ms } = timed(() => encodeGifStill(strip));
      if (!bytes) {
        groups["still encode"].push({ id, ok: false, detail: "encodeGifStill returned null" });
        continue;
      }
      const ok = (await sha256(bytes)) === o.sha256;
      groups["still encode"].push({
        id,
        ok,
        detail: ok ? "" : `${bytes.length} bytes, oracle ${o.bytes}`,
        bytes: bytes.length,
        oracle: o.bytes,
        encodeMs: ms,
      });
      await roundTrip(id, bytes, o);
    } else {
      const frames = split(strip, o.image.width, o.image.height, o.image.frames);
      const palette = paletteOf(c);
      const { value: bytes, ms } = timed(
        () => encodeAnimatedGif(frames, o.image!.delays_ms, palette, loopsOf(c), c.argv.includes("--per-frame-palette")),
        3,
      );
      if (!bytes) {
        groups["animated encode"].push({ id, ok: false, detail: "quantized GIF path (not mirrored)" });
        continue;
      }
      const ok = (await sha256(bytes)) === o.sha256;
      groups["animated encode"].push({
        id,
        ok,
        detail: ok ? "" : `${bytes.length} bytes, oracle ${o.bytes}`,
        bytes: bytes.length,
        oracle: o.bytes,
        encodeMs: ms,
      });
      await roundTrip(id, bytes, o);
    }
  }
}

const noQuantizer = (): never => {
  throw new Error("a frame over 256 colors reached the quantizer");
};
for (const c of QUANTIZED_CASES) {
  if (!selected(c.name)) continue;
  const frames = quantizedFrames(c);
  const encode = (): Uint8Array =>
    c.kind === "still"
      ? encodeGifFallback(frames[0], noQuantizer)
      : encodeGifQuantized(
          frames.map((image, i) => ({ image, delayMs: c.delaysMs[i] })),
          c.loops,
          noQuantizer,
        );
  const { value: bytes, ms } = timed(encode);
  const problems: string[] = [];
  if ((await sha256(bytes)) !== c.sha256) problems.push(`${bytes.length} bytes, v0.8.1 wrote ${c.bytes}`);
  const back = decodeGifFrames(bytes);
  for (let f = 0; f < frames.length && !problems.length; f++) {
    const want = frames[f].data;
    const got = back[f].image.data;
    for (let i = 0; i < want.length; i += 4) {
      const clear = want[i + 3] === 0;
      if (clear ? got[i + 3] !== 0 : got[i] !== want[i] || got[i + 1] !== want[i + 1] || got[i + 2] !== want[i + 2] || got[i + 3] !== 255) {
        problems.push(`frame ${f} decodes differently at pixel ${i / 4}`);
        break;
      }
    }
  }
  groups["gif crate encode"].push({
    id: c.name,
    ok: !problems.length,
    detail: problems.join("; "),
    bytes: bytes.length,
    oracle: c.bytes,
    encodeMs: ms,
  });
}

for (const [name, input] of Object.entries(manifest.inputs)) {
  if (input.format !== "gif" || !input.image || !selected(name)) continue;
  const bytes = await read(`inputs/${name}`);
  const { value: frames, ms } = timed(() => decodeGifFrames(bytes));
  const image = input.image;
  const problems: string[] = [];
  if (frames.length !== image.frames) problems.push(`${frames.length} frames, oracle ${image.frames}`);
  const delays = frames.map((f) => f.delayMs).join();
  if (image.frames > 1 && delays !== image.delays_ms.join()) problems.push(`delays ${delays} vs ${image.delays_ms.join()}`);
  if (frames[0] && (frames[0].image.width !== image.width || frames[0].image.height !== image.height)) problems.push("size differs");
  if ((await sha256(concat(frames))) !== image.rgba_sha256) problems.push("RGBA differs");
  const still = timed(() => decodeGif(bytes));
  const first = frames[0].image.data;
  let transparent = 0;
  for (let i = 0; i < first.length; i += 4) {
    if (still.value.data[i + 3] === 0) transparent++;
    else if (
      still.value.data[i] !== first[i] ||
      still.value.data[i + 1] !== first[i + 1] ||
      still.value.data[i + 2] !== first[i + 2] ||
      still.value.data[i + 3] !== first[i + 3]
    ) {
      problems.push(`decodeGif differs from frame 0 at pixel ${i / 4}`);
      break;
    }
  }
  groups["fixture decode"].push({
    id: name,
    ok: !problems.length,
    detail:
      problems.join("; ") ||
      `${frames.length} frames, delays ${delays}; decodeGif ${still.ms.toFixed(2)} ms, ${transparent} transparent pixels in frame 0`,
    decodeMs: ms,
  });
}

const runtime =
  typeof (globalThis as { Bun?: unknown }).Bun !== "undefined"
    ? "Bun"
    : typeof (globalThis as { Deno?: unknown }).Deno !== "undefined"
      ? "Deno"
      : `Node ${process.versions.node}`;
const median = (xs: number[]): number => (xs.length ? [...xs].sort((a, b) => a - b)[xs.length >> 1] : 0);
const lines = [`GIF codec vs oracle ${manifest.dith} on ${runtime}`];
let failed = 0;
for (const [name, rows] of Object.entries(groups)) {
  const pass = rows.filter((r) => r.ok).length;
  failed += rows.length - pass;
  const enc = rows.flatMap((r) => (r.encodeMs === undefined ? [] : [r.encodeMs]));
  const dec = rows.flatMap((r) => (r.decodeMs === undefined ? [] : [r.decodeMs]));
  const sized = rows.filter((r) => r.bytes !== undefined);
  const size = sized.length
    ? `, ${sized.reduce((n, r) => n + r.bytes!, 0)} bytes vs oracle ${sized.reduce((n, r) => n + r.oracle!, 0)}`
    : "";
  const time = [
    enc.length ? `encode median ${median(enc).toFixed(3)} ms, max ${Math.max(...enc).toFixed(3)} ms` : "",
    dec.length ? `decode median ${median(dec).toFixed(3)} ms, max ${Math.max(...dec).toFixed(3)} ms` : "",
  ]
    .filter(Boolean)
    .join(", ");
  lines.push(`  ${name}: ${pass}/${rows.length} pass${size}${time ? ` (${time})` : ""}`);
  for (const r of rows) {
    if (!r.ok) lines.push(`    FAIL ${r.id}: ${r.detail}`);
    else if (verbose)
      lines.push(
        `    pass ${r.id}${r.detail ? `: ${r.detail}` : ""}${r.encodeMs !== undefined ? ` [encode ${r.encodeMs.toFixed(3)} ms]` : ""}${r.decodeMs !== undefined ? ` [decode ${r.decodeMs.toFixed(3)} ms]` : ""}`,
      );
  }
}
if (nearestFallbacks) lines.push(`  note: ${nearestFallbacks} animated-frame lookups fell back to the nearest palette color`);
console.log(lines.join("\n"));
process.exitCode = failed ? 1 : 0;
