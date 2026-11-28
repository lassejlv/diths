#!/usr/bin/env node
/**
 * Zopfli parity: zopfliZlib must return the exact bytes of the zopfli crate 0.8.4,
 * zopfli::compress(Options::default(), Format::Zlib, data), as dith v0.8.1's --optimize calls it.
 * Each input below is built deterministically (seeded noise, runs, text, and PNG scanlines from
 * oracle/refs); its expected SHA-256 was computed with the crate. Every stream must also inflate back.
 *
 *   node test/codecs/zopfli.ts             every input (also bun, deno run --no-lock --allow-read)
 *   node test/codecs/zopfli.ts --quick     skip inputs over 256 KiB
 *   node test/codecs/zopfli.ts --dump DIR  write the inputs to DIR, to recompute the hashes with the crate
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { adaptiveFilter, decodePng, pngImageData, pngLayout, pngScanlines } from "../../src/core/codecs/png.ts";
import { zlibDecompress } from "../../src/core/codecs/zlib.ts";
import { zopfliDeflate, zopfliZlib } from "../../src/core/codecs/zopfli.ts";
import { SplitMix64 } from "../../src/core/math/splitmix.ts";
import type { Image } from "../../src/core/types.ts";

/** SHA-256 of zopfli::compress(Options::default(), Format::Zlib, input) from the zopfli crate 0.8.4. */
const EXPECTED: Record<string, string> = {
  empty: "b171e283c6145acf2b923098dbbc40ffc39b4f1db0212928f9869747376c4ac8",
  "one-byte": "cde270ea2688b5d5b321a41d3af77c1439aa004d284740e0d7a646993fbe0b5b",
  "two-bytes": "8b466ccbd800b9c2761e58f3f686de6958f0bdb778ae067b0e5b38110a8b49ac",
  "noise-300": "70748454239d725538b63ffe6406c03b6083cdb87c571aae957490e138b11a8b",
  "noise-64k": "651e3fb7946618ee82761880dd10eed3527ff203d17d54c69e0e04195cdd76f6",
  "zeros-100k": "6022bfa14aa9dfe7c87cfa6ab07f3651d317f5e23dc69ae06b5c5f83d162f758",
  "runs-150k": "46f3cfe4777870d13e1799de7057687182dfd8fbb8b31c1a4b63a545ecef8f92",
  "text-2k": "07e1cee23bb4e6e42b91ad0ff676feaef932dc62d5cd9c1142458c12d59f5366",
  "text-120k": "49e6d97254c5e11486984b6a37623a99eaa576f27014f5e69426d168201cbb9b",
  "png-photo-adaptive": "75a980ea1d4454d72977c7ef58da452e9b5dabf8f1a64fee451fac3ae18f81b0",
  "png-photo-unfiltered": "cc281ec9f66c4a98f75c5ffc93d3f4167d59de71a3764317a05f44532885571c",
  "png-small-adaptive": "f0c9205d701803ff0b0d3cf506cf8ac45b69331354e50871272c9982059c2872",
  "png-bilevel": "7558dc045aa8889ccb30f1cb5944448d1eaccd66c5a1a9cc47ec35909dd0818f",
  "png-indexed": "4f56003265b97801076a40b83b4996e10c4702626f28dfab4ad87e11aa4cd3be",
  "png-tiled-1m": "d36d78fcfbebaf5631668290e3afdc2d8e933d920cda0c15c404be18318e3623",
};

function noise(seed: number, length: number): Uint8Array {
  const rng = new SplitMix64(seed);
  const words = new Uint32Array(2);
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    rng.nextU64(words);
    out[i] = words[0] >>> 24;
  }
  return out;
}

/** Runs of one byte, 1 to 2000 long, with a few short random stretches between them. */
function runs(seed: number, length: number): Uint8Array {
  const rng = new SplitMix64(seed);
  const words = new Uint32Array(2);
  const out = new Uint8Array(length);
  for (let i = 0; i < length; ) {
    rng.nextU64(words);
    const value = words[0] >>> 24;
    const run = 1 + (words[1] % 2000);
    if ((words[0] & 7) === 0) {
      for (let k = 0; k < 16 && i < length; k++) out[i++] = (value * 31 + k * 17) & 255;
    }
    out.fill(value, i, Math.min(i + run, length));
    i += run;
  }
  return out;
}

