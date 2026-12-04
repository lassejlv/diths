//! Dithering a frame sequence, with the temporal modes that keep static areas still.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Instant;

use anyhow::Result;
use image::RgbaImage;
use rayon::prelude::*;

use super::{AnimDitherOptions, AnimFrame, AnimatedOutput, TemporalMode};
use crate::color::Rgb;
use crate::diff::count_changed_pixels;
use crate::dither::{DitherOptions, dither_image};
use crate::histogram::color_histogram;
use crate::overlay::{composite_overlay, load_overlay};
use crate::palette::{Palette, extract_adaptive_palette, extract_adaptive_palette_from_images};
use crate::preprocess::{PreparedImage, PreprocessOptions, finalize_image, prepare_image};
use crate::recipe::{DitherRecipe, PaletteSpec, RecipeError};

/// Preprocess, resolve palette, and dither all animation frames in parallel with full per-frame
/// sweep, boil cadence, screen drift, and palette cycling controls.
///
/// # Errors
/// Returns a [`RecipeError`] if validation or palette resolution fails.
pub fn dither_animation_frames(
    raw_frames: &[AnimFrame],
    recipe: &DitherRecipe,
    anim_opts: &AnimDitherOptions,
) -> Result<AnimatedOutput, RecipeError> {
    let started = Instant::now();
    recipe.validate()?;
    if raw_frames.is_empty() {
        return Err(RecipeError::Validation {
            field: "frames",
            reason: "animation contains zero frames".to_string(),
        });
    }
    if anim_opts.boil_rate == 0 {
        return Err(RecipeError::Validation {
            field: "boil-rate",
            reason: "must be >= 1".to_string(),
        });
    }
    if let Some(amt) = anim_opts.boil_amount
        && !(0.0..=0.5).contains(&amt)
    {
        return Err(RecipeError::Validation {
            field: "boil-amount",
            reason: format!("must be in 0.0..=0.5 (got {amt})"),
        });
    }

    if !(0.0..=1.0).contains(&anim_opts.diff_threshold) {
        return Err(RecipeError::Validation {
            field: "diff-threshold",
            reason: format!("must be in 0.0..=1.0 (got {})", anim_opts.diff_threshold),
        });
    }
    if anim_opts.diff_margin > 256 {
        return Err(RecipeError::Validation {
            field: "diff-margin",
            reason: format!("must be in 0..=256 (got {})", anim_opts.diff_margin),
        });
    }

    let total = raw_frames.len();
    if !anim_opts.overlay_frames.is_empty() && anim_opts.overlay_frames.len() != total {
        return Err(RecipeError::Validation {
            field: "overlay-frames",
            reason: format!(
                "lists {} overlays but the animation has {total} frames",
                anim_opts.overlay_frames.len()
            ),
        });
    }
    let source_dimensions = [raw_frames[0].image.width(), raw_frames[0].image.height()];

    // Step 1: build per-frame preprocess options (applying any tonal/pixel-size sweeps).
    let frame_prep_opts: Vec<PreprocessOptions> = (0..total)
        .map(|frame_idx| {
            let sweep_t = frame_sweep_t(frame_idx, total, anim_opts);
            let mut prep_opts = recipe.preprocess.clone();
            if let Some(r) = anim_opts.sweep_contrast {
                prep_opts.contrast = r.sample(sweep_t).clamp(-1.0, 1.0);
            }
            if let Some(r) = anim_opts.sweep_brightness {
                prep_opts.brightness = r.sample(sweep_t).clamp(-1.0, 1.0);
            }
            if let Some(r) = anim_opts.sweep_gamma {
                prep_opts.gamma = r.sample(sweep_t).clamp(0.1, 5.0);
            }
            if let Some(r) = anim_opts.sweep_pixel_size {
                prep_opts.pixel_size = r.sample(sweep_t).clamp(1, 64);
            }
            prep_opts
        })
        .collect();

    // A frame that repeats an earlier frame's pixels and settings (every frame of a boiled still,
    // held frames, the way back of a ping-pong) shares its prepared image instead of preparing
    // it again.
    let same_pixels = first_frames_with_same_pixels(raw_frames);
    let prepare_keys: Vec<(usize, &PreprocessOptions)> =
        same_pixels.iter().copied().zip(&frame_prep_opts).collect();
    let (unique_frames, prepared_slot) = group_equal(&prepare_keys);
    let prepared: Vec<PreparedImage> = unique_frames
        .par_iter()
        .map(|&frame_idx| prepare_image(&raw_frames[frame_idx].image, &frame_prep_opts[frame_idx]))
        .collect();
    let prepared_of = |frame_idx: usize| &prepared[prepared_slot[frame_idx]];

    // Step 2: resolve shared global palette (unless --per-frame-palette is explicitly requested).
    let shared_palette = match &recipe.palette {
        PaletteSpec::Adaptive(n) if !anim_opts.per_frame_palette => {
            let working_imgs: Vec<&RgbaImage> = (0..total)
                .map(|frame_idx| &prepared_of(frame_idx).working)
                .collect();
            extract_adaptive_palette_from_images(&working_imgs, *n, recipe.dither.seed)?
        }
        _ => recipe.resolve_palette(&prepared[0].working)?,
    };

    // Step 3: dither in parallel. Frames with the same prepared image, dither settings and
    // palette come out identical, so each such group is dithered once.
    let frame_dither_opts: Vec<DitherOptions> = (0..total)
        .map(|frame_idx| frame_dither_options(recipe, anim_opts, frame_idx, total))
        .collect();

    // Per-frame adaptive palettes if explicitly requested.
    let per_frame_palettes = match recipe.palette {
        PaletteSpec::Adaptive(n) if anim_opts.per_frame_palette => {
            let keys: Vec<(usize, u64)> = (0..total)
                .map(|frame_idx| (prepared_slot[frame_idx], frame_dither_opts[frame_idx].seed))
                .collect();
            let (unique_frames, slot) = group_equal(&keys);
            let palettes = unique_frames
                .par_iter()
                .map(|&frame_idx| {
                    let seed = frame_dither_opts[frame_idx].seed;
                    extract_adaptive_palette(&prepared_of(frame_idx).working, n, seed)
                        .map_err(RecipeError::from)
                })
                .collect::<Result<Vec<Palette>, RecipeError>>()?;
            Some((palettes, slot))
        }
        _ => None,
    };
    let palette_of = |frame_idx: usize| {
        per_frame_palettes
            .as_ref()
            .map_or(&shared_palette, |(palettes, slot)| {
                &palettes[slot[frame_idx]]
            })
    };
    // Classic Amiga/VGA palette color cycling: rotate palette indices smoothly per frame!
    let cycle_shift_of = |frame_idx: usize| {
        let colors = palette_of(frame_idx).len();
        if anim_opts.cycle_palette && colors >= 2 {
            (frame_idx * colors / total) % colors
        } else {
            0
        }
    };

    let dither_keys: Vec<(usize, &DitherOptions, usize)> = (0..total)
        .map(|frame_idx| {
            (
                prepared_slot[frame_idx],
                &frame_dither_opts[frame_idx],
                cycle_shift_of(frame_idx),
            )
        })
        .collect();
    let (dithered_frames, dithered_slot) = group_equal(&dither_keys);
    let mut dithered: Vec<RgbaImage> = dithered_frames
        .par_iter()
        .map(|&frame_idx| {
            let palette = palette_of(frame_idx);
            let mut dithered = dither_image(
                &prepared_of(frame_idx).working,
                palette,
                &frame_dither_opts[frame_idx],
            );
            apply_palette_cycle(&mut dithered, palette, cycle_shift_of(frame_idx));
            dithered
        })
        .collect();

    // `image_slot` names the dithered image each frame shows. locked-diff gives a frame its own
    // image only where its source changed; everywhere else it keeps the previous frame's pixels.
    let mut image_slot = dithered_slot.clone();
    if anim_opts.temporal == TemporalMode::LockedDiff {
        let mut uses_left = vec![0usize; dithered.len()];
        for &slot in &dithered_slot {
            uses_left[slot] += 1;
        }
        let mut locked: Vec<RgbaImage> = Vec::with_capacity(dithered.len());
        image_slot.clear();
        for frame_idx in 0..total {
            let own = dithered_slot[frame_idx];
            uses_left[own] -= 1;
            // The pixels the frame draws itself: all of them (`None`) when it has no previous
            // frame of its size to hold on to, otherwise the ones whose source changed.
            let redraw = frame_idx.checked_sub(1).and_then(|previous_idx| {
                let previous = &locked[image_slot[previous_idx]];
                let current = &dithered[own];
                let (before, after) = (
                    &prepared_of(previous_idx).working,
                    &prepared_of(frame_idx).working,
                );
                if previous.dimensions() != current.dimensions()
                    || before.dimensions() != after.dimensions()
                    || before.dimensions() != current.dimensions()
                {
                    return None;
                }
                if prepared_slot[previous_idx] == prepared_slot[frame_idx] {
                    return Some(Vec::new());
                }
                let cell = frame_prep_opts[frame_idx].pixel_size.max(1);
                Some(source_change_mask(
                    before,
                    after,
                    anim_opts.diff_threshold,
                    anim_opts.diff_margin.div_ceil(cell),
                ))
            });
            // No source pixel changed: the frame is the previous frame.
            if let Some(redraw) = &redraw
                && !redraw.contains(&true)
            {
                image_slot.push(image_slot[frame_idx - 1]);
                continue;
            }
            let mut current = if uses_left[own] == 0 {
                std::mem::take(&mut dithered[own])
            } else {
                dithered[own].clone()
            };
            if let Some(redraw) = redraw {
                let previous = &locked[image_slot[frame_idx - 1]];
                for ((px, &keep_new), &old) in
                    current.pixels_mut().zip(&redraw).zip(previous.pixels())
                {
                    if !keep_new {
                        *px = old;
                    }
                }
            }
            image_slot.push(locked.len());
            locked.push(current);
        }
        dithered = locked;
    }

    // Step 4: finalize (alpha, pixel-size upscale) and composite overlays as exact ink.
    let (out_w, out_h) = (prepared[0].final_width, prepared[0].final_height);
    let recipe_layers = recipe
        .overlay
        .layers
        .iter()
        .map(|p| load_overlay(p, out_w, out_h))
        .collect::<Result<Vec<_>, _>>()?;
    let mut frame_layers: HashMap<&Path, RgbaImage> = HashMap::new();
    for path in &anim_opts.overlay_frames {
        if !frame_layers.contains_key(path.as_path()) {
            frame_layers.insert(path, load_overlay(path, out_w, out_h)?);
        }
    }
    // Frames that show the same dithered image under the same overlay share one finished image.
    let finish_keys: Vec<(usize, usize, Option<&Path>)> = (0..total)
        .map(|frame_idx| {
            (
                image_slot[frame_idx],
                dithered_slot[frame_idx],
                anim_opts
                    .overlay_frames
                    .get(frame_idx)
                    .map(PathBuf::as_path),
            )
        })
        .collect();
    let (finished_frames, finished_slot) = group_equal(&finish_keys);
    let mut uses_left = vec![0usize; dithered.len()];
    for &frame_idx in &finished_frames {
        uses_left[image_slot[frame_idx]] += 1;
    }
    let to_finish: Vec<(usize, RgbaImage)> = finished_frames
        .into_iter()
        .map(|frame_idx| {
            let slot = image_slot[frame_idx];
            uses_left[slot] -= 1;
            let img = if uses_left[slot] == 0 {
                std::mem::take(&mut dithered[slot])
            } else {
                dithered[slot].clone()
            };
            (frame_idx, img)
        })
        .collect();
    let finished: Vec<Arc<RgbaImage>> = to_finish
        .into_par_iter()
        .map(|(frame_idx, img)| {
            let prep_opts = &frame_prep_opts[frame_idx];
            let mut image = finalize_image(img, prepared_of(frame_idx), prep_opts);
            let frame_layer = anim_opts
                .overlay_frames
                .get(frame_idx)
                .map(|p| &frame_layers[p.as_path()]);
            for layer in recipe_layers.iter().chain(frame_layer) {
                composite_overlay(
                    &mut image,
                    layer,
                    palette_of(frame_idx),
                    &recipe.overlay,
                    prep_opts.pixel_size,
                );
            }
            Arc::new(image)
        })
        .collect();
    let dithered_frames: Vec<AnimFrame> = raw_frames
        .iter()
        .zip(finished_slot)
        .map(|(raw, slot)| AnimFrame {
            image: Arc::clone(&finished[slot]),
            delay_ms: raw.delay_ms,
        })
        .collect();

    let output_dimensions = [
        dithered_frames[0].image.width(),
        dithered_frames[0].image.height(),
    ];
    let histogram = color_histogram(&dithered_frames[0].image);
    let changed_pixels = std::iter::once(0)
        .chain(
            dithered_frames
                .par_windows(2)
                .map(|pair| {
                    if Arc::ptr_eq(&pair[0].image, &pair[1].image) {
                        0
                    } else {
                        count_changed_pixels(&pair[0].image, &pair[1].image)
                    }
                })
                .collect::<Vec<_>>(),
        )
        .collect();

    Ok(AnimatedOutput {
        frames: dithered_frames,
        palette: shared_palette,
        source_dimensions,
        output_dimensions,
        histogram,
        changed_pixels,
        elapsed_ms: started.elapsed().as_millis(),
    })
}

