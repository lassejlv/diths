//! Dithering algorithms: error diffusion, ordered and print screens, and stochastic or space-filling methods.

use diffusion::diffuse_kernel;
use diffusion::diffuse_ostromoukhov;
use ordered::CLUSTERED_4X4;
use ordered::CROSSHATCH_8X8;
use ordered::DIAGONAL_8X8;
use ordered::HALFTONE_8X8;
use ordered::HORIZONTAL_8X8;
use ordered::VERTICAL_8X8;
use ordered::bayer_matrix;
use ordered::blue_noise_64;
use ordered::ordered_dither;
use stochastic::StochasticKind;
use stochastic::riemersma_dither;
use stochastic::stochastic_dither;
use stochastic::threshold_dither;

use image::{Rgba, RgbaImage};
use serde::{Deserialize, Serialize};

use crate::color::{ColorSpace, srgb_u8_to_linear};
use crate::ink::{SolidInk, apply_solid_ink};
use crate::palette::Palette;

mod diffusion;
mod ordered;
mod stochastic;

/// All supported dithering algorithms.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "clap", derive(clap::ValueEnum))]
#[serde(rename_all = "kebab-case")]
pub enum Algorithm {
    /// Classic Floyd-Steinberg 4-neighbor error diffusion (balanced, detailed).
    #[default]
    #[cfg_attr(feature = "clap", value(alias = "fs"))]
    FloydSteinberg,
    /// Bill Atkinson's `MacPaint` diffusion (6/8 diffused: crisp, airy, editorial).
    Atkinson,
    /// Jarvis-Judice-Ninke 12-neighbor error diffusion (silky smooth gradients).
    #[cfg_attr(feature = "clap", value(alias = "jjn"))]
    JarvisJudiceNinke,
    /// Stucki 12-neighbor diffusion (crisper variant of JJN).
    Stucki,
    /// Burkes 2-row 7-neighbor diffusion (fast, clean midtones).
    Burkes,
    /// Sierra 3-row error diffusion (smooth photographic grain).
    Sierra,
    /// Sierra Two-Row error diffusion (clean and fast).
    SierraTwoRow,
    /// Sierra Lite 3-neighbor diffusion (minimalist airy texture).
    SierraLite,
    /// Ostromoukhov variable-coefficient diffusion (artifact-free, filmic midtones).
    Ostromoukhov,
    /// Ordered 2x2 Bayer matrix (bold micro-checkerboard).
    Bayer2,
    /// Ordered 4x4 Bayer matrix (iconic retro crosshatch).
    Bayer4,
    /// Ordered 8x8 Bayer matrix (smooth retro display dithering).
    Bayer8,
    /// Ordered 16x16 Bayer matrix (ultra-fine ordered gradations).
    Bayer16,
    /// 8x8 rotated clustered-dot print halftone screen.
    Halftone,
    /// 4x4 tight clustered-dot screen (bold zine dots).
    ClusteredDot,
    /// Diagonal engraving line screen.
    DiagonalLines,
    /// Horizontal CRT scanline screen.
    HorizontalLines,
    /// Vertical line etching screen.
    VerticalLines,
    /// Pen-and-ink multi-stage crosshatch screen.
    Crosshatch,
    /// 64x64 Void-and-Cluster blue-noise stipple (photographic, zero grid artifacts).
    BlueNoise,
    /// Interleaved Gradient Noise (Jimenez 2014 — ultra-crisp non-repeating grain).
    Ign,
    /// Riemersma Hilbert-curve space-filling error diffusion (organic, isotropic).
    Riemersma,
    /// Deterministic seeded white-noise threshold dithering.
    Random,
    /// Hard nearest-palette posterization without dithering.
    Threshold,
}

/// Static metadata for discovering algorithms via `list` / `capabilities`.
#[derive(Debug, Clone, Serialize)]
pub struct AlgorithmInfo {
    pub id: &'static str,
    pub name: &'static str,
    pub category: &'static str,
    pub description: &'static str,
    pub best_for: &'static str,
    pub supports_serpentine: bool,
    pub supports_seed: bool,
    /// `true` when each output pixel depends only on that pixel's input (ordered screens, noise
    /// thresholds). With `--temporal locked` such algorithms leave unchanged regions identical
    /// across animation frames; error diffusion propagates any change to neighbouring pixels.
    pub temporally_stable: bool,
}

