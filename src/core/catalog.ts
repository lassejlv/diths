// Catalogs, option types and defaults for the public API. Edit by hand; the tables in README.md and llms.txt mirror them.

import type { AlgorithmInfo, GeneratorInfo, PaletteInfo, PresetInfo } from "../types.ts";
import type { ResolvedRecipe } from "./types.ts";

/** The recipe every render starts from. */
export const DEFAULT_RECIPE: ResolvedRecipe = {
  "preset": null,
  "palette": {
    "mode": "builtin",
    "value": "bw"
  },
  "dither": {
    "algorithm": "floyd-steinberg",
    "color_space": "oklab",
    "strength": 1,
    "serpentine": true,
    "bias": 0,
    "noise": 0,
    "pattern_scale": 1,
    "pattern_offset": [
      0,
      0
    ],
    "seed": 42
  },
  "preprocess": {
    "width": null,
    "height": null,
    "max_dim": null,
    "scale": null,
    "fit": "contain",
    "pixel_size": 1,
    "brightness": 0,
    "contrast": 0,
    "gamma": 1,
    "saturation": 1,
    "sharpen": 0,
    "blur": 0,
    "auto_levels": false,
    "grayscale": false,
    "invert": false,
    "alpha_mode": "preserve",
    "background": {
      "r": 255,
      "g": 255,
      "b": 255
    }
  },
  "export": {
    "format": null,
    "svg_shape": "rect",
    "svg_skip_bg": false,
    "text_width": null,
    "view_cols": null,
    "view_rows": null,
    "optimize": false
  }
};

/** Built-in palettes with fixed colours, in lookup order. grayN, rgb332 and web216 are computed in palette/palette.ts. */
export const BUILTIN_PALETTES: readonly PaletteInfo[] = [
  {
    "id": "bw",
    "name": "1-Bit Black & White",
    "category": "monochrome",
    "description": "Pure crisp #000000 and #ffffff for classic 1-bit dithers",
    "tags": [
      "1-bit",
      "monochrome",
      "classic",
      "high-contrast"
    ],
    "colors": [
      "#000000",
      "#ffffff"
    ]
  },
  {
    "id": "mac-1bit",
    "name": "Macintosh 1-Bit",
    "category": "monochrome",
    "description": "Warm CRT off-white and deep charcoal inspired by the 1984 Macintosh",
    "tags": [
      "1-bit",
      "retro",
      "mac",
      "editorial"
    ],
    "colors": [
      "#141416",
      "#eef0e8"
    ]
  },
  {
    "id": "newsprint",
    "name": "Newsprint Ink",
    "category": "editorial",
    "description": "Warm archival newsprint stock with rich charcoal press ink",
    "tags": [
      "editorial",
      "print",
      "warm",
      "duotone"
    ],
    "colors": [
      "#1b1917",
      "#f3ece0"
    ]
  },
  {
    "id": "ink-cream",
    "name": "India Ink & Cream",
    "category": "editorial",
    "description": "Deep obsidian ink on soft museum cream with a warm midtone wash",
    "tags": [
      "editorial",
      "print",
      "tritone",
      "warm"
    ],
    "colors": [
      "#141210",
      "#7a7065",
      "#f7f1e3"
    ]
  },
  {
    "id": "risograph-blue",
    "name": "Risograph Federal Blue",
    "category": "print",
    "description": "Classic Risograph soy blue ink printed on warm cream paper",
    "tags": [
      "risograph",
      "print",
      "duotone",
      "editorial"
    ],
    "colors": [
      "#1d3b8b",
      "#f6f1e5"
    ]
  },
  {
    "id": "risograph-red",
    "name": "Risograph Bright Red",
    "category": "print",
    "description": "Vibrant Risograph vermilion-red ink on warm uncoated paper",
    "tags": [
      "risograph",
      "print",
      "duotone",
      "bold"
    ],
    "colors": [
      "#d93829",
      "#f7f2e7"
    ]
  },
  {
    "id": "risograph-duo",
    "name": "Risograph Blue & Fluo Pink",
    "category": "print",
    "description": "Two-drum Risograph overprint: cobalt blue, fluorescent pink, deep plum, paper",
    "tags": [
      "risograph",
      "print",
      "editorial",
      "vivid"
    ],
    "colors": [
      "#1a1b41",
      "#2649b2",
      "#ff4f8b",
      "#f7f2e7"
    ]
  },
  {
    "id": "blueprint",
    "name": "Cyanotype Blueprint",
    "category": "editorial",
    "description": "Architectural Prussian blue cyanotype with crisp chalk white",
    "tags": [
      "duotone",
      "technical",
      "blue",
      "editorial"
    ],
    "colors": [
      "#0b2c5f",
      "#f2f7fc"
    ]
  },
  {
    "id": "sepia",
    "name": "Archival Sepia",
    "category": "editorial",
    "description": "4-tone darkroom sepia print from espresso shadow to parchment",
    "tags": [
      "vintage",
      "photo",
      "warm",
      "editorial"
    ],
    "colors": [
      "#231710",
      "#62432f",
      "#ad8a68",
      "#f4ead8"
    ]
  },
  {
    "id": "amber-crt",
    "name": "Amber Monochrome CRT",
    "category": "retro",
    "description": "4-level warm P3 amber phosphor terminal glow",
    "tags": [
      "crt",
      "terminal",
      "retro",
      "dark"
    ],
    "colors": [
      "#120b03",
      "#5c3304",
      "#c97a08",
      "#ffbe3b"
    ]
  },
  {
    "id": "phosphor-green",
    "name": "Green Phosphor CRT",
    "category": "retro",
    "description": "4-level P1 green phosphor oscilloscope/terminal screen",
    "tags": [
      "crt",
      "terminal",
      "retro",
      "dark"
    ],
    "colors": [
      "#051408",
      "#134d21",
      "#2fa34b",
      "#8bff9c"
    ]
  },
  {
    "id": "gameboy",
    "name": "Game Boy DMG",
    "category": "retro",
    "description": "Authentic 4-shade olive-green original Game Boy LCD",
    "tags": [
      "handheld",
      "retro",
      "pixel-art",
      "4-color"
    ],
    "colors": [
      "#0f380f",
      "#306230",
      "#8bac0f",
      "#9bbc0f"
    ]
  },
  {
    "id": "gameboy-pocket",
    "name": "Game Boy Pocket",
    "category": "retro",
    "description": "Crisp silver-gray 4-shade Game Boy Pocket monochrome screen",
    "tags": [
      "handheld",
      "retro",
      "pixel-art",
      "4-color"
    ],
    "colors": [
      "#1c1e1b",
      "#575b54",
      "#9ca397",
      "#d8dfd1"
    ]
  },
  {
    "id": "cobalt-sand",
    "name": "Cobalt & Sand",
    "category": "editorial",
    "description": "High-fashion midnight ink, electric cobalt, and warm desert sand",
    "tags": [
      "editorial",
      "tritone",
      "modern",
      "web"
    ],
    "colors": [
      "#0f172a",
      "#2563eb",
      "#f5efe6"
    ]
  },
  {
    "id": "vermilion-paper",
    "name": "Vermilion & Sumi",
    "category": "editorial",
    "description": "Japanese woodblock palette: sumi black, vermilion seal red, washi paper",
    "tags": [
      "editorial",
      "print",
      "tritone",
      "bold"
    ],
    "colors": [
      "#161618",
      "#e03e2d",
      "#f4efe6"
    ]
  },
  {
    "id": "forest-mint",
    "name": "Botanical Forest & Mint",
    "category": "editorial",
    "description": "Deep pine shadow, moss midtone, fresh mint highlight",
    "tags": [
      "nature",
      "editorial",
      "green",
      "modern"
    ],
    "colors": [
      "#0c221a",
      "#245d44",
      "#7bc49b",
      "#ebf7ee"
    ]
  },
  {
    "id": "sunset-dusk",
    "name": "Sunset Dusk",
    "category": "editorial",
    "description": "Warm atmospheric twilight gradient from plum to apricot gold",
    "tags": [
      "warm",
      "gradient",
      "moody",
      "artistic"
    ],
    "colors": [
      "#1a102b",
      "#5e2450",
      "#c94c4c",
      "#f29e52",
      "#fce5b2"
    ]
  },
  {
    "id": "cyber-magenta",
    "name": "Cyber Magenta",
    "category": "modern",
    "description": "Deep midnight violet, hot magenta, electric cyan, ice highlight",
    "tags": [
      "neon",
      "synth",
      "dark",
      "vibrant"
    ],
    "colors": [
      "#0d071e",
      "#5a189a",
      "#ff2e97",
      "#3bf4fb",
      "#f8fafc"
    ]
  },
  {
    "id": "cga",
    "name": "IBM CGA Mode 4",
    "category": "retro",
    "description": "Iconic 4-color IBM CGA black, cyan, magenta, white",
    "tags": [
      "retro",
      "pc",
      "4-color",
      "vivid"
    ],
    "colors": [
      "#000000",
      "#55ffff",
      "#ff55ff",
      "#ffffff"
    ]
  },
  {
    "id": "c64",
    "name": "Commodore 64",
    "category": "retro",
    "description": "Classic 16-color Commodore 64 Pepto palette",
    "tags": [
      "retro",
      "pixel-art",
      "16-color"
    ],
    "colors": [
      "#000000",
      "#ffffff",
      "#813338",
      "#75cec8",
      "#8e3c97",
      "#56ac4d",
      "#2e2c9b",
      "#edf171",
      "#8e5029",
      "#553800",
      "#c46c71",
      "#4a4a4a",
      "#7b7b7b",
      "#a9ff9f",
      "#706deb",
      "#b2b2b2"
    ]
  },
  {
    "id": "pico8",
    "name": "PICO-8",
    "category": "retro",
    "description": "Beloved 16-color PICO-8 fantasy console palette",
    "tags": [
      "retro",
      "pixel-art",
      "16-color",
      "vibrant"
    ],
    "colors": [
      "#000000",
      "#1d2b53",
      "#7e2553",
      "#008751",
      "#ab5236",
      "#5f574f",
      "#c2c3c7",
      "#fff1e8",
      "#ff004d",
      "#ffa300",
      "#ffec27",
      "#00e436",
      "#29adff",
      "#83769c",
      "#ff77a8",
      "#ffccaa"
    ]
  },
  {
    "id": "nord",
    "name": "Nord",
    "category": "theme",
    "description": "Arctic cool-toned 12-color Nord design system palette",
    "tags": [
      "theme",
      "cool",
      "modern",
      "ui"
    ],
    "colors": [
      "#2e3440",
      "#3b4252",
      "#4c566a",
      "#d8dee9",
      "#eceff4",
      "#8fbcbb",
      "#88c0d0",
      "#81a1c1",
      "#5e81ac",
      "#bf616a",
      "#d08770",
      "#ebcb8b",
      "#a3be8c",
      "#b48ead"
    ]
  },
  {
    "id": "gruvbox",
    "name": "Gruvbox Warm",
    "category": "theme",
    "description": "Retro earthy warm Gruvbox palette with ochre, terracotta, and sage",
    "tags": [
      "theme",
      "warm",
      "retro",
      "editorial"
    ],
    "colors": [
      "#1d2021",
      "#3c3836",
      "#665c54",
      "#bdae93",
      "#fbf1c7",
      "#cc241d",
      "#d65d0e",
      "#d79921",
      "#98971a",
      "#689d6a",
      "#458588",
      "#b16286"
    ]
  },
  {
    "id": "catppuccin",
    "name": "Catppuccin Mocha",
    "category": "theme",
    "description": "Soft pastel-on-espresso Catppuccin Mocha palette",
    "tags": [
      "theme",
      "pastel",
      "modern",
      "dark"
    ],
    "colors": [
      "#11111b",
      "#1e1e2e",
      "#45475a",
      "#bac2de",
      "#cdd6f4",
      "#f38ba8",
      "#fab387",
      "#f9e2af",
      "#a6e3a1",
      "#89dceb",
      "#89b4fa",
      "#cba6f7"
    ]
  },
  {
    "id": "cmyk",
    "name": "CMYK Process Print",
    "category": "print",
    "description": "Process printing inks: cyan, magenta, yellow, key black, and paper white",
    "tags": [
      "print",
      "halftone",
      "bold",
      "graphic"
    ],
    "colors": [
      "#111111",
      "#00aeef",
      "#ec008c",
      "#fff200",
      "#fafafa"
    ]
  }
];

