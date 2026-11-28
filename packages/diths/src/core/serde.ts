/**
 * serde_json 1.0.154 compatibility, so recipes, presets and reports read and print exactly as the
 * dith CLI does: `JsonReader` is a streaming reader that reports the same errors at the same
 * line/column as `serde_json::from_str` (positions count UTF-8 bytes), `De` values mirror what
 * `#[derive(Deserialize)]` generates for dith's types, and `toJson` writes like `to_string` /
 * `to_string_pretty`, floats in zmij's shortest form. Recipe parsing is the only user; it is
 * not on a hot path, so clarity wins over speed here.
 */

import { f32, jsonF32, jsonF64 } from "./math/f32.ts";

/** A serde_json error: `reason`, and the position it carries once serde_json fixed it. */
export class SerdeError extends Error {
  readonly reason: string;
  line: number;
  column: number;

  constructor(reason: string, line = 0, column = 0) {
    super(reason);
    this.reason = reason;
    this.line = line;
    this.column = column;
    this.setPosition(line, column);
  }

  setPosition(line: number, column: number): void {
    this.line = line;
    this.column = column;
    this.message = line === 0 ? this.reason : `${this.reason} at line ${line} column ${column}`;
  }
}

const EOF_VALUE = "EOF while parsing a value";
const EOF_LIST = "EOF while parsing a list";
const EOF_OBJECT = "EOF while parsing an object";
const EOF_STRING = "EOF while parsing a string";
const EXPECTED_COLON = "expected `:`";
const LIST_COMMA = "expected `,` or `]`";
const OBJECT_COMMA = "expected `,` or `}`";
const EXPECTED_IDENT = "expected ident";
const EXPECTED_VALUE = "expected value";
const INVALID_ESCAPE = "invalid escape";
const INVALID_NUMBER = "invalid number";
const OUT_OF_RANGE = "number out of range";
const INVALID_UNICODE = "invalid unicode code point";
const CONTROL_CHAR = "control character (\\u0000-\\u001F) found while parsing a string";
const KEY_STRING = "key must be a string";
const LONE_SURROGATE = "lone leading surrogate in hex escape";
const TRAILING_COMMA = "trailing comma";
const TRAILING_CHARS = "trailing characters";
const HEX_EOF = "unexpected end of hex escape";

const U64_MAX = 0xffffffffffffffffn;
const I32_MAX = 2147483647;
const POW10: number[] = Array.from({ length: 309 }, (_, k) => Number("1e" + k));

/** A parsed JSON number, as serde_json's ParserNumber. */
export type JsonNumber = { kind: "u64"; value: bigint } | { kind: "i64"; value: bigint } | { kind: "f64"; value: number };

/** Something serde reports as unexpected: `invalid type: <unexpected>, expected <what>`. */
export type Unexpected = { kind: "bool"; value: boolean } | { kind: "unsigned" | "signed"; value: bigint } | { kind: "float"; value: number } | { kind: "str"; value: string } | { kind: "unit" | "seq" | "map" };

/** Rust's `{:?}` of a str. */
function debugStr(s: string): string {
  let out = '"';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (c === 0) out += "\\0";
    else if (c < 0x20 || (c >= 0x7f && c < 0xa0)) out += "\\u{" + c.toString(16) + "}";
    else out += ch;
  }
  return out + '"';
}

function unexpected(u: Unexpected): string {
  switch (u.kind) {
    case "bool":
      return `boolean \`${u.value}\``;
    case "unsigned":
    case "signed":
      return `integer \`${u.value}\``;
    case "float":
      return `floating point \`${jsonF64(u.value)}\``;
    case "str":
      return "string " + debugStr(u.value);
    case "unit":
      return "null";
    case "seq":
      return "sequence";
    case "map":
      return "map";
  }
}

export function invalidType(u: Unexpected, expected: string): SerdeError {
  return new SerdeError(`invalid type: ${unexpected(u)}, expected ${expected}`);
}

export function invalidValue(u: Unexpected, expected: string): SerdeError {
  return new SerdeError(`invalid value: ${unexpected(u)}, expected ${expected}`);
}

/** serde's `OneOf` list: `a`, `a` or `b`, one of `a`, `b`, `c`. */
function oneOf(names: readonly string[]): string {
  const q = names.map((n) => "`" + n + "`");
  return q.length === 1 ? q[0] : q.length === 2 ? `${q[0]} or ${q[1]}` : "one of " + q.join(", ");
}

export function unknownVariant(name: string, variants: readonly string[]): SerdeError {
  return new SerdeError(variants.length ? `unknown variant \`${name}\`, expected ${oneOf(variants)}` : `unknown variant \`${name}\`, there are no variants`);
}

export function missingField(name: string): SerdeError {
  return new SerdeError(`missing field \`${name}\``);
}

export function duplicateField(name: string): SerdeError {
  return new SerdeError(`duplicate field \`${name}\``);
}

export function invalidLength(len: number, expected: string): SerdeError {
  return new SerdeError(`invalid length ${len}, expected ${expected}`);
}

function numberUnexpected(n: JsonNumber): Unexpected {
  return n.kind === "u64" ? { kind: "unsigned", value: n.value } : n.kind === "i64" ? { kind: "signed", value: n.value } : { kind: "float", value: n.value };
}

