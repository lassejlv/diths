# diths catalog

This is a snapshot of the catalogs built into the library. For the authoritative live list, call `await presets()`, `await palettes()`, `await algorithms()`, or `await generators()`; the TypeScript types `Preset`, `Palette`, `Algorithm`, and `Generator` are the same lists as string unions.

## Presets

Pass a preset as `{ preset: "<id>" }` or as a bare name: `dither(input, "manga")`. Any explicit option overrides the matching preset field. To see a preset's full resolved recipe, use `await recipe({ preset: "manga" })`. In `generate()`, the preset's auto-levels, contrast, and sharpen are skipped unless passed explicitly.

| id | Algorithm | Palette | Look |
| --- | --- | --- | --- |
| `mac-classic` | atkinson | mac-1bit | Crisp 1-bit on warm off-white CRT glass, edge sharpened |
| `editorial-print` | ostromoukhov | newsprint | Silky monochrome on archival newsprint |
| `film-stipple` | blue-noise | ink-cream | Artifact-free stipple in India ink and cream |
| `halftone-zine` | halftone | newsprint | Bold 45° clustered-dot halftone |
| `manga` | halftone | bw | Manga screentone: solid black outlines and shadows (`inkLines: 0.5`, `inkBelow: 0.22`), fine halftone mid-tones, clean white highlights (`paperAbove: 0.92`) |
| `risograph` | stucki | risograph-blue | Soy cobalt blue on cream stock |
| `risograph-red` | stucki | risograph-red | High-impact red on warm uncoated stock |
| `risograph-duo` | floyd-steinberg | risograph-duo | Cobalt and fluorescent pink two-drum overprint |
| `blueprint` | atkinson | blueprint | Cyanotype Prussian blue and chalk white |
| `woodcut` | diagonal-lines | vermilion-paper | Engraving lines in sumi ink, vermilion, and washi |
| `gameboy` | bayer4 | gameboy | 4-shade olive LCD, chunky 3 px pixels |
| `pico8` | bayer4 | pico8 | Vibrant 16-color fantasy console, chunky 3 px pixels |
| `crt-amber` | bayer8 | amber-crt | Warm amber terminal, chunky 2 px pixels |
| `phosphor` | horizontal-lines | phosphor-green | Green phosphor scanlines |
| `vapor-mesh` | bayer4 | cyber-magenta | Neon crosshatch for hero gradients and dark UIs |
| `lo-fi-photo` | floyd-steinberg | auto (8) | Adaptive 8-color palette extracted from the image |

## Palettes

Pass a palette as `{ palette: "<id>" }`. There are other ways to supply colors:
- `colors: ["#a", "#b", ...]` (or a comma-separated string) for exact hex colors
- `autoPalette: N` to extract N colors (2–64) from the image
- `palette: "grayN"` for any N from 2 to 64, e.g. `"gray3"` or `"gray12"`

Precedence is `colors`, then `autoPalette`, then `palette`.

| id | Colors | Category | Character |
| --- | --- | --- | --- |
| `bw` | 2 | monochrome | Pure black and white (the default) |
| `mac-1bit` | 2 | monochrome | Warm CRT off-white and charcoal |
| `gray4`, `gray8`, `grayN` | N | monochrome | Even grayscale ramps |
| `newsprint` | 2 | editorial | Charcoal ink on warm newsprint |
| `ink-cream` | 3 | editorial | Obsidian, warm midtone, cream |
| `blueprint` | 2 | editorial | Prussian blue and chalk |
| `sepia` | 4 | editorial | Espresso to parchment darkroom print |
| `cobalt-sand` | 3 | editorial | Midnight ink, electric cobalt, desert sand |
| `vermilion-paper` | 3 | editorial | Sumi black, vermilion, washi |
| `forest-mint` | 4 | editorial | Pine, moss, mint |
| `sunset-dusk` | 5 | editorial | Plum to apricot twilight |
| `risograph-blue` | 2 | print | Soy blue on cream |
| `risograph-red` | 2 | print | Vermilion on uncoated paper |
| `risograph-duo` | 4 | print | Cobalt, fluorescent pink, plum, paper |
| `cmyk` | 5 | print | Process C, M, Y, K, and paper |
| `amber-crt` | 4 | retro | Amber phosphor levels |
| `phosphor-green` | 4 | retro | P1 green phosphor levels |
| `gameboy` | 4 | retro | Original olive Game Boy LCD |
| `gameboy-pocket` | 4 | retro | Silver-gray Game Boy Pocket |
| `cga` | 4 | retro | Black, cyan, magenta, white |
| `c64` | 16 | retro | Commodore 64 (Pepto) |
| `pico8` | 16 | retro | PICO-8 fantasy console |
| `cyber-magenta` | 5 | modern | Midnight violet, hot magenta, cyan, ice |
| `nord` | 14 | theme | Nord design system |
| `gruvbox` | 12 | theme | Warm earthy Gruvbox |
| `catppuccin` | 12 | theme | Catppuccin Mocha pastels |
| `rgb332` | 256 | cube | 8-bit 3-3-2 RGB cube |
| `web216` | 216 | cube | Web-safe 6×6×6 cube |

