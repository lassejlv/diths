//! Random, IGN and threshold dithering, and Riemersma error diffusion along a Hilbert curve.

use image::{Rgba, RgbaImage};
use rayon::prelude::*;

use super::{DitherOptions, palette_work_color, pixel_to_work};
use crate::color::Rgb;
use crate::palette::Palette;
use crate::rng::SplitMix64;

#[derive(Clone, Copy)]
pub(super) enum StochasticKind {
    Ign,
    Random,
}

pub(super) fn stochastic_dither(
    img: &RgbaImage,
    palette: &Palette,
    opts: &DitherOptions,
    kind: StochasticKind,
) -> RgbaImage {
    let w = img.width() as usize;
    let h = img.height() as usize;
    let src = img.as_raw();
    let mut dst = vec![0u8; w * h * 4];
    let spread = palette.ordered_spread(opts.color_space);
    let strength = opts.strength.clamp(0.0, 1.5);
    let bias = opts.bias.clamp(-0.5, 0.5);
    let scale = opts.pattern_scale.max(1);
    let seed_offset_x = (opts.seed % 1021) as f32 + opts.pattern_offset[0] as f32;
    let seed_offset_y = ((opts.seed / 1021) % 1031) as f32 + opts.pattern_offset[1] as f32;
    let colors = palette.colors();
    let matcher = palette.matcher(opts.color_space);

    dst.par_chunks_exact_mut(w * 4)
        .enumerate()
        .for_each(|(y, out_row)| {
            let in_row = &src[y * w * 4..(y + 1) * w * 4];
            let gy = (y as u32 / scale) as f32 + seed_offset_y;
            let mut rng = SplitMix64::new(
                opts.seed ^ 0x570C_4A57_1C00_BEEF ^ (y as u64).wrapping_mul(0xBF58_476D_1CE4_E5B9),
            );

            for x in 0..w {
                let off = x * 4;
                let alpha = in_row[off + 3];
                if alpha == 0 {
                    continue;
                }
                let t = match kind {
                    StochasticKind::Ign => {
                        let gx = (x as u32 / scale) as f32 + seed_offset_x;
                        let v =
                            (52.982_918 * (0.067_110_56 * gx + 0.005_837_15 * gy).fract()).fract();
                        v - 0.5
                    }
                    StochasticKind::Random => rng.next_f32() - 0.5,
                };
                let work = pixel_to_work(
                    Rgba([in_row[off], in_row[off + 1], in_row[off + 2], alpha]),
                    opts.color_space,
                );
                let sample = [
                    (work[0] + t * spread[0] * strength + bias).clamp(0.0, 1.0),
                    (work[1] + t * spread[1] * strength + bias).clamp(0.0, 1.0),
                    (work[2] + t * spread[2] * strength + bias).clamp(0.0, 1.0),
                ];
                let c = colors[matcher.nearest(sample)];
                out_row[off] = c.r;
                out_row[off + 1] = c.g;
                out_row[off + 2] = c.b;
                out_row[off + 3] = alpha;
            }
        });

    RgbaImage::from_raw(img.width(), img.height(), dst).expect("exact RGBA buffer dimensions")
}

pub(super) fn threshold_dither(
    img: &RgbaImage,
    palette: &Palette,
    opts: &DitherOptions,
) -> RgbaImage {
    let w = img.width() as usize;
    let h = img.height() as usize;
    let src = img.as_raw();
    let mut dst = vec![0u8; w * h * 4];
    let bias = opts.bias.clamp(-0.5, 0.5);
    let colors = palette.colors();
    let matcher = palette.matcher(opts.color_space);

    dst.par_chunks_exact_mut(w * 4)
        .enumerate()
        .for_each(|(y, out_row)| {
            let in_row = &src[y * w * 4..(y + 1) * w * 4];
            for x in 0..w {
                let off = x * 4;
                let alpha = in_row[off + 3];
                if alpha == 0 {
                    continue;
                }
                let work = pixel_to_work(
                    Rgba([in_row[off], in_row[off + 1], in_row[off + 2], alpha]),
                    opts.color_space,
                );
                let sample = [
                    (work[0] + bias).clamp(0.0, 1.0),
                    (work[1] + bias).clamp(0.0, 1.0),
                    (work[2] + bias).clamp(0.0, 1.0),
                ];
                let c = colors[matcher.nearest(sample)];
                out_row[off] = c.r;
                out_row[off + 1] = c.g;
                out_row[off + 2] = c.b;
                out_row[off + 3] = alpha;
            }
        });

    RgbaImage::from_raw(img.width(), img.height(), dst).expect("exact RGBA buffer dimensions")
}

