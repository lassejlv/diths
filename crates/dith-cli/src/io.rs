//! Writing rendered output to disk.

use std::fs;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use dith_core::animate::AnimFrame;
use dith_core::encode::{encode_optimized_png_bytes, encode_png_bytes};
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