Palette tips:
- Two colors make the strongest dithered texture. With more colors, the result moves toward posterized color and the dither texture becomes subtler.
- Order does not matter. diths matches every pixel to the nearest palette color in Oklab.
- For "brand color on paper", use a dark ink, a mid accent, and a light paper tone (3 colors). If there are only two, make sure their lightness differs enough.

## Algorithms

Pass an algorithm as `{ algorithm: "<id>" }`.

### Error diffusion

Error diffusion gives organic, detailed results. Serpentine scanning is on by default (`serpentine: false` turns it off). Each pixel's error passes to its neighbours, so a small change in the source can change the dots below and to the right of it (`temporally_stable: false` in `algorithms()`).

| id | Best for |
| --- | --- |
| `floyd-steinberg` | General photography, crisp detail, multi-color palettes (the default) |
| `atkinson` | 1-bit editorial and portraits, the Mac look; high contrast with airy highlights |
| `jarvis-judice-ninke` | Smooth photographic gradations |
| `stucki` | Sharp editorial and Risograph posters |
| `burkes` | Clean illustrations, fast renders |
| `sierra` | Natural photos with smooth shadows |
| `sierra-two-row` | Portraits and UI graphics |
| `sierra-lite` | Light vintage stipple, small icons |
| `ostromoukhov` | Gallery monochrome and duotone, the smoothest gradients |

### Ordered screens

Ordered screens give a regular, graphic texture and respond to `patternScale`. Each pixel's output depends only on that pixel, not on its neighbours (`temporally_stable: true` in `algorithms()`).

| id | Best for |
| --- | --- |
| `bayer2` | Chunky bold retro icons |
| `bayer4` | Game Boy and pixel art, web textures |
| `bayer8` | Smooth retro displays, CRT and cyberpunk |
| `bayer16` | Subtle ordered ramps and backgrounds |
| `halftone` | Newspaper, comic, zine, and pop-art prints |
| `clustered-dot` | Bold halftones at small sizes |
| `diagonal-lines` | Woodcut, currency engraving |
| `horizontal-lines` | CRT scanlines, broadcast looks |
| `vertical-lines` | Architectural posters, fluted glass |
| `crosshatch` | Pen and ink, sketches, bookplates |

### Stochastic

Stochastic algorithms are noise-based and grid-free. They respond to `seed`. `blue-noise`, `ign`, and `random` are per-pixel thresholds; `riemersma` is error diffusion along a curve.

| id | Best for |
| --- | --- |
| `blue-noise` | Filmic stipple, modern hero art; artifact-free |
| `ign` | Clean modern digital grain without tiling |
| `riemersma` | Painterly Hilbert-curve stipple with no directional bias |
| `random` | Gritty photocopy and punk zine textures |

### Baseline

| id | Best for |
| --- | --- |
| `threshold` | Hard posterize with no dithering: stencils, silkscreen, and A/B baselines |

## Generators

Generators are procedural sources for `generate(kind, options)`, with no input image. Shape them with:
- `canvasWidth` and `canvasHeight` (defaults 640×480)
- `angle` in degrees (default 135)
- `frequency` (default 1)
- `stops`: source colors as an array of hex strings or a comma-separated string, interpolated in Oklab, before the dither palette is applied

| id | Use for |
| --- | --- |
| `linear-gradient` | Hero backgrounds, banners, cards, tonal smoothness tests |
| `radial-gradient` | Spotlight backdrops, glowing orbs, covers |
| `mesh` | Modern SaaS/AI hero visuals, album art, abstract posters |
| `sphere` | A shaded 3D orb that shows off Atkinson, halftone, and Risograph looks |
| `waves` | Editorial dividers, kinetic posters, woodcut and scanline looks |
| `noise` | fBm clouds, paper and mist textures |
| `rings` | Hypnotic zine covers, optical posters |
| `plasma` | Retro demos, synthwave |
| `checkerboard` | Architectural graphics, retro UI tiles |
| `inflate` | A puffed-up, lit disc (a soft 3D button or badge); `depth`, `specular`, `rim`, `ambient`, `blend`, and `groundShadow` shape the surface |

`phase` (in [0, 1)) picks a different still of the same pattern, and `motionAmplitude` scales how far the pattern moves with it (0 is still, 2 is dramatic). `await generators()` has the exact `motion` text for each.

`stops` sets the colors of the source image. The dither palette (`palette`, `colors`, or the preset's palette) decides the final ink colors. To get the stops' hues in the output, pass the same hexes to `colors`, or use `autoPalette`.