/// Riemersma dithering: error diffusion along a Hilbert space-filling curve using an
/// exponential-decay error history queue (queue length 16, ratio 1/16).
pub(super) fn riemersma_dither(
    img: &RgbaImage,
    palette: &Palette,
    opts: &DitherOptions,
) -> RgbaImage {
    const QUEUE_LEN: usize = 16;
    const RATIO: f32 = 1.0 / 16.0;

    let w = img.width();
    let h = img.height();
    let side = w.max(h).max(1).next_power_of_two();
    let mut weights = [0.0f32; QUEUE_LEN];
    let mut weight_sum = 0.0f32;
    for (i, slot) in weights.iter_mut().enumerate() {
        let exp = (i as f32) / ((QUEUE_LEN - 1) as f32);
        let w_i = RATIO.powf(1.0 - exp);
        *slot = w_i;
        weight_sum += w_i;
    }
    for slot in &mut weights {
        *slot /= weight_sum;
    }

    // The queue, oldest first, is `queue[oldest..oldest + QUEUE_LEN]`: every entry is stored twice,
    // QUEUE_LEN apart, so the window never wraps.
    let mut queue = [[0.0f32; 3]; 2 * QUEUE_LEN];
    let mut oldest = 0;
    let src = img.as_raw();
    let mut dst = vec![0u8; src.len()];
    let strength = opts.strength.clamp(0.0, 1.5);
    let bias = opts.bias.clamp(-0.5, 0.5);
    let matcher = palette.matcher(opts.color_space);
    let colors = palette.colors();

    hilbert_walk(side, w, h, &mut |x, y| {
        let o = (y as usize * w as usize + x as usize) * 4;
        let px = Rgba([src[o], src[o + 1], src[o + 2], src[o + 3]]);
        if px[3] == 0 {
            return;
        }

        let mut acc = [0.0f32; 3];
        for (q, &wt) in queue[oldest..oldest + QUEUE_LEN].iter().zip(weights.iter()) {
            acc[0] += q[0] * wt;
            acc[1] += q[1] * wt;
            acc[2] += q[2] * wt;
        }

        let work = pixel_to_work(px, opts.color_space);
        let sample = [
            (work[0] + acc[0] * strength + bias).clamp(0.0, 1.0),
            (work[1] + acc[1] * strength + bias).clamp(0.0, 1.0),
            (work[2] + acc[2] * strength + bias).clamp(0.0, 1.0),
        ];
        let chosen_idx = matcher.nearest(sample);
        let chosen_rgb: Rgb = colors[chosen_idx];
        let chosen_work = palette_work_color(palette, chosen_idx, opts.color_space);
        dst[o..o + 4].copy_from_slice(&[chosen_rgb.r, chosen_rgb.g, chosen_rgb.b, px[3]]);

        let err = [
            work[0] - chosen_work[0],
            work[1] - chosen_work[1],
            work[2] - chosen_work[2],
        ];
        queue[oldest] = err;
        queue[oldest + QUEUE_LEN] = err;
        oldest = (oldest + 1) % QUEUE_LEN;
    });

    RgbaImage::from_raw(w, h, dst).expect("exact RGBA buffer dimensions")
}

