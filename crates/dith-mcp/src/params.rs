//! Tool arguments shared by `apply`, `generate` and `animate`, named after the CLI flags
//! (`--pixel-size` is `pixel_size`), and their resolution into a [`DitherRecipe`].

use std::collections::BTreeMap;

use dith_core::color::{ColorSpace, Rgb};
use dith_core::dither::Algorithm;
use dith_core::palette::Palette;
use dith_core::preprocess::{AlphaMode, FitMode, plan_dimensions};
use dith_core::recipe::{DitherRecipe, PaletteSpec};
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::Value;

use crate::config::Limits;
use crate::error::ToolError;

/// Dithering, palette and tone flags, layered like the CLI: `preset` first, explicit values on top.
#[derive(Debug, Clone, Default, PartialEq, Deserialize, JsonSchema)]
pub struct DitherParams {
    /// Start from a curated built-in preset; any other argument overrides the preset's value.
    /// Call `list` with kind "presets" for descriptions.
    #[serde(default)]
    #[schemars(schema_with = "schema::preset")]
    pub preset: Option<String>,

    /// Dithering algorithm. Call `list` with kind "algorithms" for what each one looks like.
    #[serde(default)]
    #[schemars(schema_with = "schema::algorithm")]
    pub algorithm: Option<Algorithm>,

    /// Built-in palette id (or gray2..gray64). Call `list` with kind "palettes" for the colors.
    #[serde(default)]
    #[schemars(schema_with = "schema::palette")]
    pub palette: Option<String>,

    /// Custom palette as comma-separated hex colors, e.g. "#111111,#f5efe6". Wins over `palette`.
    #[serde(default)]
    pub colors: Option<String>,

    /// Extract N colors from the image itself with Oklab k-means++ (2..=64). Wins over `palette`.
    #[serde(default)]
    #[schemars(range(min = 2, max = 64))]
    pub auto_palette: Option<usize>,

    /// Color space for error diffusion and nearest-color matching.
    #[serde(default)]
    #[schemars(schema_with = "schema::color_space")]
    pub color_space: Option<ColorSpace>,

    /// Dither / diffusion strength multiplier (default 1.0).
    #[serde(default)]
    #[schemars(range(min = 0.0, max = 1.5))]
    pub strength: Option<f32>,

    /// Serpentine scanline alternation for error diffusion (default true).
    #[serde(default)]
    pub serpentine: Option<bool>,

    /// Midtone threshold bias: negative darker, positive lighter.
    #[serde(default)]
    #[schemars(range(min = -0.5, max = 0.5))]
    pub bias: Option<f32>,

    /// Deterministic jitter amplitude that softens grid patterns or banding.
    #[serde(default)]
    #[schemars(range(min = 0.0, max = 0.5))]
    pub noise: Option<f32>,

    /// Scale multiplier for ordered, halftone and blue-noise screen cells.
    #[serde(default)]
    #[schemars(range(min = 1, max = 32))]
    pub pattern_scale: Option<u32>,

    /// Deterministic seed for blue-noise, random, noise and auto-palette.
    #[serde(default)]
    pub seed: Option<u64>,

    /// Tones darker than this luminance become solid ink, the darkest palette color (0 = off).
    #[serde(default)]
    #[schemars(range(min = 0.0, max = 1.0))]
    pub ink_below: Option<f32>,

    /// Tones lighter than this luminance stay clean paper, the lightest palette color (1 = off).
    #[serde(default)]
    #[schemars(range(min = 0.0, max = 1.0))]
    pub paper_above: Option<f32>,

    /// Draw the source's outlines as solid ink; higher picks up fainter lines (0 = off).
    #[serde(default)]
    #[schemars(range(min = 0.0, max = 1.0))]
    pub ink_lines: Option<f32>,

    /// Chunky pixel block size: downscale by N, dither, then nearest-upscale.
    #[serde(default)]
    #[schemars(range(min = 1, max = 64))]
    pub pixel_size: Option<u32>,

    /// Target output width in pixels.
    #[serde(default)]
    #[schemars(range(min = 1))]
    pub width: Option<u32>,

