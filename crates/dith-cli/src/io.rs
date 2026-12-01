//! Loading input images, choosing output formats and destinations, and writing rendered output.

use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use dith_core::animate::AnimFrame;
use dith_core::encode::{
    ExportOptions, KittyOptions, OutputFormat, encode_optimized_png_bytes, encode_png_bytes,
    render_kitty,
};
use dith_core::input::{decode_image_bytes, load_image};
use dith_core::preprocess::PreprocessOptions;
use dith_core::recipe::RecipeError;
use image::RgbaImage;
use rayon::prelude::*;

/// Write encoded bytes to disk, creating parent directories automatically.
///
/// # Errors
/// Returns an error if directories cannot be created or the file cannot be written.
pub(crate) fn write_output_file(path: &Path, bytes: &[u8]) -> Result<()> {
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent)
            .with_context(|| format!("creating parent directory '{}'", parent.display()))?;
    }
    fs::write(path, bytes).with_context(|| format!("writing output file '{}'", path.display()))
}

/// Write numbered PNG frames (`frame_0001.png`, ...) into `dir` and return their written paths.
/// With `optimize`, each frame is encoded with [`encode_optimized_png_bytes`].
///
/// # Errors
/// Returns an error if directory creation, PNG encoding, or file writing fails.
pub(crate) fn write_frames_directory(
    frames: &[AnimFrame],
    dir: &Path,
    optimize: bool,
) -> Result<Vec<PathBuf>> {
    fs::create_dir_all(dir)
        .with_context(|| format!("creating frames directory '{}'", dir.display()))?;

    let encoded: Result<Vec<(PathBuf, Vec<u8>)>> = frames
        .par_iter()
        .enumerate()
        .map(|(i, frame)| {
            let path = dir.join(format!("frame_{:04}.png", i + 1));
            let bytes = if optimize {
                encode_optimized_png_bytes(&frame.image)?
            } else {
                encode_png_bytes(&frame.image)?
            };
            Ok((path, bytes))
        })
        .collect();
    let encoded = encoded?;

    let mut paths = Vec::with_capacity(encoded.len());
    for (path, bytes) in encoded {
        write_output_file(&path, &bytes)?;
        paths.push(path);
    }
    Ok(paths)
}

/// Load an input image (or '-' for stdin). SVG input is rasterized at the size `plan` asks for.
pub(crate) fn load_input_image(path: &Path, plan: Option<&PreprocessOptions>) -> Result<RgbaImage> {
    if path.as_os_str() == "-" {
        let mut buf = Vec::new();
        io::stdin()
            .read_to_end(&mut buf)
            .context("reading input image bytes from stdin")?;
        decode_image_bytes(&buf, plan).context("decoding input image from stdin")
    } else {
        load_image(path, plan)
    }
}

/// Image files (PNG, GIF, JPEG, WebP, BMP, TIFF, SVG) directly inside `dir`, in name order.
pub(crate) fn list_image_files(dir: &Path) -> Result<Vec<std::path::PathBuf>> {
    let mut files: Vec<_> = std::fs::read_dir(dir)
        .with_context(|| format!("reading directory '{}'", dir.display()))?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| {
            p.extension().and_then(|e| e.to_str()).is_some_and(|e| {
                [
                    "png", "gif", "jpg", "jpeg", "webp", "bmp", "tif", "tiff", "svg",
                ]
                .contains(&e.to_ascii_lowercase().as_str())
            })
        })
        .collect();
    files.sort();
    if files.is_empty() {
        return Err(RecipeError::Validation {
            field: "frames",
            reason: format!("'{}' holds no image files", dir.display()),
        }
        .into());
    }
    Ok(files)
}

pub(crate) fn resolve_output_format(
    output: Option<&Path>,
    explicit: Option<OutputFormat>,
    view: bool,
) -> Result<OutputFormat, RecipeError> {
    if let Some(fmt) = explicit {
        return Ok(fmt);
    }
    match output {
        Some(path) if path.as_os_str() != "-" => Ok(OutputFormat::infer_from_path(path)),
        Some(_) => Ok(OutputFormat::Png),
        None if view => Ok(OutputFormat::Kitty),
        None => Err(RecipeError::Validation {
            field: "output",
            reason: "pass -o <path>, -o - (stdout), --view, or --format kitty|braille|ascii|svg"
                .to_string(),
        }),
    }
}

/// Encode `img` in `format`, adding the terminal context core leaves out: Kitty output gets tmux
/// passthrough when running inside tmux.
pub(crate) fn encode_output(
    img: &RgbaImage,
    format: OutputFormat,
    export: &ExportOptions,
) -> Result<Vec<u8>> {
    if format == OutputFormat::Kitty {
        let opts = KittyOptions {
            cols: export.view_cols.or(export.text_width),
            rows: export.view_rows,
            tmux_passthrough: crate::terminal::tmux_passthrough(),
            ..KittyOptions::default()
        };
        return Ok(render_kitty(img, opts)?.into_bytes());
    }
    dith_core::encode_image(img, format, export)
}

pub(crate) fn ensure_output_destination(
    output: Option<&Path>,
    format: OutputFormat,
    no_clobber: bool,
    dry_run: bool,
) -> Result<(), RecipeError> {
    if output.is_none() && !format.is_text() {
        return Err(RecipeError::Validation {
            field: "output",
            reason: format!(
                "binary format '{}' requires -o <path> (or -o - for stdout)",
                format.id()
            ),
        });
    }
    if no_clobber
        && !dry_run
        && let Some(path) = output
        && path.as_os_str() != "-"
        && path.exists()
    {
        return Err(RecipeError::OutputExists {
            path: path.display().to_string(),
        });
    }
    Ok(())
}

pub(crate) fn write_destination(
    output: Option<&Path>,
    bytes: &[u8],
    format: OutputFormat,
    as_json: bool,
) -> Result<usize> {
    match output {
        Some(path) if path.as_os_str() == "-" => {
            if !as_json {
                let mut stdout = io::stdout().lock();
                stdout
                    .write_all(bytes)
                    .context("writing output to stdout")?;
                stdout.flush().context("flushing stdout")?;
            }
            Ok(bytes.len())
        }
        Some(path) => {
            write_output_file(path, bytes)?;
            Ok(bytes.len())
        }
        None => {
            if format.is_text() && !as_json {
                let mut stdout = io::stdout().lock();
                stdout
                    .write_all(bytes)
                    .context("writing text output to stdout")?;
                stdout.flush().context("flushing stdout")?;
            }
            Ok(bytes.len())
        }
    }
}
