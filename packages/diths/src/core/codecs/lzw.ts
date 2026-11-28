/**
 * GIF LZW, both directions.
 *
 * `lzwCompress` is dith's own encoder (crates/dith-core/src/gif_lzw.rs), byte for byte: it keeps a
 * full code table (a deferred clear) while that still beats starting over, and where a pixel may
 * be stored either as its color or as the transparent index it picks whichever continues the
 * longer table match.
 *
 * `LzwDecoder` is weezl 0.1.12's LSB decoder as the gif 0.14.2 crate drives it. Bursts, bit-buffer
 * refills and the tail buffer are ported as written, because they decide how much input a call
 * pulls, and the gif crate skips the rest of a sub-block when a call reports no progress: matching
 * them is what makes malformed streams fail (or decode) exactly as the image crate does.
 */

const MAX_CODES = 4096;
const MAX_WIDTH = 12;
const DENSE_MAX_CODE_SIZE = 5;
const HASH_BITS = 14;
const HASH_SHIFT = 32 - HASH_BITS;
const HASH_MASK = (1 << HASH_BITS) - 1;
const EMPTY = -1;
const BEAM = 8;
const KEEP_BIAS = 1075;
/** Successors weezl's encoder keeps in a short list before switching a code to a full table. */
const WEEZL_SHORT = 16;

/** Palette indices of one frame in row order, ready for `lzwCompress` (Rust's `Indices`). */
export interface GifIndices {
  pixels: Uint8Array;
  /**
   * Empty, or one flag per pixel: nonzero where the pixel may also be written as `transparent`
   * because the canvas already shows its color.
   */
  optional: Uint8Array;
  transparent: number;
}

/** A compressed image: the minimum code size and the packed code stream (without sub-blocks). */
export interface GifLzw {
  minCodeSize: number;
  lzw: Uint8Array;
}

/** A growable list of codes (Rust's `Vec<u16>`). */
class CodeList {
  data: Uint16Array = new Uint16Array(4096);
  length = 0;

  push(code: number): void {
    if (this.length === this.data.length) {
      const grown = new Uint16Array(this.data.length * 2);
      grown.set(this.data);
      this.data = grown;
    }
    this.data[this.length++] = code;
  }
}

/** The LZW code table with its code widths and pending entry (Rust's `Table` and `Widths`). */
class Table {
  readonly minCodeSize: number;
  readonly dense: boolean;
  /** Dense alphabets: the child code at `prefix << minCodeSize | index`, 0 when absent. */
  readonly children: Uint16Array;
  /** Larger alphabets: open-addressing slots holding `key << 12 | code` (as a signed word), or EMPTY. */
  readonly slots: Int32Array;
  /** Code the next table entry will get; MAX_CODES once full. */
  next: number;
  width: number;
  /** The entry the last written code creates, as (prefix, entry); -1 when none. */
  pendingPrefix = -1;
  pendingEntry = 0;

  constructor(minCodeSize: number) {
    this.minCodeSize = minCodeSize;
    this.dense = minCodeSize <= DENSE_MAX_CODE_SIZE;
    this.children = new Uint16Array(this.dense ? MAX_CODES << minCodeSize : 0);
    this.slots = new Int32Array(this.dense ? 0 : 1 << HASH_BITS).fill(EMPTY);
    this.next = (1 << minCodeSize) + 2;
    this.width = minCodeSize + 1;
  }

  reset(): void {
    this.children.fill(0);
    this.slots.fill(EMPTY);
    this.next = (1 << this.minCodeSize) + 2;
    this.width = this.minCodeSize + 1;
    this.pendingPrefix = -1;
  }

  /** Width to write the next code with; also accounts for the table entry that code creates. */
  step(): number {
    const width = this.width;
    if (this.next < MAX_CODES) {
      if (this.next >= 1 << this.width) this.width++;
      this.next++;
    }
    return width;
  }

