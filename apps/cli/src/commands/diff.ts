/** `dith diff` (crates/dith-cli/src/commands/diff.rs): changed pixels between two images or consecutive animation frames. */

import { readFileSync, statSync } from "node:fs";
import {
  changedMask,
  decodeAnimatedFrames,
  diffFrames,
  diffFromMask,
  displayF64,
  DithError,
  encodePng,
  NOT_PORTED,
  highlightChanges,
  toJson,
  type Image,
  type ImageDiff,
} from "diths/core";
import { validation } from "diths/core/errors.ts";
import type { Matches } from "../args/parse.ts";
import { ioError, RuntimeError, writeOut } from "../io.ts";
import { extension, imageDimensions, listImageFiles, loadImage, writeOutputFile } from "../shared.ts";

const FLOATS = { changed_percent: "f64" } as const;

type DiffFrame = { image: Image; delayMs?: number };

const EOF_GIF = "Format error decoding Gif: Unexpected End of File: Unexpected End of File";
const repeat = (message: string) => `${message}: ${message}`;

/**
 * The animated containers decode_animated_frames opens, by extension. `header` returns how the image
 * crate rejects a file whose header cannot be read (`decoding <KIND> header of`), or undefined.
 */
const CONTAINERS: Record<string, { open: string; kind: string; header: (b: Uint8Array) => string | undefined }> = {
  gif: {
    open: "opening animated GIF",
    kind: "GIF",
    header: (b) =>
      b.length < 6
        ? EOF_GIF
        : ascii(b, 0, 6) !== "GIF87a" && ascii(b, 0, 6) !== "GIF89a"
          ? "Format error decoding Gif: malformed GIF header: malformed GIF header: malformed GIF header: malformed GIF header"
          : b.length < 13
            ? EOF_GIF
            : undefined,
  },
  png: {
    open: "opening PNG",
    kind: "PNG",
    header: (b) =>
      b.length < 8
        ? "unexpected end of file"
        : ascii(b, 0, 8) !== "\x89PNG\r\n\x1a\n"
          ? "Format error decoding Png: " + repeat("Invalid PNG signature.")
          : b.length < 33
            ? "unexpected end of file"
            : undefined,
  },
  webp: {
    open: "opening WebP",
    kind: "WebP",
    header: (b) =>
      b.length < 4
        ? "failed to fill whole buffer"
        : ascii(b, 0, 4) !== "RIFF"
          ? "Format error decoding WebP: " + repeat("Invalid Chunk header: [52, 49, 46, 46]")
          : b.length < 12
            ? "failed to fill whole buffer"
            : ascii(b, 8, 12) !== "WEBP"
              ? "Format error decoding WebP: " +
                repeat(`Invalid WebP signature: [${Array.from(b.subarray(8, 12), (x) => x.toString(16)).join(", ")}]`)
              : b.length < 20
                ? "failed to fill whole buffer"
                : undefined,
  },
};
CONTAINERS.apng = CONTAINERS.png;

function ascii(bytes: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...bytes.subarray(start, end));
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** decode_animated_frames: the frames of a GIF, APNG or animated WebP, or null for a still or another format. */
function decodeAnimation(path: string): DiffFrame[] | null {
  const container = CONTAINERS[extension(path)?.toLowerCase() ?? ""];
  if (!container) return null;
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(path);
  } catch (err) {
    throw ioError(`${container.open} '${path}'`, err);
  }
  const bad = container.header(bytes);
  if (bad !== undefined) throw new RuntimeError(`decoding ${container.kind} header of '${path}': ${bad}`);
  try {
    return decodeAnimatedFrames(bytes, path, null, null);
  } catch (err) {
    if (err instanceof DithError && err.code === NOT_PORTED) throw err;
    throw new RuntimeError(`decoding ${container.kind} frames of '${path}': ${(err as Error).message}`);
  }
}

/** load_frames: decode animation frames with their delays, or read a directory of frame images in name order. */
function loadFrames(path: string): DiffFrame[] {
  if (isDir(path)) return listImageFiles(path).map((f) => ({ image: loadImage(f) }));
  const frames = decodeAnimation(path);
  if (!frames) {
    throw validation(
      "frames",
      `'${path}' is not an animation with several frames (expected GIF, APNG, animated WebP, or a frames directory)`,
    );
  }
  return frames;
}

