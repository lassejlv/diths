//! Saved local presets: project (`.dith/presets/`) and user (`~/.config/dith/presets/`) storage,
//! and preset lookup that checks them before the built-ins.

use std::collections::BTreeMap;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};

use dith_core::preset::{Preset, all_presets, preset_by_name};
use dith_core::preset::{PresetStoreError, UnknownPresetError};
use dith_core::recipe::{DitherRecipe, PaletteSpec, RecipeError};
use serde::{Deserialize, Serialize};

/// Environment variable allowing agents/tests to specify an extra highest-priority preset directory.
pub(crate) const PRESETS_DIR_ENV: &str = "DITH_PRESETS_DIR";

/// Resolve a preset slug to its recipe, checking saved local presets before the built-ins.
///
/// Local lookup order: `$DITH_PRESETS_DIR` -> `.dith/presets/` -> `~/.config/dith/presets/` -> built-in.
///
/// # Errors
/// Returns [`RecipeError::UnknownPreset`] if the preset slug is not recognized.
pub(crate) fn resolve_recipe(name: &str) -> Result<DitherRecipe, RecipeError> {
    Ok(resolve_preset(name)?.recipe)
}

/// Where to store or manage a local preset.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, clap::ValueEnum,
)]
#[serde(rename_all = "kebab-case")]
pub enum PresetScope {
    /// Save inside the current workspace at `.dith/presets/<name>.json`.
    #[default]
    Project,
    /// Save globally for the current user at `~/.config/dith/presets/<name>.json`.
    User,
}

/// Origin of a discovered preset.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, clap::ValueEnum)]
#[serde(rename_all = "kebab-case")]
pub enum PresetSource {
    /// Loaded from `$DITH_PRESETS_DIR`.
    Env,
    /// Loaded from `.dith/presets/` in the current project.
    Project,
    /// Loaded from the user's config directory (`~/.config/dith/presets/`).
    User,
    /// Built into `dith`.
    Builtin,
}

impl PresetSource {
    #[must_use]
    pub const fn id(self) -> &'static str {
        match self {
            Self::Env => "env",
            Self::Project => "project",
            Self::User => "user",
            Self::Builtin => "builtin",
        }
    }
}

/// Persistent JSON representation of a locally saved preset.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SavedPreset {
    pub id: String,
    pub name: String,
    pub description: String,
    #[serde(default)]
    pub tags: Vec<String>,
    pub recipe: DitherRecipe,
}

/// Unified summary for both built-in and saved local presets (used in `list`, `preset list`, `capabilities`).
#[derive(Debug, Clone, Serialize)]
pub struct PresetSummary {
    pub id: String,
    pub name: String,
    pub description: String,
    pub tags: Vec<String>,
    pub source: PresetSource,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub algorithm: &'static str,
    pub recipe: DitherRecipe,
}

/// Normalize and validate a preset slug (`[a-z0-9-]`, 1..=64 chars, no leading/trailing hyphens).
///
/// # Errors
/// Returns [`PresetStoreError::InvalidName`] if the slug is empty, too long, or contains illegal characters.
pub(crate) fn normalize_preset_slug(raw: &str) -> Result<String, PresetStoreError> {
    let slug = raw.trim().to_ascii_lowercase().replace(['_', ' '], "-");
    let valid = !slug.is_empty()
        && slug.len() <= 64
        && !slug.starts_with('-')
        && !slug.ends_with('-')
        && slug
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if !valid {
        return Err(PresetStoreError::InvalidName {
            name: raw.to_string(),
        });
    }
    Ok(slug)
}

/// Return the project-local preset directory (`.dith/presets` in CWD).
#[must_use]
pub(crate) fn project_presets_dir() -> PathBuf {
    PathBuf::from(".dith").join("presets")
}

/// Return the user-global preset directory (`$XDG_CONFIG_HOME/dith/presets` or `~/.config/dith/presets`).
#[must_use]
pub(crate) fn user_presets_dir() -> Option<PathBuf> {
    if let Some(xdg) = env::var_os("XDG_CONFIG_HOME")
        && !xdg.is_empty()
    {
        return Some(PathBuf::from(xdg).join("dith").join("presets"));
    }
    if let Some(home) = env::var_os("HOME")
        && !home.is_empty()
    {
        return Some(
            PathBuf::from(home)
                .join(".config")
                .join("dith")
                .join("presets"),
        );
    }
    if let Some(appdata) = env::var_os("APPDATA")
        && !appdata.is_empty()
    {
        return Some(PathBuf::from(appdata).join("dith").join("presets"));
    }
    None
}

