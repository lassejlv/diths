/**
 * TIFF decode: the first IFD, as tiff 0.11.3 reads it under image 0.25.10's codecs/tiff.rs, then
 * converted to RGBA8 the way into_rgba8 does (16-bit samples to (v + 128) / 257, floats clamped and
 * rounded, missing alpha 255).
 *
 * Little and big endian; strips and tiles (partial edge tiles too); chunky and planar; no
 * compression, LZW (weezl's MSB decoder with TIFF's early change), Deflate and Adobe Deflate, and
 * PackBits; horizontal and floating-point predictors. image accepts bilevel, 8/16-bit gray, 8/16-bit
 * RGB and RGBA, 8/16-bit CMYK and 32-bit float RGB(A), and nothing else: palette, 2/4-bit and
 * gray+alpha TIFFs, YCbCr and BigTIFF are rejected. Associated and unassociated alpha are both
 * passed through unchanged (image does not un-premultiply). JPEG and CCITT Group 4 strips, which
 * image decodes, throw notPorted.
 */

import { DithError, notPorted } from "../errors.ts";
import type { Image } from "../types.ts";
import { zlibStream } from "./zlib.ts";

const SUGGESTION = "Pass PNG, JPEG, GIF, WebP, BMP or TIFF bytes, or RGBA pixels.";
/** image's default Limits::max_alloc; the output and every strip must fit inside it. */
const MAX_ALLOC = 512 * 1024 * 1024;
/** tiff's default decoding_buffer_size over size_of::<ifd::Value>(): the most values one tag may hold. */
const MAX_TAG_VALUES = (256 * 1024 * 1024) / 32;

function bad(reason: string): never {
  throw new DithError("INVALID_ARGUMENT", "invalid argument 'input': not a valid TIFF (" + reason + ")", SUGGESTION);
}

function unsupported(reason: string): never {
  throw new DithError("INVALID_ARGUMENT", "invalid argument 'input': unsupported TIFF (" + reason + ")", SUGGESTION);
}

/** image's format guess: "II*\0" or "MM\0*" (so BigTIFF is never recognized). */
export function isTiff(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  const [a, b, c, d] = bytes;
  return (a === 0x49 && b === 0x49 && c === 0x2a && d === 0) || (a === 0x4d && b === 0x4d && c === 0 && d === 0x2a);
}

/** Whether a Uint32Array word's low byte comes first on this host (it does on every engine dith targets). */
const LITTLE_ENDIAN = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1;
/** RGBA 0, 0, 0, 255 and 255, 255, 255, 255 as words in host byte order. */
const OPAQUE_BLACK = new Uint32Array(Uint8Array.of(0, 0, 0, 255).buffer)[0];
const OPAQUE_WHITE = 0xffffffff;

/** (v + 128) / 257: image's u16 to u8. */
const U16_TO_U8 = Uint8Array.from({ length: 65536 }, (_, v) => Math.floor((v + 128) / 257));

// ifd::Value variants, as far as the unsigned conversions tell them apart.
const BYTE = 0;
const SHORT = 1;
const UNSIGNED = 2;
const UNSIGNED_BIG = 3;
const IFD = 4;
const IFD_BIG = 5;
const RATIONAL = 6;
const ASCII = 7;
const LIST = 8;
const SIGNED = 9;

interface Value {
  kind: number;
  /** The number, or a rational's numerator. */
  v: number;
  /** A rational's denominator. */
  d: number;
  /** An ASCII string's characters. */
  s: string;
  list: Value[];
}

const NO_LIST: Value[] = [];

function value(kind: number, v = 0, d = 0): Value {
  return { kind, v, d, s: "", list: NO_LIST };
}

/** Type::byte_len by TIFF field type; 0 marks a type tiff skips. */
const TYPE_BYTES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4, 0, 0, 8, 8, 8];

interface Entry {
  type: number;
  count: number;
  /** File offset of the entry's 4-byte value/offset field. */
  at: number;
}

const ASCII_DECODER = new TextDecoder("utf-8", { fatal: true });