  get(prefix: number, index: number): number {
    if (this.dense) {
      const child = this.children[(prefix << this.minCodeSize) | index];
      return child === 0 ? -1 : child;
    }
    const key = (prefix << 8) | index;
    const slots = this.slots;
    let i = Math.imul(key, 0x9e3779b1) >>> HASH_SHIFT;
    for (;;) {
      const slot = slots[i];
      if (slot === EMPTY) return -1;
      if (slot >>> 12 === key) return slot & 0xfff;
      i = (i + 1) & HASH_MASK;
    }
  }

  insert(prefix: number, index: number, code: number): void {
    if (this.dense) {
      this.children[(prefix << this.minCodeSize) | index] = code;
      return;
    }
    const key = (prefix << 8) | index;
    const slots = this.slots;
    let i = Math.imul(key, 0x9e3779b1) >>> HASH_SHIFT;
    while (slots[i] !== EMPTY) i = (i + 1) & HASH_MASK;
    slots[i] = (key << 12) | code;
  }

  resolvePending(first: number): void {
    if (this.pendingPrefix < 0) return;
    this.insert(this.pendingPrefix, first, this.pendingEntry);
    this.pendingPrefix = -1;
  }
}

/** Packs codes LSB first, tracking widths the way a decoder grows its table. */
class BitWriter {
  bytes: Uint8Array;
  length = 0;
  acc = 0;
  bits = 0;
  readonly minCodeSize: number;
  next: number;
  width: number;

  constructor(capacity: number, minCodeSize: number) {
    this.bytes = new Uint8Array(capacity);
    this.minCodeSize = minCodeSize;
    this.next = (1 << minCodeSize) + 2;
    this.width = minCodeSize + 1;
  }

  push(code: number, width: number): void {
    this.acc |= code << this.bits;
    this.bits += width;
    while (this.bits >= 8) {
      if (this.length === this.bytes.length) {
        const grown = new Uint8Array(this.bytes.length * 2 + 16);
        grown.set(this.bytes);
        this.bytes = grown;
      }
      this.bytes[this.length++] = this.acc & 0xff;
      this.acc >>>= 8;
      this.bits -= 8;
    }
  }

  clear(clear: number): void {
    this.push(clear, this.width);
    this.next = (1 << this.minCodeSize) + 2;
    this.width = this.minCodeSize + 1;
  }

  codes(list: CodeList): void {
    const data = list.data;
    for (let i = 0; i < list.length; i++) {
      const width = this.width;
      if (this.next < MAX_CODES) {
        if (this.next >= 1 << this.width) this.width++;
        this.next++;
      }
      this.push(data[i], width);
    }
  }

  finish(): Uint8Array {
    if (this.bits > 0) this.push(0, 8 - this.bits);
    return this.bytes.slice(0, this.length);
  }
}

/** The parse state of one `lzwCompress` call (Rust's `Indices` methods). */
class Parser {
  readonly pixels: Uint8Array;
  readonly optional: Uint8Array;
  readonly transparent: number;
  readonly n: number;
  /** Length of the last match. */
  len = 0;
  /** Bits of the codes the last `parse` produced. */
  bits = 0;
  aliveCode: Int32Array = new Int32Array(BEAM);
  aliveFirst: Int32Array = new Int32Array(BEAM);
  longerCode: Int32Array = new Int32Array(BEAM);
  longerFirst: Int32Array = new Int32Array(BEAM);

  constructor(indices: GifIndices) {
    this.pixels = indices.pixels;
    this.optional = indices.optional;
    this.transparent = indices.transparent;
    this.n = indices.pixels.length;
  }

  /** Turn pixels from `pos` on into codes until `stop` is reached or a growing table fills. */
  parse(table: Table, pos: number, stop: number, codes: CodeList): number {
    const optional = this.optional.length !== 0;
    let bits = 0;
    while (pos < stop) {
      const code = optional ? this.longestOptionalMatch(table, pos) : this.longestMatch(table, pos);
      pos += this.len;
      codes.push(code);
      if (table.next === MAX_CODES) {
        bits += MAX_WIDTH;
        continue;
      }
      const entry = table.next;
      bits += table.step();
      table.pendingPrefix = code;
      table.pendingEntry = entry;
      if (table.next === MAX_CODES) break;
    }
    this.bits = bits;
    return pos;
  }

