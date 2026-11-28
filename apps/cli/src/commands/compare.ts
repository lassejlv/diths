/** `dith compare` (crates/dith-cli/src/commands/compare.rs). */

import type { Matches } from "../args/parse.ts";
import { notPorted } from "./not-ported.ts";

export function handleCompare(_m: Matches): void {
  notPorted("compare");
}