/** Decode a TIFF to RGBA8 exactly as image::load_from_memory(bytes)?.into_rgba8() does. */
export function decodeTiff(bytes: Uint8Array): Image {
  const n = bytes.length;
  if (n < 2) bad("signature not found");
  const le = bytes[0] === 0x49 && bytes[1] === 0x49;
  if (!le && !(bytes[0] === 0x4d && bytes[1] === 0x4d)) bad("signature not found");
  const need = (end: number) => {
    if (end > n) bad("unexpected end of file");
  };
  const u16 = (p: number) => {
    need(p + 2);
    return le ? bytes[p] | (bytes[p + 1] << 8) : (bytes[p] << 8) | bytes[p + 1];
  };
  const u32 = (p: number) => {
    need(p + 4);
    return (
      (le
        ? bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16) | (bytes[p + 3] << 24)
        : (bytes[p] << 24) | (bytes[p + 1] << 16) | (bytes[p + 2] << 8) | bytes[p + 3]) >>> 0
    );
  };
  const u64 = (p: number) => {
    const a = u32(p);
    const b = u32(p + 4);
    return le ? b * 0x100000000 + a : a * 0x100000000 + b;
  };

  const magic = u16(2);
  if (magic === 43) unsupported("BigTIFF");
  if (magic !== 42) bad("signature invalid");
  const ifd = u32(4);
  const entries = new Map<number, Entry>();
  const tags = u16(ifd);
  for (let i = 0, p = ifd + 2; i < tags; i++, p += 12) {
    need(p + 12);
    const type = u16(p + 2);
    if (type < TYPE_BYTES.length && TYPE_BYTES[type]) entries.set(u16(p), { type, count: u32(p + 4), at: p + 8 });
  }
  const next = u32(ifd + 2 + tags * 12);
  if (next !== 0 && next === ifd) bad("cycle in IFD offsets");

  /** Entry::val: the tag's value, read from the entry or the offset it points at. */
  const read = (e: Entry): Value => {
    const { type, count, at } = e;
    if (count === 0) return { ...value(LIST), list: [] };
    const size = count * TYPE_BYTES[type];
    if (count === 1) {
      switch (type) {
        case 1:
        case 7:
          return value(BYTE, bytes[at]);
        case 3:
          return value(SHORT, u16(at));
        case 4:
          return value(UNSIGNED, u32(at));
        case 13:
          return value(IFD, u32(at));
        case 2:
          if (bytes[at] !== 0) bad("invalid tag");
          return value(ASCII);
        case 5: {
          const off = u32(at);
          return value(RATIONAL, u32(off), u32(off + 4));
        }
        case 16:
          return value(UNSIGNED_BIG, u64(u32(at)));
        case 18:
          return value(IFD_BIG, u64(u32(at)));
        case 10:
        case 12:
        case 17:
          need(u32(at) + 8);
          return value(SIGNED);
        default:
          return value(SIGNED);
      }
    }
    if (size <= 4) {
      const list: Value[] = [];
      if (type === 2) {
        let s = "";
        for (let i = 0; i < count; i++) {
          if (bytes[at + i] > 0x7f) bad("invalid tag");
          s += String.fromCharCode(bytes[at + i]);
        }
        if (bytes[at + count - 1] !== 0) bad("invalid tag");
        return { ...value(ASCII), s: s.replace(/^\0+|\0+$/g, "") };
      }
      for (let i = 0; i < count; i++) {
        if (type === 1) list.push(value(UNSIGNED, bytes[at + i]));
        else if (type === 7) list.push(value(BYTE, bytes[at + i]));
        else if (type === 3) list.push(value(SHORT, u16(at + 2 * i)));
        else list.push(value(SIGNED));
      }
      return { ...value(LIST), list };
    }
    const off = u32(at);
    if (type === 2) {
      if (count > 256 * 1024 * 1024) bad("tag value exceeds the decoder's limits");
      need(off + count);
      let end = bytes.indexOf(0, off);
      if (end < 0 || end > off + count) end = off + count;
      let s: string;
      try {
        s = ASCII_DECODER.decode(bytes.subarray(off, end));
      } catch {
        return bad("invalid UTF-8 in a tag");
      }
      return { ...value(ASCII), s };
    }
    if (count > MAX_TAG_VALUES) bad("tag value exceeds the decoder's limits");
    need(off + size);
    const list: Value[] = [];
    const step = TYPE_BYTES[type];
    for (let i = 0, p = off; i < count; i++, p += step) {
      if (type === 1 || type === 7) list.push(value(BYTE, bytes[p]));
      else if (type === 3) list.push(value(SHORT, u16(p)));
      else if (type === 4) list.push(value(UNSIGNED, u32(p)));
      else if (type === 13) list.push(value(IFD, u32(p)));
      else if (type === 16) list.push(value(UNSIGNED_BIG, u64(p)));
      else if (type === 18) list.push(value(IFD_BIG, u64(p)));
      else if (type === 5) list.push(value(RATIONAL, u32(p), u32(p + 4)));
      else list.push(value(SIGNED));
    }
    return { ...value(LIST), list };
  };
  const find = (tag: number): Value | undefined => {
    const e = entries.get(tag);
    return e && read(e);
  };
  const toU16 = (x: Value): number => {
    if (x.kind === BYTE || x.kind === SHORT || ((x.kind === UNSIGNED || x.kind === UNSIGNED_BIG) && x.v <= 0xffff)) return x.v;
    return bad("invalid type for tag");
  };
  const toU32 = (x: Value): number => {
    if (
      x.kind === BYTE ||
      x.kind === SHORT ||
      x.kind === UNSIGNED ||
      x.kind === IFD ||
      ((x.kind === UNSIGNED_BIG || x.kind === IFD_BIG) && x.v <= 0xffffffff)
    )
      return x.v;
    return bad("invalid type for tag");
  };
  const toU64 = (x: Value): number => {
    if (x.kind <= IFD_BIG) return x.v;
    return bad("invalid type for tag");
  };
  const toU64Vec = (x: Value): number[] => {
    if (x.kind === LIST) return x.list.map(toU64);
    if (x.kind <= IFD_BIG) return [x.v];
    if (x.kind === RATIONAL) return [x.v, x.d];
    if (x.kind === ASCII) return Array.from(x.s, (c) => c.codePointAt(0)!);
    return bad("invalid type for tag");
  };
  /** find_tag_uint_vec: unsigned values that must each fit below max. */
  const findUints = (tag: number, max: number): number[] | undefined => {
    const x = find(tag);
    if (!x) return undefined;
    const list = toU64Vec(x);
    if (list.some((v) => v > max)) bad("invalid value type for tag " + tag);
    return list;
  };
  const required = (tag: number, name: string): Value => find(tag) ?? bad("required tag " + name + " not found");

  // Image::from_reader
  const width = toU32(required(256, "ImageWidth"));
  const height = toU32(required(257, "ImageLength"));
  if (width === 0 || height === 0) bad("invalid dimensions " + width + "x" + height);
  const photometricValue = find(262);
  const photometric = photometricValue ? toU16(photometricValue) : -1;
  if (photometric < 0 || photometric === 7 || photometric > 10) unsupported("unknown photometric interpretation");
  const compressionValue = find(259);
  const compression = compressionValue ? toU16(compressionValue) : 1;
  const samplesValue = find(277);
  const samples = samplesValue ? toU16(samplesValue) : 1;
  if (samples === 0) bad("samples per pixel is zero");
  const extraValue = find(338);
  let extra: number[] = [];
  if (extraValue) {
    if (extraValue.kind === LIST) extra = extraValue.list.map(toU16);
    else if (extraValue.kind === BYTE || extraValue.kind === SHORT) extra = [extraValue.v];
    else bad("invalid type for tag");
  }
  const photometricSamples = samples - extra.length;
  if (photometricSamples < 0) bad("inconsistent sizes encountered");
  const formats = findUints(339, 0xffff);
  if (formats && !formats.length) bad("invalid value type for tag SampleFormat");
  if (formats && formats.some((f) => f !== formats[0])) unsupported("mixed sample formats");
  const sampleFormat = formats ? formats[0] : 1;
  const depths = findUints(258, 0xff) ?? [1];
  if (depths.length !== samples && depths.length !== 1) bad("inconsistent sizes encountered");
  const bps = depths[0];
  if (depths.some((b) => b !== bps) || bps === 0) unsupported("inconsistent bits per sample");
  const predictorValue = find(317);
  const predictor = predictorValue ? toU16(predictorValue) : 1;
  if (predictor < 1 || predictor > 3) bad("unknown predictor " + predictor);
  const planarValue = find(284);
  const planarConfig = planarValue ? toU16(planarValue) : 1;
  if (planarConfig !== 1 && planarConfig !== 2) bad("unknown planar configuration " + planarConfig);
  const planar = planarConfig === 2;
  const chroma = findUints(530, 0xffff);
  if (chroma && chroma.length !== 2) bad("invalid count for tag YCbCrSubSampling");
  const planes = planar ? samples : 1;

  const strips = entries.has(279) && entries.has(273) && !entries.has(325) && !entries.has(324);
  const tiled = !entries.has(279) && !entries.has(273) && entries.has(325) && entries.has(324);
  if (!strips && !tiled) bad("strip and tile tags conflict");
  let chunkWidth: number;
  let chunkHeight: number;
  let offsets: number[];
  let counts: number[];
  if (strips) {
    offsets = toU64Vec(find(273)!);
    counts = toU64Vec(find(279)!);
    const rowsValue = find(278);
    chunkWidth = width;
    chunkHeight = rowsValue ? toU32(rowsValue) : height;
    if (offsets.length !== counts.length || chunkHeight === 0 || offsets.length !== (Math.floor((height - 1) / chunkHeight) + 1) * planes)
      bad("inconsistent sizes encountered");
  } else {
    chunkWidth = toU32(required(322, "TileWidth"));
    chunkHeight = toU32(required(323, "TileLength"));
    if (chunkWidth === 0 || chunkHeight === 0) bad("invalid tile size");
    offsets = toU64Vec(find(324)!);
    counts = toU64Vec(find(325)!);
    if (offsets.length !== counts.length || offsets.length !== Math.ceil(height / chunkHeight) * Math.ceil(width / chunkWidth) * planes)
      bad("inconsistent sizes encountered");
  }

  // Image::colortype, then the color types image's TiffDecoder::new maps (everything else fails).
  const alphaExtra = extra[0] === 1 || extra[0] === 2;
  let channels: number;
  let cmyk = false;
  if (photometric === 2) {
    if (photometricSamples === 3) channels = alphaExtra ? 4 : 3;
    else if (photometricSamples === 4) channels = 4;
    else return unsupported("RGB with " + samples + " samples");
    if (bps !== 8 && bps !== 16 && bps !== 32) unsupported(bps + "-bit RGB");
  } else if (photometric === 5) {
    if (photometricSamples !== 4 || alphaExtra) unsupported("CMYK with alpha");
    if (bps !== 8 && bps !== 16) unsupported(bps + "-bit CMYK");
    channels = 4;
    cmyk = true;
  } else if (photometric <= 1) {
    if (samples !== 1) unsupported("gray with " + samples + " samples");
    if (bps !== 1 && bps !== 8 && bps !== 16) unsupported(bps + "-bit gray");
    channels = 1;
  } else {
    return unsupported(photometric === 3 ? "palette color" : photometric === 6 ? "YCbCr" : "photometric interpretation " + photometric);
  }
  if (formats) {
    for (const f of formats)
      if (!((f === 1 && bps <= 16) || (f === 3 && bps === 32))) unsupported("sample format " + f + " for " + bps + " bits");
  }
  if (planar && cmyk) unsupported("planar CMYK");

  // ImageReader::decode reserves the output against max_alloc; TiffDecoder::set_limits hands the
  // rest to tiff, which also caps every strip's compressed size.
  const outBytes = bps === 1 ? 1 : (cmyk ? 3 : channels) * (bps >> 3);
  const decodedBytes = bps === 1 ? 1 : channels * (bps >> 3);
  const reserved = width * height * outBytes;
  if (reserved > MAX_ALLOC) unsupported("memory limit exceeded");
  const maxAlloc = MAX_ALLOC - reserved;
  const intermediate = Math.max(0, maxAlloc - width * height * decodedBytes);

  // Image::readout_for_size
  const dataSamples = planar ? 1 : channels;
  const tiffSamples = planar ? 1 : samples;
  const tiffRowBytes = Math.ceil((chunkWidth * bps * tiffSamples) / 8);
  const chunkRowStride = Math.ceil((chunkWidth * bps * dataSamples) / 8);
  const rowStride = Math.ceil((width * bps * dataSamples) / 8);
  const chunkColStride = rowStride * chunkHeight;
  const planeStride = rowStride * height;
  const chunksAcross = Math.ceil(width / chunkWidth);
  const chunksPerPlane = Math.floor(offsets.length / planes);
  if (chunksAcross > 1 && (chunkWidth * bps * dataSamples) % 8 !== 0) unsupported("misaligned tile boundaries");
  const numPlanes = channels / dataSamples;
  const total = planeStride * numPlanes;
  if (total > maxAlloc) unsupported("memory limit exceeded");

  // Image::expand_chunk's checks.
  if (bps < 8 && predictor !== 1) unsupported("predictor on " + bps + "-bit samples");
  if (predictor === 3 && sampleFormat !== 3) unsupported("floating point predictor on integer samples");
  if (compression === 4) notPorted("input:tiff:group4");
  if (compression === 7) notPorted("input:tiff:jpeg");
  if (compression !== 1 && compression !== 5 && compression !== 8 && compression !== 32946 && compression !== 32773)
    unsupported("compression method " + compression);

  const out = new Uint8Array(total);
  // Sized per chunk, as tiff allocates each chunk's buffer from its data height (RowsPerStrip and
  // TileLength can exceed the image).
  let scratch = new Uint8Array(0);
  const rowScratch = new Uint8Array(predictor === 3 ? Math.max(tiffRowBytes, rowStride) : 0);
  const invert = photometric === 0;
  const isAllBits = tiffSamples === dataSamples;
  const chunksDown = Math.ceil(height / chunkHeight);

  /** fix_endianness_and_predict over out[start, end). */
  const fixRow = (start: number, end: number) => {
    if (predictor === 3) {
      rowScratch.set(out.subarray(start, end));
      predictF32Into(rowScratch, end - start, out, start, end - start, tiffSamples);
      return;
    }
    if (!le) swapBytes(out, start, end, bps);
    if (predictor === 2) predictHorizontal(out, start, end, bps, tiffSamples);
  };

  for (let c = 0; c < chunksPerPlane; c++) {
    const bufferOffset = Math.floor(c / chunksAcross) * chunkColStride + (c % chunksAcross) * chunkRowStride;
    for (let plane = 0; plane < numPlanes; plane++) {
      const chunk = c + plane * chunksPerPlane;
      const base = plane * planeStride + bufferOffset;
      const compressed = counts[chunk];
      if (compressed > intermediate) unsupported("memory limit exceeded by a strip");
      // chunk_data_dimensions, including tiff's planar quirk: only the first plane's bottom tiles
      // count as bottom tiles, so later planes read whole tiles past the image.
      let dataWidth = chunkWidth;
      let dataHeight = chunkHeight;
      if (strips) dataHeight = Math.min(chunkHeight, height - (chunk % chunksDown) * chunkHeight);
      else {
        if (chunk % chunksAcross === chunksAcross - 1) dataWidth -= (chunkWidth - (width % chunkWidth)) % chunkWidth;
        if (Math.floor(chunk / chunksAcross) === chunksDown - 1) dataHeight -= (chunkHeight - (height % chunkHeight)) % chunkHeight;
      }
      const dataRowBytes = Math.ceil((dataWidth * bps * dataSamples) / 8);
      if (total - base < rowStride * (dataHeight - 1) + dataRowBytes) unsupported("tiles overrun the image (the Rust decoder panics here)");
      const needed = tiffRowBytes * dataHeight;
      const padding = isAllBits && tiffRowBytes > dataRowBytes && predictor !== 3 ? tiffRowBytes - dataRowBytes : 0;

      // The decompressed chunk. Reads must all be satisfied; only skipping the last row's padding
      // may run into a clean end of stream.
      const offset = offsets[chunk];
      let src: Uint8Array;
      let avail: number;
      let clean = true;
      if (compression === 1) {
        src = bytes.subarray(Math.min(offset, n));
        avail = src.length;
      } else if (compression === 8 || compression === 32946) {
        const read = zlibStream(bytes, Math.min(offset, n), needed);
        src = read.data;
        avail = src.length;
        clean = read.ended;
      } else if (compression === 5) {
        if (scratch.length < needed) scratch = new Uint8Array(needed);
        src = scratch;
        avail = lzw(bytes, Math.min(offset, n), Math.min(offset + compressed, n), scratch, needed);
        clean = lzwDone;
      } else {
        if (scratch.length < needed) scratch = new Uint8Array(needed);
        src = scratch;
        avail = packBits(bytes, offset, offset + compressed, scratch, needed);
        clean = packBitsClean;
      }
      if (avail < needed && !(clean && avail >= needed - padding)) bad("strip " + chunk + " holds too little image data");

      if (rowStride === tiffRowBytes && isAllBits) {
        out.set(src.subarray(0, needed), base);
        for (let r = 0; r < dataHeight; r++) fixRow(base + r * tiffRowBytes, base + (r + 1) * tiffRowBytes);
        if (invert) invertGray(out, base, base + needed);
      } else if (tiffRowBytes > dataRowBytes && predictor === 3) {
        for (let r = 0; r < dataHeight; r++) {
          rowScratch.set(src.subarray(r * tiffRowBytes, (r + 1) * tiffRowBytes));
          predictF32Into(rowScratch, tiffRowBytes, out, base + r * rowStride, dataRowBytes, tiffSamples);
        }
      } else if (isAllBits) {
        for (let r = 0; r < dataHeight; r++) {
          const start = base + r * rowStride;
          out.set(src.subarray(r * tiffRowBytes, r * tiffRowBytes + dataRowBytes), start);
          fixRow(start, start + dataRowBytes);
          if (invert) invertGray(out, start, start + dataRowBytes);
        }
      } else {
        // compact_photometric_bytes: drop the extra samples. The row is a whole output-stride chunk,
        // so on tiles tiff's predictor and copy also touch the neighbouring pixels it overlaps.
        const pixelBits = bps * samples;
        const keptBits = bps * dataSamples;
        if (pixelBits % 8 !== 0 || keptBits % 8 !== 0) unsupported("extra samples on " + bps + "-bit data");
        const pixelBytes = pixelBits / 8;
        const keptBytes = keptBits / 8;
        for (let r = 0; r < dataHeight; r++) {
          const start = base + r * rowStride;
          const end = Math.min(start + rowStride, total);
          const count = Math.min(Math.floor(tiffRowBytes / pixelBytes), Math.floor((end - start) / keptBytes));
          for (let i = 0, s = r * tiffRowBytes, d = start; i < count; i++, s += pixelBytes - keptBytes) {
            for (let k = 0; k < keptBytes; k++) out[d++] = src[s++];
          }
          fixRow(start, end);
        }
      }
    }
  }

  return toRgba(out, width, height, channels, bps, cmyk, numPlanes > 1 ? planeStride : 0);
}

