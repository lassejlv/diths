#!/usr/bin/env node
// The package version is packages/diths/package.json, and src/version.ts (what init() reports)
// follows it. Exits 1 when they differ, or when a tag is given (v0.8.0) that names another version.
//
//   node scripts/version.mjs [tag]
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const here = resolve(import.meta.dirname, "..");
const pkg = JSON.parse(readFileSync(resolve(here, "package.json"), "utf8")).version;
const tag = process.argv[2]?.replace(/^v/, "");

const source = readFileSync(resolve(here, "src/version.ts"), "utf8").match(/VERSION = "([^"]+)"/)?.[1];
if (source !== pkg) {
  console.error(`src/version.ts says ${source} but package.json is ${pkg}: set VERSION in src/version.ts to "${pkg}"`);
  process.exit(1);
}
if (tag !== undefined && tag !== pkg) {
  console.error(`tag ${process.argv[2]} does not match version ${pkg} in package.json`);
  process.exit(1);
}
console.log(`version ${pkg} matches src/version.ts${tag === undefined ? "" : ` and tag ${process.argv[2]}`}`);