function writeHighlight(path: string, base: Image, mask: Uint8Array): void {
  writeOutputFile(path, encodePng(highlightChanges(base, mask)));
}

function runs(list: readonly [number, number][]): string {
  return list.map(([a, b]) => (a === b ? String(a) : `${a}-${b}`)).join(",");
}

function summaryLine(d: ImageDiff): string {
  const box = d.bbox;
  if (!box) return `no changes (${d.total_pixels} pixels compared)`;
  return `${d.changed_pixels} of ${d.total_pixels} pixels changed (${displayF64(d.changed_percent)}%), box ${box.width}x${box.height} at (${box.x},${box.y}), rows ${runs(d.changed_rows)}, columns ${runs(d.changed_columns)}`;
}

function emit(report: object, asJson: boolean, text: () => string): void {
  writeOut((asJson ? toJson(report, FLOATS) : text()) + "\n");
}

function handleFrames(m: Matches, source: string): void {
  const frames = loadFrames(source);
  const { width, height } = frames[0].image;
  const odd = frames.findIndex((f) => f.image.width !== width || f.image.height !== height);
  if (odd >= 0) {
    const { image } = frames[odd];
    throw validation("frames", `frame ${odd} is ${image.width}x${image.height} but frame 0 is ${width}x${height}`);
  }
  const tolerance = m.get<number>("tolerance")!;
  const wrap = m.flag("wrap");
  const output = m.get<string>("output");
  const head = {
    status: "ok",
    mode: "frames",
    dry_run: m.flag("dry_run"),
    source,
    frame_count: frames.length,
    width,
    height,
    tolerance,
    loop: wrap,
  };
  if (m.flag("dry_run")) {
    const report = { ...head, unchanged_frames: 0, changed_pixels_total: 0, frames: [], output };
    emit(
      report,
      m.json,
      () => `Dry run: would diff ${Math.max(frames.length - 1, 0)} consecutive frame pairs of ${source} (${width}x${height})`,
    );
    return;
  }
  const result = diffFrames(frames, tolerance, wrap);
  if (output !== undefined) writeHighlight(output, frames[0].image, result.unionMask);
  const report = {
    ...head,
    unchanged_frames: result.unchanged_frames,
    changed_pixels_total: result.changed_pixels_total,
    frames: result.frames,
    union: result.union,
    output,
  };
  const lines = result.frames.map((f) => `frame ${f.index} vs ${f.previous}: ${summaryLine(f)}`);
  lines.push(`any frame: ${summaryLine(result.union)}`);
  emit(report, m.json, () => lines.join("\n"));
}

export function handleDiff(m: Matches): void {
  const frames = m.get<string>("frames");
  if (frames !== undefined) return handleFrames(m, frames);
  const a = m.get<string>("a");
  const b = m.get<string>("b");
  if (a === undefined || b === undefined) throw validation("input", "pass two images (dith diff a.png b.png) or --frames <anim>");
  const tolerance = m.get<number>("tolerance")!;
  const output = m.get<string>("output");
  const head = { status: "ok", mode: "images", dry_run: m.flag("dry_run"), a, b, tolerance, output };
  if (m.flag("dry_run")) {
    const [da, db] = [imageDimensions(a), imageDimensions(b)];
    if (da[0] !== db[0] || da[1] !== db[1]) {
      throw validation("input", `images must share one size to diff, got ${da[0]}x${da[1]} and ${db[0]}x${db[1]}`);
    }
    emit(head, m.json, () => `Dry run: would diff ${a} and ${b} (${da[0]}x${da[1]})`);
    return;
  }
  const [imgA, imgB] = [loadImage(a), loadImage(b)];
  const mask = changedMask(imgA, imgB, tolerance);
  if (output !== undefined) writeHighlight(output, imgB, mask);
  const diff = diffFromMask(imgB.width, imgB.height, mask);
  emit({ ...head, ...diff }, m.json, () => summaryLine(diff));
}
