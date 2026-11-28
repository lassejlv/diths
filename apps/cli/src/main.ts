/**
 * `dith`: the TypeScript dith CLI, a drop-in for the Rust v0.8.1 binary. Exit codes: 0 ok, 2 usage
 * and recipe errors, 1 runtime errors. With `--json` anywhere on the line, errors are a JSON envelope
 * on stderr: { status, code, message, suggestion, valid_values? }.
 */

import { DithError, toJson } from "diths/core";
import { ClapError, parseArgs } from "./args/parse.ts";
import { dispatch } from "./commands/index.ts";
import { RuntimeError, writeErr, writeOut } from "./io.ts";
import { DITH } from "./spec.ts";

const USAGE_SUGGESTION = "Run `dith capabilities` or `dith --help` to inspect valid subcommands and flags.";
const RUNTIME_SUGGESTION = "Verify input/output paths and permissions, or retry with --dry-run --json.";

interface Envelope {
  status: "error";
  code: string;
  message: string;
  suggestion: string;
  valid_values?: string[];
}

function printError(env: Envelope, json: boolean): void {
  if (json) writeErr(toJson(env) + "\n");
  else writeErr(`error [${env.code}]: ${env.message}\nhint: ${env.suggestion}\n`);
}

export async function main(argv: readonly string[]): Promise<number> {
  const wantsJson = argv.includes("--json");
  let matches;
  try {
    matches = parseArgs(DITH, argv);
  } catch (err) {
    if (!(err instanceof ClapError)) throw err;
    if (err.kind === "help" || err.kind === "version") {
      writeOut(err.text);
      return 0;
    }
    if (wantsJson)
      writeErr(toJson({ status: "error", code: "CLI_USAGE_ERROR", message: err.text.trim(), suggestion: USAGE_SUGGESTION }) + "\n");
    else writeErr(err.text);
    return 2;
  }
  try {
    await dispatch(matches);
    return 0;
  } catch (err) {
    if (err instanceof DithError && err.code !== "RUNTIME_ERROR") {
      printError(
        { status: "error", code: err.code, message: err.message, suggestion: err.suggestion, valid_values: err.validValues },
        matches.json,
      );
      return 2;
    }
    const message =
      err instanceof RuntimeError || err instanceof DithError
        ? err.message
        : err instanceof Error
          ? (err.stack ?? err.message)
          : String(err);
    printError({ status: "error", code: "RUNTIME_ERROR", message, suggestion: RUNTIME_SUGGESTION }, matches.json);
    return 1;
  }
}

process.exitCode = await main(process.argv.slice(2));
