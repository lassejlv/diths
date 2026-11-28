import { dither, type DitherOptions, type RgbaPixels } from "diths";

/** A dithering implementation the playground can render with. */
export interface Engine {
  id: string;
  label: string;
  dither(input: RgbaPixels, options: DitherOptions): Promise<RgbaPixels>;
}

/** The published library: the pure-TypeScript dith engine. */
export const engines: Engine[] = [{ id: "diths", label: "diths (TypeScript)", dither: (input, options) => dither(input, options) }];
