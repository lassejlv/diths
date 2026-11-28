#!/usr/bin/env node
// A fresh app per Vite major (5 to 8) with the built package copied into its node_modules, as npm
// installs it (a link would skip the dependency pre-bundling that moves the .wasm): dev server (which pre-bundles dependencies in Vite 5-7) and production build with
// preview, each driven in headless Chromium through generate() and dither().
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";

const here = resolve(import.meta.dirname, "..");
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==";
const main = `import { dither, generate } from "diths";
const results = [];
const run = async (name, fn) => {
  try {
    const out = await fn();
    document.body.append(Object.assign(new Image(), { src: out.toDataURL() }));
    results.push({ name, ok: true });
  } catch (err) {
    results.push({ name, ok: false, error: String(err?.message) });
  }
};
(async () => {
await run("generate sphere + manga", () => generate("sphere", { preset: "manga" }));
await run("generate sphere", () => generate("sphere"));
await run("generate canvasWidth/canvasHeight", () => generate("sphere", { canvasWidth: 200, canvasHeight: 120 }));
await run("dither a PNG", () => dither(${JSON.stringify(png)}, "gameboy"));
window.__vite = results;
})();
`;

const freePort = () =>
  new Promise((done) => {
    const probe = createServer().listen(0, () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });

const browser = await chromium.launch();
let failed = 0;
const check = async (label, url, wasm) => {
  const page = await browser.newPage();
  const loaded = [];
  const errors = [];
  page.on("response", (r) => r.url().endsWith(".wasm") && loaded.push(`${new URL(r.url()).pathname} ${r.headers()["content-type"]}`));
  page.on("pageerror", (e) => errors.push(e.message));
  try {
    await page.goto(url);
    const results = await page.waitForFunction(() => window.__vite, null, { timeout: 60_000 }).then((h) => h.jsonValue());
    for (const r of results) {
      if (!r.ok) failed++;
      console.log(`${r.ok ? "ok  " : "FAIL"} ${label}: ${r.name}${r.ok ? "" : ` (${r.error})`}`);
    }
    if (!loaded.length || !loaded.every((l) => l.endsWith(" application/wasm") && !l.includes("decode"))) {
      failed++;
      console.log(`FAIL ${label}: expected only the lean dith.wasm, served as application/wasm (${loaded.join(", ") || "none"}${errors.length ? `; ${errors.join("; ")}` : ""})`);
    }
  } finally {
    await page.close();
  }
};

for (const name of ["vite5", "vite6", "vite7", "vite8"]) {
  const vite = await import(name);
  const root = mkdtempSync(join(tmpdir(), `diths-${name}-`));
  try {
    mkdirSync(join(root, "node_modules/diths"), { recursive: true });
    cpSync(resolve(here, "dist"), join(root, "node_modules/diths/dist"), { recursive: true });
    cpSync(resolve(here, "package.json"), join(root, "node_modules/diths/package.json"));
    writeFileSync(join(root, "package.json"), '{ "type": "module" }');
    writeFileSync(join(root, "index.html"), '<!doctype html><script type="module" src="/main.js"></script>');
    writeFileSync(join(root, "main.js"), main);
    const label = `vite ${vite.version}`;

    const port = await freePort();
    const dev = await vite.createServer({ root, configFile: false, logLevel: "silent", server: { port, strictPort: true } });
    await dev.listen();
    try {
      await check(`${label} dev`, `http://localhost:${port}/`);
    } finally {
      await dev.close();
    }

    await vite.build({ root, configFile: false, logLevel: "silent" });
    const previewPort = await freePort();
    const preview = await vite.preview({ root, configFile: false, logLevel: "silent", preview: { port: previewPort, strictPort: true } });
    try {
      await check(`${label} build + preview`, `http://localhost:${previewPort}/`);
    } finally {
      await preview.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

await browser.close();
console.log(failed ? `vite: ${failed} failed` : "vite: all passed");
process.exit(failed ? 1 : 0);
