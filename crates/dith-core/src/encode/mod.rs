//! Image export: PNG, WebP, JPEG, GIF, BMP, TIFF, vector SVG, Kitty graphics, Braille and ASCII.

use std::io::Cursor;
use std::path::Path;

use anyhow::{Context, Result};
use image::{DynamicImage, ImageFormat, RgbaImage};
use serde::{Deserialize, Serialize};

mod bmp;
pub(crate) mod gif_lzw;
pub(crate) mod indexed;
mod jpeg;
mod kitty;
mod png;
pub(crate) mod png_optimize;
mod text;
mod tiff;
mod vector;
pub(crate) mod webp;

use bmp::encode_bmp;
use jpeg::jpeg_with_optimal_huffman;
use tiff::encode_tiff;

pub use kitty::{KittyOptions, encode_kitty_png, kitty_clear_sequence, render_kitty};
pub use png::{encode_fast_png_bytes, encode_optimized_png_bytes, encode_png_bytes};
pub use text::{render_ascii, render_braille};
pub use vector::{SvgShape, render_svg};

/// Supported output file and terminal formats.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "clap", derive(clap::ValueEnum))]
#[serde(rename_all = "kebab-case")]
pub enum OutputFormat {
    /// Lossless PNG (recommended for crisp pixel-exact dithers).
    #[default]
    Png,
    /// Lossless WebP.
    Webp,
    /// JPEG (flattens alpha).
    Jpeg,
    /// Animated-capable GIF (crisp indexed output).
    Gif,
    /// Lossless BMP (palettized 1/4/8-bit when opaque with at most 256 colors).
    Bmp,
    /// Lossless Deflate-compressed TIFF.
    Tiff,
    /// Crisp vector SVG (run-length merged rects or halftone circles/dots).
    Svg,
    /// Pixel-exact inline terminal preview using the Kitty graphics protocol (Kitty, Ghostty, `WezTerm`).
    Kitty,
    /// High-density Unicode Braille text art (2x4 subpixels per glyph).
    Braille,
    /// Classic shaded ASCII text art.
    Ascii,
}

/// Options controlling vector SVG, Kitty graphics, and text rendering.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct ExportOptions {
    pub format: Option<OutputFormat>,
    pub svg_shape: SvgShape,
    /// Skip emitting SVG shapes for the most frequent color (or explicit transparent background).
    pub svg_skip_bg: bool,
    /// Maximum character columns when rendering `braille` or `ascii`.
    pub text_width: Option<u32>,
    /// Display width in terminal columns when rendering inline with Kitty graphics (`c=`).
    pub view_cols: Option<u32>,
    /// Display height in terminal rows when rendering inline with Kitty graphics (`r=`).
    pub view_rows: Option<u32>,
    /// Spend extra CPU on the smallest lossless PNG/APNG (palette, filter, and Zopfli search), and
    /// on JPEG Huffman tables fitted to the image (the decoded pixels stay the same).
    #[serde(default)]
    pub optimize: bool,
}

impl OutputFormat {
    /// Infer format from file extension when `--format` is not explicitly specified.
    #[must_use]
    pub fn infer_from_path(path: &Path) -> Self {
        match path
            .extension()
            .and_then(|e| e.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref()
        {
            Some("webp") => Self::Webp,
            Some("jpg" | "jpeg") => Self::Jpeg,
            Some("gif") => Self::Gif,
            Some("bmp") => Self::Bmp,
            Some("tif" | "tiff") => Self::Tiff,
            Some("svg") => Self::Svg,
            Some("kitty") => Self::Kitty,
            Some("braille") => Self::Braille,
            Some("txt" | "asc" | "ascii") => Self::Ascii,
            _ => Self::Png,
        }
    }

    /// Canonical CLI slug.
    #[must_use]
    pub const fn id(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Webp => "webp",
            Self::Jpeg => "jpeg",
            Self::Gif => "gif",
            Self::Bmp => "bmp",
            Self::Tiff => "tiff",
            Self::Svg => "svg",
            Self::Kitty => "kitty",
            Self::Braille => "braille",
            Self::Ascii => "ascii",
        }
    }

    /// Whether this format emits UTF-8 text or terminal escape sequences directly to stdout.
    #[must_use]
    pub const fn is_text(self) -> bool {
        matches!(self, Self::Svg | Self::Kitty | Self::Braille | Self::Ascii)
    }
}

