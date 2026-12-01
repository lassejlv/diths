//! Error diffusion kernels (Floyd-Steinberg through Sierra) and tone-adaptive Ostromoukhov.

use std::sync::LazyLock;

use image::{Rgba, RgbaImage};

use super::{DitherOptions, palette_work_color, pixel_to_work};
use crate::color::ColorSpace;
use crate::palette::Palette;
use crate::rng::SplitMix64;

/// Columns of padding on each side of a diffusion row, so that taps near the image edge land in
/// cells nothing reads instead of needing a bounds test per tap.
const ROW_PAD: usize = 2;

/// The three rows that error diffusion can still reach: the working-space value of every pixel
/// plus the error diffused into it so far. Rows enter as the scan approaches and each cell
/// receives its additions in the same order as with a whole-image buffer, so the sums are
/// bit-identical while the memory in play stays a few kilobytes.
struct DiffusionRows<'a> {
    src: &'a [u8],
    width: usize,
    space: ColorSpace,
    current: Vec<[f32; 3]>,
    next: Vec<[f32; 3]>,
    after: Vec<[f32; 3]>,
}

impl<'a> DiffusionRows<'a> {
    fn new(img: &'a RgbaImage, space: ColorSpace) -> Self {
        let width = img.width() as usize;
        let mut rows = Self {
            src: img.as_raw(),
            width,
            space,
            current: vec![[0.0; 3]; width + 2 * ROW_PAD],
            next: vec![[0.0; 3]; width + 2 * ROW_PAD],
            after: vec![[0.0; 3]; width + 2 * ROW_PAD],
        };
        Self::load(rows.src, width, space, 0, &mut rows.current);
        Self::load(rows.src, width, space, 1, &mut rows.next);
        rows
    }

    /// Reset `row` to the working-space values of source row `y`; past the last row it is left
    /// as a scratch target.
    fn load(src: &[u8], width: usize, space: ColorSpace, y: usize, row: &mut [[f32; 3]]) {
        let Some(pixels) = src.get(y * width * 4..(y + 1) * width * 4) else {
            return;
        };
        row.fill([0.0; 3]);
        for (cell, px) in row[ROW_PAD..].iter_mut().zip(pixels.as_chunks::<4>().0) {
            *cell = pixel_to_work(Rgba(*px), space);
        }
    }

    /// Bring in row `y + 2` before row `y` is diffused.
    fn begin_row(&mut self, y: usize) {
        Self::load(self.src, self.width, self.space, y + 2, &mut self.after);
    }

    /// Row `y` is finished: the next row becomes current.
    fn end_row(&mut self) {
        std::mem::swap(&mut self.current, &mut self.next);
        std::mem::swap(&mut self.next, &mut self.after);
    }
}

#[inline]
fn add_error(cell: &mut [f32; 3], err: [f32; 3], factor: f32) {
    cell[0] += err[0] * factor;
    cell[1] += err[1] * factor;
    cell[2] += err[2] * factor;
}