  longestMatch(table: Table, pos: number): number {
    const pixels = this.pixels;
    const n = this.n;
    const first = pixels[pos];
    table.resolvePending(first);
    let code = first;
    let i = pos + 1;
    if (table.dense) {
      const children = table.children;
      const shift = table.minCodeSize;
      while (i < n) {
        const child = children[(code << shift) | pixels[i]];
        if (child === 0) break;
        code = child;
        i++;
      }
    } else {
      const slots = table.slots;
      while (i < n) {
        const key = (code << 8) | pixels[i];
        let at = Math.imul(key, 0x9e3779b1) >>> HASH_SHIFT;
        let slot: number;
        while ((slot = slots[at]) !== EMPTY && slot >>> 12 !== key) at = (at + 1) & HASH_MASK;
        if (slot === EMPTY) break;
        code = slot & 0xfff;
        i++;
      }
    }
    this.len = i - pos;
    return code;
  }

  /**
   * Longest table match when some pixels have two allowed values. Every candidate is a table
   * entry, so up to BEAM of them are followed side by side until none can grow.
   */
  longestOptionalMatch(table: Table, pos: number): number {
    const pixels = this.pixels;
    const optional = this.optional;
    const transparent = this.transparent;
    const n = this.n;
    const pendingPrefix = table.pendingPrefix;
    const pendingEntry = table.pendingEntry;
    let alive = this.aliveCode;
    let aliveFirst = this.aliveFirst;
    let longer = this.longerCode;
    let longerFirst = this.longerFirst;
    alive[0] = pixels[pos];
    aliveFirst[0] = pixels[pos];
    let aliveLen = 1;
    if (optional[pos] !== 0) {
      alive[1] = transparent;
      aliveFirst[1] = transparent;
      aliveLen = 2;
    }
    let len = 1;
    while (pos + len < n) {
      const i = pos + len;
      const color = pixels[i];
      const count = optional[i] !== 0 ? 2 : 1;
      let longerLen = 0;
      alive: for (let a = 0; a < aliveLen; a++) {
        const code = alive[a];
        const first = aliveFirst[a];
        for (let k = 0; k < count; k++) {
          const index = k === 0 ? color : transparent;
          let next = table.get(code, index);
          if (next < 0 && pendingPrefix === code && index === first) next = pendingEntry;
          if (next >= 0) {
            longer[longerLen] = next;
            longerFirst[longerLen] = first;
            longerLen++;
            if (longerLen === BEAM) break alive;
          }
        }
      }
      if (longerLen === 0) break;
      const swapCode = alive;
      const swapFirst = aliveFirst;
      alive = longer;
      aliveFirst = longerFirst;
      longer = swapCode;
      longerFirst = swapFirst;
      aliveLen = longerLen;
      len++;
    }
    this.aliveCode = alive;
    this.aliveFirst = aliveFirst;
    this.longerCode = longer;
    this.longerFirst = longerFirst;
    table.resolvePending(aliveFirst[0]);
    this.len = len;
    return alive[0];
  }
}

/** `fresh <= kept` for the u64 costs `(freshBits + 12) * keptSpan * 1024` and `keptBits * freshSpan * KEEP_BIAS`. */
function freshWins(freshBits: number, keptSpan: number, keptBits: number, freshSpan: number): boolean {
  const fresh = (freshBits + MAX_WIDTH) * keptSpan * 1024;
  const kept = keptBits * freshSpan * KEEP_BIAS;
  if (fresh <= Number.MAX_SAFE_INTEGER && kept <= Number.MAX_SAFE_INTEGER) return fresh <= kept;
  return BigInt(freshBits + MAX_WIDTH) * BigInt(keptSpan) * BigInt(1024) <= BigInt(keptBits) * BigInt(freshSpan) * BigInt(KEEP_BIAS);
}