/** `palettes()`: the built-ins plus the computed palettes, with their colors. */
export const PALETTE_CATALOG: readonly PaletteInfo[] = [...BUILTIN_PALETTES, 
  {
    "id": "gray4",
    "name": "Grayscale 4",
    "category": "monochrome",
    "description": "4-tone evenly spaced grayscale ramp (any grayN for N=2..64 works)",
    "tags": [
      "monochrome",
      "ramp",
      "print"
    ],
    "colors": [
      "#000000",
      "#555555",
      "#aaaaaa",
      "#ffffff"
    ]
  },
  {
    "id": "gray8",
    "name": "Grayscale 8",
    "category": "monochrome",
    "description": "8-tone monochrome grayscale ramp",
    "tags": [
      "monochrome",
      "ramp",
      "photo"
    ],
    "colors": [
      "#000000",
      "#242424",
      "#494949",
      "#6d6d6d",
      "#929292",
      "#b6b6b6",
      "#dbdbdb",
      "#ffffff"
    ]
  },
  {
    "id": "rgb332",
    "name": "RGB 3-3-2",
    "category": "cube",
    "description": "Classic 256-color 8-bit 3-3-2 RGB color cube",
    "tags": [
      "retro",
      "full-color",
      "cube"
    ],
    "colors": [
      "#000000",
      "...254 more...",
      "#ffffff"
    ]
  },
  {
    "id": "web216",
    "name": "Web-Safe 216",
    "category": "cube",
    "description": "Classic 6x6x6 web-safe color cube",
    "tags": [
      "retro",
      "web",
      "cube"
    ],
    "colors": [
      "#000000",
      "...214 more...",
      "#ffffff"
    ]
  }
];

