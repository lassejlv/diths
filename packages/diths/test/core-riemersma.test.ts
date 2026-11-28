import { expect, test } from "vite-plus/test";
import { hilbertWalk } from "../src/core/dither/riemersma.ts";

/** dither.rs hilbert_d2xy: curve distance to (x, y) on a `side x side` grid. */
function d2xy(side: number, d: number): [number, number] {
  let x = 0;
  let y = 0;
  for (let s = 1; s < side; s *= 2) {
    const rx = Math.floor(d / 2) & 1;
    const ry = (d ^ rx) & 1;
    if (ry === 0) {
      if (rx === 1) {
        x = s - 1 - x;
        y = s - 1 - y;
      }
      [x, y] = [y, x];
    }
    x += s * rx;
    y += s * ry;
    d = Math.floor(d / 4);
  }
  return [x, y];
}

test("hilbertWalk visits the in-bounds cells in curve order", () => {
  const sizes = [
    [1, 1],
    [1, 9],
    [9, 1],
    [2, 2],
    [3, 5],
    [16, 16],
    [17, 3],
    [31, 64],
    [100, 37],
    [64, 65],
  ];
  for (const [w, h] of sizes) {
    let side = 1;
    while (side < Math.max(w, h)) side *= 2;
    const expected: [number, number][] = [];
    for (let d = 0; d < side * side; d++) {
      const [x, y] = d2xy(side, d);
      if (x < w && y < h) expected.push([x, y]);
    }
    const visited: [number, number][] = [];
    hilbertWalk(side, w, h, { visit: (x, y) => visited.push([x, y]) });
    expect(visited, `${w}x${h}`).toEqual(expected);
  }
});
