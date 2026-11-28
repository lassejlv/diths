#!/usr/bin/env node
/**
 * BMP decoder checks, for Node, Bun and Deno:
 *
 *   node test/codecs/bmp.ts               decode the fixtures and the synthetic files, check hashes
 *   node test/codecs/bmp.ts --write DIR   write the synthetic files to DIR instead
 *
 * Fixtures are checked against oracle/manifest.json. The synthetic files are built below; their
 * expected RGBA SHA-256s come from image 0.25.10 (the decoder behind dith v0.8.1), and "error"
 * marks files it rejects, which decodeBmp must reject too.
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { decodeBmp } from "../../src/core/codecs/bmp-decode.ts";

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

/** Rows padded to 4 bytes, as uncompressed BMP stores them, filled with noise. */
function rows(width: number, height: number, bpp: number, seed: number): Uint8Array {
  return noise((((bpp * width + 31) >> 5) << 2) * height, seed);
}

interface BmpSpec {
  /** DIB header size: 12 (core), 40 (info), 52 (V2), 56 (V3), 108 (V4) or 124 (V5). */
  header?: number;
  width: number;
  /** Negative for top-down. */
  height: number;
  bpp: number;
  compression?: number;
  /** Palette entries written after the header (random colors). */
  colors?: number;
  /** biClrUsed; defaults to colors. */
  colorsUsed?: number;
  /** Red, green, blue and (V3+) alpha masks. */
  masks?: number[];
  planes?: number;
  data: Uint8Array;
  /** Bytes to cut off the end. */
  truncate?: number;
}

/** A BMP file: file header, DIB header, masks after a BITMAPINFOHEADER, palette, pixel data. */
function bmp(spec: BmpSpec): Uint8Array {
  const header = spec.header ?? 40;
  const core = header === 12;
  const colors = spec.colors ?? 0;
  const masksAfter = header === 40 && spec.masks ? 12 : 0;
  const offset = 14 + header + masksAfter + colors * (core ? 3 : 4);
  const out = new Uint8Array(offset + spec.data.length);
  const v = new DataView(out.buffer);
  out[0] = 0x42;
  out[1] = 0x4d;
  v.setUint32(2, out.length, true);
  v.setUint32(10, offset, true);
  v.setUint32(14, header, true);
  if (core) {
    v.setUint16(18, spec.width, true);
    v.setUint16(20, spec.height, true);
    v.setUint16(22, spec.planes ?? 1, true);
    v.setUint16(24, spec.bpp, true);
  } else {
    v.setInt32(18, spec.width, true);
    v.setInt32(22, spec.height, true);
    v.setUint16(26, spec.planes ?? 1, true);
    v.setUint16(28, spec.bpp, true);
    v.setUint32(30, spec.compression ?? 0, true);
    v.setUint32(34, spec.data.length, true);
    v.setUint32(38, 2835, true);
    v.setUint32(42, 2835, true);
    v.setUint32(46, spec.colorsUsed ?? colors, true);
    (spec.masks ?? []).forEach((m, i) => v.setUint32(54 + i * 4, m >>> 0, true));
  }
  const palette = noise(colors * 4, spec.width * 31 + spec.bpp);
  for (let i = 0; i < colors; i++) {
    const at = 14 + header + masksAfter + i * (core ? 3 : 4);
    out.set(palette.subarray(i * 4, i * 4 + 3), at);
  }
  out.set(spec.data, offset);
  return spec.truncate ? out.subarray(0, out.length - spec.truncate) : out;
}

/** Palette indices with long runs (so RLE has something to do), values below colors. */
function runs(width: number, height: number, colors: number, seed: number): Uint8Array[] {
  const r = noise(width * height * 2, seed);
  const out: Uint8Array[] = [];
  for (let y = 0, k = 0; y < height; y++) {
    const row = new Uint8Array(width);
    for (let x = 0; x < width;) {
      const len = Math.min(width - x, 1 + (r[k++] % 12));
      row.fill(r[k++] % colors, x, x + len);
      if (r[k++] % 3 === 0) for (let i = x; i < x + len; i++) row[i] = r[k++ % r.length] % colors;
      x += len;
    }
    out.push(row);
  }
  return out;
}

