/**
 * png_optimize.rs: the smallest lossless PNG/APNG dith can find (--optimize). Indexed palettes are
 * tried in a few orders and every image stream is re-filtered with each filter strategy; the
 * candidates are ranked by deflate.ts at its trial effort, and the best few are compressed both at
 * high effort and with Zopfli, keeping the smallest. Decodes to the same pixels as dith v0.8.1;
 * the bytes can differ because v0.8.1 also ranked candidates with miniz_oxide.
 */

import type { Image } from "../types.ts";
import { entropyQ8 } from "./huffman.ts";
import { EFFORT_HIGH, EFFORT_TRIAL, zlibCompress } from "./deflate.ts";
import { bitDepth, chunk, concatBytes, filterBpp, pngHeader, pngLayout, pngScanlines } from "./png.ts";
import { zopfliZlib } from "./zopfli.ts";

/** Filtered candidates of each ranking compressed at high effort. */
const FINALISTS = 4;

/** Per-row filter choice: one PNG filter type for every row, or a per-row heuristic. */
type Strategy = { fixed: number } | "minsum" | "entropy" | "bigrams" | "bigent";

const STRATEGIES: Strategy[] = [{ fixed: 0 }, { fixed: 1 }, { fixed: 2 }, { fixed: 3 }, { fixed: 4 }, "minsum", "entropy", "bigrams", "bigent"];

/** One image stream: unfiltered scanlines of rowLen bytes. */
interface RawStream {
  raw: Uint8Array;
  rowLen: number;
}

function filterRow(kind: number, bpp: number, raw: Uint8Array, row: number, prev: number, len: number, out: Uint8Array, at: number): void {
  out[at] = kind;
  for (let i = 0; i < len; i++) {
    const a = i >= bpp ? raw[row + i - bpp] : 0;
    const b = prev >= 0 ? raw[prev + i] : 0;
    const c = i >= bpp && prev >= 0 ? raw[prev + i - bpp] : 0;
    let predicted = 0;
    if (kind === 1) predicted = a;
    else if (kind === 2) predicted = b;
    else if (kind === 3) predicted = (a + b) >> 1;
    else if (kind === 4) {
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      predicted = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    }
    out[at + 1 + i] = (raw[row + i] - predicted) & 255;
  }
}

const pairCounts = new Uint32Array(1 << 16);
const touched: number[] = [];
const byteCounts = new Uint32Array(256);

function score(strategy: Strategy, row: Uint8Array): number {
  if (strategy === "minsum") {
    let sum = 0;
    for (let i = 1; i < row.length; i++) sum += row[i] < 128 ? row[i] : 256 - row[i];
    return sum;
  }
  if (strategy === "entropy") {
    byteCounts.fill(0);
    for (let i = 1; i < row.length; i++) byteCounts[row[i]]++;
    return entropyQ8(byteCounts);
  }
  for (let i = 1; i + 1 < row.length; i++) {
    const index = (row[i] << 8) | row[i + 1];
    if (pairCounts[index] === 0) touched.push(index);
    pairCounts[index]++;
  }
  const result = strategy === "bigrams" ? touched.length : entropyQ8(touched.map((i) => pairCounts[i]));
  for (const i of touched) pairCounts[i] = 0;
  touched.length = 0;
  return result;
}

/** apply_strategy: every row of raw filtered, with its filter type byte in front. */
function applyStrategy(strategy: Strategy, stream: RawStream, bpp: number): Uint8Array {
  const { raw, rowLen } = stream;
  const rows = rowLen ? raw.length / rowLen : 0;
  const out = new Uint8Array(rows * (rowLen + 1));
  let candidate = new Uint8Array(rowLen + 1);
  let best = new Uint8Array(rowLen + 1);
  for (let y = 0; y < rows; y++) {
    const at = y * (rowLen + 1);
    const prev = y > 0 ? (y - 1) * rowLen : -1;
    if (typeof strategy === "object") {
      filterRow(strategy.fixed, bpp, raw, y * rowLen, prev, rowLen, out, at);
      continue;
    }
    let bestScore = Infinity;
    for (let kind = 0; kind < 5; kind++) {
      filterRow(kind, bpp, raw, y * rowLen, prev, rowLen, candidate, 0);
      const s = score(strategy, candidate);
      if (s < bestScore) {
        bestScore = s;
        const t = best;
        best = candidate;
        candidate = t;
      }
    }
    out.set(best, at);
  }
  return out;
}

/**
 * palette_orders: original, most-frequent-first, darkest-first, brightest-first, and spatial
 * adjacency (greedy nearest-neighbor by horizontal+vertical co-occurrence so PNG Sub/Up/Paeth
 * filters produce tiny index deltas). Translucent entries always stay ahead for compact tRNS.
 */
