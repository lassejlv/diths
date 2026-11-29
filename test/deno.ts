// Deno: the fixture cases plus file-path input, run with `deno run --no-lock --allow-read --allow-write --allow-env test/deno.ts`.
import { connectWorker, dither, generate, init, type Generator } from "../dist/index.js";
import { cases, input, sha256 } from "./fixtures.ts";

const info = await init();
let failed = 0;
for (const c of cases) {
  const out = c.generate ? await generate(c.generate as Generator, c.options) : await dither(input(c.input!), c.options);
  const bytes = c.format === "svg" ? out.toSVG() : c.format === "gif" ? out.toGIF() : out.toPNG();
  const ok = (await sha256(bytes)) === c.sha256;
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${c.id}`);
}
const path = await Deno.makeTempFile({ suffix: ".jpg" });
await Deno.writeFile(path, input("jpeg"));
const fromPath = await dither(path, { preset: "manga", maxDim: 480 });
await Deno.remove(path);
const ok = (await sha256(fromPath.toPNG())) === cases.find((c) => c.id === "jpeg-manga")!.sha256;
if (!ok) failed++;
console.log(`${ok ? "ok  " : "FAIL"} file path input`);
const worker = connectWorker(new Worker(new URL("./dith.worker.js", import.meta.url).href, { type: "module" }));
for (const c of cases.slice(0, 4)) {
  const out = c.generate ? await worker.generate(c.generate as Generator, c.options) : await worker.dither(input(c.input!), c.options);
  const bytes = c.format === "svg" ? out.toSVG() : c.format === "gif" ? out.toGIF() : out.toPNG();
  const same = (await sha256(bytes)) === c.sha256;
  if (!same) failed++;
  console.log(`${same ? "ok  " : "FAIL"} worker ${c.id}`);
}
worker.terminate();
console.log(`deno ${Deno.version.deno}, diths ${info.version} (decoders: ${info.decoders.join(", ")}): ${cases.length + 5 - failed} passed, ${failed} failed`);
if (failed) Deno.exit(1);
