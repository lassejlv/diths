/**
 * inflate.rs: puff flat shapes up like a pillow and light them like \`sphere\`. Each shape becomes a
 * signed distance field (exact Euclidean transform), several shapes melt together with a smooth
 * union, and the surface height follows a circular profile from the outline.
 */

import { cos, exp, hypot, powf, powi, sin } from "../math/detmath.ts";
import { asU32, clamp, f32, round } from "../math/f32.ts";
import { highlightShoulder, type InflateParams } from "./index.ts";

/** InflateShape: one signed distance field per shape and an optional paint (1 = unpainted). */
export interface InflateShape {
  width: number;
  height: number;
  fields: Float32Array[];
  paint: Float32Array | null;
}

const C_0_36 = f32(0.36);
const TAU = f32(2 * Math.PI);
const RADS_PER_DEG = f32(f32(Math.PI) / 180);

/** InflateShape::default_disc: a centred disc, 36% of the shorter side in radius. */
export function defaultDisc(width: number, height: number): InflateShape {
  const r = f32(Math.min(width, height) * C_0_36);
  const cx = f32(f32(width - 1) * 0.5);
  const cy = f32(f32(height - 1) * 0.5);
  const field = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const dy = f32(y - cy);
    for (let x = 0; x < width; x++) field[y * width + x] = f32(hypot(f32(x - cx), dy) - r);
  }
  return { width, height, fields: [field], paint: null };
}

function smoothMin(a: number, b: number, k: number): number {
  const lo = a < b ? a : b;
  if (k <= 0) return lo;
  const d = f32(k - Math.abs(f32(a - b)));
  const h = f32((d > 0 ? d : 0) / k);
  return f32(lo - f32(f32(f32(h * h) * k) * 0.25));
}

/** Three box-blur passes per axis with clamped edges (inflate.rs blur, f32 running sums). */
function blur(values: Float32Array, w: number, h: number, sigma: number): void {
  const radius = asU32(round(f32(f32(Math.sqrt(f32(f32(f32(sigma * sigma) * 4) + 1))) * 0.5)));
  if (radius === 0) return;
  const tmp = new Float32Array(values.length);
  const norm = f32(1 / (2 * radius + 1));
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let acc = -0;
      for (let i = 0; i <= 2 * radius; i++) acc = f32(acc + values[row + Math.min(Math.max(i - radius, 0), w - 1)]);
      for (let x = 0; x < w; x++) {
        tmp[row + x] = f32(acc * norm);
        acc = f32(acc + f32(values[row + Math.min(x + radius + 1, w - 1)] - values[row + Math.max(x - radius, 0)]));
      }
    }
    for (let x = 0; x < w; x++) {
      let acc = -0;
      for (let i = 0; i <= 2 * radius; i++) acc = f32(acc + tmp[Math.min(Math.max(i - radius, 0), h - 1) * w + x]);
      for (let y = 0; y < h; y++) {
        values[y * w + x] = f32(acc * norm);
        acc = f32(acc + f32(tmp[Math.min(y + radius + 1, h - 1) * w + x] - tmp[Math.max(y - radius, 0) * w + x]));
      }
    }
  }
}

const C_0_18 = f32(0.18);
const C_0_65 = f32(0.65);
const C_0_14 = f32(0.14);
const C_0_15 = f32(0.15);
const C_0_92 = f32(0.92);
const C_0_1 = f32(0.1);
const C_0_02 = f32(0.02);
const C_0_46 = f32(0.46);
const C_0_11 = f32(0.11);
const C_1_6 = f32(1.6);
const C_0_78 = f32(0.78);
const C_2_6 = f32(2.6);
const C_1E_6 = f32(1e-6);

