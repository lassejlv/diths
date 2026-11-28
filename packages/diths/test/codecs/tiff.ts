#!/usr/bin/env node
/**
 * TIFF decoder checks, for Node, Bun and Deno:
 *
 *   node test/codecs/tiff.ts               decode the fixtures and the synthetic files, check hashes
 *   node test/codecs/tiff.ts --write DIR   write the synthetic files to DIR instead
 *
 * Fixtures are checked against oracle/manifest.json. The synthetic files are built below (with
 * their own LZW, PackBits and predictor encoders); their expected RGBA SHA-256s come from image
 * 0.25.10 with tiff 0.11.3 (the decoders behind dith v0.8.1), and "error" marks files they reject,
 * which decodeTiff must reject too.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { decodeTiff } from "../../src/core/codecs/tiff-decode.ts";
import { zlibCompress } from "../../src/core/codecs/zlib.ts";

/** A deterministic byte stream (xorshift32). */
function noise(length: number, seed: number): Uint8Array {
  const out = new Uint8Array(length);
  let s = seed * 2654435761 || 1;
  for (let i = 0; i < length; i++) {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    out[i] = s >>> 24;
  }
  return out;
}

/** Noise with long runs, so PackBits and LZW have repeats to find. */
function runny(length: number, seed: number): Uint8Array {
  const r = noise(length, seed);
  const out = new Uint8Array(length);
  for (let i = 0, k = 0; i < length; k++) {
    const len = Math.min(length - i, 1 + (r[k] % 9));
    if (r[(k * 7) % length] & 1) out.fill(r[(k * 13) % length], i, i + len);
    else out.set(r.subarray(i, i + len), i);
    i += len;
  }
  return out;
}

const BYTE = 1;
const ASCII = 2;
const SHORT = 3;
const LONG = 4;
const RATIONAL = 5;

type Tag = [tag: number, type: number, values: number[]];

/** A TIFF file: header, chunk data, one IFD (tags sorted), then the values that do not fit inline. */
function tiffFile(le: boolean, tags: Tag[], next: number | "self" = 0, magic = 42): Uint8Array {
  tags = [...tags].sort((a, b) => a[0] - b[0]);
  return assemble(le, tags, [], next, magic);
}

function assemble(le: boolean, tags: Tag[], chunks: Uint8Array[], next: number | "self", magic: number): Uint8Array {
  const size = (type: number) => (type === SHORT ? 2 : type === LONG ? 4 : type === RATIONAL ? 4 : 1);
  let at = 8;
  const chunkAt = chunks.map((c) => {
    const p = at;
    at += c.length + (c.length & 1);
    return p;
  });
  const ifd = at;
  let external = ifd + 2 + tags.length * 12 + 4;
  const placed = tags.map(([, type, values]) => {
    const bytes = values.length * size(type);
    if (bytes <= 4) return -1;
    const p = external;
    external += bytes + (bytes & 1);
    return p;
  });
  const out = new Uint8Array(external);
  const v = new DataView(out.buffer);
  out[0] = out[1] = le ? 0x49 : 0x4d;
  v.setUint16(2, magic, le);
  v.setUint32(4, ifd, le);
  chunks.forEach((c, i) => out.set(c, chunkAt[i]));
  v.setUint16(ifd, tags.length, le);
  tags.forEach(([tag, type, values], i) => {
    const e = ifd + 2 + i * 12;
    v.setUint16(e, tag, le);
    v.setUint16(e + 2, type, le);
    v.setUint32(e + 4, type === RATIONAL ? values.length / 2 : values.length, le);
    let p = placed[i] < 0 ? e + 8 : placed[i];
    if (placed[i] >= 0) v.setUint32(e + 8, p, le);
    for (const x of values) {
      if (type === SHORT) v.setUint16(p, x, le);
      else if (type === LONG || type === RATIONAL) v.setUint32(p, x, le);
      else v.setUint8(p, x);
      p += size(type);
    }
  });
  v.setUint32(ifd + 2 + tags.length * 12, next === "self" ? ifd : next, le);
  return out;
}

/** weezl-compatible TIFF LZW: MSB first, early change, Clear first and EOI last unless told otherwise. */
function lzw(data: Uint8Array, opts: { clear?: boolean; eoi?: boolean; resetAt?: number } = {}): Uint8Array {
  const out: number[] = [];
  let acc = 0;
  let accBits = 0;
  let next = 258;
  let size = 9;
  let first = true;
  const emit = (code: number) => {
    acc = (acc << size) | code;
    accBits += size;
    while (accBits >= 8) {
      accBits -= 8;
      out.push((acc >>> accBits) & 255);
    }
    acc &= (1 << accBits) - 1;
    if (code === 256) {
      next = 258;
      size = 9;
      first = true;
    } else if (code !== 257) {
      if (first) first = false;
      else if (next < 4096) {
        if (next >= (1 << size) - 2 && size < 12) size++;
        next++;
      }
    }
  };
  const resetAt = opts.resetAt ?? 4094;
  let dict = new Map<number, number>();
  let free = 258;
  if (opts.clear ?? true) emit(256);
  let w = -1;
  for (const c of data) {
    if (w < 0) {
      w = c;
      continue;
    }
    const hit = dict.get(w * 256 + c);
    if (hit !== undefined) {
      w = hit;
      continue;
    }
    emit(w);
    if (free < 4096) dict.set(w * 256 + c, free++);
    if (resetAt && free >= resetAt) {
      emit(256);
      dict = new Map();
      free = 258;
    }
    w = c;
  }
  if (w >= 0) emit(w);
  if (opts.eoi ?? true) emit(257);
  if (accBits) out.push((acc << (8 - accBits)) & 255);
  return Uint8Array.from(out);
}

