#!/usr/bin/env node
// Freeze dith v0.8.1 as the oracle for the pure-TypeScript port.
//
//   cargo build --release -p dith-cli && cargo build --release -p dith-core --example oracle
//   node packages/diths/oracle/generate.mjs [--inputs] [--filter a,b] [--jobs N]
//
// Runs every case in cases.mjs through the Rust CLI and writes manifest.json: per case the CLI
// argv, the parsed options, the resolved recipe, the normalized --json report, and per output
// file its size, SHA-256 and (for images) the SHA-256 of its decoded RGBA frames. Decoded pixels
// are stored once each, content-addressed, as compact PNGs in refs/, so a failing port can report
// exactly which pixels differ. --inputs rebuilds inputs/ first (needs ImageMagick); the inputs
// are committed, so this is only for changing them. After the Rust crates are deleted, inputs/,
// refs/ and manifest.json are frozen data that nothing regenerates.

import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { deflateSync } from "node:zlib";
import { buildCases } from "./cases.mjs";

const run = promisify(execFile);
const here = import.meta.dirname;
const root = resolve(here, "../../..");
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const dith = resolve(opt("--dith", process.env.DITH ?? join(root, "target/release/dith")));
const helper = resolve(opt("--helper", join(root, "target/release/examples/oracle")));
const jobs = Number(opt("--jobs", Math.min(8, availableParallelism())));
const filter = opt("--filter", "")?.split(",").filter(Boolean) ?? [];
const inputsDir = join(here, "inputs");
const refsDir = join(here, "refs");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const byString = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// ---------------------------------------------------------------------------------------------
// Inputs: small synthetic or repo-owned images (the determinism fixtures are crops of
// assets/intro-poster.jpg), every container and PNG layout dith reads, SVG shapes and their
// resvg rasterizations, palette files, timings and recipes.