const decoder = new TextDecoder("utf-8", { fatal: false });

/** serde_json's `Deserializer<StrRead>`: bytes, an index, and its error conventions. */
export class JsonReader {
  readonly bytes: Uint8Array;
  index = 0;

  constructor(text: string | Uint8Array) {
    this.bytes = typeof text === "string" ? new TextEncoder().encode(text) : text;
  }

  /** Line and column of the byte at `i` (1-based line, column = bytes before it on its line). */
  private position(i: number): [number, number] {
    let line = 1;
    let column = 0;
    for (let k = 0; k < i; k++) {
      if (this.bytes[k] === 10) {
        line++;
        column = 0;
      } else {
        column++;
      }
    }
    return [line, column];
  }

  /** An error caused by a byte from next(): positioned after what was consumed. */
  error(reason: string): SerdeError {
    const [line, column] = this.position(this.index);
    return new SerdeError(reason, line, column);
  }

  /** An error caused by a byte from peek(): positioned on it. */
  peekError(reason: string): SerdeError {
    const [line, column] = this.position(Math.min(this.bytes.length, this.index + 1));
    return new SerdeError(reason, line, column);
  }

  /** serde_json's `fix_position`: an error without a position gets the current one. */
  fix(err: unknown): unknown {
    if (err instanceof SerdeError && err.line === 0) err.setPosition(...this.position(this.index));
    return err;
  }

  peek(): number {
    return this.index < this.bytes.length ? this.bytes[this.index] : -1;
  }

  eat(): void {
    this.index++;
  }

  next(): number {
    return this.index < this.bytes.length ? this.bytes[this.index++] : -1;
  }

  /** parse_whitespace: the next non-whitespace byte without consuming it, or -1 at the end. */
  ws(): number {
    for (;;) {
      const c = this.peek();
      if (c === 32 || c === 10 || c === 9 || c === 13) this.index++;
      else return c;
    }
  }

  parseIdent(rest: string): void {
    for (let k = 0; k < rest.length; k++) {
      const c = this.next();
      if (c < 0) throw this.error(EOF_VALUE);
      if (c !== rest.charCodeAt(k)) throw this.error(EXPECTED_IDENT);
    }
  }

  private hexEscape(): number {
    let n = 0;
    for (let k = 0; k < 4; k++) {
      const c = this.next();
      if (c < 0) throw this.error(EOF_STRING);
      const v = c >= 48 && c <= 57 ? c - 48 : c >= 97 && c <= 102 ? c - 87 : c >= 65 && c <= 70 ? c - 55 : -1;
      if (v < 0) throw this.error(INVALID_ESCAPE);
      n = n * 16 + v;
    }
    return n;
  }

  /** A string body after its opening quote, up to and including the closing quote. */
  parseStr(): string {
    let start = this.index;
    let out = "";
    for (;;) {
      const c = this.next();
      if (c < 0) throw this.error(EOF_STRING);
      if (c === 34) {
        out += decoder.decode(this.bytes.subarray(start, this.index - 1));
        return out;
      }
      if (c === 92) {
        out += decoder.decode(this.bytes.subarray(start, this.index - 1));
        const e = this.next();
        if (e < 0) throw this.error(EOF_STRING);
        if (e === 34) out += '"';
        else if (e === 92) out += "\\";
        else if (e === 47) out += "/";
        else if (e === 98) out += "\b";
        else if (e === 102) out += "\f";
        else if (e === 110) out += "\n";
        else if (e === 114) out += "\r";
        else if (e === 116) out += "\t";
        else if (e === 117) out += this.unicodeEscape();
        else throw this.error(INVALID_ESCAPE);
        start = this.index;
        continue;
      }
      if (c < 0x20) throw this.error(CONTROL_CHAR);
    }
  }

  private unicodeEscape(): string {
    const n = this.hexEscape();
    if (n >= 0xdc00 && n <= 0xdfff) throw this.error(LONE_SURROGATE);
    if (n < 0xd800 || n > 0xdbff) return String.fromCharCode(n);
    if (this.next() !== 92) throw this.error(HEX_EOF);
    if (this.next() !== 117) throw this.error(HEX_EOF);
    const n2 = this.hexEscape();
    if (n2 < 0xdc00 || n2 > 0xdfff) throw this.error(LONE_SURROGATE);
    const cp = (((n - 0xd800) << 10) | (n2 - 0xdc00)) + 0x10000;
    if (cp > 0x10ffff) throw this.error(INVALID_UNICODE);
    return String.fromCodePoint(cp);
  }

  // ---- numbers (serde_json without float_roundtrip) ----

  /** parse_integer, after an optional '-' was eaten. */
  parseInteger(positive: boolean): JsonNumber {
    const c = this.next();
    if (c < 0) throw this.error(EOF_VALUE);
    if (c === 48) {
      const p = this.peek();
      if (p >= 48 && p <= 57) throw this.peekError(INVALID_NUMBER);
      return this.parseNumber(positive, 0n);
    }
    if (c < 49 || c > 57) throw this.error(INVALID_NUMBER);
    let sig = BigInt(c - 48);
    for (;;) {
      const p = this.peek();
      if (p < 48 || p > 57) return this.parseNumber(positive, sig);
      const digit = BigInt(p - 48);
      if (sig >= U64_MAX / 10n && (sig > U64_MAX / 10n || digit > U64_MAX % 10n)) {
        return { kind: "f64", value: this.parseLongInteger(positive, sig) };
      }
      this.eat();
      sig = sig * 10n + digit;
    }
  }

