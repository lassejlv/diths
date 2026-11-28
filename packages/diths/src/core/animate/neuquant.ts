/**
 * NeuQuant colour quantisation, ported op for op from color_quant 1.1.0 (lib.rs), and gif 0.14.2's
 * `Frame::from_rgba_speed`, which dith's animated-GIF writer uses per frame.
 *
 * The crate trains in f64, so the network math is plain JS arithmetic in the crate's order; integer
 * state (alpha, radius, positions, the colour map and netindex) stays integer. Bit-exact against the
 * Rust crates for every input; see the DITH-31 verification notes.
 */

import { round } from "../math/f32.ts";

const RADIUS_DEC = 30;
const ALPHA_BIASSHIFT = 10;
const INIT_ALPHA = 1 << ALPHA_BIASSHIFT;
const GAMMA = 1024;
const BETA = 1 / GAMMA;
const BETAGAMMA = BETA * GAMMA;
const RADIUS_BIAS_SHIFT = 6;
const PRIMES = [499, 491, 478, 503];

/** color_quant's `NeuQuant`. Neurons and colour-map entries are stored r, g, b, a with stride 4. */
export class NeuQuant {
  readonly netsize: number;
  private readonly samplefac: number;
  private readonly network: Float64Array;
  private readonly colormap: Int32Array;
  private readonly netindex: Int32Array;
  private readonly bias: Float64Array;
  private readonly freq: Float64Array;

  /** `NeuQuant::new(samplefac, colors, pixels)`; `pixels` is RGBA, `samplefac` 1..=30 (1 is best). */
  constructor(samplefac: number, colors: number, pixels: Uint8Array) {
    if (!Number.isInteger(samplefac) || samplefac < 1) throw new RangeError("NeuQuant: samplefac must be an integer >= 1");
    if (!Number.isInteger(colors) || colors < 1) throw new RangeError("NeuQuant: colors must be an integer >= 1");
    this.netsize = colors;
    this.samplefac = samplefac;
    this.network = new Float64Array(colors * 4);
    this.colormap = new Int32Array(colors * 4);
    this.netindex = new Int32Array(256);
    this.bias = new Float64Array(colors);
    this.freq = new Float64Array(colors);
    const freq = 1 / colors;
    for (let i = 0; i < colors; i++) {
      const tmp = (i * 256) / colors;
      const o = i * 4;
      this.network[o] = tmp;
      this.network[o + 1] = tmp;
      this.network[o + 2] = tmp;
      this.network[o + 3] = i < 16 ? i * 16 : 255;
      this.colormap[o + 3] = 255;
      this.freq[i] = freq;
    }
    this.learn(pixels);
    this.buildColormap();
    this.buildNetindex();
  }

  /** `color_map_rgb()`: netsize RGB triples. */
  colorMapRgb(): Uint8Array {
    const n = this.netsize;
    const cm = this.colormap;
    const out = new Uint8Array(n * 3);
    for (let i = 0, o = 0, p = 0; i < n; i++, o += 4, p += 3) {
      out[p] = cm[o];
      out[p + 1] = cm[o + 1];
      out[p + 2] = cm[o + 2];
    }
    return out;
  }

  /** `color_map_rgba()`: netsize RGBA quads. */
  colorMapRgba(): Uint8Array {
    return Uint8Array.from(this.colormap);
  }

  /** `index_of(&[r, g, b, a])`: the colour-map index for one pixel. */
  indexOf(r: number, g: number, b: number, a: number): number {
    const netsize = this.netsize;
    const cm = this.colormap;
    let bestd = 1 << 30;
    let best = 0;
    let i = this.netindex[g];
    let j = i > 0 ? i - 1 : 0;
    while (i < netsize || j > 0) {
      if (i < netsize) {
        const o = i << 2;
        let e = cm[o + 1] - g;
        let dist = e * e;
        if (dist >= bestd) break;
        e = cm[o + 2] - b;
        dist += e * e;
        if (dist < bestd) {
          e = cm[o] - r;
          dist += e * e;
          if (dist < bestd) {
            e = cm[o + 3] - a;
            dist += e * e;
            if (dist < bestd) {
              bestd = dist;
              best = i;
            }
          }
        }
        i++;
      }
      if (j > 0) {
        const o = j << 2;
        let e = cm[o + 1] - g;
        let dist = e * e;
        if (dist >= bestd) break;
        e = cm[o + 2] - b;
        dist += e * e;
        if (dist < bestd) {
          e = cm[o] - r;
          dist += e * e;
          if (dist < bestd) {
            e = cm[o + 3] - a;
            dist += e * e;
            if (dist < bestd) {
              bestd = dist;
              best = j;
            }
          }
        }
        j--;
      }
    }
    return best;
  }