function buildInputs() {
  rmSync(inputsDir, { recursive: true, force: true });
  mkdirSync(join(inputsDir, "svg"), { recursive: true });
  const at = (name) => join(inputsDir, name);
  const im = (...a) => execFileSync("convert", a, { stdio: "inherit" });
  const det = join(root, "crates/dith-cli/tests/determinism");
  copyFileSync(join(det, "photo.png"), at("photo.png"));
  copyFileSync(join(det, "alpha.png"), at("alpha.png"));
  const png = ["-strip", "-define", "png:exclude-chunks=date,time"];
  im(at("photo.png"), "-resize", "120x81!", ...png, "PNG24:" + at("photo-small.png"));
  im(at("alpha.png"), "-resize", "100x69!", ...png, "PNG32:" + at("alpha-small.png"));
  im(at("photo.png"), "-strip", "-quality", "88", "-sampling-factor", "2x2", at("photo.jpg"));
  const small = at("photo-small.png");
  const smallAlpha = at("alpha-small.png");
  im(small, "-strip", "-quality", "92", "-sampling-factor", "1x1", at("photo-444.jpg"));
  im(small, "-strip", "-quality", "85", "-interlace", "Plane", at("photo-progressive.jpg"));
  im(small, "-strip", "-colorspace", "Gray", "-quality", "90", at("photo-gray.jpg"));
  im(small, "-strip", "-define", "webp:lossless=true", at("photo-lossless.webp"));
  im(small, "-strip", "-quality", "80", at("photo-lossy.webp"));
  im(smallAlpha, "-strip", "-quality", "80", at("alpha-lossy.webp"));
  im(small, "-strip", "-colors", "200", at("photo.gif"));
  im(small, "-strip", "BMP3:" + at("photo.bmp"));
  im(smallAlpha, "-strip", "-define", "bmp:format=bmp4", at("alpha.bmp"));
  im(small, "-strip", "-compress", "LZW", at("photo.tiff"));
  im(smallAlpha, "-strip", "-compress", "Zip", at("alpha.tiff"));
  im(small, ...png, "-colorspace", "Gray", "-define", "png:color-type=0", "-define", "png:bit-depth=8", at("photo-gray.png"));
  im(smallAlpha, ...png, "-colorspace", "Gray", "-define", "png:color-type=4", "-define", "png:bit-depth=8", at("alpha-gray.png"));
  im(small, ...png, "-colors", "64", "PNG8:" + at("photo-palette.png"));
  im(smallAlpha, ...png, "-colors", "32", "PNG8:" + at("alpha-palette.png"));
  im(small, ...png, "-depth", "16", "PNG48:" + at("photo-16.png"));
  im(smallAlpha, ...png, "-depth", "16", "PNG64:" + at("alpha-16.png"));
  im(small, ...png, "-interlace", "PNG", "PNG24:" + at("photo-interlaced.png"));
  im(small, ...png, "-monochrome", "-define", "png:bit-depth=1", at("photo-1bit.png"));
  for (const [i, [x, y]] of [[20, 30], [26, 32], [32, 34], [38, 36]].entries()) {
    im(at("photo.png"), "-crop", "64x48+" + x + "+" + y, "+repage", ...png, "PNG24:" + at("seq-0" + (i + 1) + ".png"));
  }
  execFileSync(dith, ["animate", "plasma", "--frames", "6", "--canvas-width", "64", "--canvas-height", "48", "-a", "bayer4", "-p", "pico8", "-o", at("loop.gif")]);
  im("-delay", "8", "-dispose", "Background", "-loop", "0", ...[1, 2, 3, 4].map((i) => at("seq-0" + i + ".png")), "-colors", "48", "-layers", "Optimize", at("im-anim.gif"));
  const cat = join(root, "examples/cat-icon");
  for (const f of ["body.svg", "face.svg", "eyes-open.svg", "eyes-half.svg", "eyes-closed.svg", "blush.svg"]) {
    copyFileSync(join(cat, f), at("svg/" + f));
    execFileSync(helper, ["svg", join(cat, f), "128", "128", at(f.replace(".svg", "-128.png"))]);
  }
  copyFileSync(join(cat, "blink.json"), at("blink.json"));
  const brand = ["#0f172a", "#334155", "#2563eb", "#f8fafc", "#f59e0b"];
  writeFileSync(at("brand.hex"), brand.join("\n") + "\n");
  writeFileSync(at("brand.gpl"), "GIMP Palette\nName: brand\nColumns: 5\n#\n" + brand.map((h) => [1, 3, 5].map((i) => String(parseInt(h.slice(i, i + 2), 16)).padStart(3)).join(" ") + "\t" + h).join("\n") + "\n");
  writeFileSync(at("brand.json"), JSON.stringify(brand) + "\n");
  const manga = execFileSync(dith, ["--json", "apply", at("photo-small.png"), "-P", "manga", "--dry-run", "--emit-recipe", "-o", join(tmpdir(), "x.png")]);
  writeFileSync(at("recipe-manga.json"), JSON.stringify(JSON.parse(manga).recipe, null, 2) + "\n");
  const sections = JSON.parse(manga).recipe;
  writeFileSync(at("recipe-sections.json"), JSON.stringify({ palette: { mode: "builtin", value: "gameboy" }, dither: { ...sections.dither, algorithm: "bayer4", strength: 0.8 } }, null, 2) + "\n");
  writeFileSync(at("timings-mixed.json"), JSON.stringify([120, "3f", "40ms", 300]) + "\n");
  writeFileSync(at("recipe-partial.json"), JSON.stringify({ palette: { mode: "builtin", value: "gameboy" }, dither: { algorithm: "bayer4", strength: 0.8 }, preprocess: { contrast: 0.2, pixel_size: 2 } }, null, 2) + "\n");
}

// ---------------------------------------------------------------------------------------------
// The CLI argv, parsed into the library's camelCase option names.