impl Algorithm {
    /// Complete ordered list of all algorithms.
    pub const ALL: &'static [Self] = &[
        Self::FloydSteinberg,
        Self::Atkinson,
        Self::JarvisJudiceNinke,
        Self::Stucki,
        Self::Burkes,
        Self::Sierra,
        Self::SierraTwoRow,
        Self::SierraLite,
        Self::Ostromoukhov,
        Self::Bayer2,
        Self::Bayer4,
        Self::Bayer8,
        Self::Bayer16,
        Self::Halftone,
        Self::ClusteredDot,
        Self::DiagonalLines,
        Self::HorizontalLines,
        Self::VerticalLines,
        Self::Crosshatch,
        Self::BlueNoise,
        Self::Ign,
        Self::Riemersma,
        Self::Random,
        Self::Threshold,
    ];

    /// Canonical CLI slug for this algorithm.
    #[must_use]
    pub const fn id(self) -> &'static str {
        match self {
            Self::FloydSteinberg => "floyd-steinberg",
            Self::Atkinson => "atkinson",
            Self::JarvisJudiceNinke => "jarvis-judice-ninke",
            Self::Stucki => "stucki",
            Self::Burkes => "burkes",
            Self::Sierra => "sierra",
            Self::SierraTwoRow => "sierra-two-row",
            Self::SierraLite => "sierra-lite",
            Self::Ostromoukhov => "ostromoukhov",
            Self::Bayer2 => "bayer2",
            Self::Bayer4 => "bayer4",
            Self::Bayer8 => "bayer8",
            Self::Bayer16 => "bayer16",
            Self::Halftone => "halftone",
            Self::ClusteredDot => "clustered-dot",
            Self::DiagonalLines => "diagonal-lines",
            Self::HorizontalLines => "horizontal-lines",
            Self::VerticalLines => "vertical-lines",
            Self::Crosshatch => "crosshatch",
            Self::BlueNoise => "blue-noise",
            Self::Ign => "ign",
            Self::Riemersma => "riemersma",
            Self::Random => "random",
            Self::Threshold => "threshold",
        }
    }

    /// Detailed metadata for agent discovery and human listings.
    #[must_use]
    pub const fn info(self) -> AlgorithmInfo {
        match self {
            Self::FloydSteinberg => AlgorithmInfo {
                id: "floyd-steinberg",
                name: "Floyd-Steinberg",
                category: "error-diffusion",
                description: "Classic 4-neighbor error diffusion (7/3/5/1)",
                best_for: "General-purpose photography, crisp detail, multi-color palettes",
                supports_serpentine: true,
                temporally_stable: false,
                supports_seed: false,
            },
            Self::Atkinson => AlgorithmInfo {
                id: "atkinson",
                name: "Atkinson",
                category: "error-diffusion",
                description: "Bill Atkinson's MacPaint kernel diffusing 6/8 of error for airy highlights",
                best_for: "1-bit editorial art, portraits, classic Macintosh look, high contrast",
                supports_serpentine: true,
                temporally_stable: false,
                supports_seed: false,
            },
            Self::JarvisJudiceNinke => AlgorithmInfo {
                id: "jarvis-judice-ninke",
                name: "Jarvis-Judice-Ninke",
                category: "error-diffusion",
                description: "Wide 12-neighbor diffusion across 3 rows",
                best_for: "Smooth photographic gradations and rich tonal transitions",
                supports_serpentine: true,
                temporally_stable: false,
                supports_seed: false,
            },
            Self::Stucki => AlgorithmInfo {
                id: "stucki",
                name: "Stucki",
                category: "error-diffusion",
                description: "Crisp, high-acuity 12-neighbor variant of JJN",
                best_for: "Sharp architectural/editorial prints and Risograph posters",
                supports_serpentine: true,
                temporally_stable: false,
                supports_seed: false,
            },
            Self::Burkes => AlgorithmInfo {
                id: "burkes",
                name: "Burkes",
                category: "error-diffusion",
                description: "Fast 2-row 7-neighbor diffusion with clean diagonals",
                best_for: "Clean illustrations and fast batch processing",
                supports_serpentine: true,
                temporally_stable: false,
                supports_seed: false,
            },
            Self::Sierra => AlgorithmInfo {
                id: "sierra",
                name: "Sierra",
                category: "error-diffusion",
                description: "3-row 10-neighbor diffusion with balanced fine grain",
                best_for: "Natural photography with smooth shadow transitions",
                supports_serpentine: true,
                temporally_stable: false,
                supports_seed: false,
            },
            Self::SierraTwoRow => AlgorithmInfo {
                id: "sierra-two-row",
                name: "Sierra Two-Row",
                category: "error-diffusion",
                description: "Lighter 2-row Sierra kernel with crisp structure",
                best_for: "Portraits and UI graphics",
                supports_serpentine: true,
                temporally_stable: false,
                supports_seed: false,
            },
            Self::SierraLite => AlgorithmInfo {
                id: "sierra-lite",
                name: "Sierra Lite",
                category: "error-diffusion",
                description: "Minimal 3-neighbor diffusion (2/1/1)",
                best_for: "Lightweight vintage stippling and small icons",
                supports_serpentine: true,
                temporally_stable: false,
                supports_seed: false,
            },
            Self::Ostromoukhov => AlgorithmInfo {
                id: "ostromoukhov",
                name: "Ostromoukhov",
                category: "error-diffusion",
                description: "Tone-adaptive variable-coefficient diffusion eliminating worm artifacts",
                best_for: "Gallery-quality monochrome & duotone prints, smooth gradients",
                supports_serpentine: true,
                temporally_stable: false,
                supports_seed: false,
            },
            Self::Bayer2 => AlgorithmInfo {
                id: "bayer2",
                name: "Bayer 2x2",
                category: "ordered",
                description: "Tiny 2x2 ordered threshold matrix",
                best_for: "Chunky bold retro graphics and graphic icons",
                supports_serpentine: false,
                temporally_stable: true,
                supports_seed: false,
            },
            Self::Bayer4 => AlgorithmInfo {
                id: "bayer4",
                name: "Bayer 4x4",
                category: "ordered",
                description: "Iconic 4x4 ordered crosshatch pattern",
                best_for: "Game Boy / pixel art, web hero textures, animation-stable dithers",
                supports_serpentine: false,
                temporally_stable: true,
                supports_seed: false,
            },
            Self::Bayer8 => AlgorithmInfo {
                id: "bayer8",
                name: "Bayer 8x8",
                category: "ordered",
                description: "64-level ordered Bayer screen",
                best_for: "Smooth retro displays, gradients, CRT / cyberpunk aesthetics",
                supports_serpentine: false,
                temporally_stable: true,
                supports_seed: false,
            },
            Self::Bayer16 => AlgorithmInfo {
                id: "bayer16",
                name: "Bayer 16x16",
                category: "ordered",
                description: "256-level ultra-fine ordered matrix",
                best_for: "Subtle web backgrounds and smooth ordered color ramps",
                supports_serpentine: false,
                temporally_stable: true,
                supports_seed: false,
            },
            Self::Halftone => AlgorithmInfo {
                id: "halftone",
                name: "Print Halftone",
                category: "ordered",
                description: "8x8 rotated 45-degree clustered-dot screen",
                best_for: "Newspaper, comic, zine, pop-art, and poster prints",
                supports_serpentine: false,
                temporally_stable: true,
                supports_seed: false,
            },
            Self::ClusteredDot => AlgorithmInfo {
                id: "clustered-dot",
                name: "Clustered Dot 4x4",
                category: "ordered",
                description: "Tight 4x4 clustered dot screen",
                best_for: "Bold graphic halftones at smaller resolutions",
                supports_serpentine: false,
                temporally_stable: true,
                supports_seed: false,
            },
            Self::DiagonalLines => AlgorithmInfo {
                id: "diagonal-lines",
                name: "Diagonal Lines",
                category: "ordered",
                description: "45-degree copperplate engraving line screen",
                best_for: "Woodcut, currency engraving, and stylized editorial graphics",
                supports_serpentine: false,
                temporally_stable: true,
                supports_seed: false,
            },
            Self::HorizontalLines => AlgorithmInfo {
                id: "horizontal-lines",
                name: "Horizontal Scanlines",
                category: "ordered",
                description: "Horizontal line-weight screen",
                best_for: "CRT monitors, broadcast vibes, minimalist striped art",
                supports_serpentine: false,
                temporally_stable: true,
                supports_seed: false,
            },
            Self::VerticalLines => AlgorithmInfo {
                id: "vertical-lines",
                name: "Vertical Etching",
                category: "ordered",
                description: "Vertical fluted line-weight screen",
                best_for: "Architectural posters and fluted-glass graphic textures",
                supports_serpentine: false,
                temporally_stable: true,
                supports_seed: false,
            },
            Self::Crosshatch => AlgorithmInfo {
                id: "crosshatch",
                name: "Pen Crosshatch",
                category: "ordered",
                description: "Multi-density pen-and-ink diagonal crosshatching screen",
                best_for: "Illustration, sketch, and archival bookplate looks",
                supports_serpentine: false,
                temporally_stable: true,
                supports_seed: false,
            },
            Self::BlueNoise => AlgorithmInfo {
                id: "blue-noise",
                name: "Blue Noise Stipple",
                category: "stochastic",
                description: "64x64 Void-and-Cluster tileable blue-noise mask",
                best_for: "Organic filmic stippling, modern web hero art, artifact-free gradients",
                supports_serpentine: false,
                temporally_stable: true,
                supports_seed: false,
            },
            Self::Ign => AlgorithmInfo {
                id: "ign",
                name: "Interleaved Gradient Noise",
                category: "stochastic",
                description: "High-frequency non-repeating Jimenez gradient noise",
                best_for: "Clean modern digital grain with zero tiling artifacts",
                supports_serpentine: false,
                temporally_stable: true,
                supports_seed: true,
            },
            Self::Riemersma => AlgorithmInfo {
                id: "riemersma",
                name: "Riemersma Hilbert",
                category: "stochastic",
                description: "Error diffusion along a Hilbert space-filling curve",
                best_for: "Organic painterly stipple with zero directional bias",
                supports_serpentine: false,
                temporally_stable: false,
                supports_seed: false,
            },
            Self::Random => AlgorithmInfo {
                id: "random",
                name: "Seeded White Noise",
                category: "stochastic",
                description: "Reproducible white-noise threshold dithering",
                best_for: "Gritty lo-fi photocopy / punk zine textures",
                supports_serpentine: false,
                temporally_stable: true,
                supports_seed: true,
            },
            Self::Threshold => AlgorithmInfo {
                id: "threshold",
                name: "Hard Threshold",
                category: "baseline",
                description: "Direct nearest-palette posterization with zero dithering",
                best_for: "Clean graphic stencils, silkscreen, and baseline comparisons",
                supports_serpentine: false,
                temporally_stable: true,
                supports_seed: false,
            },
        }
    }
}