/** Built-in presets with their full recipes. */
export const PRESETS: readonly (PresetInfo & { source: string })[] = [
  {
    "id": "blueprint",
    "name": "Architectural Blueprint",
    "description": "Sharp Atkinson cyanotype blueprint in Prussian blue and chalk white",
    "tags": [
      "technical",
      "duotone",
      "editorial",
      "blue"
    ],
    "source": "builtin",
    "algorithm": "atkinson",
    "recipe": {
      "preset": "blueprint",
      "palette": {
        "mode": "builtin",
        "value": "blueprint"
      },
      "dither": {
        "algorithm": "atkinson",
        "color_space": "oklab",
        "strength": 1,
        "serpentine": false,
        "bias": 0,
        "noise": 0,
        "pattern_scale": 1,
        "pattern_offset": [
          0,
          0
        ],
        "seed": 42
      },
      "preprocess": {
        "width": null,
        "height": null,
        "max_dim": null,
        "scale": null,
        "fit": "contain",
        "pixel_size": 1,
        "brightness": 0,
        "contrast": 0.1,
        "gamma": 1,
        "saturation": 1,
        "sharpen": 0.7,
        "blur": 0,
        "auto_levels": true,
        "grayscale": true,
        "invert": false,
        "alpha_mode": "preserve",
        "background": {
          "r": 255,
          "g": 255,
          "b": 255
        }
      },
      "export": {
        "format": null,
        "svg_shape": "rect",
        "svg_skip_bg": false,
        "text_width": null,
        "view_cols": null,
        "view_rows": null,
        "optimize": false
      }
    }
  },
  {
    "id": "crt-amber",
    "name": "Amber Phosphor CRT",
    "description": "Warm P3 amber terminal monitor with 8x8 Bayer screen and chunky pixels",
    "tags": [
      "crt",
      "retro",
      "dark",
      "terminal"
    ],
    "source": "builtin",
    "algorithm": "bayer8",
    "recipe": {
      "preset": "crt-amber",
      "palette": {
        "mode": "builtin",
        "value": "amber-crt"
      },
      "dither": {
        "algorithm": "bayer8",
        "color_space": "oklab",
        "strength": 1,
        "serpentine": false,
        "bias": 0,
        "noise": 0,
        "pattern_scale": 1,
        "pattern_offset": [
          0,
          0
        ],
        "seed": 42
      },
      "preprocess": {
        "width": null,
        "height": null,
        "max_dim": null,
        "scale": null,
        "fit": "contain",
        "pixel_size": 2,
        "brightness": 0,
        "contrast": 0.1,
        "gamma": 1,
        "saturation": 1,
        "sharpen": 0.2,
        "blur": 0,
        "auto_levels": true,
        "grayscale": true,
        "invert": false,
        "alpha_mode": "preserve",
        "background": {
          "r": 255,
          "g": 255,
          "b": 255
        }
      },
      "export": {
        "format": null,
        "svg_shape": "rect",
        "svg_skip_bg": false,
        "text_width": null,
        "view_cols": null,
        "view_rows": null,
        "optimize": false
      }
    }
  },
  {
    "id": "editorial-print",
    "name": "Editorial Gallery Print",
    "description": "Silky Ostromoukhov variable-coefficient diffusion on warm archival newsprint",
    "tags": [
      "editorial",
      "print",
      "monochrome",
      "refined"
    ],
    "source": "builtin",
    "algorithm": "ostromoukhov",
    "recipe": {
      "preset": "editorial-print",
      "palette": {
        "mode": "builtin",
        "value": "newsprint"
      },
      "dither": {
        "algorithm": "ostromoukhov",
        "color_space": "oklab",
        "strength": 1,
        "serpentine": true,
        "bias": 0,
        "noise": 0,
        "pattern_scale": 1,
        "pattern_offset": [
          0,
          0
        ],
        "seed": 42
      },
      "preprocess": {
        "width": null,
        "height": null,
        "max_dim": null,
        "scale": null,
        "fit": "contain",
        "pixel_size": 1,
        "brightness": 0,
        "contrast": 0.06,
        "gamma": 1,
        "saturation": 1,
        "sharpen": 0.25,
        "blur": 0,
        "auto_levels": true,
        "grayscale": true,
        "invert": false,
        "alpha_mode": "preserve",
        "background": {
          "r": 255,
          "g": 255,
          "b": 255
        }
      },
      "export": {
        "format": null,
        "svg_shape": "rect",
        "svg_skip_bg": false,
        "text_width": null,
        "view_cols": null,
        "view_rows": null,
        "optimize": false
      }
    }
  },
  {
    "id": "film-stipple",
    "name": "Filmic Blue-Noise Stipple",
    "description": "Artifact-free 64x64 Void-and-Cluster blue noise in India ink and cream",
    "tags": [
      "stipple",
      "modern",
      "editorial",
      "organic"
    ],
    "source": "builtin",
    "algorithm": "blue-noise",
    "recipe": {
      "preset": "film-stipple",
      "palette": {
        "mode": "builtin",
        "value": "ink-cream"
      },
      "dither": {
        "algorithm": "blue-noise",
        "color_space": "oklab",
        "strength": 1,
        "serpentine": false,
        "bias": 0,
        "noise": 0,
        "pattern_scale": 1,
        "pattern_offset": [
          0,
          0
        ],
        "seed": 42
      },
      "preprocess": {
        "width": null,
        "height": null,
        "max_dim": null,
        "scale": null,
        "fit": "contain",
        "pixel_size": 1,
        "brightness": 0,
        "contrast": 0.08,
        "gamma": 1,
        "saturation": 1,
        "sharpen": 0.2,
        "blur": 0,
        "auto_levels": true,
        "grayscale": true,
        "invert": false,
        "alpha_mode": "preserve",
        "background": {
          "r": 255,
          "g": 255,
          "b": 255
        }
      },
      "export": {
        "format": null,
        "svg_shape": "rect",
        "svg_skip_bg": false,
        "text_width": null,
        "view_cols": null,
        "view_rows": null,
        "optimize": false
      }
    }
  },
  {
    "id": "gameboy",
    "name": "Game Boy DMG",
    "description": "Authentic 4-shade olive LCD with Bayer 4x4 crosshatch and chunky 3px pixels",
    "tags": [
      "retro",
      "handheld",
      "pixel-art",
      "4-color"
    ],
    "source": "builtin",
    "algorithm": "bayer4",
    "recipe": {
      "preset": "gameboy",
      "palette": {
        "mode": "builtin",
        "value": "gameboy"
      },
      "dither": {
        "algorithm": "bayer4",
        "color_space": "oklab",
        "strength": 1,
        "serpentine": false,
        "bias": 0,
        "noise": 0,
        "pattern_scale": 1,
        "pattern_offset": [
          0,
          0
        ],
        "seed": 42
      },
      "preprocess": {
        "width": null,
        "height": null,
        "max_dim": null,
        "scale": null,
        "fit": "contain",
        "pixel_size": 3,
        "brightness": 0,
        "contrast": 0.12,
        "gamma": 1,
        "saturation": 1,
        "sharpen": 0.25,
        "blur": 0,
        "auto_levels": true,
        "grayscale": true,
        "invert": false,
        "alpha_mode": "preserve",
        "background": {
          "r": 255,
          "g": 255,
          "b": 255
        }
      },
      "export": {
        "format": null,
        "svg_shape": "rect",
        "svg_skip_bg": false,
        "text_width": null,
        "view_cols": null,
        "view_rows": null,
        "optimize": false
      }
    }
  },
  {
    "id": "halftone-zine",
    "name": "Halftone Punk Zine",
    "description": "Bold 45-degree clustered-dot halftone screen on high-contrast newsprint",
    "tags": [
      "halftone",
      "print",
      "zine",
      "bold"
    ],
    "source": "builtin",
    "algorithm": "halftone",
    "recipe": {
      "preset": "halftone-zine",
      "palette": {
        "mode": "builtin",
        "value": "newsprint"
      },
      "dither": {
        "algorithm": "halftone",
        "color_space": "oklab",
        "strength": 1.05,
        "serpentine": false,
        "bias": 0,
        "noise": 0,
        "pattern_scale": 1,
        "pattern_offset": [
          0,
          0
        ],
        "seed": 42
      },
      "preprocess": {
        "width": null,
        "height": null,
        "max_dim": null,
        "scale": null,
        "fit": "contain",
        "pixel_size": 1,
        "brightness": 0,
        "contrast": 0.18,
        "gamma": 1,
        "saturation": 1,
        "sharpen": 0.4,
        "blur": 0,
        "auto_levels": true,
        "grayscale": true,
        "invert": false,
        "alpha_mode": "preserve",
        "background": {
          "r": 255,
          "g": 255,
          "b": 255
        }
      },
      "export": {
        "format": null,
        "svg_shape": "rect",
        "svg_skip_bg": false,
        "text_width": null,
        "view_cols": null,
        "view_rows": null,
        "optimize": false
      }
    }
  },
  {
    "id": "lo-fi-photo",
    "name": "Lo-Fi Adaptive Photo",
    "description": "Automatically extracts 8 perceptual colors from the image and dithers cleanly",
    "tags": [
      "photo",
      "adaptive",
      "color",
      "web"
    ],
    "source": "builtin",
    "algorithm": "floyd-steinberg",
    "recipe": {
      "preset": "lo-fi-photo",
      "palette": {
        "mode": "adaptive",
        "value": 8
      },
      "dither": {
        "algorithm": "floyd-steinberg",
        "color_space": "oklab",
        "strength": 0.95,
        "serpentine": true,
        "bias": 0,
        "noise": 0,
        "pattern_scale": 1,
        "pattern_offset": [
          0,
          0
        ],
        "seed": 42
      },
      "preprocess": {
        "width": null,
        "height": null,
        "max_dim": null,
        "scale": null,
        "fit": "contain",
        "pixel_size": 2,
        "brightness": 0,
        "contrast": 0.05,
        "gamma": 1,
        "saturation": 1,
        "sharpen": 0.2,
        "blur": 0,
        "auto_levels": false,
        "grayscale": false,
        "invert": false,
        "alpha_mode": "preserve",
        "background": {
          "r": 255,
          "g": 255,
          "b": 255
        }
      },
      "export": {
        "format": null,
        "svg_shape": "rect",
        "svg_skip_bg": false,
        "text_width": null,
        "view_cols": null,
        "view_rows": null,
        "optimize": false
      }
    }
  },
  {
    "id": "mac-classic",
    "name": "1984 Macintosh Classic",
    "description": "Crisp Atkinson 1-bit dither on warm off-white CRT glass with edge sharpening",
    "tags": [
      "1-bit",
      "retro",
      "editorial",
      "mac"
    ],
    "source": "builtin",
    "algorithm": "atkinson",
    "recipe": {
      "preset": "mac-classic",
      "palette": {
        "mode": "builtin",
        "value": "mac-1bit"
      },
      "dither": {
        "algorithm": "atkinson",
        "color_space": "oklab",
        "strength": 1,
        "serpentine": false,
        "bias": 0,
        "noise": 0,
        "pattern_scale": 1,
        "pattern_offset": [
          0,
          0
        ],
        "seed": 42
      },
      "preprocess": {
        "width": null,
        "height": null,
        "max_dim": null,
        "scale": null,
        "fit": "contain",
        "pixel_size": 1,
        "brightness": 0,
        "contrast": 0.08,
        "gamma": 1,
        "saturation": 1,
        "sharpen": 0.6,
        "blur": 0,
        "auto_levels": true,
        "grayscale": true,
        "invert": false,
        "alpha_mode": "preserve",
        "background": {
          "r": 255,
          "g": 255,
          "b": 255
        }
      },
      "export": {
        "format": null,
        "svg_shape": "rect",
        "svg_skip_bg": false,
        "text_width": null,
        "view_cols": null,
        "view_rows": null,
        "optimize": false
      }
    }
  },
  {
    "id": "manga",
    "name": "Manga Screentone",
    "description": "Solid black ink outlines and shadows over a fine halftone screentone, with clean white highlights",
    "tags": [
      "manga",
      "comic",
      "halftone",
      "ink",
      "print",
      "bold"
    ],
    "source": "builtin",
    "algorithm": "halftone",
    "recipe": {
      "preset": "manga",
      "palette": {
        "mode": "builtin",
        "value": "bw"
      },
      "dither": {
        "algorithm": "halftone",
        "color_space": "oklab",
        "strength": 1,
        "serpentine": false,
        "bias": 0,
        "noise": 0,
        "pattern_scale": 1,
        "pattern_offset": [
          0,
          0
        ],
        "seed": 42,
        "ink_below": 0.22,
        "paper_above": 0.92,
        "ink_lines": 0.5
      },
      "preprocess": {
        "width": null,
        "height": null,
        "max_dim": null,
        "scale": null,
        "fit": "contain",
        "pixel_size": 1,
        "brightness": 0,
        "contrast": 0.15,
        "gamma": 1,
        "saturation": 1,
        "sharpen": 0.4,
        "blur": 0,
        "auto_levels": false,
        "grayscale": true,
        "invert": false,
        "alpha_mode": "preserve",
        "background": {
          "r": 255,
          "g": 255,
          "b": 255
        }
      },
      "export": {
        "format": null,
        "svg_shape": "rect",
        "svg_skip_bg": false,
        "text_width": null,
        "view_cols": null,
        "view_rows": null,
        "optimize": false
      }
    }
  },
  {
    "id": "phosphor",
    "name": "Green Phosphor Terminal",
    "description": "Horizontal scanline etching in glowing P1 green phosphor",
    "tags": [
      "crt",
      "retro",
      "dark",
      "scanlines"
    ],
    "source": "builtin",
    "algorithm": "horizontal-lines",
    "recipe": {
      "preset": "phosphor",
      "palette": {
        "mode": "builtin",
        "value": "phosphor-green"
      },
      "dither": {
        "algorithm": "horizontal-lines",
        "color_space": "oklab",
        "strength": 1,
        "serpentine": false,
        "bias": 0,
        "noise": 0,
        "pattern_scale": 1,
        "pattern_offset": [
          0,
          0
        ],
        "seed": 42
      },
      "preprocess": {
        "width": null,
        "height": null,
        "max_dim": null,
        "scale": null,
        "fit": "contain",
        "pixel_size": 2,
        "brightness": 0,
        "contrast": 0.12,
        "gamma": 1,
        "saturation": 1,
        "sharpen": 0.2,
        "blur": 0,
        "auto_levels": true,
        "grayscale": true,
        "invert": false,
        "alpha_mode": "preserve",
        "background": {
          "r": 255,
          "g": 255,
          "b": 255
        }
      },
      "export": {
        "format": null,
        "svg_shape": "rect",
        "svg_skip_bg": false,
        "text_width": null,
        "view_cols": null,
        "view_rows": null,
        "optimize": false
      }
    }
  },
  {
    "id": "pico8",
    "name": "PICO-8 Fantasy Console",
    "description": "Vibrant 16-color PICO-8 pixel art with Bayer 4x4 dithering",
    "tags": [
      "retro",
      "pixel-art",
      "16-color",
      "vibrant"
    ],
    "source": "builtin",
    "algorithm": "bayer4",
    "recipe": {
      "preset": "pico8",
      "palette": {
        "mode": "builtin",
        "value": "pico8"
      },
      "dither": {
        "algorithm": "bayer4",
        "color_space": "oklab",
        "strength": 0.95,
        "serpentine": false,
        "bias": 0,
        "noise": 0,
        "pattern_scale": 1,
        "pattern_offset": [
          0,
          0
        ],
        "seed": 42
      },
      "preprocess": {
        "width": null,
        "height": null,
        "max_dim": null,
        "scale": null,
        "fit": "contain",
        "pixel_size": 3,
        "brightness": 0,
        "contrast": 0.08,
        "gamma": 1,
        "saturation": 1,
        "sharpen": 0.2,
        "blur": 0,
        "auto_levels": false,
        "grayscale": false,
        "invert": false,
        "alpha_mode": "preserve",
        "background": {
          "r": 255,
          "g": 255,
          "b": 255
        }
      },
      "export": {
        "format": null,
        "svg_shape": "rect",
        "svg_skip_bg": false,
        "text_width": null,
        "view_cols": null,
        "view_rows": null,
        "optimize": false
      }
    }
  },
  {
    "id": "risograph",
    "name": "Risograph Federal Blue",
    "description": "Crisp Stucki error diffusion in soy cobalt blue on warm cream paper stock",
    "tags": [
      "risograph",
      "print",
      "duotone",
      "poster"
    ],
    "source": "builtin",
    "algorithm": "stucki",
    "recipe": {
      "preset": "risograph",
      "palette": {
        "mode": "builtin",
        "value": "risograph-blue"
      },
      "dither": {
        "algorithm": "stucki",
        "color_space": "oklab",
        "strength": 1,
        "serpentine": true,
        "bias": 0,
        "noise": 0,
        "pattern_scale": 1,
        "pattern_offset": [
          0,
          0
        ],
        "seed": 42
      },
      "preprocess": {
        "width": null,
        "height": null,
        "max_dim": null,
        "scale": null,
        "fit": "contain",
        "pixel_size": 1,
        "brightness": 0,
        "contrast": 0.1,
        "gamma": 1,
        "saturation": 1,
        "sharpen": 0.35,
        "blur": 0,
        "auto_levels": true,
        "grayscale": true,
        "invert": false,
        "alpha_mode": "preserve",
        "background": {
          "r": 255,
          "g": 255,
          "b": 255
        }
      },
      "export": {
        "format": null,
        "svg_shape": "rect",
        "svg_skip_bg": false,
        "text_width": null,
        "view_cols": null,
        "view_rows": null,
        "optimize": false
      }
    }
  },
  {
    "id": "risograph-duo",
    "name": "Risograph Two-Drum Overprint",
    "description": "Cobalt blue and fluorescent pink two-color Risograph zine look",
    "tags": [
      "risograph",
      "print",
      "vivid",
      "poster"
    ],
    "source": "builtin",
    "algorithm": "floyd-steinberg",
    "recipe": {
      "preset": "risograph-duo",
      "palette": {
        "mode": "builtin",
        "value": "risograph-duo"
      },
      "dither": {
        "algorithm": "floyd-steinberg",
        "color_space": "oklab",
        "strength": 1,
        "serpentine": true,
        "bias": 0,
        "noise": 0,
        "pattern_scale": 1,
        "pattern_offset": [
          0,
          0
        ],
        "seed": 42
      },
      "preprocess": {
        "width": null,
        "height": null,
        "max_dim": null,
        "scale": null,
        "fit": "contain",
        "pixel_size": 2,
        "brightness": 0,
        "contrast": 0.1,
        "gamma": 1,
        "saturation": 1,
        "sharpen": 0.3,
        "blur": 0,
        "auto_levels": true,
        "grayscale": false,
        "invert": false,
        "alpha_mode": "preserve",
        "background": {
          "r": 255,
          "g": 255,
          "b": 255
        }
      },
      "export": {
        "format": null,
        "svg_shape": "rect",
        "svg_skip_bg": false,
        "text_width": null,
        "view_cols": null,
        "view_rows": null,
        "optimize": false
      }
    }
  },
  {
    "id": "risograph-red",
    "name": "Risograph Vermilion",
    "description": "High-impact red Risograph print with Stucki grain on warm uncoated stock",
    "tags": [
      "risograph",
      "print",
      "duotone",
      "bold"
    ],
    "source": "builtin",
    "algorithm": "stucki",
    "recipe": {
      "preset": "risograph-red",
      "palette": {
        "mode": "builtin",
        "value": "risograph-red"
      },
      "dither": {
        "algorithm": "stucki",
        "color_space": "oklab",
        "strength": 1,
        "serpentine": true,
        "bias": 0,
        "noise": 0,
        "pattern_scale": 1,
        "pattern_offset": [
          0,
          0
        ],
        "seed": 42
      },
      "preprocess": {
        "width": null,
        "height": null,
        "max_dim": null,
        "scale": null,
        "fit": "contain",
        "pixel_size": 1,
        "brightness": 0,
        "contrast": 0.12,
        "gamma": 1,
        "saturation": 1,
        "sharpen": 0.4,
        "blur": 0,
        "auto_levels": true,
        "grayscale": true,
        "invert": false,
        "alpha_mode": "preserve",
        "background": {
          "r": 255,
          "g": 255,
          "b": 255
        }
      },
      "export": {
        "format": null,
        "svg_shape": "rect",
        "svg_skip_bg": false,
        "text_width": null,
        "view_cols": null,
        "view_rows": null,
        "optimize": false
      }
    }
  },
  {
    "id": "vapor-mesh",
    "name": "Vaporwave Synth Mesh",
    "description": "Neon cyber-magenta Bayer 4x4 crosshatch built for hero gradients and dark UIs",
    "tags": [
      "neon",
      "web",
      "dark",
      "gradient"
    ],
    "source": "builtin",
    "algorithm": "bayer4",
    "recipe": {
      "preset": "vapor-mesh",
      "palette": {
        "mode": "builtin",
        "value": "cyber-magenta"
      },
      "dither": {
        "algorithm": "bayer4",
        "color_space": "oklab",
        "strength": 1,
        "serpentine": false,
        "bias": 0,
        "noise": 0,
        "pattern_scale": 1,
        "pattern_offset": [
          0,
          0
        ],
        "seed": 42
      },
      "preprocess": {
        "width": null,
        "height": null,
        "max_dim": null,
        "scale": null,
        "fit": "contain",
        "pixel_size": 2,
        "brightness": 0,
        "contrast": 0.08,
        "gamma": 1,
        "saturation": 1,
        "sharpen": 0,
        "blur": 0,
        "auto_levels": false,
        "grayscale": false,
        "invert": false,
        "alpha_mode": "preserve",
        "background": {
          "r": 255,
          "g": 255,
          "b": 255
        }
      },
      "export": {
        "format": null,
        "svg_shape": "rect",
        "svg_skip_bg": false,
        "text_width": null,
        "view_cols": null,
        "view_rows": null,
        "optimize": false
      }
    }
  },
  {
    "id": "woodcut",
    "name": "Woodcut Engraving",
    "description": "Diagonal engraving lines in Japanese sumi ink, vermilion, and washi paper",
    "tags": [
      "engraving",
      "print",
      "artistic",
      "lines"
    ],
    "source": "builtin",
    "algorithm": "diagonal-lines",
    "recipe": {
      "preset": "woodcut",
      "palette": {
        "mode": "builtin",
        "value": "vermilion-paper"
      },
      "dither": {
        "algorithm": "diagonal-lines",
        "color_space": "oklab",
        "strength": 1,
        "serpentine": false,
        "bias": 0,
        "noise": 0,
        "pattern_scale": 1,
        "pattern_offset": [
          0,
          0
        ],
        "seed": 42
      },
      "preprocess": {
        "width": null,
        "height": null,
        "max_dim": null,
        "scale": null,
        "fit": "contain",
        "pixel_size": 1,
        "brightness": 0,
        "contrast": 0.14,
        "gamma": 1,
        "saturation": 1,
        "sharpen": 0.4,
        "blur": 0,
        "auto_levels": true,
        "grayscale": false,
        "invert": false,
        "alpha_mode": "preserve",
        "background": {
          "r": 255,
          "g": 255,
          "b": 255
        }
      },
      "export": {
        "format": null,
        "svg_shape": "rect",
        "svg_skip_bg": false,
        "text_width": null,
        "view_cols": null,
        "view_rows": null,
        "optimize": false
      }
    }
  }
];

