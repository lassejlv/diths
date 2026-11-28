/** `dith inspect` (crates/dith-cli/src/commands/inspect.rs, with dith-core inspect_image's file handling). */

import { readFileSync } from "node:fs";
import { decodedColorType, INSPECTION_FLOATS, inspectPixels, toJson } from "diths/core";
import type { Matches } from "../args/parse.ts";
import { writeOut } from "../io.ts";
import { decodeFile, extension } from "../shared.ts";

/**
 * Rust's `{:.N}` for a finite f64: the exact binary value rounded to N places, ties to even.
 * (toFixed rounds an exact tie up, so 0.125 would print 0.13 instead of 0.12.)
 */
export function fixed(x: number, places: number): string {
  const text = x.toFixed(places);
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, Math.abs(x));
  const bits = view.getBigUint64(0);
  const exp = Number((bits >> 52n) & 0x7ffn);
  const mantissa = exp === 0 ? (bits & 0xfffffffffffffn) << 1n : (bits & 0xfffffffffffffn) | (1n << 52n);
  const shift = BigInt(1075 - exp);
  if (shift <= 0n) return text;
  // |x| * 10^places * 2 = mantissa * 10^places * 2 / 2^shift: a tie when that is an odd integer.
  const scaled = mantissa * 10n ** BigInt(places) * 2n;
  const denom = 1n << shift;
  if (scaled % denom !== 0n || (scaled / denom) % 2n === 0n) return text;
  const floor = (scaled / denom - 1n) / 2n;
  const even = floor % 2n === 0n ? floor : floor + 1n;
  const digits = even.toString().padStart(places + 1, "0");
  const body = places ? digits.slice(0, -places) + "." + digits.slice(-places) : digits;
  return (x < 0 ? "-" : "") + body;
}

export function handleInspect(m: Matches): void {
  const path = m.get<string>("input")!;
  const svg = extension(path)?.toLowerCase() === "svg";
  const img = decodeFile(path, `opening image '${path}' for inspection`);
  const report = inspectPixels(img, svg ? "Svg" : decodedColorType(readFileSync(path)), path, m.get<number>("colors")!);
  if (m.json) {
    writeOut(toJson(report, INSPECTION_FLOATS) + "\n");
    return;
  }
  const f2 = (v: number) => fixed(v, 2);
  let text = `Image: ${report.path} (${report.width}x${report.height}, ${report.color_type})\n`;
  text += `Tone:  mean=${f2(report.mean_luminance)}  p5=${f2(report.p5_luminance)}  median=${f2(report.p50_luminance)}  p95=${f2(report.p95_luminance)}  dynamic_range=${f2(report.dynamic_range)}  grayscale=${report.is_grayscale}\n`;
  text += `Alpha: transparent=${report.has_transparency} (${fixed(report.transparent_percent, 1)}%)\n`;
  text += `Dominant colors: ${report.dominant_colors.join(" ")}\n`;
  text += "\nRecommended commands:\n";
  for (const rec of report.recommendations) text += `  * ${rec.style} — ${rec.rationale}\n    ${rec.example_command}\n`;
  writeOut(text);
}