/// Parameters controlling the dithering algorithm itself.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DitherOptions {
    pub algorithm: Algorithm,
    pub color_space: ColorSpace,
    /// Dither / error-diffusion strength in `[0.0, 1.5]` (`1.0` = standard).
    pub strength: f32,
    /// Alternate scanline direction each row for error diffusion (reduces worm artifacts).
    pub serpentine: bool,
    /// Threshold bias in `[-0.5, 0.5]` (shifts midtone balance darker/lighter).
    pub bias: f32,
    /// Extra deterministic jitter in `[0.0, 0.5]` to soften ordered patterns or break banding.
    pub noise: f32,
    /// Scale multiplier for ordered/halftone screen cells (`1` = native, `2` = 2x larger halftone dots).
    pub pattern_scale: u32,
    /// Optional `(x, y)` cell phase offset for ordered/blue-noise screens (used by animated film boil).
    #[serde(default)]
    pub pattern_offset: [u32; 2],
    /// Deterministic PRNG seed for stochastic algorithms and `--noise`.
    pub seed: u64,
    /// Solid ink, clean paper and outline settings layered over the dither (all off by default).
    #[serde(flatten)]
    pub ink: SolidInk,
}

impl Default for DitherOptions {
    fn default() -> Self {
        Self {
            algorithm: Algorithm::FloydSteinberg,
            color_space: ColorSpace::Oklab,
            strength: 1.0,
            serpentine: true,
            bias: 0.0,
            noise: 0.0,
            pattern_scale: 1,
            pattern_offset: [0, 0],
            seed: 42,
            ink: SolidInk::OFF,
        }
    }
}