  /**
   * `index_of` for every pixel of an RGBA buffer, written to `out` (allocated when omitted). Indices
   * wrap to u8 as gif's `index_of(pix) as u8` does. `index_of` is a pure function of the colour, so a
   * direct-mapped colour cache returns the same indices as searching every pixel.
   */
  indexPixels(rgba: Uint8Array, out?: Uint8Array): Uint8Array {
    const n = rgba.length >> 2;
    const dst = out ?? new Uint8Array(n);
    let bits = 10;
    while (bits < 16 && 1 << bits < n) bits++;
    const shift = 32 - bits;
    const keys = new Uint32Array(1 << bits);
    const vals = new Int32Array(1 << bits);
    let prev = -1;
    let prevIndex = 0;
    for (let p = 0, o = 0; p < n; p++, o += 4) {
      const r = rgba[o];
      const g = rgba[o + 1];
      const b = rgba[o + 2];
      const a = rgba[o + 3];
      const key = (r | (g << 8) | (b << 16) | (a << 24)) >>> 0;
      if (key !== prev) {
        prev = key;
        const h = Math.imul(key, 0x9e3779b1) >>> shift;
        if (keys[h] === key && vals[h] !== 0) {
          prevIndex = vals[h] - 1;
        } else {
          prevIndex = this.indexOf(r, g, b, a);
          keys[h] = key;
          vals[h] = prevIndex + 1;
        }
      }
      dst[p] = prevIndex;
    }
    return dst;
  }

  /** `contest`: finds the best neuron for (b, g, r, a) by biased distance and updates freq and bias. */
  private contest(b: number, g: number, r: number, a: number): number {
    const netsize = this.netsize;
    const net = this.network;
    const bias = this.bias;
    const freq = this.freq;
    let bestd = Number.MAX_VALUE;
    let bestbiasd = bestd;
    let bestpos = -1;
    let bestbiaspos = -1;
    for (let i = 0, o = 0; i < netsize; i++, o += 4) {
      const bi = bias[i];
      const bestbiasdBiased = bestbiasd + bi;
      let dist = Math.abs(net[o + 2] - b);
      dist += Math.abs(net[o] - r);
      if (dist < bestd || dist < bestbiasdBiased) {
        dist += Math.abs(net[o + 1] - g);
        dist += Math.abs(net[o + 3] - a);
        if (dist < bestd) {
          bestd = dist;
          bestpos = i;
        }
        const biasdist = dist - bi;
        if (biasdist < bestbiasd) {
          bestbiasd = biasdist;
          bestbiaspos = i;
        }
      }
      let f = freq[i];
      f -= BETA * f;
      freq[i] = f;
      bias[i] = bi + BETAGAMMA * f;
    }
    freq[bestpos] += BETA;
    bias[bestpos] -= BETAGAMMA;
    return bestbiaspos;
  }