/// Pixels whose source changed between two prepared frames, grown by `grow` pixels (a square
/// neighbourhood). With `threshold == 0` any RGBA difference counts; otherwise the luminance (or
/// alpha) must move by more than `threshold` (`0.0..=1.0`).
fn source_change_mask(
    before: &RgbaImage,
    after: &RgbaImage,
    threshold: f32,
    grow: u32,
) -> Vec<bool> {
    let luma = |p: &[u8; 4]| {
        (0.2126 * f32::from(p[0]) + 0.7152 * f32::from(p[1]) + 0.0722 * f32::from(p[2])) / 255.0
    };
    let (w, h) = (before.width() as usize, before.height() as usize);
    let row_len = w.max(1);
    let mut changed = vec![false; w * h];
    // Whether each row holds a change: rows without one need no growing and grow no other row.
    let row_changed: Vec<bool> = changed
        .par_chunks_mut(row_len)
        .zip(before.par_chunks(row_len * 4))
        .zip(after.par_chunks(row_len * 4))
        .map(|((changed, before), after)| {
            let pixels = before
                .as_chunks::<4>()
                .0
                .iter()
                .zip(after.as_chunks::<4>().0);
            for (changed, (a, b)) in changed.iter_mut().zip(pixels) {
                *changed = if threshold <= 0.0 {
                    a != b
                } else {
                    (luma(a) - luma(b)).abs() > threshold
                        || f32::from(a[3].abs_diff(b[3])) / 255.0 > threshold
                };
            }
            changed.contains(&true)
        })
        .collect();
    let r = grow as usize;
    if r == 0 || !row_changed.contains(&true) {
        return changed;
    }
    // Separable square dilation: rows, then columns.
    let mut rows = vec![false; w * h];
    rows.par_chunks_mut(row_len)
        .zip(changed.par_chunks(row_len))
        .for_each(|(grown, line)| {
            let mut done = 0;
            for (x, _) in line.iter().enumerate().filter(|&(_, &changed)| changed) {
                let end = (x + r + 1).min(w);
                grown[x.saturating_sub(r).max(done)..end].fill(true);
                done = end;
            }
        });
    let mut grown = vec![false; w * h];
    grown
        .par_chunks_mut(row_len)
        .enumerate()
        .for_each(|(y, grown)| {
            for yy in y.saturating_sub(r)..=(y + r).min(h - 1) {
                if row_changed[yy] {
                    for (grown, &row) in grown.iter_mut().zip(&rows[yy * w..(yy + 1) * w]) {
                        *grown |= row;
                    }
                }
            }
        });
    grown
}

