/**
 * A small clap-compatible parser for the spec in src/spec.ts: long and short options, `--x=v`,
 * short clusters, `--`, global `--json`, subcommands and aliases, the `help` subcommand, enum and
 * typed values, conflicts and required arguments. Help, version and usage errors are rendered with
 * clap 4.6's wording (args/help.ts), so the Rust CLI's oracle output matches.
 */

import { argDisplay, renderHelp, usage, type CommandRef } from "./help.ts";
import type { Arg, Command } from "./types.ts";
import { PARSERS, ValueError } from "./values.ts";

/**
 * Parsing stopped: `help` and `version` print `text` to stdout and exit 0; `help-missing` (a
 * command run with no arguments at all) and `usage` print it to stderr and exit 2.
 */
export class ClapError extends Error {
  readonly kind: "help" | "version" | "help-missing" | "usage";
  readonly text: string;
  constructor(kind: "help" | "version" | "help-missing" | "usage", text: string) {
    super(text.trim());
    this.kind = kind;
    this.text = text;
  }
}

/** The parsed command line: the subcommand path and every argument's values (explicit or default). */
export class Matches {
  readonly path: readonly string[];
  readonly json: boolean;
  readonly #values: Map<string, unknown[]>;
  readonly #explicit: Set<string>;
  constructor(path: readonly string[], json: boolean, values: Map<string, unknown[]>, explicit: Set<string>) {
    this.path = path;
    this.json = json;
    this.#values = values;
    this.#explicit = explicit;
  }
  /** Passed on the command line (not a default). */
  has(id: string): boolean {
    return this.#explicit.has(id);
  }
  /** The value, the default when not passed, else undefined. */
  get<T>(id: string): T | undefined {
    return this.#values.get(id)?.[0] as T | undefined;
  }
  /** Every value of a repeatable or multi-value argument. */
  all<T>(id: string): T[] {
    return (this.#values.get(id) ?? []) as T[];
  }
  flag(id: string): boolean {
    return this.#explicit.has(id);
  }
}

const TRY_HELP = "\n\nFor more information, try '--help'.\n";

function usageError(
  message: string,
  ref?: CommandRef,
  used?: readonly string[],
  tips: { similar?: string; tips?: string[] } = {},
): ClapError {
  let text = "error: " + message;
  let suggested = false;
  if (tips.similar) {
    text += "\n\n" + tips.similar;
    suggested = true;
  }
  if (tips.tips?.length) {
    if (!suggested) text += "\n";
    for (const tip of tips.tips) text += "\n  tip: " + tip;
  }
  if (ref) text += "\n\nUsage: " + usage(ref, used);
  return new ClapError("usage", text + TRY_HELP);
}

/** strsim::jaro, as clap's suggestions use it. */
export function jaro(a: string, b: string): number {
  const ac = Array.from(a);
  const bc = Array.from(b);
  if (!ac.length && !bc.length) return 1;
  if (!ac.length || !bc.length) return 0;
  const range = Math.max(0, Math.floor(Math.max(ac.length, bc.length) / 2) - 1);
  const af = Array.from({ length: ac.length }, () => false);
  const bf = Array.from({ length: bc.length }, () => false);
  let matches = 0;
  for (let i = 0; i < ac.length; i++) {
    const lo = i > range ? i - range : 0;
    const hi = Math.min(bc.length, i + range + 1);
    for (let j = lo; j < hi; j++) {
      if (ac[i] === bc[j] && !bf[j]) {
        af[i] = bf[j] = true;
        matches++;
        break;
      }
    }
  }
  if (!matches) return 0;
  let t = 0;
  let j = 0;
  for (let i = 0; i < ac.length; i++) {
    if (!af[i]) continue;
    while (!bf[j]) j++;
    if (ac[i] !== bc[j]) t++;
    j++;
  }
  t = Math.floor(t / 2);
  return (matches / ac.length + matches / bc.length + (matches - t) / matches) / 3;
}

/** clap's did_you_mean: candidates above 0.7, ascending by confidence (ties keep input order). */
function didYouMean(value: string, candidates: Iterable<string>): string[] {
  const out: [number, string][] = [];
  for (const c of candidates) {
    const conf = jaro(value, c);
    if (conf <= 0.7) continue;
    let pos = out.findIndex(([p]) => p > conf);
    if (pos < 0) pos = out.length;
    out.splice(pos, 0, [conf, c]);
  }
  return out.map(([, c]) => c);
}

const subName = (c: Command, token: string) => c.subcommands?.find((s) => s.name === token || s.aliases?.includes(token));
const allSubNames = (c: Command) => (c.subcommands ?? []).flatMap((s) => [s.name, ...(s.aliases ?? [])]);
const takesValue = (a: Arg) => a.action === undefined || a.action === "set" || a.action === "append";

function looksLikeFlag(token: string): boolean {
  return token.length > 1 && token.startsWith("-");
}

class Level {
  readonly ref: CommandRef;
  readonly values = new Map<string, unknown[]>();
  readonly order: string[] = [];
  positional = 0;
  constructor(ref: CommandRef) {
    this.ref = ref;
  }
  get cmd(): Command {
    return this.ref.cmd;
  }
  explicit(id: string): boolean {
    return this.order.includes(id);
  }
  mark(id: string): void {
    if (!this.order.includes(id)) this.order.push(id);
  }
}

/** Parse `argv` (without the program name) against `root`. Throws ClapError for help, version and usage errors. */
export function parseArgs(root: Command, argv: readonly string[]): Matches {
  const levels: Level[] = [new Level({ cmd: root, bin: root.name })];
  let level = levels[0];
  let trailing = false;
  let i = 0;

  const push = (a: Arg, raw: string) => {
    const parsed: unknown[] = [];
    for (const part of a.delimiter ? raw.split(a.delimiter) : [raw]) parsed.push(parseValue(level.ref, a, part));
    if (a.action !== "append" && level.explicit(a.id)) {
      const shown = argDisplay(a);
      throw usageError(`the argument '${shown}' cannot be used multiple times`, level.ref);
    }
    const list = level.values.get(a.id) ?? [];
    if (!level.explicit(a.id)) list.length = 0;
    list.push(...parsed);
    level.values.set(a.id, list);
    level.mark(a.id);
  };

  const missingValue = (a: Arg): never => {
    let text = `error: a value is required for '${argDisplay(a)}' but none was supplied`;
    if (a.values) text += `\n  [possible values: ${a.values.map((v) => v.name).join(", ")}]`;
    throw new ClapError("usage", text + TRY_HELP);
  };

  const flagSet = (a: Arg) => {
    if (a.action === "help") throw new ClapError("help", renderHelp(level.ref, false));
    if (a.action === "version") throw new ClapError("version", `${level.cmd.name} ${level.cmd.version}\n`);
    if (level.explicit(a.id)) throw usageError(`the argument '${argDisplay(a)}' cannot be used multiple times`, level.ref);
    level.values.set(a.id, [true]);
    level.mark(a.id);
  };

  /** Take an option's value: inline, the next token, or (for an optional value) its missing value. */
  const optionValue = (a: Arg, inline: string | undefined) => {
    if (inline !== undefined) return push(a, inline);
    const next = argv[i + 1];
    const optional = (a.num?.[0] ?? 1) === 0;
    if (next === undefined || (!a.hyphen && (looksLikeFlag(next) || next === "--"))) {
      if (optional) return push(a, a.missing ?? "");
      return missingValue(a);
    }
    i++;
    push(a, next);
  };

  for (; i < argv.length; i++) {
    const token = argv[i];
    if (!trailing && token === "--") {
      trailing = true;
      continue;
    }
    if (!trailing && token.startsWith("--")) {
      const eq = token.indexOf("=");
      const name = eq < 0 ? token.slice(2) : token.slice(2, eq);
      const inline = eq < 0 ? undefined : token.slice(eq + 1);
      const a = level.cmd.args.find((x) => x.long === name);
      if (!a) throw unknownLong(level, name, argv.slice(i + 1), trailing);
      if (takesValue(a)) optionValue(a, inline);
      else if (inline !== undefined)
        throw new ClapError("usage", `error: unexpected value '${inline}' for '${argDisplay(a)}' found; no more were expected` + TRY_HELP);
      else if (a.action === "help") throw new ClapError("help", renderHelp(level.ref, true));
      else flagSet(a);
      continue;
    }
    if (!trailing && looksLikeFlag(token)) {
      const chars = Array.from(token.slice(1));
      for (let c = 0; c < chars.length; c++) {
        const a = level.cmd.args.find((x) => x.short === chars[c]);
        if (!a) {
          const tips =
            !trailing && level.cmd.args.some((x) => x.index !== undefined)
              ? [`to pass '-${chars[c]}' as a value, use '-- -${chars[c]}'`]
              : [];
          throw usageError(`unexpected argument '-${chars[c]}' found`, level.ref, [], { tips });
        }
        if (!takesValue(a)) {
          flagSet(a);
          continue;
        }
        const rest = chars.slice(c + 1).join("");
        optionValue(a, rest === "" ? undefined : rest.replace(/^=/, ""));
        break;
      }
      continue;
    }
    // A positional value or a subcommand.
    const sub = !trailing && level.positional === 0 && level.cmd.subcommands?.length ? token : undefined;
    if (sub === "help" && level.cmd.subcommands?.some((s) => s.name === "help")) throw helpSubcommand(level.ref, argv.slice(i + 1));
    const next = sub !== undefined ? subName(level.cmd, sub) : undefined;
    if (next) {
      level = new Level({ cmd: next, bin: level.ref.bin + " " + next.name });
      levels.push(level);
      continue;
    }
    const positionals = level.cmd.args.filter((a) => a.index !== undefined).sort((x, y) => x.index! - y.index!);
    const slot = positionals[level.positional];
    if (!slot) {
      if (level.cmd.subcommands?.length && !trailing) {
        const candidates = didYouMean(token, allSubNames(level.cmd));
        if (candidates.length) {
          const similar =
            candidates.length === 1
              ? `  tip: a similar subcommand exists: '${candidates[0]}'`
              : `  tip: some similar subcommands exist: ${candidates.map((c) => `'${c}'`).join(", ")}`;
          throw usageError(`unrecognized subcommand '${token}'`, level.ref, [], { similar });
        }
        throw usageError(`unrecognized subcommand '${token}'`, level.ref);
      }
      throw usageError(`unexpected argument '${token}' found`, level.ref);
    }
    push(slot, token);
    if (!(slot.num && slot.num[1] === null)) level.positional++;
  }

  for (const l of levels) validate(l, l === level);
  const values = new Map<string, unknown[]>();
  const explicit = new Set<string>();
  for (const l of levels) {
    for (const [id, v] of l.values) values.set(id, v);
    for (const id of l.order) explicit.add(id);
  }
  return new Matches(
    levels.slice(1).map((l) => l.cmd.name),
    explicit.has("json"),
    values,
    explicit,
  );
}

function parseValue(ref: CommandRef, a: Arg, raw: string): unknown {
  if (a.values) {
    const hit = a.values.find((v) => v.name === raw || v.aliases?.includes(raw));
    if (hit) return hit.name;
    let text =
      raw === ""
        ? `error: a value is required for '${argDisplay(a)}' but none was supplied`
        : `error: invalid value '${raw}' for '${argDisplay(a)}'`;
    text += `\n  [possible values: ${a.values.map((v) => (/\s/.test(v.name) ? JSON.stringify(v.name) : v.name)).join(", ")}]`;
    const similar = didYouMean(
      raw,
      a.values.map((v) => v.name),
    ).pop();
    if (similar !== undefined) text += `\n\n  tip: a similar value exists: '${similar}'`;
    throw new ClapError("usage", text + TRY_HELP);
  }
  const parse = PARSERS[a.type ?? "string"];
  if (!parse) throw new Error(`no value parser for type ${a.type} (${ref.bin} ${a.id})`);
  try {
    return parse(raw);
  } catch (err) {
    if (!(err instanceof ValueError)) throw err;
    throw new ClapError("usage", `error: invalid value '${raw}' for '${argDisplay(a)}': ${err.message}` + TRY_HELP);
  }
}

/** An unknown `--long`: clap's did_you_mean_error (similar long, or a subcommand's long). */
function unknownLong(level: Level, name: string, remaining: readonly string[], trailing: boolean): ClapError {
  const longs = level.cmd.args.flatMap((a) => (a.long ? [a.long] : []));
  let suggestion = didYouMean(name, longs).pop();
  let inSub: string | undefined;
  if (suggestion === undefined) {
    let best = Infinity;
    for (const s of level.cmd.subcommands ?? []) {
      const c = didYouMean(
        name,
        s.args.flatMap((a) => (a.long ? [a.long] : [])),
      ).pop();
      const at = remaining.indexOf(s.name);
      if (c !== undefined && at >= 0 && at < best) {
        best = at;
        suggestion = c;
        inSub = s.name;
      }
    }
  }
  const used = [...level.order];
  if (suggestion !== undefined && !inSub) {
    const a = level.cmd.args.find((x) => x.long === suggestion);
    if (a && !used.includes(a.id)) used.push(a.id);
  }
  const positionals = level.cmd.args.some((a) => a.index !== undefined);
  const tips: string[] = [];
  if (suggestion === undefined && !trailing && positionals) tips.push(`to pass '--${name}' as a value, use '-- --${name}'`);
  if (inSub) tips.push(`'${inSub} --${suggestion}' exists`);
  const similar = suggestion !== undefined && !inSub ? `  tip: a similar argument exists: '--${suggestion}'` : undefined;
  return usageError(`unexpected argument '--${name}' found`, level.ref, used, { similar, tips });
}

/** `dith help [COMMAND]...`: the long help of the named (sub)command. */
function helpSubcommand(ref: CommandRef, names: readonly string[]): ClapError {
  let current = ref;
  for (const name of names) {
    const next = subName(current.cmd, name);
    if (!next) return usageError(`unrecognized subcommand '${name}'`, current);
    current = { cmd: next, bin: current.bin + " " + next.name };
  }
  return new ClapError("help", renderHelp(current, true));
}

/** clap's Validator: missing subcommand, conflicts, required arguments, then defaults. */
function validate(l: Level, last: boolean): void {
  const cmd = l.cmd;
  if (last && cmd.subcommands?.length) {
    if (cmd.argRequiredElseHelp && l.order.length === 0) throw new ClapError("help-missing", renderHelp(l.ref, false));
    if (cmd.subcommandRequired) {
      throw usageError(
        `'${l.ref.bin}' requires a subcommand but one was not provided\n  [subcommands: ${allSubNames(cmd).join(", ")}]`,
        l.ref,
      );
    }
  }
  for (const id of l.order) {
    const a = cmd.args.find((x) => x.id === id)!;
    const others = cmd.args.filter((x) => x.id !== id && l.explicit(x.id) && (a.conflicts?.includes(x.id) || x.conflicts?.includes(id)));
    if (!others.length) continue;
    const used = l.order.filter((x) => !others.some((o) => o.id === x));
    const prior = others.length === 1 ? ` '${argDisplay(others[0])}'` : ":" + others.map((o) => "\n  " + argDisplay(o)).join("");
    throw usageError(`the argument '${argDisplay(a)}' cannot be used with${prior}`, l.ref, used);
  }
  const missing = cmd.args.filter(
    (a) => (a.required || (a.requiredUnless !== undefined && !a.requiredUnless.some((id) => l.explicit(id)))) && !l.explicit(a.id),
  );
  if (missing.length) {
    const names = [
      ...missing.filter((a) => a.index === undefined),
      ...missing.filter((a) => a.index !== undefined).sort((x, y) => x.index! - y.index!),
    ];
    throw usageError(
      "the following required arguments were not provided:" + names.map((a) => "\n  " + argDisplay(a, true)).join(""),
      l.ref,
      [...l.order, ...missing.map((a) => a.id)],
    );
  }
  for (const a of cmd.args) {
    if (a.default !== undefined && !l.explicit(a.id)) l.values.set(a.id, [parseValue(l.ref, a, a.default)]);
  }
}
