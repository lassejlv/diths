import type { Image } from "../types.ts";

export function coverage(image: Image, channel: "alpha" | "luminance" | "darkness"): Float32Array {
  const { width, height, data } = image;
  const mask = new Float32Array(width * height);
  for (let i = 0; i < mask.length; i++) {
    const j = i * 4;
    const alpha = data[j + 3] / 255;
    const luma = (0.2126 * data[j] + 0.7152 * data[j + 1] + 0.0722 * data[j + 2]) / 255;
    mask[i] = channel === "alpha" ? alpha : (channel === "luminance" ? luma : 1 - luma) * alpha;
  }
  return mask;
}

function distance(mask: Float32Array, w: number, h: number, inside: boolean): Float32Array {
  const grid = mask.map((v) => (v >= 0.5) === inside ? 0 : 1e20);
  const size = Math.max(w, h);
  const line = new Float32Array(size);
  const sites = new Int32Array(size);
  const edges = new Float64Array(size + 1);
  function pass(start: number, stride: number, n: number) {
    let k = 0;
    sites[0] = 0;
    edges[0] = -Infinity;
    for (let q = 0; q < n; q++) line[q] = grid[start + q * stride];
    for (let q = 1; q < n; q++) {
      let s: number;
      for (;;) {
        const p = sites[k];
        s = (line[q] - line[p] + q * q - p * p) / (2 * (q - p));
        if (s > edges[k]) break;
        k--;
      }
      sites[++k] = q;
      edges[k] = s;
    }
    edges[k + 1] = Infinity;
    k = 0;
    for (let q = 0; q < n; q++) {
      while (edges[k + 1] < q) k++;
      const p = sites[k];
      grid[start + q * stride] = (q - p) ** 2 + line[p];
    }
  }
  for (let x = 0; x < w; x++) pass(x, w, h);
  for (let y = 0; y < h; y++) pass(y * w, 1, w);
  return grid;
}

export function signedDistance(image: Image, channel: "alpha" | "luminance" | "darkness"): Float32Array {
  const mask = coverage(image, channel);
  if (mask.every((v) => v >= 0.5)) {
    const { width, height } = image;
    for (let i = 0; i < mask.length; i++) {
      const x = i % width;
      const y = Math.floor(i / width);
      mask[i] = -0.5 - Math.min(x, y, width - x - 1, height - y - 1);
    }
    return mask;
  }
  const inside = distance(mask, image.width, image.height, true);
  const outside = distance(mask, image.width, image.height, false);
  for (let i = 0; i < mask.length; i++) {
    const c = mask[i];
    const d = c >= 0.5 ? 0.5 - Math.sqrt(outside[i]) : Math.sqrt(inside[i]) - 0.5;
    mask[i] = Math.abs(d) <= 1 && c > 0 && c < 1 ? 0.5 - c : d;
  }
  return mask;
}
