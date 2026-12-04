//! Exact-palette GIF encoding with delta frames.

use anyhow::{Context, Result};
use image::RgbaImage;
use rayon::prelude::*;

use super::AnimFrame;
use crate::color::Rgb;
use crate::encode::gif_lzw::{self, Disposal};
use crate::encode::indexed::ColorIndex;
use crate::palette::Palette;

/// Encode dithered animation frames as a crisp, lossless exact-palette GIF (`loops == 0` -> infinite).
///
/// When the palette has `<= 255` entries, writes the exact palette directly as the GIF Global Color
/// Table (zero `NeuQuant` color drift, exact hex preservation, and ~10x faster encoding).
///
/// Exact-palette animations are also delta-encoded: every frame only stores the bounding box of
/// pixels that differ from what is already on the canvas. Unchanged pixels inside it are written
/// as their color, as a reserved transparent index, or a mix of both, whichever compresses best on
/// the animation's largest frames.
/// Animations with real transparency keep the previous frame wherever nothing has to be erased and
/// clear only the area that does.
///
/// # Errors
/// Returns an error if frames are empty, exceed 65535px, or GIF encoding fails.
pub fn encode_gif(
    frames: &[AnimFrame],
    palette: &Palette,
    loops: u16,
    per_frame_palette: bool,
) -> Result<Vec<u8>> {
    let first = frames
        .first()
        .context("cannot encode animated GIF from empty frame list")?;
    let w = u16::try_from(first.image.width()).context("GIF width exceeds 65535 pixels")?;
    let h = u16::try_from(first.image.height()).context("GIF height exceeds 65535 pixels")?;

    let has_transparency = frames
        .iter()
        .any(|f| f.image.pixels().any(|px| px[3] < 128));
    if per_frame_palette || palette.len() > if has_transparency { 255 } else { 256 } {
        return encode_quantized_gif(frames, w, h, loops);
    }

    let mut color_table: Vec<u8> = palette
        .colors()
        .iter()
        .flat_map(|c| [c.r, c.g, c.b])
        .collect();
    let lookup = ColorIndex::from_palette(
        &palette
            .colors()
            .iter()
            .map(|c| [c.r, c.g, c.b, 255])
            .collect::<Vec<_>>(),
    );
    // Reserved index: real transparency for alpha animations, and "unchanged" in delta frames.
    let reserved: Option<u8> = (palette.len() < 256).then(|| {
        color_table.extend_from_slice(&[0, 0, 0]);
        palette.len() as u8
    });
    let transparent_idx = reserved.filter(|_| has_transparency);

    let index_frames: Vec<Vec<u8>> = frames
        .par_iter()
        .map(|frame| {
            let (pixels, _) = frame.image.as_raw().as_chunks::<4>();
            let mut last: Option<([u8; 4], u8)> = None;
            pixels
                .iter()
                .map(|&px| {
                    if let Some((prev, index)) = last
                        && prev == px
                    {
                        return index;
                    }
                    let index = match transparent_idx {
                        Some(tidx) if px[3] < 128 => tidx,
                        _ => lookup.get([px[0], px[1], px[2], 255]).unwrap_or_else(|| {
                            palette.nearest_index_from_srgb(
                                Rgb::new(px[0], px[1], px[2]).to_srgb_f32(),
                            ) as u8
                        }),
                    };
                    last = Some((px, index));
                    index
                })
                .collect()
        })
        .collect();

    let width = usize::from(w);
    let plan = |i: usize, cleared: Option<GifRegion>| {
        let canvas = GifCanvas {
            prev: i.checked_sub(1).map(|p| index_frames[p].as_slice()),
            cleared,
            width,
            blank: reserved.map_or(256, u16::from),
        };
        let next = index_frames
            .get((i + 1) % index_frames.len())
            .filter(|_| has_transparency)
            .map(Vec::as_slice);
        (canvas, canvas.plan(&index_frames[i], next))
    };
    // Only a cleared area makes a frame depend on how the one before it was stored.
    let plans: Vec<(GifCanvas<'_>, GifRegion, Disposal)> = if has_transparency {
        let mut cleared = None;
        (0..frames.len())
            .map(|i| {
                let (canvas, (region, disposal)) = plan(i, cleared);
                cleared = (disposal == Disposal::Background).then_some(region);
                (canvas, region, disposal)
            })
            .collect()
    } else {
        (0..frames.len())
            .into_par_iter()
            .map(|i| {
                let (canvas, (region, disposal)) = plan(i, None);
                (canvas, region, disposal)
            })
            .collect()
    };

    let transparent = reserved.unwrap_or(0);
    let stored: Vec<(Vec<u8>, Vec<bool>)> = plans
        .par_iter()
        .zip(&index_frames)
        .map(|(&(canvas, region, _), cur)| canvas.frame_pixels(cur, region))
        .collect();

    // Which way to fill unchanged pixels hardly varies within one animation, so every rule is
    // tried on the two largest frames that have the choice and the winner is used for the rest.
    let mut probes: Vec<usize> = (0..stored.len())
        .filter(|&i| !stored[i].1.is_empty())
        .collect();
    probes.sort_by_key(|&i| std::cmp::Reverse(stored[i].0.len()));
    probes.truncate(2);
    let probe_results: Vec<(usize, UnchangedFill, (u8, Vec<u8>))> = probes
        .iter()
        .flat_map(|&i| UnchangedFill::ALL.map(|fill| (i, fill)))
        .collect::<Vec<_>>()
        .into_par_iter()
        .map(|(i, fill)| {
            let (pixels, optional) = &stored[i];
            (i, fill, fill.compress(pixels, optional, transparent))
        })
        .collect();
    let chosen = UnchangedFill::ALL
        .into_iter()
        .min_by_key(|&fill| {
            probe_results
                .iter()
                .filter(|r| r.1 == fill)
                .map(|r| r.2.1.len())
                .sum::<usize>()
        })
        .unwrap_or(UnchangedFill::Color);

    let gif_frames: Vec<gif_lzw::Frame> = plans
        .par_iter()
        .zip(&stored)
        .zip(frames)
        .enumerate()
        .map(
            |(i, ((&(_, region, disposal), (pixels, optional)), frame))| {
                let (min_code_size, lzw) = probe_results
                    .iter()
                    .filter(|r| r.0 == i)
                    .min_by_key(|r| r.2.1.len())
                    .map_or_else(
                        || chosen.compress(pixels, optional, transparent),
                        |r| r.2.clone(),
                    );
                // Regions lie inside the u16 canvas, so these conversions cannot truncate.
                gif_lzw::Frame {
                    left: region.x as u16,
                    top: region.y as u16,
                    width: region.w as u16,
                    height: region.h as u16,
                    delay: gif_delay_centis(frame.delay_ms),
                    disposal,
                    transparent: reserved.filter(|_| has_transparency || !optional.is_empty()),
                    min_code_size,
                    lzw,
                }
            },
        )
        .collect();

    Ok(gif_lzw::write_gif(
        w,
        h,
        &color_table,
        Some(loops),
        &gif_frames,
    ))
}