/** fix_endianness: big-endian samples to the little-endian layout this decoder keeps. */
function swapBytes(buf: Uint8Array, start: number, end: number, bps: number): void {
  if (bps <= 8) return;
  const size = bps <= 16 ? 2 : bps <= 32 ? 4 : 8;
  for (let i = start; i + size <= end; i += size) {
    for (let a = i, b = i + size - 1; a < b; a++, b--) {
      const t = buf[a];
      buf[a] = buf[b];
      buf[b] = t;
    }
  }
}

/** rev_hpredict_nsamp on little-endian samples, wrapping like Rust's wrapping_add. */
function predictHorizontal(buf: Uint8Array, start: number, end: number, bps: number, samples: number): void {
  if (bps <= 8) {
    for (let i = start + samples; i < end; i++) buf[i] += buf[i - samples];
    return;
  }
  const size = bps <= 16 ? 2 : bps <= 32 ? 4 : 8;
  const back = size * samples;
  for (let i = start + back; i + size <= end; i += size) {
    let carry = 0;
    for (let k = 0; k < size; k++) {
      const s = buf[i + k] + buf[i + k - back] + carry;
      buf[i + k] = s;
      carry = s >> 8;
    }
  }
}

/**
 * predict_f32: undo the byte deltas of input[0, len) (lookback = samples bytes), then reassemble
 * each float from its four byte planes, most significant first, into out[at, at + outLen).
 */