/** output.rs bmp_rle: dith's own RLE4/RLE8 writer, rows bottom-up. */
function dithRle(bottomUp: Uint8Array[], nibbles: boolean): Uint8Array {
  const out: number[] = [];
  const literal = (pixels: Uint8Array) => {
    const size = nibbles ? 254 : 255;
    for (let c = 0; c < pixels.length; c += size) {
      const chunk = pixels.subarray(c, c + size);
      const n = chunk.length;
      const absolute = nibbles && n >= 4 ? n & ~1 : !nibbles && n >= 3 ? n : 0;
      if (absolute > 0) {
        out.push(0, absolute);
        if (nibbles) for (let i = 0; i < absolute; i += 2) out.push((chunk[i] << 4) | chunk[i + 1]);
        else for (let i = 0; i < absolute; i++) out.push(chunk[i]);
        if (out.length % 2 === 1) out.push(0);
      }
      const step = nibbles ? 2 : 1;
      for (let i = absolute; i < n; i += step) {
        const run = chunk.subarray(i, i + step);
        out.push(run.length, nibbles ? (run[0] << 4) | (run[1] ?? 0) : run[0]);
      }
    }
  };
  const split = nibbles ? 8 : 5;
  const fresh = nibbles ? 4 : 2;
  bottomUp.forEach((row, y) => {
    if (y > 0) out.push(0, 0);
    let start = 0;
    let i = 0;
    while (i < row.length) {
      let run = 1;
      while (i + run < row.length && run < 255 && (nibbles ? run < 2 || row[i + run] === row[i + run - 2] : row[i + run] === row[i])) run++;
      if (run >= (start < i ? split : fresh)) {
        literal(row.subarray(start, i));
        out.push(run, nibbles ? (row[i] << 4) | (run > 1 ? row[i + 1] : 0) : row[i]);
        i += run;
        start = i;
      } else i++;
    }
    literal(row.subarray(start));
  });
  out.push(0, 1);
  return Uint8Array.from(out);
}

const rle = (
  header: number,
  width: number,
  height: number,
  rle4: boolean,
  data: number[] | Uint8Array,
  colors = rle4 ? 16 : 256,
  colorsUsed?: number,
): Uint8Array =>
  bmp({ header, width, height, bpp: rle4 ? 4 : 8, compression: rle4 ? 2 : 1, colors, colorsUsed, data: Uint8Array.from(data) });

const MASKS_888 = [0xff0000, 0xff00, 0xff];
const MASKS_8888 = [0xff0000, 0xff00, 0xff, 0xff000000];