/** PackBits, opening with a -128 no-op. */
function packBits(data: Uint8Array): Uint8Array {
  const out: number[] = [0x80];
  for (let i = 0; i < data.length;) {
    let run = 1;
    while (i + run < data.length && run < 128 && data[i + run] === data[i]) run++;
    if (run >= 3) {
      out.push((1 - run) & 255, data[i]);
      i += run;
      continue;
    }
    const start = i;
    while (i < data.length && i - start < 128 && !(data[i + 1] === data[i] && data[i + 2] === data[i])) i++;
    if (i === start) i++;
    out.push(i - start - 1, ...data.subarray(start, i));
  }
  return Uint8Array.from(out);
}

interface Spec {
  width: number;
  height: number;
  bps: number;
  samples: number;
  be?: boolean;
  photometric?: number;
  extra?: number[];
  sampleFormat?: number;
  compression?: number;
  predictor?: number;
  planar?: boolean;
  rowsPerStrip?: number;
  tile?: [number, number];
  /** Raw samples, chunky or plane after plane, in file byte order; noise when absent. */
  data?: Uint8Array;
  seed?: number;
  lzw?: { clear?: boolean; eoi?: boolean; resetAt?: number };
  /** Extra or replacement tags. */
  tags?: Tag[];
  /** Tags to leave out. */
  omit?: number[];
  counts?: (chunks: Uint8Array[]) => number[];
  /** Bytes to drop from the end of a chunk's raw data before compressing it. */
  cut?: (chunk: number) => number;
  next?: number | "self";
  magic?: number;
  truncate?: number;
  /** Noise bytes compressed after each chunk's data: flate2 decodes ahead into them. */
  after?: number;
  /** Edit each compressed chunk (after compression). */
  damage?: (compressed: Uint8Array) => void;
}

/** Undo-able horizontal differencing of one row, on samples of bps bits in file order. */
function differentiate(row: Uint8Array, bps: number, samples: number, le: boolean): void {
  if (bps < 8) return;
  const size = bps >> 3;
  const v = new DataView(row.buffer, row.byteOffset, row.byteLength);
  const get = (i: number) => (size === 1 ? row[i] : size === 2 ? v.getUint16(i * 2, le) : v.getUint32(i * 4, le));
  const set = (i: number, x: number) =>
    size === 1 ? (row[i] = x) : size === 2 ? v.setUint16(i * 2, x, le) : v.setUint32(i * 4, x >>> 0, le);
  const mod = 2 ** bps;
  for (let i = row.length / size - 1; i >= samples; i--) set(i, (get(i) - get(i - samples) + mod) % mod);
}

/** The floating-point predictor: byte planes (most significant first), then byte deltas. */
function floatPredict(row: Uint8Array, samples: number, le: boolean): void {
  const n = row.length / 4;
  const planes = new Uint8Array(row.length);
  for (let i = 0; i < n; i++) for (let k = 0; k < 4; k++) planes[k * n + i] = row[i * 4 + (le ? 3 - k : k)];
  for (let i = planes.length - 1; i >= samples; i--) planes[i] = (planes[i] - planes[i - samples]) & 255;
  row.set(planes);
}

/**
 * A zlib stream whose first token is a match reaching before the start (length 3, distance 1),
 * then end of block and a correct Adler-32 of the three zeros flate2 copies from its window.
 */