/// Return the target directory for saving/deleting a preset given scope or explicit `--dir`.
///
/// # Errors
/// Returns [`PresetStoreError::NoUserConfigDir`] when `PresetScope::User` is chosen and no config root is set.
pub(crate) fn target_preset_dir(
    scope: PresetScope,
    custom_dir: Option<&Path>,
) -> Result<PathBuf, PresetStoreError> {
    if let Some(dir) = custom_dir {
        return Ok(dir.to_path_buf());
    }
    if let Some(env_dir) = env::var_os(PRESETS_DIR_ENV)
        && !env_dir.is_empty()
        && scope == PresetScope::Project
    {
        return Ok(PathBuf::from(env_dir));
    }
    match scope {
        PresetScope::Project => Ok(project_presets_dir()),
        PresetScope::User => user_presets_dir().ok_or(PresetStoreError::NoUserConfigDir),
    }
}

/// Ordered search directories for local presets (highest priority first).
#[must_use]
pub(crate) fn search_preset_dirs() -> Vec<(PresetSource, PathBuf)> {
    let mut dirs = Vec::new();
    if let Some(env_dir) = env::var_os(PRESETS_DIR_ENV)
        && !env_dir.is_empty()
    {
        dirs.push((PresetSource::Env, PathBuf::from(env_dir)));
    }
    dirs.push((PresetSource::Project, project_presets_dir()));
    if let Some(user_dir) = user_presets_dir() {
        dirs.push((PresetSource::User, user_dir));
    }
    dirs
}

/// Overwrite behavior when saving a local preset file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum OverwritePolicy {
    #[default]
    Replace,
    NoClobber,
}

/// Parameters for persisting a local preset to disk.
#[derive(Debug, Clone)]
pub struct SavePresetRequest<'a> {
    pub slug: &'a str,
    pub title: Option<&'a str>,
    pub description: Option<&'a str>,
    pub tags: Vec<String>,
    pub recipe: DitherRecipe,
    pub scope: PresetScope,
    pub custom_dir: Option<&'a Path>,
    pub overwrite: OverwritePolicy,
}

/// Save a local preset as pretty JSON to disk, creating parent directories automatically.
///
/// # Errors
/// Returns an error if the slug is invalid, `--no-clobber` blocks overwrite, or disk I/O fails.
pub(crate) fn save_local_preset(
    req: SavePresetRequest<'_>,
) -> Result<(SavedPreset, PathBuf, PresetSource), PresetStoreError> {
    let id = normalize_preset_slug(req.slug)?;
    let dir = target_preset_dir(req.scope, req.custom_dir)?;
    let path = dir.join(format!("{id}.json"));

    if req.overwrite == OverwritePolicy::NoClobber && path.exists() {
        return Err(PresetStoreError::AlreadyExists {
            name: id,
            path: path.display().to_string(),
        });
    }

    let mut recipe = req.recipe;
    recipe.preset = Some(id.clone());
    // A preset is a reusable style: overlay files belong to one picture, so only their inking stays.
    recipe.overlay.layers.clear();
    let name = req
        .title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map_or_else(|| title_case_slug(&id), ToString::to_string);
    let description = req
        .description
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map_or_else(
            || {
                format!(
                    "Saved local preset ({}, {})",
                    recipe.dither.algorithm.id(),
                    match &recipe.palette {
                        PaletteSpec::Builtin(p) => p.clone(),
                        PaletteSpec::Colors(c) => format!("{} custom colors", c.len()),
                        PaletteSpec::File(p) => p.display().to_string(),
                        PaletteSpec::Adaptive(n) => format!("auto-{n}"),
                    }
                )
            },
            ToString::to_string,
        );

    let saved = SavedPreset {
        id,
        name,
        description,
        tags: req.tags,
        recipe,
    };

    fs::create_dir_all(&dir).map_err(|source| PresetStoreError::Io {
        path: dir.display().to_string(),
        source,
    })?;
    let json = serde_json::to_string_pretty(&saved).map_err(|e| PresetStoreError::Parse {
        path: path.display().to_string(),
        reason: e.to_string(),
    })?;
    fs::write(&path, format!("{json}\n")).map_err(|source| PresetStoreError::Io {
        path: path.display().to_string(),
        source,
    })?;

    let source = if req.custom_dir.is_some()
        || (req.scope == PresetScope::Project && env::var_os(PRESETS_DIR_ENV).is_some())
    {
        PresetSource::Env
    } else {
        match req.scope {
            PresetScope::Project => PresetSource::Project,
            PresetScope::User => PresetSource::User,
        }
    };

    Ok((saved, path, source))
}