/** Dither algorithms. */
export const ALGORITHMS: readonly AlgorithmInfo[] = [
  {
    "id": "floyd-steinberg",
    "name": "Floyd-Steinberg",
    "category": "error-diffusion",
    "description": "Classic 4-neighbor error diffusion (7/3/5/1)",
    "best_for": "General-purpose photography, crisp detail, multi-color palettes",
    "supports_serpentine": true,
    "supports_seed": false,
    "temporally_stable": false
  },
  {
    "id": "atkinson",
    "name": "Atkinson",
    "category": "error-diffusion",
    "description": "Bill Atkinson's MacPaint kernel diffusing 6/8 of error for airy highlights",
    "best_for": "1-bit editorial art, portraits, classic Macintosh look, high contrast",
    "supports_serpentine": true,
    "supports_seed": false,
    "temporally_stable": false
  },
  {
    "id": "jarvis-judice-ninke",
    "name": "Jarvis-Judice-Ninke",
    "category": "error-diffusion",
    "description": "Wide 12-neighbor diffusion across 3 rows",
    "best_for": "Smooth photographic gradations and rich tonal transitions",
    "supports_serpentine": true,
    "supports_seed": false,
    "temporally_stable": false
  },
  {
    "id": "stucki",
    "name": "Stucki",
    "category": "error-diffusion",
    "description": "Crisp, high-acuity 12-neighbor variant of JJN",
    "best_for": "Sharp architectural/editorial prints and Risograph posters",
    "supports_serpentine": true,
    "supports_seed": false,
    "temporally_stable": false
  },
  {
    "id": "burkes",
    "name": "Burkes",
    "category": "error-diffusion",
    "description": "Fast 2-row 7-neighbor diffusion with clean diagonals",
    "best_for": "Clean illustrations and fast batch processing",
    "supports_serpentine": true,
    "supports_seed": false,
    "temporally_stable": false
  },
  {
    "id": "sierra",
    "name": "Sierra",
    "category": "error-diffusion",
    "description": "3-row 10-neighbor diffusion with balanced fine grain",
    "best_for": "Natural photography with smooth shadow transitions",
    "supports_serpentine": true,
    "supports_seed": false,
    "temporally_stable": false
  },
  {
    "id": "sierra-two-row",
    "name": "Sierra Two-Row",
    "category": "error-diffusion",
    "description": "Lighter 2-row Sierra kernel with crisp structure",
    "best_for": "Portraits and UI graphics",
    "supports_serpentine": true,
    "supports_seed": false,
    "temporally_stable": false
  },
  {
    "id": "sierra-lite",
    "name": "Sierra Lite",
    "category": "error-diffusion",
    "description": "Minimal 3-neighbor diffusion (2/1/1)",
    "best_for": "Lightweight vintage stippling and small icons",
    "supports_serpentine": true,
    "supports_seed": false,
    "temporally_stable": false
  },
  {
    "id": "ostromoukhov",
    "name": "Ostromoukhov",
    "category": "error-diffusion",
    "description": "Tone-adaptive variable-coefficient diffusion eliminating worm artifacts",
    "best_for": "Gallery-quality monochrome & duotone prints, smooth gradients",
    "supports_serpentine": true,
    "supports_seed": false,
    "temporally_stable": false
  },
  {
    "id": "bayer2",
    "name": "Bayer 2x2",
    "category": "ordered",
    "description": "Tiny 2x2 ordered threshold matrix",
    "best_for": "Chunky bold retro graphics and graphic icons",
    "supports_serpentine": false,
    "supports_seed": false,
    "temporally_stable": true
  },
  {
    "id": "bayer4",
    "name": "Bayer 4x4",
    "category": "ordered",
    "description": "Iconic 4x4 ordered crosshatch pattern",
    "best_for": "Game Boy / pixel art, web hero textures, animation-stable dithers",
    "supports_serpentine": false,
    "supports_seed": false,
    "temporally_stable": true
  },
  {
    "id": "bayer8",
    "name": "Bayer 8x8",
    "category": "ordered",
    "description": "64-level ordered Bayer screen",
    "best_for": "Smooth retro displays, gradients, CRT / cyberpunk aesthetics",
    "supports_serpentine": false,
    "supports_seed": false,
    "temporally_stable": true
  },
  {
    "id": "bayer16",
    "name": "Bayer 16x16",
    "category": "ordered",
    "description": "256-level ultra-fine ordered matrix",
    "best_for": "Subtle web backgrounds and smooth ordered color ramps",
    "supports_serpentine": false,
    "supports_seed": false,
    "temporally_stable": true
  },
  {
    "id": "halftone",
    "name": "Print Halftone",
    "category": "ordered",
    "description": "8x8 rotated 45-degree clustered-dot screen",
    "best_for": "Newspaper, comic, zine, pop-art, and poster prints",
    "supports_serpentine": false,
    "supports_seed": false,
    "temporally_stable": true
  },
  {
    "id": "clustered-dot",
    "name": "Clustered Dot 4x4",
    "category": "ordered",
    "description": "Tight 4x4 clustered dot screen",
    "best_for": "Bold graphic halftones at smaller resolutions",
    "supports_serpentine": false,
    "supports_seed": false,
    "temporally_stable": true
  },
  {
    "id": "diagonal-lines",
    "name": "Diagonal Lines",
    "category": "ordered",
    "description": "45-degree copperplate engraving line screen",
    "best_for": "Woodcut, currency engraving, and stylized editorial graphics",
    "supports_serpentine": false,
    "supports_seed": false,
    "temporally_stable": true
  },
  {
    "id": "horizontal-lines",
    "name": "Horizontal Scanlines",
    "category": "ordered",
    "description": "Horizontal line-weight screen",
    "best_for": "CRT monitors, broadcast vibes, minimalist striped art",
    "supports_serpentine": false,
    "supports_seed": false,
    "temporally_stable": true
  },
  {
    "id": "vertical-lines",
    "name": "Vertical Etching",
    "category": "ordered",
    "description": "Vertical fluted line-weight screen",
    "best_for": "Architectural posters and fluted-glass graphic textures",
    "supports_serpentine": false,
    "supports_seed": false,
    "temporally_stable": true
  },
  {
    "id": "crosshatch",
    "name": "Pen Crosshatch",
    "category": "ordered",
    "description": "Multi-density pen-and-ink diagonal crosshatching screen",
    "best_for": "Illustration, sketch, and archival bookplate looks",
    "supports_serpentine": false,
    "supports_seed": false,
    "temporally_stable": true
  },
  {
    "id": "blue-noise",
    "name": "Blue Noise Stipple",
    "category": "stochastic",
    "description": "64x64 Void-and-Cluster tileable blue-noise mask",
    "best_for": "Organic filmic stippling, modern web hero art, artifact-free gradients",
    "supports_serpentine": false,
    "supports_seed": false,
    "temporally_stable": true
  },
  {
    "id": "ign",
    "name": "Interleaved Gradient Noise",
    "category": "stochastic",
    "description": "High-frequency non-repeating Jimenez gradient noise",
    "best_for": "Clean modern digital grain with zero tiling artifacts",
    "supports_serpentine": false,
    "supports_seed": true,
    "temporally_stable": true
  },
  {
    "id": "riemersma",
    "name": "Riemersma Hilbert",
    "category": "stochastic",
    "description": "Error diffusion along a Hilbert space-filling curve",
    "best_for": "Organic painterly stipple with zero directional bias",
    "supports_serpentine": false,
    "supports_seed": false,
    "temporally_stable": false
  },
  {
    "id": "random",
    "name": "Seeded White Noise",
    "category": "stochastic",
    "description": "Reproducible white-noise threshold dithering",
    "best_for": "Gritty lo-fi photocopy / punk zine textures",
    "supports_serpentine": false,
    "supports_seed": true,
    "temporally_stable": true
  },
  {
    "id": "threshold",
    "name": "Hard Threshold",
    "category": "baseline",
    "description": "Direct nearest-palette posterization with zero dithering",
    "best_for": "Clean graphic stencils, silkscreen, and baseline comparisons",
    "supports_serpentine": false,
    "supports_seed": false,
    "temporally_stable": true
  }
];