    /// Target output height in pixels.
    #[serde(default)]
    #[schemars(range(min = 1))]
    pub height: Option<u32>,

    /// Cap the longest output side to N pixels, keeping the aspect ratio.
    #[serde(default)]
    #[schemars(range(min = 1))]
    pub max_dim: Option<u32>,

    /// Uniform resize multiplier, e.g. 0.5 or 2.0.
    #[serde(default)]
    #[schemars(range(min = 0.01, max = 16.0))]
    pub scale: Option<f32>,

    /// How to fit when both `width` and `height` are set.
    #[serde(default)]
    #[schemars(schema_with = "schema::fit")]
    pub fit: Option<FitMode>,

    /// Brightness adjustment before dithering.
    #[serde(default)]
    #[schemars(range(min = -1.0, max = 1.0))]
    pub brightness: Option<f32>,

    /// Contrast adjustment before dithering.
    #[serde(default)]
    #[schemars(range(min = -1.0, max = 1.0))]
    pub contrast: Option<f32>,

    /// Gamma exponent before dithering (<1 brightens midtones).
    #[serde(default)]
    #[schemars(range(min = 0.1, max = 5.0))]
    pub gamma: Option<f32>,

    /// Saturation multiplier (0 = grayscale, 1 = neutral, 2 = vivid).
    #[serde(default)]
    #[schemars(range(min = 0.0, max = 3.0))]
    pub saturation: Option<f32>,

    /// Unsharp-mask edge sharpening before dithering.
    #[serde(default)]
    #[schemars(range(min = 0.0, max = 5.0))]
    pub sharpen: Option<f32>,

    /// Gaussian blur sigma before dithering.
    #[serde(default)]
    #[schemars(range(min = 0.0, max = 20.0))]
    pub blur: Option<f32>,

    /// Stretch the luminance histogram (1st..99th percentile) before dithering; false overrides a preset.
    #[serde(default)]
    pub auto_levels: Option<bool>,

    /// Convert to perceptual grayscale before dithering; false keeps color under a monochrome preset.
    #[serde(default)]
    pub grayscale: Option<bool>,

    /// Invert tonal values before dithering.
    #[serde(default)]
    pub invert: Option<bool>,

    /// How to treat transparency.
    #[serde(default)]
    #[schemars(schema_with = "schema::alpha_mode")]
    pub alpha_mode: Option<AlphaMode>,

    /// Background hex color used when `alpha_mode` is "flatten" (default "#ffffff").
    #[serde(default)]
    pub background: Option<String>,
}

impl DitherParams {
    /// Whether any argument sets the output size.
    #[must_use]
    pub const fn sets_size(&self) -> bool {
        self.width.is_some()
            || self.height.is_some()
            || self.max_dim.is_some()
            || self.scale.is_some()
    }

