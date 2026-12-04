//! Indexed color layouts shared by the PNG, APNG, GIF and WebP encoders.

use image::RgbaImage;
use rayon::prelude::*;

use crate::encode::png_optimize::{SIGNATURE, write_chunk};

/// The most compact exact PNG pixel layout for a set of images (one still, or every animation frame).
///
/// Dithered output almost always uses a handful of colors, so it becomes an indexed PNG at the
/// smallest bit depth that fits the palette (1, 2, 4, or 8 bits per pixel) with a `tRNS` chunk for
/// any translucent entries. Images with more than 256 distinct colors fall back to 24-bit RGB when
/// fully opaque, else 32-bit RGBA.
#[derive(Debug)]
pub(crate) enum PngLayout {
    Indexed(Vec<[u8; 4]>),
    Rgb,
    Rgba,
}

impl PngLayout {
    pub(crate) fn for_images<'a>(images: impl IntoIterator<Item = &'a RgbaImage>) -> Self {
        let mut palette: Vec<[u8; 4]> = Vec::new();
        let mut seen = ColorIndex::default();
        let mut opaque = true;
        let mut indexable = true;
        for img in images {
            let (pixels, _) = img.as_raw().as_chunks::<4>();
            let mut last = None;
            for &px in pixels {
                if last == Some(px) {
                    continue;
                }
                last = Some(px);
                opaque &= px[3] == 255;
                if indexable && seen.get(px).is_none() {
                    indexable = palette.len() < 256;
                    if indexable {
                        seen.insert(px, palette.len() as u8);
                    }
                    palette.push(px);
                }
            }
            if !indexable && !opaque {
                break;
            }
        }
        if indexable && !palette.is_empty() {
            palette.sort_by_key(|px| px[3] == 255);
            Self::Indexed(palette)
        } else if opaque {
            Self::Rgb
        } else {
            Self::Rgba
        }
    }

    fn bit_depth(&self) -> u8 {
        match self {
            Self::Indexed(palette) => match palette.len() {
                0..=2 => 1,
                3..=4 => 2,
                5..=16 => 4,
                _ => 8,
            },
            Self::Rgb | Self::Rgba => 8,
        }
    }

    pub(crate) fn configure<W: std::io::Write>(
        &self,
        encoder: &mut png::Encoder<'_, W>,
        compression: png::Compression,
    ) {
        encoder.set_compression(compression);
        match self {
            Self::Indexed(palette) => {
                encoder.set_color(png::ColorType::Indexed);
                encoder.set_depth(match self.bit_depth() {
                    1 => png::BitDepth::One,
                    2 => png::BitDepth::Two,
                    4 => png::BitDepth::Four,
                    _ => png::BitDepth::Eight,
                });
                encoder.set_palette(
                    palette
                        .iter()
                        .flat_map(|c| [c[0], c[1], c[2]])
                        .collect::<Vec<_>>(),
                );
                let trns: Vec<u8> = palette
                    .iter()
                    .map(|c| c[3])
                    .take_while(|&a| a < 255)
                    .collect();
                if !trns.is_empty() {
                    encoder.set_trns(trns);
                }
                encoder.set_filter(png::Filter::NoFilter);
            }
            Self::Rgb => {
                encoder.set_color(png::ColorType::Rgb);
                encoder.set_depth(png::BitDepth::Eight);
            }
            Self::Rgba => {
                encoder.set_color(png::ColorType::Rgba);
                encoder.set_depth(png::BitDepth::Eight);
            }
        }
    }

    /// Raw PNG scanline data (before filtering) for `img`, whose colors must be covered by this layout.
    pub(crate) fn pixel_data(&self, img: &RgbaImage) -> Vec<u8> {
        self.scanlines(img, false)
    }

    /// PNG scanlines of `img` with the filter type byte 0 (None) in front of every row.
    pub(crate) fn unfiltered_scanlines(&self, img: &RgbaImage) -> Vec<u8> {
        self.scanlines(img, true)
    }

    fn scanlines(&self, img: &RgbaImage, filter_bytes: bool) -> Vec<u8> {
        let (pixels, _) = img.as_raw().as_chunks::<4>();
        let width = img.width() as usize;
        let lead = usize::from(filter_bytes);
        match self {
            Self::Indexed(palette) => {
                let lookup = ColorIndex::from_palette(palette);
                let depth = usize::from(self.bit_depth());
                let per_byte = 8 / depth;
                let row_bytes = lead + width.div_ceil(per_byte);
                let mut out = vec![0u8; row_bytes * img.height() as usize];
                pixels
                    .par_chunks(width.max(1))
                    .zip(out.par_chunks_mut(row_bytes))
                    .for_each(|(row, out_row)| {
                        let mut run = lookup.runs(palette);
                        for (group, byte) in row.chunks(per_byte).zip(&mut out_row[lead..]) {
                            for (k, &px) in group.iter().enumerate() {
                                *byte |= run.index(px) << (8 - depth * (k + 1));
                            }
                        }
                    });
                out
            }
            Self::Rgb | Self::Rgba => {
                let channels = if matches!(self, Self::Rgb) { 3 } else { 4 };
                let mut out = Vec::with_capacity((lead + width * channels) * img.height() as usize);
                for row in pixels.chunks(width.max(1)) {
                    out.extend_from_slice(&[0][..lead]);
                    for px in row {
                        out.extend_from_slice(&px[..channels]);
                    }
                }
                out
            }
        }
    }

    /// The PNG signature, `IHDR` and, for indexed layouts, `PLTE` and `tRNS` chunks.
    pub(crate) fn png_header(&self, width: u32, height: u32) -> Vec<u8> {
        let mut out = SIGNATURE.to_vec();
        let mut ihdr = [0u8; 13];
        ihdr[..4].copy_from_slice(&width.to_be_bytes());
        ihdr[4..8].copy_from_slice(&height.to_be_bytes());
        ihdr[8] = self.bit_depth();
        ihdr[9] = match self {
            Self::Indexed(_) => 3,
            Self::Rgb => 2,
            Self::Rgba => 6,
        };
        write_chunk(&mut out, *b"IHDR", &ihdr);
        if let Self::Indexed(palette) = self {
            let plte: Vec<u8> = palette.iter().flat_map(|c| [c[0], c[1], c[2]]).collect();
            write_chunk(&mut out, *b"PLTE", &plte);
            let trns: Vec<u8> = palette
                .iter()
                .map(|c| c[3])
                .take_while(|&a| a < 255)
                .collect();
            if !trns.is_empty() {
                write_chunk(&mut out, *b"tRNS", &trns);
            }
        }
        out
    }
}