/** Procedural generators. */
export const GENERATORS: readonly GeneratorInfo[] = [
  {
    "id": "linear-gradient",
    "name": "Linear Gradient",
    "description": "Smooth directional Oklab gradient across arbitrary color stops",
    "best_for": "Hero backgrounds, banners, cards, testing dithering tonal smoothness",
    "motion": "Gradient direction rotates a full 360 degrees per loop (times --motion-amplitude)."
  },
  {
    "id": "radial-gradient",
    "name": "Radial Glow",
    "description": "Atmospheric radial gradient with configurable focal center",
    "best_for": "Spotlight backdrops, glowing orbs, editorial covers",
    "motion": "Glow center orbits a small circle (8% of the canvas) while its radius gently pulses."
  },
  {
    "id": "mesh",
    "name": "Aurora Mesh",
    "description": "Seeded multi-anchor organic mesh gradient in Oklab space",
    "best_for": "Modern SaaS/AI hero visuals, album art, abstract posters",
    "motion": "Each color anchor orbits its own small circle, alternating directions, so the colors drift and blend."
  },
  {
    "id": "sphere",
    "name": "Lit 3D Sphere",
    "description": "Analytically shaded 3D sphere with rim light and studio vignette",
    "best_for": "Showcasing Atkinson, Halftone, Blue Noise, and Risograph aesthetics",
    "motion": "Sphere stays still; the key light orbits 360 degrees around it, moving the highlight and terminator. --motion-amplitude only changes the light's tilt wobble."
  },
  {
    "id": "waves",
    "name": "Silk Waves",
    "description": "Layered sinusoidal interference ribbons",
    "best_for": "Editorial dividers, kinetic posters, woodcut & scanline dithers",
    "motion": "Ribbons flow and undulate, advancing one full wavelength per loop."
  },
  {
    "id": "noise",
    "name": "Organic fBm Noise",
    "description": "Multi-octave smooth value-noise clouds and topographic fields",
    "best_for": "Textured backgrounds, subtle paper/mist art, blue-noise stipples",
    "motion": "Cloud field drifts along a circular path, with alternate octaves moving in opposite directions so it billows."
  },
  {
    "id": "rings",
    "name": "Concentric Rings",
    "description": "Rippled radial wave rings radiating from a focal point",
    "best_for": "Hypnotic zine covers, optical posters, Bayer & halftone tests",
    "motion": "Rings ripple outward from the center by round(--motion-amplitude) wavelengths per loop."
  },
  {
    "id": "plasma",
    "name": "Smooth Plasma",
    "description": "Classic multi-frequency continuous plasma field",
    "best_for": "Retro demos, synthwave backdrops, PICO-8 and cyber-magenta presets",
    "motion": "Plasma field cycles through round(--motion-amplitude) full periods per loop."
  },
  {
    "id": "checkerboard",
    "name": "Shaded Checkerboard",
    "description": "Soft-lit geometric grid with subtle radial vignette",
    "best_for": "Architectural graphics, retro UI tiles, graphic posters",
    "motion": "Grid scrolls diagonally 2 x round(--motion-amplitude) cells per loop while the vignette light orbits."
  },
  {
    "id": "inflate",
    "name": "Inflated Shape",
    "description": "Your own --shape (SVG or PNG) puffed up from its distance field like a pillow, several shapes melted together with --blend, lit like sphere with an optional ground shadow and --paint tones",
    "best_for": "Custom characters, mascots, icons and logos with soft 3D shading",
    "motion": "Shape stays still; the key light orbits 360 degrees around it like sphere. Pass --cycles 0 to keep the light still (for blinks driven by --overlay-frames)."
  }
];

