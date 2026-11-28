/** `dith batch` (crates/dith-cli/src/commands/batch.rs). */

import type { Matches } from "../args/parse.ts";
import { notPorted } from "./not-ported.ts";

export function handleBatch(_m: Matches): void {
  notPorted("batch");
}