/// Dither settings of one frame: the recipe's, moved by sweeps, boil cadence and screen drift.
fn frame_dither_options(
    recipe: &DitherRecipe,
    anim_opts: &AnimDitherOptions,
    frame_idx: usize,
    total: usize,
) -> DitherOptions {
    let sweep_t = frame_sweep_t(frame_idx, total, anim_opts);
    let mut opts = recipe.dither.clone();

    // Apply dither parameter sweeps.
    if let Some(r) = anim_opts.sweep_bias {
        opts.bias = r.sample(sweep_t).clamp(-0.5, 0.5);
    }
    if let Some(r) = anim_opts.sweep_strength {
        opts.strength = r.sample(sweep_t).clamp(0.0, 1.5);
    }

    // Apply temporal boil cadence (e.g. boil_rate=2 animates boil "on twos").
    let boil_tick = (frame_idx as u32) / anim_opts.boil_rate.max(1);
    let boil_tick_u64 = u64::from(boil_tick);
    match anim_opts.temporal {
        TemporalMode::Locked | TemporalMode::LockedDiff => {}
        TemporalMode::Boil => {
            opts.pattern_offset = [boil_tick.wrapping_mul(19), boil_tick.wrapping_mul(31)];
            opts.seed = opts
                .seed
                .wrapping_add(boil_tick_u64.wrapping_mul(0x9E37_79B9_7F4A_7C15));
            opts.noise = anim_opts
                .boil_amount
                .unwrap_or_else(|| opts.noise.max(0.045));
        }
        TemporalMode::Grain => {
            opts.pattern_offset = [boil_tick.wrapping_mul(29), boil_tick.wrapping_mul(47)];
            opts.seed = opts
                .seed
                .wrapping_add(boil_tick_u64.wrapping_mul(0xBF58_476D_1CE4_E5B9));
            opts.noise = anim_opts
                .boil_amount
                .unwrap_or_else(|| opts.noise.max(0.11));
        }
    }

    // Apply explicit screen drift velocity (e.g. scrolling scanlines or drifting halftones).
    if let Some(drift) = anim_opts.screen_drift {
        let f = frame_idx as i32;
        let dx = (opts.pattern_offset[0] as i32 + f.saturating_mul(drift.dx)).rem_euclid(1024);
        let dy = (opts.pattern_offset[1] as i32 + f.saturating_mul(drift.dy)).rem_euclid(1024);
        opts.pattern_offset = [dx as u32, dy as u32];
    }
    opts
}

