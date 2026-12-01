//! Unicode Braille and ASCII text renderings.

use image::RgbaImage;

use crate::color::Rgb;

/// Render an image as high-resolution Unicode Braille characters (`U+2800..U+28FF`, 2x4 subpixels).
#[must_use]
pub fn render_braille(img: &RgbaImage, max_cols: Option<u32>) -> String {
    // Standard Braille dot bit mapping for (dx, dy) in 2x4 cell.
    const DOT_BITS: [[u8; 4]; 2] = [[0x01, 0x02, 0x04, 0x40], [0x08, 0x10, 0x20, 0x80]];

    let target_cols = max_cols.unwrap_or(60).clamp(4, 240);
    let target_w = target_cols * 2;
    let src = if img.width() > target_w {
        let ratio = target_w as f32 / img.width() as f32;
        let target_h = ((img.height() as f32) * ratio).round().max(4.0) as u32;
        image::imageops::resize(
            img,
            target_w,
            target_h,
            image::imageops::FilterType::Nearest,
        )
    } else {
        img.clone()
    };

    // Adaptive luminance midpoint so both dark-on-light and light-on-dark palettes render clearly.
    let mut min_l = 1.0f32;
    let mut max_l = 0.0f32;
    for px in src.pixels() {
        if px[3] >= 128 {
            let l = Rgb::new(px[0], px[1], px[2]).lightness();
            min_l = min_l.min(l);
            max_l = max_l.max(l);
        }
    }
    let mid = f32::midpoint(min_l, max_l);

    let w = src.width();
    let h = src.height();
    let mut out = String::new();

    for cy in (0..h).step_by(4) {
        for cx in (0..w).step_by(2) {
            let mut mask = 0u8;
            for dx in 0..2u32 {
                for dy in 0..4u32 {
                    let x = cx + dx;
                    let y = cy + dy;
                    if x < w && y < h {
                        let px = *src.get_pixel(x, y);
                        if px[3] >= 128 && Rgb::new(px[0], px[1], px[2]).lightness() > mid {
                            mask |= DOT_BITS[dx as usize][dy as usize];
                        }
                    }
                }
            }
            let ch = char::from_u32(0x2800 + u32::from(mask)).unwrap_or(' ');
            out.push(ch);
        }
        out.push('\n');
    }

    out
}

/// Render an image as classic density-ramp ASCII text art.
#[must_use]
pub fn render_ascii(img: &RgbaImage, max_cols: Option<u32>) -> String {
    const RAMP: &[u8] = b" .:-=+*#%@";
    let target_w = max_cols.unwrap_or(80).clamp(8, 240);
    // Account for ~2:1 terminal character cell aspect ratio.
    let ratio = target_w as f32 / img.width().max(1) as f32;
    let target_h = ((img.height() as f32) * ratio * 0.5).round().max(1.0) as u32;
    let resized = image::imageops::resize(
        img,
        target_w,
        target_h,
        image::imageops::FilterType::Nearest,
    );

    let mut out = String::with_capacity((target_w as usize + 1) * target_h as usize);
    for y in 0..resized.height() {
        for x in 0..resized.width() {
            let px = *resized.get_pixel(x, y);
            if px[3] < 64 {
                out.push(' ');
            } else {
                let l = Rgb::new(px[0], px[1], px[2]).lightness().clamp(0.0, 1.0);
                let idx = ((l * (RAMP.len() - 1) as f32).round() as usize).min(RAMP.len() - 1);
                out.push(char::from(RAMP[idx]));
            }
        }
        out.push('\n');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    #[test]
    fn braille_and_ascii_render_non_empty() {
        let mut img = RgbaImage::from_pixel(16, 16, Rgba([0, 0, 0, 255]));
        for y in 0..8 {
            for x in 0..16 {
                img.put_pixel(x, y, Rgba([255, 255, 255, 255]));
            }
        }
        let braille = render_braille(&img, Some(8));
        assert!(braille.contains('\u{28ff}'));
        let ascii = render_ascii(&img, Some(16));
        assert!(ascii.contains('@'));
    }
}