const BOOLEAN = new Set(["json", "overwrite", "no-clobber", "dry-run", "emit-recipe", "preview", "view", "inline", "fullscreen", "serpentine", "no-serpentine", "auto-levels", "no-auto-levels", "grayscale", "no-grayscale", "invert", "svg-skip-bg", "optimize", "ground-shadow", "reverse", "ping-pong", "cycle-palette", "per-frame-palette", "light", "loop"]);
const SHORT = { o: "output", P: "preset", a: "algorithm", p: "palette", f: "format", d: "out-dir", F: "fullscreen" };
const REPEATED = new Set(["shape", "overlay"]);
const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

function parseArgv(argv) {
  const [command, ...rest] = argv;
  const positionals = [];
  const options = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith("-") || a === "-") {
      positionals.push(a);
      continue;
    }
    let [name, value] = a.startsWith("--") ? a.slice(2).split(/=(.*)/s) : [SHORT[a.slice(1)], undefined];
    const boolean = BOOLEAN.has(name) || (command === "diff" && name === "frames");
    if (!boolean && value === undefined) value = rest[++i];
    const key = camel(name);
    if (boolean) options[key] = true;
    else if (REPEATED.has(name)) (options[key] ??= []).push(value);
    else options[key] = value;
  }
  return { command, positionals, options };
}

// ---------------------------------------------------------------------------------------------
// Reference pixels: a frame strip as an indexed PNG (any colour count up to 256) or RGBA PNG.

const CRC = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  data.copy(out, 8);
  let c = -1;
  for (let i = 4; i < 8 + data.length; i++) c = CRC[(c ^ out[i]) & 0xff] ^ (c >>> 8);
  out.writeUInt32BE((c ^ -1) >>> 0, 8 + data.length);
  return out;
}
function encodeRef(rgba, width, height) {
  const words = new Uint32Array(rgba.buffer, rgba.byteOffset, rgba.length / 4);
  const index = new Map();
  for (const w of words) if (!index.has(w) && index.set(w, index.size).size > 256) break;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  const parts = [Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])];
  let raw;
  if (index.size <= 256) {
    ihdr[9] = 3;
    const plte = Buffer.alloc(index.size * 3);
    const trns = Buffer.alloc(index.size);
    for (const [w, i] of index) {
      plte[i * 3] = w & 0xff;
      plte[i * 3 + 1] = (w >>> 8) & 0xff;
      plte[i * 3 + 2] = (w >>> 16) & 0xff;
      trns[i] = w >>> 24;
    }
    const depth = index.size <= 2 ? 1 : index.size <= 4 ? 2 : index.size <= 16 ? 4 : 8;
    ihdr[8] = depth;
    parts.push(chunk("IHDR", ihdr), chunk("PLTE", plte));
    if (trns.some((a) => a !== 255)) parts.push(chunk("tRNS", trns));
    const rowBytes = Math.ceil((width * depth) / 8);
    raw = Buffer.alloc((rowBytes + 1) * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const bit = x * depth;
        raw[y * (rowBytes + 1) + 1 + (bit >> 3)] |= index.get(words[y * width + x]) << (8 - depth - (bit & 7));
      }
    }
  } else {
    // True colour: per row, the PNG filter with the smallest sum of absolute values (as libpng).
    ihdr[9] = 6;
    parts.push(chunk("IHDR", ihdr));
    const stride = width * 4;
    raw = Buffer.alloc((stride + 1) * height);
    const line = Buffer.alloc(stride);
    for (let y = 0; y < height; y++) {
      const cur = rgba.subarray(y * stride, (y + 1) * stride);
      const prev = y ? rgba.subarray((y - 1) * stride, y * stride) : Buffer.alloc(stride);
      let best = Infinity;
      for (let f = 0; f < 5; f++) {
        let sum = 0;
        for (let i = 0; i < stride; i++) {
          const a = i >= 4 ? cur[i - 4] : 0;
          const b = prev[i];
          const c = i >= 4 ? prev[i - 4] : 0;
          let p = a + b - c;
          const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
          p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          const v = (cur[i] - [0, a, b, (a + b) >> 1, p][f]) & 0xff;
          line[i] = v;
          sum += v < 128 ? v : 256 - v;
        }
        if (sum < best) {
          best = sum;
          raw[y * (stride + 1)] = f;
          line.copy(raw, y * (stride + 1) + 1);
        }
      }
    }
  }
  parts.push(chunk("IDAT", deflateSync(raw, { level: 9, memLevel: 9 })), chunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(parts);
}