    /// Resolve the arguments into a validated recipe. For `procedural` sources a preset's photo
    /// preparation (auto-levels, contrast, sharpen) is dropped, as `dith generate` does.
    ///
    /// # Errors
    /// Returns [`ToolError`] for an unknown preset or palette, bad colors, or out-of-range values.
    pub fn recipe(&self, procedural: bool) -> Result<DitherRecipe, ToolError> {
        let mut recipe = match &self.preset {
            Some(name) => {
                let mut r = DitherRecipe::from_builtin_preset(name)?;
                if procedural {
                    r.strip_photo_prep();
                }
                r
            }
            None => DitherRecipe::default(),
        };

        if let Some(spec) = &self.colors {
            recipe.palette = PaletteSpec::Colors(hex_colors("colors", spec)?);
        } else if let Some(n) = self.auto_palette {
            recipe.palette = PaletteSpec::Adaptive(n);
        } else if let Some(name) = &self.palette {
            recipe.palette = PaletteSpec::Builtin(name.clone());
        }

        let d = &mut recipe.dither;
        set(&mut d.algorithm, self.algorithm);
        set(&mut d.color_space, self.color_space);
        set(&mut d.strength, self.strength);
        set(&mut d.serpentine, self.serpentine);
        set(&mut d.bias, self.bias);
        set(&mut d.noise, self.noise);
        set(&mut d.pattern_scale, self.pattern_scale);
        set(&mut d.seed, self.seed);
        d.ink.ink_below = self.ink_below.or(d.ink.ink_below);
        d.ink.paper_above = self.paper_above.or(d.ink.paper_above);
        d.ink.ink_lines = self.ink_lines.or(d.ink.ink_lines);

        let p = &mut recipe.preprocess;
        set(&mut p.pixel_size, self.pixel_size);
        p.width = self.width.or(p.width);
        p.height = self.height.or(p.height);
        p.max_dim = self.max_dim.or(p.max_dim);
        p.scale = self.scale.or(p.scale);
        set(&mut p.fit, self.fit);
        set(&mut p.brightness, self.brightness);
        set(&mut p.contrast, self.contrast);
        set(&mut p.gamma, self.gamma);
        set(&mut p.saturation, self.saturation);
        set(&mut p.sharpen, self.sharpen);
        set(&mut p.blur, self.blur);
        set(&mut p.auto_levels, self.auto_levels);
        set(&mut p.grayscale, self.grayscale);
        set(&mut p.invert, self.invert);
        set(&mut p.alpha_mode, self.alpha_mode);
        if let Some(hex) = &self.background {
            p.background = hex.parse::<Rgb>().map_err(|e| {
                ToolError::invalid(
                    format!("background: {e}"),
                    "Pass a hex color such as \"#ffffff\".",
                )
            })?;
        }
        if let Some(scale) = p.scale
            && !(0.01..=16.0).contains(&scale)
        {
            return Err(ToolError::invalid(
                format!("invalid argument 'scale': must be in 0.01..=16.0 (got {scale})"),
                "Pass a resize multiplier such as 0.5 or 2.0.",
            ));
        }
        for (field, value) in [
            ("width", p.width),
            ("height", p.height),
            ("max_dim", p.max_dim),
        ] {
            if value == Some(0) {
                return Err(ToolError::invalid(
                    format!("invalid argument '{field}': must be at least 1"),
                    "Pass a size in pixels, or leave it out.",
                ));
            }
        }

        recipe.validate()?;
        recipe.validate_static_palette()?;
        Ok(recipe)
    }
}

/// Most colors accepted in `colors` or `stops`. Larger palettes lose the engine's nearest-color
/// grid and fall back to a linear scan per pixel, so a long list could pin a render worker for
/// hours.
pub const MAX_HEX_COLORS: usize = 256;

/// Parse a hex color list for `field`, refusing more than [`MAX_HEX_COLORS`] colors.
///
/// # Errors
/// Returns [`ToolError`] for bad hex colors, fewer than two colors, or too many.
pub fn hex_colors(field: &str, spec: &str) -> Result<Vec<Rgb>, ToolError> {
    let count = spec
        .split(|c: char| c == ',' || c.is_whitespace())
        .filter(|s| !s.is_empty())
        .count();
    if count > MAX_HEX_COLORS {
        return Err(ToolError::too_large(
            format!("'{field}' has {count} colors; this server accepts at most {MAX_HEX_COLORS}"),
            format!("Pass at most {MAX_HEX_COLORS} hex colors."),
        ));
    }
    Ok(Palette::from_hex_list(spec)?.colors().to_vec())
}

fn set<T>(slot: &mut T, value: Option<T>) {
    if let Some(v) = value {
        *slot = v;
    }
}

/// Refuse arguments no tool parameter claimed, so a misspelt flag fails instead of being ignored.
///
/// # Errors
/// Returns [`ToolError`] naming the unknown arguments.
pub fn reject_unknown(extra: &BTreeMap<String, Value>) -> Result<(), ToolError> {
    if extra.is_empty() {
        return Ok(());
    }
    let names: Vec<&str> = extra.keys().map(String::as_str).collect();
    Err(ToolError::invalid(
        format!("unknown argument(s): {}", names.join(", ")),
        "Use the parameter names from the tool's input schema (CLI flags in snake_case, e.g. pixel_size).",
    ))
}

