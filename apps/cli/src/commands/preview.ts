/** `dith preview` (crates/dith-cli/src/commands/preview.rs). */

import type { Matches } from "../args/parse.ts";
import { notPorted } from "./not-ported.ts";

export function handlePreview(_m: Matches): void {
  notPorted("preview");
}
