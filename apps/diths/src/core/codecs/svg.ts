/**
 * output.rs render_svg: dithered pixels as a compact, crisp SVG. "rect" strokes pixel runs as
 * 1px-wide lines through the pixel centres, layered by colour (most frequent first, so runs merge
 * under later colours), each colour choosing horizontal or vertical runs and collapsing evenly
 * repeated runs into dashed strokes; "circle" and "dot" trace one two-arc dot per pixel. Output is
 * the same string dith v0.8.1 writes.
 */

import type { Image, SvgShape } from "../types.ts";

/** Paint class of pixels no run may cover: transparent holes and the background colour. */
const BARRIER = 0xffffffff;
/** Longest dash period (one run plus one gap) traced as a dashed stroke. */
const MAX_DASH_PERIOD = 32;
/** Bytes a dash pattern must first save before it earns its own path. */
const DASH_PAYBACK = 64;
/** Dash periods per path (Skia-based renderers refuse to dash beyond one million). */
const MAX_DASHES_PER_PATH = 50_000;

/** Characters n takes in decimal (fast branch table for common pixel coordinates). */
function decimalLen(n: number): number {
  const neg = n < 0 ? 1 : 0;
  const v = neg ? -n : n;
  if (v < 10) return neg + 1;
  if (v < 100) return neg + 2;
  if (v < 1000) return neg + 3;
  if (v < 10000) return neg + 4;
  return neg + (v < 100000 ? 5 : 6);
}

const HEX = "0123456789abcdef";

/** The shortest SVG hex literal for a colour: #rgb when every channel repeats its nibble. */
function svgHex(r: number, g: number, b: number): string {
  if (r >> 4 === (r & 15) && g >> 4 === (g & 15) && b >> 4 === (b & 15)) return "#" + HEX[r & 15] + HEX[g & 15] + HEX[b & 15];
  return "#" + HEX[r >> 4] + HEX[r & 15] + HEX[g >> 4] + HEX[g & 15] + HEX[b >> 4] + HEX[b & 15];
}

/** stroke-opacity text for each alpha: format!("{:.2}", alpha as f32 / 255.0) without trailing zeros or a leading "0". */
const OPACITY: string[] = [];
for (let a = 0; a < 256; a++) {
  let text = Math.fround(a / 255).toFixed(2);
  text = text.replace(/0+$/, "").replace(/\.$/, "");
  OPACITY.push(text.startsWith("0.") ? text.slice(1) : text);
}

/** Path data for 1px-wide stroked runs, with the pen position after the last run. */
class RunPath {
  d = "";
  along = 0;
  line = 0;

  /** Append a run of length pixels starting start pixels into row or column line, moving there absolutely or relatively, whichever is shorter. */
  push(vertical: boolean, line: number, start: number, length: number): void {
    const dAlong = start - this.along;
    const dLine = line - this.line;
    const absolute = 4 + decimalLen(start) + (line === 0 ? 0 : decimalLen(line));
    const relative = 1 + decimalLen(dAlong) + decimalLen(dLine) + (!vertical || dAlong >= 0 ? 1 : 0);
    let d = this.d;
    if (d.length === 0 || absolute < relative) {
      const centre = (line > 0 ? String(line) : "") + ".5";
      d += vertical ? "M" + centre + " " + start : "M" + start + " " + centre;
    } else {
      const dx = vertical ? dLine : dAlong;
      const dy = vertical ? dAlong : dLine;
      d += "m" + dx + (dy >= 0 ? " " : "") + dy;
    }
    this.d = d + (vertical ? "v" : "h") + length;
    this.along = start + length;
    this.line = line;
  }
}

/** Runs that repeat on pixels painted, off pixels skipped, stroked with a matching dash array. */
interface DashRuns {
  on: number;
  off: number;
  saved: number;
  periods: number;
  path: RunPath;
  full: string[];
}

/** The stroked paths of one colour: plain runs plus one dashed path set per repeated run pattern. */
class RunLayer {
  plain: RunPath = new RunPath();
  dashes: DashRuns[] = [];
  private readonly dashMap: Map<number, DashRuns> = new Map();

