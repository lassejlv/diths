//! Packing frames into one CSS spritesheet image.

use super::AnimFrame;
use image::{Rgba, RgbaImage};

/// Pack animation frames into a crisp PNG sprite sheet `(image, columns, rows)`.
#[must_use]
pub fn compose_spritesheet(frames: &[AnimFrame], columns: Option<u32>) -> (RgbaImage, u32, u32) {
    if frames.is_empty() {
        return (RgbaImage::from_pixel(1, 1, Rgba([0, 0, 0, 0])), 1, 1);
    }
    let count = frames.len() as u32;
    let cols = columns.unwrap_or(count).clamp(1, count);
    let rows = count.div_ceil(cols);
    let fw = frames[0].image.width();
    let fh = frames[0].image.height();

    let mut sheet = RgbaImage::from_pixel(fw * cols, fh * rows, Rgba([0, 0, 0, 0]));
    for (idx, frame) in frames.iter().enumerate() {
        let col = (idx as u32) % cols;
        let row = (idx as u32) / cols;
        let ox = col * fw;
        let oy = row * fh;
        for (x, y, &px) in frame.image.enumerate_pixels() {
            if ox + x < sheet.width() && oy + y < sheet.height() {
                sheet.put_pixel(ox + x, oy + y, px);
            }
        }
    }
    (sheet, cols, rows)
}