/// How a delta frame stores pixels that already show the right color, which it may write either
/// as that color or as the transparent index. Boiling dither compresses best with its colors,
/// static backgrounds as transparent runs, and some animations with a mix.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum UnchangedFill {
    /// Every pixel keeps its color.
    Color,
    /// Every unchanged pixel is transparent.
    Transparent,
    /// Runs of at least [`GIF_TRANSPARENT_RUN`] unchanged pixels are transparent; in shorter runs
    /// the LZW encoder picks color or transparent per pixel, whichever continues its match further.
    Mixed,
}

/// Unchanged pixels in a run of at least this many are transparent under [`UnchangedFill::Mixed`].
const GIF_TRANSPARENT_RUN: usize = 16;

impl UnchangedFill {
    const ALL: [Self; 3] = [Self::Color, Self::Transparent, Self::Mixed];

    /// LZW-compress one frame's `pixels`, where `optional` marks those that may be stored as
    /// `transparent`, returning the minimum code size and code stream.
    fn compress(self, pixels: &[u8], optional: &[bool], transparent: u8) -> (u8, Vec<u8>) {
        if self == Self::Color {
            return gif_lzw::compress(&gif_lzw::Indices {
                pixels,
                optional: &[],
                transparent,
            });
        }
        let mut filled = pixels.to_vec();
        let mut still_optional = optional.to_vec();
        let mut start = 0;
        for run in optional.chunk_by(|a, b| a == b) {
            let end = start + run.len();
            if run[0] && (self == Self::Transparent || run.len() >= GIF_TRANSPARENT_RUN) {
                filled[start..end].fill(transparent);
                still_optional[start..end].fill(false);
            }
            start = end;
        }
        if !still_optional.contains(&true) {
            still_optional.clear();
        }
        gif_lzw::compress(&gif_lzw::Indices {
            pixels: &filled,
            optional: &still_optional,
            transparent,
        })
    }
}