  private parseNumber(positive: boolean, sig: bigint): JsonNumber {
    const p = this.peek();
    if (p === 46) return { kind: "f64", value: this.parseDecimal(positive, sig, 0) };
    if (p === 101 || p === 69) return { kind: "f64", value: this.parseExponent(positive, sig, 0) };
    if (positive) return { kind: "u64", value: sig };
    const neg = BigInt.asIntN(64, -BigInt.asIntN(64, sig));
    return neg >= 0n ? { kind: "f64", value: -Number(sig) } : { kind: "i64", value: neg };
  }

  private parseDecimal(positive: boolean, sig: bigint, expBefore: number): number {
    this.eat();
    let after = 0;
    for (;;) {
      const p = this.peek();
      if (p < 48 || p > 57) break;
      const digit = BigInt(p - 48);
      if (sig >= U64_MAX / 10n && (sig > U64_MAX / 10n || digit > U64_MAX % 10n)) {
        while (this.peek() >= 48 && this.peek() <= 57) this.eat();
        const q = this.peek();
        return q === 101 || q === 69 ? this.parseExponent(positive, sig, expBefore + after) : this.fromParts(positive, sig, expBefore + after);
      }
      this.eat();
      sig = sig * 10n + digit;
      after--;
    }
    if (after === 0) throw this.peek() < 0 ? this.peekError(EOF_VALUE) : this.peekError(INVALID_NUMBER);
    const q = this.peek();
    return q === 101 || q === 69 ? this.parseExponent(positive, sig, expBefore + after) : this.fromParts(positive, sig, expBefore + after);
  }

  private parseExponent(positive: boolean, sig: bigint, startExp: number): number {
    this.eat();
    let positiveExp = true;
    const s = this.peek();
    if (s === 43) this.eat();
    else if (s === 45) {
      this.eat();
      positiveExp = false;
    }
    const c = this.next();
    if (c < 0) throw this.error(EOF_VALUE);
    if (c < 48 || c > 57) throw this.error(INVALID_NUMBER);
    let exp = c - 48;
    for (;;) {
      const p = this.peek();
      if (p < 48 || p > 57) break;
      this.eat();
      const digit = p - 48;
      if (exp >= Math.floor(I32_MAX / 10) && (exp > Math.floor(I32_MAX / 10) || digit > I32_MAX % 10)) {
        if (sig !== 0n && positiveExp) throw this.error(OUT_OF_RANGE);
        while (this.peek() >= 48 && this.peek() <= 57) this.eat();
        return positive ? 0 : -0;
      }
      exp = exp * 10 + digit;
    }
    const sat = (v: number) => Math.max(-2147483648, Math.min(I32_MAX, v));
    return this.fromParts(positive, sig, sat(positiveExp ? startExp + exp : startExp - exp));
  }

  private parseLongInteger(positive: boolean, sig: bigint): number {
    let exponent = 0;
    for (;;) {
      const p = this.peek();
      if (p >= 48 && p <= 57) {
        this.eat();
        exponent++;
      } else if (p === 46) {
        return this.parseDecimal(positive, sig, exponent);
      } else if (p === 101 || p === 69) {
        return this.parseExponent(positive, sig, exponent);
      } else {
        return this.fromParts(positive, sig, exponent);
      }
    }
  }

  /** f64_from_parts: significand as f64, times or divided by a power of ten from the table. */
  private fromParts(positive: boolean, sig: bigint, exponent: number): number {
    let f = Number(sig);
    for (;;) {
      const k = Math.abs(exponent);
      if (exponent !== -2147483648 && k < POW10.length) {
        if (exponent >= 0) {
          f *= POW10[k];
          if (!Number.isFinite(f)) throw this.error(OUT_OF_RANGE);
        } else {
          f /= POW10[k];
        }
        break;
      }
      if (f === 0) break;
      if (exponent >= 0) throw this.error(OUT_OF_RANGE);
      f /= 1e308;
      exponent += 308;
    }
    return positive ? f : -f;
  }

  private ignoreNumber(): void {
    const c = this.next();
    if (c === 48) {
      const p = this.peek();
      if (p >= 48 && p <= 57) throw this.peekError(INVALID_NUMBER);
    } else if (c >= 49 && c <= 57) {
      while (this.peek() >= 48 && this.peek() <= 57) this.eat();
    } else {
      throw this.error(INVALID_NUMBER);
    }
    let p = this.peek();
    if (p === 46) {
      this.eat();
      let digits = 0;
      while (this.peek() >= 48 && this.peek() <= 57) {
        this.eat();
        digits++;
      }
      if (!digits) throw this.peek() < 0 ? this.peekError(EOF_VALUE) : this.peekError(INVALID_NUMBER);
      p = this.peek();
    }
    if (p === 101 || p === 69) {
      this.eat();
      const s = this.peek();
      if (s === 43 || s === 45) this.eat();
      const c2 = this.next();
      if (c2 < 0) throw this.error(EOF_VALUE);
      if (c2 < 48 || c2 > 57) throw this.error(INVALID_NUMBER);
      while (this.peek() >= 48 && this.peek() <= 57) this.eat();
    }
  }