/// Delete a saved local preset file.
///
/// # Errors
/// Returns an error if the slug is invalid, the preset file does not exist, or deletion fails.
pub(crate) fn delete_local_preset(
    slug_raw: &str,
    scope: PresetScope,
    custom_dir: Option<&Path>,
) -> Result<(String, PathBuf), PresetStoreError> {
    let id = normalize_preset_slug(slug_raw)?;
    let dir = target_preset_dir(scope, custom_dir)?;
    let path = dir.join(format!("{id}.json"));
    if !path.exists() {
        return Err(PresetStoreError::NotFound {
            name: id,
            scope: dir.display().to_string(),
        });
    }
    fs::remove_file(&path).map_err(|source| PresetStoreError::Io {
        path: path.display().to_string(),
        source,
    })?;
    Ok((id, path))
}

/// Look up a preset across local directories first (env -> project -> user), then built-ins.
///
/// # Errors
/// Returns [`UnknownPresetError`] if no local or built-in preset matches `name`.
pub(crate) fn resolve_preset(name: &str) -> Result<PresetSummary, UnknownPresetError> {
    let key = name.trim().to_ascii_lowercase().replace(['_', ' '], "-");

    for (source, dir) in search_preset_dirs() {
        let candidate = dir.join(format!("{key}.json"));
        if candidate.is_file()
            && let Ok(saved) = load_saved_preset_file(&candidate)
        {
            return Ok(PresetSummary {
                id: saved.id,
                name: saved.name,
                description: saved.description,
                tags: saved.tags,
                source,
                path: Some(candidate.display().to_string()),
                algorithm: saved.recipe.dither.algorithm.id(),
                recipe: saved.recipe,
            });
        }
    }

    let builtin = preset_by_name(&key).map_err(|_| UnknownPresetError {
        name: name.to_string(),
        valid: all_preset_ids(),
    })?;
    Ok(builtin_to_summary(builtin))
}

/// List all available presets (merging local presets over built-ins of the same slug).
#[must_use]
pub(crate) fn list_all_presets() -> Vec<PresetSummary> {
    let mut by_id: BTreeMap<String, PresetSummary> = BTreeMap::new();

    // Insert built-ins first so local overrides replace them cleanly while preserving ordering.
    for p in all_presets() {
        let summary = builtin_to_summary(p);
        by_id.insert(summary.id.clone(), summary);
    }

    // Walk search dirs from lowest priority (User) to highest priority (Env).
    for (source, dir) in search_preset_dirs().into_iter().rev() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        let mut paths: Vec<PathBuf> = entries
            .filter_map(Result::ok)
            .map(|e| e.path())
            .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("json"))
            .collect();
        paths.sort();

        for path in paths {
            if let Ok(saved) = load_saved_preset_file(&path) {
                let summary = PresetSummary {
                    id: saved.id.clone(),
                    name: saved.name,
                    description: saved.description,
                    tags: saved.tags,
                    source,
                    path: Some(path.display().to_string()),
                    algorithm: saved.recipe.dither.algorithm.id(),
                    recipe: saved.recipe,
                };
                by_id.insert(saved.id, summary);
            }
        }
    }

    // Sort local presets before built-ins so agent-created presets appear prominently.
    let mut list: Vec<PresetSummary> = by_id.into_values().collect();
    list.sort_by(|a, b| {
        let rank = |s: PresetSource| match s {
            PresetSource::Env => 0,
            PresetSource::Project => 1,
            PresetSource::User => 2,
            PresetSource::Builtin => 3,
        };
        rank(a.source)
            .cmp(&rank(b.source))
            .then_with(|| a.id.cmp(&b.id))
    });
    list
}

