#!/usr/bin/env node
/**
 * The JPEG codecs against the v0.8.1 oracle, on Node, Bun or Deno:
 *
 *   node test/codecs/jpeg.ts
 *   bun test/codecs/jpeg.ts
 *   deno run --no-lock --allow-read test/codecs/jpeg.ts
 *
 * Decode: every JPEG input fixture decodes to its recorded RGBA SHA-256.
 * Encode: every format:jpeg case is re-encoded from the pixels of the format:png case with the same
 * recipe (PNG is lossless, so those are exactly the pixels dith encoded) and must reproduce the
 * recorded file bytes, which must in turn decode to the case's recorded RGBA.
 * Prints each check with its time (warm median, ms) and the pass/fail counts; exits 1 on a failure.
 *
 * During the port both codecs were also checked against Rust outside this repo; that corpus is not
 * committed. The decoder matched zune-jpeg 0.5.15 (scalar, which equals its AVX2 path there) driven
 * as image 0.25.10 does on 2,338 files, failures included: jpeg-encoder and libjpeg-turbo output at
 * every sampling factor (4:4:4 to 4:1:0, odd factors such as 1x4 and 4x2), baseline and progressive,
 * restart intervals, optimized tables, gray, CMYK and YCCK, EXIF/ICC/COM segments, sizes from 1x1 to
 * 250x3, the same streams rewritten as one scan per component, two-component files, and 532
 * truncated, bit-flipped or junk-marker variants. The encoder matched dith-core's encode_image byte
 * for byte, with and without --optimize, on 90 images (noise, palettes, gray and transparent pixels,
 * odd sizes, up to 1024x768).
 */

import { readFile } from "node:fs/promises";
import { decodeJpeg } from "../../src/core/codecs/jpeg-decode.ts";
import { encodeJpeg } from "../../src/core/codecs/jpeg.ts";
import { decodePng } from "../../src/core/codecs/png.ts";

interface OracleImage {
  width: number;
  height: number;
  rgba_sha256: string;
  ref?: string;
}
interface OracleOutput {
  path: string;
  bytes: number;
  sha256: string;
  image?: OracleImage;
}
interface OracleCase {
  id: string;
  tags: string[];
  argv: string[];
  recipe?: { export?: { optimize?: boolean } };
  outputs: OracleOutput[];
}
interface Manifest {
  inputs: Record<string, OracleOutput>;
  cases: OracleCase[];
}

const oracle = new URL("../../oracle/", import.meta.url);
const read = async (path: string): Promise<Uint8Array> => new Uint8Array(await readFile(new URL(path, oracle)));
const manifest = JSON.parse(new TextDecoder().decode(await read("manifest.json"))) as Manifest;

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Median wall time of run() over a few warm calls, in ms. */
function time(run: () => unknown): number {
  for (let i = 0; i < 3; i++) run();
  const times: number[] = [];
  for (let i = 0; i < 15; i++) {
    const t = performance.now();
    run();
    times.push(performance.now() - t);
  }
  return times.sort((a, b) => a - b)[7];
}

let pass = 0;
let fail = 0;
function report(ok: boolean, line: string): void {
  if (ok) pass++;
  else fail++;
  console.log((ok ? "ok    " : "FAIL  ") + line);
}

for (const [name, input] of Object.entries(manifest.inputs)) {
  if (!/\.jpe?g$/i.test(name) || !input.image) continue;
  const bytes = await read("inputs/" + name);
  try {
    const img = decodeJpeg(bytes);
    const ok = img.width === input.image.width && img.height === input.image.height && (await sha256(img.data)) === input.image.rgba_sha256;
    report(ok, "decode " + name + " " + img.width + "x" + img.height + "  " + time(() => decodeJpeg(bytes)).toFixed(2) + " ms");
  } catch (e) {
    report(false, "decode " + name + ": " + (e as Error).message);
  }
}

/** argv without the output path, format and --optimize: equal for cases that render the same pixels. */
function recipeArgs(argv: string[]): string {
  const kept: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "-o" || argv[i] === "-f") i++;
    else if (argv[i] !== "--optimize") kept.push(argv[i]);
  }
  return kept.join("\n");
}

const pngCases = manifest.cases.filter((c) => c.tags.includes("format:png") && c.outputs.length === 1 && c.outputs[0].image?.ref);
for (const c of manifest.cases.filter((c) => c.tags.includes("format:jpeg"))) {
  const want = c.outputs[0];
  const sibling = pngCases.find((p) => recipeArgs(p.argv) === recipeArgs(c.argv));
  if (!sibling) {
    report(false, "encode " + c.id + ": no format:png case with the same recipe");
    continue;
  }
  const source = sibling.outputs[0].image!;
  const pixels = decodePng(await read(source.ref!));
  if ((await sha256(pixels.data)) !== source.rgba_sha256) {
    report(false, "encode " + c.id + ": reference " + source.ref + " does not decode to its hash");
    continue;
  }
  const optimize = c.recipe?.export?.optimize === true;
  try {
    const bytes = encodeJpeg(pixels, optimize);
    const sameBytes = bytes.length === want.bytes && (await sha256(bytes)) === want.sha256;
    const samePixels = (await sha256(decodeJpeg(bytes).data)) === want.image?.rgba_sha256;
    const ms = time(() => encodeJpeg(pixels, optimize));
    const detail = sameBytes ? "" : " (" + bytes.length + " bytes, oracle " + want.bytes + ")";
    report(
      sameBytes && samePixels,
      "encode " +
        c.id +
        (optimize ? " --optimize" : "") +
        " from " +
        sibling.id +
        ": " +
        bytes.length +
        " bytes" +
        detail +
        (samePixels ? "" : ", decodes to other pixels") +
        "  " +
        ms.toFixed(2) +
        " ms",
    );
  } catch (e) {
    report(false, "encode " + c.id + ": " + (e as Error).message);
  }
}

const g = globalThis as {
  Bun?: { version: string };
  Deno?: { version: { deno: string }; exit(code: number): never };
  process?: { versions: { node: string }; exitCode?: number };
};
const runtime = g.Bun ? "Bun " + g.Bun.version : g.Deno ? "Deno " + g.Deno.version.deno : "Node " + g.process?.versions.node;
console.log("jpeg codecs on " + runtime + ": " + pass + " pass, " + fail + " fail");
if (fail) {
  if (g.Deno) g.Deno.exit(1);
  else if (g.process) g.process.exitCode = 1;
}
