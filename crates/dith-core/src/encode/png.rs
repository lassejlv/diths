//! PNG encoding: fast, smallest exact layout, and the optimized (Zopfli) search.

use anyhow::{Context, Result};
use image::RgbaImage;

use crate::compress::deflate::Effort;
use crate::encode::indexed::PngLayout;
use crate::encode::png_optimize::write_chunk;

/// Encode an `RgbaImage` as the smallest lossless PNG layout that holds it exactly (for saved files).
///
/// Dithered output becomes an indexed PNG at the smallest bit depth that fits its palette (1, 2,
/// 4 or 8 bits); images with more than 256 colors fall back to RGB, or RGBA when translucent.
///
/// # Errors
/// Returns an error if PNG encoding fails.
pub fn encode_png_bytes(img: &RgbaImage) -> Result<Vec<u8>> {
    let layout = PngLayout::for_images([img]);
    if !matches!(layout, PngLayout::Indexed(_)) {
        return encode_png(img, png::Compression::High);
    }
    let scanlines = layout.unfiltered_scanlines(img);
    let mut out = layout.png_header(img.width(), img.height());
    for part in crate::compress::deflate::zlib_compress(
        &scanlines,
        scanlines.len() / img.height().max(1) as usize,
        Effort::DEFAULT,
    )
    .chunks(i32::MAX as usize)
    {
        write_chunk(&mut out, *b"IDAT", part);
    }
    write_chunk(&mut out, *b"IEND", &[]);
    Ok(out)
}

/// Like [`encode_png_bytes`], but spends far more CPU for the smallest possible file: the palette
/// order and PNG filter strategy are searched, and the image data is compressed with Zopfli.
///
/// # Errors
/// Returns an error if PNG encoding fails.
pub fn encode_optimized_png_bytes(img: &RgbaImage) -> Result<Vec<u8>> {
    crate::encode::png_optimize::recompress(&encode_png(img, png::Compression::NoCompression)?)
}

/// Fast lossless PNG encoding tailored for live interactive Kitty graphics previews.
///
/// Uses the same compact layout as [`encode_png_bytes`] with much cheaper DEFLATE settings.
///
/// # Errors
/// Returns an error if PNG encoding fails.
pub fn encode_fast_png_bytes(img: &RgbaImage) -> Result<Vec<u8>> {
    encode_png(img, png::Compression::Fast)
}

fn encode_png(img: &RgbaImage, compression: png::Compression) -> Result<Vec<u8>> {
    let layout = PngLayout::for_images([img]);
    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, img.width(), img.height());
        layout.configure(&mut encoder, compression);
        let mut writer = encoder.write_header().context("writing PNG header")?;
        writer
            .write_image_data(&layout.pixel_data(img))
            .context("writing PNG pixel data")?;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::encode::test_support::layout_samples;
    use image::Rgba;
    use std::io::Cursor;

    #[test]
    fn fast_png_indexed_and_rgba_round_trip_identically() {
        let mut dithered = RgbaImage::from_pixel(16, 12, Rgba([244, 240, 228, 255]));
        for y in 0..12 {
            for x in 0..16 {
                if (x + y) % 2 == 0 {
                    dithered.put_pixel(x, y, Rgba([26, 43, 140, 255]));
                }
            }
        }
        let indexed_bytes = encode_fast_png_bytes(&dithered).unwrap();
        let decoded = image::load_from_memory(&indexed_bytes).unwrap().to_rgba8();
        assert_eq!(decoded, dithered);

        let mut translucent = dithered;
        translucent.put_pixel(0, 0, Rgba([10, 20, 30, 128]));
        let rgba_bytes = encode_fast_png_bytes(&translucent).unwrap();
        let decoded_rgba = image::load_from_memory(&rgba_bytes).unwrap().to_rgba8();
        assert_eq!(decoded_rgba, translucent);
    }

    #[test]
    fn saved_png_uses_smallest_exact_layout() {
        let decode = |img: &RgbaImage| {
            let bytes = encode_png_bytes(img).unwrap();
            let reader = png::Decoder::new(Cursor::new(bytes.clone()))
                .read_info()
                .unwrap();
            let info = reader.info();
            let layout = (info.color_type, info.bit_depth, info.trns.is_some());
            (layout, image::load_from_memory(&bytes).unwrap().to_rgba8())
        };

        let mut two_tone = RgbaImage::from_pixel(13, 5, Rgba([244, 240, 228, 255]));
        two_tone.put_pixel(12, 4, Rgba([26, 43, 140, 255]));
        let (layout, decoded) = decode(&two_tone);
        assert_eq!(layout, (png::ColorType::Indexed, png::BitDepth::One, false));
        assert_eq!(decoded, two_tone);

        let mut cutout = two_tone.clone();
        cutout.put_pixel(0, 0, Rgba([0, 0, 0, 0]));
        cutout.put_pixel(1, 0, Rgba([9, 9, 9, 100]));
        let (layout, decoded) = decode(&cutout);
        assert_eq!(layout, (png::ColorType::Indexed, png::BitDepth::Two, true));
        assert_eq!(decoded, cutout);

        let photo = RgbaImage::from_fn(32, 32, |x, y| Rgba([(x * 8) as u8, (y * 8) as u8, 7, 255]));
        let (layout, decoded) = decode(&photo);
        assert_eq!(layout, (png::ColorType::Rgb, png::BitDepth::Eight, false));
        assert_eq!(decoded, photo);
    }

    #[test]
    fn optimized_png_round_trips_and_never_grows() {
        for img in layout_samples() {
            let optimized = encode_optimized_png_bytes(&img).unwrap();
            assert_eq!(image::load_from_memory(&optimized).unwrap().to_rgba8(), img);
            assert!(optimized.len() <= encode_png_bytes(&img).unwrap().len());
        }
    }
}