function paletteOrders(palette: Uint32Array, counts: Float64Array, unpacked: readonly Uint8Array[], widths: readonly number[]): number[][] {
  const n = palette.length;
  const identity = Array.from(palette, (_, i) => i);
  const opaque = (i: number) => (palette[i] >>> 24 === 255 ? 1 : 0);
  const byCount = identity.slice().sort((a, b) => opaque(a) - opaque(b) || counts[b] - counts[a]);
  const luma = (i: number) => 2126 * (palette[i] & 255) + 7152 * ((palette[i] >>> 8) & 255) + 722 * ((palette[i] >>> 16) & 255);
  const byLumaAsc = identity.slice().sort((a, b) => opaque(a) - opaque(b) || luma(a) - luma(b));
  const byLumaDesc = identity.slice().sort((a, b) => opaque(a) - opaque(b) || luma(b) - luma(a));
  const candidates = [byCount, byLumaAsc, byLumaDesc];

  if (n >= 3 && n <= 64) {
    const adj = new Uint32Array(n * n);
    for (let s = 0; s < unpacked.length; s++) {
      const idx = unpacked[s];
      const w = widths[s];
      const h = w ? idx.length / w : 0;
      for (let y = 0; y < h; y++) {
        const row = y * w;
        for (let x = 0; x < w; x++) {
          const a = idx[row + x];
          if (x + 1 < w) {
            const b = idx[row + x + 1];
            if (a !== b) {
              adj[a * n + b]++;
              adj[b * n + a]++;
            }
          }
          if (y + 1 < h) {
            const b = idx[row + w + x];
            if (a !== b) {
              adj[a * n + b]++;
              adj[b * n + a]++;
            }
          }
        }
      }
    }
    const used = new Uint8Array(n);
    const byAdj: number[] = [];
    // Keep translucent entries first, then greedily chain opaque entries by strongest adjacency.
    for (const i of byCount) {
      if (opaque(i) === 0) {
        used[i] = 1;
        byAdj.push(i);
      }
    }
    const start = byCount.find((i) => !used[i]);
    if (start !== undefined) {
      used[start] = 1;
      byAdj.push(start);
      while (byAdj.length < n) {
        const prev = byAdj[byAdj.length - 1];
        let best = -1;
        let bestWeight = -1;
        for (let c = 0; c < n; c++) {
          if (used[c]) continue;
          const wgt = adj[prev * n + c];
          if (wgt > bestWeight || (wgt === bestWeight && (best === -1 || counts[c] > counts[best]))) {
            bestWeight = wgt;
            best = c;
          }
        }
        used[best] = 1;
        byAdj.push(best);
      }
      candidates.push(byAdj);
    }
  }

  const orders = [identity];
  for (const order of candidates) if (!orders.some((o) => o.every((v, i) => v === order[i]))) orders.push(order);
  return orders;
}

/**
 * The smallest zlib stream for each image stream: every strategy is trial-compressed, the
 * FINALISTS best are compressed at high effort, and the smallest wins. Returns the streams and
 * their total size.
 */
function bestStreams(streams: RawStream[], bpp: number): { zlib: Uint8Array[]; size: number } {
  const zlib: Uint8Array[] = [];
  let size = 0;
  for (const stream of streams) {
    const trials = STRATEGIES.map((strategy) => {
      const filtered = applyStrategy(strategy, stream, bpp);
      return { filtered, size: zlibCompress(filtered, stream.rowLen + 1, EFFORT_TRIAL).length };
    });
    const ranked = trials.map((t, i) => i).sort((a, b) => trials[a].size - trials[b].size || a - b);
    let best: Uint8Array | null = null;
    const done: Uint8Array[] = [];
    for (const i of ranked.slice(0, FINALISTS)) {
      const filtered = trials[i].filtered;
      if (done.some((d) => d.length === filtered.length && d.every((v, k) => v === filtered[k]))) continue;
      done.push(filtered);
      for (const z of [zlibCompress(filtered, stream.rowLen + 1, EFFORT_HIGH), zopfliZlib(filtered)]) {
        if (!best || z.length < best.length) best = z;
      }
    }
    zlib.push(best!);
    size += best!.length;
  }
  return { zlib, size };
}

/** Unpack depth-bit palette indices (1, 2, 4 or 8) from packed rows, one byte per pixel. */
function unpack(raw: Uint8Array, width: number, depth: number): Uint8Array {
  const perByte = 8 / depth;
  const mask = (1 << depth) - 1;
  const rowLen = Math.ceil(width / perByte);
  const rows = rowLen ? raw.length / rowLen : 0;
  const out = new Uint8Array(rows * width);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < width; x++) out[y * width + x] = (raw[y * rowLen + Math.floor(x / perByte)] >> (8 - depth * ((x % perByte) + 1))) & mask;
  }
  return out;
}

/** Pack one-byte palette indices into depth-bit rows (the inverse of unpack). */
function pack(indices: Uint8Array, width: number, depth: number): Uint8Array {
  const perByte = 8 / depth;
  const rowLen = Math.ceil(width / perByte);
  const rows = width ? indices.length / width : 0;
  const out = new Uint8Array(rows * rowLen);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < width; x++) out[y * rowLen + Math.floor(x / perByte)] |= indices[y * width + x] << (8 - depth * ((x % perByte) + 1));
  }
  return out;
}

/** An image stream of an indexed or truecolor PNG/APNG, with its frame width in pixels. */
interface ImageStream extends RawStream {
  width: number;
}