fn load_saved_preset_file(path: &Path) -> Result<SavedPreset, PresetStoreError> {
    let raw = fs::read_to_string(path).map_err(|source| PresetStoreError::Io {
        path: path.display().to_string(),
        source,
    })?;
    let mut saved: SavedPreset =
        serde_json::from_str(&raw).map_err(|e| PresetStoreError::Parse {
            path: path.display().to_string(),
            reason: e.to_string(),
        })?;
    if saved.id.trim().is_empty()
        && let Some(stem) = path.file_stem().and_then(|s| s.to_str())
    {
        saved.id = stem.to_string();
    }
    saved.recipe.preset = Some(saved.id.clone());
    Ok(saved)
}

fn builtin_to_summary(p: &Preset) -> PresetSummary {
    PresetSummary {
        id: p.id.to_string(),
        name: p.name.to_string(),
        description: p.description.to_string(),
        tags: p.tags.iter().map(|t| (*t).to_string()).collect(),
        source: PresetSource::Builtin,
        path: None,
        algorithm: p.algorithm.id(),
        recipe: p.to_recipe(),
    }
}

fn title_case_slug(slug: &str) -> String {
    slug.split('-')
        .filter(|part| !part.is_empty())
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                Some(first) => {
                    let mut s = first.to_uppercase().to_string();
                    s.push_str(chars.as_str());
                    s
                }
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Return all valid preset slugs (both saved local presets and built-ins) for error hints.
#[must_use]
pub(crate) fn all_preset_ids() -> Vec<String> {
    list_all_presets().into_iter().map(|p| p.id).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use dith_core::Algorithm;
    use dith_core::color::Rgb;
    use dith_core::recipe::PaletteSpec;
    use tempfile::TempDir;

    #[test]
    fn slug_validation_blocks_path_traversal() {
        assert_eq!(
            normalize_preset_slug("Brand_Hero 1").unwrap(),
            "brand-hero-1"
        );
        assert!(normalize_preset_slug("../escape").is_err());
        assert!(normalize_preset_slug("a/b").is_err());
        assert!(normalize_preset_slug("").is_err());
        assert!(normalize_preset_slug("-leading").is_err());
    }

    #[test]
    fn save_load_and_delete_local_preset_round_trip() {
        let dir = TempDir::new().unwrap();
        let mut recipe = DitherRecipe::default();
        recipe.dither.algorithm = Algorithm::BlueNoise;
        recipe.palette =
            PaletteSpec::Colors(vec![Rgb::from_u32(0x111111), Rgb::from_u32(0xF5EFE6)]);

        let (saved, path, _) = save_local_preset(SavePresetRequest {
            slug: "brand-stipple",
            title: Some("Brand Stipple"),
            description: Some("Hero texture"),
            tags: vec!["brand".into(), "web".into()],
            recipe: recipe.clone(),
            scope: PresetScope::Project,
            custom_dir: Some(dir.path()),
            overwrite: OverwritePolicy::NoClobber,
        })
        .unwrap();
        assert!(path.exists());
        assert_eq!(saved.id, "brand-stipple");

        // No-clobber rejects duplicate save.
        assert!(
            save_local_preset(SavePresetRequest {
                slug: "brand-stipple",
                title: None,
                description: None,
                tags: vec![],
                recipe,
                scope: PresetScope::Project,
                custom_dir: Some(dir.path()),
                overwrite: OverwritePolicy::NoClobber,
            })
            .is_err()
        );

        let loaded = load_saved_preset_file(&path).unwrap();
        assert_eq!(loaded.recipe.dither.algorithm, Algorithm::BlueNoise);
        assert_eq!(loaded.name, "Brand Stipple");

        let (deleted_id, deleted_path) =
            delete_local_preset("brand-stipple", PresetScope::Project, Some(dir.path())).unwrap();
        assert_eq!(deleted_id, "brand-stipple");
        assert!(!deleted_path.exists());
    }
}
