#!/usr/bin/env node
/**
 * WebP decoder checks, for Node, Bun and Deno:
 *
 *   node test/codecs/webp.ts
 *
 * The oracle's WebP inputs must decode to manifest.json's rgba_sha256, and every vector in
 * webp-vectors.ts to what image 0.25.10 (the decoder behind dith v0.8.1) decodes it to: lossless
 * transforms and colour caches, lossy filters, segments and token partitions, alpha filters, VP8X
 * flags, truncations, animation frames, and the files it rejects.
 */

import { readFile } from "node:fs/promises";
import { decodeWebp, decodeWebpFrames } from "../../src/core/codecs/webp-decode.ts";
import { ANIMATIONS, IMAGES } from "./webp-vectors.ts";

async function sha256(data: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data as Uint8Array<ArrayBuffer>));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

const fromBase64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Median milliseconds of repeat decodes after one warm-up. */
function time(bytes: Uint8Array, repeat: number): string {
  const times: number[] = [];
  for (let i = 0; i <= repeat; i++) {
    const t = performance.now();
    decodeWebp(bytes);
    if (i > 0) times.push(performance.now() - t);
  }
  return times.sort((a, b) => a - b)[times.length >> 1].toFixed(3) + " ms";
}

const oracleDir = new URL("../../oracle/", import.meta.url);
const manifest = JSON.parse(new TextDecoder().decode(await readFile(new URL("manifest.json", oracleDir)))) as {
  inputs: Record<string, { image?: { rgba_sha256: string } }>;
};
const checks: [name: string, bytes: Uint8Array, expected: string, repeat: number][] = [];
for (const name of ["photo-lossless.webp", "photo-lossy.webp", "alpha-lossy.webp"])
  checks.push([name, new Uint8Array(await readFile(new URL("inputs/" + name, oracleDir))), manifest.inputs[name].image!.rgba_sha256, 50]);
for (const [name, b64, expected] of IMAGES) checks.push([name, fromBase64(b64), expected, 0]);

let pass = 0;
let fail = 0;
const report = (ok: boolean, line: string): void => {
  if (ok) pass++;
  else fail++;
  console.log((ok ? "PASS " : "FAIL ") + line);
};
for (const [name, bytes, expected, repeat] of checks) {
  let got: string;
  try {
    const image = decodeWebp(bytes);
    got = (await sha256(image.data)) + " " + image.width + "x" + image.height;
  } catch (err) {
    got = "error";
    if (expected !== "error") got += " (" + (err as Error).message + ")";
  }
  const ok = expected === "error" ? got === "error" : got.startsWith(expected);
  report(
    ok,
    name +
      " " +
      (ok ? (got === "error" ? "rejected" : got.slice(65)) : "got " + got + ", want " + expected) +
      (ok && repeat ? " " + time(bytes, repeat) : ""),
  );
}
for (const [name, b64, expected] of ANIMATIONS) {
  let got: string;
  try {
    const frames = decodeWebpFrames(fromBase64(b64));
    const parts: string[] = [];
    for (const f of frames) parts.push((await sha256(f.image.data)).slice(0, 20) + ":" + f.delayMs);
    got = parts.join(",");
  } catch (err) {
    got = "error (" + (err as Error).message + ")";
  }
  report(got === expected, name + " " + (got === expected ? expected.split(",").length + " frames" : "got " + got + ", want " + expected));
}
console.log("webp: " + pass + " pass, " + fail + " fail");
if (fail) process.exitCode = 1;