/// Encode `img` into raw bytes in the requested format.
///
/// # Errors
/// Returns an error if the image encoder fails.
pub fn encode_image(
    img: &RgbaImage,
    format: OutputFormat,
    export: &ExportOptions,
) -> Result<Vec<u8>> {
    match format {
        OutputFormat::Svg => Ok(render_svg(img, export.svg_shape, export.svg_skip_bg).into_bytes()),
        OutputFormat::Kitty => {
            let kitty_opts = KittyOptions {
                cols: export.view_cols.or(export.text_width),
                rows: export.view_rows,
                tmux_passthrough: false,
                trailing_newline: true,
                no_cursor_move: false,
                image_id: None,
            };
            Ok(render_kitty(img, kitty_opts)?.into_bytes())
        }
        OutputFormat::Braille => Ok(render_braille(img, export.text_width).into_bytes()),
        OutputFormat::Ascii => Ok(render_ascii(img, export.text_width).into_bytes()),
        OutputFormat::Png if export.optimize => encode_optimized_png_bytes(img),
        OutputFormat::Png => encode_png_bytes(img),
        OutputFormat::Webp => crate::encode::webp::encode_lossless(img),
        OutputFormat::Bmp => encode_bmp(img),
        OutputFormat::Tiff => encode_tiff(img),
        OutputFormat::Jpeg | OutputFormat::Gif => {
            if matches!(format, OutputFormat::Gif)
                && let Some(bytes) = crate::encode::gif_lzw::encode_still(img)
            {
                return Ok(bytes);
            }
            let dyn_img = if matches!(format, OutputFormat::Jpeg) {
                DynamicImage::ImageRgba8(img.clone()).to_rgb8().into()
            } else {
                DynamicImage::ImageRgba8(img.clone())
            };
            let img_fmt = match format {
                OutputFormat::Jpeg => ImageFormat::Jpeg,
                OutputFormat::Gif => ImageFormat::Gif,
                OutputFormat::Png
                | OutputFormat::Webp
                | OutputFormat::Bmp
                | OutputFormat::Tiff
                | OutputFormat::Svg
                | OutputFormat::Kitty
                | OutputFormat::Braille
                | OutputFormat::Ascii => {
                    unreachable!("PNG, WebP, BMP, TIFF, and text/terminal formats handled above")
                }
            };
            let mut cursor = Cursor::new(Vec::new());
            dyn_img
                .write_to(&mut cursor, img_fmt)
                .with_context(|| format!("encoding {} output", format.id()))?;
            let bytes = cursor.into_inner();
            Ok(match format {
                OutputFormat::Jpeg if export.optimize => {
                    jpeg_with_optimal_huffman(&bytes).unwrap_or(bytes)
                }
                _ => bytes,
            })
        }
    }
}

#[cfg(test)]
pub(crate) mod test_support {
    use image::{Rgba, RgbaImage};

    pub(crate) fn layout_samples() -> Vec<RgbaImage> {
        let mut two_tone = RgbaImage::from_pixel(13, 5, Rgba([244, 240, 228, 255]));
        two_tone.put_pixel(12, 4, Rgba([26, 43, 140, 255]));
        let mut cutout = two_tone.clone();
        cutout.put_pixel(0, 0, Rgba([0, 0, 0, 0]));
        cutout.put_pixel(1, 0, Rgba([9, 9, 9, 100]));
        let tones = |n: u32| {
            RgbaImage::from_fn(37, 23, move |x, y| {
                let i = ((x * 7 + y * 3) % n) as u8;
                Rgba([i * 11, 255 - i * 5, i, 255])
            })
        };
        let photo = RgbaImage::from_fn(32, 32, |x, y| Rgba([(x * 8) as u8, (y * 8) as u8, 7, 255]));
        let translucent =
            RgbaImage::from_fn(32, 32, |x, y| Rgba([(x * 8) as u8, 90, 7, (y * 8) as u8]));
        let gray = RgbaImage::from_fn(30, 20, |x, y| {
            let v = if (x + y) % 3 == 0 { 0 } else { 200 };
            Rgba([v, v, v, 255])
        });
        vec![
            two_tone,
            cutout,
            tones(5),
            tones(20),
            photo,
            translucent,
            gray,
        ]
    }
}