/// Fit a still render inside the output limits. When no size argument was given, a large source is
/// scaled down to fit (and `Some(note)` says so); an explicit size that is too large is an error.
///
/// # Errors
/// Returns [`ToolError`] when explicit size arguments ask for more than the limits allow.
pub fn fit_still_output(
    recipe: &mut DitherRecipe,
    source: (u32, u32),
    explicit_size: bool,
    limits: &Limits,
) -> Result<Option<String>, ToolError> {
    let fits = |(w, h): (u32, u32)| {
        w.max(h) <= limits.max_output_dim && u64::from(w) * u64::from(h) <= limits.max_output_pixels
    };
    let planned = plan_dimensions(source.0, source.1, &recipe.preprocess);
    if fits(planned) {
        return Ok(None);
    }
    if !explicit_size {
        let (w, h) = (f64::from(planned.0.max(1)), f64::from(planned.1.max(1)));
        let by_side = f64::from(limits.max_output_dim) / w.max(h);
        let by_area = (limits.max_output_pixels as f64 / (w * h)).sqrt();
        let longest = (w.max(h) * by_side.min(by_area)).floor().max(1.0) as u32;
        recipe.preprocess.max_dim = Some(longest);
        let resized = plan_dimensions(source.0, source.1, &recipe.preprocess);
        if fits(resized) {
            return Ok(Some(format!(
                "source {}x{} was scaled to {}x{} to fit the server's output limit ({} px longest side, {} MP)",
                source.0,
                source.1,
                resized.0,
                resized.1,
                limits.max_output_dim,
                limits.max_output_pixels as f64 / 1e6
            )));
        }
    }
    Err(ToolError::too_large(
        format!(
            "output would be {}x{}; this server renders at most {} px on the longest side and {} MP",
            planned.0,
            planned.1,
            limits.max_output_dim,
            limits.max_output_pixels as f64 / 1e6
        ),
        "Lower width, height, max_dim or scale.",
    ))
}

/// Enum schemas built from dith-core's own catalogs, so they never drift from what the engine accepts.
pub mod schema {
    use clap::ValueEnum;
    use schemars::{Schema, SchemaGenerator, json_schema};
    use serde_json::json;

    fn strings(values: &[String]) -> Schema {
        json_schema!({ "type": "string", "enum": values })
    }

    /// Schema of an optional enum argument: one of `values`, or null (the same as leaving it out).
    fn optional(values: &[String]) -> Schema {
        let mut with_null: Vec<serde_json::Value> = values.iter().map(|v| json!(v)).collect();
        with_null.push(serde_json::Value::Null);
        json_schema!({ "type": ["string", "null"], "enum": with_null })
    }

    /// Accepted spellings of a clap value enum (identical to the serde kebab-case names).
    #[must_use]
    pub fn value_enum_ids<T: ValueEnum>() -> Vec<String> {
        T::value_variants()
            .iter()
            .filter_map(ValueEnum::to_possible_value)
            .map(|v| v.get_name().to_string())
            .collect()
    }

    #[must_use]
    pub fn preset(_: &mut SchemaGenerator) -> Schema {
        optional(
            &dith_core::preset::preset_ids()
                .into_iter()
                .map(String::from)
                .collect::<Vec<_>>(),
        )
    }

    #[must_use]
    pub fn algorithm(_: &mut SchemaGenerator) -> Schema {
        optional(&value_enum_ids::<dith_core::Algorithm>())
    }

    #[must_use]
    pub fn palette(_: &mut SchemaGenerator) -> Schema {
        let ids: Vec<String> = dith_core::palette::builtin_palette_ids()
            .into_iter()
            .map(String::from)
            .collect();
        json_schema!({
            "anyOf": [
                { "type": "string", "enum": ids },
                { "type": "string", "pattern": "^gray([2-9]|[1-5][0-9]|6[0-4])$" },
                { "type": "null" }
            ]
        })
    }

