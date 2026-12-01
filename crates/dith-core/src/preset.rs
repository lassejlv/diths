//! Curated built-in presets.

use serde::Serialize;

use crate::color::ColorSpace;
use crate::dither::{Algorithm, DitherOptions};
pub use crate::error::{PresetStoreError, UnknownPresetError};
use crate::ink::SolidInk;
use crate::preprocess::PreprocessOptions;
use crate::recipe::{DitherRecipe, PaletteSpec, RecipeError};

/// How a built-in preset specifies its default color palette.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", content = "value", rename_all = "kebab-case")]
pub enum PresetPalette {
    Builtin(&'static str),
    Adaptive(usize),
}

/// Complete curated built-in artistic preset.
#[derive(Debug, Clone, Serialize)]
pub struct Preset {
    pub id: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub tags: &'static [&'static str],
    pub algorithm: Algorithm,
    pub palette: PresetPalette,
    pub color_space: ColorSpace,
    pub serpentine: bool,
    pub strength: f32,
    pub pixel_size: u32,
    pub pattern_scale: u32,
    pub contrast: f32,
    pub sharpen: f32,
    pub auto_levels: bool,
    pub grayscale: bool,
    #[serde(flatten)]
    pub ink: SolidInk,
}

impl Preset {
    /// Convert this built-in preset into a full [`DitherRecipe`].
    #[must_use]
    pub fn to_recipe(&self) -> DitherRecipe {
        let palette = match self.palette {
            PresetPalette::Builtin(id) => PaletteSpec::Builtin(id.to_string()),
            PresetPalette::Adaptive(n) => PaletteSpec::Adaptive(n),
        };
        DitherRecipe {
            preset: Some(self.id.to_string()),
            palette,
            dither: DitherOptions {
                algorithm: self.algorithm,
                color_space: self.color_space,
                strength: self.strength,
                serpentine: self.serpentine,
                pattern_scale: self.pattern_scale,
                ink: self.ink,
                ..DitherOptions::default()
            },
            preprocess: PreprocessOptions {
                pixel_size: self.pixel_size,
                contrast: self.contrast,
                sharpen: self.sharpen,
                auto_levels: self.auto_levels,
                grayscale: self.grayscale,
                ..PreprocessOptions::default()
            },
            export: crate::encode::ExportOptions::default(),
            overlay: crate::overlay::OverlayOptions::default(),
        }
    }
}

/// Look up a built-in preset by slug (case-insensitive, underscores allowed).
///
/// # Errors
/// Returns [`UnknownPresetError`] if no built-in preset matches `name`.
pub fn preset_by_name(name: &str) -> Result<&'static Preset, UnknownPresetError> {
    let key = name.trim().to_ascii_lowercase().replace('_', "-");
    PRESETS
        .iter()
        .find(|p| p.id == key)
        .ok_or_else(|| UnknownPresetError {
            name: name.to_string(),
            valid: preset_ids().into_iter().map(String::from).collect(),
        })
}

impl DitherRecipe {
    /// Construct a recipe seeded from a built-in preset.
    ///
    /// # Errors
    /// Returns [`RecipeError::UnknownPreset`] if no built-in preset matches `name`.
    pub fn from_builtin_preset(name: &str) -> Result<Self, RecipeError> {
        Ok(preset_by_name(name)?.to_recipe())
    }
}

/// Return all curated built-in presets.
#[must_use]
pub const fn all_presets() -> &'static [Preset] {
    PRESETS
}

/// Return all valid built-in preset slugs.
#[must_use]
pub fn preset_ids() -> Vec<&'static str> {
    PRESETS.iter().map(|p| p.id).collect()
}

