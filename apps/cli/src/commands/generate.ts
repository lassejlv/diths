/** `dith generate` (crates/dith-cli/src/commands/generate.rs). */

import type { Matches } from "../args/parse.ts";
import { notPorted } from "./not-ported.ts";

export function handleGenerate(_m: Matches): void {
  notPorted("generate");
}