/// Sort items into groups of equal keys: the index of the first item of every group, in order
/// of appearance, and the group of every item.
fn group_equal<K: PartialEq>(keys: &[K]) -> (Vec<usize>, Vec<usize>) {
    let mut firsts: Vec<usize> = Vec::new();
    let mut groups = Vec::with_capacity(keys.len());
    for (index, key) in keys.iter().enumerate() {
        let group = firsts
            .iter()
            .position(|&first| keys[first] == *key)
            .unwrap_or_else(|| {
                firsts.push(index);
                firsts.len() - 1
            });
        groups.push(group);
    }
    (firsts, groups)
}

/// For every frame, the index of the first frame that shows the same pixels.
///
/// Frames sharing one image are equal without a look. Other images are told apart by a hash of
/// a few sampled pixels; only images that agree on it are hashed in full, and only images that
/// agree on that too are compared byte for byte.
fn first_frames_with_same_pixels(frames: &[AnimFrame]) -> Vec<usize> {
    /// Sampled words per image: enough to tell apart frames that differ nearly everywhere.
    const SAMPLES: usize = 256;

    let mut first_by_pointer: HashMap<*const RgbaImage, usize> = HashMap::new();
    let first_shared: Vec<usize> = frames
        .iter()
        .enumerate()
        .map(|(index, frame)| {
            *first_by_pointer
                .entry(Arc::as_ptr(&frame.image))
                .or_insert(index)
        })
        .collect();
    let images: Vec<usize> = (0..frames.len())
        .filter(|&index| first_shared[index] == index)
        .collect();

    let sampled: Vec<u64> = images
        .par_iter()
        .map(|&index| {
            let bytes = frames[index].image.as_raw();
            hash_words(bytes, (bytes.len() / 8).div_ceil(SAMPLES))
        })
        .collect();
    let mut look_alikes: HashMap<(u32, u32, u64), Vec<usize>> = HashMap::new();
    for (&index, &hash) in images.iter().zip(&sampled) {
        let (w, h) = frames[index].image.dimensions();
        look_alikes.entry((w, h, hash)).or_default().push(index);
    }
    let mut candidates: Vec<usize> = look_alikes
        .into_values()
        .filter(|group| group.len() > 1)
        .flatten()
        .collect();
    candidates.sort_unstable();
    let hashed: Vec<u64> = candidates
        .par_iter()
        .map(|&index| hash_words(frames[index].image.as_raw(), 1))
        .collect();

    let mut first_equal: Vec<usize> = (0..frames.len()).collect();
    let mut distinct: HashMap<u64, Vec<usize>> = HashMap::new();
    for (&index, &hash) in candidates.iter().zip(&hashed) {
        let known = distinct.entry(hash).or_default();
        match known
            .iter()
            .find(|&&first| frames[first].image == frames[index].image)
        {
            Some(&first) => first_equal[index] = first,
            None => known.push(index),
        }
    }
    first_shared
        .into_iter()
        .map(|index| first_equal[index])
        .collect()
}

