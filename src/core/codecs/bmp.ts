/**
 * output.rs encode_bmp: the most compact exact BMP. Opaque images with at most 256 colours become
 * 1-, 4- or 8-bit palettized BMPs, run-length encoded (RLE4/RLE8) when that is smaller; others go
 * through the image crate's encoder as 24-bit BGR (opaque) or 32-bit BGRA with a V4 header.
 * Byte-identical to dith v0.8.1.
 */

import type { Image } from "../types.ts";
import { pngLayout } from "./png.ts";

/** output.rs palette_indices: the palette index of every pixel (palette entries packed as RGBA little-endian words). */
export function paletteIndices(img: Image, palette: Uint32Array): Uint8Array {
  const index = new Map<number, number>();
  for (let i = 0; i < palette.length && i < 256; i++) index.set(palette[i], i);
  const words = new Uint32Array(img.data.buffer, img.data.byteOffset, img.width * img.height);
  const out = new Uint8Array(words.length);
  let last = palette.length ? palette[0] : 0;
  let lastIndex = 0;
  for (let p = 0; p < words.length; p++) {
    const px = words[p];
    if (px !== last) {
      last = px;
      lastIndex = index.get(px) ?? 0;
    }
    out[p] = lastIndex;
  }
  return out;
}

class Bytes {
  buf = new Uint8Array(1024);
  length = 0;
  push(...values: number[]): void {
    this.reserve(values.length);
    for (const v of values) this.buf[this.length++] = v;
  }
  pushSlice(values: Uint8Array): void {
    this.reserve(values.length);
    this.buf.set(values, this.length);
    this.length += values.length;
  }
  reserve(n: number): void {
    if (this.length + n <= this.buf.length) return;
    const next = new Uint8Array(Math.max(this.buf.length * 2, this.length + n));
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
  }
  bytes(): Uint8Array {
    return this.buf.slice(0, this.length);
  }
}

function pushLiteral(out: Bytes, row: Uint8Array, from: number, to: number, nibbles: boolean): void {
  const size = nibbles ? 254 : 255;
  for (let start = from; start < to; start += size) {
    const end = Math.min(start + size, to);
    const n = end - start;
    const absolute = nibbles && n >= 4 ? n & ~1 : !nibbles && n >= 3 ? n : 0;
    if (absolute > 0) {
      out.push(0, absolute);
      if (nibbles) {
        for (let k = start; k < start + absolute; k += 2) out.push((row[k] << 4) | row[k + 1]);
      } else {
        out.pushSlice(row.subarray(start, start + absolute));
      }
      if (out.length % 2 === 1) out.push(0);
    }
    const step = nibbles ? 2 : 1;
    for (let k = start + absolute; k < end; k += step) {
      const len = Math.min(step, end - k);
      const second = nibbles && len > 1 ? row[k + 1] : 0;
      out.push(len, (row[k] << (nibbles ? 4 : 0)) | second);
    }
  }
}

/**
 * output.rs bmp_rle: BMP run-length encoding of rows of palette indices, RLE4 when nibbles
 * (indices below 16) else RLE8. A run is taken when it beats the literal bytes it replaces.
 */
function bmpRle(rows: Uint8Array[], nibbles: boolean): Uint8Array {
  const split = nibbles ? 8 : 5;
  const fresh = nibbles ? 4 : 2;
  const out = new Bytes();
  rows.forEach((row, y) => {
    if (y > 0) out.push(0, 0);
    let literal = 0;
    let i = 0;
    while (i < row.length) {
      let run = 1;
      for (;;) {
        const at = i + run;
        const extends_ = at < row.length && run < 255 && (nibbles ? run < 2 || row[at] === row[at - 2] : row[at] === row[i]);
        if (!extends_) break;
        run++;
      }
      if (run >= (literal < i ? split : fresh)) {
        pushLiteral(out, row, literal, i, nibbles);
        const second = nibbles && run > 1 ? row[i + 1] : 0;
        out.push(run, nibbles ? (row[i] << 4) | second : row[i]);
        i += run;
        literal = i;
      } else {
        i++;
      }
    }
    pushLiteral(out, row, literal, row.length, nibbles);
  });
  out.push(0, 1);
  return out.bytes();
}

function u16(out: Bytes, v: number): void {
  out.push(v & 255, (v >>> 8) & 255);
}

function u32(out: Bytes, v: number): void {
  out.push(v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255);
}