const TEXT = { svg: "svg", txt: "text", kitty: "kitty", json: "json" };
const MAX_TEXT_REF = 64 * 1024;

async function describeFile(path, name, keepRef = true) {
  const bytes = readFileSync(path);
  const entry = { path: name, bytes: bytes.length, sha256: sha256(bytes) };
  const ext = name.split(".").pop().toLowerCase();
  if (TEXT[ext]) {
    entry.format = TEXT[ext];
    if (bytes.length <= MAX_TEXT_REF) {
      const ref = "refs/" + entry.sha256.slice(0, 20) + "." + ext;
      if (!existsSync(join(here, ref))) writeFileSync(join(here, ref), bytes);
      entry.ref = ref;
    }
    return entry;
  }
  const raw = path + ".rgba";
  const { stdout } = await run(helper, ["decode", path, raw]);
  const meta = JSON.parse(stdout);
  const rgba = readFileSync(raw);
  rmSync(raw);
  entry.format = meta.format;
  const rgbaSha = sha256(rgba);
  const ref = "refs/" + rgbaSha.slice(0, 20) + ".png";
  if (keepRef && !existsSync(join(here, ref))) writeFileSync(join(here, ref), encodeRef(rgba, meta.width, meta.height * meta.frames));
  entry.image = { width: meta.width, height: meta.height, frames: meta.frames, delays_ms: meta.delays_ms, rgba_sha256: rgbaSha, ...(keepRef && { ref }) };
  return entry;
}

// ---------------------------------------------------------------------------------------------
// Running a case.

function normalize(value, out) {
  const replace = (s) => s.split(inputsDir).join("{in}").split(out).join("{out}");
  const walk = (v) => {
    if (typeof v === "string") return replace(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([k]) => k !== "elapsed_ms").map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value);
}

function listFiles(dir) {
  return readdirSync(dir, { recursive: true }).map(String).filter((f) => statSync(join(dir, f)).isFile()).sort();
}

const RECIPE_COMMANDS = new Set(["apply", "generate", "animate"]);

/**
 * Shrink the two bulky report fields losslessly. color_usage becomes "#rrggbb:pixels" strings in the
 * CLI's order; percent is always the pixel share rounded to two decimals, which this checks before
 * dropping it. palette_colors is dropped for built-in palettes, whose colours are in the palette
 * catalog (catalog/palettes); adaptive, custom and file palettes keep it.
 */
function compactReport(report, recipe) {
  const usage = report.color_usage;
  if (Array.isArray(usage) && usage.length) {
    const total = usage.reduce((n, u) => n + u.pixels, 0);
    if (usage.every((u) => u.percent === Math.round((u.pixels / total) * 10000) / 100)) report.color_usage = usage.map((u) => u.hex + ":" + u.pixels);
  }
  if (recipe?.palette?.mode === "builtin" && Array.isArray(report.palette_colors) && !report.palette_colors_differs) delete report.palette_colors;
}
let DEFAULT_RECIPE = {};

/** The fields of a resolved recipe that differ from the default recipe (deep-merge it back onto the default). */
function delta(value, base) {
  if (!value || typeof value !== "object" || Array.isArray(value) || !base || typeof base !== "object") return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    const d = delta(v, base[k]);
    if (JSON.stringify(v) !== JSON.stringify(base[k])) out[k] = d;
  }
  return out;
}

