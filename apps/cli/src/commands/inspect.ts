/** `dith inspect` (crates/dith-cli/src/commands/inspect.rs). */

import type { Matches } from "../args/parse.ts";
import { notPorted } from "./not-ported.ts";

export function handleInspect(_m: Matches): void {
  notPorted("inspect");
}