/// Run the selected dithering algorithm on `img` using `palette` and `opts`.
#[must_use]
pub fn dither_image(img: &RgbaImage, palette: &Palette, opts: &DitherOptions) -> RgbaImage {
    let mut out = match opts.algorithm {
        Algorithm::FloydSteinberg => diffuse_kernel(
            img,
            palette,
            opts,
            [7.0],
            [(-1, 3.0), (0, 5.0), (1, 1.0)],
            [],
            16.0,
        ),
        Algorithm::Atkinson => diffuse_kernel(
            img,
            palette,
            opts,
            [1.0, 1.0],
            [(-1, 1.0), (0, 1.0), (1, 1.0)],
            [(0, 1.0)],
            8.0,
        ),
        Algorithm::JarvisJudiceNinke => diffuse_kernel(
            img,
            palette,
            opts,
            [7.0, 5.0],
            [(-2, 3.0), (-1, 5.0), (0, 7.0), (1, 5.0), (2, 3.0)],
            [(-2, 1.0), (-1, 3.0), (0, 5.0), (1, 3.0), (2, 1.0)],
            48.0,
        ),
        Algorithm::Stucki => diffuse_kernel(
            img,
            palette,
            opts,
            [8.0, 4.0],
            [(-2, 2.0), (-1, 4.0), (0, 8.0), (1, 4.0), (2, 2.0)],
            [(-2, 1.0), (-1, 2.0), (0, 4.0), (1, 2.0), (2, 1.0)],
            42.0,
        ),
        Algorithm::Burkes => diffuse_kernel(
            img,
            palette,
            opts,
            [8.0, 4.0],
            [(-2, 2.0), (-1, 4.0), (0, 8.0), (1, 4.0), (2, 2.0)],
            [],
            32.0,
        ),
        Algorithm::Sierra => diffuse_kernel(
            img,
            palette,
            opts,
            [5.0, 3.0],
            [(-2, 2.0), (-1, 4.0), (0, 5.0), (1, 4.0), (2, 2.0)],
            [(-1, 2.0), (0, 3.0), (1, 2.0)],
            32.0,
        ),
        Algorithm::SierraTwoRow => diffuse_kernel(
            img,
            palette,
            opts,
            [4.0, 3.0],
            [(-2, 1.0), (-1, 2.0), (0, 3.0), (1, 2.0), (2, 1.0)],
            [],
            16.0,
        ),
        Algorithm::SierraLite => {
            diffuse_kernel(img, palette, opts, [2.0], [(-1, 1.0), (0, 1.0)], [], 4.0)
        }
        Algorithm::Ostromoukhov => diffuse_ostromoukhov(img, palette, opts),
        Algorithm::Bayer2 => ordered_dither(img, palette, opts, &bayer_matrix(2), 2),
        Algorithm::Bayer4 => ordered_dither(img, palette, opts, &bayer_matrix(4), 4),
        Algorithm::Bayer8 => ordered_dither(img, palette, opts, &bayer_matrix(8), 8),
        Algorithm::Bayer16 => ordered_dither(img, palette, opts, &bayer_matrix(16), 16),
        Algorithm::Halftone => ordered_dither(img, palette, opts, &HALFTONE_8X8, 8),
        Algorithm::ClusteredDot => ordered_dither(img, palette, opts, &CLUSTERED_4X4, 4),
        Algorithm::DiagonalLines => ordered_dither(img, palette, opts, &DIAGONAL_8X8, 8),
        Algorithm::HorizontalLines => ordered_dither(img, palette, opts, &HORIZONTAL_8X8, 8),
        Algorithm::VerticalLines => ordered_dither(img, palette, opts, &VERTICAL_8X8, 8),
        Algorithm::Crosshatch => ordered_dither(img, palette, opts, &CROSSHATCH_8X8, 8),
        Algorithm::BlueNoise => ordered_dither(img, palette, opts, blue_noise_64(), 64),
        Algorithm::Ign => stochastic_dither(img, palette, opts, StochasticKind::Ign),
        Algorithm::Random => stochastic_dither(img, palette, opts, StochasticKind::Random),
        Algorithm::Riemersma => riemersma_dither(img, palette, opts),
        Algorithm::Threshold => threshold_dither(img, palette, opts),
    };
    apply_solid_ink(img, &mut out, palette, &opts.ink);
    out
}

