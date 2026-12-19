import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { parseSVG, rasterize, type SVGGroup, type SVGRoot } from "@stacksjs/ts-svg";
import type { AnimateResult, DitherResult, GenerateOptions, RgbaPixels } from "diths";
import { applyHolds, applyPingPong } from "../../diths/src/core/animate/frames.ts";
import { decodeImage } from "../../diths/src/core/codecs/index.ts";
import { parseHex } from "../../diths/src/core/color.ts";
import { countChangedPixels } from "../../diths/src/core/diff.ts";
import { invalid, invalidAsset } from "../../diths/src/core/errors.ts";
import { inflateParams } from "../../diths/src/core/generate/command.ts";
import { coverage, signedDistance } from "../../diths/src/core/generate/shape.ts";
import { compositeOverlay } from "../../diths/src/core/overlay.ts";
import { Palette } from "../../diths/src/core/palette/palette.ts";
import { colorHistogram } from "../../diths/src/core/pipeline.ts";
import { resizeNearest, resizeTriangle } from "../../diths/src/core/preprocess/resample.ts";
import type { Image, OverlayOptions } from "../../diths/src/core/types.ts";
import { asImage } from "../../diths/src/engine.ts";
import { buildGenerate } from "../../diths/src/options.ts";

import type { Flags } from "./flags.ts";

function strokeMask(root: SVGRoot, width: number, height: number) {
  const scale = 4;
  const samples = rasterize(root, { width: width * scale, height: height * scale, tolerance: 0.001 });
  const data = new Uint8Array(width * height * 4);
  const edge = 0.5 - 1 / (scale * scale);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let count = 0, r = 0, g = 0, b = 0;
      for (let dy = 0; dy < scale; dy++) {
        let p = ((y * scale + dy) * samples.width + x * scale) * 4;
        for (let dx = 0; dx < scale; dx++, p += 4) {
          if (samples.data[p + 3] < edge * 255) continue;
          count++;
          r += samples.data[p];
          g += samples.data[p + 1];
          b += samples.data[p + 2];
        }
      }
      if (!count) continue;
      const i = (y * width + x) * 4;
      data[i] = Math.round(r / count);
      data[i + 1] = Math.round(g / count);
      data[i + 2] = Math.round(b / count);
      data[i + 3] = Math.round(255 * count / (scale * scale));
    }
  }
  return { width, height, data };
}

function* render(root: SVGRoot, width?: number, height?: number, kind?: "shape" | "paint" | "overlay") {
  const w = Math.max(1, Math.round(width ?? (height ? height * root.width / root.height : root.width)));
  const h = Math.max(1, Math.round(height ?? (width ? width * root.height / root.width : root.height)));
  if (!(w <= 16384 && h <= 16384)) throw new Error(`invalid SVG size ${w}x${h}`);
  if (width && height) root.preserveAspectRatio.align = "none";
  if (kind === "overlay" && w * h <= 1024 * 1024 && root.children.every(node =>
    node.tag === "path" && node.stroke && node.fill === null && !node.mask && node.strokeOpacity == null && node.opacity == null
  )) {
    yield strokeMask(root, w, h);
    return;
  }
  if (kind !== "shape") {
    yield rasterize(root, { width: w, height: h });
    return;
  }
  let level: SVGRoot | SVGGroup = root;
  while (level.children.length === 1 && level.children[0].tag === "g") level = level.children[0];
  for (const node of level.children) {
    level.children = [node];
    yield rasterize(root, { width: w, height: h });
  }
}

async function* readImages(path: string, width?: number, height?: number, kind?: "shape" | "paint" | "overlay") {
  try {
    const bytes = await (path === "-" ? Bun.stdin : Bun.file(path)).bytes();
    const head = new TextDecoder().decode(bytes.subarray(0, 1024)).trimStart();
    if (/\.svg$/i.test(path) || (/^<(?:svg|\?xml|!--)/.test(head) && head.includes("<svg"))) {
      yield* render(parseSVG(bytes), width, height, kind);
    } else {
      const image = await decodeImage(bytes);
      if (width && height && (width !== image.width || height !== image.height)) {
        yield (kind === "overlay" ? resizeNearest : resizeTriangle)(image, width, height);
      } else yield image;
    }
  } catch (error) {
    if (!kind) throw error;
    throw invalidAsset(kind, path, error instanceof Error ? error.message : String(error));
  }
}