const PRESETS: &[Preset] = &[
    Preset {
        id: "mac-classic",
        name: "1984 Macintosh Classic",
        description: "Crisp Atkinson 1-bit dither on warm off-white CRT glass with edge sharpening",
        tags: &["1-bit", "retro", "editorial", "mac"],
        algorithm: Algorithm::Atkinson,
        palette: PresetPalette::Builtin("mac-1bit"),
        color_space: ColorSpace::Oklab,
        serpentine: false,
        strength: 1.0,
        pixel_size: 1,
        pattern_scale: 1,
        contrast: 0.08,
        sharpen: 0.6,
        auto_levels: true,
        grayscale: true,
        ink: SolidInk::OFF,
    },
    Preset {
        id: "editorial-print",
        name: "Editorial Gallery Print",
        description: "Silky Ostromoukhov variable-coefficient diffusion on warm archival newsprint",
        tags: &["editorial", "print", "monochrome", "refined"],
        algorithm: Algorithm::Ostromoukhov,
        palette: PresetPalette::Builtin("newsprint"),
        color_space: ColorSpace::Oklab,
        serpentine: true,
        strength: 1.0,
        pixel_size: 1,
        pattern_scale: 1,
        contrast: 0.06,
        sharpen: 0.25,
        auto_levels: true,
        grayscale: true,
        ink: SolidInk::OFF,
    },
    Preset {
        id: "film-stipple",
        name: "Filmic Blue-Noise Stipple",
        description: "Artifact-free 64x64 Void-and-Cluster blue noise in India ink and cream",
        tags: &["stipple", "modern", "editorial", "organic"],
        algorithm: Algorithm::BlueNoise,
        palette: PresetPalette::Builtin("ink-cream"),
        color_space: ColorSpace::Oklab,
        serpentine: false,
        strength: 1.0,
        pixel_size: 1,
        pattern_scale: 1,
        contrast: 0.08,
        sharpen: 0.2,
        auto_levels: true,
        grayscale: true,
        ink: SolidInk::OFF,
    },
    Preset {
        id: "risograph",
        name: "Risograph Federal Blue",
        description: "Crisp Stucki error diffusion in soy cobalt blue on warm cream paper stock",
        tags: &["risograph", "print", "duotone", "poster"],
        algorithm: Algorithm::Stucki,
        palette: PresetPalette::Builtin("risograph-blue"),
        color_space: ColorSpace::Oklab,
        serpentine: true,
        strength: 1.0,
        pixel_size: 1,
        pattern_scale: 1,
        contrast: 0.1,
        sharpen: 0.35,
        auto_levels: true,
        grayscale: true,
        ink: SolidInk::OFF,
    },
    Preset {
        id: "risograph-red",
        name: "Risograph Vermilion",
        description: "High-impact red Risograph print with Stucki grain on warm uncoated stock",
        tags: &["risograph", "print", "duotone", "bold"],
        algorithm: Algorithm::Stucki,
        palette: PresetPalette::Builtin("risograph-red"),
        color_space: ColorSpace::Oklab,
        serpentine: true,
        strength: 1.0,
        pixel_size: 1,
        pattern_scale: 1,
        contrast: 0.12,
        sharpen: 0.4,
        auto_levels: true,
        grayscale: true,
        ink: SolidInk::OFF,
    },
    Preset {
        id: "risograph-duo",
        name: "Risograph Two-Drum Overprint",
        description: "Cobalt blue and fluorescent pink two-color Risograph zine look",
        tags: &["risograph", "print", "vivid", "poster"],
        algorithm: Algorithm::FloydSteinberg,
        palette: PresetPalette::Builtin("risograph-duo"),
        color_space: ColorSpace::Oklab,
        serpentine: true,
        strength: 1.0,
        pixel_size: 2,
        pattern_scale: 1,
        contrast: 0.1,
        sharpen: 0.3,
        auto_levels: true,
        grayscale: false,
        ink: SolidInk::OFF,
    },
    Preset {
        id: "gameboy",
        name: "Game Boy DMG",
        description: "Authentic 4-shade olive LCD with Bayer 4x4 crosshatch and chunky 3px pixels",
        tags: &["retro", "handheld", "pixel-art", "4-color"],
        algorithm: Algorithm::Bayer4,
        palette: PresetPalette::Builtin("gameboy"),
        color_space: ColorSpace::Oklab,
        serpentine: false,
        strength: 1.0,
        pixel_size: 3,
        pattern_scale: 1,
        contrast: 0.12,
        sharpen: 0.25,
        auto_levels: true,
        grayscale: true,
        ink: SolidInk::OFF,
    },
    Preset {
        id: "crt-amber",
        name: "Amber Phosphor CRT",
        description: "Warm P3 amber terminal monitor with 8x8 Bayer screen and chunky pixels",
        tags: &["crt", "retro", "dark", "terminal"],
        algorithm: Algorithm::Bayer8,
        palette: PresetPalette::Builtin("amber-crt"),
        color_space: ColorSpace::Oklab,
        serpentine: false,
        strength: 1.0,
        pixel_size: 2,
        pattern_scale: 1,
        contrast: 0.1,
        sharpen: 0.2,
        auto_levels: true,
        grayscale: true,
        ink: SolidInk::OFF,
    },
    Preset {
        id: "phosphor",
        name: "Green Phosphor Terminal",
        description: "Horizontal scanline etching in glowing P1 green phosphor",
        tags: &["crt", "retro", "dark", "scanlines"],
        algorithm: Algorithm::HorizontalLines,
        palette: PresetPalette::Builtin("phosphor-green"),
        color_space: ColorSpace::Oklab,
        serpentine: false,
        strength: 1.0,
        pixel_size: 2,
        pattern_scale: 1,
        contrast: 0.12,
        sharpen: 0.2,
        auto_levels: true,
        grayscale: true,
        ink: SolidInk::OFF,
    },
    Preset {
        id: "blueprint",
        name: "Architectural Blueprint",
        description: "Sharp Atkinson cyanotype blueprint in Prussian blue and chalk white",
        tags: &["technical", "duotone", "editorial", "blue"],
        algorithm: Algorithm::Atkinson,
        palette: PresetPalette::Builtin("blueprint"),
        color_space: ColorSpace::Oklab,
        serpentine: false,
        strength: 1.0,
        pixel_size: 1,
        pattern_scale: 1,
        contrast: 0.1,
        sharpen: 0.7,
        auto_levels: true,
        grayscale: true,
        ink: SolidInk::OFF,
    },
    Preset {
        id: "halftone-zine",
        name: "Halftone Punk Zine",
        description: "Bold 45-degree clustered-dot halftone screen on high-contrast newsprint",
        tags: &["halftone", "print", "zine", "bold"],
        algorithm: Algorithm::Halftone,
        palette: PresetPalette::Builtin("newsprint"),
        color_space: ColorSpace::Oklab,
        serpentine: false,
        strength: 1.05,
        pixel_size: 1,
        pattern_scale: 1,
        contrast: 0.18,
        sharpen: 0.4,
        auto_levels: true,
        grayscale: true,
        ink: SolidInk::OFF,
    },
    Preset {
        id: "manga",
        name: "Manga Screentone",
        description: "Solid black ink outlines and shadows over a fine halftone screentone, with clean white highlights",
        tags: &["manga", "comic", "halftone", "ink", "print", "bold"],
        algorithm: Algorithm::Halftone,
        palette: PresetPalette::Builtin("bw"),
        color_space: ColorSpace::Oklab,
        serpentine: false,
        strength: 1.0,
        pixel_size: 1,
        pattern_scale: 1,
        contrast: 0.15,
        sharpen: 0.4,
        auto_levels: false,
        grayscale: true,
        ink: SolidInk {
            ink_below: Some(0.22),
            paper_above: Some(0.92),
            ink_lines: Some(0.5),
        },
    },
    Preset {
        id: "woodcut",
        name: "Woodcut Engraving",
        description: "Diagonal engraving lines in Japanese sumi ink, vermilion, and washi paper",
        tags: &["engraving", "print", "artistic", "lines"],
        algorithm: Algorithm::DiagonalLines,
        palette: PresetPalette::Builtin("vermilion-paper"),
        color_space: ColorSpace::Oklab,
        serpentine: false,
        strength: 1.0,
        pixel_size: 1,
        pattern_scale: 1,
        contrast: 0.14,
        sharpen: 0.4,
        auto_levels: true,
        grayscale: false,
        ink: SolidInk::OFF,
    },
    Preset {
        id: "lo-fi-photo",
        name: "Lo-Fi Adaptive Photo",
        description: "Automatically extracts 8 perceptual colors from the image and dithers cleanly",
        tags: &["photo", "adaptive", "color", "web"],
        algorithm: Algorithm::FloydSteinberg,
        palette: PresetPalette::Adaptive(8),
        color_space: ColorSpace::Oklab,
        serpentine: true,
        strength: 0.95,
        pixel_size: 2,
        pattern_scale: 1,
        contrast: 0.05,
        sharpen: 0.2,
        auto_levels: false,
        grayscale: false,
        ink: SolidInk::OFF,
    },
    Preset {
        id: "vapor-mesh",
        name: "Vaporwave Synth Mesh",
        description: "Neon cyber-magenta Bayer 4x4 crosshatch built for hero gradients and dark UIs",
        tags: &["neon", "web", "dark", "gradient"],
        algorithm: Algorithm::Bayer4,
        palette: PresetPalette::Builtin("cyber-magenta"),
        color_space: ColorSpace::Oklab,
        serpentine: false,
        strength: 1.0,
        pixel_size: 2,
        pattern_scale: 1,
        contrast: 0.08,
        sharpen: 0.0,
        auto_levels: false,
        grayscale: false,
        ink: SolidInk::OFF,
    },
    Preset {
        id: "pico8",
        name: "PICO-8 Fantasy Console",
        description: "Vibrant 16-color PICO-8 pixel art with Bayer 4x4 dithering",
        tags: &["retro", "pixel-art", "16-color", "vibrant"],
        algorithm: Algorithm::Bayer4,
        palette: PresetPalette::Builtin("pico8"),
        color_space: ColorSpace::Oklab,
        serpentine: false,
        strength: 0.95,
        pixel_size: 3,
        pattern_scale: 1,
        contrast: 0.08,
        sharpen: 0.2,
        auto_levels: false,
        grayscale: false,
        ink: SolidInk::OFF,
    },
];