/// Open-addressed map from RGBA colors to palette indices, for palettes of at most 256 colors.
#[derive(Debug)]
pub(crate) struct ColorIndex {
    slots: Vec<(u32, u16)>,
}

impl Default for ColorIndex {
    fn default() -> Self {
        Self {
            slots: vec![(0, Self::EMPTY); 1 << Self::BITS],
        }
    }
}

impl ColorIndex {
    const BITS: u32 = 10;
    const EMPTY: u16 = u16::MAX;

    pub(crate) fn from_palette(palette: &[[u8; 4]]) -> Self {
        let mut index = Self::default();
        for (i, &color) in palette.iter().enumerate().take(256) {
            index.insert(color, i as u8);
        }
        index
    }

    fn slot(&self, key: u32) -> usize {
        let mut slot = (key.wrapping_mul(0x9E37_79B1) >> (32 - Self::BITS)) as usize;
        while self.slots[slot].1 != Self::EMPTY && self.slots[slot].0 != key {
            slot = (slot + 1) & ((1 << Self::BITS) - 1);
        }
        slot
    }

    pub(crate) fn get(&self, color: [u8; 4]) -> Option<u8> {
        let key = u32::from_le_bytes(color);
        let (_, value) = self.slots[self.slot(key)];
        (value != Self::EMPTY).then_some(value as u8)
    }

    pub(crate) fn insert(&mut self, color: [u8; 4], index: u8) {
        let key = u32::from_le_bytes(color);
        let slot = self.slot(key);
        self.slots[slot] = (key, u16::from(index));
    }

    /// A lookup into this index of `palette` for one stretch of pixels.
    fn runs(&self, palette: &[[u8; 4]]) -> RunLookup<'_> {
        RunLookup {
            colors: self,
            last: (palette.first().copied().unwrap_or_default(), 0),
        }
    }
}

/// Palette index lookup that remembers the previous pixel: dithered output repeats colors in runs,
/// and a repeat skips the hash probe.
struct RunLookup<'a> {
    colors: &'a ColorIndex,
    last: ([u8; 4], u8),
}

impl RunLookup<'_> {
    /// The palette index of `px`, or 0 for a color that is not in the palette.
    fn index(&mut self, px: [u8; 4]) -> u8 {
        if px != self.last.0 {
            self.last = (px, self.colors.get(px).unwrap_or(0));
        }
        self.last.1
    }
}

/// Pixels handed to one task when an image is indexed in parallel.
const INDEX_CHUNK: usize = 1 << 16;

/// The palette index of every pixel of `img`, whose colors must all be in `palette`.
pub(crate) fn palette_indices(img: &RgbaImage, palette: &[[u8; 4]]) -> Vec<u8> {
    let lookup = ColorIndex::from_palette(palette);
    let (pixels, _) = img.as_raw().as_chunks::<4>();
    let mut indices = vec![0u8; pixels.len()];
    pixels
        .par_chunks(INDEX_CHUNK)
        .zip(indices.par_chunks_mut(INDEX_CHUNK))
        .for_each(|(pixels, indices)| {
            let mut run = lookup.runs(palette);
            for (index, &px) in indices.iter_mut().zip(pixels) {
                *index = run.index(px);
            }
        });
    indices
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    #[test]
    fn parallel_indices_and_scanlines_match_a_pixel_by_pixel_lookup() {
        for colors in [2u32, 3, 5, 17] {
            let palette: Vec<[u8; 4]> = (0..colors as u8)
                .map(|i| [i * 13, 255 - i * 7, i, 255])
                .collect();
            let img = RgbaImage::from_fn(331, 211, |x, y| {
                Rgba(palette[((x * x + 3 * y + x * y / 7) % colors) as usize])
            });
            assert!(img.as_raw().len() / 4 > INDEX_CHUNK);
            let layout = PngLayout::for_images([&img]);
            let PngLayout::Indexed(ordered) = &layout else {
                panic!("expected an indexed layout");
            };
            let expected: Vec<u8> = img
                .pixels()
                .map(|px| ordered.iter().position(|c| *c == px.0).unwrap() as u8)
                .collect();
            assert_eq!(palette_indices(&img, ordered), expected);

            let depth = usize::from(layout.bit_depth());
            let mut packed = Vec::new();
            for row in expected.chunks(331) {
                packed.push(0);
                for group in row.chunks(8 / depth) {
                    let mut byte = 0;
                    for (k, &index) in group.iter().enumerate() {
                        byte |= index << (8 - depth * (k + 1));
                    }
                    packed.push(byte);
                }
            }
            assert_eq!(layout.unfiltered_scanlines(&img), packed);
        }
    }
}
