// The oracle's case table: every feature the TypeScript port must match, as dith v0.8.1 CLI
// invocations. generate.mjs runs them and freezes the results in manifest.json. "{in}/" is
// packages/diths/oracle/inputs/ and "{out}/" a fresh output directory per case.

const ALGORITHMS = [
  "floyd-steinberg", "atkinson", "jarvis-judice-ninke", "stucki", "burkes", "sierra", "sierra-two-row",
  "sierra-lite", "ostromoukhov", "bayer2", "bayer4", "bayer8", "bayer16", "halftone", "clustered-dot",
  "diagonal-lines", "horizontal-lines", "vertical-lines", "crosshatch", "blue-noise", "ign", "riemersma",
  "random", "threshold",
];
const CORE = ["floyd-steinberg", "atkinson", "ostromoukhov", "bayer8", "halftone", "blue-noise", "riemersma"];
const PALETTES = { bw: ["-p", "bw"], pico8: ["-p", "pico8"], web216: ["-p", "web216"], auto8: ["--auto-palette", "8"] };
const SPACES = ["oklab", "linear", "srgb"];
const PATTERNS = ["linear-gradient", "radial-gradient", "mesh", "sphere", "waves", "noise", "rings", "plasma", "checkerboard"];
const FORMATS = { png: "png", webp: "webp", jpeg: "jpg", gif: "gif", bmp: "bmp", tiff: "tiff", svg: "svg", kitty: "kitty", braille: "txt", ascii: "txt" };
const EASINGS = ["linear", "ease-in-out", "ease-in", "ease-out", "smoothstep", "bounce", "steps"];

const FLAGS = {
  "no-serpentine": ["--no-serpentine"], "strength-05": ["--strength", "0.5"], "strength-15": ["--strength", "1.5"],
  "bias-neg": ["--bias=-0.2"], "bias-pos": ["--bias", "0.2"], noise: ["--noise", "0.2"],
  "noise-seed": ["--noise", "0.35", "--seed", "7"], "pattern-scale": ["--pattern-scale", "3"], seed: ["--seed", "1234567"],
  "pixel-size": ["--pixel-size", "3"], width: ["--width", "97"], height: ["--height", "61"],
  contain: ["--width", "90", "--height", "90", "--fit", "contain"], cover: ["--width", "90", "--height", "90", "--fit", "cover"],
  stretch: ["--width", "90", "--height", "90", "--fit", "stretch"], "scale-down": ["--scale", "0.6"], "scale-up": ["--scale", "1.3"],
  "max-dim": ["--max-dim", "100"], brightness: ["--brightness", "0.15"], "brightness-neg": ["--brightness=-0.1"],
  contrast: ["--contrast", "0.3"], "contrast-neg": ["--contrast=-0.4"], gamma: ["--gamma", "0.8"], "gamma-hi": ["--gamma", "1.8"],
  saturation: ["--saturation", "1.6"], desaturate: ["--saturation", "0.3"], sharpen: ["--sharpen", "1.2"], blur: ["--blur", "1.8"],
  "auto-levels": ["--auto-levels"], grayscale: ["--grayscale"], invert: ["--invert"],
  "tone-stack": ["--brightness=-0.05", "--contrast", "0.2", "--gamma", "1.1", "--saturation", "1.2", "--sharpen", "0.6", "--auto-levels"],
  "ink-below": ["--ink-below", "0.2"], "paper-above": ["--paper-above", "0.8"], "ink-lines": ["--ink-lines", "0.6"],
  "ink-all": ["--ink-below", "0.2", "--paper-above", "0.85", "--ink-lines", "0.5"],
  colors: ["--colors", "#0f172a,#2563eb,#f8fafc,#f59e0b"],
};
const DITHER_FLAGS = ["no-serpentine", "strength-05", "strength-15", "bias-neg", "bias-pos", "noise", "noise-seed", "pattern-scale", "seed", "pixel-size", "ink-below", "paper-above", "ink-lines", "ink-all", "colors"];
const ALPHA_FLAGS = {
  "alpha-preserve": ["--alpha-mode", "preserve"], "alpha-flatten": ["--alpha-mode", "flatten", "--background", "#203040"],
  "alpha-threshold": ["--alpha-mode", "threshold"], "alpha-dither": ["--alpha-mode", "dither"],
  "alpha-ink": ["--ink-below", "0.25", "--ink-lines", "0.5"], "alpha-blur-sharpen": ["--blur", "1.2", "--sharpen", "0.8"],
  "alpha-resize": ["--width", "80", "--pixel-size", "2"],
};

