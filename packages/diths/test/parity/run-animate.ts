/**
 * Parity runner for `dith animate` cases: resolve the plan from the oracle argv, dither the frames
 * and check them against the oracle's decoded frames before anything is encoded (so frame logic is
 * verified while an encoder is still missing), then the recipe, every encoded output and the report.
 */

import { decodeImage } from "../../src/core/codecs/index.ts";
import { animateFrames, animateReportToJson, finishAnimate, renderAnimate, resolveAnimate, type AnimateCommandOptions, type AnimateHost, type AnimateReport, type AnimateResult } from "../../src/core/animate/command.ts";
import { composeSpritesheet } from "../../src/core/animate/frames.ts";
import { DithError, notPorted, type Palette } from "../../src/core/index.ts";
import type { Frame, Image } from "../../src/core/types.ts";
import { comparePixels, type Manifest, type OracleCase, type OracleOutput, type Result, type Source } from "./harness.ts";
import { caseOptions, checkEncoded, checkRecipe, expectError, Mismatch, same } from "./runners.ts";

/** Frames stacked top to bottom, as the oracle stores animation pixels. */
function stack(images: readonly Image[]): Image {
  const { width, height } = images[0];
  const data = new Uint8Array(width * height * 4 * images.length);
  images.forEach((img, i) => data.set(img.data, i * width * height * 4));
  return { width, height: height * images.length, data };
}

/**
 * Frames as a GIF of them decodes: exact-palette GIFs store every opaque pixel as its palette entry
 * (the nearest one when a colour is not in it) and every pixel under alpha 128 as transparent black.
 * Null when the GIF would be quantized per frame (its pixels are only known after encoding).
 */
function gifView(frames: readonly Frame[], palette: Palette, perFramePalette: boolean): Image[] | null {
  const transparency = frames.some((f) => f.image.data.some((v, i) => (i & 3) === 3 && v < 128));
  if (perFramePalette || palette.length > (transparency ? 255 : 256)) return null;
  const exact = new Map(palette.colors.map((c, i) => [(c.r << 16) | (c.g << 8) | c.b, i]));
  return frames.map(({ image }) => {
    const data = new Uint8Array(image.data.length);
    for (let i = 0; i < data.length; i += 4) {
      const px = image.data;
      if (transparency && px[i + 3] < 128) continue;
      const index = exact.get((px[i] << 16) | (px[i + 1] << 8) | px[i + 2]) ?? palette.nearestIndexFromSrgb(Math.fround(px[i] / 255), Math.fround(px[i + 1] / 255), Math.fround(px[i + 2] / 255));
      const c = palette.colors[index];
      data[i] = c.r;
      data[i + 1] = c.g;
      data[i + 2] = c.b;
      data[i + 3] = 255;
    }
    return { width: image.width, height: image.height, data };
  });
}

/** Composited RGBA frames of an APNG (dispose None; blend Source or Over with binary alpha), for outputs that are not byte-identical. */
function decodeApng(bytes: Uint8Array): Image[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const head: Uint8Array[] = [];
  const frames: Image[] = [];
  let width = 0;
  let height = 0;
  let canvas: Uint8Array | null = null;
  let control: { w: number; h: number; x: number; y: number; blend: number } | null = null;
  let data: Uint8Array[] = [];
  const flush = () => {
    if (!control) return;
    const zlib = new Uint8Array(data.reduce((n, d) => n + d.length, 0));
    let o = 0;
    for (const d of data) zlib.set(d, (o += d.length) - d.length);
    const ihdr = head[1].slice();
    new DataView(ihdr.buffer).setUint32(8, control.w);
    new DataView(ihdr.buffer).setUint32(12, control.h);
    const idat = new Uint8Array(12 + zlib.length);
    new DataView(idat.buffer).setUint32(0, zlib.length);
    idat.set([73, 68, 65, 84], 4);
    idat.set(zlib, 8);
    const png = new Uint8Array([...head.flatMap((c, i) => (i === 1 ? [...ihdr] : [...c])), ...idat, 0, 0, 0, 0, 73, 69, 78, 68, 0, 0, 0, 0]);
    const part = decodeImage(png);
    canvas ??= new Uint8Array(width * height * 4);
    for (let y = 0; y < control.h; y++) {
      for (let x = 0; x < control.w; x++) {
        const s = (y * control.w + x) * 4;
        const d = ((control.y + y) * width + control.x + x) * 4;
        if (control.blend === 1 && part.data[s + 3] === 0) continue;
        canvas.set(part.data.subarray(s, s + 4), d);
      }
    }
    frames.push({ width, height, data: canvas.slice() });
    data = [];
  };
  head.push(bytes.subarray(0, 8));
  for (let at = 8; at < bytes.length; ) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    const chunk = bytes.subarray(at, at + 12 + len);
    if (type === "IHDR") {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      head.push(chunk);
    } else if (type === "PLTE" || type === "tRNS") head.push(chunk);
    else if (type === "fcTL") {
      flush();
      control = { w: view.getUint32(at + 12), h: view.getUint32(at + 16), x: view.getUint32(at + 20), y: view.getUint32(at + 24), blend: bytes[at + 33] };
    } else if (type === "IDAT") data.push(bytes.subarray(at + 8, at + 8 + len));
    else if (type === "fdAT") data.push(bytes.subarray(at + 12, at + 8 + len));
    at += 12 + len;
  }
  flush();
  return frames;
}