function predictF32Into(input: Uint8Array, len: number, out: Uint8Array, at: number, outLen: number, samples: number): void {
  for (let i = samples; i < len; i++) input[i] += input[i - samples];
  const q = Math.floor(len / 4);
  for (let i = 0, o = at; o + 4 <= at + outLen; i++, o += 4) {
    out[o] = input[3 * q + i];
    out[o + 1] = input[2 * q + i];
    out[o + 2] = input[q + i];
    out[o + 3] = input[i];
  }
}

/** invert_colors for WhiteIsZero gray: !x at 1 to 8 bits and 0xffff - v at 16, both a bytewise not. */
function invertGray(buf: Uint8Array, start: number, end: number): void {
  for (let i = start; i < end; i++) buf[i] = ~buf[i];
}

// Status of the last stream decode: whether it ended cleanly (an end code or the end of its data)
// rather than on an error tiff reports.
let lzwDone = false;
let packBitsClean = false;

/** Per-code string position and length in the output, for codes 258 and up. */
const LZW_POS = new Int32Array(4096);
const LZW_LEN = new Int32Array(4096);

/**
 * weezl's TIFF LZW decoder (MSB first, early change, 9 to 12 bits) as tiff's LZWReader drives it:
 * stop as soon as limit bytes are out, without reading further codes. Returns the bytes produced;
 * lzwDone tells whether a shortfall came from an end code (a clean end) or from running out of
 * input or an invalid code (an error). A code's string is a copy of the output where it was first
 * written, so the table holds positions instead of chains.
 */
