import type { Recipe, ColorUsage, ImageDataLike, RgbaPixels } from "./types.ts";
import type { SvgShape } from "./generated.ts";
import * as engine from "./engine.ts";
import { toDithError } from "./errors.ts";
import { drawTo, type DrawOptions, type DrawTarget } from "./core/render/canvas.ts";

const MIME: Record<string, string> = { png: "image/png", gif: "image/gif", svg: "image/svg+xml", webp: "image/webp", jpeg: "image/jpeg", bmp: "image/bmp", tiff: "image/tiff" };

/** Output formats of `encode()`, `toBlob()` and `toDataURL()`, each byte-identical on every runtime (JPEG drops alpha). */
export type Format = "png" | "gif" | "svg" | "webp" | "jpeg" | "bmp" | "tiff";

/** `toSVG()` options; they default to the recipe's `svgShape` and `svgSkipBg`. */
export interface SvgOptions {
  svgShape?: SvgShape;
  svgSkipBg?: boolean;
}

/**
 * A dithered image. It is `{ data, width, height }` pixels, so it can go straight back into
 * `dither()`, and it encodes itself to the same bytes on every runtime.
 */
export class DitherResult implements RgbaPixels {
  /** RGBA pixels, 4 bytes per pixel, row by row. */
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
  /** The palette as hex colors, darkest-first as dith resolves it. */
  readonly palette: string[];
  /** How many pixels use each palette color. */
  readonly histogram: ColorUsage[];
  /** Size of the input before resizing. */
  readonly source: { width: number; height: number };
  /** Size the dither ran at (smaller than the output with `pixelSize`). */
  readonly working: { width: number; height: number };
  /**
   * The complete recipe this was rendered with. Pass it back as `{ recipe }`, or save it as JSON,
   * to get the same pixels again.
   */
  readonly recipe: Recipe;
  /** @internal */
  constructor(out: engine.Rendered, recipe: Recipe) {
    this.data = out.rgba;
    this.width = out.width;
    this.height = out.height;
    this.palette = out.palette;
    this.histogram = out.histogram;
    this.source = out.source;
    this.working = out.working;
    this.recipe = recipe;
  }

  /** The pixels as `ImageData` where the runtime has it (browsers, Deno), else as `{ data, width, height }`. */
  toImageData(): ImageDataLike {
    if (typeof ImageData === "function") return new ImageData(new Uint8ClampedArray(this.data), this.width, this.height) as ImageDataLike;
    return { data: new Uint8ClampedArray(this.data), width: this.width, height: this.height } as ImageDataLike;
  }

  /**
   * Paint the pixels into a canvas (resized to fit) or a 2D context (at options.x, options.y),
   * crisp at a whole-number options.scale. No encoding round trip.
   */
  drawTo(target: DrawTarget, options?: DrawOptions): void {
    drawTo(target, this, options);
  }

  /** Encode as file bytes, identical on every runtime. Encoders other than PNG load on first use. */
  async encode(format: Format, options: SvgOptions = {}): Promise<Uint8Array> {
    const exp = {
      ...this.recipe.export,
      ...(options.svgShape !== undefined && { svg_shape: options.svgShape }),
      ...(options.svgSkipBg !== undefined && { svg_skip_bg: options.svgSkipBg }),
    };
    try {
      return await engine.encode(this.data, this.width, this.height, format, exp);
    } catch (err) {
      throw toDithError(err);
    }
  }

  /** PNG bytes (indexed when the palette allows), identical on every runtime. */
  toPNG(): Promise<Uint8Array> {
    return this.encode("png");
  }

  /** GIF bytes, identical on every runtime (quantized to 256 colors when the image has more). */
  toGIF(): Promise<Uint8Array> {
    return this.encode("gif");
  }

  /** An SVG document of run-length merged rects, circles or dots. */
  async toSVG(options?: SvgOptions): Promise<string> {
    return new TextDecoder().decode(await this.encode("svg", options));
  }

  /** A `Blob` of the encoded image, for downloads, uploads and object URLs. */
  async toBlob(format: Format = "png"): Promise<Blob> {
    return new Blob([(await this.encode(format)) as Uint8Array<ArrayBuffer>], { type: MIME[format] });
  }

  /** A `data:` URL of the encoded image, for `<img src>` and CSS. */
  async toDataURL(format: Format = "png"): Promise<string> {
    const bytes = await this.encode(format);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:${MIME[format]};base64,${btoa(binary)}`;
  }
}