/// Error diffusion with a fixed kernel: `same` holds the weights for the pixels 1, 2, ... ahead on
/// the current row, `next` and `after` the `(dx, weight)` taps on the two rows below.
pub(super) fn diffuse_kernel<const SAME: usize, const NEXT: usize, const AFTER: usize>(
    img: &RgbaImage,
    palette: &Palette,
    opts: &DitherOptions,
    same: [f32; SAME],
    next: [(isize, f32); NEXT],
    after: [(isize, f32); AFTER],
    divisor: f32,
) -> RgbaImage {
    let w = img.width() as usize;
    let h = img.height() as usize;
    let src = img.as_raw();
    let mut dst = vec![0u8; w * h * 4];
    let same = same.map(|weight| weight / divisor);
    let next = next.map(|(dx, weight)| (dx, weight / divisor));
    let after = after.map(|(dx, weight)| (dx, weight / divisor));

    let strength = opts.strength.clamp(0.0, 1.5);
    let bias = opts.bias.clamp(-0.5, 0.5);
    let noise = opts.noise.clamp(0.0, 0.5);
    let mut rng = SplitMix64::new(opts.seed ^ 0xD174_E800_1234_5678);
    let palette_rgb = palette.colors();
    let matcher = palette.matcher(opts.color_space);
    let mut rows = DiffusionRows::new(img, opts.color_space);

    for y in 0..h {
        rows.begin_row(y);
        let reverse = opts.serpentine && (y % 2 == 1);
        let dir: isize = if reverse { -1 } else { 1 };
        let src_row = &src[y * w * 4..(y + 1) * w * 4];
        let out_row = &mut dst[y * w * 4..(y + 1) * w * 4];
        // Error for the very next pixel stays out of the row buffer until that pixel is read.
        // Where there is none yet it is zero: adding it can only turn -0.0 into +0.0, and no
        // palette choice depends on the sign of a zero (see `quantization_sample`).
        let mut ahead = [0.0f32; 3];
        for step in 0..w {
            let x = if reverse { w - 1 - step } else { step };
            let alpha = src_row[x * 4 + 3];
            if alpha == 0 {
                ahead = [0.0; 3];
                continue;
            }

            let i = x + ROW_PAD;
            let cell = rows.current[i];
            let bpx = [cell[0] + ahead[0], cell[1] + ahead[1], cell[2] + ahead[2]];
            let cur = quantization_sample(bpx, bias, noise, &mut rng);
            let chosen_idx = matcher.nearest(cur);
            let chosen_rgb = palette_rgb[chosen_idx];
            let chosen_work = palette_work_color(palette, chosen_idx, opts.color_space);
            out_row[x * 4..x * 4 + 4].copy_from_slice(&[
                chosen_rgb.r,
                chosen_rgb.g,
                chosen_rgb.b,
                alpha,
            ]);

            // Compute un-biased quantization error so bias doesn't accumulate unboundedly.
            let err = diffusion_error(bpx, chosen_work, strength);
            ahead = [err[0] * same[0], err[1] * same[0], err[2] * same[0]];
            for (distance, &factor) in same.iter().enumerate().skip(1) {
                let n = i.wrapping_add_signed((distance as isize + 1) * dir);
                add_error(&mut rows.current[n], err, factor);
            }
            for &(dx, factor) in &next {
                add_error(&mut rows.next[i.wrapping_add_signed(dx * dir)], err, factor);
            }
            for &(dx, factor) in &after {
                add_error(
                    &mut rows.after[i.wrapping_add_signed(dx * dir)],
                    err,
                    factor,
                );
            }
        }
        rows.end_row();
    }

    RgbaImage::from_raw(img.width(), img.height(), dst)
        .unwrap_or_else(|| RgbaImage::new(img.width(), img.height()))
}

/// The value matched against the palette: the accumulated pixel plus bias and jitter, clamped.
#[inline]
fn quantization_sample(bpx: [f32; 3], bias: f32, noise: f32, rng: &mut SplitMix64) -> [f32; 3] {
    if noise > 1e-5 {
        let jitter = (rng.next_f32() - 0.5) * noise;
        return bpx.map(|v| (v + bias + jitter).clamp(0.0, 1.0));
    }
    if bias == 0.0 {
        // `v + 0.0 + 0.0` only ever turns -0.0 into 0.0, so the two additions can be skipped.
        // The sign of a zero never changes a palette choice: every distance squares the
        // difference, -0.0 - c equals 0.0 - c, and Oklab clamps negatives to zero first. Any
        // value computed from a zero of either sign is then equal up to that sign as well.
        return bpx.map(|v| v.clamp(0.0, 1.0));
    }
    bpx.map(|v| (v + bias + 0.0).clamp(0.0, 1.0))
}

/// `(accumulated - chosen) * strength` per channel.
#[inline]
fn diffusion_error(bpx: [f32; 3], chosen: [f32; 3], strength: f32) -> [f32; 3] {
    let diff = [bpx[0] - chosen[0], bpx[1] - chosen[1], bpx[2] - chosen[2]];
    // Multiplying by exactly 1.0 returns the same bits.
    if strength.to_bits() == 1.0f32.to_bits() {
        diff
    } else {
        diff.map(|d| d * strength)
    }
}