function lzw(src: Uint8Array, pos: number, end: number, out: Uint8Array, limit: number): number {
  let bits = 0;
  let count = 0;
  let size = 9;
  let mask = 511;
  let next = 258;
  let prevPos = -1;
  let prevLen = 0;
  let op = 0;
  const positions = LZW_POS;
  const lengths = LZW_LEN;
  lzwDone = false;
  while (op < limit) {
    if (count < size) {
      if (pos + 1 < end) {
        bits = (bits << 16) | (src[pos] << 8) | src[pos + 1];
        pos += 2;
        count += 16;
      } else {
        if (pos >= end) return op;
        bits = (bits << 8) | src[pos++];
        count += 8;
        if (count < size) return op;
      }
    }
    count -= size;
    const code = (bits >>> count) & mask;
    bits &= (1 << count) - 1;
    let len = 1;
    if (code < 256) {
      out[op] = code;
      if (prevPos < 0) {
        prevPos = op++;
        prevLen = 1;
        continue;
      }
    } else {
      if (code === 256) {
        size = 9;
        mask = 511;
        next = 258;
        prevPos = -1;
        continue;
      }
      if (code === 257) {
        lzwDone = true;
        return op;
      }
      if (prevPos < 0 || code > next) return op;
      let from = prevPos;
      if (code === next) len = prevLen + 1;
      else {
        from = positions[code];
        len = lengths[code];
      }
      if (op + len > limit) {
        for (let k = 0; op < limit; k++) out[op++] = out[from + k];
        return op;
      }
      for (let k = 0; k < len; k++) out[op + k] = out[from + k];
    }
    if (next < 4096) {
      positions[next] = prevPos;
      lengths[next++] = prevLen + 1;
      if (next >= mask && size < 12) {
        size++;
        mask = (mask << 1) | 1;
      }
    }
    prevPos = op;
    prevLen = len;
    op += len;
  }
  return op;
}