/// A fast, non-cryptographic hash of every `step`-th 8-byte word of `bytes` (and of its length
/// and the bytes after the last whole word).
fn hash_words(bytes: &[u8], step: usize) -> u64 {
    let (words, rest) = bytes.as_chunks::<8>();
    let mut tail = [0u8; 8];
    tail[..rest.len()].copy_from_slice(rest);
    words
        .iter()
        .step_by(step.max(1))
        .chain([&tail])
        .fold(bytes.len() as u64, |hash, word| {
            (hash.rotate_left(5) ^ u64::from_le_bytes(*word)).wrapping_mul(0x9E37_79B9_7F4A_7C15)
        })
}

fn frame_sweep_t(frame_idx: usize, total: usize, opts: &AnimDitherOptions) -> f32 {
    let raw = if total <= 1 {
        0.0
    } else {
        frame_idx as f32 / (total - 1) as f32
    };
    let shaped = opts.sweep_mode.shape(raw);
    opts.easing.apply(shaped, opts.easing_steps)
}

/// Replace every palette color with the one `shift` entries later (wrapping around).
fn apply_palette_cycle(img: &mut RgbaImage, palette: &Palette, shift: usize) {
    let colors = palette.colors();
    let n = colors.len();
    if shift == 0 {
        return;
    }
    let mut lut: HashMap<[u8; 3], Rgb> = HashMap::with_capacity(n);
    for (i, &c) in colors.iter().enumerate() {
        lut.insert(c.to_array(), colors[(i + shift) % n]);
    }
    for px in img.pixels_mut() {
        if px[3] > 0
            && let Some(&mapped) = lut.get(&[px[0], px[1], px[2]])
        {
            px[0] = mapped.r;
            px[1] = mapped.g;
            px[2] = mapped.b;
        }
    }
}

