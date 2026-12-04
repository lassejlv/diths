//! Animation sources: procedural frames, decoded GIF/APNG/WebP frames, ping-pong and holds.

use std::fs::File;
use std::io::BufReader;
use std::path::Path;
use std::sync::Arc;

use anyhow::{Context, Result};
use image::AnimationDecoder;
use image::codecs::gif::GifDecoder;
use image::codecs::png::PngDecoder;
use image::codecs::webp::WebPDecoder;
use rayon::prelude::*;

use super::{AnimFrame, ProceduralMotion};
use crate::generate::{GenerateOptions, generate_pattern};

/// Generate seamlessly looping procedural frames in parallel with easing, cycles, and phase offset.
#[must_use]
pub fn generate_procedural_frames(
    base_opts: &GenerateOptions,
    motion: ProceduralMotion,
) -> Vec<AnimFrame> {
    let count = motion.frame_count.max(1);
    let delay_ms = (1000 / motion.fps.clamp(1, 60)).max(16);

    (0..count)
        .into_par_iter()
        .map(|i| {
            let linear_t = i as f32 / count as f32;
            let eased = motion.easing.apply(linear_t, motion.easing_steps);
            let directed = if motion.reverse { 1.0 - eased } else { eased };
            let mut opts = base_opts.clone();
            opts.phase = (motion.phase_offset + directed * motion.cycles).rem_euclid(1.0);
            AnimFrame {
                image: Arc::new(generate_pattern(&opts)),
                delay_ms,
            }
        })
        .collect()
}

/// Decode all composited RGBA frames and per-frame delays from an animated GIF file.
///
/// # Errors
/// Returns an error if the file cannot be opened or decoded as a GIF.
pub fn decode_gif_frames(
    path: &Path,
    override_fps: Option<u32>,
    max_frames: Option<usize>,
) -> Result<Vec<AnimFrame>> {
    let file =
        File::open(path).with_context(|| format!("opening animated GIF '{}'", path.display()))?;
    let decoder = GifDecoder::new(BufReader::new(file))
        .with_context(|| format!("decoding GIF header of '{}'", path.display()))?;
    let raw_frames = decoder
        .into_frames()
        .collect_frames()
        .with_context(|| format!("decoding GIF frames of '{}'", path.display()))?;

    Ok(convert_image_frames(raw_frames, override_fps, max_frames))
}

/// Auto-detect and decode multi-frame animations from GIF, APNG (`.apng` / animated `.png`), or
/// animated WebP files. Returns `Ok(None)` if the file is a single static frame or non-animated format.
///
/// # Errors
/// Returns an error if an explicitly animated container cannot be opened or decoded.
pub fn decode_animated_frames(
    path: &Path,
    override_fps: Option<u32>,
    max_frames: Option<usize>,
) -> Result<Option<Vec<AnimFrame>>> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase);

    match ext.as_deref() {
        Some("gif") => {
            let frames = decode_gif_frames(path, override_fps, max_frames)?;
            Ok((frames.len() > 1).then_some(frames))
        }
        Some("apng" | "png") => {
            let file =
                File::open(path).with_context(|| format!("opening PNG '{}'", path.display()))?;
            let decoder = PngDecoder::new(BufReader::new(file))
                .with_context(|| format!("decoding PNG header of '{}'", path.display()))?;
            if !decoder.is_apng().unwrap_or(false) {
                return Ok(None);
            }
            let apng = decoder
                .apng()
                .with_context(|| format!("opening APNG stream of '{}'", path.display()))?;
            let raw_frames = apng
                .into_frames()
                .collect_frames()
                .with_context(|| format!("decoding APNG frames of '{}'", path.display()))?;
            let frames = convert_image_frames(raw_frames, override_fps, max_frames);
            Ok((frames.len() > 1).then_some(frames))
        }
        Some("webp") => {
            let file =
                File::open(path).with_context(|| format!("opening WebP '{}'", path.display()))?;
            let decoder = WebPDecoder::new(BufReader::new(file))
                .with_context(|| format!("decoding WebP header of '{}'", path.display()))?;
            if !decoder.has_animation() {
                return Ok(None);
            }
            let raw_frames = decoder
                .into_frames()
                .collect_frames()
                .with_context(|| format!("decoding WebP frames of '{}'", path.display()))?;
            let frames = convert_image_frames(raw_frames, override_fps, max_frames);
            Ok((frames.len() > 1).then_some(frames))
        }
        _ => Ok(None),
    }
}

fn convert_image_frames(
    raw_frames: Vec<image::Frame>,
    override_fps: Option<u32>,
    max_frames: Option<usize>,
) -> Vec<AnimFrame> {
    let limit = max_frames.unwrap_or(usize::MAX).max(1);
    let override_delay = override_fps.map(|f| (1000 / f.clamp(1, 60)).max(16));

    raw_frames
        .into_iter()
        .take(limit)
        .map(|frame| {
            let (numer, denom) = frame.delay().numer_denom_ms();
            let raw_ms = numer.checked_div(denom).unwrap_or(100);
            // Browsers treat 0ms frames as ~100ms; clamp to sensible minimum 20ms.
            let delay_ms = override_delay.unwrap_or(if raw_ms < 20 { 100 } else { raw_ms });
            AnimFrame {
                image: Arc::new(frame.into_buffer()),
                delay_ms,
            }
        })
        .collect()
}

/// Append reversed interior frames so an animation loops back and forth seamlessly. Generic so
/// per-frame side data (delays, overlay choices) can follow the same order as the frames.
pub fn apply_ping_pong<T: Clone>(frames: &mut Vec<T>) {
    if frames.len() <= 2 {
        return;
    }
    let tail: Vec<T> = frames[1..frames.len() - 1].iter().rev().cloned().collect();
    frames.extend(tail);
}

/// Duplicate the first and/or last frame to create crisp hold/dwell pauses at loop boundaries.
/// Each extra copy keeps that frame's own delay, so a hold lasts `count x delay`.
pub fn apply_holds<T: Clone>(frames: &mut Vec<T>, hold_start: usize, hold_end: usize) {
    if frames.is_empty() {
        return;
    }
    if hold_start > 0 {
        let first = frames[0].clone();
        let mut prefix = vec![first; hold_start];
        prefix.append(frames);
        *frames = prefix;
    }
    if hold_end > 0 {
        let last = frames[frames.len() - 1].clone();
        frames.extend(std::iter::repeat_n(last, hold_end));
    }
}
