/**
 * Compile the CLI into a single-file executable with Bun's ahead-of-time compiler:
 * `bun build --compile --aot`. --aot only builds for the machine it runs on, so each release target
 * (x86_64 and aarch64 Linux, aarch64 macOS) is built on its own runner.
 *
 *   bun scripts/build.ts                 dist/dith
 *   bun scripts/build.ts --outfile PATH
 *
 * Needs a Bun canary with --aot (`bun upgrade --canary`); $BUN picks the bun binary to build with.
 */

import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);
const at = args.indexOf("--outfile");
const outfile = at < 0 ? join(root, "dist/dith") : resolve(args[at + 1]);
const bun = process.env.BUN ?? process.execPath;

// Worker entrypoints are compiled into the executable next to main.ts; new Worker() finds them by path.
const workers = readdirSync(join(root, "src"))
  .filter((f) => f.endsWith(".worker.ts"))
  .map((f) => join("src", f));
const cmd = [bun, "build", "--compile", "--aot", "--outfile", outfile, "src/main.ts", ...workers];
console.log(cmd.join(" "));
const proc = spawnSync(cmd[0], cmd.slice(1), { cwd: root, stdio: "inherit" });
process.exitCode = proc.status ?? 1;
