/**
 * clap 4.6's help, usage and argument rendering (clap_builder output/help_template.rs, usage.rs,
 * textwrap), reproduced so `dith --help` and usage errors read byte for byte as the Rust CLI's.
 */

import type { Arg, Command, PossibleValue } from "./types.ts";

const TAB = "  ";
const NEXT_LINE_INDENT = "        ";

/** A command with the path clap prints for it ("dith preset save"). */
export interface CommandRef {
  cmd: Command;
  bin: string;
}

/** Terminal columns clap wraps at: the first terminal among stdout, stderr, stdin, else $COLUMNS, else 100. */
export function termWidth(): number {
  const tty = [process.stdout, process.stderr].find((s) => s.isTTY && s.columns > 0);
  if (tty) return tty.columns;
  const env = Number.parseInt(process.env.COLUMNS ?? "", 10);
  return Number.isFinite(env) && env > 0 && String(env) === process.env.COLUMNS ? env : 100;
}

export function displayWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code === 0x200b || (code >= 0x300 && code <= 0x36f)) continue;
    width += code >= 0x1100 && isWide(code) ? 2 : 1;
  }
  return width;
}

function isWide(c: number): boolean {
  return (
    (c >= 0x1100 && c <= 0x115f) ||
    (c >= 0x2e80 && c <= 0xa4cf && c !== 0x303f) ||
    (c >= 0xac00 && c <= 0xd7a3) ||
    (c >= 0xf900 && c <= 0xfaff) ||
    (c >= 0xfe30 && c <= 0xfe4f) ||
    (c >= 0xff00 && c <= 0xff60) ||
    (c >= 0xffe0 && c <= 0xffe6) ||
    (c >= 0x1f300 && c <= 0x1faff) ||
    (c >= 0x20000 && c <= 0x3fffd)
  );
}

/** textwrap's find_words_ascii_space: words keep their trailing spaces. */
function words(line: string): string[] {
  const out: string[] = [];
  let start = 0;
  let inSpace = false;
  for (let i = 0; i < line.length; i++) {
    const space = line[i] === " ";
    if (inSpace && !space) {
      out.push(line.slice(start, i));
      start = i;
    }
    inSpace = space;
  }
  if (start < line.length) out.push(line.slice(start));
  return out;
}

/** clap's StyledStr::wrap (textwrap LineWrapper, greedy, never breaking a line's first word). */
export function wrap(content: string, hardWidth: number): string {
  let out = "";
  for (const line of content.split(/(?<=\n)/)) {
    const ws = words(line);
    let lineWidth = 0;
    let indentation: string | undefined;
    let first = true;
    if (ws.length) indentation = ws[0].trim() === "" ? ws[0] : "";
    for (let i = 0; i < ws.length; i++) {
      const trimmed = ws[i].trimEnd();
      const width = displayWidth(trimmed);
      const delta = ws[i].length - trimmed.length;
      if (first && width > 0) {
        first = false;
      } else if (hardWidth < lineWidth + width) {
        if (i > 0) ws[i - 1] = ws[i - 1].trimEnd();
        lineWidth = 0;
        ws.splice(i, 0, "\n");
        i++;
        if (indentation !== undefined) {
          ws.splice(i, 0, indentation);
          lineWidth += indentation.length;
          i++;
        }
      }
      lineWidth += width + delta;
    }
    out += ws.join("");
  }
  return out;
}

const indent = (text: string, trailing: string) => text.replaceAll("\n", "\n" + trailing);

const takesValue = (a: Arg) => a.value !== undefined && a.index === undefined;
const isPositional = (a: Arg) => a.index !== undefined;
const minVals = (a: Arg) => a.num?.[0] ?? 1;

function renderArgVal(a: Arg, required: boolean): string {
  const min = minVals(a);
  const max = a.num ? (a.num[1] ?? Infinity) : 1;
  const count = Math.max(min, 1);
  const parts: string[] = [];
  for (let n = 0; n < count; n++) {
    const optional = isPositional(a) ? !required || min <= n : min !== 0 && min <= n;
    parts.push(optional ? `[${a.value}]` : `<${a.value}>`);
  }
  let out = parts.join(" ");
  if (count < max || (isPositional(a) && a.action === "append")) out += "...";
  return out;
}