/** Raw CLI text with machine paths and timings replaced: {in}/, {out}/, "elapsed_ms": "<ms>", <ms>ms. */
function normalizeText(text, out) {
  return text
    .split(inputsDir).join("{in}")
    .split(out).join("{out}")
    .replace(/"elapsed_ms": \d+/g, '"elapsed_ms": "<ms>"')
    .replace(/\b\d+ms\b/g, "<ms>ms");
}

async function runCase(c, work) {
  const out = join(work, c.id.replace(/[^a-z0-9.-]+/gi, "_"));
  const home = join(work, "home-" + c.id.replace(/[^a-z0-9.-]+/gi, "_"));
  mkdirSync(out, { recursive: true });
  mkdirSync(join(home, ".config"), { recursive: true });
  const fill = (a) => a.replaceAll("{in}", inputsDir).replaceAll("{out}", out);
  const argv = c.argv.map(fill);
  const extra = c.raw || !RECIPE_COMMANDS.has(c.argv[0]) ? [] : ["--emit-recipe"];
  const json = c.raw || c.argv[0] === "capabilities" ? [] : ["--json"];
  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), DITH_PRESETS_DIR: "", ...Object.fromEntries(Object.entries(c.env ?? {}).map(([k, v]) => [k, fill(v)])) };
  if (!env.DITH_PRESETS_DIR) delete env.DITH_PRESETS_DIR;
  // Terminal detection (tmux passthrough for kitty output) must not depend on where this runs.
  for (const k of ["TMUX", "STY", "TERM_PROGRAM", "KITTY_WINDOW_ID"]) delete env[k];
  let stdout = "";
  let stderr = "";
  let exit = 0;
  const encoding = c.binary ? "buffer" : "utf8";
  try {
    const child = run(dith, [...json, ...argv, ...extra], { cwd: out, env, encoding, maxBuffer: 64 << 20 });
    if (c.stdin) child.child.stdin.end(readFileSync(fill(c.stdin)));
    else child.child.stdin.end();
    ({ stdout, stderr } = await child);
  } catch (err) {
    exit = err.code ?? 1;
    stdout = err.stdout ?? "";
    stderr = err.stderr ?? "";
  }
  if (c.binary) {
    stderr = stderr.toString("utf8");
    const bytes = Buffer.from(stdout);
    const file = join(out, ".stdout");
    writeFileSync(file, bytes);
    stdout = bytes.length ? await describeFile(file, "stdout." + (c.argv.includes("gif") ? "gif" : "png")) : "";
    rmSync(file);
  }
  rmSync(home, { recursive: true, force: true });
  if (c.raw) {
    const outputs = [];
    for (const file of listFiles(out)) outputs.push(await describeFile(join(out, file), file));
    rmSync(out, { recursive: true, force: true });
    const inputs = [...new Set(c.argv.filter((a) => a.includes("{in}/")).map((a) => a.slice(a.indexOf("{in}/") + 5)))].sort(byString);
    return { id: c.id, tags: [...new Set(["cli", c.argv.find((a) => !a.startsWith("-")) ?? "dith", ...c.tags])].sort(byString), argv: c.argv, ...(c.env && { env: c.env }), ...(c.stdin && { stdin: c.stdin }), inputs, exit, stdout: typeof stdout === "string" ? normalizeText(stdout, out) : stdout, stderr: normalizeText(stderr, out), report: null, outputs };
  }
  if (!stdout && stderr) stdout = stderr;
  let report = null;
  try {
    report = normalize(JSON.parse(stdout), out);
  } catch {
    report = stdout ? { stdout: normalize(stdout, out) } : null;
  }
  const recipe = report && typeof report === "object" && "recipe" in report ? report.recipe : undefined;
  if (recipe !== undefined) delete report.recipe;
  const outputs = [];
  for (const file of listFiles(out)) outputs.push(await describeFile(join(out, file), file));
  rmSync(out, { recursive: true, force: true });
  const parsed = parseArgv(c.argv);
  const inputs = [...new Set(c.argv.filter((a) => a.includes("{in}/")).flatMap((a) => a.split(",")).map((a) => a.slice(a.indexOf("{in}/") + 5)))].sort(byString);
  if (report && typeof report === "object") compactReport(report, recipe);
  // With a recipe, these report fields repeat the recipe or the argv.
  if (recipe !== undefined) for (const k of ["dry_run", "source", "output", "preset", "algorithm", "color_space"]) delete report[k];
  return { id: c.id, tags: [...new Set([...tagsFor(c, parsed, recipe, inputs, outputs), ...c.tags])].sort(byString), argv: c.argv, inputs, ...(recipe !== undefined && { recipe: delta(recipe, DEFAULT_RECIPE) }), exit, report, outputs };
}

