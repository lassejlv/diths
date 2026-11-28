import { describe, expect, test } from "vite-plus/test";
import { BUILTIN_PALETTES } from "../src/core/catalog.ts";
import type { ColorSpace, Rgb } from "../src/core/types.ts";
import { f32, f32Bits, f32FromBits } from "../src/core/math/f32.ts";
import { SplitMix64 } from "../src/core/math/splitmix.ts";
import { Palette } from "../src/core/palette/palette.ts";

// nearest.rs tests: the 32^3 grid must return exactly the full scan's index.

const SPACES: ColorSpace[] = ["oklab", "linear", "srgb"];
const WORDS = new Uint32Array(2);

function testPalettes(): Palette[] {
  const palettes = [
    ...BUILTIN_PALETTES.map((p) => Palette.byName(p.id)),
    Palette.byName("gray4"),
    Palette.byName("gray16"),
    Palette.byName("rgb332"),
    Palette.byName("web216"),
  ];
  const rng = new SplitMix64(7);
  for (const count of [2, 3, 5, 17, 64, 256, 300]) {
    const colors: Rgb[] = [];
    for (let i = 0; i < count; i++) {
      rng.nextU64(WORDS);
      colors.push({ r: WORDS[1] & 255, g: (WORDS[1] >>> 8) & 255, b: (WORDS[1] >>> 16) & 255 });
    }
    palettes.push(new Palette(`random-${count}`, "", colors));
  }
  // Near-duplicate and duplicate entries make ties and razor-thin cells.
  palettes.push(
    new Palette("ties", "", [
      { r: 10, g: 10, b: 10 },
      { r: 10, g: 10, b: 11 },
      { r: 200, g: 30, b: 30 },
      { r: 200, g: 30, b: 30 },
      { r: 11, g: 10, b: 10 },
    ]),
  );
  return palettes;
}

function reference(palette: Palette, space: ColorSpace, r: number, g: number, b: number): number {
  return space === "srgb" ? palette.nearestIndexFromSrgb(r, g, b) : palette.nearestIndexFromLinear(r, g, b, space);
}

const nextUp = (v: number) => (v === 0 ? f32FromBits(1) : v > 0 ? f32FromBits(f32Bits(v) + 1) : f32FromBits(f32Bits(v) - 1));
const nextDown = (v: number) => (v === 0 ? -f32FromBits(1) : v > 0 ? f32FromBits(f32Bits(v) - 1) : f32FromBits(f32Bits(v) + 1));

describe("Matcher returns the full scan's index", () => {
  for (const palette of testPalettes()) {
    test(palette.name, () => {
      for (const space of SPACES) {
        const matcher = palette.matcher(space);
        let mismatches = 0;
        let first = "";
        const check = (r: number, g: number, b: number) => {
          const want = reference(palette, space, r, g, b);
          const got = matcher.nearest(r, g, b);
          if (got !== want && mismatches++ === 0) first = `${space} [${r}, ${g}, ${b}]: ${got} vs ${want}`;
        };
        const rng = new SplitMix64(0xd17b ^ palette.length);
        for (let i = 0; i < 6000; i++) check(rng.nextF32(), rng.nextF32(), rng.nextF32());
        // Dark samples, where the cube root is steepest.
        for (let i = 0; i < 3000; i++) {
          rng.nextU64(WORDS);
          const scale = f32(Math.pow(10, -((WORDS[1] % 6) + 1)));
          check(f32(rng.nextF32() * scale), f32(rng.nextF32() * scale), f32(rng.nextF32() * scale));
        }
        const edges = [
          0,
          -0,
          1,
          f32(1.1754944e-38),
          f32(1e-12),
          f32(1e-5),
          0.5,
          nextDown(1),
          nextUp(1),
          f32(-1e-9),
          2,
          NaN,
          Infinity,
          -Infinity,
        ];
        for (const r of edges) for (const g of edges) for (const b of edges) check(r, g, b);
        // Cell boundaries and their neighbouring floats.
        for (let cell = 0; cell <= 32; cell++) {
          const v = f32(cell / 32);
          for (const edge of [nextDown(v), v, nextUp(v)]) {
            const other = rng.nextF32();
            check(edge, other, edge);
            check(other, edge, other);
            check(edge, edge, edge);
          }
        }
        // Bisect to adjacent samples where the scan's answer flips.
        for (let n = 0; n < 60; n++) {
          let a = [rng.nextF32(), rng.nextF32(), rng.nextF32()];
          let b = [rng.nextF32(), rng.nextF32(), rng.nextF32()];
          const ia = reference(palette, space, a[0], a[1], a[2]);
          if (ia === reference(palette, space, b[0], b[1], b[2])) continue;
          for (let k = 0; k < 40; k++) {
            const mid = [f32((a[0] + b[0]) / 2), f32((a[1] + b[1]) / 2), f32((a[2] + b[2]) / 2)];
            if (reference(palette, space, mid[0], mid[1], mid[2]) === ia) a = mid;
            else b = mid;
          }
          for (const base of [a, b]) {
            check(base[0], base[1], base[2]);
            for (let axis = 0; axis < 3; axis++) {
              const up = base.slice();
              up[axis] = Math.min(nextUp(up[axis]), 1);
              check(up[0], up[1], up[2]);
              const down = base.slice();
              down[axis] = Math.max(nextDown(down[axis]), 0);
              check(down[0], down[1], down[2]);
            }
          }
        }
        expect(mismatches, first).toBe(0);
      }
    });
  }
});