/** Arg::stylize_arg_suffix: " <VALUE>", " [<VALUE>]", or a positional's "<NAME>". */
function argSuffix(a: Arg, required?: boolean): string {
  let out = "";
  const optionalVal = minVals(a) === 0;
  if (takesValue(a)) out += optionalVal ? " [" : " ";
  if (takesValue(a) || isPositional(a)) out += renderArgVal(a, required ?? a.required === true);
  if (takesValue(a) && optionalVal) out += "]";
  return out;
}

/** Arg's Display (Arg::stylized): "--output <PATH|->", "-F", "<INPUT>". */
export function argDisplay(a: Arg, required?: boolean): string {
  const name = a.long ? "--" + a.long : a.short ? "-" + a.short : "";
  return name + argSuffix(a, required);
}

/** The required-argument graph: required arguments in definition order. */
function requiredIds(cmd: Command): string[] {
  return cmd.args.filter((a) => a.required).map((a) => a.id);
}

function needsOptionsTag(cmd: Command): boolean {
  return cmd.args.some((a) => !isPositional(a) && a.action !== "help" && a.action !== "version" && !a.required);
}

/** Usage::write_args: required options, then positionals (unset ones bracketed). */
function usageArgs(cmd: Command, incls: readonly string[]): string {
  const opts: string[] = [];
  const positionals: (string | undefined)[] = [];
  for (const id of [...requiredIds(cmd), ...incls]) {
    const a = cmd.args.find((x) => x.id === id);
    if (!a) continue;
    const s = argDisplay(a, true);
    if (isPositional(a)) positionals[a.index!] = s;
    else if (!opts.includes(s)) opts.push(s);
  }
  for (const a of cmd.args) if (isPositional(a) && positionals[a.index!] === undefined) positionals[a.index!] = argDisplay(a, false);
  return [...opts, ...positionals.filter((p) => p !== undefined)].map((s) => s + " ").join("");
}

/** Usage::create_usage_no_title: with `used` empty the help usage, else the "smart" usage clap puts in errors. */
export function usage(ref: CommandRef, used: readonly string[] = []): string {
  const { cmd, bin } = ref;
  let out = bin + " ";
  if (used.length === 0) {
    if (needsOptionsTag(cmd)) out += "[OPTIONS] ";
    out += usageArgs(cmd, []);
    if (cmd.subcommands?.length) out += cmd.subcommandRequired ? "<COMMAND>" : "[COMMAND]";
  } else {
    out += usageArgs(cmd, used);
    if (cmd.subcommandRequired) out += "<COMMAND>";
  }
  return out.trimEnd();
}

/** Command::use_long_help: any argument has long help or possible values with help. */
export function usesLongHelp(cmd: Command): boolean {
  return cmd.longAbout !== undefined || cmd.args.some((a) => a.longHelp !== undefined || (a.values?.some((v) => v.help) ?? false));
}

const quoted = (v: PossibleValue) => (/\s/.test(v.name) ? JSON.stringify(v.name) : v.name);