/** Words from a small vocabulary, so matches are short and plentiful. */
function text(seed: number, length: number): Uint8Array {
  const vocabulary = "the quick brown fox jumps over lazy dog dither palette pixel scanline zopfli deflate huffman block split cost".split(" ");
  const rng = new SplitMix64(seed);
  const words = new Uint32Array(2);
  const out = new Uint8Array(length);
  let i = 0;
  while (i < length) {
    rng.nextU64(words);
    const word = vocabulary[words[0] % vocabulary.length] + (words[1] % 11 === 0 ? ".\n" : " ");
    for (let k = 0; k < word.length && i < length; k++) out[i++] = word.charCodeAt(k);
  }
  return out;
}

async function ref(name: string): Promise<Image> {
  return decodePng(new Uint8Array(await readFile(new URL("../../oracle/refs/" + name + ".png", import.meta.url))));
}

/** img tiled columns x rows, every other column mirrored, as filtered RGBA scanlines. */
function tiledRgba(img: Image, columns: number, rows: number): Uint8Array {
  const width = img.width * columns;
  const height = img.height * rows;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const column = Math.floor(x / img.width);
      const sx = column % 2 === 0 ? x % img.width : img.width - 1 - (x % img.width);
      const s = ((y % img.height) * img.width + sx) * 4;
      data.set(img.data.subarray(s, s + 4), (y * width + x) * 4);
    }
  }
  const scanlines = pngScanlines({ width, height, data }, { kind: "rgba" });
  adaptiveFilter(scanlines, width * 4 + 1, 4);
  return scanlines;
}

async function inputs(): Promise<Array<[string, Uint8Array]>> {
  const photo = await ref("eea962c4fb4a8d151a67");
  const small = await ref("d8f45ed4878bb2619316");
  const bilevel = await ref("39d856b934d44278361c");
  const indexed = await ref("47cb3dc4880d2b1bbee8");
  const unfiltered = (img: Image) => pngScanlines(img, pngLayout([img]));
  return [
    ["empty", new Uint8Array(0)],
    ["one-byte", Uint8Array.of(0x41)],
    ["two-bytes", Uint8Array.of(0, 0)],
    ["noise-300", noise(1, 300)],
    ["noise-64k", noise(2, 65536)],
    ["zeros-100k", new Uint8Array(100000)],
    ["runs-150k", runs(3, 150000)],
    ["text-2k", text(4, 2000)],
    ["text-120k", text(5, 120000)],
    ["png-photo-adaptive", pngImageData(photo, pngLayout([photo]))],
    ["png-photo-unfiltered", unfiltered(photo)],
    ["png-small-adaptive", pngImageData(small, pngLayout([small]))],
    ["png-bilevel", unfiltered(bilevel)],
    ["png-indexed", unfiltered(indexed)],
    ["png-tiled-1m", tiledRgba(photo, 4, 2)],
  ];
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

const args = process.argv.slice(2);
const dump = args.indexOf("--dump");
const quick = args.includes("--quick");
const all = await inputs();
if (dump >= 0) {
  const dir = args[dump + 1];
  await mkdir(dir, { recursive: true });
  for (const [name, data] of all) await writeFile(dir + "/" + name, data);
  console.log("wrote " + all.length + " inputs to " + dir);
} else {
  let failures = 0;
  for (const [name, data] of all) {
    if (quick && data.length > 256 * 1024) continue;
    const started = performance.now();
    const out = zopfliZlib(data);
    const ms = performance.now() - started;
    const hash = await sha256(out);
    const inflated = zlibDecompress(out, data.length);
    const roundTrip = inflated.length === data.length && inflated.every((b, i) => b === data[i]);
    const body = out.subarray(2, out.length - 4);
    const raw = data.length < 8192 ? zopfliDeflate(data) : body;
    const rawOk = raw.length === body.length && raw.every((b, i) => b === body[i]);
    const ok = hash === EXPECTED[name] && roundTrip && rawOk;
    if (!ok) failures++;
    const problems = [roundTrip ? "" : "does not inflate back", rawOk ? "" : "zopfliDeflate differs from the zlib body", hash === EXPECTED[name] ? "" : "sha256 " + hash]
      .filter(Boolean)
      .join(", ");
    console.log([ok ? "ok  " : "FAIL", name.padEnd(21), String(data.length).padStart(8), "->", String(out.length).padStart(7), ms.toFixed(0).padStart(6) + " ms", problems].join(" ").trimEnd());
  }
  if (failures) {
    console.log(failures + " failed");
    process.exit(1);
  }
}