  /** `learn`: the main training loop, with `salter_single` and `alter_neighbour` inlined. */
  private learn(pixels: Uint8Array): void {
    const netsize = this.netsize;
    const net = this.network;
    const initrad = Math.trunc(netsize / 8);
    let biasRadius = initrad * (1 << RADIUS_BIAS_SHIFT);
    const alphadec = 30 + Math.trunc((this.samplefac - 1) / 3);
    const lengthcount = pixels.length >> 2;
    const samplepixels = Math.trunc(lengthcount / this.samplefac);
    const half = netsize >> 1;
    const nCycles = half <= 100 ? 100 : half;
    const delta = Math.trunc(samplepixels / nCycles) || 1;
    let alpha = INIT_ALPHA;
    let rad = biasRadius >> RADIUS_BIAS_SHIFT;
    if (rad <= 1) rad = 0;

    let step = PRIMES[3];
    for (let k = 0; k < 4; k++) {
      if (lengthcount % PRIMES[k] !== 0) {
        step = PRIMES[k];
        break;
      }
    }

    let pos = 0;
    let i = 0;
    while (i < samplepixels) {
      const po = pos << 2;
      const r = pixels[po];
      const g = pixels[po + 1];
      const b = pixels[po + 2];
      const a = pixels[po + 3];

      const j = this.contest(b, g, r, a);

      const alphaF = alpha / INIT_ALPHA;
      const o = j << 2;
      net[o + 2] -= alphaF * (net[o + 2] - b);
      net[o + 1] -= alphaF * (net[o + 1] - g);
      net[o] -= alphaF * (net[o] - r);
      net[o + 3] -= alphaF * (net[o + 3] - a);

      if (rad > 0) {
        const lo = j - rad > 0 ? j - rad : 0;
        const hi = j + rad < netsize ? j + rad : netsize;
        let jj = j + 1;
        let kk = j - 1;
        let q = 0;
        const radSq = rad * rad;
        while (jj < hi || kk > lo) {
          const al = (alphaF * (radSq - q * q)) / radSq;
          q++;
          if (jj < hi) {
            const p = jj << 2;
            net[p + 2] -= al * (net[p + 2] - b);
            net[p + 1] -= al * (net[p + 1] - g);
            net[p] -= al * (net[p] - r);
            net[p + 3] -= al * (net[p + 3] - a);
            jj++;
          }
          if (kk > lo) {
            const p = kk << 2;
            net[p + 2] -= al * (net[p + 2] - b);
            net[p + 1] -= al * (net[p + 1] - g);
            net[p] -= al * (net[p] - r);
            net[p + 3] -= al * (net[p + 3] - a);
            kk--;
          }
        }
      }

      pos += step;
      while (pos >= lengthcount) pos -= lengthcount;

      i++;
      if (i % delta === 0) {
        alpha -= Math.trunc(alpha / alphadec);
        biasRadius -= Math.trunc(biasRadius / RADIUS_DEC);
        rad = biasRadius >> RADIUS_BIAS_SHIFT;
        if (rad <= 1) rad = 0;
      }
    }
  }