/** output.rs encode_indexed_bmp: a bottom-up palettized BMP, uncompressed or RLE when smaller (never RLE for a black-then-white palette). */
function encodeIndexedBmp(img: Image, palette: Uint32Array): Uint8Array {
  const width = img.width;
  const indices = paletteIndices(img, palette);
  const rows: Uint8Array[] = [];
  for (let y = img.height - 1; y >= 0; y--) rows.push(indices.subarray(y * width, (y + 1) * width));

  let depth = palette.length <= 2 ? 1 : palette.length <= 16 ? 4 : 8;
  const perByte = 8 / depth;
  const rowLen = Math.ceil(Math.ceil(width / perByte) / 4) * 4;
  const raw = new Uint8Array(rowLen * img.height);
  rows.forEach((row, r) => {
    const o = r * rowLen;
    for (let x = 0; x < row.length; x++) raw[o + Math.floor(x / perByte)] |= row[x] << (8 - depth * ((x % perByte) + 1));
  });
  const nibbles = palette.length <= 16;
  const blackWhite = palette.length === 2 && (palette[0] & 0xffffff) === 0 && (palette[1] & 0xffffff) === 0xffffff;
  const rle = bmpRle(rows, nibbles);
  let compression = 0;
  let data: Uint8Array = raw;
  if (rle.length < raw.length && !blackWhite) {
    depth = nibbles ? 4 : 8;
    compression = nibbles ? 2 : 1;
    data = rle;
  }

  const pixelOffset = 14 + 40 + palette.length * 4;
  const out = new Bytes();
  out.push(0x42, 0x4d);
  u32(out, pixelOffset + data.length);
  u32(out, 0);
  u32(out, pixelOffset);
  u32(out, 40);
  u32(out, img.width);
  u32(out, img.height);
  u16(out, 1);
  u16(out, depth);
  u32(out, compression);
  u32(out, data.length);
  out.push(0, 0, 0, 0, 0, 0, 0, 0);
  u32(out, palette.length);
  u32(out, 0);
  for (const c of palette) out.push((c >>> 16) & 255, (c >>> 8) & 255, c & 255, 0);
  out.pushSlice(data);
  return out.bytes();
}

/** image::codecs::bmp::BmpEncoder for Rgb8 (BITMAPINFOHEADER, BGR) or Rgba8 (V4 header with bitfields, BGRA). */
function encodeTruecolorBmp(img: Image, alpha: boolean): Uint8Array {
  const { width, height, data } = img;
  const bpp = alpha ? 4 : 3;
  const dibSize = alpha ? 108 : 40;
  const paddedRow = Math.ceil((width * bpp) / 4) * 4;
  const imageSize = paddedRow * height;
  const out = new Bytes();
  out.reserve(14 + dibSize + imageSize);
  out.push(0x42, 0x4d);
  u32(out, 14 + dibSize + imageSize);
  u16(out, 0);
  u16(out, 0);
  u32(out, 14 + dibSize);
  u32(out, dibSize);
  u32(out, width);
  u32(out, height);
  u16(out, 1);
  u16(out, bpp * 8);
  u32(out, alpha ? 3 : 0);
  u32(out, imageSize);
  u32(out, 0);
  u32(out, 0);
  u32(out, 0);
  u32(out, 0);
  if (alpha) {
    u32(out, 0xff << 16);
    u32(out, 0xff << 8);
    u32(out, 0xff);
    u32(out, 0xff000000);
    u32(out, 0x73524742);
    for (let k = 0; k < 12; k++) u32(out, 0);
  }
  const buf = out.buf;
  let o = out.length;
  for (let y = height - 1; y >= 0; y--) {
    const rowStart = o;
    for (let x = 0; x < width; x++) {
      const s = (y * width + x) * 4;
      buf[o++] = data[s + 2];
      buf[o++] = data[s + 1];
      buf[o++] = data[s];
      if (alpha) buf[o++] = data[s + 3];
    }
    while (o - rowStart < paddedRow) buf[o++] = 0;
  }
  out.length = o;
  return out.bytes();
}

/** output.rs encode_bmp. */
export function encodeBmp(img: Image): Uint8Array {
  const layout = pngLayout([img]);
  if (layout.kind === "indexed" && layout.palette.every((c) => c >>> 24 === 255)) return encodeIndexedBmp(img, layout.palette);
  return encodeTruecolorBmp(img, layout.kind !== "rgb");
}
