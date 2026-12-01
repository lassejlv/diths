//! Serializable dithering recipes and pipeline execution.

use std::borrow::Cow;
use std::path::PathBuf;
use std::time::Instant;

use anyhow::Result;
use image::RgbaImage;
use serde::{Deserialize, Serialize};

use crate::color::Rgb;
use crate::dither::{DitherOptions, dither_image};
use crate::encode::ExportOptions;
pub use crate::error::RecipeError;
use crate::histogram::{ColorUsage, color_histogram};
use crate::overlay::{OverlayOptions, apply_overlays};
use crate::palette::{Palette, extract_adaptive_palette};
use crate::preprocess::{PreprocessOptions, finalize_image, prepare};

/// Declarative palette selector inside a [`DitherRecipe`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", content = "value", rename_all = "kebab-case")]
pub enum PaletteSpec {
    /// Named built-in palette (e.g. `"bw"`, `"newsprint"`, `"gameboy"`, `"gray6"`).
    Builtin(String),
    /// Explicit list of hex colors.
    Colors(Vec<Rgb>),
    /// Load colors from a `.hex`, `.gpl`, or `.json` file on disk.
    File(PathBuf),
    /// Adaptively extract `N` perceptual colors from the input image via Oklab k-means++.
    Adaptive(usize),
}

impl Default for PaletteSpec {
    fn default() -> Self {
        Self::Builtin("bw".to_string())
    }
}

/// Complete, self-contained, JSON-serializable dithering recipe.
///
/// Agents can emit this with `--emit-recipe` and replay or tweak it with `--recipe <path|->`.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct DitherRecipe {
    pub preset: Option<String>,
    pub palette: PaletteSpec,
    pub dither: DitherOptions,
    pub preprocess: PreprocessOptions,
    pub export: ExportOptions,
    /// Ink overlays composited after dithering (absent from JSON when unset).
    #[serde(skip_serializing_if = "OverlayOptions::is_off")]
    pub overlay: OverlayOptions,
}

impl DitherRecipe {
    /// Drop photo-oriented preparation (auto-levels, contrast boost, sharpening) that presets tune
    /// for real photographs. Procedural sources are already clean and full-range, and those steps
    /// would clip their highlights into flat patches.
    pub const fn strip_photo_prep(&mut self) {
        self.preprocess.auto_levels = false;
        self.preprocess.contrast = 0.0;
        self.preprocess.sharpen = 0.0;
    }

    /// Validate numeric parameter bounds before running expensive image work.
    ///
    /// # Errors
    /// Returns [`RecipeError::Validation`] if any field falls outside its legal domain.
    pub fn validate(&self) -> Result<(), RecipeError> {
        if !(0.0..=1.5).contains(&self.dither.strength) {
            return Err(RecipeError::Validation {
                field: "strength",
                reason: format!("must be in 0.0..=1.5 (got {})", self.dither.strength),
            });
        }
        if !(-0.5..=0.5).contains(&self.dither.bias) {
            return Err(RecipeError::Validation {
                field: "bias",
                reason: format!("must be in -0.5..=0.5 (got {})", self.dither.bias),
            });
        }
        if !(0.0..=0.5).contains(&self.dither.noise) {
            return Err(RecipeError::Validation {
                field: "noise",
                reason: format!("must be in 0.0..=0.5 (got {})", self.dither.noise),
            });
        }
        if self.dither.pattern_scale == 0 || self.dither.pattern_scale > 32 {
            return Err(RecipeError::Validation {
                field: "pattern-scale",
                reason: format!("must be in 1..=32 (got {})", self.dither.pattern_scale),
            });
        }
        if self.preprocess.pixel_size == 0 || self.preprocess.pixel_size > 64 {
            return Err(RecipeError::Validation {
                field: "pixel-size",
                reason: format!("must be in 1..=64 (got {})", self.preprocess.pixel_size),
            });
        }
        if !(-1.0..=1.0).contains(&self.preprocess.brightness) {
            return Err(RecipeError::Validation {
                field: "brightness",
                reason: format!("must be in -1.0..=1.0 (got {})", self.preprocess.brightness),
            });
        }
        if !(-1.0..=1.0).contains(&self.preprocess.contrast) {
            return Err(RecipeError::Validation {
                field: "contrast",
                reason: format!("must be in -1.0..=1.0 (got {})", self.preprocess.contrast),
            });
        }
        if !(0.1..=5.0).contains(&self.preprocess.gamma) {
            return Err(RecipeError::Validation {
                field: "gamma",
                reason: format!("must be in 0.1..=5.0 (got {})", self.preprocess.gamma),
            });
        }
        if !(0.0..=3.0).contains(&self.preprocess.saturation) {
            return Err(RecipeError::Validation {
                field: "saturation",
                reason: format!("must be in 0.0..=3.0 (got {})", self.preprocess.saturation),
            });
        }
        if !(0.0..=5.0).contains(&self.preprocess.sharpen) {
            return Err(RecipeError::Validation {
                field: "sharpen",
                reason: format!("must be in 0.0..=5.0 (got {})", self.preprocess.sharpen),
            });
        }
        if !(0.0..=20.0).contains(&self.preprocess.blur) {
            return Err(RecipeError::Validation {
                field: "blur",
                reason: format!("must be in 0.0..=20.0 (got {})", self.preprocess.blur),
            });
        }
        let ink = &self.dither.ink;
        for (field, value) in [
            ("ink-below", ink.ink_below),
            ("paper-above", ink.paper_above),
            ("ink-lines", ink.ink_lines),
        ] {
            if let Some(v) = value
                && !(0.0..=1.0).contains(&v)
            {
                return Err(RecipeError::Validation {
                    field,
                    reason: format!("must be in 0.0..=1.0 (got {v})"),
                });
            }
        }
        if let PaletteSpec::Adaptive(n) = self.palette
            && !(2..=64).contains(&n)
        {
            return Err(RecipeError::Validation {
                field: "auto-palette",
                reason: format!("must be in 2..=64 (got {n})"),
            });
        }
        Ok(())
    }