  /** Add one line's runs: starts[k]..ends[k] spans in ascending order. */
  pushLine(vertical: boolean, line: number, starts: number[], ends: number[]): void {
    const n = starts.length;
    let i = 0;
    while (i < n) {
      const start = starts[i];
      const on = ends[i] - start;
      const off = i + 1 < n ? starts[i + 1] - ends[i] : BARRIER;
      let j = i;
      if (off <= Math.max(MAX_DASH_PERIOD - on, 0)) {
        while (j + 1 < n && starts[j + 1] - ends[j] === off && ends[j + 1] - starts[j + 1] === on) j++;
      }
      const repeats = j - i;
      if (repeats === 0 || !this.pushDashed(vertical, line, start, on, off, repeats)) {
        for (let k = i; k <= j; k++) this.plain.push(vertical, line, starts[k], ends[k] - starts[k]);
      }
      i = j + 1;
    }
  }

  /** Stroke repeats + 1 evenly spaced runs as one dashed line, once the pattern has paid for its path. */
  pushDashed(vertical: boolean, line: number, start: number, on: number, off: number, repeats: number): boolean {
    const key = (on << 6) | off;
    let dash = this.dashMap.get(key);
    if (!dash) {
      dash = { on, off, saved: 0, periods: 0, path: new RunPath(), full: [] };
      this.dashes.push(dash);
      this.dashMap.set(key, dash);
    }
    if (dash.saved < DASH_PAYBACK) {
      const perRun = 4 + decimalLen(off) + decimalLen(on);
      dash.saved += Math.max(repeats * perRun - 2, 0);
      return false;
    }
    if (dash.periods + repeats + 1 > MAX_DASHES_PER_PATH && dash.periods > 0) {
      dash.full.push(dash.path.d);
      dash.path = new RunPath();
      dash.periods = 0;
    }
    dash.periods += repeats + 1;
    dash.path.push(vertical, line, start, on + repeats * (on + off));
    return true;
  }

  /** Bytes write() emits, close enough to compare the two run directions. */
  encodedLen(): number {
    let len = this.plain.d.length;
    for (const dash of this.dashes) {
      for (const d of dash.full) if (d.length) len += d.length + 40;
      if (dash.path.d.length) len += dash.path.d.length + 40;
    }
    return len;
  }

  /** This colour's path elements, wrapped in a g when there are several. */
  write(stroke: string): string {
    const paths: [string, string][] = [];
    if (this.plain.d.length) paths.push(["", this.plain.d]);
    for (const dash of this.dashes) {
      const array = dash.on === dash.off ? ' stroke-dasharray="' + dash.on + '"' : ' stroke-dasharray="' + dash.on + " " + dash.off + '"';
      for (const d of dash.full) if (d.length) paths.push([array, d]);
      if (dash.path.d.length) paths.push([array, dash.path.d]);
    }
    const grouped = paths.length > 1;
    let out = grouped ? "<g " + stroke + ">" : "";
    for (const [array, d] of paths) out += "<path" + (grouped ? "" : " " + stroke) + array + ' d="' + d + '"/>';
    return grouped ? out + "</g>" : out;
  }
}

/**
 * Trace the stroked runs of every layer along consecutive lines of length pixels (rows, or
 * columns when vertical). codes holds a layer index or BARRIER per pixel; layers below opaque may
 * run under pixels of any later opaque layer, the rest cover their own pixels only.
 */
function traceRuns(codes: Uint32Array, length: number, opaque: number, layers: number, vertical: boolean): RunLayer[] {
  const out: RunLayer[] = Array.from({ length: layers }, () => new RunLayer());
  const pendingStarts: number[][] = Array.from({ length: layers }, () => []);
  const pendingEnds: number[][] = Array.from({ length: layers }, () => []);
  const touched: number[] = [];
  const stackCode = new Uint32Array(layers + 1);
  const stackStart = new Uint32Array(layers + 1);
  const stackEnd = new Uint32Array(layers + 1);
  const step = Math.max(length, 1);
  const lines = Math.ceil(codes.length / step);
  for (let line = 0; line < lines; line++) {
    const rowStart = line * step;
    const rowEnd = Math.min(rowStart + step, codes.length);
    let top = 0;
    const close = (k: number) => {
      const code = stackCode[k];
      if (pendingStarts[code].length === 0) touched.push(code);
      pendingStarts[code].push(stackStart[k]);
      pendingEnds[code].push(stackEnd[k]);
    };
    let previous = BARRIER;
    for (let p = rowStart; p < rowEnd; p++) {
      const code = codes[p];
      const end = p - rowStart + 1;
      if (code === previous) {
        if (top > 0) stackEnd[top - 1] = end;
        continue;
      }
      previous = code;
      while (top > 0) {
        const t = stackCode[top - 1];
        if (!(t > code || (code >= opaque && t !== code))) break;
        close(top - 1);
        top--;
      }
      if (top > 0 && stackCode[top - 1] === code) {
        stackEnd[top - 1] = end;
      } else if (code !== BARRIER) {
        stackCode[top] = code;
        stackStart[top] = end - 1;
        stackEnd[top] = end;
        top++;
      }
    }
    while (top > 0) {
      close(top - 1);
      top--;
    }
    for (const code of touched) {
      out[code].pushLine(vertical, line, pendingStarts[code], pendingEnds[code]);
      pendingStarts[code].length = 0;
      pendingEnds[code].length = 0;
    }
    touched.length = 0;
  }
  return out;
}