#[cfg(test)]
mod tests {
    use image::Rgba;

    use super::super::{AnimDitherOptions, AnimFrame, TemporalMode};
    use super::*;

    #[test]
    fn solid_ink_masks_are_identical_on_every_frame_of_a_still() {
        let still = RgbaImage::from_fn(80, 60, |x, y| {
            let v = if (36..40).contains(&x) {
                0
            } else if y < 12 {
                20
            } else {
                (90 + x * 2).min(255) as u8
            };
            Rgba([v, v, v, 255])
        });
        let raw = vec![
            AnimFrame {
                image: still.clone().into(),
                delay_ms: 80,
            };
            6
        ];
        let recipe = DitherRecipe::from_builtin_preset("manga").unwrap();
        let working = prepare_image(&still, &recipe.preprocess).working;
        let masks = crate::ink::InkMasks::compute(&working, &recipe.dither.ink);
        assert!(masks.ink.contains(&true) && masks.paper.contains(&true));

        for temporal in [TemporalMode::Locked, TemporalMode::Boil] {
            let anim_opts = AnimDitherOptions {
                temporal,
                ..Default::default()
            };
            let anim = dither_animation_frames(&raw, &recipe, &anim_opts).unwrap();
            for (i, frame) in anim.frames.iter().enumerate() {
                for ((px, &is_ink), &is_paper) in
                    frame.image.pixels().zip(&masks.ink).zip(&masks.paper)
                {
                    if is_ink {
                        assert_eq!(px.0, [0, 0, 0, 255], "{temporal:?} frame {i}");
                    } else if is_paper {
                        assert_eq!(px.0, [255, 255, 255, 255], "{temporal:?} frame {i}");
                    }
                }
                if temporal == TemporalMode::Locked {
                    assert_eq!(frame.image, anim.frames[0].image, "locked frame {i}");
                }
            }
        }
    }

    #[test]
    fn source_change_mask_honours_threshold_and_margin() {
        let before = RgbaImage::from_pixel(9, 9, Rgba([100, 100, 100, 255]));
        let mut after = before.clone();
        after.put_pixel(4, 4, Rgba([110, 100, 100, 255]));
        let count = |m: &[bool]| m.iter().filter(|&&c| c).count();
        assert_eq!(count(&source_change_mask(&before, &after, 0.0, 0)), 1);
        assert_eq!(count(&source_change_mask(&before, &after, 0.0, 2)), 25);
        assert_eq!(
            count(&source_change_mask(&before, &after, 0.05, 2)),
            0,
            "tiny luma change"
        );
        assert_eq!(count(&source_change_mask(&before, &before, 0.0, 3)), 0);
    }