export function renderHelp(ref: CommandRef, wantLong: boolean, width = termWidth()): string {
  const { cmd } = ref;
  const long = wantLong && usesLongHelp(cmd);
  const useLongPv = (a: Arg) => long && (a.values?.some((v) => v.help) ?? false);
  const visibleSubs = cmd.subcommands ?? [];

  const specVals = (a: Arg): string => {
    const vals: string[] = [];
    if (takesValue(a) || isPositional(a)) {
      if (a.default !== undefined) vals.push(`[default: ${a.default}]`);
      if (a.values && !useLongPv(a)) vals.push(`[possible values: ${a.values.map(quoted).join(", ")}]`);
    }
    return vals.join(long ? "\n" : " ");
  };

  let out = "";
  const help = (a: Arg | undefined, about: string, spec: string, nextLine: boolean, longest: number) => {
    if (nextLine) out += "\n" + TAB + NEXT_LINE_INDENT;
    const spaces = nextLine ? TAB.length + NEXT_LINE_INDENT.length : longest + 4;
    const trailing = " ".repeat(spaces);
    let text = about;
    let empty = text === "";
    const nextLineSpecs = long && a !== undefined;
    if (spec && !nextLineSpecs) {
      if (!empty) text += " ";
      text += spec;
      empty = text === "";
    }
    const avail = Math.max(0, width - spaces);
    out += indent(wrap(text, avail), trailing);
    let hasPv = false;
    if (a && useLongPv(a)) {
      const pvs = a.values!;
      hasPv = true;
      const longestPv = Math.max(...pvs.map((v) => displayWidth(v.name)));
      const pvSpaces = spaces;
      const pvTrailing = " ".repeat(pvSpaces + 2);
      if (!empty) out += "\n\n" + " ".repeat(pvSpaces);
      out += "Possible values:";
      for (const v of pvs) {
        let descr = v.name;
        if (v.help) descr += ": " + " ".repeat(longestPv - displayWidth(v.name)) + v.help;
        const pvAvail = width > pvTrailing.length ? width - pvTrailing.length : Number.MAX_SAFE_INTEGER;
        out += "\n" + " ".repeat(pvSpaces) + "- " + indent(wrap(descr, pvAvail), pvTrailing);
      }
    }
    if (spec && nextLineSpecs) {
      const h = (!empty || hasPv ? "\n\n" : "") + spec;
      out += indent(wrap(h, avail), trailing);
    }
  };

  const nextLineFor = (helpText: string, spec: string, longest: number) => {
    if (long) return true;
    const hw = displayWidth(helpText) + displayWidth(spec);
    const taken = longest + 4;
    return width >= taken && Math.fround(taken) / Math.fround(width) > Math.fround(0.4) && hw > width - taken;
  };

  const writeArgs = (args: readonly Arg[]) => {
    let longest = 2;
    for (const a of args) longest = Math.max(longest, displayWidth(argDisplay(a)) + (a.long ? 4 : 0));
    const nextLine = args.some((a) => nextLineFor(a.help ?? a.longHelp ?? "", specVals(a), longest));
    args.forEach((a, i) => {
      if (i > 0) out += nextLine && long ? "\n\n" : "\n";
      out += TAB;
      if (a.short) out += "-" + a.short;
      else if (a.long) out += "    ";
      if (a.long) out += (a.short ? ", " : "") + "--" + a.long;
      out += argSuffix(a);
      if (!long && !nextLine) {
        const self = displayWidth(argDisplay(a));
        out += " ".repeat(isPositional(a) ? longest + 2 - self : longest + (a.long ? 2 : 6) - (self + 4));
      }
      const about = long ? (a.longHelp ?? a.help ?? "") : (a.help ?? a.longHelp ?? "");
      help(a, about, specVals(a), nextLine, longest);
    });
  };

  const writeSubcommands = () => {
    let longest = 2;
    for (const s of visibleSubs) longest = Math.max(longest, displayWidth(s.name));
    const taken = longest + 4;
    const wide = width >= taken && Math.fround(taken) / Math.fround(width) > Math.fround(0.4);
    const nextLine = wide && visibleSubs.some((s) => displayWidth(s.about ?? s.longAbout ?? "") > width - taken);
    visibleSubs.forEach((s, i) => {
      if (i > 0) out += "\n";
      out += TAB + s.name;
      if (!nextLine) out += " ".repeat(longest + 2 - displayWidth(s.name));
      help(undefined, s.about ?? s.longAbout ?? "", "", nextLine, longest);
    });
  };

  const about = long ? (cmd.longAbout ?? cmd.about) : cmd.about;
  if (about !== undefined) out += wrap(about, width) + "\n";
  out += "\nUsage: " + usage(ref);
  const positionals = cmd.args.filter(isPositional).sort((x, y) => x.index! - y.index!);
  const options = cmd.args.filter((a) => !isPositional(a));
  if (positionals.length || options.length || visibleSubs.length) {
    out += "\n\n";
    let first = true;
    const section = (title: string, write: () => void) => {
      if (!first) out += "\n\n";
      first = false;
      out += title + ":\n";
      write();
    };
    if (visibleSubs.length) section("Commands", writeSubcommands);
    if (positionals.length) section("Arguments", () => writeArgs(positionals));
    if (options.length) section("Options", () => writeArgs(options));
  }
  return out.replace(/^(?:[ \t]*\n)+/, "").trimEnd() + "\n";
}