/** Output formats. */
export const OUTPUT_FORMATS: readonly { id: string; description: string }[] = [
  {
    "id": "png",
    "description": "Lossless pixel-exact PNG (default)"
  },
  {
    "id": "webp",
    "description": "Compact web-ready WebP"
  },
  {
    "id": "jpeg",
    "description": "JPEG (flattens alpha)"
  },
  {
    "id": "gif",
    "description": "Indexed GIF"
  },
  {
    "id": "bmp",
    "description": "BMP (1/4/8-bit palette when opaque with <=256 colors, else 24/32-bit)"
  },
  {
    "id": "tiff",
    "description": "Deflate-compressed lossless TIFF"
  },
  {
    "id": "svg",
    "description": "Crisp RLE vector SVG or circular halftone dots"
  },
  {
    "id": "kitty",
    "description": "Pixel-exact inline terminal preview via Kitty graphics protocol (Kitty, Ghostty, WezTerm)"
  },
  {
    "id": "braille",
    "description": "High-density Unicode Braille text preview"
  },
  {
    "id": "ascii",
    "description": "Shaded ASCII text art"
  }
];

/** Every parameter with its type, range and default. */
export const PARAMETER_RANGES: readonly { flag: string; value_type: string; range: string; default: string; effect: string }[] = [
  {
    "flag": "--strength",
    "value_type": "f32",
    "range": "0.0..=1.5",
    "default": "1.0",
    "effect": "Scales error diffusion or ordered screen amplitude"
  },
  {
    "flag": "--bias",
    "value_type": "f32",
    "range": "-0.5..=0.5",
    "default": "0.0",
    "effect": "Shifts dither threshold darker (<0) or lighter (>0)"
  },
  {
    "flag": "--noise",
    "value_type": "f32",
    "range": "0.0..=0.5",
    "default": "0.0",
    "effect": "Injects seeded jitter to break regular patterns or banding"
  },
  {
    "flag": "--pattern-scale",
    "value_type": "u32",
    "range": "1..=32",
    "default": "1",
    "effect": "Enlarges ordered/halftone/blue-noise screen cells"
  },
  {
    "flag": "--pixel-size",
    "value_type": "u32",
    "range": "1..=64",
    "default": "1",
    "effect": "Downscales before dithering then nearest-upscales for crisp chunky pixels"
  },
  {
    "flag": "--brightness",
    "value_type": "f32",
    "range": "-1.0..=1.0",
    "default": "0.0",
    "effect": "Linear brightness shift before dithering"
  },
  {
    "flag": "--contrast",
    "value_type": "f32",
    "range": "-1.0..=1.0",
    "default": "0.0",
    "effect": "Contrast curve around midtones before dithering"
  },
  {
    "flag": "--gamma",
    "value_type": "f32",
    "range": "0.1..=5.0",
    "default": "1.0",
    "effect": "Midtone gamma (<1 brightens, >1 darkens)"
  },
  {
    "flag": "--saturation",
    "value_type": "f32",
    "range": "0.0..=3.0",
    "default": "1.0",
    "effect": "Color saturation multiplier in linear light"
  },
  {
    "flag": "--sharpen",
    "value_type": "f32",
    "range": "0.0..=5.0",
    "default": "0.0",
    "effect": "Unsharp mask intensity before dithering (great for 1-bit edges)"
  },
  {
    "flag": "--blur",
    "value_type": "f32",
    "range": "0.0..=20.0",
    "default": "0.0",
    "effect": "Pre-dither Gaussian blur sigma to calm sensor noise"
  },
  {
    "flag": "--ink-below",
    "value_type": "f32",
    "range": "0.0..=1.0",
    "default": "off",
    "effect": "Tones darker than this luminance become solid ink (the darkest palette color) instead of dots"
  },
  {
    "flag": "--paper-above",
    "value_type": "f32",
    "range": "0.0..=1.0",
    "default": "off",
    "effect": "Tones lighter than this luminance stay clean paper (the lightest palette color), so skies get no stray dots"
  },
  {
    "flag": "--ink-lines",
    "value_type": "f32",
    "range": "0.0..=1.0",
    "default": "off (0)",
    "effect": "Finds the source's outlines and draws them as solid ink; higher values pick up fainter lines"
  },
  {
    "flag": "--auto-palette",
    "value_type": "usize",
    "range": "2..=64",
    "default": "none",
    "effect": "Extracts N perceptual colors from the image using Oklab k-means++"
  },
  {
    "flag": "--temporal",
    "value_type": "enum",
    "range": "locked | boil | grain | locked-diff",
    "default": "locked (boil for static photos)",
    "effect": "Controls how the dither pattern evolves across animation frames; locked-diff only redraws pixels near a source change"
  },
  {
    "flag": "--diff-threshold",
    "value_type": "f32",
    "range": "0.0..=1.0",
    "default": "0 (any change)",
    "effect": "locked-diff: source luminance change a pixel needs to count as changed"
  },
  {
    "flag": "--diff-margin",
    "value_type": "u32",
    "range": "0..=256",
    "default": "4",
    "effect": "locked-diff: pixels the changed area grows by (whole --pixel-size cells) before it is redrawn"
  },
  {
    "flag": "FRAME:4200ms / FRAME:84f / --timings",
    "value_type": "ms or frames",
    "range": "10..=65535 ms",
    "default": "1000 / --fps",
    "effect": "Per-frame display time for animate frame sequences (--timings: JSON list, one entry per frame, any source); GIF rounds to 10 ms"
  },
  {
    "flag": "--overlay / --overlay-frames",
    "value_type": "SVG|PNG path(s)",
    "range": "files",
    "default": "none",
    "effect": "Ink composited after dithering as exact palette pixels (no dithering), snapped to the --pixel-size grid; --overlay-frames gives each animation frame its own"
  },
  {
    "flag": "--overlay-alpha",
    "value_type": "enum",
    "range": "threshold | dither",
    "default": "threshold",
    "effect": "Overlay transparency as a hard 50% cut or a 4x4 Bayer stipple (--overlay-color paints every overlay pixel one color)"
  },
  {
    "flag": "--shape / --shape-channel",
    "value_type": "SVG|PNG, enum",
    "range": "alpha | luminance | darkness",
    "default": "alpha",
    "effect": "inflate: shapes to puff up (each top-level SVG element is one shape)"
  },
  {
    "flag": "--depth",
    "value_type": "f32",
    "range": "0.05..=4.0",
    "default": "1.0",
    "effect": "inflate: how puffed up the surface is (1.0 turns a disc into a hemisphere)"
  },
  {
    "flag": "--specular / --rim / --ambient",
    "value_type": "f32",
    "range": "0.0..=2.0 / 0.0..=2.0 / 0.0..=1.0",
    "default": "0.42 / 0.28 / 0.08",
    "effect": "inflate: highlight, rim light and floor brightness"
  },
  {
    "flag": "--blend",
    "value_type": "f32 px",
    "range": "0..=512",
    "default": "0",
    "effect": "inflate: smooth-union width that melts several shapes into one body"
  },
  {
    "flag": "--ground-shadow",
    "value_type": "f32 (optional value)",
    "range": "0.0..=1.0",
    "default": "off (0.35 when passed bare)",
    "effect": "inflate: soft elliptical shadow under the shape"
  },
  {
    "flag": "--paint",
    "value_type": "SVG|PNG",
    "range": "file",
    "default": "none",
    "effect": "inflate: darker paint darkens the lit surface, for dithered blush, patches and stripes"
  },
  {
    "flag": "--boil-rate",
    "value_type": "u32",
    "range": "1..=60",
    "default": "1",
    "effect": "Updates film boil every N frames (2 = animated on twos, 3 = on threes)"
  },
  {
    "flag": "--boil-amount",
    "value_type": "f32",
    "range": "0.0..=0.5",
    "default": "temporal default",
    "effect": "Explicit boil/grain jitter intensity per animation frame"
  },
  {
    "flag": "--screen-drift",
    "value_type": "DX,DY",
    "range": "integers",
    "default": "none",
    "effect": "Scrolls ordered/halftone/scanline screen cells smoothly across frames"
  },
  {
    "flag": "--easing",
    "value_type": "enum",
    "range": "linear | ease-in-out | ease-in | ease-out | smoothstep | bounce | steps",
    "default": "linear",
    "effect": "Easing curve applied to procedural motion and --sweep-* animations"
  },
  {
    "flag": "--sweep-bias / --sweep-contrast / --sweep-brightness / --sweep-gamma / --sweep-strength / --sweep-pixel-size",
    "value_type": "START..END",
    "range": "parameter domain",
    "default": "none",
    "effect": "Animates dithering or tonal knobs across frames (dissolves, mosaic focus-in, pulse breathing)"
  },
  {
    "flag": "--cycle-palette",
    "value_type": "bool",
    "range": "true | false",
    "default": "false",
    "effect": "Classic Amiga/VGA palette color cycling across animation frames"
  },
  {
    "flag": "--optimize",
    "value_type": "bool",
    "range": "true | false",
    "default": "false",
    "effect": "Smallest lossless PNG/APNG/spritesheet via palette-order and filter search plus Zopfli, and JPEG with Huffman tables fitted to the image; pixels are identical (PNG encodes several times slower)"
  }
];