/// GIF frame delay in centiseconds for a delay in milliseconds: GIF stores 10 ms steps, and
/// browsers stretch anything under 20 ms, so delays round to the nearest step with a 20 ms floor.
#[must_use]
pub fn gif_delay_centis(delay_ms: u32) -> u16 {
    ((delay_ms + 5) / 10).clamp(2, u32::from(u16::MAX)) as u16
}

/// Encode frames whose colors do not fit one exact color table: each frame is quantized to its
/// own palette and stored whole.
fn encode_quantized_gif(frames: &[AnimFrame], w: u16, h: u16, loops: u16) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    {
        let mut encoder =
            gif::Encoder::new(&mut out, w, h, &[]).context("initializing GIF encoder")?;
        let repeat = if loops == 0 {
            gif::Repeat::Infinite
        } else {
            gif::Repeat::Finite(loops)
        };
        encoder
            .set_repeat(repeat)
            .context("setting GIF loop count")?;
        for frame in frames {
            let mut rgba = frame.image.as_raw().clone();
            let mut gf = gif::Frame::from_rgba_speed(w, h, &mut rgba, 10);
            gf.delay = gif_delay_centis(frame.delay_ms);
            gf.dispose = gif::DisposalMethod::Background;
            encoder.write_frame(&gf).context("writing GIF frame")?;
        }
    }
    Ok(out)
}

/// Rectangle of the canvas that one GIF frame covers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct GifRegion {
    x: usize,
    y: usize,
    w: usize,
    h: usize,
}

impl GifRegion {
    fn contains(self, x: usize, y: usize) -> bool {
        (self.x..self.x + self.w).contains(&x) && (self.y..self.y + self.h).contains(&y)
    }
}

/// What a decoder's canvas shows just before a frame is drawn: the previous frame's palette
/// indices, minus the area that frame cleared when it was disposed.
#[derive(Debug, Clone, Copy)]
struct GifCanvas<'a> {
    prev: Option<&'a [u8]>,
    cleared: Option<GifRegion>,
    width: usize,
    /// Value standing for a transparent canvas pixel: the reserved index, or 256 without one.
    blank: u16,
}