    #[test]
    fn locked_diff_copies_untouched_pixels_from_the_previous_frame() {
        let gradient = |dot: bool| {
            let mut img = RgbaImage::from_fn(48, 32, |x, _| {
                let v = (40 + x * 4) as u8;
                Rgba([v, v, v, 255])
            });
            if dot {
                img.put_pixel(4, 2, Rgba([0, 0, 0, 255]));
            }
            AnimFrame {
                image: img.into(),
                delay_ms: 80,
            }
        };
        let raw = vec![gradient(false), gradient(true)];
        let mut recipe = DitherRecipe::default();
        recipe.dither.algorithm = crate::dither::Algorithm::FloydSteinberg;
        let locked = dither_animation_frames(&raw, &recipe, &AnimDitherOptions::default()).unwrap();
        let opts = AnimDitherOptions {
            temporal: TemporalMode::LockedDiff,
            diff_margin: 1,
            ..AnimDitherOptions::default()
        };
        let fixed = dither_animation_frames(&raw, &recipe, &opts).unwrap();
        assert!(fixed.changed_pixels[1] <= 9, "{:?}", fixed.changed_pixels);
        assert!(locked.changed_pixels[1] > fixed.changed_pixels[1]);
        assert_eq!(fixed.frames[0].image, locked.frames[0].image);
        for (x, y, px) in fixed.frames[1].image.enumerate_pixels() {
            if x.abs_diff(4) > 1 || y.abs_diff(2) > 1 {
                assert_eq!(px, fixed.frames[0].image.get_pixel(x, y));
            }
        }
    }

    fn ramp(offset: u32) -> RgbaImage {
        RgbaImage::from_fn(48, 32, |x, y| {
            let v = ((x * 4 + y * 3 + offset) % 256) as u8;
            Rgba([v, v, v, 255])
        })
    }

    fn frames_of(images: impl IntoIterator<Item = Arc<RgbaImage>>) -> Vec<AnimFrame> {
        images
            .into_iter()
            .map(|image| AnimFrame {
                image,
                delay_ms: 80,
            })
            .collect()
    }

    #[test]
    fn frames_showing_the_same_pixels_share_one_dithered_image() {
        let shared = Arc::new(ramp(0));
        // The same image twice, another image, and an equal copy held separately.
        let raw = frames_of([
            Arc::clone(&shared),
            Arc::new(ramp(90)),
            shared,
            Arc::new(ramp(0)),
        ]);
        let recipe = DitherRecipe::default();
        let opts = AnimDitherOptions::default();
        let anim = dither_animation_frames(&raw, &recipe, &opts).unwrap();
        for (i, frame) in raw.iter().enumerate() {
            let alone = dither_animation_frames(std::slice::from_ref(frame), &recipe, &opts);
            assert_eq!(
                anim.frames[i].image,
                alone.unwrap().frames[0].image,
                "frame {i}"
            );
        }
        assert!(Arc::ptr_eq(&anim.frames[0].image, &anim.frames[2].image));
        assert!(Arc::ptr_eq(&anim.frames[0].image, &anim.frames[3].image));
        assert_ne!(anim.frames[0].image, anim.frames[1].image);
        assert!(anim.changed_pixels[1] > 0 && anim.changed_pixels[2] > 0);
        assert_eq!(anim.changed_pixels[3], 0);
    }

    #[test]
    fn a_boiled_still_is_redrawn_only_when_the_boil_ticks() {
        let still = Arc::new(ramp(0));
        let raw = frames_of(std::iter::repeat_n(still, 4));
        let opts = AnimDitherOptions {
            temporal: TemporalMode::Boil,
            boil_rate: 2,
            ..AnimDitherOptions::default()
        };
        let anim = dither_animation_frames(&raw, &DitherRecipe::default(), &opts).unwrap();
        assert!(Arc::ptr_eq(&anim.frames[0].image, &anim.frames[1].image));
        assert!(Arc::ptr_eq(&anim.frames[2].image, &anim.frames[3].image));
        assert_ne!(anim.frames[1].image, anim.frames[2].image);
        assert_eq!(anim.changed_pixels[1], 0);
        assert!(anim.changed_pixels[2] > 0);
    }

