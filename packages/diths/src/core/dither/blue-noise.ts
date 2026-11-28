/**
 * The 64x64 toroidal Void-and-Cluster blue-noise mask (dither.rs blue_noise_64 and
 * generate_void_and_cluster, after Ulichney 1993). Energies are f32 sums of a truncated Gaussian,
 * the prototype is seeded by SplitMix64, and every scan keeps the first strict extreme in index
 * order, so the ranks match Rust's exactly. The mask is generated on first use and cached.
 */

import { exp } from "../math/detmath.ts";
import { f32 } from "../math/f32.ts";
import { SplitMix64 } from "../math/splitmix.ts";

const RADIUS = 5;
const SIGMA = f32(1.9);
const TAPS = (2 * RADIUS + 1) * (2 * RADIUS + 1);
const TAP_DX = new Int32Array(TAPS);
const TAP_DY = new Int32Array(TAPS);
const TAP_W = new Float32Array(TAPS);
{
  const denom = f32(f32(2 * SIGMA) * SIGMA);
  let t = 0;
  for (let dy = -RADIUS; dy <= RADIUS; dy++) {
    for (let dx = -RADIUS; dx <= RADIUS; dx++, t++) {
      const d2 = dx * dx + dy * dy;
      TAP_DX[t] = dx;
      TAP_DY[t] = dy;
      TAP_W[t] = exp(f32(-d2 / denom));
    }
  }
}

/** Add `sign` times the Gaussian centred on (cx, cy) to `energy`, wrapping around the torus. */
function addEnergy(energy: Float32Array, size: number, cx: number, cy: number, sign: number): void {
  for (let t = 0; t < TAPS; t++) {
    let nx = (cx + TAP_DX[t]) % size;
    if (nx < 0) nx += size;
    let ny = (cy + TAP_DY[t]) % size;
    if (ny < 0) ny += size;
    energy[ny * size + nx] += sign * TAP_W[t];
  }
}

let mask64: Float32Array | null = null;

/** blue_noise_64: the cached 64x64 mask. */
export function blueNoise64(): Float32Array {
  return (mask64 ??= generateVoidAndCluster(64));
}

/** generate_void_and_cluster: a tileable `size x size` threshold array in [0, 1), `(rank + 0.5) / n` per cell. */
export function generateVoidAndCluster(size: number): Float32Array {
  const n = size * size;
  const initOnes = Math.floor(n / 10);
  const rng = new SplitMix64(0, 0xb10e4015, 0xe0000042);
  const words = new Uint32Array(2);
  const highWordMod = 4294967296 % n;
  const pattern = new Uint8Array(n);
  const energy = new Float32Array(n);
  let placed = 0;
  while (placed < initOnes) {
    rng.nextU64(words);
    const idx = ((words[0] % n) * highWordMod + (words[1] % n)) % n;
    if (!pattern[idx]) {
      pattern[idx] = 1;
      addEnergy(energy, size, idx % size, Math.floor(idx / size), 1);
      placed++;
    }
  }

  for (let iter = 0; iter < 256; iter++) {
    let maxClusterIdx = 0;
    let maxClusterVal = -Infinity;
    for (let i = 0; i < n; i++) {
      if (pattern[i] && energy[i] > maxClusterVal) {
        maxClusterVal = energy[i];
        maxClusterIdx = i;
      }
    }
    pattern[maxClusterIdx] = 0;
    addEnergy(energy, size, maxClusterIdx % size, Math.floor(maxClusterIdx / size), -1);

    let minVoidIdx = 0;
    let minVoidVal = Infinity;
    for (let i = 0; i < n; i++) {
      if (!pattern[i] && energy[i] < minVoidVal) {
        minVoidVal = energy[i];
        minVoidIdx = i;
      }
    }
    pattern[minVoidIdx] = 1;
    addEnergy(energy, size, minVoidIdx % size, Math.floor(minVoidIdx / size), 1);

    if (minVoidIdx === maxClusterIdx) break;
  }

  const ranks = new Uint32Array(n);

  const p1 = pattern.slice();
  const e1 = energy.slice();
  for (let rank = initOnes - 1; rank >= 0; rank--) {
    let bestIdx = 0;
    let bestVal = -Infinity;
    for (let i = 0; i < n; i++) {
      if (p1[i] && e1[i] > bestVal) {
        bestVal = e1[i];
        bestIdx = i;
      }
    }
    p1[bestIdx] = 0;
    addEnergy(e1, size, bestIdx % size, Math.floor(bestIdx / size), -1);
    ranks[bestIdx] = rank;
  }

  const half = Math.floor(n / 2);
  for (let rank = initOnes; rank < half; rank++) {
    let bestIdx = 0;
    let bestVal = Infinity;
    for (let i = 0; i < n; i++) {
      if (!pattern[i] && energy[i] < bestVal) {
        bestVal = energy[i];
        bestIdx = i;
      }
    }
    pattern[bestIdx] = 1;
    addEnergy(energy, size, bestIdx % size, Math.floor(bestIdx / size), 1);
    ranks[bestIdx] = rank;
  }

  const invEnergy = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (!pattern[i]) addEnergy(invEnergy, size, i % size, Math.floor(i / size), 1);
  }
  for (let rank = half; rank < n; rank++) {
    let bestIdx = 0;
    let bestVal = -Infinity;
    for (let i = 0; i < n; i++) {
      if (!pattern[i] && invEnergy[i] > bestVal) {
        bestVal = invEnergy[i];
        bestIdx = i;
      }
    }
    pattern[bestIdx] = 1;
    addEnergy(invEnergy, size, bestIdx % size, Math.floor(bestIdx / size), -1);
    ranks[bestIdx] = rank;
  }

  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = f32(f32(ranks[i] + 0.5) / n);
  return out;
}