  /** `build_colormap`: clamp(round(x) as i32) per channel. */
  private buildColormap(): void {
    const net = this.network;
    const cm = this.colormap;
    for (let k = 0; k < cm.length; k++) {
      const v = round(net[k]);
      cm[k] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
  }

  /** `build_netindex`: selection sort of the colour map on g and the g -> start-index table. */
  private buildNetindex(): void {
    const netsize = this.netsize;
    const cm = this.colormap;
    const netindex = this.netindex;
    let previouscol = 0;
    let startpos = 0;
    for (let i = 0; i < netsize; i++) {
      let smallpos = i;
      let smallval = cm[(i << 2) + 1];
      for (let j = i + 1; j < netsize; j++) {
        const qg = cm[(j << 2) + 1];
        if (qg < smallval) {
          smallpos = j;
          smallval = qg;
        }
      }
      if (i !== smallpos) {
        const p = i << 2;
        const q = smallpos << 2;
        for (let c = 0; c < 4; c++) {
          const t = cm[p + c];
          cm[p + c] = cm[q + c];
          cm[q + c] = t;
        }
      }
      if (smallval !== previouscol) {
        netindex[previouscol] = (startpos + i) >> 1;
        for (let j = previouscol + 1; j < smallval; j++) netindex[j] = i;
        previouscol = smallval;
        startpos = i;
      }
    }
    const maxNetpos = netsize - 1;
    netindex[previouscol] = (startpos + maxNetpos) >> 1;
    for (let j = previouscol + 1; j < 256; j++) netindex[j] = maxNetpos;
  }
}

/** A GIF frame's colour data as gif 0.14.2's `Frame::from_rgba_speed` produces it. */
export interface QuantizedFrame {
  /** One palette index per pixel. */
  indices: Uint8Array;
  /** RGB triples: 256 from NeuQuant, or the exact palette's length (at most 256). */
  palette: Uint8Array;
  /** Palette index of the transparent colour, or null when no pixel has alpha 0. */
  transparent: number | null;
}

const SET_SIZE = 1024;
const SET_MASK = SET_SIZE - 1;

/**
 * gif 0.14.2's `Frame::from_rgba_speed(width, height, rgba, speed)`. Leaves `rgba` untouched (the
 * crate rewrites its buffer: nonzero alpha becomes 255 and every alpha-0 pixel takes the first one's
 * RGBA). An exact palette sorted by (r, g, b, a) when at most 256 distinct colours remain, NeuQuant
 * with `speed` as its sample factor otherwise.
 */
export function quantizeRgbaFrame(width: number, height: number, rgba: Uint8Array, speed: number): QuantizedFrame {
  const n = width * height;
  if (rgba.length !== n * 4) throw new RangeError("quantizeRgbaFrame: pixel data does not match width and height");
  if (!Number.isInteger(speed) || speed < 1 || speed > 30) throw new RangeError("quantizeRgbaFrame: speed must be in 1..=30");

  const px = rgba.slice();
  let hasT = false;
  let tr = 0;
  let tg = 0;
  let tb = 0;
  for (let o = 0; o < px.length; o += 4) {
    if (px[o + 3] !== 0) {
      px[o + 3] = 255;
      continue;
    }
    if (hasT) {
      px[o] = tr;
      px[o + 1] = tg;
      px[o + 2] = tb;
    } else {
      hasT = true;
      tr = px[o];
      tg = px[o + 1];
      tb = px[o + 2];
    }
  }

  const keys = new Uint32Array(SET_SIZE);
  const used = new Uint8Array(SET_SIZE);
  const slotIndex = new Uint8Array(SET_SIZE);
  const distinct = new Uint32Array(256);
  let count = 0;
  let prev = -1;
  for (let o = 0; o < px.length; o += 4) {
    const key = ((px[o] << 24) | (px[o + 1] << 16) | (px[o + 2] << 8) | px[o + 3]) >>> 0;
    if (key === prev) continue;
    prev = key;
    let s = Math.imul(key, 0x9e3779b1) >>> 22;
    while (used[s] === 1 && keys[s] !== key) s = (s + 1) & SET_MASK;
    if (used[s] === 1) continue;
    if (count === 256) {
      const nq = new NeuQuant(speed, 256, px);
      return {
        indices: nq.indexPixels(px),
        palette: nq.colorMapRgb(),
        transparent: hasT ? nq.indexOf(tr, tg, tb, 0) : null,
      };
    }
    used[s] = 1;
    keys[s] = key;
    distinct[count++] = key;
  }

  const sorted = distinct.subarray(0, count).sort();
  const palette = new Uint8Array(count * 3);
  for (let i = 0; i < count; i++) {
    const key = sorted[i];
    palette[i * 3] = key >>> 24;
    palette[i * 3 + 1] = (key >>> 16) & 255;
    palette[i * 3 + 2] = (key >>> 8) & 255;
    let s = Math.imul(key, 0x9e3779b1) >>> 22;
    while (keys[s] !== key) s = (s + 1) & SET_MASK;
    slotIndex[s] = i;
  }

  const indices = new Uint8Array(n);
  let transparent: number | null = null;
  prev = -1;
  let prevIndex = 0;
  for (let p = 0, o = 0; p < n; p++, o += 4) {
    const key = ((px[o] << 24) | (px[o + 1] << 16) | (px[o + 2] << 8) | px[o + 3]) >>> 0;
    if (key !== prev) {
      prev = key;
      let s = Math.imul(key, 0x9e3779b1) >>> 22;
      while (keys[s] !== key) s = (s + 1) & SET_MASK;
      prevIndex = slotIndex[s];
    }
    indices[p] = prevIndex;
  }
  if (hasT) {
    const key = ((tr << 24) | (tg << 16) | (tb << 8)) >>> 0;
    let s = Math.imul(key, 0x9e3779b1) >>> 22;
    while (keys[s] !== key) s = (s + 1) & SET_MASK;
    transparent = slotIndex[s];
  }
  return { indices, palette, transparent };
}
