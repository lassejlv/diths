import { rm } from "node:fs/promises";
import { version } from "../package.json";
import { VERSION } from "../src/version.ts";

if (VERSION !== version) throw new Error(`Expected src/version.ts to export ${version}, got ${VERSION}`);

await rm("dist", { recursive: true, force: true });
const build = await Bun.build({
  entrypoints: ["src/index.ts", "src/react/index.ts", "src/worker.ts"],
  root: "src",
  outdir: "dist",
  target: "browser",
  format: "esm",
  packages: "external",
  splitting: true,
  modulePreload: false,
  jsx: { development: false },
  minify: true,
  naming: { chunk: "chunks/[name]-[hash].[ext]" },
});

const react = Bun.file("dist/react/index.js");
await Bun.write(react, `"use client";\n${await react.text()}`);
console.log(`Built diths ${version} (${build.outputs.length} ESM files)`);