/** Synthetic files by name. */
const SYNTHETIC: Record<string, () => Uint8Array> = {
  "core-1bit": () => bmp({ header: 12, width: 13, height: 5, bpp: 1, colors: 2, data: rows(13, 5, 1, 1) }),
  "core-4bit": () => bmp({ header: 12, width: 9, height: 4, bpp: 4, colors: 16, data: rows(9, 4, 4, 2) }),
  "core-8bit": () => bmp({ header: 12, width: 7, height: 6, bpp: 8, colors: 256, data: rows(7, 6, 8, 3) }),
  "core-24bit": () => bmp({ header: 12, width: 5, height: 3, bpp: 24, data: rows(5, 3, 24, 4) }),
  "info-1bit": () => bmp({ width: 37, height: 6, bpp: 1, colors: 2, data: rows(37, 6, 1, 5) }),
  "info-1bit-topdown": () => bmp({ width: 9, height: -4, bpp: 1, colors: 2, data: rows(9, 4, 1, 6) }),
  "info-2bit": () => bmp({ width: 11, height: 5, bpp: 2, colors: 4, data: rows(11, 5, 2, 7) }),
  "info-4bit": () => bmp({ width: 15, height: 5, bpp: 4, colors: 16, data: rows(15, 5, 4, 8) }),
  "info-4bit-short-palette": () => bmp({ width: 15, height: 5, bpp: 4, colors: 3, data: rows(15, 5, 4, 9) }),
  "info-8bit": () => bmp({ width: 10, height: 7, bpp: 8, colors: 256, data: rows(10, 7, 8, 10) }),
  "info-8bit-short-palette": () => bmp({ width: 10, height: 7, bpp: 8, colors: 5, data: rows(10, 7, 8, 11) }),
  "info-8bit-colors-used-zero": () => bmp({ width: 6, height: 3, bpp: 8, colors: 256, colorsUsed: 0, data: rows(6, 3, 8, 12) }),
  "info-8bit-topdown": () => bmp({ width: 6, height: -5, bpp: 8, colors: 256, data: rows(6, 5, 8, 13) }),
  "v5-8bit": () => bmp({ header: 124, width: 6, height: 5, bpp: 8, colors: 200, data: rows(6, 5, 8, 14) }),
  "info-16bit-555": () => bmp({ width: 7, height: 5, bpp: 16, data: rows(7, 5, 16, 15) }),
  "info-16bit-555-topdown": () => bmp({ width: 8, height: -3, bpp: 16, data: rows(8, 3, 16, 16) }),
  "info-24bit-w1": () => bmp({ width: 1, height: 3, bpp: 24, data: rows(1, 3, 24, 17) }),
  "info-24bit-w2": () => bmp({ width: 2, height: 3, bpp: 24, data: rows(2, 3, 24, 18) }),
  "info-24bit-w3": () => bmp({ width: 3, height: 3, bpp: 24, data: rows(3, 3, 24, 19) }),
  "info-24bit-w5": () => bmp({ width: 5, height: 4, bpp: 24, data: rows(5, 4, 24, 20) }),
  "info-24bit-topdown": () => bmp({ width: 5, height: -4, bpp: 24, data: rows(5, 4, 24, 21) }),
  "info-24bit-trailing-bytes": () => bmp({ width: 4, height: 2, bpp: 24, data: rows(4, 3, 24, 22) }),
  "info-32bit-rgb": () => bmp({ width: 5, height: 4, bpp: 32, data: rows(5, 4, 32, 23) }),
  "v5-32bit-rgb-alpha-ignored": () => bmp({ header: 124, width: 5, height: 4, bpp: 32, masks: MASKS_8888, data: rows(5, 4, 32, 24) }),
  "info-32bit-bitfields": () => bmp({ width: 5, height: 4, bpp: 32, compression: 3, masks: MASKS_888, data: rows(5, 4, 32, 25) }),
  "v2-32bit-bitfields": () => bmp({ header: 52, width: 5, height: 4, bpp: 32, compression: 3, masks: MASKS_888, data: rows(5, 4, 32, 26) }),
  "v3-32bit-argb": () => bmp({ header: 56, width: 5, height: 4, bpp: 32, compression: 3, masks: MASKS_8888, data: rows(5, 4, 32, 27) }),
  "v4-32bit-argb": () => bmp({ header: 108, width: 6, height: -3, bpp: 32, compression: 3, masks: MASKS_8888, data: rows(6, 3, 32, 28) }),
  "v4-32bit-zero-alpha": () => {
    const data = rows(5, 4, 32, 29);
    for (let i = 3; i < data.length; i += 4) data[i] = 0;
    return bmp({ header: 108, width: 5, height: 4, bpp: 32, compression: 3, masks: MASKS_8888, data });
  },
  "v5-32bit-xbgr-888": () =>
    bmp({ header: 124, width: 5, height: 4, bpp: 32, compression: 3, masks: [0xff000000, 0xff0000, 0xff00, 0], data: rows(5, 4, 32, 30) }),
  "v5-32bit-10-10-10-2": () =>
    bmp({
      header: 124,
      width: 5,
      height: 4,
      bpp: 32,
      compression: 3,
      masks: [0x3ff00000, 0xffc00, 0x3ff, 0xc0000000],
      data: rows(5, 4, 32, 31),
    }),
  "info-16bit-565": () => bmp({ width: 7, height: 4, bpp: 16, compression: 3, masks: [0xf800, 0x7e0, 0x1f], data: rows(7, 4, 16, 32) }),
  "v3-16bit-4444": () =>
    bmp({ header: 56, width: 7, height: 4, bpp: 16, compression: 3, masks: [0xf00, 0xf0, 0xf, 0xf000], data: rows(7, 4, 16, 33) }),
  "v5-16bit-1555": () =>
    bmp({ header: 124, width: 6, height: 4, bpp: 16, compression: 3, masks: [0x7c00, 0x3e0, 0x1f, 0x8000], data: rows(6, 4, 16, 34) }),
  "v4-16bit-3-7-6": () =>
    bmp({ header: 108, width: 6, height: 4, bpp: 16, compression: 3, masks: [0xe000, 0x1fc0, 0x3f, 0], data: rows(6, 4, 16, 35) }),
  "v5-16bit-1-bit-channels": () =>
    bmp({ header: 124, width: 6, height: 4, bpp: 16, compression: 3, masks: [0x1, 0x2, 0x4, 0x18], data: rows(6, 4, 16, 36) }),
  "rle8-dith": () => {
    const r = runs(53, 9, 40, 37);
    return rle(40, 53, 9, false, dithRle([...r].reverse(), false), 40);
  },
  "rle4-dith": () => {
    const r = runs(61, 9, 16, 38);
    return rle(40, 61, 9, true, dithRle([...r].reverse(), true), 16);
  },
  "rle8-delta-eol-eof": () => rle(40, 10, 6, false, [3, 7, 0, 3, 1, 2, 3, 0, 0, 2, 2, 1, 2, 9, 0, 0, 4, 5, 0, 2, 0, 2, 1, 4, 0, 0, 0, 1]),
  "rle8-overlong-run": () => rle(40, 10, 3, false, [255, 9, 4, 3, 0, 0, 0, 0, 2, 7, 0, 1]),
  "rle8-no-end-marker": () => rle(40, 4, 2, false, [4, 1, 0, 0, 2, 2, 2, 3, 0, 0]),
  "rle8-short-palette": () => rle(40, 8, 2, false, [8, 3, 0, 0, 0, 4, 1, 2, 3, 4, 4, 0, 0, 1], 256, 2),
  "rle4-delta-absolute": () =>
    rle(108, 12, 5, true, [5, 0x12, 0, 5, 0x34, 0x56, 0x70, 0, 0, 0, 0, 2, 1, 1, 2, 0xab, 0, 3, 0xcd, 0xe0, 0, 0, 12, 0x9a, 0, 1]),
  "rle4-v5-early-eof": () => rle(124, 9, 4, true, [9, 0x1f, 0, 1]),
  "error-truncated-24bit": () => bmp({ width: 5, height: 4, bpp: 24, data: rows(5, 4, 24, 39), truncate: 1 }),
  "error-rle-topdown": () =>
    bmp({ width: 4, height: -2, bpp: 8, compression: 1, colors: 256, data: Uint8Array.of(4, 1, 0, 0, 4, 2, 0, 1) }),
  "error-palette-too-big": () => bmp({ width: 4, height: 2, bpp: 4, colors: 16, colorsUsed: 17, data: rows(4, 2, 4, 40) }),
  "error-mask-non-contiguous": () =>
    bmp({ width: 4, height: 2, bpp: 32, compression: 3, masks: [0xf0f000, 0xff00, 0xff], data: rows(4, 2, 32, 41) }),
  "error-mask-too-long-16bit": () =>
    bmp({ width: 4, height: 2, bpp: 16, compression: 3, masks: [0x1f0000, 0x7e0, 0x1f], data: rows(4, 2, 16, 42) }),
  "error-mask-missing": () =>
    bmp({ header: 56, width: 4, height: 2, bpp: 32, compression: 3, masks: [0xff0000, 0, 0xff, 0xff000000], data: rows(4, 2, 32, 43) }),
  "error-core-2bit": () => bmp({ header: 12, width: 4, height: 2, bpp: 2, colors: 4, data: rows(4, 2, 2, 44) }),
  "error-header-size-20": () => bmp({ header: 20, width: 4, height: 2, bpp: 24, data: rows(4, 2, 24, 45) }),
  "error-jpeg-compression": () => bmp({ width: 4, height: 2, bpp: 24, compression: 4, data: rows(4, 2, 24, 46) }),
  "error-rle4-run-past-row": () => rle(40, 8, 2, true, [9, 0x12, 0, 0, 8, 0x12, 0, 1]),
  "error-rle8-absolute-past-row": () => rle(40, 4, 2, false, [0, 5, 1, 2, 3, 4, 5, 0, 0, 0, 0, 1]),
  "error-rle8-delta-past-end": () => rle(40, 4, 2, false, [0, 2, 0, 2, 0, 1]),
  "error-rle8-delta-after-clamped-run": () => rle(40, 4, 3, false, [9, 1, 0, 2, 0, 1, 0, 1]),
  "error-rle8-truncated": () => rle(40, 4, 2, false, [4, 1, 0, 0, 4, 2]),
  "error-width-zero": () => bmp({ width: 0, height: 2, bpp: 24, data: new Uint8Array(8) }),
  "error-negative-width": () => bmp({ width: -3, height: 2, bpp: 24, data: rows(3, 2, 24, 47) }),
  "error-two-planes": () => bmp({ width: 3, height: 2, bpp: 24, planes: 2, data: rows(3, 2, 24, 48) }),
  "error-limit-24bit-65535x65535": () => bmp({ width: 65535, height: 65535, bpp: 24, data: new Uint8Array(0) }),
  "error-limit-topdown-1x600000000": () => bmp({ width: 1, height: -600000000, bpp: 24, data: new Uint8Array(0) }),
  "error-limit-rle8-20000x9000": () => bmp({ width: 20000, height: 9000, bpp: 8, compression: 1, colors: 256, data: Uint8Array.of(0, 1) }),
  "error-rle8-with-4-bits": () => bmp({ width: 4, height: 2, bpp: 4, compression: 1, colors: 16, data: Uint8Array.of(4, 1, 0, 1) }),
};