/**
 * tiff's PackBitsReader over src[pos, limitEnd), limitEnd being the strip's offset plus its byte
 * count (the file may end sooner). Returns the bytes produced up to limit; packBitsClean is false
 * when the file ran out inside a header or a repeat, which tiff reports as an error.
 */
function packBits(src: Uint8Array, pos: number, limitEnd: number, out: Uint8Array, limit: number): number {
  const n = src.length;
  let op = 0;
  packBitsClean = true;
  while (op < limit) {
    if (pos >= limitEnd) return op;
    if (pos >= n) {
      packBitsClean = false;
      return op;
    }
    const h = (src[pos++] << 24) >> 24;
    if (h >= 0) {
      const count = Math.min(h + 1, Math.min(limitEnd, n) - pos, limit - op);
      out.set(src.subarray(pos, pos + count), op);
      op += count;
      pos += count;
      if (count < h + 1 && op < limit) return op;
    } else if (h !== -128) {
      if (pos >= limitEnd || pos >= n) {
        packBitsClean = false;
        return op;
      }
      const v = src[pos++];
      const count = Math.min(1 - h, limit - op);
      out.fill(v, op, op + count);
      op += count;
    }
  }
  return op;
}

/** into_rgba8 from the decoded samples (planeStride > 0 when they are planar). */
function toRgba(buf: Uint8Array, width: number, height: number, channels: number, bps: number, cmyk: boolean, planeStride: number): Image {
  const pixels = width * height;
  const out = new Uint8Array(pixels * 4);
  const words = new Uint32Array(out.buffer);
  const data = { width, height, data: out };
  if (bps === 1) {
    const rowBytes = Math.ceil(width / 8);
    for (let y = 0, d = 0; y < height; y++) {
      const row = y * rowBytes;
      for (let x = 0; x < width; x++) words[d++] = (buf[row + (x >> 3)] >> (7 - (x & 7))) & 1 ? OPAQUE_WHITE : OPAQUE_BLACK;
    }
    return data;
  }
  const size = bps >> 3;
  const pixelStride = planeStride ? size : size * channels;
  const channelStride = planeStride || size;
  const c1 = channelStride;
  const c2 = 2 * channelStride;
  const c3 = 3 * channelStride;
  if (cmyk) {
    // cmyk_to_rgb / cmyk_to_rgb16 in f32, then 16 bits to 8.
    const max = bps === 8 ? 255 : 65535;
    for (let i = 0, o = 0, d = 0; i < pixels; i++, o += pixelStride, d += 4) {
      let c: number, m: number, y: number, k: number;
      if (bps === 8) {
        c = buf[o];
        m = buf[o + c1];
        y = buf[o + c2];
        k = buf[o + c3];
      } else {
        c = buf[o] | (buf[o + 1] << 8);
        m = buf[o + c1] | (buf[o + c1 + 1] << 8);
        y = buf[o + c2] | (buf[o + c2 + 1] << 8);
        k = buf[o + c3] | (buf[o + c3 + 1] << 8);
      }
      const kf = Math.fround(1 - Math.fround(k / max));
      const r = Math.trunc(Math.fround((max - c) * kf));
      const g = Math.trunc(Math.fround((max - m) * kf));
      const b = Math.trunc(Math.fround((max - y) * kf));
      out[d] = bps === 8 ? r : U16_TO_U8[r];
      out[d + 1] = bps === 8 ? g : U16_TO_U8[g];
      out[d + 2] = bps === 8 ? b : U16_TO_U8[b];
      out[d + 3] = 255;
    }
    return data;
  }
  if (bps === 8) {
    if (channels === 4 && !planeStride) out.set(buf.subarray(0, out.length));
    else if (LITTLE_ENDIAN && channels === 1) for (let i = 0; i < pixels; i++) words[i] = buf[i] * 0x10101 + 0xff000000;
    else if (LITTLE_ENDIAN && channels === 3)
      for (let i = 0, o = 0; i < pixels; i++, o += pixelStride) words[i] = buf[o] | (buf[o + c1] << 8) | (buf[o + c2] << 16) | 0xff000000;
    else
      for (let i = 0, o = 0, d = 0; i < pixels; i++, o += pixelStride, d += 4) {
        const v = buf[o];
        out[d] = v;
        out[d + 1] = channels === 1 ? v : buf[o + c1];
        out[d + 2] = channels === 1 ? v : buf[o + c2];
        out[d + 3] = channels === 4 ? buf[o + c3] : 255;
      }
    return data;
  }
  if (bps === 16) {
    for (let i = 0, o = 0, d = 0; i < pixels; i++, o += pixelStride, d += 4) {
      const v = U16_TO_U8[buf[o] | (buf[o + 1] << 8)];
      out[d] = v;
      out[d + 1] = channels === 1 ? v : U16_TO_U8[buf[o + c1] | (buf[o + c1 + 1] << 8)];
      out[d + 2] = channels === 1 ? v : U16_TO_U8[buf[o + c2] | (buf[o + c2 + 1] << 8)];
      out[d + 3] = channels === 4 ? U16_TO_U8[buf[o + c3] | (buf[o + c3 + 1] << 8)] : 255;
    }
    return data;
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  for (let i = 0, o = 0, d = 0; i < pixels; i++, o += pixelStride, d += 4) {
    out[d] = floatToU8(view.getFloat32(o, true));
    out[d + 1] = floatToU8(view.getFloat32(o + c1, true));
    out[d + 2] = floatToU8(view.getFloat32(o + c2, true));
    out[d + 3] = channels === 4 ? floatToU8(view.getFloat32(o + c3, true)) : 255;
  }
  return data;
}

/** FromPrimitive<f32> for u8: NaN and values from 1 up are 255, the rest clamped at 0 and rounded. */
function floatToU8(f: number): number {
  const clamped = !(f < 1) ? 1 : Math.max(f, 0);
  return Math.floor(Math.fround(clamped * 255) + 0.5);
}
