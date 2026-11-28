/**
 * Fixed synthetic inputs for the gif crate encoder path (`encodeGifFallback`, `encodeGifQuantized`),
 * with the SHA-256 of the file v0.8.1's Rust writes for each: image's `GifEncoder` for stills, and
 * animate.rs `encode_gif` with --per-frame-palette for animations. Every frame has at most 256
 * colors, so the exact-palette path runs and no quantizer is needed; NeuQuant frames are thread
 * (c)'s to check once NeuQuant is ported. Hashes recorded from a build of crates/dith-core v0.8.1
 * (image 0.25.10, gif 0.14.2, weezl 0.1.12).
 */

import type { Image } from "../../src/core/types.ts";

export interface QuantizedCase {
  name: string;
  kind: "still" | "anim";
  width: number;
  height: number;
  colors: number;
  /** Alpha of the colors: all opaque, some fully transparent, or a mix of 0, low and high values. */
  alpha: "opaque" | "clear" | "mixed";
  /** Chance (in 1/16) that a pixel starts a new run instead of repeating its left neighbour. */
  noise: number;
  delaysMs: number[];
  loops: number;
  /** Size and SHA-256 of the file v0.8.1 writes. */
  bytes: number;
  sha256: string;
}

export const QUANTIZED_CASES: QuantizedCase[] = [
  {
    name: "still-small",
    kind: "still",
    width: 37,
    height: 23,
    colors: 5,
    alpha: "opaque",
    noise: 6,
    delaysMs: [0],
    loops: 0,
    bytes: 289,
    sha256: "50d946ba6c43d0d270c499e7e5333f53712e77ce26706e8f235ed375a97e2d2b",
  },
  {
    name: "still-clear",
    kind: "still",
    width: 64,
    height: 40,
    colors: 256,
    alpha: "clear",
    noise: 10,
    delaysMs: [0],
    loops: 0,
    bytes: 3126,
    sha256: "daf3cd291bb899879acc12b152569af8b66bd39233aeccd9b5f1c21ef93dcc39",
  },
  {
    name: "still-noise",
    kind: "still",
    width: 300,
    height: 200,
    colors: 200,
    alpha: "mixed",
    noise: 16,
    delaysMs: [0],
    loops: 0,
    bytes: 69012,
    sha256: "529a971e021fb47ff6ac856ac350bf9df83f6e41815673580ed1658d2381e337",
  },
  {
    name: "still-1px",
    kind: "still",
    width: 1,
    height: 1,
    colors: 1,
    alpha: "opaque",
    noise: 0,
    delaysMs: [0],
    loops: 0,
    bytes: 49,
    sha256: "1fa10f7a5eeb9ca756dc8a1f03847bc8bcf863e8264986c69a354230aeb0182b",
  },
  {
    name: "anim-clear",
    kind: "anim",
    width: 48,
    height: 32,
    colors: 12,
    alpha: "clear",
    noise: 4,
    delaysMs: [0, 66, 1000],
    loops: 0,
    bytes: 1442,
    sha256: "1d99e9f9fef8fba70cef216b320a49366f52f595c5f0429ecdf145be3b06585e",
  },
  {
    name: "anim-loops",
    kind: "anim",
    width: 120,
    height: 80,
    colors: 256,
    alpha: "opaque",
    noise: 12,
    delaysMs: [33, 7],
    loops: 3,
    bytes: 23706,
    sha256: "ffdabd8c45e91f18a9b5d512ed07d035ee63a21225111990d57092eb8ab9906a",
  },
];

/** The frames of a case, from a xorshift32 stream seeded by its name. */
export function quantizedFrames(c: QuantizedCase): Image[] {
  let state = 2166136261;
  for (let i = 0; i < c.name.length; i++) state = Math.imul(state ^ c.name.charCodeAt(i), 16777619) >>> 0;
  const next = (): number => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state;
  };
  const palette = Array.from({ length: c.colors }, () => {
    const rgb = next() & 0xffffff;
    const alpha = c.alpha === "opaque" ? 255 : c.alpha === "clear" ? (next() % 5 === 0 ? 0 : 255) : [0, 1, 127, 254, 255][next() % 5];
    return [rgb & 0xff, (rgb >>> 8) & 0xff, rgb >>> 16, alpha];
  });
  return c.delaysMs.map(() => {
    const data = new Uint8Array(c.width * c.height * 4);
    let color = palette[0];
    for (let i = 0; i < c.width * c.height; i++) {
      if (next() % 16 < c.noise) color = palette[next() % c.colors];
      data.set(color, i * 4);
    }
    return { width: c.width, height: c.height, data };
  });
}
