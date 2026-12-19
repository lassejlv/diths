/**
 * PNG decode (every colour type, bit depth and Adam7, converted to RGBA8 exactly as dith's
 * image crate does) and encode (output.rs PngLayout: indexed at the smallest bit depth when the
 * image has at most 256 RGBA colours, else RGB or RGBA).
 *
 * Indexed images are byte-identical to dith v0.8.1 (deflate.ts at the default effort, no filter).
 * RGB and RGBA images, which v0.8.1 wrote through the png crate and miniz_oxide, use the png
 * crate's adaptive row filters with deflate.ts, so they decode to the same pixels.
 */

import { DithError } from "../errors.ts";
import type { Image } from "../types.ts";
import { crc32 } from "./crc32.ts";
import { EFFORT_DEFAULT, zlibCompress, type Effort } from "./deflate.ts";
import { zlibDecompress } from "./zlib.ts";

/** image's default Limits::max_alloc. */
const MAX_ALLOC = 512 * 1024 * 1024;

const PNG_SIGNATURE: Uint8Array = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);

function bad(reason: string): never {
  throw new DithError("INVALID_ARGUMENT", `invalid argument 'input': not a valid PNG (${reason})`, "Pass PNG, JPEG, GIF or WebP bytes, or RGBA pixels.");
}

export function isPng(bytes: Uint8Array): boolean {
  return bytes.length > 8 && PNG_SIGNATURE.every((b, i) => bytes[i] === b);
}

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const ADAM7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
];

function unfilter(data: Uint8Array, offset: number, rowBytes: number, rows: number, bpp: number): Uint8Array {
  const out = new Uint8Array(rowBytes * rows);
  const stride = rowBytes + 1;
  for (let y = 0; y < rows; y++) {
    const rowStart = offset + y * stride;
    const type = data[rowStart];
    const src = rowStart + 1;
    const o = y * rowBytes;
    const up = o - rowBytes;
    if (type === 0) {
      out.set(data.subarray(src, src + rowBytes), o);
    } else if (type === 1) {
      for (let x = 0; x < bpp && x < rowBytes; x++) out[o + x] = data[src + x];
      for (let x = bpp; x < rowBytes; x++) out[o + x] = data[src + x] + out[o + x - bpp];
    } else if (type === 2) {
      if (y === 0) out.set(data.subarray(src, src + rowBytes), o);
      else for (let x = 0; x < rowBytes; x++) out[o + x] = data[src + x] + out[up + x];
    } else if (type === 3) {
      if (y === 0) {
        for (let x = 0; x < bpp && x < rowBytes; x++) out[o + x] = data[src + x];
        for (let x = bpp; x < rowBytes; x++) out[o + x] = data[src + x] + (out[o + x - bpp] >> 1);
      } else {
        for (let x = 0; x < bpp && x < rowBytes; x++) out[o + x] = data[src + x] + (out[up + x] >> 1);
        for (let x = bpp; x < rowBytes; x++) out[o + x] = data[src + x] + ((out[o + x - bpp] + out[up + x]) >> 1);
      }
    } else if (type === 4) {
      if (y === 0) {
        for (let x = 0; x < bpp && x < rowBytes; x++) out[o + x] = data[src + x];
        for (let x = bpp; x < rowBytes; x++) out[o + x] = data[src + x] + out[o + x - bpp];
      } else {
        for (let x = 0; x < bpp && x < rowBytes; x++) out[o + x] = data[src + x] + out[up + x];
        for (let x = bpp; x < rowBytes; x++) {
          const a = out[o + x - bpp];
          const b = out[up + x];
          const c = out[up + x - bpp];
          const p = a + b - c;
          const pa = p >= a ? p - a : a - p;
          const pb = p >= b ? p - b : b - p;
          const pc = p >= c ? p - c : c - p;
          out[o + x] = data[src + x] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
        }
      }
    } else {
      bad(`filter type ${type}`);
    }
  }
  return out;
}

