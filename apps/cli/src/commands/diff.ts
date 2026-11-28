/** `dith diff` (crates/dith-cli/src/commands/diff.rs). */

import type { Matches } from "../args/parse.ts";
import { notPorted } from "./not-ported.ts";

export function handleDiff(_m: Matches): void {
  notPorted("diff");
}