impl GifCanvas<'_> {
    fn at(&self, x: usize, y: usize) -> u16 {
        match self.prev {
            Some(prev) if !self.cleared.is_some_and(|c| c.contains(x, y)) => {
                u16::from(prev[y * self.width + x])
            }
            _ => self.blank,
        }
    }

    /// Choose the region frame `cur` has to store and how to dispose of it. The first frame covers
    /// the whole canvas, later ones every pixel that differs from the canvas. When `next` turns
    /// pixels transparent that are opaque in `cur`, the region also covers those and is cleared
    /// after display, because a kept frame can only be painted over, never erased. The last frame's
    /// `next` is the first, so the loop restarts on an exact canvas.
    fn plan(&self, cur: &[u8], next: Option<&[u8]>) -> (GifRegion, Disposal) {
        let (mut x0, mut y0, mut x1, mut y1) = (usize::MAX, usize::MAX, 0usize, 0usize);
        let mut must_clear = false;
        for (y, row) in cur.chunks_exact(self.width).enumerate() {
            let next_row = next.map(|n| &n[y * self.width..(y + 1) * self.width]);
            let erased = |x: usize| {
                next_row.is_some_and(|n| u16::from(n[x]) == self.blank)
                    && u16::from(row[x]) != self.blank
            };
            let stored =
                |x: usize| self.prev.is_none() || self.at(x, y) != u16::from(row[x]) || erased(x);
            if let Some(first) = (0..self.width).position(stored) {
                let last = (0..self.width).rposition(stored).unwrap_or(first);
                x0 = x0.min(first);
                x1 = x1.max(last);
                y0 = y0.min(y);
                y1 = y1.max(y);
                must_clear = must_clear || (first..=last).any(erased);
            }
        }
        if x0 == usize::MAX {
            // Nothing to draw or erase: a single pixel that leaves the canvas untouched.
            let region = GifRegion {
                x: 0,
                y: 0,
                w: 1,
                h: 1,
            };
            return (region, Disposal::Keep);
        }
        let region = GifRegion {
            x: x0,
            y: y0,
            w: x1 - x0 + 1,
            h: y1 - y0 + 1,
        };
        let disposal = if must_clear {
            Disposal::Background
        } else {
            Disposal::Keep
        };
        (region, disposal)
    }

    /// Palette indices of `cur` inside `region`, with a flag per pixel that is set where the
    /// canvas already shows that color, so the pixel may be stored as transparent instead. The
    /// flags are empty when no pixel has that choice.
    fn frame_pixels(&self, cur: &[u8], region: GifRegion) -> (Vec<u8>, Vec<bool>) {
        let mut pixels = Vec::with_capacity(region.w * region.h);
        let mut optional = Vec::with_capacity(region.w * region.h);
        for y in region.y..region.y + region.h {
            for x in region.x..region.x + region.w {
                let index = cur[y * self.width + x];
                pixels.push(index);
                optional.push(
                    self.blank < 256
                        && u16::from(index) != self.blank
                        && self.at(x, y) == u16::from(index),
                );
            }
        }
        if !optional.contains(&true) {
            optional.clear();
        }
        (pixels, optional)
    }
}

/// Bounding box `(x, y, width, height)` of pixels that differ between two equally sized frames
/// (a single pixel at the origin when they are identical, since APNG frames cannot be empty).
pub(super) fn changed_region(prev: &RgbaImage, cur: &RgbaImage) -> (u32, u32, u32, u32) {
    let (mut x0, mut y0, mut x1, mut y1) = (u32::MAX, u32::MAX, 0, 0);
    for (x, y, px) in cur.enumerate_pixels() {
        if prev.get_pixel(x, y) != px {
            x0 = x0.min(x);
            y0 = y0.min(y);
            x1 = x1.max(x);
            y1 = y1.max(y);
        }
    }
    if x0 == u32::MAX {
        (0, 0, 1, 1)
    } else {
        (x0, y0, x1 - x0 + 1, y1 - y0 + 1)
    }
}

#[cfg(test)]
mod tests {
    use super::super::frames::{apply_holds, decode_gif_frames, generate_procedural_frames};
    use super::super::temporal::dither_animation_frames;
    use super::super::test_support::{
        assert_apng_roundtrips_exactly, assert_gif_roundtrips_exactly,
    };
    use super::super::{AnimDitherOptions, AnimFrame, Easing, ProceduralMotion, TemporalMode};
    use super::*;
    use crate::generate::GenerateOptions;
    use crate::generate::Pattern;
    use crate::recipe::DitherRecipe;
    use image::Rgba;
    use std::fs;