/** RGBA SHA-256 by synthetic file, from image 0.25.10 via load_from_memory(..).into_rgba8(). */
const EXPECTED: Record<string, string> = {
  "core-1bit": "0fd97eac3c9a495c099d55cfaffd44e3a55c8cc0a1fdfcd52c54aedd12417b30",
  "core-24bit": "047edb785b38ec702a2a1bf921106a1d339aa8eac52fdbc8169e5a69cd2e9e5d",
  "core-4bit": "a9a8221db60dbd0b52a4ca8b6ae36ec1b02f73a378d81f294a1d7365c555013c",
  "core-8bit": "df0891e9bf08d95ba076bb39638f3c4035ca424f483ac84b8c6970aa517497c9",
  "error-core-2bit": "error",
  "error-header-size-20": "error",
  "error-jpeg-compression": "error",
  "error-limit-24bit-65535x65535": "error",
  "error-limit-rle8-20000x9000": "error",
  "error-limit-topdown-1x600000000": "error",
  "error-mask-missing": "error",
  "error-mask-non-contiguous": "error",
  "error-mask-too-long-16bit": "error",
  "error-negative-width": "error",
  "error-palette-too-big": "error",
  "error-rle-topdown": "error",
  "error-rle4-run-past-row": "error",
  "error-rle8-absolute-past-row": "error",
  "error-rle8-delta-after-clamped-run": "error",
  "error-rle8-delta-past-end": "error",
  "error-rle8-truncated": "error",
  "error-rle8-with-4-bits": "error",
  "error-truncated-24bit": "error",
  "error-two-planes": "error",
  "error-width-zero": "error",
  "info-16bit-555": "bd0d7437cef386b602c471663f6f7b67dbda397aeff31ce00723dd41442e46d4",
  "info-16bit-555-topdown": "60b0b1a1612cf994fc2040c5428e2b0b3687c0d19d7474fdc15bf6590c79d228",
  "info-16bit-565": "e7763b9816c01dbf8c4d73adaad5377cce2db8b9cbfda8a8fa5fd75240ebdb3f",
  "info-1bit": "f52dfebd0480342b3c153d6003749296bbb117973922553f7a0a7db6cc71ee25",
  "info-1bit-topdown": "5cb04d0e8cccf87e346a6f3efc26952624591912f4373677c4ff38dcc88b361d",
  "info-24bit-topdown": "c377188d0ee99d99b35914dbabf85ef23fa2adfae6e7584acc52a10a8859da86",
  "info-24bit-trailing-bytes": "48a65428f1f226b0229676437076d7bc386b4f7a5ba7f851b7064bf75a89d4c8",
  "info-24bit-w1": "f0b3f3451841ffd28b5358b5ad997a70cb3e497c901bcae76212cc9075035575",
  "info-24bit-w2": "64faee66c8ba94d8f711a7fe906782293f10413f2a2d0a5ed8db408cbad7e896",
  "info-24bit-w3": "4945fb6ed6010dfad5c9cc8466d17873f2b58366898e7ab2729bd4172edec26f",
  "info-24bit-w5": "53dd832cbc98bb75f728acdbaa125b5a4b6015e1af2e4ded4c39eafda52efc27",
  "info-2bit": "00ae4eb809da1dba2e75631c75063a397ddbf909cbb0cbc4254a0e06d496d5f1",
  "info-32bit-bitfields": "c1b130377368dfa9db1783f0793c41e0b08c45ebd052c5015975692997dd68a1",
  "info-32bit-rgb": "0a51cb97120b8d221a22ad005da9cba44a5c3e5cfc6d3f7e9cde2daa6f384d92",
  "info-4bit": "c2009c7f7050d34d40900678d0afab0933d42627be44dc91aee276a2a87fcbac",
  "info-4bit-short-palette": "59ae408d958214725657db86d5ebe5c85442ee884254f24c105edf4c8f66f1e2",
  "info-8bit": "5285d25db3bbea631ee74566650afeaa95f4ce115083f1c68e72339b2b162883",
  "info-8bit-colors-used-zero": "846e7a272e5baf55ea39a568a00429aae6e6b3e9c555ea2091d7dada368c2b05",
  "info-8bit-short-palette": "5f945baa4810ed2d00724263e9d48d957b880fdd08029cb87939a8a05d74e75f",
  "info-8bit-topdown": "59cc038d54294f74d385152e735a641e3196486be31e1bc27ee3c034fe19855e",
  "rle4-delta-absolute": "a3dcc180c58e6d959bf0e0025ec0f4770b23d0a2c9728c3f965c05d182a155f5",
  "rle4-dith": "2883e7e29bef8863128cc091aeef044a59477e71deaeaeaee3721f9755dbbee9",
  "rle4-v5-early-eof": "3b57e4b7d10eee3ab56d1a176167924d0d9de3cb5abcebbe3e555ffce5221567",
  "rle8-delta-eol-eof": "41211807159f1343f76a53e437bc2a7f60570bc359038f196318737298825881",
  "rle8-dith": "0450711f447791176d84777dae947a3ac7216b17a138e23da04c8294c4a34db4",
  "rle8-no-end-marker": "3b17c9f1e7be710190955e20ba4290caad441ebd05d5a83db76ade63b48fa73b",
  "rle8-overlong-run": "307258a861ebc85361c0e5d55f4733cec7dc828b9efeca0db91badb98517fbb2",
  "rle8-short-palette": "f4f3ca67b7697281c9a6605f93d14dab6c6c2d85c3344b6bcb68f2d092aab5a6",
  "v2-32bit-bitfields": "67d81e94ad706873ab35ed9b674b4e772975cc1b5996ecd624d05c437d06a116",
  "v3-16bit-4444": "8d6480eb1927bebe02a9606fd477e285741c39d5f51d6e5875b9a1e67a6406fd",
  "v3-32bit-argb": "60ea8e27accdc074e057c075b6a45832e26a2b61c72b6a042aabafc6c2e17af9",
  "v4-16bit-3-7-6": "e97608e2142425c946870e49f8d9dd4eabfb7d30bdcc4baac4ecef4a4756ec45",
  "v4-32bit-argb": "4666adb03d813285cabc630e005d7b8803aaa949473629f1b452ab6ea468ab89",
  "v4-32bit-zero-alpha": "5ede155f3676b9682c477a4fd94b3951b81f709b766b3ad1f6df559498360714",
  "v5-16bit-1-bit-channels": "66eed0c27473bc90c545687862b6f16f1d9fcf04d1433665cfed331180a866ba",
  "v5-16bit-1555": "2d51e73e49cd713e8a9daee62ffdf4ebf103c509c8bb90fdae20d62e10a6033f",
  "v5-32bit-10-10-10-2": "14bd9865b7dc6684e015847b4ab126bb6df202dcce3f2e7601d646698aafad16",
  "v5-32bit-rgb-alpha-ignored": "4ab379585e667a02757899e040a55031515a498f937682e292432515fe0bbbb3",
  "v5-32bit-xbgr-888": "f5b5a6e1ca1dd1d352d8e49c115659fba56ab774cd98139e070e273278a2e2c6",
  "v5-8bit": "debe4add90e5536389457a45fffb91599ca1cc234a46f02ab5f978b67f0c0c35",
};

