/**
 * output.rs encode_tiff: a Deflate-compressed baseline TIFF in the smallest exact layout: 1-bit
 * bilevel when every pixel is opaque black or white, 8-bit gray when opaque and colourless, RGB
 * when opaque, else RGBA with unassociated alpha. Bilevel strips use deflate.ts exactly as dith
 * v0.8.1 does (byte-identical files); 8-bit strips, which v0.8.1 compressed with flate2 at its
 * best level, use deflate.ts too, so they decode to the same pixels.
 */

import type { Image } from "../types.ts";
import { EFFORT_DEFAULT, zlibCompress } from "./deflate.ts";

/** Raw bytes per strip (rounded up to whole rows), the tiff crate's split. */
const STRIP_BYTES = 1_000_000;
const SHORT = 3;
const LONG = 4;
const RATIONAL = 5;

export function encodeTiff(img: Image): Uint8Array {
  const { width, height } = img;
  const px = img.data;
  const n = width * height;
  let opaque = true;
  let gray = true;
  let bilevelValues = true;
  for (let p = 0; p < n * 4; p += 4) {
    if (px[p + 3] !== 255) opaque = false;
    if (px[p] !== px[p + 1] || px[p + 1] !== px[p + 2]) gray = false;
    if (px[p] !== 0 && px[p] !== 255) bilevelValues = false;
  }
  gray &&= opaque;
  let bits: number;
  let samples: number;
  let data: Uint8Array;
  if (gray && bilevelValues) {
    const rowBytes = Math.ceil(width / 8);
    data = new Uint8Array(rowBytes * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) data[y * rowBytes + (x >> 3)] |= (px[(y * width + x) * 4] & 1) << (7 - (x & 7));
    }
    bits = 1;
    samples = 1;
  } else if (gray) {
    data = new Uint8Array(n);
    for (let p = 0; p < n; p++) data[p] = px[p * 4];
    bits = 8;
    samples = 1;
  } else if (opaque) {
    data = new Uint8Array(n * 3);
    for (let p = 0; p < n; p++) {
      data[p * 3] = px[p * 4];
      data[p * 3 + 1] = px[p * 4 + 1];
      data[p * 3 + 2] = px[p * 4 + 2];
    }
    bits = 8;
    samples = 3;
  } else {
    data = px.slice(0, n * 4);
    bits = 8;
    samples = 4;
  }
  const rowBytes = Math.floor(data.length / Math.max(height, 1));
  const rowsPerStrip = Math.min(Math.ceil(STRIP_BYTES / Math.max(rowBytes, 1)), Math.max(height, 1));
  const stripSize = Math.max(rowsPerStrip * rowBytes, 1);

  const strips: Uint8Array[] = [];
  const offsets: number[] = [];
  const lengths: number[] = [];
  let size = 8;
  for (let start = 0; start < data.length; start += stripSize) {
    const compressed = zlibCompress(data.subarray(start, Math.min(start + stripSize, data.length)), rowBytes, EFFORT_DEFAULT);
    offsets.push(size);
    lengths.push(compressed.length);
    strips.push(compressed);
    size += compressed.length;
  }
  size += size & 1;

  const tags: [number, number, number[]][] = [
    [256, LONG, [width]],
    [257, LONG, [height]],
    [258, SHORT, Array.from({ length: samples }, () => bits)],
    [259, SHORT, [8]],
    [262, SHORT, [samples < 3 ? 1 : 2]],
    [273, LONG, offsets],
    [277, SHORT, [samples]],
    [278, LONG, [rowsPerStrip]],
    [279, LONG, lengths],
    [282, RATIONAL, [1, 1]],
    [283, RATIONAL, [1, 1]],
    [296, SHORT, [1]],
  ];
  if (samples === 4) tags.push([338, SHORT, [2]]);
  const ifd = size;
  const external = ifd + 2 + tags.length * 12 + 4;
  let extraSize = 0;
  for (const [, kind, values] of tags) {
    const bytes = values.length * (kind === SHORT ? 2 : 4);
    if (bytes > 4) extraSize += bytes;
  }
  const out = new Uint8Array(external + extraSize);
  const view = new DataView(out.buffer);
  out.set([0x49, 0x49, 0x2a, 0]);
  view.setUint32(4, ifd, true);
  let o = 8;
  for (const strip of strips) {
    out.set(strip, o);
    o += strip.length;
  }
  o = ifd;
  view.setUint16(o, tags.length, true);
  o += 2;
  let extra = external;
  for (const [tag, kind, values] of tags) {
    view.setUint16(o, tag, true);
    view.setUint16(o + 2, kind, true);
    view.setUint32(o + 4, kind === RATIONAL ? values.length / 2 : values.length, true);
    const bytes = values.length * (kind === SHORT ? 2 : 4);
    let at = o + 8;
    if (bytes > 4) {
      view.setUint32(o + 8, extra, true);
      at = extra;
      extra += bytes;
    }
    for (const v of values) {
      if (kind === SHORT) {
        view.setUint16(at, v, true);
        at += 2;
      } else {
        view.setUint32(at, v, true);
        at += 4;
      }
    }
    o += 12;
  }
  return out;
}