/** PNG header fields needed to decode a frame's zlib-compressed scanlines into RGBA8. */
export interface PngRasterSpec {
  width: number;
  height: number;
  depth: number;
  colorType: number;
  interlace: number;
  palette?: Uint8Array;
  trns?: Uint8Array;
}

/** Decode zlib-compressed PNG scanline chunks for one image or APNG subframe into RGBA8. */
export function decodePngRaster(spec: PngRasterSpec, chunks: readonly Uint8Array[]): Image {
  const { width, height, depth, colorType, interlace, palette, trns } = spec;
  const channels = CHANNELS[colorType];
  if (!width || !height || !channels || ![1, 2, 4, 8, 16].includes(depth)) bad("header");
  if (colorType === 3 && !palette) bad("missing PLTE");
  // ImageReader::decode reserves the decoder's buffer against image's default 512 MiB limit: png's
  // EXPAND output, 8 or 16 bits per sample, palettes as RGB and tRNS as an alpha channel.
  const outChannels = colorType === 3 ? (trns ? 4 : 3) : trns && (colorType === 0 || colorType === 2) ? channels + 1 : channels;
  if (width * height * outChannels * (depth === 16 ? 2 : 1) > MAX_ALLOC) bad("memory limit exceeded");
  let totalLen = 0;
  for (const c of chunks) totalLen += c.length;
  const zdata = new Uint8Array(totalLen);
  for (let i = 0, o = 0; i < chunks.length; o += chunks[i].length, i++) zdata.set(chunks[i], o);
  const bitsPerPixel = channels * depth;
  const bpp = Math.max(1, bitsPerPixel >> 3);
  const raw = zlibDecompress(zdata, height * (Math.ceil((width * bitsPerPixel) / 8) + 1));
  const out = new Uint8Array(width * height * 4);
  const max = (1 << depth) - 1;
  // png's EXPAND: low-depth gray scales to 8 bits, palettes expand, tRNS becomes alpha.
  const scale = depth < 8 && colorType === 0 ? 255 / max : 1;
  const key16 = (i: number) => (trns && trns.length >= i * 2 + 2 ? (trns[i * 2] << 8) | trns[i * 2 + 1] : -1);
  const to8 = (v: number) => (depth === 16 ? Math.floor((v + 128) / 257) : v * scale);
  const sample = (row: Uint8Array, rowOff: number, x: number, c: number) => {
    if (depth === 8) return row[rowOff + x * channels + c];
    if (depth === 16) return (row[rowOff + (x * channels + c) * 2] << 8) | row[rowOff + (x * channels + c) * 2 + 1];
    const bit = (x * channels + c) * depth;
    return (row[rowOff + (bit >> 3)] >> (8 - depth - (bit & 7))) & max;
  };
  const put = (row: Uint8Array, rowOff: number, x: number, dst: number) => {
    switch (colorType) {
      case 0: {
        const v = sample(row, rowOff, x, 0);
        const g = to8(v);
        out[dst] = out[dst + 1] = out[dst + 2] = g;
        out[dst + 3] = v === key16(0) ? 0 : 255;
        break;
      }
      case 2: {
        const r = sample(row, rowOff, x, 0), g = sample(row, rowOff, x, 1), b = sample(row, rowOff, x, 2);
        out[dst] = to8(r);
        out[dst + 1] = to8(g);
        out[dst + 2] = to8(b);
        out[dst + 3] = r === key16(0) && g === key16(1) && b === key16(2) ? 0 : 255;
        break;
      }
      case 3: {
        const i = sample(row, rowOff, x, 0);
        if (i * 3 + 2 >= palette!.length) bad("palette index out of range");
        out[dst] = palette![i * 3];
        out[dst + 1] = palette![i * 3 + 1];
        out[dst + 2] = palette![i * 3 + 2];
        out[dst + 3] = trns && i < trns.length ? trns[i] : 255;
        break;
      }
      case 4: {
        const g = to8(sample(row, rowOff, x, 0));
        out[dst] = out[dst + 1] = out[dst + 2] = g;
        out[dst + 3] = to8(sample(row, rowOff, x, 1));
        break;
      }
      default: {
        for (let c = 0; c < 4; c++) out[dst + c] = to8(sample(row, rowOff, x, c));
      }
    }
  };
  if (!interlace) {
    const rowBytes = Math.ceil((width * bitsPerPixel) / 8);
    if (raw.length < height * (rowBytes + 1)) bad("too little image data");
    const px = unfilter(raw, 0, rowBytes, height, bpp);
    if (depth === 8 && colorType === 6) {
      out.set(px);
    } else if (depth === 8 && colorType === 2 && !trns) {
      for (let s = 0, d = 0, end = px.length; s < end; s += 3, d += 4) {
        out[d] = px[s];
        out[d + 1] = px[s + 1];
        out[d + 2] = px[s + 2];
        out[d + 3] = 255;
      }
    } else if (colorType === 3) {
      const palCount = Math.floor(palette!.length / 3);
      const palRgba = new Uint32Array(palCount);
      for (let i = 0; i < palCount; i++) {
        const a = trns && i < trns.length ? trns[i] : 255;
        palRgba[i] = (palette![i * 3] | (palette![i * 3 + 1] << 8) | (palette![i * 3 + 2] << 16) | (a << 24)) >>> 0;
      }
      const out32 = new Uint32Array(out.buffer);
      if (depth === 8) {
        for (let i = 0, end = width * height; i < end; i++) {
          const idx = px[i];
          if (idx >= palCount) bad("palette index out of range");
          out32[i] = palRgba[idx];
        }
      } else {
        const mask = (1 << depth) - 1;
        const perByte = 8 / depth;
        for (let y = 0; y < height; y++) {
          const rowOff = y * rowBytes;
          const dstRow = y * width;
          for (let x = 0; x < width; x++) {
            const byte = px[rowOff + (x / perByte | 0)];
            const shift = 8 - depth - ((x % perByte) * depth);
            const idx = (byte >>> shift) & mask;
            if (idx >= palCount) bad("palette index out of range");
            out32[dstRow + x] = palRgba[idx];
          }
        }
      }
    } else {
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) put(px, y * rowBytes, x, (y * width + x) * 4);
    }
  } else {
    let offset = 0;
    for (const [x0, y0, dx, dy] of ADAM7) {
      const pw = Math.ceil((width - x0) / dx);
      const ph = Math.ceil((height - y0) / dy);
      if (pw <= 0 || ph <= 0) continue;
      const rowBytes = Math.ceil((pw * bitsPerPixel) / 8);
      if (raw.length < offset + ph * (rowBytes + 1)) bad("too little image data");
      const px = unfilter(raw, offset, rowBytes, ph, bpp);
      offset += ph * (rowBytes + 1);
      for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) put(px, y * rowBytes, x, ((y0 + y * dy) * width + x0 + x * dx) * 4);
    }
  }
  return { width, height, data: out };
}