/** inflate_tones: one tone per pixel in [0, 1] (1 = paper), lit from \`angle_deg\` and orbiting with \`phase\`. */
export function inflateTones(shape: InflateShape, angleDeg: number, phase: number, amp: number, params: InflateParams): Float32Array {
  const w = shape.width;
  const h = shape.height;
  const n = w * h;
  const field = new Float32Array(n);
  const fields = shape.fields;
  for (let i = 0; i < n; i++) {
    if (!fields.length) {
      field[i] = Infinity;
      continue;
    }
    let acc = fields[0][i];
    for (let k = 1; k < fields.length; k++) acc = smoothMin(acc, fields[k][i], params.blend);
    field[i] = acc;
  }
  const height = new Float32Array(n);
  let thickness = 0;
  for (let i = 0; i < n; i++) {
    const nd = -field[i];
    const v = nd > 0 ? nd : 0;
    height[i] = v;
    if (v > thickness) thickness = v;
  }
  const tones = new Float32Array(n).fill(1);
  if (thickness <= 0) return tones;
  const sigma = f32(thickness * C_0_18);
  blur(height, w, h, sigma > 1 ? sigma : 1);
  let peak = 0;
  for (let i = 0; i < n; i++) if (height[i] > peak) peak = height[i];
  if (!(peak > C_1E_6)) peak = C_1E_6;
  const scale = f32(params.depth * thickness);
  for (let i = 0; i < n; i++) {
    const q = f32(height[i] / peak);
    const t = q < 1 ? q : 1;
    const u = f32(1 - t);
    height[i] = f32(scale * f32(Math.sqrt(f32(1 - f32(u * u)))));
  }

  const rad = f32(f32(angleDeg + f32(phase * 360)) * RADS_PER_DEG);
  const tilt = phase === 0 ? C_0_65 : clamp(f32(C_0_65 + f32(f32(C_0_14 * amp) * sin(f32(phase * TAU)))), C_0_15, C_0_92);
  const lx = f32(cos(rad) * tilt);
  const ly = f32(-sin(rad) * tilt);
  const lzSq = f32(f32(1 - f32(lx * lx)) - f32(ly * ly));
  const lz = f32(Math.sqrt(lzSq > C_0_1 ? lzSq : C_0_1));
  const hz = f32(lz + 1);
  const invHlen = f32(1 / f32(Math.sqrt(f32(f32(f32(lx * lx) + f32(ly * ly)) + f32(hz * hz)))));

  let x0 = w;
  let x1 = 0;
  let y1 = 0;
  for (let i = 0; i < n; i++) {
    if (!(field[i] < 0)) continue;
    const x = i % w;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    const y = (i - x) / w;
    if (y > y1) y1 = y;
  }
  const span = f32(Math.max(x1 - x0, 0) + 1);
  const scx = f32(f32(x0 + x1) * 0.5);
  const scy = f32(y1 - f32(span * C_0_02));
  const srx = f32(span * C_0_46);
  const sry = f32(span * C_0_11);
  const gs = params.ground_shadow;
  const paint = shape.paint;
  const at = (x: number, y: number) => height[Math.min(y, h - 1) * w + Math.min(x, w - 1)];

  for (let y = 0; y < h; y++) {
    const v = gs > 0 ? f32(f32(y - scy) / sry) : 0;
    const vv = f32(v * v);
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let background = 1;
      if (gs > 0) {
        const u = f32(f32(x - scx) / srx);
        background = f32(1 - f32(gs * exp(f32(-f32(f32(u * u) + vv) * C_1_6))));
      }
      const cov = clamp(f32(0.5 - field[i]), 0, 1);
      if (cov <= 0) {
        tones[i] = background;
        continue;
      }
      const sx = f32(f32(at(x + 1, y) - at(x > 0 ? x - 1 : 0, y)) * 0.5);
      const sy = f32(f32(at(x, y + 1) - at(x, y > 0 ? y - 1 : 0)) * 0.5);
      const inv = f32(1 / f32(Math.sqrt(f32(f32(f32(sx * sx) + f32(sy * sy)) + 1))));
      const nx = f32(-sx * inv);
      const ny = f32(-sy * inv);
      const nz = inv;
      const nl = f32(f32(nx * lx) + f32(ny * ly));
      const dRaw = f32(nl + f32(nz * lz));
      const diffuse = dRaw > 0 ? dRaw : 0;
      const sRaw = f32(f32(nl + f32(nz * hz)) * invHlen);
      const spec = powi(sRaw > 0 ? sRaw : 0, 28);
      const rRaw = f32(1 - nz);
      const rim = powf(rRaw > 0 ? rRaw : 0, C_2_6);
      const lit = highlightShoulder(f32(f32(f32(params.ambient + f32(diffuse * C_0_78)) + f32(spec * params.specular)) + f32(rim * params.rim)));
      const surface = paint ? f32(lit * paint[i]) : lit;
      tones[i] = f32(background + f32(f32(surface - background) * cov));
    }
  }
  return tones;
}