/** The chosen palette (packed RGBA words, in the order written) and each stream's zlib data. */
interface Recompressed {
  palette: Uint32Array | null;
  zlib: Uint8Array[];
}

/**
 * recompress_with(Search::Max): for indexed images, try the palette orders and keep the two whose
 * trial total is smallest; for every stream compress the best strategies at high effort; return
 * the smallest result.
 */
export function recompressMax(streams: ImageStream[], palette: Uint32Array | null, depth: number, bpp: number): Recompressed {
  if (!palette) return { palette: null, zlib: bestStreams(streams, bpp).zlib };
  const counts = new Float64Array(palette.length);
  const unpacked = streams.map((s) => unpack(s.raw, s.width, depth));
  for (const indices of unpacked) for (const i of indices) if (i < counts.length) counts[i]++;
  const widths = streams.map((s) => s.width);
  const candidates = paletteOrders(palette, counts, unpacked, widths).map((order) => {
    const newIndex = new Uint8Array(palette.length);
    order.forEach((old, i) => (newIndex[old] = i));
    const remapped = streams.map((s, k) => ({ width: s.width, rowLen: s.rowLen, raw: pack(unpacked[k].map((i) => newIndex[i]), s.width, depth) }));
    let trial = 0;
    for (const s of remapped) {
      let best = Infinity;
      for (const strategy of STRATEGIES) best = Math.min(best, zlibCompress(applyStrategy(strategy, s, bpp), s.rowLen + 1, EFFORT_TRIAL).length);
      trial += best;
    }
    return { palette: Uint32Array.from(order, (old) => palette[old]), streams: remapped, trial };
  });
  const ranked = candidates.map((_, i) => i).sort((a, b) => candidates[a].trial - candidates[b].trial || a - b);
  let best: { palette: Uint32Array; zlib: Uint8Array[]; size: number } | null = null;
  for (const i of ranked.slice(0, 2)) {
    const result = bestStreams(candidates[i].streams, bpp);
    if (!best || result.size < best.size) best = { palette: candidates[i].palette, zlib: result.zlib, size: result.size };
  }
  return { palette: best!.palette, zlib: best!.zlib };
}

/** Check if an opaque indexed palette maps cleanly to PNG grayscale (color type 0) at `depth`, eliminating the PLTE chunk. */
function grayscaleSampleMap(palette: Uint32Array, depth: number): Uint8Array | null {
  const max = (1 << depth) - 1;
  const map = new Uint8Array(palette.length);
  for (let i = 0; i < palette.length; i++) {
    const c = palette[i];
    if (c >>> 24 !== 255) return null;
    const r = c & 255;
    const g = (c >>> 8) & 255;
    const b = (c >>> 16) & 255;
    if (r !== g || g !== b) return null;
    const sample = Math.round((r * max) / 255);
    if (Math.round((sample * 255) / max) !== r) return null;
    map[i] = sample;
  }
  return map;
}

/**
 * output.rs encode_optimized_png_bytes (--optimize): searches palette order (including spatial
 * adjacency), grayscale color-type 0 when lossless, and filter strategies with Zopfli compression.
 */
export function encodeOptimizedPng(img: Image): Uint8Array {
  const layout = pngLayout([img]);
  const lines = pngScanlines(img, layout);
  const stride = img.height ? lines.length / img.height : 0;
  const rowLen = Math.max(stride - 1, 0);
  const raw = new Uint8Array(rowLen * img.height);
  for (let y = 0; y < img.height; y++) raw.set(lines.subarray(y * stride + 1, (y + 1) * stride), y * rowLen);
  const indexed = layout.kind === "indexed";
  const depth = bitDepth(layout);
  const result = recompressMax([{ raw, rowLen, width: img.width }], indexed ? layout.palette : null, depth, indexed ? 1 : filterBpp(layout));
  const parts = pngHeader(img.width, img.height, result.palette ? { kind: "indexed", palette: result.palette } : layout);
  chunk(parts, "IDAT", result.zlib[0]);
  chunk(parts, "IEND", new Uint8Array(0));
  let best = concatBytes(parts);

  // If every pixel is an exact depth-bit opaque gray (e.g. #000/#fff, gray4, gray16), try Color Type 0 (no PLTE chunk).
  if (indexed) {
    const grayMap = grayscaleSampleMap(layout.palette, depth);
    if (grayMap) {
      const grayRaw = pack(unpack(raw, img.width, depth).map((i) => grayMap[i]), img.width, depth);
      const grayZlib = bestStreams([{ raw: grayRaw, rowLen }], 1).zlib[0];
      const ihdr = new Uint8Array(13);
      const dv = new DataView(ihdr.buffer);
      dv.setUint32(0, img.width);
      dv.setUint32(4, img.height);
      ihdr[8] = depth;
      ihdr[9] = 0; // Grayscale
      const grayParts: Uint8Array[] = [Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)];
      chunk(grayParts, "IHDR", ihdr);
      chunk(grayParts, "IDAT", grayZlib);
      chunk(grayParts, "IEND", new Uint8Array(0));
      const grayBytes = concatBytes(grayParts);
      if (grayBytes.length < best.length) best = grayBytes;
    }
  }
  return best;
}