/** Decode a PNG to RGBA8 (the first frame of an APNG, as image::load_from_memory does). */
export function decodePng(bytes: Uint8Array): Image {
  if (!isPng(bytes)) bad("signature");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0, height = 0, depth = 0, colorType = 0, interlace = 0;
  let palette: Uint8Array | undefined;
  let trns: Uint8Array | undefined;
  const idat: Uint8Array[] = [];
  for (let pos = 8; pos + 8 <= bytes.length; ) {
    const len = view.getUint32(pos);
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
    const body = bytes.subarray(pos + 8, pos + 8 + len);
    if (body.length !== len) bad("truncated chunk");
    if (type === "IHDR") {
      width = view.getUint32(pos + 8);
      height = view.getUint32(pos + 12);
      depth = body[8];
      colorType = body[9];
      interlace = body[12];
    } else if (type === "PLTE") palette = body;
    else if (type === "tRNS") trns = body;
    else if (type === "IDAT") idat.push(body);
    else if (type === "IEND") break;
    pos += 12 + len;
  }
  return decodePngRaster({ width, height, depth, colorType, interlace, palette, trns }, idat);
}

/** output.rs PngLayout: an RGBA palette (translucent entries first) when one fits, else RGB or RGBA. */
export type PngLayout = { kind: "indexed"; palette: Uint32Array } | { kind: "rgb" } | { kind: "rgba" };