pub(super) fn pixel_to_work(px: Rgba<u8>, space: ColorSpace) -> [f32; 3] {
    match space {
        ColorSpace::Oklab | ColorSpace::Linear => [
            srgb_u8_to_linear(px[0]),
            srgb_u8_to_linear(px[1]),
            srgb_u8_to_linear(px[2]),
        ],
        ColorSpace::Srgb => [
            f32::from(px[0]) / 255.0,
            f32::from(px[1]) / 255.0,
            f32::from(px[2]) / 255.0,
        ],
    }
}

pub(super) fn palette_work_color(palette: &Palette, idx: usize, space: ColorSpace) -> [f32; 3] {
    match space {
        ColorSpace::Oklab | ColorSpace::Linear => palette.linear_colors()[idx].to_array(),
        ColorSpace::Srgb => palette.srgb_colors()[idx],
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::color::Rgb;

    fn gradient_image(w: u32, h: u32) -> RgbaImage {
        let mut img = RgbaImage::new(w, h);
        for (x, y, px) in img.enumerate_pixels_mut() {
            let v = ((x as f32 / (w - 1).max(1) as f32) * 255.0) as u8;
            let g = ((y as f32 / (h - 1).max(1) as f32) * 255.0) as u8;
            *px = Rgba([v, g, 255 - v, 255]);
        }
        img
    }

    #[test]
    fn every_algorithm_uses_only_palette_colors() {
        let src = gradient_image(32, 24);
        let palette = Palette::by_name("gameboy").unwrap();
        let allowed = palette.colors();

        for &algo in Algorithm::ALL {
            let opts = DitherOptions {
                algorithm: algo,
                ..Default::default()
            };
            let out = dither_image(&src, &palette, &opts);
            assert_eq!(out.dimensions(), src.dimensions(), "algorithm {algo:?}");
            for px in out.pixels() {
                let rgb = Rgb::new(px[0], px[1], px[2]);
                assert!(
                    allowed.contains(&rgb),
                    "algorithm {algo:?} emitted non-palette color {rgb}"
                );
            }
        }
    }

    #[test]
    fn solid_ink_forces_darkest_and_lightest_colors_for_every_algorithm() {
        let src = gradient_image(48, 32);
        let palette = Palette::by_name("gray4").unwrap();
        let (ink, paper) = crate::ink::ink_and_paper(&palette);
        let settings = SolidInk {
            ink_below: Some(0.3),
            paper_above: Some(0.7),
            ink_lines: Some(0.5),
        };
        let masks = crate::ink::InkMasks::compute(&src, &settings);
        assert!(masks.ink.contains(&true) && masks.paper.contains(&true));

        for &algo in Algorithm::ALL {
            let opts = DitherOptions {
                algorithm: algo,
                ink: settings,
                ..Default::default()
            };
            let out = dither_image(&src, &palette, &opts);
            for ((px, &is_ink), &is_paper) in out.pixels().zip(&masks.ink).zip(&masks.paper) {
                let rgb = Rgb::new(px[0], px[1], px[2]);
                if is_ink {
                    assert_eq!(rgb, ink, "algorithm {algo:?}");
                } else if is_paper {
                    assert_eq!(rgb, paper, "algorithm {algo:?}");
                }
            }
            assert_eq!(
                out,
                dither_image(&src, &palette, &opts),
                "algorithm {algo:?}"
            );
        }
    }

    #[test]
    fn neutral_solid_ink_values_leave_every_algorithm_unchanged() {
        let src = gradient_image(48, 32);
        let palette = Palette::by_name("gameboy").unwrap();
        for &algo in Algorithm::ALL {
            let off = DitherOptions {
                algorithm: algo,
                ..Default::default()
            };
            let neutral = DitherOptions {
                ink: SolidInk {
                    ink_below: Some(0.0),
                    paper_above: Some(1.0),
                    ink_lines: Some(0.0),
                },
                ..off.clone()
            };
            assert_eq!(
                dither_image(&src, &palette, &off),
                dither_image(&src, &palette, &neutral),
                "algorithm {algo:?}"
            );
        }
    }
}