  // ---- structure ----

  /** peek_invalid_type: consume the offending scalar and describe it (positioned). */
  peekInvalidType(expected: string): SerdeError {
    const c = this.peek();
    let err: SerdeError;
    if (c === 110) {
      this.eat();
      this.parseIdent("ull");
      err = invalidType({ kind: "unit" }, expected);
    } else if (c === 116) {
      this.eat();
      this.parseIdent("rue");
      err = invalidType({ kind: "bool", value: true }, expected);
    } else if (c === 102) {
      this.eat();
      this.parseIdent("alse");
      err = invalidType({ kind: "bool", value: false }, expected);
    } else if (c === 45) {
      this.eat();
      err = invalidType(numberUnexpected(this.parseInteger(false)), expected);
    } else if (c >= 48 && c <= 57) {
      err = invalidType(numberUnexpected(this.parseInteger(true)), expected);
    } else if (c === 34) {
      this.eat();
      err = invalidType({ kind: "str", value: this.parseStr() }, expected);
    } else if (c === 91) {
      err = invalidType({ kind: "seq" }, expected);
    } else if (c === 123) {
      err = invalidType({ kind: "map" }, expected);
    } else {
      return this.peekError(EXPECTED_VALUE);
    }
    return this.fix(err) as SerdeError;
  }

  parseObjectColon(): void {
    const c = this.ws();
    if (c === 58) this.eat();
    else throw c < 0 ? this.peekError(EOF_OBJECT) : this.peekError(EXPECTED_COLON);
  }

  endSeq(): void {
    const c = this.ws();
    if (c === 93) {
      this.eat();
      return;
    }
    if (c === 44) {
      this.eat();
      throw this.ws() === 93 ? this.peekError(TRAILING_COMMA) : this.peekError(TRAILING_CHARS);
    }
    throw c < 0 ? this.peekError(EOF_LIST) : this.peekError(TRAILING_CHARS);
  }

  endMap(): void {
    const c = this.ws();
    if (c === 125) {
      this.eat();
      return;
    }
    throw c === 44 ? this.peekError(TRAILING_COMMA) : c < 0 ? this.peekError(EOF_OBJECT) : this.peekError(TRAILING_CHARS);
  }

  /** SeqAccess: whether another element follows (consuming the comma). */
  hasNextElement(first: boolean): boolean {
    const c = this.ws();
    if (c < 0) throw this.peekError(EOF_LIST);
    if (c === 93) return false;
    if (first) return true;
    if (c !== 44) throw this.peekError(LIST_COMMA);
    this.eat();
    const d = this.ws();
    if (d === 93) throw this.peekError(TRAILING_COMMA);
    if (d < 0) throw this.peekError(EOF_VALUE);
    return true;
  }

  /** MapAccess: whether another key follows (consuming the comma, not the key). */
  hasNextKey(first: boolean): boolean {
    const c = this.ws();
    if (c < 0) throw this.peekError(EOF_OBJECT);
    if (c === 125) return false;
    if (first) {
      if (c === 34) return true;
      throw this.peekError(KEY_STRING);
    }
    if (c !== 44) throw this.peekError(OBJECT_COMMA);
    this.eat();
    const d = this.ws();
    if (d === 34) return true;
    throw d === 125 ? this.peekError(TRAILING_COMMA) : d < 0 ? this.peekError(EOF_VALUE) : this.peekError(KEY_STRING);
  }

  /** A map key: the string at the cursor (MapKey). */
  key(): string {
    this.eat();
    return this.parseStr();
  }

  /** ignore_value (IgnoredAny). */
  ignoreValue(): void {
    const stack: number[] = [];
    for (;;) {
      const c = this.ws();
      if (c < 0) throw this.peekError(EOF_VALUE);
      let opened = false;
      if (c === 110) {
        this.eat();
        this.parseIdent("ull");
      } else if (c === 116) {
        this.eat();
        this.parseIdent("rue");
      } else if (c === 102) {
        this.eat();
        this.parseIdent("alse");
      } else if (c === 45) {
        this.eat();
        this.ignoreNumber();
      } else if (c >= 48 && c <= 57) {
        this.ignoreNumber();
      } else if (c === 34) {
        this.eat();
        this.parseStr();
      } else if (c === 91 || c === 123) {
        this.eat();
        stack.push(c);
        opened = true;
      } else {
        throw this.peekError(EXPECTED_VALUE);
      }
      let acceptComma = !opened;
      if (!stack.length) return;
      let frame = stack[stack.length - 1];
      for (;;) {
        const d = this.ws();
        if (d === 44 && acceptComma) {
          this.eat();
          break;
        }
        if (!((d === 93 && frame === 91) || (d === 125 && frame === 123))) {
          if (d < 0) throw this.peekError(frame === 91 ? EOF_LIST : EOF_OBJECT);
          if (acceptComma) throw this.peekError(frame === 91 ? LIST_COMMA : OBJECT_COMMA);
          break;
        }
        this.eat();
        stack.pop();
        if (!stack.length) return;
        frame = stack[stack.length - 1];
        acceptComma = true;
      }
      if (frame === 123) {
        const k = this.ws();
        if (k === 34) this.eat();
        else throw k < 0 ? this.peekError(EOF_OBJECT) : this.peekError(KEY_STRING);
        this.parseStr();
        const colon = this.ws();
        if (colon === 58) this.eat();
        else throw colon < 0 ? this.peekError(EOF_OBJECT) : this.peekError(EXPECTED_COLON);
      }
    }
  }