    #[must_use]
    pub fn color_space(_: &mut SchemaGenerator) -> Schema {
        optional(&value_enum_ids::<dith_core::ColorSpace>())
    }

    #[must_use]
    pub fn fit(_: &mut SchemaGenerator) -> Schema {
        optional(&value_enum_ids::<dith_core::preprocess::FitMode>())
    }

    #[must_use]
    pub fn alpha_mode(_: &mut SchemaGenerator) -> Schema {
        optional(&value_enum_ids::<dith_core::preprocess::AlphaMode>())
    }

    /// Procedural patterns that need no shape files (inflate does, so it stays CLI-only).
    #[must_use]
    pub fn pattern_ids() -> Vec<String> {
        dith_core::Pattern::ALL
            .iter()
            .filter(|p| **p != dith_core::Pattern::Inflate)
            .map(|p| p.id().to_string())
            .collect()
    }

    #[must_use]
    pub fn pattern(_: &mut SchemaGenerator) -> Schema {
        strings(&pattern_ids())
    }

    #[must_use]
    pub fn easing(_: &mut SchemaGenerator) -> Schema {
        optional(&value_enum_ids::<dith_core::animate::Easing>())
    }

    #[must_use]
    pub fn temporal(_: &mut SchemaGenerator) -> Schema {
        optional(&value_enum_ids::<dith_core::animate::TemporalMode>())
    }
}

#[cfg(test)]
mod tests {
    use dith_core::Pattern;
    use dith_core::animate::{Easing, TemporalMode};
    use serde::de::DeserializeOwned;
    use serde_json::json;

    use super::*;

    fn params(v: Value) -> DitherParams {
        serde_json::from_value(v).unwrap()
    }

    fn all_ids_deserialize<T: DeserializeOwned + clap::ValueEnum>() {
        for id in schema::value_enum_ids::<T>() {
            serde_json::from_value::<T>(Value::String(id.clone()))
                .unwrap_or_else(|e| panic!("{id} does not deserialize: {e}"));
        }
    }

    #[test]
    fn schema_enum_ids_match_serde_names() {
        all_ids_deserialize::<Algorithm>();
        all_ids_deserialize::<ColorSpace>();
        all_ids_deserialize::<FitMode>();
        all_ids_deserialize::<AlphaMode>();
        all_ids_deserialize::<Easing>();
        all_ids_deserialize::<TemporalMode>();
        for id in schema::pattern_ids() {
            serde_json::from_value::<Pattern>(Value::String(id)).unwrap();
        }
        assert!(!schema::pattern_ids().contains(&"inflate".to_string()));
    }

    #[test]
    fn empty_params_give_the_default_recipe() {
        assert_eq!(
            params(json!({})).recipe(false).unwrap(),
            DitherRecipe::default()
        );
    }

    #[test]
    fn explicit_values_override_the_preset() {
        let r = params(json!({ "preset": "mac-classic", "algorithm": "bayer4", "contrast": 0.3, "auto_levels": false }))
            .recipe(false)
            .unwrap();
        assert_eq!(r.preset.as_deref(), Some("mac-classic"));
        assert_eq!(r.dither.algorithm, Algorithm::Bayer4);
        assert!((r.preprocess.contrast - 0.3).abs() < f32::EPSILON);
        assert!(!r.preprocess.auto_levels);
        let base = DitherRecipe::from_builtin_preset("mac-classic").unwrap();
        assert_eq!(r.palette, base.palette);
    }

    #[test]
    fn palette_priority_is_colors_then_auto_palette_then_palette() {
        let r =
            params(json!({ "palette": "gameboy", "auto_palette": 4, "colors": "#000000,#ffffff" }))
                .recipe(false)
                .unwrap();
        assert!(matches!(r.palette, PaletteSpec::Colors(ref c) if c.len() == 2));
        let r = params(json!({ "palette": "gameboy", "auto_palette": 4 }))
            .recipe(false)
            .unwrap();
        assert_eq!(r.palette, PaletteSpec::Adaptive(4));
        let r = params(json!({ "palette": "gray7" })).recipe(false).unwrap();
        assert_eq!(r.palette, PaletteSpec::Builtin("gray7".into()));
    }

