import { dither, type DitherOptions, type RgbaPixels } from "diths";
import { PRESETS, resolveRecipe, runPipeline, type ResolvedRecipe } from "../../../packages/diths/src/core/index.ts";

/** A dithering implementation the playground can render with. */
export interface Engine {
  id: string;
  label: string;
  dither(input: RgbaPixels, options: DitherOptions): Promise<RgbaPixels>;
}

/** The pure-TypeScript core, straight from source. Presets that reach an unported feature throw. */
async function ditherTs(input: RgbaPixels, options: DitherOptions): Promise<RgbaPixels> {
  const preset = PRESETS.find((p) => p.id === options.preset);
  const recipe = resolveRecipe((preset?.recipe ?? {}) as Partial<ResolvedRecipe>);
  const data = new Uint8Array(input.data.buffer, input.data.byteOffset, input.data.byteLength);
  const out = runPipeline({ width: input.width, height: input.height, data }, recipe);
  return { data: new Uint8ClampedArray(out.image.data.buffer), width: out.image.width, height: out.image.height };
}

export const engines: Engine[] = [
  { id: "wasm", label: "WebAssembly", dither: (input, options) => dither(input, options) },
  { id: "ts", label: "TypeScript (port)", dither: ditherTs },
];