/** LZW-compress `indices` (gif_lzw.rs `compress`): the minimum code size and the packed code stream. */
export function lzwCompress(indices: GifIndices): GifLzw {
  const pixels = indices.pixels;
  const n = pixels.length;
  let maxIndex = 0;
  for (let i = 0; i < n; i++) if (pixels[i] > maxIndex) maxIndex = pixels[i];
  if (indices.optional.length !== 0 && indices.transparent > maxIndex) maxIndex = indices.transparent;
  const minCodeSize = Math.max(32 - Math.clz32(maxIndex), 2);
  const clear = 1 << minCodeSize;

  const parser = new Parser(indices);
  const out = new BitWriter(((n / 4) | 0) + 16, minCodeSize);
  let table = new Table(minCodeSize);
  let fresh = new Table(minCodeSize);
  const codes = new CodeList();
  const freshCodes = new CodeList();

  out.clear(clear);
  let pos = parser.parse(table, 0, n, codes);
  out.codes(codes);
  while (pos < n) {
    fresh.reset();
    freshCodes.length = 0;
    const freshEnd = parser.parse(fresh, pos, n, freshCodes);
    const freshBits = parser.bits;
    codes.length = 0;
    const keptEnd = parser.parse(table, pos, freshEnd, codes);
    const keptBits = parser.bits;
    if (freshWins(freshBits, keptEnd - pos, keptBits, freshEnd - pos)) {
      out.clear(clear);
      out.codes(freshCodes);
      const swap = table;
      table = fresh;
      fresh = swap;
      pos = freshEnd;
    } else {
      out.codes(codes);
      pos = keptEnd;
    }
  }
  out.push(clear + 1, out.width);
  return { minCodeSize, lzw: out.finish() };
}

/**
 * weezl 0.1.12's LSB encoder as the gif crate calls it (`encode_all`): a clear code first, a clear
 * and a fresh table whenever the table passes 4096 entries, the last code, the end code, and
 * padding to a byte. Every byte of `data` must be below `1 << minSize`.
 *
 * weezl keeps the first 16 successors of a code in a short list and moves them to a full table
 * when a 17th arrives, without the 17th: that string gets a code but is never matched. The
 * dictionary here drops it the same way.
 */
export function weezlCompress(data: Uint8Array, minSize: number): Uint8Array {
  const clear = 1 << minSize;
  const table = new Table(minSize);
  const successors = new Uint16Array(MAX_CODES);
  const out = new BitWriter(((data.length / 2) | 0) + 16, minSize);
  let size = minSize + 1;
  let next = clear + 2;
  out.push(clear, size);
  let current = -1;
  for (let i = 0; i < data.length; i++) {
    const byte = data[i];
    if (current < 0) {
      current = byte;
      continue;
    }
    const known = table.get(current, byte);
    if (known >= 0) {
      current = known;
      continue;
    }
    if (++successors[current] !== WEEZL_SHORT + 1 && next < MAX_CODES) table.insert(current, byte, next);
    next++;
    out.push(current, size);
    if (next > 1 << size && size < MAX_WIDTH) size++;
    if (next > MAX_CODES) {
      out.push(clear, size);
      table.reset();
      successors.fill(0);
      next = clear + 2;
      size = minSize + 1;
    }
    current = byte;
  }
  if (current >= 0) {
    out.push(current, size);
    if (next > (1 << size) - 1 && size < MAX_WIDTH) size++;
  }
  out.push(clear + 1, size);
  return out.finish();
}

/** What `LzwDecoder.advance` reports (weezl's `LzwStatus`); an invalid code throws instead. */
export const LZW_OK = 0;
export const LZW_DONE = 1;
export const LZW_NO_PROGRESS = 2;

const BURST = 6;
const MAX_CODESIZE = 12;

/** Thrown for weezl's `LzwError::InvalidCode`. */
export class LzwInvalidCode extends Error {
  constructor() {
    super("invalid code in LZW stream");
  }
}

