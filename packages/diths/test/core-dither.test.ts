import { expect, test } from "vite-plus/test";
import { blueNoise64 } from "../src/core/dither/blue-noise.ts";
import { bayerMatrix } from "../src/core/dither/ordered.ts";

function ranks(mask: Float32Array): number[] {
  return Array.from(mask, (v) => v * mask.length - 0.5).sort((a, b) => a - b);
}

test("the blue-noise mask is a permutation of (k + 0.5) / 4096", () => {
  const mask = blueNoise64();
  expect(mask.length).toBe(4096);
  expect(ranks(mask)).toEqual(Array.from({ length: 4096 }, (_, k) => k));
  expect(blueNoise64()).toBe(mask);
});

test("Bayer matrices are permutations of (k + 0.5) / n^2", () => {
  for (const n of [2, 4, 8, 16]) expect(ranks(bayerMatrix(n))).toEqual(Array.from({ length: n * n }, (_, k) => k));
  expect(Array.from(bayerMatrix(2), (v) => v * 4 - 0.5)).toEqual([0, 2, 3, 1]);
});
