/** `dith list` (crates/dith-cli/src/commands/list.rs). */

import type { Matches } from "../args/parse.ts";
import { notPorted } from "./not-ported.ts";

export function handleList(_m: Matches): void {
  notPorted("list");
}
