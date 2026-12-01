//! Dithering a frame sequence, with the temporal modes that keep static areas still.

use std::collections::HashMap;
use std::path::Path;
use std::time::Instant;

use anyhow::Result;
use image::{Rgba, RgbaImage};
use rayon::prelude::*;

use super::{AnimDitherOptions, AnimFrame, AnimatedOutput, TemporalMode};
use crate::color::Rgb;
use crate::diff::count_changed_pixels;
use crate::dither::dither_image;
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

    // A frame that repeats the previous frame's pixels and settings (every frame of a boiled
    // still, held frames) shares its prepared image instead of preparing it again.
    let mut unique_frames: Vec<usize> = Vec::new();
    let mut prepared_slot: Vec<usize> = Vec::with_capacity(total);
    for frame_idx in 0..total {
        let repeats_previous = frame_idx > 0
            && frame_prep_opts[frame_idx] == frame_prep_opts[frame_idx - 1]
            && raw_frames[frame_idx].image == raw_frames[frame_idx - 1].image;
        if !repeats_previous {
            unique_frames.push(frame_idx);
        }
        prepared_slot.push(unique_frames.len() - 1);
    }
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

    let boil_rate = anim_opts.boil_rate.max(1);

    // Step 3: dither every frame in parallel.
    let dithered: Result<Vec<(RgbaImage, Palette)>, RecipeError> = (0..total)
        .into_par_iter()
        .map(|frame_idx| {
            let prep = prepared_of(frame_idx);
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
            let boil_tick = (frame_idx as u32) / boil_rate;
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
                let dx =
                    (opts.pattern_offset[0] as i32 + f.saturating_mul(drift.dx)).rem_euclid(1024);
                let dy =
                    (opts.pattern_offset[1] as i32 + f.saturating_mul(drift.dy)).rem_euclid(1024);
                opts.pattern_offset = [dx as u32, dy as u32];
            }

            // Per-frame adaptive palette if explicitly requested.
            let frame_palette = if anim_opts.per_frame_palette
                && let PaletteSpec::Adaptive(n) = recipe.palette
            {
                extract_adaptive_palette(&prep.working, n, opts.seed)?
            } else {
                shared_palette.clone()
            };

            let mut dithered = dither_image(&prep.working, &frame_palette, &opts);

            // Classic Amiga/VGA palette color cycling: rotate palette indices smoothly per frame!
            if anim_opts.cycle_palette && frame_palette.len() >= 2 {
                apply_palette_cycle(&mut dithered, &frame_palette, frame_idx, total);
            }

            Ok((dithered, frame_palette))
        })
        .collect();
    let mut dithered = dithered?;

    if anim_opts.temporal == TemporalMode::LockedDiff {
        for frame_idx in 1..total {
            let (done, rest) = dithered.split_at_mut(frame_idx);
            let previous = &done[frame_idx - 1].0;
            let current = &mut rest[0].0;
            let (before, after) = (
                &prepared_of(frame_idx - 1).working,
                &prepared_of(frame_idx).working,
            );
            if previous.dimensions() != current.dimensions()
                || before.dimensions() != after.dimensions()
                || before.dimensions() != current.dimensions()
            {
                continue;
            }
            let cell = frame_prep_opts[frame_idx].pixel_size.max(1);
            let mask = source_change_mask(
                before,
                after,
                anim_opts.diff_threshold,
                anim_opts.diff_margin.div_ceil(cell),
            );
            for ((px, &keep_new), &old) in current.pixels_mut().zip(&mask).zip(previous.pixels()) {
                if !keep_new {
                    *px = old;
                }
            }
        }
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
    let dithered_frames: Vec<AnimFrame> = dithered
        .into_par_iter()
        .enumerate()
        .map(|(frame_idx, (img, palette))| {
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
                    &palette,
                    &recipe.overlay,
                    prep_opts.pixel_size,
                );
            }
            AnimFrame {
                image,
                delay_ms: raw_frames[frame_idx].delay_ms,
            }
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
                .map(|pair| count_changed_pixels(&pair[0].image, &pair[1].image))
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
    let (w, h) = (before.width() as usize, before.height() as usize);
    let r = grow as usize;
    if r == 0 {
        return changed;
    }
    // Separable square dilation: rows, then columns.
    let mut rows = vec![false; w * h];
    for y in 0..h {
        let line = &changed[y * w..(y + 1) * w];
        for x in 0..w {
            rows[y * w + x] = line[x.saturating_sub(r)..=(x + r).min(w - 1)].contains(&true);
        }
    }
    let mut grown = vec![false; w * h];
    for x in 0..w {
        for y in 0..h {
            grown[y * w + x] =
                (y.saturating_sub(r)..=(y + r).min(h - 1)).any(|yy| rows[yy * w + x]);
        }
    }
    grown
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

fn apply_palette_cycle(img: &mut RgbaImage, palette: &Palette, frame_idx: usize, total: usize) {
    let colors = palette.colors();
    let n = colors.len();
    let shift = ((frame_idx * n) / total.max(1)) % n;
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
                image: still.clone(),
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
                image: img,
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
}