/**
 * weezl's `DecodeState<LsbBuffer>` for GIF (no TIFF size switch, no yield on a full buffer). The
 * 64-bit bit buffer is kept as the bytes it pulled (`stream`) and a read position, which holds the
 * same bits.
 */
export class LzwDecoder {
  minSize = 2;
  clearCode = 4;
  endCode = 5;
  nextCode = 6;
  hasEnded = false;
  codeSize = 3;
  codeMask = 7;

  readonly prev: Uint16Array = new Uint16Array(MAX_CODES);
  readonly byte: Uint8Array = new Uint8Array(MAX_CODES);
  readonly first: Uint8Array = new Uint8Array(MAX_CODES);
  readonly depth: Uint16Array = new Uint16Array(MAX_CODES);
  tableLen = 0;

  /** The tail buffer holding a decoded word that did not fit the output. */
  readonly buf: Uint8Array = new Uint8Array(MAX_CODES + 1);
  readMark = 0;
  writeMark = 0;

  /** The derivation base carried between calls (`last`). */
  hasLast = false;
  lastCode = 0;
  lastFirst = 0;

  /** Every byte pulled into the bit buffer, in order; bits before `bitPos` are consumed. */
  stream: Uint8Array = new Uint8Array(1 << 16);
  pulled = 0;
  bitPos = 0;

  /** Counts of the last `advance`. */
  consumedIn = 0;
  consumedOut = 0;

  readonly burst: Int32Array = new Int32Array(BURST);
  readonly burstLen: Int32Array = new Int32Array(BURST);
  readonly burstByte: Uint8Array = new Uint8Array(BURST);
  readonly target: Int32Array = new Int32Array(BURST);

  /** A fresh decoder for `minSize` (LzwReader::reset). */
  reset(minSize: number): void {
    this.minSize = minSize;
    this.clearCode = 1 << minSize;
    this.endCode = (1 << minSize) + 1;
    this.hasEnded = false;
    this.readMark = 0;
    this.writeMark = 0;
    this.hasLast = false;
    this.pulled = 0;
    this.bitPos = 0;
    const literals = 1 << minSize;
    for (let i = 0; i < literals; i++) {
      this.prev[i] = 0;
      this.byte[i] = i & 0xff;
      this.first[i] = i & 0xff;
      this.depth[i] = 1;
    }
    for (let i = literals; i < literals + 2; i++) {
      this.prev[i] = 0;
      this.byte[i] = 0;
      this.first[i] = 0;
      this.depth[i] = 0;
    }
    this.resetTables();
  }

  /** init_tables / reset_tables: the static entries only, and the starting code size. */
  resetTables(): void {
    this.codeSize = this.minSize + 1;
    this.codeMask = (1 << this.codeSize) - 1;
    this.nextCode = (1 << this.minSize) + 2;
    this.tableLen = this.nextCode;
  }

  private refill(src: Uint8Array, inEnd: number, inPos: number): number {
    const bits = this.pulled * 8 - this.bitPos;
    const wish = (64 - bits) >> 3;
    const avail = inEnd - inPos;
    const take = wish <= avail ? wish : avail;
    if (take === 0) return inPos;
    if (this.pulled + take + 4 > this.stream.length) {
      const grown = new Uint8Array(this.stream.length * 2 + take + 8);
      grown.set(this.stream.subarray(0, this.pulled));
      this.stream = grown;
    }
    const stream = this.stream;
    for (let k = 0; k < take; k++) stream[this.pulled + k] = src[inPos + k];
    this.pulled += take;
    return inPos + take;
  }

  private codeAt(q: number): number {
    const s = this.stream;
    const i = q >>> 3;
    return ((s[i] | (s[i + 1] << 8) | (s[i + 2] << 16)) >>> (q & 7)) & this.codeMask;
  }