function zlibMatchBeforeStart(): Uint8Array {
  // 0x78 0x01, then BFINAL 1, BTYPE 01, code 257 (0000001), distance 0 (00000), EOB (0000000).
  const bitsMsbFirst = [1, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  const body = new Uint8Array(Math.ceil(bitsMsbFirst.length / 8));
  bitsMsbFirst.forEach((b, i) => (body[i >> 3] |= b << (i & 7)));
  return Uint8Array.of(0x78, 0x01, ...body, 0x00, 0x03, 0x00, 0x01);
}

function tiff(spec: Spec): Uint8Array {
  const le = !spec.be;
  const { width, height, bps, samples } = spec;
  const planes = spec.planar ? samples : 1;
  const spp = spec.planar ? 1 : samples;
  const rowBytes = Math.ceil((width * bps * spp) / 8);
  const data = spec.data ?? noise(rowBytes * height * planes, spec.seed ?? width * 7 + height);
  const [cw, ch] = spec.tile ?? [width, spec.rowsPerStrip ?? height];
  const chunkRowBytes = Math.ceil((cw * bps * spp) / 8);
  const chunks: Uint8Array[] = [];
  for (let p = 0; p < planes; p++) {
    const plane = data.subarray(p * rowBytes * height, (p + 1) * rowBytes * height);
    for (let ty = 0; ty < Math.ceil(height / ch); ty++) {
      for (let tx = 0; tx < Math.ceil(width / cw); tx++) {
        const rowsHere = spec.tile ? ch : Math.min(ch, height - ty * ch);
        const chunk = noise(chunkRowBytes * rowsHere, 1000 + chunks.length);
        for (let r = 0; r < rowsHere && ty * ch + r < height; r++) {
          const from = (ty * ch + r) * rowBytes + tx * chunkRowBytes;
          chunk.set(plane.subarray(from, Math.min(from + chunkRowBytes, (ty * ch + r + 1) * rowBytes)), r * chunkRowBytes);
        }
        for (let r = 0; r < rowsHere; r++) {
          const row = chunk.subarray(r * chunkRowBytes, (r + 1) * chunkRowBytes);
          if (spec.predictor === 2) differentiate(row, bps, spp, le);
          if (spec.predictor === 3) floatPredict(row, spp, le);
        }
        const c = spec.compression ?? 1;
        let raw = chunk.subarray(0, chunk.length - (spec.cut?.(chunks.length) ?? 0));
        if (spec.after) {
          const longer = new Uint8Array(raw.length + spec.after);
          longer.set(raw);
          longer.set(noise(spec.after, 77), raw.length);
          raw = longer;
        }
        const packed = c === 5 ? lzw(raw, spec.lzw) : c === 32773 ? packBits(raw) : c === 8 || c === 32946 ? zlibCompress(raw) : raw;
        spec.damage?.(packed);
        chunks.push(packed);
      }
    }
  }
  let tags: Tag[] = [
    [256, LONG, [width]],
    [257, LONG, [height]],
    [258, SHORT, Array.from({ length: samples }, () => bps)],
    [259, SHORT, [spec.compression ?? 1]],
    [262, SHORT, [spec.photometric ?? (samples >= 3 ? 2 : 1)]],
    [277, SHORT, [samples]],
    ...(spec.tile
      ? ([
          [322, LONG, [cw]],
          [323, LONG, [ch]],
        ] as Tag[])
      : ([[278, LONG, [ch]]] as Tag[])),
  ];
  if (spec.planar) tags.push([284, SHORT, [2]]);
  if (spec.predictor) tags.push([317, SHORT, [spec.predictor]]);
  if (spec.extra) tags.push([338, SHORT, spec.extra]);
  if (spec.sampleFormat) tags.push([339, SHORT, Array.from({ length: samples }, () => spec.sampleFormat!)]);
  const offsetsTag = spec.tile ? 324 : 273;
  const countsTag = spec.tile ? 325 : 279;
  tags.push([offsetsTag, LONG, []], [countsTag, LONG, spec.counts ? spec.counts(chunks) : chunks.map((c) => c.length)]);
  for (const t of spec.tags ?? []) tags = [...tags.filter((x) => x[0] !== t[0]), t];
  tags = tags.filter((t) => !spec.omit?.includes(t[0])).sort((a, b) => a[0] - b[0]);
  // Fill in the chunk offsets once the layout is known.
  let at = 8;
  const offsetsEntry = tags.find((t) => t[0] === offsetsTag);
  if (offsetsEntry && !offsetsEntry[2].length)
    offsetsEntry[2] = chunks.map((c) => {
      const p = at;
      at += c.length + (c.length & 1);
      return p;
    });
  const out = assemble(le, tags, chunks, spec.next ?? 0, spec.magic ?? 42);
  return spec.truncate ? out.subarray(0, out.length - spec.truncate) : out;
}

/** 32-bit float samples (in file byte order) with values around and outside [0, 1], NaN and infinities. */
function floats(count: number, le: boolean, seed: number): Uint8Array {
  const r = noise(count, seed);
  const out = new Uint8Array(count * 4);
  const v = new DataView(out.buffer);
  const special = [NaN, Infinity, -Infinity, -0, 1, 0.99999994, 1.0000001, 0.5 / 255, 1.5 / 255, -0.001];
  for (let i = 0; i < count; i++) v.setFloat32(i * 4, i % 17 === 3 ? special[((i / 17) % special.length) | 0] : r[i] / 200 - 0.1, le);
  return out;
}

const DITH_TAGS: Tag[] = [
  [282, RATIONAL, [1, 1]],
  [283, RATIONAL, [1, 1]],
  [296, SHORT, [1]],
];

/** Synthetic files by name. */
const SYNTHETIC: Record<string, () => Uint8Array> = {
  "rgb8-le-strips": () => tiff({ width: 11, height: 7, bps: 8, samples: 3, rowsPerStrip: 3 }),
  "rgb8-be-strips": () => tiff({ width: 11, height: 7, bps: 8, samples: 3, rowsPerStrip: 3, be: true }),
  "rgb8-lzw-predictor": () =>
    tiff({ width: 33, height: 17, bps: 8, samples: 3, rowsPerStrip: 5, compression: 5, predictor: 2, data: runny(33 * 17 * 3, 1) }),
  "rgb8-be-lzw-predictor": () =>
    tiff({
      width: 33,
      height: 17,
      bps: 8,
      samples: 3,
      rowsPerStrip: 5,
      compression: 5,
      predictor: 2,
      be: true,
      data: runny(33 * 17 * 3, 2),
    }),
  "rgb8-lzw-no-clear-no-eoi": () =>
    tiff({ width: 20, height: 9, bps: 8, samples: 3, compression: 5, lzw: { clear: false, eoi: false }, data: runny(20 * 9 * 3, 3) }),
  "rgb8-lzw-full-table": () => tiff({ width: 96, height: 64, bps: 8, samples: 3, compression: 5, lzw: { resetAt: 0 } }),
  "rgb8-lzw-clear-at-4094": () => tiff({ width: 96, height: 64, bps: 8, samples: 3, compression: 5 }),
  "rgb8-lzw-runs": () => tiff({ width: 64, height: 48, bps: 8, samples: 3, compression: 5, data: runny(64 * 48 * 3, 4) }),
  "rgb8-deflate-predictor": () => tiff({ width: 21, height: 13, bps: 8, samples: 3, rowsPerStrip: 4, compression: 8, predictor: 2 }),
  "rgb8-adobe-deflate": () => tiff({ width: 21, height: 13, bps: 8, samples: 3, compression: 32946 }),
  "rgb8-packbits": () =>
    tiff({ width: 30, height: 10, bps: 8, samples: 3, rowsPerStrip: 3, compression: 32773, data: runny(30 * 10 * 3, 5) }),
  "rgba8-unassociated": () => tiff({ width: 9, height: 6, bps: 8, samples: 4, extra: [2], seed: 6 }),
  "rgba8-associated": () => tiff({ width: 9, height: 6, bps: 8, samples: 4, extra: [1], seed: 6 }),
  "rgba8-no-extra-samples-tag": () => tiff({ width: 9, height: 6, bps: 8, samples: 4, seed: 6 }),
  "rgb8-extra-unspecified": () => tiff({ width: 9, height: 6, bps: 8, samples: 4, extra: [0], seed: 6 }),
  "rgb8-extra-unspecified-predictor": () =>
    tiff({ width: 9, height: 6, bps: 8, samples: 4, extra: [0], predictor: 2, compression: 8, seed: 7 }),
  "rgb8-extra-unspecified-tiles": () =>
    tiff({ width: 37, height: 21, bps: 8, samples: 4, extra: [0], tile: [16, 16], compression: 5, seed: 8 }),
  "rgb8-extra-unspecified-tiles-predictor": () =>
    tiff({ width: 37, height: 21, bps: 8, samples: 4, extra: [0], tile: [16, 16], predictor: 2, seed: 9 }),
  "rgba8-plus-unspecified": () => tiff({ width: 9, height: 6, bps: 8, samples: 5, extra: [2, 0], seed: 10 }),
  "gray8-black-is-zero": () => tiff({ width: 13, height: 5, bps: 8, samples: 1 }),
  "gray8-white-is-zero": () => tiff({ width: 13, height: 5, bps: 8, samples: 1, photometric: 0 }),
  "gray8-lzw-predictor": () => tiff({ width: 13, height: 5, bps: 8, samples: 1, compression: 5, predictor: 2 }),
  "gray16-le-predictor": () => tiff({ width: 13, height: 5, bps: 16, samples: 1, predictor: 2, compression: 8 }),
  "gray16-be-predictor": () => tiff({ width: 13, height: 5, bps: 16, samples: 1, predictor: 2, compression: 5, be: true }),
  "gray16-be-white-is-zero": () => tiff({ width: 13, height: 5, bps: 16, samples: 1, photometric: 0, be: true }),
  "bilevel-black-is-zero": () => tiff({ width: 13, height: 6, bps: 1, samples: 1 }),
  "bilevel-white-is-zero": () => tiff({ width: 13, height: 6, bps: 1, samples: 1, photometric: 0 }),
  "bilevel-packbits": () => tiff({ width: 45, height: 9, bps: 1, samples: 1, rowsPerStrip: 4, compression: 32773, data: runny(6 * 9, 11) }),
  "bilevel-tiles": () => tiff({ width: 37, height: 21, bps: 1, samples: 1, tile: [16, 16], compression: 8 }),
  "rgb16-le": () => tiff({ width: 7, height: 5, bps: 16, samples: 3 }),
  "rgb16-be-predictor": () => tiff({ width: 7, height: 5, bps: 16, samples: 3, predictor: 2, be: true }),
  "rgba16-be-deflate": () => tiff({ width: 7, height: 5, bps: 16, samples: 4, extra: [2], compression: 8, be: true }),
  cmyk8: () => tiff({ width: 7, height: 5, bps: 8, samples: 4, photometric: 5 }),
  "cmyk16-be": () => tiff({ width: 7, height: 5, bps: 16, samples: 4, photometric: 5, be: true }),
  "cmyk8-extra-unspecified": () => tiff({ width: 7, height: 5, bps: 8, samples: 5, photometric: 5, extra: [0] }),
  "float-rgb": () => tiff({ width: 9, height: 5, bps: 32, samples: 3, sampleFormat: 3, data: floats(9 * 5 * 3, true, 12) }),
  "float-rgba-be-float-predictor": () =>
    tiff({
      width: 9,
      height: 5,
      bps: 32,
      samples: 4,
      extra: [2],
      sampleFormat: 3,
      predictor: 3,
      be: true,
      data: floats(9 * 5 * 4, false, 13),
    }),
  "float-rgb-horizontal-predictor": () =>
    tiff({ width: 9, height: 5, bps: 32, samples: 3, sampleFormat: 3, predictor: 2, compression: 8, data: floats(9 * 5 * 3, true, 14) }),
  "float-rgb-tiles-float-predictor": () =>
    tiff({ width: 21, height: 9, bps: 32, samples: 3, sampleFormat: 3, predictor: 3, tile: [16, 16], data: floats(21 * 9 * 3, true, 15) }),
  "rgb32-uint-without-sample-format": () => tiff({ width: 5, height: 4, bps: 32, samples: 3, data: floats(5 * 4 * 3, true, 16) }),
  "rgb8-tiles-deflate-predictor": () => tiff({ width: 37, height: 21, bps: 8, samples: 3, tile: [16, 16], compression: 8, predictor: 2 }),
  "rgb8-tiles-lzw": () => tiff({ width: 37, height: 21, bps: 8, samples: 3, tile: [16, 16], compression: 5, data: runny(37 * 21 * 3, 17) }),
  "rgb8-tile-larger-than-image": () => tiff({ width: 20, height: 10, bps: 8, samples: 3, tile: [32, 32], compression: 32773 }),
  "rgb8-tiles-lzw-short-last-padding": () =>
    tiff({ width: 37, height: 21, bps: 8, samples: 3, tile: [16, 16], compression: 5, cut: (i) => (i % 3 === 2 ? 33 : 0) }),
  "rgb8-tiles-packbits-short-last-padding": () =>
    tiff({ width: 37, height: 21, bps: 8, samples: 3, tile: [16, 16], compression: 32773, cut: (i) => (i % 3 === 2 ? 33 : 0) }),
  // flate2's streaming reader: 32 KiB reads and window, decoding stops at its first pause after the
  // strip's bytes, and the trailer is checked only when decoding reaches it.
  "flate2-gray8-deflate-big-strip": () => tiff({ width: 300, height: 200, bps: 8, samples: 1, compression: 8 }),
  "error-flate2-adler-mismatch": () =>
    tiff({ width: 300, height: 200, bps: 8, samples: 1, compression: 8, damage: (z) => (z[z.length - 1] ^= 1) }),
  "flate2-damage-past-the-pause": () =>
    tiff({ width: 300, height: 200, bps: 8, samples: 1, compression: 8, after: 70000, damage: (z) => (z[z.length - 1] ^= 1) }),
  "error-flate2-damage-before-the-pause": () =>
    tiff({ width: 300, height: 200, bps: 8, samples: 1, compression: 8, after: 2000, damage: (z) => (z[z.length - 1] ^= 1) }),
  "flate2-stream-cut-after-the-rows": () =>
    tiff({ width: 300, height: 200, bps: 8, samples: 1, compression: 8, after: 70000, damage: (z) => z.fill(0, z.length - 40000) }),
  "flate2-match-before-the-start": () =>
    tiff({
      width: 3,
      height: 1,
      bps: 8,
      samples: 1,
      compression: 8,
      data: new Uint8Array(3),
      damage: (z) => z.set(zlibMatchBeforeStart().subarray(0, z.length)),
    }),
  "rgb8-tiles-deflate-short-last-padding": () =>
    tiff({ width: 37, height: 21, bps: 8, samples: 3, tile: [16, 16], compression: 8, cut: (i) => (i % 3 === 2 ? 33 : 0) }),
  "error-tiles-lzw-short-last-padding-no-eoi": () =>
    tiff({
      width: 37,
      height: 21,
      bps: 8,
      samples: 3,
      tile: [16, 16],
      compression: 5,
      lzw: { eoi: false },
      cut: (i) => (i % 3 === 2 ? 33 : 0),
    }),
  "error-tiles-lzw-short-data": () =>
    tiff({ width: 37, height: 21, bps: 8, samples: 3, tile: [16, 16], compression: 5, cut: (i) => (i % 3 === 2 ? 34 : 0) }),
  "rgb8-tiles-image-width": () => tiff({ width: 16, height: 21, bps: 8, samples: 3, tile: [16, 16] }),
  "gray16-be-tiles": () => tiff({ width: 37, height: 21, bps: 16, samples: 1, tile: [16, 16], be: true, predictor: 2 }),
  "rgb8-planar-strips": () =>
    tiff({ width: 21, height: 11, bps: 8, samples: 3, planar: true, rowsPerStrip: 4, compression: 5, predictor: 2 }),
  "rgba8-planar": () => tiff({ width: 9, height: 6, bps: 8, samples: 4, extra: [2], planar: true }),
  "rgb16-be-planar": () => tiff({ width: 9, height: 6, bps: 16, samples: 3, planar: true, be: true }),
  "rgb8-planar-tiles": () => tiff({ width: 40, height: 32, bps: 8, samples: 3, planar: true, tile: [16, 16], compression: 8 }),
  "gray8-planar-config": () => tiff({ width: 9, height: 6, bps: 8, samples: 1, planar: true }),
  "rgb8-no-rows-per-strip": () => tiff({ width: 9, height: 6, bps: 8, samples: 3, omit: [278] }),
  "rgb8-rows-per-strip-past-height": () => tiff({ width: 9, height: 6, bps: 8, samples: 3, tags: [[278, LONG, [1000]]] }),
  "rgb8-uncompressed-byte-count-too-small": () => tiff({ width: 9, height: 6, bps: 8, samples: 3, counts: () => [10] }),
  "rgb8-short-and-byte-tags": () =>
    tiff({
      width: 9,
      height: 6,
      bps: 8,
      samples: 3,
      tags: [
        [256, SHORT, [9]],
        [257, SHORT, [6]],
        [258, SHORT, [8]],
        [277, BYTE, [3]],
      ],
    }),
  "rgb8-garbage-next-ifd": () => tiff({ width: 9, height: 6, bps: 8, samples: 3, next: 0xfffffff0 }),
  "dith-bilevel": () => tiff({ width: 45, height: 9, bps: 1, samples: 1, compression: 8, tags: DITH_TAGS }),
  "dith-gray": () => tiff({ width: 13, height: 9, bps: 8, samples: 1, compression: 8, tags: DITH_TAGS }),
  "dith-rgb": () => tiff({ width: 13, height: 9, bps: 8, samples: 3, compression: 8, tags: DITH_TAGS }),
  "dith-rgba": () => tiff({ width: 13, height: 9, bps: 8, samples: 4, extra: [2], compression: 8, tags: DITH_TAGS }),
  "error-palette": () =>
    tiff({ width: 9, height: 6, bps: 8, samples: 1, photometric: 3, tags: [[320, SHORT, Array.from({ length: 768 }, () => 1000)]] }),
  "error-gray-alpha": () => tiff({ width: 9, height: 6, bps: 8, samples: 2, extra: [2] }),
  "error-gray-4bit": () => tiff({ width: 9, height: 6, bps: 4, samples: 1 }),
  "error-ycbcr": () => tiff({ width: 8, height: 6, bps: 8, samples: 3, photometric: 6 }),
  "error-missing-photometric": () => tiff({ width: 9, height: 6, bps: 8, samples: 3, omit: [262] }),
  "error-huffman-compression": () => tiff({ width: 9, height: 6, bps: 1, samples: 1, compression: 2 }),
  "error-unknown-compression": () => tiff({ width: 9, height: 6, bps: 8, samples: 1, compression: 32947 }),
  "error-predictor-on-bilevel": () => tiff({ width: 9, height: 6, bps: 1, samples: 1, predictor: 2 }),
  "error-float-predictor-on-uint": () => tiff({ width: 9, height: 6, bps: 8, samples: 3, predictor: 3 }),
  "error-int-sample-format": () => tiff({ width: 9, height: 6, bps: 8, samples: 3, sampleFormat: 2 }),
  "error-half-float": () => tiff({ width: 9, height: 6, bps: 16, samples: 3, sampleFormat: 3 }),
  "error-strip-past-end-of-file": () => tiff({ width: 9, height: 6, bps: 8, samples: 3, tags: [[273, LONG, [0xffff0]]] }),
  "error-uncompressed-strip-truncated": () => tiff({ width: 9, height: 6, bps: 8, samples: 3, tags: [[273, LONG, [190]]] }),
  "error-lzw-ends-early": () =>
    tiff({ width: 20, height: 9, bps: 8, samples: 3, compression: 5, counts: (c) => c.map((x) => x.length - 40) }),
  "error-lzw-eoi-early": () =>
    tiff({
      width: 20,
      height: 9,
      bps: 8,
      samples: 3,
      compression: 5,
      data: noise(20 * 9 * 3, 18),
      tags: [
        [257, LONG, [10]],
        [278, LONG, [10]],
      ],
    }),
  "error-strip-count": () => tiff({ width: 9, height: 6, bps: 8, samples: 3, tags: [[278, LONG, [3]]] }),
  "error-missing-strip-byte-counts": () => tiff({ width: 9, height: 6, bps: 8, samples: 3, omit: [279] }),
  "error-ifd-cycle": () => tiff({ width: 9, height: 6, bps: 8, samples: 3, next: "self" }),
  "error-bigtiff": () => tiff({ width: 9, height: 6, bps: 8, samples: 3, magic: 43 }),
  "error-cmyk-alpha": () => tiff({ width: 7, height: 5, bps: 8, samples: 5, photometric: 5, extra: [2] }),
  "error-width-zero": () => tiff({ width: 9, height: 6, bps: 8, samples: 3, tags: [[256, LONG, [0]]] }),
  "error-mixed-bits-per-sample": () => tiff({ width: 9, height: 6, bps: 8, samples: 3, tags: [[258, SHORT, [8, 8, 16]]] }),
  "error-planar-tiles-partial-bottom": () => tiff({ width: 37, height: 21, bps: 8, samples: 3, planar: true, tile: [16, 16] }),
  "error-limit-rgb8-20000x20000": () =>
    tiffFile(true, [
      [256, LONG, [20000]],
      [257, LONG, [20000]],
      [258, SHORT, [8, 8, 8]],
      [259, SHORT, [8]],
      [262, SHORT, [2]],
      [273, LONG, [8]],
      [277, SHORT, [3]],
      [279, LONG, [0]],
    ]),
  "error-limit-rgba16-9000x9000": () =>
    tiffFile(false, [
      [256, LONG, [9000]],
      [257, LONG, [9000]],
      [258, SHORT, [16, 16, 16, 16]],
      [262, SHORT, [2]],
      [273, LONG, [8]],
      [277, SHORT, [4]],
      [279, LONG, [0]],
      [338, SHORT, [2]],
    ]),
  "error-limit-rgb8-9500x9500-decode-buffer": () =>
    tiffFile(true, [
      [256, LONG, [9500]],
      [257, LONG, [9500]],
      [258, SHORT, [8, 8, 8]],
      [262, SHORT, [2]],
      [273, LONG, [8]],
      [277, SHORT, [3]],
      [279, LONG, [0]],
    ]),
  "error-limit-gray8-16000x16000-strip-bytes": () =>
    tiffFile(true, [
      [256, LONG, [16000]],
      [257, LONG, [16000]],
      [258, SHORT, [8]],
      [262, SHORT, [1]],
      [273, LONG, [8]],
      [277, SHORT, [1]],
      [279, LONG, [24870913]],
    ]),
  "error-gray8-16000x16000-strip-bytes-under-limit": () =>
    tiffFile(true, [
      [256, LONG, [16000]],
      [257, LONG, [16000]],
      [258, SHORT, [8]],
      [262, SHORT, [1]],
      [273, LONG, [8]],
      [277, SHORT, [1]],
      [279, LONG, [24870912]],
    ]),
  "error-ascii-width": () => tiffFile(true, [[256, ASCII, [57, 0]]]),
};

/** RGBA SHA-256 by synthetic file, from image 0.25.10 via load_from_memory(..).into_rgba8(). */
const EXPECTED: Record<string, string> = {
  "error-flate2-adler-mismatch": "error",
  "error-flate2-damage-before-the-pause": "error",
  "flate2-damage-past-the-pause": "bce3f8b56809cd6a328f2e79ac49c9bdf9e99a6ecfff2e35f1cbf26b1afabefe",
  "flate2-gray8-deflate-big-strip": "bce3f8b56809cd6a328f2e79ac49c9bdf9e99a6ecfff2e35f1cbf26b1afabefe",
  "flate2-match-before-the-start": "b3b2d5134015add24c74d6028369974341840cabf2602d0fabbc26068e99f562",
  "flate2-stream-cut-after-the-rows": "bce3f8b56809cd6a328f2e79ac49c9bdf9e99a6ecfff2e35f1cbf26b1afabefe",
  "bilevel-black-is-zero": "992b64dfbc3d8607917631eb44b70b0b23a1f3f23fdbf8cd2334d9602f756db4",
  "bilevel-packbits": "bb357243c4e7bba5681b4cb285e180af0fb3e7936bb6ac120c208c310de21a13",
  "bilevel-tiles": "0a727c9832ad84314ccb5494ca09d29601aff4c2ade810facbb0710a986c1b10",
  "bilevel-white-is-zero": "ebdfced5d64ce8411b9c6803dac735facfe74250d011f8105a0d4f4349fd28b2",
  "cmyk16-be": "a4c2d4eb814885bf7704b824b44e21d1171f86e5f460ecdfd66db773f39558a2",
  cmyk8: "ef5181477bce75a2cf7e561fa2a65bbe706747477d52a37ba6ef23cffeaa19a1",
  "cmyk8-extra-unspecified": "2b3a466ebbaf11b024518ba802d4eed811249ed5d4e9c7b7cf9b869b4095bb4f",
  "dith-bilevel": "3ebdcf44ffe6fd35e717ee838459d83858c5cc08dc5f3b49827b561d0596805a",
  "dith-gray": "e0bd3fe94db9531fdbbb9996f6faa92adfe0246b45cc76a9cec1f878ae9eafe9",
  "dith-rgb": "1586d040492c55253f2654363fe62c4ce009bc4ca056be10c27bf4ede12a6383",
  "dith-rgba": "7839166574b8469b5fd98e3f7e47358ff04329a3da9182ed605d5d7865e4e46b",
  "error-ascii-width": "error",
  "error-bigtiff": "error",
  "error-cmyk-alpha": "error",
  "error-float-predictor-on-uint": "error",
  "error-gray-4bit": "error",
  "error-gray-alpha": "error",
  "error-half-float": "error",
  "error-huffman-compression": "error",
  "error-ifd-cycle": "error",
  "error-int-sample-format": "error",
  "error-gray8-16000x16000-strip-bytes-under-limit": "error",
  "error-limit-gray8-16000x16000-strip-bytes": "error",
  "error-limit-rgb8-20000x20000": "error",
  "error-limit-rgb8-9500x9500-decode-buffer": "error",
  "error-limit-rgba16-9000x9000": "error",
  "error-lzw-ends-early": "error",
  "error-lzw-eoi-early": "error",
  "error-missing-photometric": "error",
  "error-missing-strip-byte-counts": "error",
  "error-mixed-bits-per-sample": "error",
  "error-palette": "error",
  "error-planar-tiles-partial-bottom": "error",
  "error-predictor-on-bilevel": "error",
  "error-strip-count": "error",
  "error-strip-past-end-of-file": "error",
  "error-tiles-lzw-short-data": "error",
  "error-tiles-lzw-short-last-padding-no-eoi": "error",
  "error-uncompressed-strip-truncated": "error",
  "error-unknown-compression": "error",
  "error-width-zero": "error",
  "error-ycbcr": "error",
  "float-rgb": "063d3317de824ff863b38d197bcc15dd824d58d1fedf636b798a17901c3c5107",
  "float-rgb-horizontal-predictor": "b203dd931aa33ea528a6e5f774bd23c7bf21e3114de045e8abf704d43541f787",
  "float-rgb-tiles-float-predictor": "b6362d400653601a47b88fcfb8e3509c9ff396746fb3a846ab25f0e9522c21e0",
  "float-rgba-be-float-predictor": "d443b7e931de9d6e111085c1347838adad40dfc40d53bcde976b5941c28e18fb",
  "gray16-be-predictor": "8e564045d806edf748a2bb1e70a30c6206484c4d7d78f4ea45bfc7722bb3942a",
  "gray16-be-tiles": "ee3755cd20c797a2b99f5b4776e86b8ee41e58afc141389e4be6637f101355d9",
  "gray16-be-white-is-zero": "c139232f04a4a176b7b2852b99d9bee890380dc2171f2fb1dadbfb2106c9179e",
  "gray16-le-predictor": "867f8189a99e88ae3d32231a65796e0babfebe991b24b3929fc20e2b1ffa0c6c",
  "gray8-black-is-zero": "24a77fbdbd88e49725cf9a9f166d554271072fb448f62f4810c3d2b12ae692e3",
  "gray8-lzw-predictor": "24a77fbdbd88e49725cf9a9f166d554271072fb448f62f4810c3d2b12ae692e3",
  "gray8-planar-config": "8f20d154908e8a36f03145bfde435e993fb651855e7ffe348083385398b040c2",
  "gray8-white-is-zero": "22deedef83b9a24796cf6d3de2ab5d7ba28604ec1b0bddd499dcfd088f083031",
  "rgb16-be-planar": "dda129b6676dc51f7f9f955ea12ee833f8ae4c6811dcbf6b939abd8850c45fc1",
  "rgb16-be-predictor": "14a1f704ff8440374d2b6292c82e30bc62609b8f3e213d9aa443d5743b8ce52f",
  "rgb16-le": "b09ca091d025385e298b5de23374fc6e0d0af6c786823de663b7782cbc6d3862",
  "rgb32-uint-without-sample-format": "cd4431c21be378f567974c21e212baf250659c310280813c6a33a13b82908d5d",
  "rgb8-adobe-deflate": "85c6f0e693440262a271aa10ec56d50592c83d52572e9105e31b3f151f771256",
  "rgb8-be-lzw-predictor": "8715b6983ca50c5e739c47615d276e9ab91a7b88601141f89158bef03cfcaabe",
  "rgb8-be-strips": "ad4087bdab3f6aec2b208a2558a0069a5cffe6c6bb3a80ec34881d8a54b65f39",
  "rgb8-deflate-predictor": "85c6f0e693440262a271aa10ec56d50592c83d52572e9105e31b3f151f771256",
  "rgb8-extra-unspecified": "6049a48d963acdaf701a8bafcf9afdc26b295c489f4e72fe0b7151490eaf10ad",
  "rgb8-extra-unspecified-predictor": "ccd6f29383683e76244fbe3ecb81e76bdf71ab14aebca89ea6ed0e47db118efa",
  "rgb8-extra-unspecified-tiles": "90387dc0dd484dc1c48faff09d1ebd678b5e755e80a6aa6a9a85df1ff9957ddb",
  "rgb8-extra-unspecified-tiles-predictor": "633167b20e343810a9e6e4d36d4ef3ca698b1cabaffbb0a1dcc06ababd6c5326",
  "rgb8-garbage-next-ifd": "07da3fd82c636d21d8f943367ea88ff04bbbaf2efd255801c2b1dc0487265aed",
  "rgb8-le-strips": "ad4087bdab3f6aec2b208a2558a0069a5cffe6c6bb3a80ec34881d8a54b65f39",
  "rgb8-lzw-clear-at-4094": "0bc6da22d403a20babf9d38f581ed363ed1ae233d2c24f973b8f8b00e9283518",
  "rgb8-lzw-full-table": "0bc6da22d403a20babf9d38f581ed363ed1ae233d2c24f973b8f8b00e9283518",
  "rgb8-lzw-no-clear-no-eoi": "824ca8e85b621381650d02762666f59cd8a6fd21eae118b2243ddcb132478452",
  "rgb8-lzw-predictor": "603283a2d049842174c7ffe4e851762f4344f89c99e00eb04fa20e58cbc69ffd",
  "rgb8-lzw-runs": "4e4da4157b47682741b0352e566708cbc01b58e0061474db60675d9262b309bb",
  "rgb8-no-rows-per-strip": "07da3fd82c636d21d8f943367ea88ff04bbbaf2efd255801c2b1dc0487265aed",
  "rgb8-packbits": "a99cbfd726e6e4fa0678e441e3ed6908dc6fe65cbf4c7e526064f3dd34b449e3",
  "rgb8-planar-strips": "5905c50723981121a5f1993183ebe512f41e4327bf29bbd4de62e171e9519ea8",
  "rgb8-planar-tiles": "fd71757dacb9d61bf3c6ef04b624f760bcadbfb8deffd2405aa008904fbfd309",
  "rgb8-rows-per-strip-past-height": "07da3fd82c636d21d8f943367ea88ff04bbbaf2efd255801c2b1dc0487265aed",
  "rgb8-short-and-byte-tags": "07da3fd82c636d21d8f943367ea88ff04bbbaf2efd255801c2b1dc0487265aed",
  "rgb8-tile-larger-than-image": "476bd786397781dac000201d2e54e6ef803de6f7d40a9946a9ecaa9f2d8811d4",
  "rgb8-tiles-deflate-predictor": "ed823e76d619df26d9235b21ca0b1e6681040de318f506b063288794cda88a21",
  "rgb8-tiles-deflate-short-last-padding": "ed823e76d619df26d9235b21ca0b1e6681040de318f506b063288794cda88a21",
  "rgb8-tiles-image-width": "eb9df48e7f24bbc5d10a06d2bc4c82a47cd71588d302a7c562a1a283301dcc66",
  "rgb8-tiles-lzw": "d7b975b21cb7d243605d95960519dfd57079c6b6eb564c23b51ee2b4c56da16d",
  "rgb8-tiles-lzw-short-last-padding": "ed823e76d619df26d9235b21ca0b1e6681040de318f506b063288794cda88a21",
  "rgb8-tiles-packbits-short-last-padding": "ed823e76d619df26d9235b21ca0b1e6681040de318f506b063288794cda88a21",
  "rgb8-uncompressed-byte-count-too-small": "07da3fd82c636d21d8f943367ea88ff04bbbaf2efd255801c2b1dc0487265aed",
  "rgba16-be-deflate": "e82a7baedb489de396fae02b1881bc0d0207d6d74203e63496b46f22f7c9dd48",
  "rgba8-associated": "93950db808c41104e448d4b4d6d2c523c988372e1e342bb2059efcff9f6f33fa",
  "rgba8-no-extra-samples-tag": "93950db808c41104e448d4b4d6d2c523c988372e1e342bb2059efcff9f6f33fa",
  "rgba8-planar": "9173ec6809565d7a48761034f1be93726a96ea3b71f3464da5f09dd3412c4815",
  "rgba8-plus-unspecified": "5543b744dffd86c2a4da37431253d3162495a16e769a6fea4c79d7a7cf0a3a40",
  "rgba8-unassociated": "93950db808c41104e448d4b4d6d2c523c988372e1e342bb2059efcff9f6f33fa",
};

async function sha256(data: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data as Uint8Array<ArrayBuffer>));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