/// Precomputed 256-entry Ostromoukhov (SIGGRAPH 2001) tone-adaptive diffusion weight LUT.
static OSTROMOUKHOV_LUT: LazyLock<[[f32; 3]; 256]> = LazyLock::new(|| {
    // Keyframes from Ostromoukhov (2001) Table 1 (level, d_right, d_down_left, d_down).
    const KEYS: &[(usize, f32, f32, f32)] = &[
        (0, 13.0, 0.0, 5.0),
        (1, 13.0, 0.0, 5.0),
        (2, 21.0, 0.0, 10.0),
        (3, 7.0, 0.0, 4.0),
        (4, 8.0, 0.0, 5.0),
        (6, 47.0, 3.0, 28.0),
        (8, 23.0, 3.0, 13.0),
        (10, 15.0, 3.0, 8.0),
        (14, 22.0, 6.0, 11.0),
        (18, 43.0, 15.0, 20.0),
        (24, 7.0, 3.0, 3.0),
        (30, 501.0, 224.0, 211.0),
        (36, 249.0, 116.0, 103.0),
        (44, 165.0, 80.0, 67.0),
        (52, 123.0, 62.0, 49.0),
        (64, 489.0, 256.0, 200.0),
        (76, 81.0, 44.0, 31.0),
        (88, 483.0, 268.0, 181.0),
        (96, 60.0, 35.0, 23.0),
        (104, 53.0, 33.0, 19.0),
        (112, 237.0, 157.0, 80.0),
        (120, 471.0, 323.0, 153.0),
        (127, 7.0, 5.0, 3.0),
    ];

    let mut table = [[0.0f32; 3]; 256];
    for (level, slot) in table.iter_mut().enumerate() {
        let i = if level > 127 { 255 - level } else { level };
        let mut lo = KEYS[0];
        let mut hi = KEYS[KEYS.len() - 1];
        for w in KEYS.windows(2) {
            if i >= w[0].0 && i <= w[1].0 {
                lo = w[0];
                hi = w[1];
                break;
            }
        }
        let span = (hi.0.saturating_sub(lo.0)).max(1) as f32;
        let t = (i.saturating_sub(lo.0)) as f32 / span;

        let lo_sum = lo.1 + lo.2 + lo.3;
        let hi_sum = hi.1 + hi.2 + hi.3;
        let w0 = (lo.1 / lo_sum) * (1.0 - t) + (hi.1 / hi_sum) * t;
        let w1 = (lo.2 / lo_sum) * (1.0 - t) + (hi.2 / hi_sum) * t;
        let w2 = (lo.3 / lo_sum) * (1.0 - t) + (hi.3 / hi_sum) * t;
        let norm = w0 + w1 + w2;
        *slot = [w0 / norm, w1 / norm, w2 / norm];
    }
    table
});

#[inline]
fn ostromoukhov_weights(level: u8) -> [f32; 3] {
    OSTROMOUKHOV_LUT[usize::from(level)]
}

pub(super) fn diffuse_ostromoukhov(
    img: &RgbaImage,
    palette: &Palette,
    opts: &DitherOptions,
) -> RgbaImage {
    let w = img.width() as usize;
    let h = img.height() as usize;
    let src = img.as_raw();
    let mut dst = vec![0u8; w * h * 4];

    let strength = opts.strength.clamp(0.0, 1.5);
    let bias = opts.bias.clamp(-0.5, 0.5);
    let noise = opts.noise.clamp(0.0, 0.5);
    let mut rng = SplitMix64::new(opts.seed ^ 0x0578_0300_ABCD_EF01);
    let palette_rgb = palette.colors();
    let matcher = palette.matcher(opts.color_space);
    let mut rows = DiffusionRows::new(img, opts.color_space);

    for y in 0..h {
        rows.begin_row(y);
        let reverse = opts.serpentine && (y % 2 == 1);
        let dir: isize = if reverse { -1 } else { 1 };
        let src_row = &src[y * w * 4..(y + 1) * w * 4];
        let out_row = &mut dst[y * w * 4..(y + 1) * w * 4];
        let mut ahead = [0.0f32; 3];
        for step in 0..w {
            let x = if reverse { w - 1 - step } else { step };
            let px = &src_row[x * 4..x * 4 + 4];
            let alpha = px[3];
            if alpha == 0 {
                ahead = [0.0; 3];
                continue;
            }

            let i = x + ROW_PAD;
            let cell = rows.current[i];
            let bpx = [cell[0] + ahead[0], cell[1] + ahead[1], cell[2] + ahead[2]];
            let cur = quantization_sample(bpx, bias, noise, &mut rng);
            let chosen_idx = matcher.nearest(cur);
            let chosen_rgb = palette_rgb[chosen_idx];
            let chosen_work = palette_work_color(palette, chosen_idx, opts.color_space);
            out_row[x * 4..x * 4 + 4].copy_from_slice(&[
                chosen_rgb.r,
                chosen_rgb.g,
                chosen_rgb.b,
                alpha,
            ]);

            let err = diffusion_error(bpx, chosen_work, strength);
            let luma =
                (0.2126 * f32::from(px[0]) + 0.7152 * f32::from(px[1]) + 0.0722 * f32::from(px[2]))
                    .round()
                    .clamp(0.0, 255.0) as u8;
            let weights = ostromoukhov_weights(luma);
            ahead = [
                err[0] * weights[0],
                err[1] * weights[0],
                err[2] * weights[0],
            ];
            add_error(&mut rows.next[i.wrapping_add_signed(-dir)], err, weights[1]);
            add_error(&mut rows.next[i], err, weights[2]);
        }
        rows.end_row();
    }

    RgbaImage::from_raw(img.width(), img.height(), dst)
        .unwrap_or_else(|| RgbaImage::new(img.width(), img.height()))
}