  /** The end of the document: only whitespace may follow. */
  end(): void {
    if (this.ws() >= 0) throw this.peekError(TRAILING_CHARS);
  }
}

// ---- typed deserializers (what #[derive(Deserialize)] generates) ----

/** serde's buffered `Content`, for flattened and out-of-order fields. */
export type Content = { kind: "unit" } | { kind: "bool"; value: boolean } | JsonNumber | { kind: "str"; value: string } | { kind: "seq"; value: Content[] } | { kind: "map"; value: [Content, Content][] };

function contentUnexpected(c: Content): Unexpected {
  switch (c.kind) {
    case "u64":
    case "i64":
    case "f64":
      return numberUnexpected(c);
    case "str":
      return { kind: "str", value: c.value };
    case "bool":
      return { kind: "bool", value: c.value };
    default:
      return { kind: c.kind };
  }
}

/** A Deserialize impl: from the reader (positions fixed as serde_json does), or from buffered Content. */
export interface De<T> {
  expecting: string;
  read(r: JsonReader): T;
  fromContent(c: Content): T;
  /** What a missing struct field becomes (Option fields: null); undefined means "missing field". */
  missing?: () => T;
}

/** deserialize_* wrapper: run `body` and fix the position of an unpositioned error. */
function positioned<T>(r: JsonReader, body: () => T): T {
  try {
    return body();
  } catch (err) {
    throw r.fix(err);
  }
}

/** deserialize_any into Content. */
export function readContent(r: JsonReader): Content {
  const c = r.ws();
  if (c < 0) throw r.peekError(EOF_VALUE);
  return positioned(r, (): Content => {
    if (c === 110) {
      r.eat();
      r.parseIdent("ull");
      return { kind: "unit" };
    }
    if (c === 116 || c === 102) {
      r.eat();
      r.parseIdent(c === 116 ? "rue" : "alse");
      return { kind: "bool", value: c === 116 };
    }
    if (c === 45) {
      r.eat();
      return r.parseInteger(false);
    }
    if (c >= 48 && c <= 57) return r.parseInteger(true);
    if (c === 34) {
      r.eat();
      return { kind: "str", value: r.parseStr() };
    }
    if (c === 91) {
      r.eat();
      const items: Content[] = [];
      try {
        for (let first = true; r.hasNextElement(first); first = false) items.push(readContent(r));
      } catch (err) {
        swallow(() => r.endSeq());
        throw err;
      }
      r.endSeq();
      return { kind: "seq", value: items };
    }
    if (c === 123) {
      r.eat();
      const entries: [Content, Content][] = [];
      try {
        for (let first = true; r.hasNextKey(first); first = false) {
          const k: Content = { kind: "str", value: r.key() };
          r.parseObjectColon();
          entries.push([k, readContent(r)]);
        }
      } catch (err) {
        swallow(() => r.endMap());
        throw err;
      }
      r.endMap();
      return { kind: "map", value: entries };
    }
    throw r.peekError(EXPECTED_VALUE);
  });
}

function swallow(fn: () => void): void {
  try {
    fn();
  } catch {
    // serde_json evaluates end_seq/end_map for their side effects even when the visitor failed.
  }
}

/** A number type: serde's primitive visitors over u64, i64 and f64. */
function numberDe<T>(expecting: string, visit: (n: JsonNumber) => T): De<T> {
  return {
    expecting,
    read(r) {
      const c = r.ws();
      if (c < 0) throw r.peekError(EOF_VALUE);
      return positioned(r, () => {
        if (c === 45) {
          r.eat();
          return visit(r.parseInteger(false));
        }
        if (c >= 48 && c <= 57) return visit(r.parseInteger(true));
        throw r.peekInvalidType(expecting);
      });
    },
    fromContent(c) {
      if (c.kind === "u64" || c.kind === "i64" || c.kind === "f64") return visit(c);
      throw invalidType(contentUnexpected(c), expecting);
    },
  };
}

function unsignedDe(name: string, max: bigint): De<number> {
  return numberDe(name, (n) => {
    if (n.kind === "u64") {
      if (n.value > max) throw invalidValue({ kind: "unsigned", value: n.value }, name);
      return Number(n.value);
    }
    if (n.kind === "i64") throw invalidValue({ kind: "signed", value: n.value }, name);
    throw invalidType({ kind: "float", value: n.value }, name);
  });
}