    /// Resolve the palette specification into a concrete [`Palette`] for a prepared image.
    ///
    /// # Errors
    /// Returns [`RecipeError::Palette`] if the palette cannot be loaded or parsed.
    pub fn resolve_palette(&self, img: &RgbaImage) -> Result<Palette, RecipeError> {
        let palette = match &self.palette {
            PaletteSpec::Builtin(name) => Palette::by_name(name)?,
            PaletteSpec::Colors(colors) => {
                Palette::new("custom", "Custom hex color palette", colors.clone())?
            }
            PaletteSpec::File(path) => Palette::from_file(path)?,
            PaletteSpec::Adaptive(count) => {
                extract_adaptive_palette(img, *count, self.dither.seed)?
            }
        };
        Ok(palette)
    }

    /// Validate a non-adaptive palette eagerly (used in `--dry-run`).
    ///
    /// # Errors
    /// Returns [`RecipeError::Palette`] if the static palette is invalid.
    pub fn validate_static_palette(&self) -> Result<Option<Vec<String>>, RecipeError> {
        match &self.palette {
            PaletteSpec::Builtin(name) => Ok(Some(Palette::by_name(name)?.hex_colors())),
            PaletteSpec::Colors(colors) => Ok(Some(
                Palette::new("custom", "Custom hex color palette", colors.clone())?.hex_colors(),
            )),
            PaletteSpec::File(path) => Ok(Some(Palette::from_file(path)?.hex_colors())),
            PaletteSpec::Adaptive(_) => Ok(None),
        }
    }
}

/// Output of running the core dithering pipeline on an in-memory image.
#[derive(Debug, Clone)]
pub struct PipelineOutput {
    pub image: RgbaImage,
    pub palette: Palette,
    pub source_width: u32,
    pub source_height: u32,
    pub working_width: u32,
    pub working_height: u32,
    pub output_width: u32,
    pub output_height: u32,
    pub histogram: Vec<ColorUsage>,
    pub elapsed_ms: u128,
}

/// Execute preprocessing -> palette resolution -> dithering -> finalization on `src`.
///
/// # Errors
/// Returns an error if recipe validation or palette resolution fails.
pub fn run_pipeline(src: &RgbaImage, recipe: &DitherRecipe) -> Result<PipelineOutput, RecipeError> {
    pipeline(Cow::Borrowed(src), recipe)
}

/// [`run_pipeline`] on an image the caller no longer needs: when no resize is planned the
/// pipeline works in `src`'s buffer instead of a copy. The output is identical.
///
/// # Errors
/// Returns an error if recipe validation or palette resolution fails.
pub fn run_pipeline_owned(
    src: RgbaImage,
    recipe: &DitherRecipe,
) -> Result<PipelineOutput, RecipeError> {
    pipeline(Cow::Owned(src), recipe)
}

