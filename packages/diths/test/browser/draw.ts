// drawTo: dithered pixels straight into a canvas, crisp at whole-number scales.
import { expect, test } from "vite-plus/test";
import { dither } from "../../dist/index.js";

const width = 12;
const height = 7;
const data = new Uint8ClampedArray(width * height * 4);
for (let i = 0; i < width * height; i++) data.set([(i * 37) % 256, (i * 11) % 256, (i * 5) % 256, 255], i * 4);

test("drawTo resizes a canvas and paints every pixel as a scale x scale block", async () => {
  const out = await dither({ data, width, height }, "gameboy");
  for (const scale of [1, 3]) {
    const canvas = new OffscreenCanvas(1, 1);
    out.drawTo(canvas, { scale });
    expect([canvas.width, canvas.height]).toEqual([width * scale, height * scale]);
    const got = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
    for (let y = 0; y < canvas.height; y++) {
      for (let x = 0; x < canvas.width; x++) {
        const s = (Math.floor(y / scale) * width + Math.floor(x / scale)) * 4;
        const d = (y * canvas.width + x) * 4;
        expect([...got.subarray(d, d + 4)]).toEqual([...out.data.subarray(s, s + 4)]);
      }
    }
  }
});

test("drawTo paints into a 2D context at an offset without resizing it", async () => {
  const out = await dither({ data, width, height }, "pico8");
  const canvas = document.createElement("canvas");
  canvas.width = 40;
  canvas.height = 30;
  const ctx = canvas.getContext("2d")!;
  out.drawTo(ctx, { x: 5, y: 4, scale: 2 });
  expect([canvas.width, canvas.height]).toEqual([40, 30]);
  const got = ctx.getImageData(5, 4, width * 2, height * 2).data;
  expect([...got.subarray(0, 4)]).toEqual([...out.data.subarray(0, 4)]);
  const last = (height * 2 * width * 2 - 1) * 4;
  expect([...got.subarray(last, last + 4)]).toEqual([...out.data.subarray(out.data.length - 4)]);
  expect(() => out.drawTo(ctx, { scale: 1.5 })).toThrow(/scale/);
});