/** @param {{ presets: string[], palettes: string[] }} catalog */
export function buildCases({ presets, palettes }) {
  const cases = [];
  const add = (id, argv, tags = []) => cases.push({ id, argv, tags });
  const I = (name) => "{in}/" + name;
  const O = (name) => "{out}/" + name;
  const apply = (input, ...rest) => ["apply", I(input), ...rest];

  // Catalogs: the data the library's presets(), palettes(), algorithms() and generators() return.
  for (const kind of ["algorithms", "palettes", "presets", "generators", "formats"]) add("catalog/" + kind, ["list", kind], ["catalog"]);
  add("catalog/capabilities", ["capabilities"], ["catalog"]);

  // Inputs: how each fixture decodes (dith's decoders), dithered with one cheap per-pixel algorithm.
  for (const input of [
    "photo.png", "alpha.png", "photo.jpg", "photo-444.jpg", "photo-progressive.jpg", "photo-gray.jpg",
    "photo-lossless.webp", "photo-lossy.webp", "alpha-lossy.webp", "photo.gif", "photo.bmp", "alpha.bmp",
    "photo.tiff", "alpha.tiff", "photo-gray.png", "alpha-gray.png", "photo-palette.png", "alpha-palette.png",
    "photo-16.png", "alpha-16.png", "photo-interlaced.png", "photo-1bit.png", "loop.gif", "im-anim.gif",
  ]) {
    add("input/" + input, apply(input, "-a", "threshold", "-p", "rgb332", "-o", O("out.png")), ["input"]);
    add("input/" + input + "/fs", apply(input, "-a", "floyd-steinberg", "-p", "pico8", "-o", O("out.png")), ["input"]);
  }
  for (const svg of ["body.svg", "face.svg"]) {
    add("input/svg/" + svg, apply("svg/" + svg, "-a", "atkinson", "-p", "bw", "--width", "96", "-o", O("out.png")), ["input", "input:svg", "browser-only"]);
  }

  // Presets on a photo, a transparent image, a generator and a JPEG (like tests/determinism.rs).
  for (const preset of presets) {
    add("preset/" + preset, apply("photo.png", "-P", preset, "-o", O("out.png")));
    add("preset/" + preset + "/alpha", apply("alpha.png", "-P", preset, "-o", O("out.png")));
    add("preset/" + preset + "/jpeg", apply("photo.jpg", "-P", preset, "--max-dim", "160", "-o", O("out.png")));
    add("preset/" + preset + "/sphere", ["generate", "sphere", "--canvas-width", "160", "--canvas-height", "120", "-P", preset, "-o", O("out.png")]);
  }

  // Every algorithm x palette x color space, on a small photo; plus the larger photo and alpha.
  for (const algorithm of ALGORITHMS) {
    for (const [palette, flags] of Object.entries(PALETTES)) {
      for (const space of SPACES) {
        add(["dither", algorithm, palette, space].join("/"), apply("photo-small.png", "-a", algorithm, ...flags, "--color-space", space, "-o", O("out.png")));
      }
    }
    add(["dither", algorithm, "photo"].join("/"), apply("photo.png", "-a", algorithm, "-p", "pico8", "-o", O("out.png")));
    add(["dither", algorithm, "alpha"].join("/"), apply("alpha.png", "-a", algorithm, "-p", "gameboy", "-o", O("out.png")));
    add(["dither", algorithm, "colors3"].join("/"), apply("photo-small.png", "-a", algorithm, "--colors", "#1b1b3a,#f2e9e4,#e63946", "-o", O("out.png")));
  }

  // Every built-in palette, plus palette files and grayN.
  for (const palette of [...palettes, "gray2", "gray6", "gray16", "gray32"]) {
    add("palette/" + palette, apply("photo-small.png", "-a", "floyd-steinberg", "-p", palette, "-o", O("out.png")), ["palette"]);
  }
  for (const file of ["brand.hex", "brand.gpl", "brand.json"]) {
    add("palette/file/" + file, apply("photo-small.png", "-a", "atkinson", "--palette-file", I(file), "-o", O("out.png")), ["palette"]);
  }
  for (const n of [2, 3, 5, 16, 32, 64]) {
    add("palette/auto" + n, apply("photo-small.png", "-a", "floyd-steinberg", "--auto-palette", String(n), "-o", O("out.png")), ["palette", "adaptive"]);
  }
  add("palette/auto8-seed", apply("photo-small.png", "--auto-palette", "8", "--seed", "99", "-o", O("out.png")), ["palette", "adaptive"]);
  add("palette/auto8-alpha", apply("alpha-small.png", "--auto-palette", "8", "-o", O("out.png")), ["palette", "adaptive"]);
  add("palette/auto6-jpeg", apply("photo.jpg", "-a", "bayer4", "--auto-palette", "6", "-o", O("out.png")), ["palette", "adaptive"]);

  // Dither and preprocess flags on the core algorithms; alpha handling on a transparent image.
  // Preprocessing runs before the dither, so its flags only need one diffusion and one ordered
  // algorithm; the dither parameters run on every core algorithm.
  for (const algorithm of CORE) {
    const flagSet = algorithm === "floyd-steinberg" || algorithm === "bayer8" ? FLAGS : Object.fromEntries(Object.entries(FLAGS).filter(([k]) => DITHER_FLAGS.includes(k)));
    for (const [label, flags] of Object.entries(flagSet)) add(["flags", algorithm, label].join("/"), apply("photo-small.png", "-a", algorithm, "-p", "pico8", ...flags, "-o", O("out.png")));
    for (const [label, flags] of Object.entries(ALPHA_FLAGS)) add(["flags", algorithm, label].join("/"), apply("alpha-small.png", "-a", algorithm, "-p", "gameboy", ...flags, "-o", O("out.png")));
  }
  for (const [label, flags] of Object.entries(FLAGS)) add("flags/default/" + label, apply("photo-small.png", ...flags, "-o", O("out.png")));
  add("flags/resize-lanczos-big", apply("photo.png", "--width", "333", "-a", "bayer8", "-p", "pico8", "-o", O("out.png")), ["resize"]);
  add("flags/resize-jpeg-cover", apply("photo.jpg", "--width", "64", "--height", "64", "--fit", "cover", "-o", O("out.png")), ["resize"]);
  add("flags/pattern-scale-offset", apply("photo-small.png", "-a", "bayer4", "--pattern-scale", "2", "--seed", "3", "-o", O("out.png")));

  // Recipes: emit, replay a full recipe, a partial one, and a recipe with CLI overrides.
  add("recipe/replay-manga", apply("photo-small.png", "--recipe", I("recipe-manga.json"), "-o", O("out.png")), ["recipe"]);
  add("recipe/sections", apply("photo-small.png", "--recipe", I("recipe-sections.json"), "-o", O("out.png")), ["recipe"]);
  add("recipe/override", apply("photo-small.png", "--recipe", I("recipe-manga.json"), "-a", "atkinson", "--contrast", "0.1", "-o", O("out.png")), ["recipe"]);
  add("recipe/preset-override", apply("photo-small.png", "-P", "risograph", "-a", "bayer8", "--no-auto-levels", "-o", O("out.png")), ["recipe"]);
  add("recipe/dry-run", apply("photo.png", "-P", "manga", "--width", "200", "--dry-run", "-o", O("out.png")), ["recipe"]);

  // Every output format from a dithered image, opaque and transparent, plus the format options.
  for (const [format, ext] of Object.entries(FORMATS)) {
    for (const src of ["photo-small.png", "alpha-small.png"]) {
      add(["format", format, src].join("/"), apply(src, "-P", "risograph", "-f", format, "-o", O("out." + ext)), ["format:" + format]);
    }
    add(["format", format, "pico8"].join("/"), apply("photo-small.png", "-a", "atkinson", "-p", "pico8", "-f", format, "-o", O("out." + ext)), ["format:" + format]);
  }
  add("format/png/optimize", apply("photo-small.png", "-P", "mac-classic", "--optimize", "-o", O("out.png")), ["format:png", "optimize"]);
  add("format/png/optimize-alpha", apply("alpha-small.png", "-P", "risograph", "--optimize", "-o", O("out.png")), ["format:png", "optimize"]);
  add("format/png/truecolor", ["generate", "inflate", "--shape", I("body-128.png"), "--paint", I("blush-128.png"), "--canvas-width", "128", "--canvas-height", "128", "--colors", "#101010,#f0f0f0", "--auto-palette", "64", "-o", O("out.png")], ["format:png"]);
  add("format/jpeg/optimize", apply("photo-small.png", "-P", "risograph", "--optimize", "-o", O("out.jpg")), ["format:jpeg", "optimize"]);
  add("format/webp/web216", apply("photo-small.png", "-a", "floyd-steinberg", "-p", "web216", "-o", O("out.webp")), ["format:webp"]);
  add("format/gif/web216", apply("photo-small.png", "-a", "floyd-steinberg", "-p", "web216", "-o", O("out.gif")), ["format:gif"]);
  add("format/bmp/bw", apply("photo-small.png", "-a", "atkinson", "-p", "bw", "-o", O("out.bmp")), ["format:bmp"]);
  for (const shape of ["rect", "circle", "dot"]) {
    add("format/svg/" + shape, apply("photo-small.png", "-P", "halftone-zine", "--width", "64", "--svg-shape", shape, "-o", O("out.svg")), ["format:svg"]);
    add("format/svg/" + shape + "/skip-bg", apply("alpha-small.png", "-a", "bayer4", "-p", "gameboy", "--width", "64", "--svg-shape", shape, "--svg-skip-bg", "-o", O("out.svg")), ["format:svg"]);
  }
  for (const width of ["20", "48"]) {
    add("format/braille/w" + width, apply("photo-small.png", "-p", "bw", "--text-width", width, "-f", "braille", "-o", O("out.txt")), ["format:braille"]);
    add("format/ascii/w" + width, apply("photo-small.png", "-p", "bw", "--text-width", width, "-f", "ascii", "-o", O("out.txt")), ["format:ascii"]);
  }
  add("format/kitty/cols", apply("photo-small.png", "-p", "pico8", "--view-cols", "40", "--view-rows", "12", "-f", "kitty", "-o", O("out.kitty")), ["format:kitty"]);

  // Generators: each at a small canvas, with stops/angle/frequency, odd sizes and a preset.
  for (const pattern of PATTERNS) {
    add(["generate", pattern].join("/"), ["generate", pattern, "--canvas-width", "200", "--canvas-height", "140", "-o", O("out.png")]);
    add(["generate", pattern, "fs-pico8"].join("/"), ["generate", pattern, "--canvas-width", "200", "--canvas-height", "140", "--angle", "30", "--frequency", "2.5", "-a", "floyd-steinberg", "-p", "pico8", "-o", O("out.png")]);
    add(["generate", pattern, "stops"].join("/"), ["generate", pattern, "--canvas-width", "160", "--canvas-height", "100", "--stops", "#0f172a,#38bdf8,#f8fafc", "--angle", "30", "--frequency", "2.5", "-a", "blue-noise", "--auto-palette", "6", "-o", O("out.png")]);
    add(["generate", pattern, "odd-size"].join("/"), ["generate", pattern, "--canvas-width", "133", "--canvas-height", "77", "-P", "gameboy", "-o", O("out.png")]);
    add(["generate", pattern, "seed"].join("/"), ["generate", pattern, "--canvas-width", "96", "--canvas-height", "64", "--seed", "9", "-a", "bayer4", "-p", "cga", "-o", O("out.png")]);
    add(["generate", pattern, "default-size"].join("/"), ["generate", pattern, "--dry-run", "-o", O("out.png")]);
  }

  // Inflate: PNG shapes (exact everywhere) and SVG shapes (resvg, browser-only in the port).
  const canvas = ["--canvas-width", "128", "--canvas-height", "128"];
  add("inflate/png-shape", ["generate", "inflate", "--shape", I("body-128.png"), ...canvas, "-o", O("out.png")], ["inflate"]);
  add("inflate/png-shape-lit", ["generate", "inflate", "--shape", I("body-128.png"), "--depth", "0.6", "--specular", "0.3", "--rim", "0.2", "--ambient", "0.5", "--angle", "135", ...canvas, "-a", "atkinson", "--colors", "#F5F1EA,#171717", "-o", O("out.png")], ["inflate"]);
  add("inflate/png-shape-blend-shadow", ["generate", "inflate", "--shape", I("body-128.png"), "--shape", I("blush-128.png"), "--blend", "24", "--ground-shadow", ...canvas, "-p", "gameboy", "-o", O("out.png")], ["inflate"]);
  add("inflate/png-shape-paint", ["generate", "inflate", "--shape", I("body-128.png"), "--paint", I("blush-128.png"), "--stops", "#171717,#F5F1EA", ...canvas, "-o", O("out.png")], ["inflate"]);
  for (const channel of ["alpha", "darkness", "luminance"]) {
    add("inflate/channel-" + channel, ["generate", "inflate", "--shape", I("alpha-small.png"), "--shape-channel", channel, "--canvas-width", "100", "--canvas-height", "69", "-o", O("out.png")], ["inflate"]);
  }
  add("inflate/svg-cat", ["generate", "inflate", "--shape", I("svg/body.svg"), "--blend", "24", "--paint", I("svg/blush.svg"), "--angle", "135", "--ground-shadow", "--ambient", "0.5", "--depth", "0.6", "--specular", "0.3", "--stops", "#171717,#F5F1EA", ...canvas, "--algorithm", "atkinson", "--colors", "#F5F1EA,#171717", "--pixel-size", "2", "--bias", "0.12", "--no-auto-levels", "--overlay", I("svg/face.svg"), "--overlay", I("svg/eyes-open.svg"), "-o", O("out.png")], ["inflate", "overlay", "input:svg", "browser-only"]);

  // Overlays: exact ink on top of a dither, PNG overlays (and one SVG).
  add("overlay/apply", apply("photo-small.png", "-p", "pico8", "--overlay", I("face-128.png"), "--width", "128", "--height", "128", "--fit", "stretch", "-o", O("out.png")), ["overlay"]);
  add("overlay/color-alpha", apply("photo-small.png", "-p", "pico8", "--overlay", I("face-128.png"), "--overlay-color", "#ff004d", "--overlay-alpha", "dither", "--width", "128", "--height", "128", "--fit", "stretch", "-o", O("out.png")), ["overlay"]);
  add("overlay/pixel-size", apply("photo-small.png", "-p", "gameboy", "--overlay", I("eyes-open-128.png"), "--pixel-size", "2", "--width", "128", "--height", "128", "--fit", "stretch", "-o", O("out.png")), ["overlay"]);
  add("overlay/generate-two", ["generate", "inflate", "--shape", I("body-128.png"), ...canvas, "--colors", "#F5F1EA,#171717", "-a", "atkinson", "--overlay", I("face-128.png"), "--overlay", I("eyes-open-128.png"), "-o", O("out.png")], ["overlay", "inflate"]);
  add("overlay/svg", apply("photo-small.png", "-p", "bw", "--overlay", I("svg/face.svg"), "-o", O("out.png")), ["overlay", "input:svg", "browser-only"]);

  // Animation: procedural loops, every temporal mode, flag variants, containers, photo boil, GIF and
  // sequence input, timings, locked-diff with per-frame overlays.
  for (const pattern of PATTERNS) {
    add(["animate", pattern].join("/"), ["animate", pattern, "--frames", "6", "--canvas-width", "96", "--canvas-height", "72", "--easing", "ease-in-out", "-o", O("out.gif")]);
  }
  const loopFlags = {
    apng: ["--anim-format", "apng", "-o", O("out.png")], spritesheet: ["--anim-format", "spritesheet", "-o", O("out.png")],
    "spritesheet-cols": ["--anim-format", "spritesheet", "--sheet-cols", "2", "-o", O("out.png")], frames: ["--frames-dir", O("frames")],
    "fs-pico8": ["-a", "floyd-steinberg", "-p", "pico8", "-o", O("out.gif")], riemersma: ["-a", "riemersma", "-p", "gameboy", "-o", O("out.gif")],
    boil: ["--temporal", "boil", "-o", O("out.gif")], grain: ["--temporal", "grain", "--boil-amount", "0.2", "-o", O("out.gif")],
    "locked-bayer": ["--temporal", "locked", "-a", "bayer8", "-o", O("out.gif")], "locked-diff": ["--temporal", "locked-diff", "-o", O("out.gif")],
    "locked-diff-threshold": ["--temporal", "locked-diff", "--diff-threshold", "0.05", "--diff-margin", "2", "-o", O("out.gif")],
    "boil-rate": ["--temporal", "boil", "--boil-rate", "3", "-a", "halftone", "-o", O("out.gif")], drift: ["--screen-drift", "1,-1", "-a", "bayer4", "-o", O("out.gif")],
    cycles: ["--cycles", "2", "--phase-offset", "0.25", "-o", O("out.gif")], "ping-pong": ["--ping-pong", "--hold-start", "2", "--hold-end", "3", "--reverse", "-o", O("out.gif")],
    sweeps: ["--sweep-bias=-0.2..0.2", "--sweep-contrast", "0..0.4", "--sweep-strength", "0.2..1.2", "--sweep-mode", "pulse", "-o", O("out.gif")],
    "sweep-pixel": ["--sweep-pixel-size", "1..6", "--sweep-gamma", "0.8..1.2", "--sweep-brightness=-0.1..0.1", "-o", O("out.gif")],
    "cycle-palette": ["--cycle-palette", "-p", "pico8", "-o", O("out.gif")], "auto-palette": ["--auto-palette", "8", "-o", O("out.gif")],
    "per-frame-palette": ["--auto-palette", "6", "--per-frame-palette", "--anim-format", "apng", "-o", O("out.png")],
    "preset-riso": ["-P", "risograph", "-o", O("out.gif")], "preset-manga": ["-P", "manga", "-o", O("out.gif")],
    motion: ["--motion-amplitude", "1.8", "-o", O("out.gif")], loops: ["--loops", "3", "-o", O("out.gif")], "easing-steps": ["--easing", "steps", "--easing-steps", "3", "-o", O("out.gif")],
    "max-size": ["--max-size", "6kb", "-o", O("out.gif")], "max-size-apng": ["--max-size", "8kb", "--anim-format", "apng", "-o", O("out.png")],
  };
  for (const [label, flags] of Object.entries(loopFlags)) {
    add(["animate", "plasma", label].join("/"), ["animate", "plasma", "--frames", "6", "--canvas-width", "96", "--canvas-height", "72", ...flags]);
    add(["animate", "sphere", label].join("/"), ["animate", "--pattern", "sphere", "--frames", "5", "--fps", "12", "--canvas-width", "80", "--canvas-height", "60", ...flags]);
  }
  for (const easing of EASINGS) {
    add(["animate", "easing", easing].join("/"), ["animate", "waves", "--frames", "6", "--canvas-width", "64", "--canvas-height", "48", "--easing", easing, "-o", O("out.png"), "--anim-format", "apng"]);
  }
  add("animate/sphere/apng-pulse", ["animate", "--pattern", "sphere", "--frames", "5", "--canvas-width", "120", "--canvas-height", "90", "--sweep-gamma", "0.6..1.4", "--sweep-mode", "pulse", "--anim-format", "apng", "-o", O("out.png")]);
  const photoFlags = {
    "boil-gif": ["--temporal", "boil", "-o", O("out.gif")], "boil-apng": ["--temporal", "boil", "-o", O("out.png"), "--anim-format", "apng"],
    "grain-fs": ["--temporal", "grain", "-a", "floyd-steinberg", "-p", "pico8", "-o", O("out.gif")], locked: ["--temporal", "locked", "-o", O("out.gif")],
    "locked-diff": ["--temporal", "locked-diff", "-a", "atkinson", "-o", O("out.gif")],
    "auto-palette": ["--auto-palette", "12", "-a", "blue-noise", "-o", O("out.gif")], sweep: ["--sweep-contrast=-0.2..0.4", "--sweep-pixel-size", "1..4", "-o", O("out.gif")],
    preset: ["-P", "halftone-zine", "-o", O("out.gif")], spritesheet: ["--anim-format", "spritesheet", "--sheet-cols", "4", "-o", O("out.png")],
    resized: ["--width", "64", "--temporal", "boil", "-a", "atkinson", "-o", O("out.gif")], manga: ["-P", "manga", "--temporal", "boil", "-o", O("out.gif")],
  };
  for (const [label, flags] of Object.entries(photoFlags)) {
    add(["animate", "photo", label].join("/"), ["animate", I("photo-small.png"), "--frames", "4", ...flags]);
    add(["animate", "photo-alpha", label].join("/"), ["animate", I("alpha-small.png"), "--frames", "3", ...flags]);
    add(["animate", "gif-input", label].join("/"), ["animate", I("loop.gif"), ...flags]);
  }
  add("animate/gif-input/im", ["animate", I("im-anim.gif"), "-a", "bayer4", "-p", "pico8", "-o", O("out.gif")]);
  add("animate/gif-input/max-frames", ["animate", I("loop.gif"), "--max-frames", "3", "--fps", "20", "-o", O("out.gif")]);
  add("animate/sequence/gif", ["animate", I("seq-01.png"), I("seq-02.png"), I("seq-03.png"), I("seq-04.png"), "-o", O("out.gif")]);
  add("animate/sequence/fs-apng", ["animate", I("seq-01.png"), I("seq-02.png"), I("seq-03.png"), I("seq-04.png"), "-a", "floyd-steinberg", "--auto-palette", "8", "--anim-format", "apng", "-o", O("out.png")]);
  add("animate/timings/apng", ["animate", "--pattern", "noise", "--frames", "4", "--canvas-width", "64", "--canvas-height", "48", "--timings", I("blink.json"), "--anim-format", "apng", "-o", O("out.png")], ["timing"]);
  add("animate/timings/gif", ["animate", "--pattern", "noise", "--frames", "4", "--canvas-width", "64", "--canvas-height", "48", "--fps", "20", "--timings", I("blink.json"), "-o", O("out.gif")], ["timing"]);
  add("animate/timings/mixed-ping-pong", ["animate", "--pattern", "rings", "--frames", "4", "--canvas-width", "64", "--canvas-height", "48", "--timings", I("timings-mixed.json"), "--ping-pong", "-o", O("out.gif")], ["timing"]);
  add("animate/timings/fps", ["animate", "--pattern", "rings", "--frames", "4", "--canvas-width", "64", "--canvas-height", "48", "--fps", "24", "-o", O("out.gif")], ["timing"]);
  add("animate/timings/duration", ["animate", "--pattern", "mesh", "--duration", "0.5", "--fps", "10", "--canvas-width", "64", "--canvas-height", "48", "--anim-format", "apng", "-o", O("out.png")], ["timing"]);
  add("animate/locked-diff/blink", ["animate", "inflate", "--shape", I("body-128.png"), ...canvas, "--colors", "#F5F1EA,#171717", "-a", "atkinson", "--pixel-size", "2", "--cycles", "0", "--frames", "4", "--fps", "20", "--timings", I("blink.json"), "--temporal", "locked-diff", "--overlay", I("face-128.png"), "--overlay-frames", [I("eyes-open-128.png"), I("eyes-half-128.png"), I("eyes-closed-128.png"), I("eyes-half-128.png")].join(","), "-o", O("out.gif")], ["locked-diff", "overlay", "inflate", "timing"]);
  add("animate/locked-diff/blink-svg", ["animate", "inflate", "--shape", I("svg/body.svg"), "--blend", "24", ...canvas, "--colors", "#F5F1EA,#171717", "-a", "atkinson", "--pixel-size", "2", "--cycles", "0", "--frames", "4", "--fps", "20", "--timings", I("blink.json"), "--temporal", "locked-diff", "--overlay", I("svg/face.svg"), "--overlay-frames", [I("svg/eyes-open.svg"), I("svg/eyes-half.svg"), I("svg/eyes-closed.svg"), I("svg/eyes-half.svg")].join(","), "-o", O("out.gif")], ["locked-diff", "overlay", "inflate", "timing", "input:svg", "browser-only"]);
  add("animate/inflate/spin", ["animate", "inflate", "--shape", I("body-128.png"), ...canvas, "--frames", "6", "-p", "gameboy", "-o", O("out.gif")], ["inflate"]);

  // Compare sheets and batch.
  add("compare/algorithms", ["compare", I("photo-small.png"), "--algorithms", "floyd-steinberg,bayer8,blue-noise", "--tile-max-dim", "80", "-o", O("sheet.png")]);
  add("compare/all-algorithms", ["compare", I("photo-small.png"), "--algorithms", ALGORITHMS.join(","), "--tile-max-dim", "60", "-o", O("sheet.png")]);
  add("compare/presets", ["compare", I("photo-small.png"), "--presets", presets.join(","), "--tile-max-dim", "60", "-o", O("sheet.png"), "--out-dir", O("variants")]);
  add("compare/palettes-light", ["compare", I("alpha-small.png"), "--palettes", "bw,newsprint,risograph-blue,gameboy,pico8,c64,web216", "--light", "--columns", "3", "-o", O("sheet.webp")]);
  add("compare/pattern", ["compare", "--pattern", "mesh", "--algorithms", "floyd-steinberg,bayer8,blue-noise,riemersma", "--tile-max-dim", "80", "-o", O("sheet.png")]);
  add("compare/cover", ["compare", I("photo.png"), "--algorithms", "atkinson,bayer4", "--width", "90", "--height", "90", "--fit", "cover", "-o", O("sheet.png")]);
  add("compare/scale", ["compare", I("photo.png"), "--presets", "pico8,gameboy,manga", "--scale", "0.4", "-o", O("sheet.png")]);
  add("compare/pixel-size", ["compare", I("photo.png"), "--palettes", "bw,pico8", "--pixel-size", "3", "--tile-max-dim", "120", "-o", O("sheet.png")]);
  add("compare/flags", ["compare", I("photo-small.png"), "--algorithms", "atkinson,ostromoukhov,halftone", "-p", "gameboy", "--contrast", "0.2", "-o", O("sheet.png")]);
  add("compare/gif", ["compare", I("photo-small.png"), "--algorithms", "atkinson,bayer4", "--tile-max-dim", "60", "-o", O("sheet.gif")]);
  add("batch/default", ["batch", I("photo-small.png"), I("alpha-small.png"), I("photo.jpg"), "-d", O("out")]);
  add("batch/pico8-bmp", ["batch", I("photo-small.png"), I("alpha-small.png"), "-d", O("out"), "-P", "pico8", "-f", "bmp"]);
  add("batch/suffix", ["batch", I("photo-small.png"), I("seq-01.png"), "-d", O("out"), "--auto-palette", "8", "--max-dim", "50", "-a", "atkinson", "--suffix=-x"]);

  // Inspect, diff.
  for (const input of ["photo.png", "alpha.png", "photo.jpg", "photo-gray.png", "loop.gif", "photo-small.png", "photo-1bit.png", "alpha-palette.png"]) {
    add("inspect/" + input, ["inspect", I(input)]);
  }
  add("inspect/colors-12", ["inspect", I("photo.png"), "--colors", "12"]);
  add("diff/images", ["diff", I("seq-01.png"), I("seq-02.png")]);
  add("diff/images-tolerance", ["diff", I("seq-01.png"), I("seq-02.png"), "--tolerance", "40", "-o", O("changes.png")]);
  add("diff/identical", ["diff", I("photo.png"), I("photo.png")]);
  add("diff/frames-gif", ["diff", "--frames", I("loop.gif")]);
  add("diff/frames-loop", ["diff", "--frames", I("loop.gif"), "--loop", "-o", O("changes.png")]);
  add("diff/frames-im", ["diff", "--frames", I("im-anim.gif"), "--loop", "--tolerance", "8"]);

  // Validation errors: the codes and envelopes the library's DithError must reproduce.
  const errors = {
    "strength-range": apply("photo-small.png", "--strength", "2", "-o", O("out.png")),
    "gamma-range": apply("photo-small.png", "--gamma", "9", "-o", O("out.png")),
    "pixel-size-range": apply("photo-small.png", "--pixel-size", "0", "-o", O("out.png")),
    "auto-palette-range": apply("photo-small.png", "--auto-palette", "1", "-o", O("out.png")),
    "unknown-preset": apply("photo-small.png", "-P", "nope", "-o", O("out.png")),
    "unknown-palette": apply("photo-small.png", "-p", "nope", "-o", O("out.png")),
    "bad-hex": apply("photo-small.png", "--colors", "#12,#zzzzzz", "-o", O("out.png")),
    "one-color": apply("photo-small.png", "--colors", "#ffffff", "-o", O("out.png")),
    "ink-range": apply("photo-small.png", "--ink-below", "1.5", "-o", O("out.png")),
    "bad-recipe": apply("photo-small.png", "--recipe", I("brand.hex"), "-o", O("out.png")),
    "partial-section-recipe": apply("photo-small.png", "--recipe", I("recipe-partial.json"), "-o", O("out.png")),
    "inflate-no-shape": ["generate", "inflate", "--canvas-width", "64", "--canvas-height", "64", "-o", O("out.png")],
    "frames-and-duration": ["animate", "plasma", "--frames", "6", "--duration", "0.5", "-o", O("out.gif")],
    "missing-input": apply("does-not-exist.png", "-o", O("out.png")),
    "not-an-image": apply("brand.json", "-o", O("out.png")),
    "gif-too-many-colors": ["generate", "inflate", "--shape", I("body-128.png"), "--paint", I("blush-128.png"), "--canvas-width", "128", "--canvas-height", "128", "--auto-palette", "64", "-o", O("out.gif")],
  };
  for (const [label, argv] of Object.entries(errors)) add("error/" + label, argv, ["error"]);

  // CLI level, for the TypeScript dith in apps/cli: the exact stdout, stderr and exit status of
  // representative commands in human and --json form, help and version text, the catalogs verbatim,
  // presets on disk, terminal previews and error envelopes. These run exactly as written (no
  // --json or --emit-recipe added). HOME, XDG_CONFIG_HOME and the working directory are the case's
  // output directory, so no real preset store leaks in.
  const cli = (id, argv, extra = {}) => cases.push({ id: "cli/" + id, argv, tags: ["cli", ...(extra.tags ?? [])], raw: true, env: extra.env, stdin: extra.stdin, binary: extra.binary });
  const both = (id, argv, extra) => {
    cli(id, argv, extra);
    cli(id + "/json", ["--json", ...argv], extra);
  };
  const envPresets = { env: { DITH_PRESETS_DIR: "{in}/presets" } };
  const outPresets = { env: { DITH_PRESETS_DIR: "{out}/presets" } };
  cli("version", ["--version"]);
  cli("version-short", ["-V"]);
  cli("help", ["--help"]);
  cli("help-short", ["-h"]);
  cli("help-subcommand", ["help", "apply"]);
  for (const command of ["apply", "generate", "animate", "preview", "preset", "compare", "batch", "diff", "inspect", "list", "update", "capabilities"]) cli("help/" + command, [command, "--help"]);
  for (const sub of ["save", "list", "show", "delete"]) cli("help/preset-" + sub, ["preset", sub, "--help"]);
  cli("help/apply-short", ["apply", "-h"]);
  cli("capabilities", ["capabilities"]);
  for (const kind of ["algorithms", "palettes", "presets", "generators", "formats"]) both("list/" + kind, ["list", kind]);
  both("list/tag", ["list", "presets", "--tag", "print"]);
  both("list/category", ["list", "algorithms", "--category", "ordered"]);
  both("apply", ["apply", I("photo-small.png"), "-P", "manga", "-o", O("out.png")]);
  cli("apply/json-flag-after", ["apply", I("photo-small.png"), "-P", "manga", "-o", O("out.png"), "--json"]);
  both("apply/emit-recipe", ["apply", I("photo-small.png"), "-a", "atkinson", "-p", "pico8", "--contrast", "0.1", "--emit-recipe", "-o", O("out.png")]);
  both("apply/dry-run", ["apply", I("photo.png"), "-P", "risograph", "--width", "100", "--dry-run", "-o", O("out.png")]);
  both("apply/alpha", ["apply", I("alpha-small.png"), "-a", "bayer4", "-p", "gameboy", "--alpha-mode", "dither", "-o", O("out.webp")]);
  both("apply/recipe-file", ["apply", I("photo-small.png"), "--recipe", I("recipe-manga.json"), "-o", O("out.png")]);
  both("apply/save-preset", ["apply", I("photo-small.png"), "-P", "risograph", "--contrast", "0.1", "--save-preset", "riso-copy", "-o", O("out.png")], outPresets);
  both("apply/no-clobber", ["apply", I("photo-small.png"), "-o", I("photo-small.png"), "--no-clobber"], { tags: ["error"] });
  cli("apply/stdout-braille", ["apply", I("photo-small.png"), "-f", "braille", "--text-width", "40", "-o", "-"]);
  cli("apply/stdout-ascii", ["apply", I("photo-small.png"), "-f", "ascii", "--text-width", "40", "-o", "-"]);
  cli("apply/stdout-svg", ["apply", I("photo-small.png"), "-P", "halftone-zine", "--width", "40", "-f", "svg", "-o", "-"]);
  both("generate", ["generate", "sphere", "--canvas-width", "64", "--canvas-height", "48", "-P", "risograph", "-o", O("out.png")]);
  both("generate/dry-run", ["generate", "plasma", "--dry-run", "-o", O("out.png")]);
  both("generate/emit-recipe", ["generate", "rings", "--canvas-width", "48", "--canvas-height", "32", "--emit-recipe", "-o", O("out.png")]);
  both("animate", ["animate", "plasma", "--frames", "3", "--canvas-width", "48", "--canvas-height", "36", "-o", O("out.gif")]);
  both("animate/apng-timings", ["animate", "noise", "--frames", "4", "--canvas-width", "32", "--canvas-height", "24", "--timings", I("blink.json"), "--anim-format", "apng", "-o", O("out.png")]);
  both("animate/frames-dir", ["animate", "noise", "--frames", "3", "--canvas-width", "32", "--canvas-height", "24", "--frames-dir", O("frames")]);
  both("animate/dry-run", ["animate", "sphere", "--frames", "4", "--dry-run", "-o", O("out.gif")]);
  both("animate/photo", ["animate", I("photo-small.png"), "--frames", "3", "--temporal", "boil", "-o", O("out.gif")]);
  both("compare", ["compare", I("photo-small.png"), "--algorithms", "atkinson,bayer4", "--tile-max-dim", "60", "-o", O("sheet.png"), "--out-dir", O("variants")]);
  both("compare/dry-run", ["compare", I("photo-small.png"), "--presets", "manga,gameboy", "--dry-run", "-o", O("sheet.png")]);
  both("batch", ["batch", I("photo-small.png"), I("seq-01.png"), "-d", O("out")]);
  both("batch/dry-run", ["batch", I("photo-small.png"), I("seq-01.png"), "-d", O("out"), "--dry-run"]);
  both("diff", ["diff", I("seq-01.png"), I("seq-02.png")]);
  both("diff/frames", ["diff", "--frames", I("loop.gif"), "--loop", "-o", O("changes.png")]);
  both("inspect", ["inspect", I("alpha-small.png")]);
  both("inspect/colors", ["inspect", I("photo-small.png"), "--colors", "3"]);
  both("preset/save", ["preset", "save", "brand-look", "-P", "manga", "--contrast", "0.2"], outPresets);
  both("preset/save-bad-name", ["preset", "save", "Bad Name!"], { ...outPresets, tags: ["error"] });
  both("preset/list", ["preset", "list"], envPresets);
  both("preset/list-all", ["preset", "list", "--source", "all"], envPresets);
  both("preset/show-local", ["preset", "show", "saved-look"], envPresets);
  both("preset/show-builtin", ["preset", "show", "woodcut"]);
  both("preset/apply-local", ["apply", I("photo-small.png"), "-P", "saved-look", "-o", O("out.png")], envPresets);
  both("preset/delete-missing", ["preset", "delete", "nope"], { ...outPresets, tags: ["error"] });
  both("preview/braille", ["preview", I("photo-small.png"), "-m", "braille", "--inline"]);
  both("preview/ascii-pattern", ["preview", "--pattern", "sphere", "-m", "ascii", "--inline"]);
  cli("preview/kitty", ["preview", I("photo-small.png"), "--inline"]);
  both("alias/anim", ["anim", "rings", "--frames", "2", "--canvas-width", "32", "--canvas-height", "24", "-o", O("out.gif")]);
  cli("alias/schema", ["schema"]);
  both("alias/view", ["view", I("photo-small.png"), "-m", "ascii", "--inline"]);
  both("stdin/input", ["apply", "-", "-P", "gameboy", "-o", O("out.png")], { stdin: "{in}/photo-small.png" });
  both("stdin/recipe", ["apply", I("photo-small.png"), "--recipe", "-", "-o", O("out.png")], { stdin: "{in}/recipe-manga.json" });
  cli("stdout/png", ["apply", I("photo-small.png"), "-P", "pico8", "-o", "-"], { binary: true });
  cli("stdout/gif", ["apply", I("photo-small.png"), "-P", "pico8", "-f", "gif", "-o", "-"], { binary: true });
  const errors2 = {
    "unknown-flag": ["apply", I("photo-small.png"), "--bogus"],
    "unknown-command": ["frobnicate"],
    "missing-argument": ["apply"],
    "bad-enum": ["apply", I("photo-small.png"), "-a", "nope", "-o", O("out.png")],
    "out-of-range": ["apply", I("photo-small.png"), "--strength", "9", "-o", O("out.png")],
    "unknown-preset": ["apply", I("photo-small.png"), "-P", "nope", "-o", O("out.png")],
    "unknown-palette": ["apply", I("photo-small.png"), "-p", "nope", "-o", O("out.png")],
    "bad-hex": ["apply", I("photo-small.png"), "--colors", "#12,#zzzzzz", "-o", O("out.png")],
    "one-color": ["apply", I("photo-small.png"), "--colors", "#ffffff", "-o", O("out.png")],
    "missing-input": ["apply", I("does-not-exist.png"), "-o", O("out.png")],
    "not-an-image": ["apply", I("brand.json"), "-o", O("out.png")],
    "bad-recipe": ["apply", I("photo-small.png"), "--recipe", I("brand.hex"), "-o", O("out.png")],
    "no-output": ["apply", I("photo-small.png")],
    "animate-no-output": ["animate", "plasma", "--frames", "2"],
  };
  for (const [label, argv] of Object.entries(errors2)) both("error/" + label, argv, { tags: ["error"] });
  return cases;
}