    #[test]
    fn delta_encoded_gif_decodes_to_identical_frames() {
        let gen_opts = GenerateOptions {
            pattern: Pattern::Sphere,
            width: 64,
            height: 48,
            ..Default::default()
        };
        let mut raw = generate_procedural_frames(
            &gen_opts,
            ProceduralMotion {
                frame_count: 8,
                fps: 10,
                cycles: 1.0,
                phase_offset: 0.0,
                easing: Easing::Linear,
                easing_steps: 4,
                reverse: false,
            },
        );
        // Holds produce identical consecutive frames, exercising the empty-diff path.
        apply_holds(&mut raw, 0, 2);

        for (preset, temporal) in [
            ("mac-classic", TemporalMode::Locked),
            ("film-stipple", TemporalMode::Locked),
            ("gameboy", TemporalMode::Boil),
            ("pico8", TemporalMode::Grain),
        ] {
            let recipe = DitherRecipe::from_builtin_preset(preset).unwrap();
            let anim_opts = AnimDitherOptions {
                temporal,
                ..Default::default()
            };
            let anim = dither_animation_frames(&raw, &recipe, &anim_opts).unwrap();
            assert_gif_roundtrips_exactly(&anim.frames, &anim.palette);
            assert_apng_roundtrips_exactly(&anim.frames);
        }
    }

    #[test]
    fn static_noise_background_gif_stores_only_the_motion() {
        let mut state = 0x2545_f491_u32;
        let background = RgbaImage::from_fn(96, 64, |_, _| {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            if state.is_multiple_of(2) {
                Rgba([0, 0, 0, 255])
            } else {
                Rgba([255, 255, 255, 255])
            }
        });
        let frames: Vec<AnimFrame> = (0..10u32)
            .map(|i| {
                let mut image = background.clone();
                for y in 20..30 {
                    for x in i * 8..i * 8 + 10 {
                        image.put_pixel(x, y, Rgba([255, 255, 255, 255]));
                    }
                }
                AnimFrame {
                    image: image.into(),
                    delay_ms: 100,
                }
            })
            .collect();
        let palette = Palette::from_hex_list("#000000,#ffffff").unwrap();
        let size = assert_gif_roundtrips_exactly(&frames, &palette);
        let single = encode_gif(&frames[..1], &palette, 0, false).unwrap().len();
        assert!(
            size < single * 2,
            "9 moving-square deltas ({size} B) should cost less than one noise frame ({single} B)"
        );
    }

    #[test]
    fn transparent_gif_deltas_decode_to_identical_frames() {
        let clear = Rgba([0, 0, 0, 0]);
        let panel = Rgba([20, 30, 140, 255]);
        let sprite = Rgba([230, 200, 40, 255]);
        let frames: Vec<AnimFrame> = (0..8u32)
            .map(|i| {
                let mut image = RgbaImage::from_pixel(48, 32, clear);
                for y in 2..10 {
                    for x in 2..20 {
                        image.put_pixel(x, y, panel);
                    }
                }
                let sx = if i < 4 { i * 6 } else { (8 - i) * 6 };
                for y in 18..26 {
                    for x in sx..sx + 6 {
                        image.put_pixel(x, y, sprite);
                    }
                }
                if i % 2 == 0 {
                    image.put_pixel(40, 4, sprite);
                }
                AnimFrame {
                    image: image.into(),
                    delay_ms: 80,
                }
            })
            .collect();
        let palette = Palette::from_hex_list("#141e8c,#e6c828").unwrap();
        let bytes = encode_gif(&frames, &palette, 0, false).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("alpha.gif");
        fs::write(&path, &bytes).unwrap();
        let decoded = decode_gif_frames(&path, None, None).unwrap();
        assert_eq!(decoded.len(), frames.len());
        for (i, (dec, src)) in decoded.iter().zip(&frames).enumerate() {
            for (d, s) in dec.image.pixels().zip(src.image.pixels()) {
                if s[3] == 0 {
                    assert_eq!(d[3], 0, "frame {i} should be transparent here");
                } else {
                    assert_eq!(d.0, s.0, "frame {i}");
                }
            }
        }
        let options = {
            let mut options = gif::DecodeOptions::new();
            options.set_color_output(gif::ColorOutput::Indexed);
            options
        };
        let mut reader = options.read_info(std::io::Cursor::new(&bytes)).unwrap();
        let mut areas = Vec::new();
        while let Some(frame) = reader.read_next_frame().unwrap() {
            areas.push(u32::from(frame.width) * u32::from(frame.height));
        }
        assert_eq!(areas[0], 48 * 32);
        assert!(areas[1..].iter().all(|&a| a < 48 * 32), "{areas:?}");
    }
}
