#!/usr/bin/env node
// The package version follows the Rust workspace version ([workspace.package] in Cargo.toml), and
// src/version.ts (what init() reports) follows the package. Exits 1 when they differ, or when a tag
// is given (v0.8.0) that names another version.
//
//   node scripts/version.mjs [tag]
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const here = resolve(import.meta.dirname, "..");
const pkg = JSON.parse(readFileSync(resolve(here, "package.json"), "utf8")).version;
const cargo = readFileSync(resolve(here, "../../Cargo.toml"), "utf8").match(/^\[workspace\.package\][^[]*?^version\s*=\s*"([^"]+)"/m)?.[1];
const tag = process.argv[2]?.replace(/^v/, "");

if (!cargo) {
  console.error("no version in [workspace.package] of Cargo.toml");
  process.exit(1);
}
if (pkg !== cargo) {
  console.error(`package.json is ${pkg} but the Rust workspace is ${cargo}: set "version" in packages/diths/package.json to "${cargo}"`);
  process.exit(1);
}
const source = readFileSync(resolve(here, "src/version.ts"), "utf8").match(/VERSION = "([^"]+)"/)?.[1];
if (source !== pkg) {
  console.error(`src/version.ts says ${source} but package.json is ${pkg}: set VERSION in src/version.ts to "${pkg}"`);
  process.exit(1);
}
if (tag !== undefined && tag !== cargo) {
  console.error(`tag ${process.argv[2]} does not match version ${cargo} in Cargo.toml and package.json`);
  process.exit(1);
}
console.log(`version ${cargo} matches the Rust workspace${tag === undefined ? "" : ` and tag ${process.argv[2]}`}`);