    #[test]
    fn locked_diff_holds_one_image_while_the_source_stands_still() {
        let still = Arc::new(ramp(0));
        let raw = frames_of([
            Arc::clone(&still),
            still,
            Arc::new(ramp(0)),
            Arc::new(ramp(90)),
        ]);
        let recipe = DitherRecipe::default();
        let locked = dither_animation_frames(&raw, &recipe, &AnimDitherOptions::default()).unwrap();
        let opts = AnimDitherOptions {
            temporal: TemporalMode::LockedDiff,
            ..AnimDitherOptions::default()
        };
        let fixed = dither_animation_frames(&raw, &recipe, &opts).unwrap();
        assert_eq!(fixed.frames[0].image, locked.frames[0].image);
        assert!(Arc::ptr_eq(&fixed.frames[0].image, &fixed.frames[1].image));
        assert!(Arc::ptr_eq(&fixed.frames[0].image, &fixed.frames[2].image));
        // Every source pixel changed, so the last frame is its own dither.
        assert_eq!(fixed.frames[3].image, locked.frames[3].image);
        assert_eq!(fixed.changed_pixels[..3], [0, 0, 0]);
    }

    #[test]
    fn same_pixels_are_found_in_shared_copied_and_look_alike_images() {
        let base = RgbaImage::from_fn(64, 64, |x, y| Rgba([x as u8, y as u8, 7, 255]));
        // One pixel off, at a spot the sampled hash does not read.
        let mut near = base.clone();
        near.put_pixel(2, 0, Rgba([9, 9, 9, 255]));
        assert_eq!(
            hash_words(near.as_raw(), 8),
            hash_words(base.as_raw(), 8),
            "the changed pixel must sit between samples"
        );
        let reshaped = RgbaImage::from_raw(128, 32, base.as_raw().clone()).unwrap();
        let shared = Arc::new(base.clone());
        let frames = frames_of([
            Arc::clone(&shared),
            Arc::new(near.clone()),
            shared,
            Arc::new(base),
            Arc::new(reshaped),
            Arc::new(near),
        ]);
        assert_eq!(first_frames_with_same_pixels(&frames), [0, 1, 0, 0, 4, 1]);
    }

    /// The mask as its definition reads, one pixel at a time, to check the row-parallel
    /// version against.
    fn plain_change_mask(
        before: &RgbaImage,
        after: &RgbaImage,
        threshold: f32,
        grow: u32,
    ) -> Vec<bool> {
        let luma = |p: &Rgba<u8>| {
            (0.2126 * f32::from(p[0]) + 0.7152 * f32::from(p[1]) + 0.0722 * f32::from(p[2])) / 255.0
        };
        let changed: Vec<bool> = before
            .pixels()
            .zip(after.pixels())
            .map(|(a, b)| {
                if threshold <= 0.0 {
                    a != b
                } else {
                    (luma(a) - luma(b)).abs() > threshold
                        || f32::from(a[3].abs_diff(b[3])) / 255.0 > threshold
                }
            })
            .collect();
        let (w, h) = (i64::from(before.width()), i64::from(before.height()));
        let r = i64::from(grow);
        (0..w * h)
            .map(|i| {
                let (x, y) = (i % w, i / w);
                (y - r..=y + r).any(|yy| {
                    (x - r..=x + r).any(|xx| {
                        (0..w).contains(&xx)
                            && (0..h).contains(&yy)
                            && changed[(yy * w + xx) as usize]
                    })
                })
            })
            .collect()
    }

    #[test]
    fn source_change_mask_matches_its_plain_definition() {
        let mut state = 0x2545_F491_4F6C_DD1Du64;
        let mut next = move || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            state
        };
        for (w, h) in [(1, 1), (1, 9), (9, 1), (13, 7), (40, 23)] {
            // From one changed pixel in a thousand up to most of them.
            for one_in in [1000, 40, 2] {
                let before = RgbaImage::from_fn(w, h, |_, _| Rgba((next() as u32).to_le_bytes()));
                let mut after = before.clone();
                for px in after.pixels_mut() {
                    if next() % one_in == 0 {
                        *px = Rgba((next() as u32).to_le_bytes());
                    }
                }
                for threshold in [0.0, 0.2] {
                    for grow in [0, 1, 4, 64] {
                        assert_eq!(
                            source_change_mask(&before, &after, threshold, grow),
                            plain_change_mask(&before, &after, threshold, grow),
                            "{w}x{h}, 1 in {one_in} changed, threshold {threshold}, grow {grow}"
                        );
                    }
                }
            }
        }
    }
}
