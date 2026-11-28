/**
 * Core errors are the public `DithError` with the CLI's codes and wording. `notPorted` marks a
 * feature that has no TypeScript implementation yet: the parity harness reports those cases as
 * skipped, not failed, so each port thread sees exactly what is left.
 */

import { DithError, invalid } from "../errors.ts";

export { DithError, invalid };

export const NOT_PORTED = "NOT_PORTED";

/** Throw for a feature still on the port list, named like an oracle tag (`dither:riemersma`, `resize`). */
export function notPorted(feature: string): never {
  throw new DithError(NOT_PORTED, `not ported to TypeScript yet: ${feature}`, "See packages/diths/CONTRIBUTING-PORT.md for the port plan.", [feature]);
}

/** RecipeError::Validation: `invalid argument '<field>': <reason>`. */
export function validation(field: string, reason: string): DithError {
  return invalid(field, reason);
}
