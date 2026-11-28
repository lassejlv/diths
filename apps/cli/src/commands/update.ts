/** `dith update` (crates/dith-cli/src/commands/update.rs). */

import type { Matches } from "../args/parse.ts";
import { notPorted } from "./not-ported.ts";

export function handleUpdate(_m: Matches): void {
  notPorted("update");
}
