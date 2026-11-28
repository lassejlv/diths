/**
 * The GIF byte writers animate needs, as one seam for the codecs port: gif_lzw.rs (dith's own LZW
 * encoder and container writer) and the `gif` crate's encoder that writes per-frame quantized
 * palettes. Each throws notPorted("format:gif") until thread (b)'s encoder replaces it; the shapes
 * follow gif_lzw.rs so the swap is a re-export.
 */

import { notPorted } from "../errors.ts";

/** gif_lzw::Disposal: 1 keeps the frame under the next one, 2 clears its area to transparent. */
export type GifDisposal = 1 | 2;

/** gif_lzw::Frame: one LZW-compressed image. */
export interface GifLzwFrame {
  left: number;
  top: number;
  width: number;
  height: number;
  /** Hundredths of a second. */
  delay: number;
  disposal: GifDisposal;
  transparent: number | null;
  minCodeSize: number;
  lzw: Uint8Array;
}

/** gif_lzw::Indices: palette indices in row order; `optional` is empty or one flag per pixel that may also be written as `transparent`. */
export interface GifIndices {
  pixels: Uint8Array;
  optional: Uint8Array;
  transparent: number;
}

/** gif_lzw::compress: the minimum code size and the packed LZW code stream. */
export function gifLzwCompress(_indices: GifIndices): { minCodeSize: number; lzw: Uint8Array } {
  return notPorted("format:gif");
}

/** gif_lzw::write_gif: `palette` is the global colour table as RGB triples; `loops` null for stills. */
export function writeGif(_width: number, _height: number, _palette: Uint8Array, _loops: number | null, _frames: readonly GifLzwFrame[]): Uint8Array {
  return notPorted("format:gif");
}

/** One frame for the gif crate's encoder: `Frame::from_rgba_speed` output plus its delay; written full-canvas with disposal Background. */
export interface QuantizedGifFrame {
  indices: Uint8Array;
  /** Local colour table, RGB triples. */
  palette: Uint8Array;
  transparent: number | null;
  /** Hundredths of a second. */
  delay: number;
}

/** encode_quantized_gif's writer: gif 0.14.2 `Encoder::new(w, h, &[])`, `set_repeat` (0 = Infinite) and `write_frame` per frame. */
export function writeQuantizedGif(_width: number, _height: number, _loops: number, _frames: readonly QuantizedGifFrame[]): Uint8Array {
  return notPorted("format:gif");
}