export const deU8: De<number> = unsignedDe("u8", 255n);
export const deU32: De<number> = unsignedDe("u32", 0xffffffffn);
/** u64: a number up to 2^53, a bigint above (SplitMix64 and toJson take both). */
export const deU64: De<number> = numberDe("u64", (n) => {
  if (n.kind === "u64") return n.value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n.value) : (n.value as unknown as number);
  if (n.kind === "i64") throw invalidValue({ kind: "signed", value: n.value }, "u64");
  throw invalidType({ kind: "float", value: n.value }, "u64");
});
export const deUsize: De<number> = unsignedDe("usize", U64_MAX);
export const deF32: De<number> = numberDe("f32", (n) => f32(n.kind === "f64" ? n.value : Number(n.value)));

export const deBool: De<boolean> = {
  expecting: "a boolean",
  read(r) {
    const c = r.ws();
    if (c < 0) throw r.peekError(EOF_VALUE);
    return positioned(r, () => {
      if (c === 116 || c === 102) {
        r.eat();
        r.parseIdent(c === 116 ? "rue" : "alse");
        return c === 116;
      }
      throw r.peekInvalidType("a boolean");
    });
  },
  fromContent(c) {
    if (c.kind === "bool") return c.value;
    throw invalidType(contentUnexpected(c), "a boolean");
  },
};

function stringDe(expecting: string): De<string> {
  return {
    expecting,
    read(r) {
      const c = r.ws();
      if (c < 0) throw r.peekError(EOF_VALUE);
      return positioned(r, () => {
        if (c === 34) {
          r.eat();
          return r.parseStr();
        }
        throw r.peekInvalidType(expecting);
      });
    },
    fromContent(c) {
      if (c.kind === "str") return c.value;
      throw invalidType(contentUnexpected(c), expecting);
    },
  };
}

export const deString: De<string> = stringDe("a string");
export const dePath: De<string> = stringDe("path string");

/** Option<T>: null is None; a missing field is None too. */
export function deOption<T>(inner: De<T>): De<T | null> {
  return {
    expecting: inner.expecting,
    read(r) {
      if (r.ws() === 110) {
        r.eat();
        r.parseIdent("ull");
        return null;
      }
      return inner.read(r);
    },
    fromContent(c) {
      return c.kind === "unit" ? null : inner.fromContent(c);
    },
    missing: () => null,
  };
}

/** A unit-only enum with serde's kebab-case names. */
export function deEnum<T extends string>(variants: readonly T[]): De<T> {
  const check = (s: string): T => {
    if ((variants as readonly string[]).includes(s)) return s as T;
    throw unknownVariant(s, variants);
  };
  return {
    expecting: "variant identifier",
    read(r) {
      const c = r.ws();
      if (c === 34) {
        return positioned(r, () => {
          r.eat();
          return check(r.parseStr());
        });
      }
      if (c === 123) {
        r.eat();
        const k = r.ws();
        if (k !== 34) throw k === 125 ? r.peekError(EXPECTED_VALUE) : k < 0 ? r.peekError(EOF_OBJECT) : r.peekError(KEY_STRING);
        const value = positioned(r, () => check(r.key()));
        r.parseObjectColon();
        const u = r.ws();
        if (u < 0) throw r.peekError(EOF_VALUE);
        positioned(r, () => {
          if (u !== 110) throw r.peekInvalidType("unit");
          r.eat();
          r.parseIdent("ull");
        });
        const e = r.ws();
        if (e === 125) {
          r.eat();
          return value;
        }
        throw e < 0 ? r.error(EOF_OBJECT) : r.error(EXPECTED_VALUE);
      }
      throw c < 0 ? r.peekError(EOF_VALUE) : r.peekError(EXPECTED_VALUE);
    },
    fromContent(c) {
      if (c.kind === "str") return check(c.value);
      if (c.kind === "map" && c.value.length === 1 && c.value[0][0].kind === "str" && c.value[0][1].kind === "unit") return check(c.value[0][0].value);
      throw invalidType(contentUnexpected(c), "string or map");
    },
  };
}

/** deserialize_seq around a visitor that reads elements; end_seq runs even when it fails. */
function readSeq<T>(r: JsonReader, expecting: string, visit: (next: () => boolean) => T): T {
  const c = r.ws();
  if (c < 0) throw r.peekError(EOF_VALUE);
  return positioned(r, () => {
    if (c !== 91) throw r.peekInvalidType(expecting);
    r.eat();
    let first = true;
    const next = () => {
      const more = r.hasNextElement(first);
      first = false;
      return more;
    };
    let value: T;
    try {
      value = visit(next);
    } catch (err) {
      swallow(() => r.endSeq());
      throw err;
    }
    r.endSeq();
    return value;
  });
}

/** Vec<T>. */
export function deVec<T>(inner: De<T>): De<T[]> {
  return {
    expecting: "a sequence",
    read(r) {
      return readSeq(r, "a sequence", (next) => {
        const out: T[] = [];
        while (next()) out.push(inner.read(r));
        return out;
      });
    },
    fromContent(c) {
      if (c.kind !== "seq") throw invalidType(contentUnexpected(c), "a sequence");
      return c.value.map((x) => inner.fromContent(x));
    },
  };
}

/** [T; 2]. */
export function deArray2<T>(inner: De<T>): De<[T, T]> {
  const expecting = "an array of length 2";
  return {
    expecting,
    read(r) {
      return readSeq(r, expecting, (next): [T, T] => {
        if (!next()) throw invalidLength(0, expecting);
        const a = inner.read(r);
        if (!next()) throw invalidLength(1, expecting);
        return [a, inner.read(r)];
      });
    },
    fromContent(c) {
      if (c.kind !== "seq") throw invalidType(contentUnexpected(c), expecting);
      if (c.value.length !== 2) throw invalidLength(c.value.length, expecting);
      return [inner.fromContent(c.value[0]), inner.fromContent(c.value[1])];
    },
  };
}

