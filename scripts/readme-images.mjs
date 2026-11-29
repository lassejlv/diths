#!/usr/bin/env node
// Render the README images in docs/ with the built package: `bun run build && node scripts/readme-images.mjs`.
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { generate } from "../dist/index.js";

const dir = resolve(import.meta.dirname, "../docs");
mkdirSync(dir, { recursive: true });

const size = { canvasWidth: 480, canvasHeight: 480 };
const images = {
  "sphere-mac-classic": generate("sphere", { ...size, preset: "mac-classic" }),
  "sphere-risograph": generate("sphere", { ...size, preset: "risograph" }),
  "sphere-gameboy": generate("sphere", { ...size, preset: "gameboy", pixelSize: 4 }),
};

for (const [name, pending] of Object.entries(images)) {
  writeFileSync(resolve(dir, `${name}.png`), await (await pending).toPNG());
  console.log(`docs/${name}.png`);
}