  private reconstruct(code: number, out: Uint8Array, start: number, len: number): number {
    const prev = this.prev;
    const byte = this.byte;
    let c = code;
    for (let i = start + len - 1; i >= start; i--) {
      out[i] = byte[c];
      const p = prev[c];
      c = p < code ? p : code;
    }
    return this.first[code];
  }

  private fillReconstruct(code: number): number {
    const depth = this.depth[code];
    this.readMark = 0;
    const first = this.reconstruct(code, this.buf, 0, depth);
    this.writeMark = depth;
    return first;
  }

  /**
   * Decode codes from `src[inPos, inEnd)` into `out[outPos, outEnd)` (weezl `advance`). Returns
   * the status and sets `consumedIn`/`consumedOut`; throws `LzwInvalidCode`.
   */
  advance(src: Uint8Array, inPos: number, inEnd: number, out: Uint8Array, outPos: number, outEnd: number): number {
    if (this.hasEnded) {
      this.consumedIn = 0;
      this.consumedOut = 0;
      return LZW_DONE;
    }
    const inStart = inPos;
    const outStart = outPos;
    let hasLink = false;
    let linkCode = 0;
    let linkFirst = 0;
    let status = LZW_OK;

    if (!this.hasLast) {
      let code = -1;
      if (this.pulled * 8 - this.bitPos < this.codeSize) inPos = this.refill(src, inEnd, inPos);
      if (this.pulled * 8 - this.bitPos >= this.codeSize) {
        code = this.codeAt(this.bitPos);
        this.bitPos += this.codeSize;
      }
      if (code < 0) status = LZW_NO_PROGRESS;
      else if (code >= this.nextCode) throw new LzwInvalidCode();
      else if (code === this.clearCode) this.resetTables();
      else if (code === this.endCode) {
        this.hasEnded = true;
        status = LZW_DONE;
      } else {
        this.fillReconstruct(code);
        hasLink = true;
        linkCode = code;
        linkFirst = this.first[code];
      }
    } else {
      hasLink = true;
      linkCode = this.lastCode;
      linkFirst = this.lastFirst;
    }

    let haveYetToDecode = false;
    if (hasLink) {
      const remain = this.writeMark - this.readMark;
      const space = outEnd - outPos;
      if (remain > space) {
        if (space === 0) status = LZW_NO_PROGRESS;
        else {
          out.set(this.buf.subarray(this.readMark, this.readMark + space), outPos);
          this.readMark += space;
          outPos = outEnd;
        }
      } else if (remain === 0) {
        status = LZW_NO_PROGRESS;
        haveYetToDecode = true;
      } else {
        out.set(this.buf.subarray(this.readMark, this.writeMark), outPos);
        this.readMark += remain;
        outPos += remain;
        haveYetToDecode = false;
      }
    }

    let hasLastDec = false;
    let lastDecStart = 0;
    let lastDecLen = 0;

    if (this.readMark === this.writeMark) {
      const burst = this.burst;
      const burstLen = this.burstLen;
      const burstByte = this.burstByte;
      const target = this.target;
      const depth = this.depth;
      for (;;) {
        if (!hasLink) break;
        hasLink = false;
        let derivCode = linkCode;
        let derivFirst = linkFirst;

        inPos = this.refill(src, inEnd, inPos);
        const size = this.codeSize;
        const base = this.bitPos;
        const cnt = Math.min(BURST, ((this.pulled * 8 - base) / size) | 0);
        if (cnt === 0) {
          if (haveYetToDecode) status = LZW_NO_PROGRESS;
          hasLink = true;
          break;
        }

        let burstSize = 0;
        const leftBeforeSwitch = this.codeMask > this.nextCode ? this.codeMask - this.nextCode : 0;
        for (let k = 0; k < cnt; k++) {
          if (burstSize > 0) {
            target[burstSize - 1] = outPos;
            outPos += burstLen[burstSize - 1];
          }
          burstSize++;
          if (burstSize > leftBeforeSwitch) break;
          const readCode = (burst[k] = this.codeAt(base + k * size));
          if (readCode === this.clearCode || readCode === this.endCode || readCode >= this.nextCode) break;
          const len = depth[readCode];
          if (outEnd - outPos < len) break;
          burstLen[burstSize - 1] = len;
        }
        const newCode = this.codeAt(base + (burstSize - 1) * size);
        this.bitPos += size * burstSize;
        haveYetToDecode = false;

        const bursts = burstSize - 1;
        if (this.tableLen < MAX_CODES) this.nextCode += bursts;
        for (let k = 0; k < bursts; k++) burstByte[k] = this.reconstruct(burst[k], out, target[k], burstLen[k]);
        for (let k = 0; k < bursts; k++) {
          const t = this.tableLen++;
          this.prev[t] = derivCode;
          this.byte[t] = burstByte[k];
          this.first[t] = derivFirst;
          depth[t] = depth[derivCode] + 1;
          derivCode = burst[k];
          derivFirst = burstByte[k];
        }

        if (newCode === this.clearCode) {
          this.resetTables();
          hasLastDec = false;
          break;
        }
        if (newCode === this.endCode) {
          this.hasEnded = true;
          status = LZW_DONE;
          hasLastDec = false;
          break;
        }
        if (newCode > this.nextCode) throw new LzwInvalidCode();

        const haveNext = newCode === this.nextCode;
        const requiredLen = haveNext ? depth[derivCode] + 1 : depth[newCode];
        if (haveNext && bursts > 0) {
          hasLastDec = true;
          lastDecStart = target[bursts - 1];
          lastDecLen = burstLen[bursts - 1];
        }

        let cha: number;
        const isInBuffer = requiredLen > outEnd - outPos;
        if (isInBuffer) {
          if (haveNext) {
            if (hasLastDec) {
              this.buf.set(out.subarray(lastDecStart, lastDecStart + lastDecLen), 0);
              this.writeMark = lastDecLen;
              this.readMark = lastDecLen;
              hasLastDec = false;
            }
            const b = this.buf[0];
            this.buf[this.writeMark++] = b;
            this.readMark = 0;
            cha = b;
          } else {
            hasLastDec = false;
            cha = this.fillReconstruct(newCode);
          }
        } else {
          const t = outPos;
          outPos += requiredLen;
          if (haveNext) {
            let srcLen: number;
            if (hasLastDec) {
              srcLen = lastDecLen;
              cha = srcLen > 0 ? out[lastDecStart] : 0;
              out.copyWithin(t, lastDecStart, lastDecStart + srcLen);
            } else {
              srcLen = this.writeMark;
              cha = srcLen > 0 ? this.buf[0] : 0;
              out.set(this.buf.subarray(0, srcLen), t);
            }
            out[t + srcLen] = cha;
          } else {
            cha = this.reconstruct(newCode, out, t, requiredLen);
          }
          hasLastDec = true;
          lastDecStart = t;
          lastDecLen = requiredLen;
        }

        if (this.tableLen < MAX_CODES) {
          const t = this.tableLen++;
          this.prev[t] = derivCode;
          this.byte[t] = cha;
          this.first[t] = derivFirst;
          depth[t] = depth[derivCode] + 1;
          if (this.nextCode >= this.codeMask && this.codeSize < MAX_CODESIZE) {
            this.codeSize++;
            this.codeMask = (this.codeMask << 1) | 1;
          }
          this.nextCode++;
        }

        hasLink = true;
        linkCode = newCode;
        linkFirst = cha;
        if (isInBuffer || outPos === outEnd) break;
      }
    }

    if (hasLastDec) {
      this.buf.set(out.subarray(lastDecStart, lastDecStart + lastDecLen), 0);
      this.writeMark = lastDecLen;
      this.readMark = lastDecLen;
    }
    if (inPos > inStart && status === LZW_NO_PROGRESS) status = LZW_OK;
    this.hasLast = hasLink;
    this.lastCode = linkCode;
    this.lastFirst = linkFirst;
    this.consumedIn = inPos - inStart;
    this.consumedOut = outPos - outStart;
    return status;
  }
}
