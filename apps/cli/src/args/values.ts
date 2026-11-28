/**
 * Value parsers for the spec's argument types, failing with the messages clap's value parsers gave
 * in the Rust CLI (Rust's integer and float FromStr errors, clap's integer ranges, dith's FromStr).
 */

import { parseHex } from "diths/core";
import { parseFloatRange, parseScreenDrift, parseU32Range } from "diths/core";

/** A value that does not parse; clap prints it as "invalid value '<raw>' for '<arg>': <message>". */
export class ValueError extends Error {}

const I64_MAX = 9223372036854775807n;
const I64_MIN = -9223372036854775808n;
const U64_MAX = 18446744073709551615n;

/** `str::parse::<i64>()`. */
function parseI64(raw: string): bigint {
  if (raw === "") throw new ValueError("cannot parse integer from empty string");
  if (!/^[+-]?\d+$/.test(raw)) throw new ValueError("invalid digit found in string");
  const v = BigInt(raw);
  if (v > I64_MAX) throw new ValueError("number too large to fit in target type");
  if (v < I64_MIN) throw new ValueError("number too small to fit in target type");
  return v;
}

/** `str::parse::<u64>()` (also usize on 64-bit targets). */
function parseU64(raw: string): bigint {
  if (raw === "") throw new ValueError("cannot parse integer from empty string");
  if (!/^\+?\d+$/.test(raw)) throw new ValueError("invalid digit found in string");
  const v = BigInt(raw);
  if (v > U64_MAX) throw new ValueError("number too large to fit in target type");
  return v;
}

/** clap's RangedI64ValueParser for u8/u16/u32: parse as i64, then check `0..=MAX`. */
function ranged(raw: string, max: number): number {
  const v = parseI64(raw);
  if (v < 0n || v > BigInt(max)) throw new ValueError(`${v} is not in 0..=${max}`);
  return Number(v);
}

/** Rust's `str::parse::<f32>()`: decimal or exponent notation, inf, infinity and nan, an optional sign. */
export function parseF32(raw: string): number {
  if (!/^[+-]?(?:inf|infinity|nan|(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)$/i.test(raw)) throw new ValueError("invalid float literal");
  const body = raw.replace(/^[+-]/, "").toLowerCase();
  const sign = raw.startsWith("-") ? -1 : 1;
  if (body === "nan") return NaN;
  if (body === "inf" || body === "infinity") return sign * Infinity;
  return Math.fround(Number(raw));
}

function custom<T>(parse: (raw: string) => T): (raw: string) => T {
  return (raw) => {
    try {
      return parse(raw);
    } catch (err) {
      throw new ValueError((err as Error).message);
    }
  };
}

/** Parsers by spec type. A u64 above 2^53 stays a bigint. */
export const PARSERS: Record<string, (raw: string) => unknown> = {
  string: (raw) => raw,
  path: (raw) => raw,
  u8: (raw) => ranged(raw, 255),
  u16: (raw) => ranged(raw, 65535),
  u32: (raw) => ranged(raw, 4294967295),
  u64: (raw) => {
    const v = parseU64(raw);
    return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v;
  },
  usize: (raw) => {
    const v = parseU64(raw);
    return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : Number.MAX_SAFE_INTEGER;
  },
  f32: parseF32,
  hex: custom((raw) => {
    parseHex(raw);
    return raw;
  }),
  drift: custom(parseScreenDrift),
  "float-range": custom(parseFloatRange),
  "u32-range": custom(parseU32Range),
};
