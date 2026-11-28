/** `dith preset` (crates/dith-cli/src/commands/preset.rs). */

import type { Matches } from "../args/parse.ts";
import { notPorted } from "./not-ported.ts";

export function handlePreset(_m: Matches): void {
  notPorted("preset");
}