    #[test]
    fn procedural_recipes_drop_photo_prep() {
        let photo = params(json!({ "preset": "mac-classic" }))
            .recipe(false)
            .unwrap();
        let generated = params(json!({ "preset": "mac-classic" }))
            .recipe(true)
            .unwrap();
        assert!(photo.preprocess.sharpen > 0.0);
        assert!(generated.preprocess.sharpen.abs() < f32::EPSILON);
    }

    #[test]
    fn bad_values_report_cli_error_codes() {
        let code = |v: Value| params(v).recipe(false).unwrap_err().code;
        assert_eq!(code(json!({ "preset": "nope" })), "UNKNOWN_PRESET");
        assert_eq!(code(json!({ "palette": "nope" })), "UNKNOWN_PALETTE");
        assert_eq!(
            code(json!({ "colors": "#zzzzzz,#000" })),
            "INVALID_HEX_COLOR"
        );
        assert_eq!(code(json!({ "strength": 9.0 })), "INVALID_ARGUMENT");
        assert_eq!(code(json!({ "scale": 100.0 })), "INVALID_ARGUMENT");
        assert_eq!(code(json!({ "width": 0 })), "INVALID_ARGUMENT");
        assert_eq!(code(json!({ "background": "white" })), "INVALID_ARGUMENT");
    }

    #[test]
    fn colors_are_capped() {
        let list = |n: usize| {
            (0..n)
                .map(|i| format!("#{i:06x}"))
                .collect::<Vec<_>>()
                .join(",")
        };
        let r = params(json!({ "colors": list(MAX_HEX_COLORS) }))
            .recipe(false)
            .unwrap();
        assert!(matches!(r.palette, PaletteSpec::Colors(ref c) if c.len() == MAX_HEX_COLORS));
        let err = params(json!({ "colors": list(MAX_HEX_COLORS + 1) }))
            .recipe(false)
            .unwrap_err();
        assert_eq!(err.code, "LIMIT_EXCEEDED");
        assert!(err.message.contains("colors"));
    }

    #[test]
    fn unknown_enum_values_fail_to_deserialize() {
        assert!(serde_json::from_value::<DitherParams>(json!({ "algorithm": "sparkle" })).is_err());
    }

    #[test]
    fn unknown_arguments_are_named() {
        let mut extra = BTreeMap::new();
        extra.insert("pixelsize".to_string(), json!(4));
        let err = reject_unknown(&extra).unwrap_err();
        assert!(err.message.contains("pixelsize"));
        assert!(reject_unknown(&BTreeMap::new()).is_ok());
    }

    #[test]
    fn large_sources_are_scaled_to_fit_unless_size_is_explicit() {
        let limits = Limits {
            max_output_dim: 1000,
            max_output_pixels: 500_000,
            ..Limits::default()
        };
        let mut recipe = DitherRecipe::default();
        assert_eq!(
            fit_still_output(&mut recipe, (800, 600), false, &limits).unwrap(),
            None
        );

        let note = fit_still_output(&mut recipe, (4000, 1000), false, &limits).unwrap();
        assert!(note.is_some());
        let (w, h) = plan_dimensions(4000, 1000, &recipe.preprocess);
        assert!(
            w <= 1000 && u64::from(w) * u64::from(h) <= 500_000,
            "{w}x{h}"
        );

        let mut recipe = DitherRecipe::default();
        let note = fit_still_output(&mut recipe, (3000, 3000), false, &limits).unwrap();
        assert!(note.is_some());
        let (w, h) = plan_dimensions(3000, 3000, &recipe.preprocess);
        assert!(u64::from(w) * u64::from(h) <= 500_000, "{w}x{h}");

        let mut recipe = DitherRecipe::default();
        recipe.preprocess.width = Some(1200);
        let err = fit_still_output(&mut recipe, (800, 600), true, &limits).unwrap_err();
        assert_eq!(err.code, "LIMIT_EXCEEDED");
    }
}