const PREP_DEFAULTS = { width: null, height: null, max_dim: null, scale: null, fit: "contain", pixel_size: 1, brightness: 0, contrast: 0, gamma: 1, saturation: 1, sharpen: 0, blur: 0, auto_levels: false, grayscale: false, invert: false, alpha_mode: "preserve" };

function tagsFor(c, parsed, recipe, inputs, outputs) {
  const tags = new Set([c.id.split("/")[0], parsed.command]);
  for (const name of inputs) tags.add("input:" + ({ jpg: "jpeg", tif: "tiff" }[name.split(".").pop()] ?? name.split(".").pop()));
  if (parsed.command === "generate" || parsed.command === "animate") {
    const pattern = parsed.options.pattern ?? parsed.positionals.find((p) => !p.includes("{in}"));
    if (pattern) tags.add((pattern === "inflate" ? "inflate" : "generate:" + pattern));
  }
  if (parsed.command === "animate") {
    tags.add("temporal:" + (parsed.options.temporal ?? "default"));
    if (parsed.options.timings || parsed.options.fps || parsed.options.duration) tags.add("timing");
  }
  if (parsed.options.overlay || parsed.options.overlayFrames) tags.add("overlay");
  if (parsed.options.recipe) tags.add("recipe");
  if (parsed.options.preset) tags.add("preset:" + parsed.options.preset);
  for (const o of outputs) tags.add("format:" + o.format);
  if (recipe) {
    const d = recipe.dither ?? {};
    tags.add("dither:" + d.algorithm);
    tags.add("colorspace:" + d.color_space);
    tags.add("palette:" + recipe.palette?.mode);
    if (recipe.palette?.mode === "adaptive") tags.add("adaptive");
    if (d.ink_below != null || d.paper_above != null || d.ink_lines != null) tags.add("ink");
    const p = recipe.preprocess ?? {};
    const changed = Object.keys(PREP_DEFAULTS).filter((k) => p[k] !== undefined && p[k] !== PREP_DEFAULTS[k]);
    if (changed.length) tags.add("preprocess");
    if (changed.some((k) => ["width", "height", "max_dim", "scale", "pixel_size"].includes(k))) tags.add("resize");
    if (changed.some((k) => ["blur", "sharpen"].includes(k))) tags.add("blur");
    if (changed.some((k) => ["brightness", "contrast", "gamma", "saturation", "auto_levels", "grayscale", "invert"].includes(k))) tags.add("tone");
    if (changed.includes("alpha_mode") || inputs.some((i) => i.startsWith("alpha"))) tags.add("alpha");
    if (recipe.overlay) tags.add("overlay");
  }
  return tags;
}

// ---------------------------------------------------------------------------------------------