async function checkFrames(source: Source, output: OracleOutput, images: readonly Image[], result: Result, what = "frames"): Promise<void> {
  const strip = stack(images);
  const diff = await comparePixels(source, output.image!, strip.width, images[0].height, strip.data);
  if (diff) throw new Mismatch(`${what}: ${diff}`);
  if (!result.checks.includes(what)) result.checks.push(what);
}

/** The pixels each oracle output holds, from the dithered frames (null when they are only known after encoding). */
function expectedImages(output: OracleOutput, o: AnimateCommandOptions, result: AnimateResult | { animation: AnimateResult["animation"] }, format: string): Image[] | null {
  const anim = result.animation!;
  const frames = /frame_(\d{4})\.png$/.exec(output.path);
  if (frames) return [anim.frames[Number(frames[1]) - 1].image];
  if (format === "spritesheet") return [composeSpritesheet(anim.frames, o.sheetCols ?? null).image];
  if (format === "gif") return gifView(anim.frames, anim.palette, !!o.perFramePalette);
  return anim.frames.map((f) => f.image);
}

/** The report as compact_report leaves it in the manifest. */
function compactReport(report: AnimateReport, builtinPalette: boolean): Record<string, unknown> {
  const plain = JSON.parse(animateReportToJson(report)) as Record<string, unknown>;
  const usage = report.color_usage;
  const total = usage.reduce((n, u) => n + u.pixels, 0);
  if (usage.length && usage.every((u) => u.percent === Math.round((u.pixels / total) * 10000) / 100)) plain.color_usage = usage.map((u) => u.hex + ":" + u.pixels);
  if (builtinPalette) delete plain.palette_colors;
  for (const k of ["dry_run", "source", "output", "preset", "algorithm", "color_space", "elapsed_ms", "recipe"]) delete plain[k];
  return plain;
}

export async function runAnimate(source: Source, manifest: Manifest, c: OracleCase, result: Result): Promise<void> {
  const { positionals, options } = await caseOptions(source, c.argv);
  const o = options as AnimateCommandOptions;
  const files = new Map<string, Uint8Array>();
  for (const name of c.inputs) files.set("{in}/" + name, await source.read("inputs/" + name));
  const host: AnimateHost = {
    exists: (path) => files.has(path),
    read: (path) => {
      const bytes = files.get(path);
      if (!bytes) throw new DithError("RUNTIME_ERROR", `reading '${path}': No such file or directory (os error 2)`, "");
      return bytes;
    },
    listImageFiles: () => null,
    decode: (path, bytes) => (path.endsWith(".svg") ? notPorted("input:svg") : decodeImage(bytes)),
  };
  const run = async () => {
    const plan = resolveAnimate(positionals, o, host);
    if (o.dryRun) {
      const out = renderAnimate(plan, host);
      checkRecipe(manifest, c, plan.recipe, result);
      same(compactReport(out.report, plan.recipe.palette.mode === "builtin"), c.report, "report");
      result.checks.push("report");
      return;
    }
    const stage = animateFrames(plan, host);
    // Frames first: they are verified even when the container encoder is not ported yet.
    if (plan.maxSize === null) {
      checkRecipe(manifest, c, plan.recipe, result);
      for (const output of c.outputs) {
        const want = expectedImages(output, o, stage, plan.format);
        if (want && output.image) await checkFrames(source, output, want, result);
      }
    }
    const rendered = finishAnimate(plan, stage);
    if (plan.maxSize !== null) {
      checkRecipe(manifest, c, plan.recipe, result);
      for (const output of c.outputs) {
        const want = expectedImages(output, o, rendered, plan.format);
        if (want && output.image) await checkFrames(source, output, want, result);
      }
    }
    for (const output of c.outputs) {
      const file = rendered.files.find((f) => f.path === "{out}/" + output.path);
      if (!file) throw new Mismatch(`no file for output ${output.path}`);
      if (plan.format === "apng" && output.image && output.image.frames > 1) {
        const sizes = { format: "apng", bytes: file.bytes.length, oracle: output.bytes };
        try {
          await checkEncoded(source, { ...output, image: undefined, ref: undefined }, "png", file.bytes, result);
        } catch (err) {
          if (!(err instanceof Mismatch)) throw err;
          await checkFrames(source, output, decodeApng(file.bytes), result, "decoded");
        }
        result.sizes = [sizes];
        continue;
      }
      await checkEncoded(source, output, output.format as "png" | "gif", file.bytes, result);
    }
    const report = compactReport(rendered.report, plan.recipe.palette.mode === "builtin");
    // An output that only decodes to the oracle's pixels (an encoder still differing in bytes) has its own size.
    if (result.checks.includes("decoded")) report.bytes_written = c.report?.bytes_written;
    same(report, c.report, "report");
    result.checks.push("report");
  };
  return c.exit !== 0 ? expectError(c, run, result) : run();
}
