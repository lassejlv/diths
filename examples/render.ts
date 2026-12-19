import { dither, generate } from "diths";

const path = Bun.argv[2];
const result = path
  ? await dither(Bun.file(path), { preset: "risograph", maxDim: 1024 })
  : await generate("sphere", { preset: "risograph", canvasWidth: 480, canvasHeight: 480 });

await Bun.write("dithered.png", await result.toPNG());
console.log(`dithered.png: ${result.width}×${result.height}, ${result.palette.join(", ")}`);