/** One struct field: its deserializer and, for #[serde(default)] fields, the default. */
export interface Field {
  de: De<unknown>;
  default?: () => unknown;
}

export interface StructOptions {
  /** #[serde(default)] on the struct: missing fields come from this value. */
  defaults?: () => Record<string, unknown>;
  /** A #[serde(flatten)] field: unknown keys are buffered and handed to it after the map. */
  flatten?: { name: string; from: (entries: [Content, Content][]) => Record<string, unknown> };
}

/** A derived struct (deserialize_struct, or deserialize_map when it has a flattened field). */
export function deStruct(name: string, fields: Record<string, Field>, options: StructOptions = {}): De<Record<string, unknown>> {
  const expecting = "struct " + name;
  const names = Object.keys(fields);
  const finish = (got: Map<string, unknown>, extra: [Content, Content][]): Record<string, unknown> => {
    const defaults = options.defaults?.();
    const out: Record<string, unknown> = {};
    for (const n of names) {
      if (got.has(n)) out[n] = got.get(n);
      else if (fields[n].default) out[n] = fields[n].default!();
      else if (defaults) out[n] = defaults[n];
      else if (fields[n].de.missing) out[n] = fields[n].de.missing!();
      else throw missingField(n);
    }
    if (options.flatten) Object.assign(out, options.flatten.from(extra));
    return out;
  };
  const visitSeq = (r: JsonReader, next: () => boolean) => {
    const got = new Map<string, unknown>();
    for (let i = 0; i < names.length; i++) {
      if (!next()) {
        if (fields[names[i]].default || options.defaults) continue;
        throw invalidLength(i, `struct ${name} with ${names.length} elements`);
      }
      got.set(names[i], fields[names[i]].de.read(r));
    }
    return finish(got, []);
  };
  return {
    expecting,
    read(r) {
      const c = r.ws();
      if (c < 0) throw r.peekError(EOF_VALUE);
      return positioned(r, () => {
        if (c === 91 && !options.flatten) {
          r.eat();
          let first = true;
          let value: Record<string, unknown>;
          try {
            value = visitSeq(r, () => {
              const more = r.hasNextElement(first);
              first = false;
              return more;
            });
          } catch (err) {
            swallow(() => r.endSeq());
            throw err;
          }
          r.endSeq();
          return value;
        }
        if (c !== 123) throw r.peekInvalidType(expecting);
        r.eat();
        const got = new Map<string, unknown>();
        const extra: [Content, Content][] = [];
        let value: Record<string, unknown>;
        try {
          for (let first = true; r.hasNextKey(first); first = false) {
            const key = r.key();
            const field = fields[key];
            if (field) {
              if (got.has(key)) throw duplicateField(key);
              r.parseObjectColon();
              got.set(key, field.de.read(r));
            } else {
              r.parseObjectColon();
              if (options.flatten) extra.push([{ kind: "str", value: key }, readContent(r)]);
              else r.ignoreValue();
            }
          }
          value = finish(got, extra);
        } catch (err) {
          swallow(() => r.endMap());
          throw err;
        }
        r.endMap();
        return value;
      });
    },
    fromContent(c) {
      if (c.kind === "map") {
        const got = new Map<string, unknown>();
        const extra: [Content, Content][] = [];
        for (const [k, v] of c.value) {
          const key = k.kind === "str" ? k.value : "";
          const field = fields[key];
          if (field) {
            if (got.has(key)) throw duplicateField(key);
            got.set(key, field.de.fromContent(v));
          } else if (options.flatten) {
            extra.push([k, v]);
          }
        }
        return finish(got, extra);
      }
      if (c.kind === "seq" && !options.flatten) {
        const got = new Map<string, unknown>();
        for (let i = 0; i < names.length; i++) {
          if (i >= c.value.length) {
            if (fields[names[i]].default || options.defaults) continue;
            throw invalidLength(i, `struct ${name} with ${names.length} elements`);
          }
          got.set(names[i], fields[names[i]].de.fromContent(c.value[i]));
        }
        return finish(got, []);
      }
      throw invalidType(contentUnexpected(c), expecting);
    },
  };
}

/** Fields of a #[serde(flatten)] #[serde(default)] struct, taken from buffered entries. */
export function flatFields(fields: Record<string, De<unknown>>, defaults: Record<string, unknown>): (entries: [Content, Content][]) => Record<string, unknown> {
  return (entries) => {
    const out: Record<string, unknown> = { ...defaults };
    const seen = new Set<string>();
    for (const [k, v] of entries) {
      if (k.kind !== "str" || !(k.value in fields)) continue;
      if (seen.has(k.value)) throw duplicateField(k.value);
      seen.add(k.value);
      out[k.value] = fields[k.value].fromContent(v);
    }
    return out;
  };
}

/**
 * An adjacently tagged enum (`#[serde(tag = "...", content = "...")]`) whose variants are all
 * newtypes: `{ tag: variant, content: value }` in either order, extra keys ignored.
 */