/** Distinct RGBA colours (packed little-endian) in first-seen order, their pixel counts, and each pixel's index into them. */
function indexColors(img: Image): { colors: number[]; counts: number[]; indices: Uint32Array } {
  const words = new Uint32Array(img.data.buffer, img.data.byteOffset, img.width * img.height);
  const colors: number[] = [];
  const counts: number[] = [];
  const indices = new Uint32Array(words.length);
  const index = new Map<number, number>();
  let lastKey = -1;
  let last = 0;
  for (let p = 0; p < words.length; p++) {
    const key = words[p];
    if (key !== lastKey) {
      lastKey = key;
      const found = index.get(key);
      if (found === undefined) {
        last = colors.length;
        index.set(key, last);
        colors.push(key);
        counts.push(0);
      } else {
        last = found;
      }
    }
    counts[last]++;
    indices[p] = last;
  }
  return { colors, counts, indices };
}

/** Compare packed RGBA colours as Rust compares [u8; 4] arrays: r, then g, then b, then a. */
function compareRgba(a: number, b: number): number {
  for (let shift = 0; shift < 32; shift += 8) {
    const d = ((a >>> shift) & 255) - ((b >>> shift) & 255);
    if (d) return d;
  }
  return 0;
}

/** Stroke every pixel run of a rect SVG, returning the g element (empty when nothing is drawn). */
function svgRuns(w: number, h: number, colors: number[], counts: number[], codes: Uint32Array, skipped: (c: number) => boolean): string {
  const painted = (opaque: boolean) => {
    const layer: number[] = [];
    for (let i = 0; i < colors.length; i++) if (!skipped(colors[i]) && (colors[i] >>> 24 === 255) === opaque) layer.push(i);
    return layer.sort((a, b) => (opaque ? counts[b] - counts[a] : 0) || compareRgba(colors[a], colors[b]));
  };
  const layers = painted(true);
  const opaque = layers.length;
  layers.push(...painted(false));
  if (layers.length === 0) return "";
  const codeOf = new Uint32Array(colors.length).fill(BARRIER);
  layers.forEach((i, code) => (codeOf[i] = code));
  for (let p = 0; p < codes.length; p++) codes[p] = codeOf[codes[p]];

  const across = traceRuns(codes, w, opaque, layers.length, false);
  const columns = new Uint32Array(codes.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) columns[x * h + y] = codes[y * w + x];
  const down = traceRuns(columns, h, opaque, layers.length, true);

  let out = '<g fill="none">';
  for (let k = 0; k < layers.length; k++) {
    const rgba = colors[layers[k]];
    const alpha = rgba >>> 24;
    let stroke = 'stroke="' + svgHex(rgba & 255, (rgba >>> 8) & 255, (rgba >>> 16) & 255) + '"';
    if (alpha < 255) stroke += ' stroke-opacity="' + OPACITY[alpha] + '"';
    out += down[k].encodedLen() < across[k].encodedLen() ? down[k].write(stroke) : across[k].write(stroke);
  }
  return out + "</g>";
}

/**
 * Trace every dot of a circle or dot SVG using zero-length round-linecap strokes (`h0`), one path
 * per color. A zero-length segment with `stroke-linecap="round"` and `stroke-width` equal to the
 * dot diameter draws an exact circle centered at `(x + 0.5, y + 0.5)` in ~6 bytes/dot instead of
 * ~40 bytes/dot for two semicircle arcs (~5–6x smaller SVG output).
 */
