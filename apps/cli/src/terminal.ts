import { emitKeypressEvents, type Key } from "node:readline";
import { stdin, stdout, stderr } from "node:process";
import type { AnimateResult, RgbaPixels } from "diths";
import { EFFORT_TRIAL } from "../../diths/src/core/codecs/deflate.ts";
import { encodePng } from "../../diths/src/core/codecs/png.ts";
import { linearToOklab, SRGB_TO_LINEAR } from "../../diths/src/core/color.ts";
import { clamp, f32 } from "../../diths/src/core/math/f32.ts";
import { resizeNearest } from "../../diths/src/core/preprocess/resample.ts";

import type { Flags } from "./flags.ts";

function image({ width, height, data }: RgbaPixels) {
  return { width, height, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
}

function textArt(result: RgbaPixels, ascii: boolean, cols?: number): string {
  const src = image(result);
  const target = ascii ? clamp(cols ?? 80, 8, 240) : clamp(cols ?? 60, 4, 240) * 2;
  const scaled = f32(src.height * f32(target / src.width));
  const rows = ascii ? Math.max(1, Math.round(scaled / 2)) : Math.max(4, Math.round(scaled));
  const { data, width, height } = ascii || src.width > target ? resizeNearest(src, target, rows) : src;
  const lab = new Float32Array(3);
  function lightness(i: number) {
    linearToOklab(SRGB_TO_LINEAR[data[i]], SRGB_TO_LINEAR[data[i + 1]], SRGB_TO_LINEAR[data[i + 2]], lab);
    return lab[0];
  }

  let out = "";
  if (ascii) {
    const ramp = " .:-=+*#%@";
    for (let i = 0; i < data.length; i += 4) {
      out += data[i + 3] < 64 ? " " : ramp[Math.round(f32(clamp(lightness(i), 0, 1) * (ramp.length - 1)))];
      if ((i + 4) % (width * 4) === 0) out += "\n";
    }
    return out;
  }

  const light = new Float32Array(width * height);
  let min = 1, max = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const value = lightness(i);
    light[i / 4] = value;
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  const mid = f32((min + max) / 2);
  const dots = [1, 8, 2, 16, 4, 32, 64, 128];
  for (let y = 0; y < height; y += 4) {
    for (let x = 0; x < width; x += 2) {
      let mask = 0;
      for (let dy = 0; dy < 4 && y + dy < height; dy++) {
        const i = (y + dy) * width + x;
        if (light[i] > mid) mask |= dots[2 * dy];
        if (x + 1 < width && light[i + 1] > mid) mask |= dots[2 * dy + 1];
      }
      out += String.fromCharCode(0x2800 + mask);
    }
    out += "\n";
  }
  return out;
}

function kittyCommand(command: string, tmux: boolean) {
  return tmux ? `\x1bPtmux;\x1b\x1b_G${command}\x1b\x1b\\\x1b\\` : `\x1b_G${command}\x1b\\`;
}

function png(result: RgbaPixels) {
  return Buffer.from(encodePng(image(result), EFFORT_TRIAL)).toString("base64");
}

function kitty(payload: string, cols = 0, rows = 0, tmux = false, fullscreen = false) {
  let header = "a=T,f=100,t=d,q=2";
  if (fullscreen) header += ",i=1,p=1,C=1";
  if (cols > 0) header += `,c=${cols}`;
  if (rows > 0) header += `,r=${rows}`;
  let out = "";
  for (let i = 0; i < payload.length; i += 4096) {
    const more = i + 4096 < payload.length ? 1 : 0;
    out += kittyCommand(`${i === 0 ? header + "," : ""}m=${more};${payload.slice(i, i + 4096)}`, tmux);
  }
  return fullscreen ? out : out + "\n";
}

export function terminalOutput(result: RgbaPixels, format: string, flags: Flags): string {
  const cols = flags.cols ?? flags.viewCols ?? flags.textWidth;
  if (format === "kitty") {
    const tmux = !flags.json && process.env.TMUX !== undefined && stdout.isTTY;
    return kitty(png(result), cols, flags.rows ?? flags.viewRows, tmux);
  }
  return textArt(result, format === "ascii", flags.mode ? cols : flags.cols ?? flags.textWidth);
}

export async function view(result: RgbaPixels | AnimateResult, flags: Flags & { rawSource?: RgbaPixels; rawFrames?: RgbaPixels[] }): Promise<void> {
  const animation = "frames" in result;
  const frames = animation ? result.frames : [result];
  const mode = flags.mode ?? flags.viewMode ?? "kitty";
  if (flags.json || flags.inline || !stdout.isTTY || !stdin.isTTY) {
    if (flags.json && (animation || !stderr.isTTY)) return;
    const inlineMode = animation && (flags.output || flags.framesDir) ? "kitty" : mode;
    const first = flags.raw ? flags.rawSource ?? frames[0] : frames[0];
    if (flags.json) {
      stderr.write(kitty(png(first), flags.viewCols ?? flags.textWidth, flags.viewRows, process.env.TMUX !== undefined));
    } else {
      stdout.write(terminalOutput(first, inlineMode, flags));
    }
    return;
  }

  const raw: RgbaPixels[] | undefined = animation ? flags.rawFrames : flags.rawSource && [flags.rawSource];
  const uniform = animation && result.frames.every(frame => frame.delayMs === result.frames[0].delayMs);
  const tmux = process.env.TMUX !== undefined;
  const clear = mode === "kitty" ? kittyCommand("a=d,d=A,q=2", tmux) : "";
  const cache = new Map<RgbaPixels, string>();
  let index = 0, speed = 1, paused = false, fit = true, showRaw = !!flags.raw;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cursor = (row: number, col: number) => `\x1b[${row + 1};${col + 1}H`;

  function draw(reset = true) {
    clearTimeout(timer);
    const frame = showRaw ? raw?.[index] ?? frames[index] : frames[index];
    const cols = stdout.columns || 80, rows = Math.max(1, (stdout.rows || 24) - 1);
    const sx = cols * 10 / frame.width, sy = rows * 20 / frame.height;
    const fitted = fit || Math.min(sx, sy) < 1;
    const scale = fitted ? Math.min(sx, sy) : 1;
    const cells = fitted ? Math.round : Math.ceil;
    const width = Math.max(1, cells(frame.width * scale / 10));
    const height = Math.max(1, cells(frame.height * scale / 20));
    let output = "\x1b[?2026h";
    if (reset || !clear) output += clear + "\x1b[2J";
    if (mode === "kitty") {
      const encoded = cache.get(frame) ?? png(frame);
      cache.set(frame, encoded);
      output += cursor(Math.floor((rows - height) / 2), Math.floor((cols - width) / 2));
      output += kitty(encoded, fitted && sx <= sy ? width : 0, fitted && sx > sy ? height : 0, tmux, true);
    } else {
      const lines = textArt(frame, mode === "ascii", width).slice(0, -1).split("\n").slice(0, rows);
      const top = Math.floor((rows - lines.length) / 2);
      const left = Math.max(0, Math.floor((cols - lines[0].length) / 2));
      lines.forEach((line, i) => { output += cursor(top + i, left) + line.slice(0, cols); });
    }
    const delay = animation ? clamp(Math.round(Math.max(16, result.frames[index].delayMs) / speed), 16, 65535) : 0;
    const rate = uniform ? `${Math.round(1000 / delay)}fps` : `${delay}ms`;
    const title = flags.title ?? flags.preset ?? flags.pattern ?? flags.algorithm;
    const size = animation ? `frame ${index + 1}/${frames.length} (${rate}, ${paused ? "paused" : "playing"})` : `${frame.width}x${frame.height}`;
    const controls = animation
      ? `[Space] play/pause  [←/→] step  [+/-] speed${raw ? " [r] raw" : ""}  [f] fit  [q] quit`
      : `${raw ? "[r] raw/dither  " : ""}[f] fit/1:1  [q/Esc] quit`;
    const status = ` dith  ·  ${title ? title + "  ·  " : ""}${size}  ·  ${showRaw ? "raw" : "dithered"}/${fitted ? "fit" : "1:1"}  ${controls}`;
    const bar = status.replace(/\p{Cc}/gu, "").slice(0, cols);
    stdout.write(`${output}${cursor(rows, 0)}\x1b[K\x1b[2m${bar}\x1b[0m\x1b[?2026l`);
    if (animation && !paused) {
      timer = setTimeout(() => {
        index = (index + 1) % frames.length;
        draw(false);
      }, delay);
    }
  }

  const { promise, resolve: quit } = Promise.withResolvers<void>();
  function onKey(char: string, key: Key) {
    if (["q", "escape", "return", "enter"].includes(key.name ?? "") || (key.ctrl && key.name === "c") || (!animation && char === " ")) return quit();
    if (key.name === "f" || char === "1") fit = !fit;
    else if (key.name === "r" && raw) showRaw = !showRaw;
    else if (!animation) return;
    else if (char === " ") paused = !paused;
    else if (["left", "right", "l", "h"].includes(key.name ?? "") || char === "," || char === ".") {
      paused = true;
      const back = key.name === "left" || key.name === "h" || char === ",";
      index = (index + frames.length + (back ? -1 : 1)) % frames.length;
    } else if (["+", "=", "]"].includes(char)) speed = Math.min(4, speed * 1.25);
    else if (["-", "["].includes(char)) speed = Math.max(0.25, speed / 1.25);
    else return;
    draw();
  }

  emitKeypressEvents(stdin);
  stdin.setRawMode(true);
  try {
    stdout.write("\x1b[?1049h\x1b[?25l");
    stdin.on("keypress", onKey).once("end", quit);
    stdout.on("resize", draw);
    draw();
    await promise;
  } finally {
    clearTimeout(timer);
    stdout.off("resize", draw);
    stdin.off("keypress", onKey).off("end", quit).setRawMode(false).pause();
    stdout.write(clear + "\x1b[?25h\x1b[?1049l");
  }
}
