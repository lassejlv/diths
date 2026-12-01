//! Ordered dithering: Bayer, halftone and line screens, and the void-and-cluster blue-noise mask.

use std::sync::OnceLock;

use image::{Rgba, RgbaImage};
use rayon::prelude::*;

use super::{DitherOptions, pixel_to_work};
use crate::palette::Palette;
use crate::rng::SplitMix64;

pub(super) fn ordered_dither(
    img: &RgbaImage,
    palette: &Palette,
    opts: &DitherOptions,
    matrix: &[f32],
    size: usize,
) -> RgbaImage {
    let w = img.width() as usize;
    let h = img.height() as usize;
    let src = img.as_raw();
    let mut dst = vec![0u8; w * h * 4];
    let spread = palette.ordered_spread(opts.color_space);
    let strength = opts.strength.clamp(0.0, 1.5);
    let bias = opts.bias.clamp(-0.5, 0.5);
    let noise = opts.noise.clamp(0.0, 0.5);
    let scale = opts.pattern_scale.max(1) as usize;
    let ox = opts.pattern_offset[0] as usize;
    let oy = opts.pattern_offset[1] as usize;
    let colors = palette.colors();
    let matcher = palette.matcher(opts.color_space);

    dst.par_chunks_exact_mut(w * 4)
        .enumerate()
        .for_each(|(y, out_row)| {
            let in_row = &src[y * w * 4..(y + 1) * w * 4];
            let my = ((y / scale) + oy) % size;
            let row_mat = &matrix[my * size..(my + 1) * size];
            let mut rng = SplitMix64::new(
                opts.seed ^ 0xBA7E_2026_1121_0001 ^ (y as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15),
            );

            for x in 0..w {
                let off = x * 4;
                let alpha = in_row[off + 3];
                if alpha == 0 {
                    continue;
                }
                let mx = ((x / scale) + ox) % size;
                let threshold = row_mat[mx] - 0.5;
                let jitter = if noise > 1e-5 {
                    (rng.next_f32() - 0.5) * noise
                } else {
                    0.0
                };
                let work = pixel_to_work(
                    Rgba([in_row[off], in_row[off + 1], in_row[off + 2], alpha]),
                    opts.color_space,
                );
                let sample = [
                    (work[0] + (threshold + jitter) * spread[0] * strength + bias).clamp(0.0, 1.0),
                    (work[1] + (threshold + jitter) * spread[1] * strength + bias).clamp(0.0, 1.0),
                    (work[2] + (threshold + jitter) * spread[2] * strength + bias).clamp(0.0, 1.0),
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

/// Generate a normalized `[0, 1)` Bayer threshold matrix of size `n x n` (`n` power of 2).
pub(super) fn bayer_matrix(n: usize) -> Vec<f32> {
    let mut mat = vec![0usize; n * n];
    let mut size = 1usize;
    while size < n {
        let next = size * 2;
        let mut next_mat = vec![0usize; next * next];
        for y in 0..size {
            for x in 0..size {
                let base = mat[y * size + x] * 4;
                next_mat[y * next + x] = base;
                next_mat[y * next + (x + size)] = base + 2;
                next_mat[(y + size) * next + x] = base + 3;
                next_mat[(y + size) * next + (x + size)] = base + 1;
            }
        }
        mat = next_mat;
        size = next;
    }
    let denom = (n * n) as f32;
    mat.into_iter().map(|v| (v as f32 + 0.5) / denom).collect()
}

/// 8x8 rotated 45-degree clustered-dot halftone screen normalized to `[0, 1)`.
pub(super) const HALFTONE_8X8: [f32; 64] = normalize_rank_64([
    24, 10, 12, 26, 35, 47, 49, 37, 8, 0, 2, 14, 45, 59, 61, 51, 22, 6, 4, 16, 43, 57, 63, 53, 30,
    20, 18, 28, 33, 41, 55, 39, 34, 46, 48, 36, 25, 11, 13, 27, 44, 58, 60, 50, 9, 1, 3, 15, 42,
    56, 62, 52, 23, 7, 5, 17, 32, 40, 54, 38, 31, 21, 19, 29,
]);

/// 4x4 tight clustered dot screen.
pub(super) const CLUSTERED_4X4: [f32; 16] =
    normalize_rank_16([12, 5, 6, 13, 4, 0, 1, 7, 11, 3, 2, 8, 15, 10, 9, 14]);

/// 8x8 diagonal engraving line screen.
pub(super) const DIAGONAL_8X8: [f32; 64] = normalize_rank_64([
    0, 8, 16, 24, 32, 40, 48, 56, 57, 1, 9, 17, 25, 33, 41, 49, 50, 58, 2, 10, 18, 26, 34, 42, 43,
    51, 59, 3, 11, 19, 27, 35, 36, 44, 52, 60, 4, 12, 20, 28, 29, 37, 45, 53, 61, 5, 13, 21, 22,
    30, 38, 46, 54, 62, 6, 14, 15, 23, 31, 39, 47, 55, 63, 7,
]);

/// 8x8 horizontal line-weight screen (grows symmetrically outward from line center).
pub(super) const HORIZONTAL_8X8: [f32; 64] = normalize_rank_64([
    56, 58, 60, 62, 63, 61, 59, 57, 40, 42, 44, 46, 47, 45, 43, 41, 24, 26, 28, 30, 31, 29, 27, 25,
    8, 10, 12, 14, 15, 13, 11, 9, 0, 2, 4, 6, 7, 5, 3, 1, 16, 18, 20, 22, 23, 21, 19, 17, 32, 34,
    36, 38, 39, 37, 35, 33, 48, 50, 52, 54, 55, 53, 51, 49,
]);

/// 8x8 vertical etching line-weight screen.
pub(super) const VERTICAL_8X8: [f32; 64] = normalize_rank_64([
    56, 40, 24, 8, 0, 16, 32, 48, 58, 42, 26, 10, 2, 18, 34, 50, 60, 44, 28, 12, 4, 20, 36, 52, 62,
    46, 30, 14, 6, 22, 38, 54, 63, 47, 31, 15, 7, 23, 39, 55, 61, 45, 29, 13, 5, 21, 37, 53, 59,
    43, 27, 11, 3, 19, 35, 51, 57, 41, 25, 9, 1, 17, 33, 49,
]);

/// 8x8 pen-and-ink crosshatching screen (fills primary diagonal first, then counter-diagonal).
pub(super) const CROSSHATCH_8X8: [f32; 64] = normalize_rank_64([
    0, 16, 32, 48, 24, 49, 33, 17, 18, 1, 19, 34, 50, 35, 25, 51, 36, 20, 2, 21, 37, 26, 52, 38,
    53, 39, 22, 3, 27, 40, 54, 55, 28, 56, 41, 23, 4, 12, 42, 57, 58, 29, 59, 43, 13, 5, 14, 44,
    45, 60, 30, 61, 46, 15, 6, 11, 10, 47, 62, 31, 63, 9, 8, 7,
]);

const fn normalize_rank_64(ranks: [u8; 64]) -> [f32; 64] {
    let mut out = [0.0f32; 64];
    let mut i = 0;
    while i < 64 {
        out[i] = (ranks[i] as f32 + 0.5) / 64.0;
        i += 1;
    }
    out
}

const fn normalize_rank_16(ranks: [u8; 16]) -> [f32; 16] {
    let mut out = [0.0f32; 16];
    let mut i = 0;
    while i < 16 {
        out[i] = (ranks[i] as f32 + 0.5) / 16.0;
        i += 1;
    }
    out
}

/// Cached 64x64 toroidal Void-and-Cluster blue-noise threshold matrix (Ulichney 1993).
pub(super) fn blue_noise_64() -> &'static [f32] {
    static BLUE_NOISE: OnceLock<Vec<f32>> = OnceLock::new();
    BLUE_NOISE.get_or_init(|| generate_void_and_cluster(64))
}

/// Fast incremental Ulichney Void-and-Cluster generator producing a genuinely tileable
/// `size x size` blue-noise threshold array in `[0, 1)`.
fn generate_void_and_cluster(size: usize) -> Vec<f32> {
    const RADIUS: i32 = 5;
    const SIGMA: f32 = 1.9;
    let n = size * size;

    // Precompute truncated Gaussian kernel weights.
    let mut offsets: Vec<(i32, i32, f32)> = Vec::new();
    let denom = 2.0 * SIGMA * SIGMA;
    for dy in -RADIUS..=RADIUS {
        for dx in -RADIUS..=RADIUS {
            let d2 = (dx * dx + dy * dy) as f32;
            offsets.push((dx, dy, (-d2 / denom).exp()));
        }
    }

    let add_energy = |energy: &mut [f32], cx: usize, cy: usize, sign: f32| {
        let s = size as i32;
        for &(dx, dy, w) in &offsets {
            let nx = (cx as i32 + dx).rem_euclid(s) as usize;
            let ny = (cy as i32 + dy).rem_euclid(s) as usize;
            energy[ny * size + nx] += sign * w;
        }
    };

    // Initial prototype pattern: ~10% random minority pixels, then relax tightest cluster <-> largest void.
    let init_ones = n / 10;
    let mut rng = SplitMix64::new(0xB10E_4015_E000_0042);
    let mut pattern = vec![false; n];
    let mut energy = vec![0.0f32; n];
    let mut placed = 0usize;
    while placed < init_ones {
        let idx = (rng.next_u64() as usize) % n;
        if !pattern[idx] {
            pattern[idx] = true;
            add_energy(&mut energy, idx % size, idx / size, 1.0);
            placed += 1;
        }
    }

    // Relax initial binary pattern until converged (bounded iterations).
    for _ in 0..256 {
        let mut max_cluster_idx = 0usize;
        let mut max_cluster_val = f32::NEG_INFINITY;
        for (i, (&on, &e)) in pattern.iter().zip(energy.iter()).enumerate() {
            if on && e > max_cluster_val {
                max_cluster_val = e;
                max_cluster_idx = i;
            }
        }
        pattern[max_cluster_idx] = false;
        add_energy(
            &mut energy,
            max_cluster_idx % size,
            max_cluster_idx / size,
            -1.0,
        );

        let mut min_void_idx = 0usize;
        let mut min_void_val = f32::INFINITY;
        for (i, (&on, &e)) in pattern.iter().zip(energy.iter()).enumerate() {
            if !on && e < min_void_val {
                min_void_val = e;
                min_void_idx = i;
            }
        }
        pattern[min_void_idx] = true;
        add_energy(&mut energy, min_void_idx % size, min_void_idx / size, 1.0);

        if min_void_idx == max_cluster_idx {
            break;
        }
    }

    let mut ranks = vec![0u32; n];

    // Phase 1: remove minority pixels down to 0, assigning ranks `init_ones - 1 ..= 0`.
    {
        let mut p1 = pattern.clone();
        let mut e1 = energy.clone();
        for rank in (0..init_ones).rev() {
            let mut best_idx = 0;
            let mut best_val = f32::NEG_INFINITY;
            for (i, (&on, &e)) in p1.iter().zip(e1.iter()).enumerate() {
                if on && e > best_val {
                    best_val = e;
                    best_idx = i;
                }
            }
            p1[best_idx] = false;
            add_energy(&mut e1, best_idx % size, best_idx / size, -1.0);
            ranks[best_idx] = rank as u32;
        }
    }

    // Phase 2: insert pixels from `init_ones .. n/2` into largest voids.
    let half = n / 2;
    for rank in init_ones..half {
        let mut best_idx = 0;
        let mut best_val = f32::INFINITY;
        for (i, (&on, &e)) in pattern.iter().zip(energy.iter()).enumerate() {
            if !on && e < best_val {
                best_val = e;
                best_idx = i;
            }
        }
        pattern[best_idx] = true;
        add_energy(&mut energy, best_idx % size, best_idx / size, 1.0);
        ranks[best_idx] = rank as u32;
    }

    // Phase 3: track zeros (inverse energy) from `n/2 .. n` to keep symmetry.
    let mut inv_energy = vec![0.0f32; n];
    for (i, &on) in pattern.iter().enumerate() {
        if !on {
            add_energy(&mut inv_energy, i % size, i / size, 1.0);
        }
    }
    for rank in half..n {
        let mut best_idx = 0;
        let mut best_val = f32::NEG_INFINITY;
        for (i, (&on, &e)) in pattern.iter().zip(inv_energy.iter()).enumerate() {
            if !on && e > best_val {
                best_val = e;
                best_idx = i;
            }
        }
        pattern[best_idx] = true;
        add_energy(&mut inv_energy, best_idx % size, best_idx / size, -1.0);
        ranks[best_idx] = rank as u32;
    }

    ranks
        .into_iter()
        .map(|r| (r as f32 + 0.5) / (n as f32))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blue_noise_mask_is_uniform_permutation() {
        let mask = blue_noise_64();
        assert_eq!(mask.len(), 64 * 64);
        let mean: f32 = mask.iter().sum::<f32>() / mask.len() as f32;
        assert!((mean - 0.5).abs() < 1e-4, "unexpected mean {mean}");
    }
}