function svgDots(w: number, shape: SvgShape, colors: number[], indices: Uint32Array, skipped: (c: number) => boolean, arcs: boolean): string {
  const diameter = shape === "circle" ? ".96" : ".76";
  const radius = shape === "circle" ? ".48" : ".38";
  const arc = `a${radius}${radius} 0 10${diameter} 0 ${radius}${radius} 0 10-${diameter} 0`;
  const byRgb = new Map<number, number>();
  for (const c of colors) if (!skipped(c) && !byRgb.has(c & 0xffffff)) byRgb.set(c & 0xffffff, byRgb.size);
  const pathOf = colors.map((c) => (skipped(c) ? -1 : (byRgb.get(c & 0xffffff) ?? -1)));
  const parts: string[][] = Array.from({ length: byRgb.size }, () => []);
  const lastX = new Int32Array(byRgb.size);
  const lastY = new Int32Array(byRgb.size);
  const width = Math.max(w, 1);
  for (let p = 0; p < indices.length; p++) {
    const path = pathOf[indices[p]];
    if (path < 0) continue;
    const x = p % width;
    const y = (p - x) / width;
    const buf = parts[path];
    if (arcs) {
      buf.push(`M${x}${shape === "circle" ? ".02" : ".12"} ${y}.5${arc}`);
    } else if (buf.length === 0) {
      buf.push("M" + (x > 0 ? String(x) : "") + ".5 " + (y > 0 ? String(y) : "") + ".5h0");
    } else {
      const dx = x - lastX[path];
      const dy = y - lastY[path];
      const absLen = 5 + (x > 0 ? decimalLen(x) : 0) + (y > 0 ? decimalLen(y) : 0);
      const relLen = 1 + decimalLen(dx) + (dy >= 0 ? 1 : 0) + decimalLen(dy);
      if (absLen < relLen) {
        buf.push("M" + (x > 0 ? String(x) : "") + ".5 " + (y > 0 ? String(y) : "") + ".5h0");
      } else {
        buf.push("m" + dx + (dy >= 0 ? " " : "") + dy + "h0");
      }
    }
    lastX[path] = x;
    lastY[path] = y;
  }
  const sorted = [...byRgb].sort((a, b) => compareRgba(a[0], b[0]));
  if (sorted.length === 0) return "";
  let out = arcs ? "<g>" : '<g fill="none" stroke-linecap="round" stroke-width="' + diameter + '">';
  for (const [rgb, i] of sorted) {
    out += (arcs ? '<path fill="' : '<path stroke="') + svgHex(rgb & 255, (rgb >>> 8) & 255, (rgb >>> 16) & 255) + '" d="' + parts[i].join("") + '"/>';
  }
  return out + "</g>";
}

/** output.rs render_svg. */
export function renderSvg(img: Image, shape: SvgShape, skipBg: boolean, arcs = false): string {
  const { width: w, height: h } = img;
  const { colors, counts, indices } = indexColors(img);

  let bg = -1;
  {
    const byRgb = new Map<number, number>();
    let translucent = false;
    for (let i = 0; i < colors.length; i++) {
      const c = colors[i];
      if (c >>> 24 < 255) translucent = true;
      if (c >>> 24 > 0) byRgb.set(c & 0xffffff, (byRgb.get(c & 0xffffff) ?? 0) + counts[i]);
    }
    if (!(translucent && !skipBg)) {
      // BTreeMap order, max_by_key keeps the last maximum.
      let best = -1;
      for (const [rgb, count] of byRgb) {
        if (count > best || (count === best && compareRgba(rgb, bg) > 0)) {
          best = count;
          bg = rgb;
        }
      }
    }
  }
  const skipped = (c: number) => c >>> 24 === 0 || (bg >= 0 && (c & 0xffffff) === bg);

  const body = shape === "rect" ? svgRuns(w, h, colors, counts, indices, skipped) : svgDots(w, shape, colors, indices, skipped, arcs);
  let out = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + w + " " + h + '" width="' + w + '" height="' + h + '" shape-rendering="' + (shape === "rect" ? "crispEdges" : "geometricPrecision") + '">';
  if (bg >= 0 && !skipBg) out += '<rect width="' + w + '" height="' + h + '" fill="' + svgHex(bg & 255, (bg >>> 8) & 255, (bg >>> 16) & 255) + '"/>';
  return out + body + "</svg>\n";
}
