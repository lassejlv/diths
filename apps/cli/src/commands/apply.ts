/** `dith apply` (crates/dith-cli/src/commands/apply.rs). */

import type { Matches } from "../args/parse.ts";
import { notPorted } from "./not-ported.ts";

export function handleApply(_m: Matches): void {
  notPorted("apply");
}
