//! Errors returned across the pipeline, with machine-readable codes and fix suggestions.

use thiserror::Error;

use crate::palette::{PaletteError, builtin_palette_ids};

/// Error returned when an unknown preset name is requested.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
#[error("unknown preset '{name}'")]
pub struct UnknownPresetError {
    pub name: String,
    /// Every preset slug that would have resolved, for the error's `valid_values`.
    pub valid: Vec<String>,
}

/// Error returned when saving, loading, or deleting local presets fails.
#[derive(Debug, Error)]
pub enum PresetStoreError {
    #[error("invalid preset name '{name}': use 1..=64 ASCII letters, digits, or hyphens")]
    InvalidName { name: String },
    #[error("local preset '{name}' already exists at '{path}' (omit --no-clobber to replace it)")]
    AlreadyExists { name: String, path: String },
    #[error("local preset '{name}' not found in {scope}")]
    NotFound { name: String, scope: String },
    #[error("cannot determine user config directory (set XDG_CONFIG_HOME or HOME)")]
    NoUserConfigDir,
    #[error("failed to read/write preset '{path}': {source}")]
    Io {
        path: String,
        #[source]
        source: std::io::Error,
    },
    #[error("failed to parse saved preset '{path}': {reason}")]
    Parse { path: String, reason: String },
}

/// Structured domain error carrying an agent-friendly machine code and recovery hints.
#[derive(Debug, Error)]
pub enum RecipeError {
    #[error("{0}")]
    UnknownPreset(#[from] UnknownPresetError),
    #[error("{0}")]
    PresetStore(#[from] PresetStoreError),
    #[error("{0}")]
    Palette(#[from] PaletteError),
    #[error("invalid argument '{field}': {reason}")]
    Validation { field: &'static str, reason: String },
    #[error("output file already exists at '{path}' (pass --overwrite to replace it)")]
    OutputExists { path: String },
    #[error("failed to parse JSON recipe: {0}")]
    InvalidRecipeJson(String),
    #[error("cannot use {kind} '{path}': {reason}")]
    InvalidAsset {
        kind: &'static str,
        path: String,
        reason: String,
    },
}

impl RecipeError {
    /// Machine-readable error code for JSON envelopes.
    #[must_use]
    pub const fn code(&self) -> &'static str {
        match self {
            Self::UnknownPreset(_) => "UNKNOWN_PRESET",
            Self::PresetStore(PresetStoreError::InvalidName { .. }) => "INVALID_PRESET_NAME",
            Self::PresetStore(PresetStoreError::AlreadyExists { .. }) => "PRESET_ALREADY_EXISTS",
            Self::PresetStore(PresetStoreError::NotFound { .. }) => "PRESET_NOT_FOUND",
            Self::PresetStore(PresetStoreError::NoUserConfigDir) => "NO_USER_CONFIG_DIR",
            Self::PresetStore(PresetStoreError::Io { .. }) => "PRESET_IO_ERROR",
            Self::PresetStore(PresetStoreError::Parse { .. }) => "PRESET_PARSE_ERROR",
            Self::Palette(PaletteError::UnknownPalette { .. }) => "UNKNOWN_PALETTE",
            Self::Palette(PaletteError::TooFewColors { .. }) => "PALETTE_TOO_FEW_COLORS",
            Self::Palette(PaletteError::InvalidColor(_)) => "INVALID_HEX_COLOR",
            Self::Palette(PaletteError::Io { .. }) => "PALETTE_IO_ERROR",
            Self::Palette(PaletteError::ParseFile { .. }) => "PALETTE_PARSE_ERROR",
            Self::Validation { .. } => "INVALID_ARGUMENT",
            Self::OutputExists { .. } => "OUTPUT_EXISTS",
            Self::InvalidRecipeJson(_) => "INVALID_RECIPE_JSON",
            Self::InvalidAsset { .. } => "INVALID_ASSET",
        }
    }

    /// Suggested recovery hint for agents.
    #[must_use]
    pub fn suggestion(&self) -> String {
        match self {
            Self::UnknownPreset(_) => {
                "Run `dith list presets --json` (or `dith preset list --json`) to inspect built-in and saved local presets."
                    .to_string()
            }
            Self::PresetStore(PresetStoreError::InvalidName { .. }) => {
                "Use a slug like 'brand-hero' or 'editorial-v2' (lowercase letters, digits, hyphens)."
                    .to_string()
            }
            Self::PresetStore(PresetStoreError::AlreadyExists { .. }) => {
                "Omit --no-clobber to update the existing local preset, or choose a new name."
                    .to_string()
            }
            Self::PresetStore(PresetStoreError::NotFound { .. }) => {
                "Run `dith preset list --json` to see saved presets and their scope (project vs user)."
                    .to_string()
            }
            Self::PresetStore(
                PresetStoreError::NoUserConfigDir
                | PresetStoreError::Io { .. }
                | PresetStoreError::Parse { .. },
            ) => "Check directory permissions or pass --dir <PATH> / --scope project.".to_string(),
            Self::Palette(PaletteError::UnknownPalette { .. }) => {
                "Run `dith list palettes --json`, use `grayN` (e.g. gray4), or pass --colors \"#111,#eee\"."
                    .to_string()
            }
            Self::Palette(PaletteError::TooFewColors { .. }) => {
                "Provide at least 2 distinct colors.".to_string()
            }
            Self::Palette(PaletteError::InvalidColor(_)) => {
                "Use hex format like #111111, #f5efe6, or shorthand #000.".to_string()
            }
            Self::OutputExists { .. } => {
                "Pass --overwrite to replace the existing file or choose a new -o path.".to_string()
            }
            Self::InvalidAsset { .. } => {
                "Check the path exists and is a valid SVG or raster image (PNG, GIF, WebP, ...).".to_string()
            }
            Self::Validation { .. } | Self::InvalidRecipeJson(_) => {
                "Run `dith capabilities` to inspect valid parameter names and value ranges."
                    .to_string()
            }
            Self::Palette(PaletteError::Io { .. } | PaletteError::ParseFile { .. }) => {
                "Supported palette files are .hex/.txt (hex colors), .gpl (GIMP Palette), and .json (array of hex strings)."
                    .to_string()
            }
        }
    }

    /// Valid enum/slug options when applicable.
    #[must_use]
    pub fn valid_values(&self) -> Option<Vec<String>> {
        match self {
            Self::UnknownPreset(e) => Some(e.valid.clone()),
            Self::Palette(PaletteError::UnknownPalette { .. }) => Some(
                builtin_palette_ids()
                    .into_iter()
                    .map(ToString::to_string)
                    .collect(),
            ),
            _ => None,
        }
    }
}
