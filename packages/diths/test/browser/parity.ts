// Browser smoke for the pure-TS core: the parity harness in headless Chromium, on the cases the
// core passes today (Floyd-Steinberg and the other error-diffusion kernels, PNG decode, catalogs).
// The full run is test/parity/run.ts on Node, Bun and Deno.
import { expect, test } from "vite-plus/test";
import { check, decodeCases, loadManifest, select, summarize, type Result, type Source } from "../parity/harness.ts";

// Vite serves each oracle file at its own URL; the keys are paths relative to this file.
const urls = import.meta.glob("../../oracle/**/*.{json,png,jpg,gif,webp,bmp,tiff,svg,txt,kitty,gpl,hex}", { query: "?url", import: "default", eager: true }) as Record<string, string>;
const source: Source = {
  async read(path) {
    const url = urls["../../oracle/" + path];
    if (!url) throw new Error(`${path}: not in the oracle`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  },
};

test("the TS core matches the v0.8.1 oracle in the browser", async () => {
  const manifest = await loadManifest(source);
  const cases = select([...decodeCases(manifest), ...manifest.cases], { tags: ["decode:,input:png,catalog,dither:floyd-steinberg,dither:atkinson,dither:sierra-lite,generate,inflate,overlay,diff,compare,error,recipe"] });
  const results: Result[] = [];
  for (const c of cases) results.push(await check(source, manifest, c));
  const summary = summarize(results);
  expect(results.filter((r) => r.status === "fail").map((r) => `${r.id}: ${r.detail}`)).toEqual([]);
  expect(summary.pass).toBeGreaterThan(100);
}, 120_000);