/// Visit the cells of the `side x side` Hilbert curve (`side` a power of two) that fall inside
/// `width x height`, in curve order, skipping every sub-square that lies wholly outside.
///
/// The curve is the one `hilbert_d2xy` describes. Its top-level quadrants, in order, are
/// lower-left, upper-left, upper-right, lower-right (x right, y up), and the sub-curve in each
/// is the whole curve transposed, unchanged, unchanged, and anti-transposed respectively.
/// `origin` and the signed unit vectors `ax` and `ay` map local curve coordinates to the image:
/// `cell = origin + lx * ax + ly * ay`.
fn hilbert_walk(side: u32, width: u32, height: u32, visit: &mut impl FnMut(u32, u32)) {
    fn walk(
        size: i64,
        origin: [i64; 2],
        ax: [i64; 2],
        ay: [i64; 2],
        bounds: [i64; 2],
        visit: &mut impl FnMut(u32, u32),
    ) {
        // The square this call covers, in image coordinates.
        let far = [
            origin[0] + (size - 1) * (ax[0] + ay[0]),
            origin[1] + (size - 1) * (ax[1] + ay[1]),
        ];
        if origin[0].min(far[0]) >= bounds[0] || origin[1].min(far[1]) >= bounds[1] {
            return;
        }
        if size == 1 {
            visit(origin[0] as u32, origin[1] as u32);
            return;
        }
        let half = size / 2;
        let at = |lx: i64, ly: i64| {
            [
                origin[0] + lx * ax[0] + ly * ay[0],
                origin[1] + lx * ax[1] + ly * ay[1],
            ]
        };
        let neg = |v: [i64; 2]| [-v[0], -v[1]];
        // Lower-left, transposed: local (x, y) -> (y, x).
        walk(half, at(0, 0), ay, ax, bounds, visit);
        // Upper-left and upper-right, unchanged.
        walk(half, at(0, half), ax, ay, bounds, visit);
        walk(half, at(half, half), ax, ay, bounds, visit);
        // Lower-right, anti-transposed: local (x, y) -> (half - 1 - y, half - 1 - x).
        walk(
            half,
            at(2 * half - 1, half - 1),
            neg(ay),
            neg(ax),
            bounds,
            visit,
        );
    }
    walk(
        i64::from(side),
        [0, 0],
        [1, 0],
        [0, 1],
        [i64::from(width), i64::from(height)],
        visit,
    );
}

/// Convert Hilbert curve distance `d` on a `side x side` power-of-two grid into `(x, y)`.
#[cfg(test)]
fn hilbert_d2xy(side: u32, mut d: u64) -> (u32, u32) {
    let mut x = 0u32;
    let mut y = 0u32;
    let mut s = 1u32;
    while s < side {
        let rx = ((d / 2) & 1) as u32;
        let ry = ((d ^ u64::from(rx)) & 1) as u32;
        if ry == 0 {
            if rx == 1 {
                x = s - 1 - x;
                y = s - 1 - y;
            }
            std::mem::swap(&mut x, &mut y);
        }
        x += s * rx;
        y += s * ry;
        d /= 4;
        s <<= 1;
    }
    (x, y)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hilbert_walk_visits_in_bounds_cells_in_curve_order() {
        for (w, h) in [
            (1, 1),
            (1, 9),
            (9, 1),
            (2, 2),
            (3, 5),
            (16, 16),
            (17, 3),
            (31, 64),
            (100, 37),
            (64, 65),
        ] {
            let side: u32 = u32::max(w, h).next_power_of_two();
            let expected: Vec<(u32, u32)> = (0..u64::from(side) * u64::from(side))
                .map(|d| hilbert_d2xy(side, d))
                .filter(|&(x, y)| x < w && y < h)
                .collect();
            let mut visited = Vec::new();
            hilbert_walk(side, w, h, &mut |x, y| visited.push((x, y)));
            assert_eq!(visited, expected, "{w}x{h}");
        }
    }
}