const args = process.argv.slice(2);
const writeTo = args[args.indexOf("--write") + 1];
if (args.includes("--write")) {
  await mkdir(writeTo, { recursive: true });
  for (const [name, build] of Object.entries(SYNTHETIC)) await writeFile(writeTo + "/" + name + ".tif", build());
  console.log("wrote " + Object.keys(SYNTHETIC).length + " files to " + writeTo);
} else {
  const oracleDir = new URL("../../oracle/", import.meta.url);
  const manifest = JSON.parse(new TextDecoder().decode(await readFile(new URL("manifest.json", oracleDir)))) as {
    inputs: Record<string, { image?: { rgba_sha256: string } }>;
  };
  const checks: [name: string, bytes: Uint8Array, expected: string | undefined, runs: number][] = [];
  for (const name of ["photo.tiff", "alpha.tiff"])
    checks.push([name, new Uint8Array(await readFile(new URL("inputs/" + name, oracleDir))), manifest.inputs[name].image?.rgba_sha256, 50]);
  for (const [name, build] of Object.entries(SYNTHETIC)) checks.push([name, build(), EXPECTED[name], 5]);

  let pass = 0;
  let fail = 0;
  for (const [name, bytes, expected, repeat] of checks) {
    let got: string;
    const times: number[] = [];
    try {
      decodeTiff(bytes);
      for (let i = 0; i < repeat; i++) {
        const t = performance.now();
        decodeTiff(bytes);
        times.push(performance.now() - t);
      }
      const image = decodeTiff(bytes);
      got = (await sha256(image.data)) + " " + image.width + "x" + image.height;
    } catch (err) {
      const message = (err as Error).message;
      got = "error";
      if (expected !== "error" || name.startsWith("error-limit-") !== message.includes("memory limit")) got += " (" + message + ")";
    }
    const ok = expected !== undefined && (expected === "error" ? got === "error" : got.startsWith(expected));
    const ms = times.length ? times.sort((a, b) => a - b)[times.length >> 1].toFixed(3) + " ms" : "";
    if (ok) pass++;
    else fail++;
    console.log(
      (ok ? "PASS " : "FAIL ") +
        name +
        " " +
        (ok ? (got === "error" ? "rejected" : got.slice(65)) : "got " + got + ", want " + expected) +
        (ms ? " " + ms : ""),
    );
  }
  console.log("tiff: " + pass + " pass, " + fail + " fail");
  if (fail) process.exitCode = 1;
}