/** PngLayout::for_images over one image or every frame of an animation. */
export function pngLayout(images: readonly Image[]): PngLayout {
  const palette: number[] = [];
  const seen = new Map<number, number>();
  let opaque = true;
  let indexable = true;
  for (const img of images) {
    const words = new Uint32Array(img.data.buffer, img.data.byteOffset, img.data.byteLength >> 2);
    let last = -1;
    for (let i = 0; i < words.length; i++) {
      const px = words[i];
      if (px === last) continue;
      last = px;
      opaque &&= px >>> 24 === 255;
      if (indexable && !seen.has(px)) {
        indexable = palette.length < 256;
        if (indexable) seen.set(px, palette.length);
        palette.push(px);
      }
    }
    if (!indexable && !opaque) break;
  }
  if (indexable && palette.length) {
    const translucent = palette.filter((px) => px >>> 24 !== 255);
    return { kind: "indexed", palette: Uint32Array.from([...translucent, ...palette.filter((px) => px >>> 24 === 255)]) };
  }
  return opaque ? { kind: "rgb" } : { kind: "rgba" };
}

export function bitDepth(layout: PngLayout): number {
  if (layout.kind !== "indexed") return 8;
  const n = layout.palette.length;
  return n <= 2 ? 1 : n <= 4 ? 2 : n <= 16 ? 4 : 8;
}

/** One PNG chunk: length, type, data and CRC. */
export function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const c = new Uint8Array(12 + data.length);
  const v = new DataView(c.buffer);
  v.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) c[4 + i] = type.charCodeAt(i);
  c.set(data, 8);
  v.setUint32(8 + data.length, crc32(c, 4, 8 + data.length));
  return c;
}

export function chunk(out: Uint8Array[], type: string, data: Uint8Array): void {
  out.push(pngChunk(type, data));
}

/** PNG scanlines with a filter-type 0 byte before each row. */
export function pngScanlines(img: Image, layout: PngLayout): Uint8Array {
  const { width, height, data } = img;
  if (layout.kind === "indexed") {
    const depth = bitDepth(layout);
    const rowBytes = 1 + Math.ceil((width * depth) / 8);
    const out = new Uint8Array(rowBytes * height);
    const index = new Map<number, number>();
    layout.palette.forEach((px, i) => index.set(px, i));
    const words = new Uint32Array(data.buffer, data.byteOffset, data.byteLength >> 2);
    let last = layout.palette[0];
    let lastIndex = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const px = words[y * width + x];
        if (px !== last) {
          last = px;
          lastIndex = index.get(px) ?? 0;
        }
        const bit = x * depth;
        out[y * rowBytes + 1 + (bit >> 3)] |= lastIndex << (8 - depth - (bit & 7));
      }
    }
    return out;
  }
  const channels = layout.kind === "rgb" ? 3 : 4;
  const rowBytes = 1 + width * channels;
  const out = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const s = (y * width + x) * 4;
      const d = y * rowBytes + 1 + x * channels;
      out[d] = data[s];
      out[d + 1] = data[s + 1];
      out[d + 2] = data[s + 2];
      if (channels === 4) out[d + 3] = data[s + 3];
    }
  }
  return out;
}