if (args.includes("--inputs") || !existsSync(join(inputsDir, "photo.png"))) buildInputs();
if (!existsSync(join(inputsDir, "presets/saved-look.json"))) {
  // A preset store for the CLI cases: one saved preset, written by dith itself.
  execFileSync(dith, ["preset", "save", "saved-look", "-P", "gameboy", "--pixel-size", "2", "--contrast", "0.15"], { env: { ...process.env, DITH_PRESETS_DIR: join(inputsDir, "presets") }, stdio: "ignore" });
}
for (const bin of [dith, helper]) if (!existsSync(bin)) throw new Error("missing " + bin + " (see the build commands at the top of this file)");
const version = execFileSync(dith, ["--version"]).toString().trim();
DEFAULT_RECIPE = JSON.parse(execFileSync(dith, ["capabilities"])).default_recipe;
const list = (kind) => JSON.parse(execFileSync(dith, ["list", kind, "--json"])).map((x) => x.id);
const all = buildCases({ presets: list("presets"), palettes: list("palettes") });
const ids = new Set();
for (const c of all) {
  if (ids.has(c.id)) throw new Error("duplicate case id " + c.id);
  ids.add(c.id);
}
const selected = filter.length ? all.filter((c) => filter.some((f) => c.id.includes(f))) : all;

if (!filter.length) rmSync(refsDir, { recursive: true, force: true });
mkdirSync(refsDir, { recursive: true });
const inputs = {};
for (const name of listFiles(inputsDir)) {
  const image = /\.(png|jpe?g|gif|webp|bmp|tiff?)$/i.test(name);
  // 8-bit PNG inputs decode to their own stored pixels, so only the other inputs keep a reference.
  inputs[name] = image ? await describeFile(join(inputsDir, name), name, !name.endsWith(".png") || name.includes("-16")) : { path: name, bytes: statSync(join(inputsDir, name)).size, sha256: sha256(readFileSync(join(inputsDir, name))) };
}

const work = mkdtempSync(join(tmpdir(), "dith-oracle-"));
const results = Array.from({ length: selected.length });
let next = 0;
let done = 0;
await Promise.all(Array.from({ length: jobs }, async () => {
  while (next < selected.length) {
    const i = next++;
    results[i] = await runCase(selected[i], work);
    if (++done % 100 === 0) console.error(done + "/" + selected.length);
  }
}));
rmSync(work, { recursive: true, force: true });

const manifestPath = join(here, "manifest.json");
let cases = results;
if (filter.length && existsSync(manifestPath)) {
  const old = JSON.parse(readFileSync(manifestPath, "utf8")).cases.filter((c) => !results.some((r) => r.id === c.id));
  cases = [...old, ...results];
}
cases.sort((a, b) => (a.id < b.id ? -1 : 1));
const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root }).toString().trim();
const manifest = { format: 1, dith: version, commit, default_recipe: DEFAULT_RECIPE, inputs, cases };
// One case per line: compact, and a regenerated manifest diffs case by case.
const { cases: _, ...head } = manifest;
writeFileSync(manifestPath, JSON.stringify(head).slice(0, -1) + ',"cases":[\n' + cases.map((c) => JSON.stringify(c)).join(",\n") + "\n]}\n");

const refBytes = listFiles(refsDir).reduce((n, f) => n + statSync(join(refsDir, f)).size, 0);
const inputBytes = listFiles(inputsDir).reduce((n, f) => n + statSync(join(inputsDir, f)).size, 0);
const failed = cases.filter((c) => c.exit !== 0 && !c.tags.includes("error"));
console.log(version + ": " + cases.length + " cases, " + cases.reduce((n, c) => n + c.outputs.length, 0) + " output files; inputs " + (inputBytes / 1024).toFixed(0) + " KB, refs " + listFiles(refsDir).length + " files " + (refBytes / 1024).toFixed(0) + " KB, manifest " + (statSync(manifestPath).size / 1024).toFixed(0) + " KB");
for (const c of failed) console.log("  unexpected failure " + c.id + ": " + JSON.stringify(c.report).slice(0, 300));