export function deAdjacent(name: string, tag: string, content: string, variants: Record<string, De<unknown>>): De<{ mode: string; value: unknown }> {
  const expecting = "adjacently tagged enum " + name;
  const ids = Object.keys(variants);
  const tagDe = deEnum(ids);
  return {
    expecting,
    read(r) {
      const c = r.ws();
      if (c < 0) throw r.peekError(EOF_VALUE);
      return positioned(r, () => {
        if (c === 91) {
          r.eat();
          let first = true;
          const next = () => {
            const more = r.hasNextElement(first);
            first = false;
            return more;
          };
          let value: { mode: string; value: unknown };
          try {
            if (!next()) throw invalidLength(0, expecting);
            const mode = tagDe.read(r);
            if (!next()) throw invalidLength(1, expecting);
            value = { mode, value: variants[mode].read(r) };
          } catch (err) {
            swallow(() => r.endSeq());
            throw err;
          }
          r.endSeq();
          return value;
        }
        if (c !== 123) throw r.peekInvalidType(expecting);
        r.eat();
        let value: { mode: string; value: unknown };
        try {
          let first = true;
          const nextKey = (): string | null => {
            while (r.hasNextKey(first)) {
              first = false;
              const key = r.key();
              if (key === tag || key === content) return key;
              r.parseObjectColon();
              r.ignoreValue();
            }
            return null;
          };
          let mode: string | null = null;
          let buffered: Content | null = null;
          let result: unknown;
          let haveResult = false;
          for (let key = nextKey(); key !== null; key = nextKey()) {
            if (key === tag) {
              if (mode !== null) throw duplicateField(tag);
              r.parseObjectColon();
              mode = tagDe.read(r);
              if (buffered) {
                result = variants[mode].fromContent(buffered);
                haveResult = true;
              }
            } else {
              if (haveResult || buffered) throw duplicateField(content);
              r.parseObjectColon();
              if (mode !== null) {
                result = variants[mode].read(r);
                haveResult = true;
              } else {
                buffered = readContent(r);
              }
            }
          }
          if (mode === null) throw missingField(tag);
          if (!haveResult) throw missingField(content);
          value = { mode, value: result };
        } catch (err) {
          swallow(() => r.endMap());
          throw err;
        }
        r.endMap();
        return value;
      });
    },
    fromContent(c) {
      if (c.kind !== "map") throw invalidType(contentUnexpected(c), expecting);
      const t = c.value.find(([k]) => k.kind === "str" && k.value === tag);
      const v = c.value.find(([k]) => k.kind === "str" && k.value === content);
      if (!t) throw missingField(tag);
      const mode = tagDe.fromContent(t[1]);
      if (!v) throw missingField(content);
      return { mode, value: variants[mode].fromContent(v[1]) };
    },
  };
}

/** serde_json::from_str::<T>: the value, then only whitespace. */
export function fromJson<T>(text: string | Uint8Array, de: De<T>): T {
  const r = new JsonReader(text);
  const value = de.read(r);
  r.end();
  return value;
}

// ---- writing ----

/** How a number field prints: f32/f64 floats (zmij) or integers. */
export type NumberKind = "f32" | "f64" | "int";

/**
 * serde_json's `to_string_pretty` (indent "  ") or `to_string` of a plain value whose object keys
 * are already in the struct's field order. `floats` names the keys whose numbers are f32 or f64;
 * every other number prints as an integer.
 */
export function toJson(value: unknown, floats: Readonly<Record<string, NumberKind>> = {}, pretty = true): string {
  const out: string[] = [];
  const write = (v: unknown, kind: NumberKind, indent: string): void => {
    if (v === null || v === undefined) {
      out.push("null");
    } else if (typeof v === "number") {
      out.push(kind === "f32" ? jsonF32(v) : kind === "f64" ? jsonF64(v) : Number.isFinite(v) ? String(v) : "null");
    } else if (typeof v === "bigint") {
      out.push(v.toString());
    } else if (typeof v === "boolean") {
      out.push(v ? "true" : "false");
    } else if (typeof v === "string") {
      out.push(JSON.stringify(v));
    } else if (Array.isArray(v)) {
      if (!v.length) {
        out.push("[]");
        return;
      }
      const inner = indent + "  ";
      out.push(pretty ? "[\n" : "[");
      v.forEach((item, i) => {
        if (pretty) out.push(inner);
        write(item, kind, inner);
        if (i < v.length - 1) out.push(",");
        if (pretty) out.push("\n");
      });
      out.push(pretty ? indent + "]" : "]");
    } else {
      const entries = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined);
      if (!entries.length) {
        out.push("{}");
        return;
      }
      const inner = indent + "  ";
      out.push(pretty ? "{\n" : "{");
      entries.forEach(([k, x], i) => {
        if (pretty) out.push(inner);
        out.push(JSON.stringify(k), pretty ? ": " : ":");
        write(x, floats[k] ?? "int", inner);
        if (i < entries.length - 1) out.push(",");
        if (pretty) out.push("\n");
      });
      out.push(pretty ? indent + "}" : "}");
    }
  };
  write(value, "int", "");
  return out.join("");
}