/** Signature, IHDR, and PLTE/tRNS for indexed layouts. */
export function pngHeader(width: number, height: number, layout: PngLayout): Uint8Array[] {
  const parts: Uint8Array[] = [PNG_SIGNATURE];
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr[8] = bitDepth(layout);
  ihdr[9] = layout.kind === "indexed" ? 3 : layout.kind === "rgb" ? 2 : 6;
  chunk(parts, "IHDR", ihdr);
  if (layout.kind === "indexed") {
    const plte = new Uint8Array(layout.palette.length * 3);
    const alphas: number[] = [];
    layout.palette.forEach((px, i) => {
      plte[i * 3] = px & 255;
      plte[i * 3 + 1] = (px >>> 8) & 255;
      plte[i * 3 + 2] = (px >>> 16) & 255;
    });
    for (const px of layout.palette) {
      if (px >>> 24 === 255) break;
      alphas.push(px >>> 24);
    }
    chunk(parts, "PLTE", plte);
    if (alphas.length) chunk(parts, "tRNS", Uint8Array.from(alphas));
  }
  return parts;
}

/** Concatenate byte arrays. */
export function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/**
 * The png crate's Filter::Adaptive, in place on scanlines that carry a filter-type byte per row:
 * each row takes whichever of Up, Sub, Average and Paeth has the smallest sum of |byte as i8|,
 * the later filter winning ties, stopping at the first that sums to zero.
 */
function adaptiveFilter(scanlines: Uint8Array, stride: number, bpp: number): void {
  const len = stride - 1;
  if (len <= 0) return;
  const rows = scanlines.length / stride;
  const raw = scanlines.slice();
  const zero = new Uint8Array(len);
  let trial = new Uint8Array(len);
  let best = new Uint8Array(len);
  for (let y = 0; y < rows; y++) {
    const cur = y * stride + 1;
    const prev = (y - 1) * stride + 1;
    const up = y > 0 ? raw : zero;
    const u = y > 0 ? prev : 0;
    let min = Infinity;
    let choice = 0;
    for (const filter of [2, 1, 3, 4]) {
      let sum = 0;
      for (let x = 0; x < len; x++) {
        const a = x >= bpp ? raw[cur + x - bpp] : 0;
        const b = up[u + x];
        const c = x >= bpp ? up[u + x - bpp] : 0;
        let predicted: number;
        if (filter === 2) predicted = b;
        else if (filter === 1) predicted = a;
        else if (filter === 3) predicted = (a + b) >> 1;
        else {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          predicted = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        }
        const v = (raw[cur + x] - predicted) & 255;
        trial[x] = v;
        sum += v < 128 ? v : 256 - v;
      }
      if (sum <= min) {
        min = sum;
        choice = filter;
        const t = best;
        best = trial;
        trial = t;
        if (sum === 0) break;
      }
    }
    scanlines[cur - 1] = choice;
    scanlines.set(best, cur);
  }
}

/** Bytes per complete pixel for the png crate's filters. */
export function filterBpp(layout: PngLayout): number {
  return layout.kind === "rgba" ? 4 : layout.kind === "rgb" ? 3 : 1;
}

/** Filtered PNG scanlines for img: unfiltered for indexed layouts, adaptive for RGB and RGBA. */
function pngImageData(img: Image, layout: PngLayout): Uint8Array {
  const scanlines = pngScanlines(img, layout);
  if (layout.kind !== "indexed") adaptiveFilter(scanlines, scanlines.length / Math.max(img.height, 1), filterBpp(layout));
  return scanlines;
}

/** output.rs encode_png_bytes: the smallest exact PNG layout, compressed with deflate.ts. */
export function encodePng(img: Image, effort: Effort = EFFORT_DEFAULT): Uint8Array {
  const layout = pngLayout([img]);
  const data = pngImageData(img, layout);
  const parts = pngHeader(img.width, img.height, layout);
  chunk(parts, "IDAT", zlibCompress(data, data.length / Math.max(img.height, 1), effort));
  chunk(parts, "IEND", new Uint8Array(0));
  return concatBytes(parts);
}