async function sha256(data: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data as Uint8Array<ArrayBuffer>));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

const args = process.argv.slice(2);
const writeTo = args[args.indexOf("--write") + 1];
if (args.includes("--write")) {
  await mkdir(writeTo, { recursive: true });
  for (const [name, build] of Object.entries(SYNTHETIC)) await writeFile(writeTo + "/" + name + ".bmp", build());
  console.log("wrote " + Object.keys(SYNTHETIC).length + " files to " + writeTo);
} else {
  const oracleDir = new URL("../../oracle/", import.meta.url);
  const manifest = JSON.parse(new TextDecoder().decode(await readFile(new URL("manifest.json", oracleDir)))) as {
    inputs: Record<string, { image?: { rgba_sha256: string } }>;
  };
  const checks: [name: string, bytes: Uint8Array, expected: string | undefined, runs: number][] = [];
  for (const name of ["photo.bmp", "alpha.bmp"])
    checks.push([name, new Uint8Array(await readFile(new URL("inputs/" + name, oracleDir))), manifest.inputs[name].image?.rgba_sha256, 50]);
  for (const [name, build] of Object.entries(SYNTHETIC)) checks.push([name, build(), EXPECTED[name], 5]);

  let pass = 0;
  let fail = 0;
  for (const [name, bytes, expected, repeat] of checks) {
    let got: string;
    const times: number[] = [];
    try {
      decodeBmp(bytes);
      for (let i = 0; i < repeat; i++) {
        const t = performance.now();
        decodeBmp(bytes);
        times.push(performance.now() - t);
      }
      const image = decodeBmp(bytes);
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
  console.log("bmp: " + pass + " pass, " + fail + " fail");
  if (fail) process.exitCode = 1;
}