export async function loadAsset(path: string, width?: number, height?: number): Promise<RgbaPixels> {
  const { value } = await readImages(path, width, height).next();
  if (!value) throw new Error(`No image in ${path}`);
  return value;
}

export async function prepareShape(pattern: string, flags: Flags, options: GenerateOptions): Promise<void> {
  const paths: string[] = flags.shape ?? [];
  if (pattern === "inflate" && !paths.length) throw invalid("shape", "inflate needs --shape <svg|png>");
  if (pattern !== "inflate" && (paths.length || flags.paint)) throw invalid("shape", `--shape and --paint only apply to inflate, not ${pattern}`);
  inflateParams(options);
  if (pattern !== "inflate") return;
  const { recipe, width: w, height: h, canvasWidth, canvasHeight } = options;
  const { source } = buildGenerate(pattern, { recipe, width: w, height: h, canvasWidth, canvasHeight });
  const width = Number(source.width);
  const height = Number(source.height);
  if (!(width >= 1 && width <= 16384 && height >= 1 && height <= 16384)) throw invalid("canvas", "dimensions must be in 1..=16384");
  const fields: Float32Array[] = [];
  for (const path of paths) {
    for await (const img of readImages(path, width, height, "shape")) {
      fields.push(signedDistance(img, flags.shapeChannel ?? "alpha"));
    }
  }
  if (!fields.length) throw invalidAsset("shape", paths[0], "holds no filled shapes");
  let paint = null;
  if (flags.paint) {
    for await (const img of readImages(flags.paint, width, height, "paint")) paint = coverage(img, "darkness").map((v) => 1 - v);
  }
  Object.assign(options, { shape: { width, height, fields, paint } });
}

async function overlayFrames(flags: Flags, total: number): Promise<string[]> {
  const spec = flags.overlayFrames;
  if (!spec) return [];
  const directory = await stat(spec).then((s) => s.isDirectory(), () => false);
  const paths = directory
    ? (await readdir(spec)).filter((name) => /\.(svg|png|gif|webp|jpe?g|bmp|tiff?)$/i.test(name)).sort().map((name) => join(spec, name))
    : spec.split(",").map((name) => name.trim()).filter(Boolean);
  const { holdStart = 0, holdEnd = 0, pingPong } = flags;
  const n = total - holdStart - holdEnd;
  const count = pingPong && n > 2 ? n / 2 + 1 : n;
  if (paths.length !== count) throw invalid("overlay-frames", `lists ${paths.length} overlays but the animation has ${count} frames`);
  if (pingPong) applyPingPong(paths);
  applyHolds(paths, holdStart, holdEnd);
  return paths;
}

export async function applyOverlays(result: DitherResult | AnimateResult, flags: Flags): Promise<void> {
  const frames = "frames" in result ? result.frames : [result];
  const paths = await overlayFrames(flags, frames.length);
  const opts: OverlayOptions = {
    layers: flags.overlay ?? [],
    alpha: flags.overlayAlpha ?? "threshold",
    color: typeof flags.overlayColor === "string" ? parseHex(flags.overlayColor) : flags.overlayColor ?? null,
  };
  const { layers, alpha, color } = opts;
  if (layers.length || color || alpha !== "threshold") {
    Object.assign(result.recipe, { overlay: { alpha, ...(layers.length && { layers }), ...(color && { color }) } });
  }
  if (!layers.length && !paths.length) return;
  const palette = Palette.fromHexList(result.palette.join(","));
  const images: Image[] = [];
  for (const path of layers) {
    for await (const img of readImages(path, result.width, result.height, "overlay")) images.push(img);
  }
  let previous: Image | undefined;
  const pixelSize = result.recipe.preprocess?.pixel_size ?? 1;
  for (const [i, frame] of frames.entries()) {
    const target = asImage(frame.data, frame.width, frame.height);
    for (const img of images) compositeOverlay(target, img, palette, opts, pixelSize);
    if (paths[i]) {
      for await (const img of readImages(paths[i], frame.width, frame.height, "overlay")) compositeOverlay(target, img, palette, opts, pixelSize);
    }
    if (previous && "changedPixels" in result) result.changedPixels[i] = countChangedPixels(previous, target);
    if (!previous) result.histogram.splice(0, result.histogram.length, ...colorHistogram(target));
    previous = target;
  }
}