fn pipeline(src: Cow<'_, RgbaImage>, recipe: &DitherRecipe) -> Result<PipelineOutput, RecipeError> {
    let started = Instant::now();
    recipe.validate()?;
    let source_width = src.width();
    let source_height = src.height();

    let prepared = prepare(src, &recipe.preprocess);
    let working_width = prepared.working.width();
    let working_height = prepared.working.height();

    let palette = recipe.resolve_palette(&prepared.working)?;
    let dithered = dither_image(&prepared.working, &palette, &recipe.dither);
    let mut final_img = finalize_image(dithered, &prepared, &recipe.preprocess);
    apply_overlays(
        &mut final_img,
        &recipe.overlay,
        &palette,
        recipe.preprocess.pixel_size,
    )?;
    let histogram = color_histogram(&final_img);

    Ok(PipelineOutput {
        output_width: final_img.width(),
        output_height: final_img.height(),
        image: final_img,
        palette,
        source_width,
        source_height,
        working_width,
        working_height,
        histogram,
        elapsed_ms: started.elapsed().as_millis(),
    })
}

#[cfg(test)]
mod tests {
    use image::Rgba;

    use super::*;
    use crate::preset::all_presets;

    fn illustration() -> RgbaImage {
        RgbaImage::from_fn(160, 120, |x, y| {
            let v = if (70..74).contains(&x) || (30..33).contains(&y) {
                10
            } else if x < 30 {
                25
            } else {
                (60 + x + y / 2).min(255) as u8
            };
            Rgba([v, v, v, 255])
        })
    }

    #[test]
    fn recipes_without_ink_fields_parse_as_off_and_serialize_without_them() {
        let json = serde_json::to_string(&DitherRecipe::default()).unwrap();
        for key in ["ink_below", "paper_above", "ink_lines", "overlay"] {
            assert!(!json.contains(key), "default recipe JSON has {key}: {json}");
        }
        let parsed: DitherRecipe = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed, DitherRecipe::default());

        for preset in all_presets().iter().filter(|p| p.id != "manga") {
            assert_eq!(
                preset.ink,
                crate::ink::SolidInk::OFF,
                "preset {}",
                preset.id
            );
        }
    }

    #[test]
    fn ink_fields_round_trip_and_reject_out_of_range_values() {
        let recipe = DitherRecipe::from_builtin_preset("manga").unwrap();
        let json = serde_json::to_string(&recipe).unwrap();
        assert!(json.contains("\"ink_below\":0.22"), "{json}");
        assert_eq!(serde_json::from_str::<DitherRecipe>(&json).unwrap(), recipe);

        for (field, value) in [
            ("ink-below", -0.1),
            ("paper-above", 1.5),
            ("ink-lines", 2.0),
        ] {
            let mut bad = recipe.clone();
            match field {
                "ink-below" => bad.dither.ink.ink_below = Some(value),
                "paper-above" => bad.dither.ink.paper_above = Some(value),
                _ => bad.dither.ink.ink_lines = Some(value),
            }
            let err = bad.validate().unwrap_err();
            assert_eq!(err.code(), "INVALID_ARGUMENT");
            assert!(
                matches!(&err, RecipeError::Validation { field: f, reason } if *f == field && reason.contains("0.0..=1.0")),
                "{err}"
            );
        }
    }

    #[test]
    fn manga_renders_deterministically_with_solid_ink_and_clean_paper() {
        let src = illustration();
        let recipe = DitherRecipe::from_builtin_preset("manga").unwrap();
        let first = run_pipeline(&src, &recipe).unwrap().image;
        let second = run_pipeline(&src, &recipe).unwrap().image;
        assert_eq!(first.as_raw(), second.as_raw());

        let black = |x, y| first.get_pixel(x, y).0 == [0, 0, 0, 255];
        assert!(
            (0..20).all(|x| black(x, 60)),
            "dark shadow should be solid ink"
        );
        assert!(
            (40..120).all(|y| black(71, y)),
            "outline should be solid ink"
        );
        assert!((150..160).all(|x| first.get_pixel(x, 110).0 == [255, 255, 255, 255]));
    }
}
