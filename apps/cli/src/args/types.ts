/** The shape of the CLI's command tree (src/spec.ts), modelled on the clap builder the Rust CLI used. */

export interface PossibleValue {
  name: string;
  aliases?: readonly string[];
  help?: string;
}

/** set: one value; append: repeatable; flag: a switch; help and version print and exit. */
export type ArgAction = "set" | "append" | "flag" | "help" | "version";

export interface Arg {
  id: string;
  short?: string;
  long?: string;
  /** Defaults to "set". */
  action?: ArgAction;
  /** The value name shown in help (`<PATH>`). Present on every argument that takes a value. */
  value?: string;
  /** How a value parses (see args/values.ts); "enum" checks `values`. */
  type?: string;
  values?: readonly PossibleValue[];
  default?: string;
  /** Value count when it is not exactly one: [0, 1] is an optional value, [1, null] one or more. */
  num?: readonly [number, number | null];
  /** The value an optional-value option takes when given without one. */
  missing?: string;
  /** 1-based position of a positional argument. */
  index?: number;
  required?: boolean;
  /** Required unless one of these arguments is present (clap's `required_unless_present`). */
  requiredUnless?: readonly string[];
  /** Accepted before or after the subcommand (`--json`). */
  global?: boolean;
  /** Values may start with '-' (`--bias -0.2`). */
  hyphen?: boolean;
  /** Split each value on this character (`--tags a,b`). */
  delimiter?: string;
  conflicts?: readonly string[];
  help?: string;
  longHelp?: string;
}

export interface Command {
  name: string;
  version?: string;
  about?: string;
  longAbout?: string;
  aliases?: readonly string[];
  subcommandRequired?: boolean;
  argRequiredElseHelp?: boolean;
  args: readonly Arg[];
  subcommands?: readonly Command[];
}
