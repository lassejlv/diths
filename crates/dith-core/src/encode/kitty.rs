//! Kitty graphics protocol escape sequences for pixel-exact terminal previews.

use std::fmt::Write as _;

use anyhow::{Context, Result};
use image::RgbaImage;

use crate::encode::encode_fast_png_bytes;

/// Maximum Base64 payload bytes per Kitty graphics protocol chunk (per Kitty spec).
const KITTY_CHUNK_SIZE: usize = 4096;

/// Options controlling Kitty graphics protocol terminal rendering.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KittyOptions {
    /// Optional display width in terminal character columns (`c=`).
    pub cols: Option<u32>,
    /// Optional display height in terminal character rows (`r=`).
    pub rows: Option<u32>,
    /// Wrap escape sequences in tmux DCS passthrough (`\x1bPtmux;...\x1b\\`).
    pub tmux_passthrough: bool,
    /// Append a trailing newline after the final chunk (disable for exact cursor placement in fullscreen).
    pub trailing_newline: bool,
    /// Emit `C=1` so the terminal does not advance the text cursor after placing the image.
    pub no_cursor_move: bool,
    /// Optional stable Kitty image ID (`i=N,p=1`) for flicker-free atomic in-place frame updates.
    pub image_id: Option<u32>,
}

impl Default for KittyOptions {
    fn default() -> Self {
        Self {
            cols: None,
            rows: None,
            tmux_passthrough: false,
            trailing_newline: true,
            no_cursor_move: false,
            image_id: None,
        }
    }
}

/// Escape sequence that clears all Kitty graphics placements from the current screen.
#[must_use]
pub const fn kitty_clear_sequence(tmux_passthrough: bool) -> &'static str {
    if tmux_passthrough {
        "\x1bPtmux;\x1b\x1b_Ga=d,d=A,q=2\x1b\x1b\\\x1b\\"
    } else {
        "\x1b_Ga=d,d=A,q=2\x1b\\"
    }
}

/// Render an image as chunked Kitty graphics protocol escape sequences (PNG `f=100`, direct `t=d`).
///
/// Works natively in Kitty, Ghostty, `WezTerm`, Konsole, and other terminals supporting the Kitty
/// graphics protocol. Set `opts.tmux_passthrough` to wrap chunks in tmux DCS passthrough.
///
/// # Errors
/// Returns an error if lossless PNG encoding fails.
pub fn render_kitty(img: &RgbaImage, opts: KittyOptions) -> Result<String> {
    let png_bytes =
        encode_fast_png_bytes(img).context("encoding PNG payload for Kitty graphics protocol")?;
    Ok(encode_kitty_png(&png_bytes, opts))
}

/// Wrap pre-encoded PNG bytes into chunked Kitty graphics protocol APC escape sequences.
#[must_use]
pub fn encode_kitty_png(png_bytes: &[u8], opts: KittyOptions) -> String {
    let encoded = base64_encode(png_bytes);
    let total_len = encoded.len();
    let chunk_count = total_len.div_ceil(KITTY_CHUNK_SIZE).max(1);

    let mut out = String::with_capacity(total_len + chunk_count * 48);

    for (idx, chunk) in encoded.as_bytes().chunks(KITTY_CHUNK_SIZE).enumerate() {
        let is_first = idx == 0;
        let is_last = idx + 1 == chunk_count;
        let more = u8::from(!is_last);
        let chunk_str = std::str::from_utf8(chunk).unwrap_or("");

        if opts.tmux_passthrough {
            out.push_str("\x1bPtmux;\x1b\x1b_G");
        } else {
            out.push_str("\x1b_G");
        }

        if is_first {
            // a=T: transmit and display, f=100: PNG, t=d: direct payload, q=2: quiet (no acks).
            out.push_str("a=T,f=100,t=d,q=2");
            if let Some(id) = opts.image_id
                && id > 0
            {
                let _ = write!(out, ",i={id},p=1");
            }
            if opts.no_cursor_move {
                out.push_str(",C=1");
            }
            if let Some(cols) = opts.cols
                && cols > 0
            {
                let _ = write!(out, ",c={cols}");
            }
            if let Some(rows) = opts.rows
                && rows > 0
            {
                let _ = write!(out, ",r={rows}");
            }
            let _ = write!(out, ",m={more};{chunk_str}");
        } else {
            let _ = write!(out, "m={more};{chunk_str}");
        }

        if opts.tmux_passthrough {
            out.push_str("\x1b\x1b\\\x1b\\");
        } else {
            out.push_str("\x1b\\");
        }
    }

    if opts.trailing_newline {
        out.push('\n');
    }
    out
}

/// Standard RFC 4648 Base64 encoder (zero extra dependencies).
fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    let (chunks, rem) = input.as_chunks::<3>();
    for chunk in chunks {
        let n = (u32::from(chunk[0]) << 16) | (u32::from(chunk[1]) << 8) | u32::from(chunk[2]);
        out.push(char::from(TABLE[((n >> 18) & 0x3F) as usize]));
        out.push(char::from(TABLE[((n >> 12) & 0x3F) as usize]));
        out.push(char::from(TABLE[((n >> 6) & 0x3F) as usize]));
        out.push(char::from(TABLE[(n & 0x3F) as usize]));
    }
    match rem.len() {
        1 => {
            let n = u32::from(rem[0]) << 16;
            out.push(char::from(TABLE[((n >> 18) & 0x3F) as usize]));
            out.push(char::from(TABLE[((n >> 12) & 0x3F) as usize]));
            out.push('=');
            out.push('=');
        }
        2 => {
            let n = (u32::from(rem[0]) << 16) | (u32::from(rem[1]) << 8);
            out.push(char::from(TABLE[((n >> 18) & 0x3F) as usize]));
            out.push(char::from(TABLE[((n >> 12) & 0x3F) as usize]));
            out.push(char::from(TABLE[((n >> 6) & 0x3F) as usize]));
            out.push('=');
        }
        _ => {}
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    #[test]
    fn base64_matches_rfc4648_vectors() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foob"), "Zm9vYg==");
        assert_eq!(base64_encode(b"fooba"), "Zm9vYmE=");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn kitty_graphics_chunks_and_headers_follow_spec() {
        let img = RgbaImage::from_pixel(8, 8, Rgba([20, 40, 180, 255]));
        let single = render_kitty(
            &img,
            KittyOptions {
                cols: Some(40),
                rows: None,
                tmux_passthrough: false,
                trailing_newline: true,
                no_cursor_move: false,
                image_id: None,
            },
        )
        .unwrap();
        assert!(single.starts_with("\x1b_Ga=T,f=100,t=d,q=2,c=40,m=0;"));
        assert!(single.ends_with("\x1b\\\n"));

        // Verify stable image_id framing for flicker-free animation replacement.
        let atomic = encode_kitty_png(
            b"hi",
            KittyOptions {
                image_id: Some(1),
                no_cursor_move: true,
                trailing_newline: false,
                ..KittyOptions::default()
            },
        );
        assert!(atomic.starts_with("\x1b_Ga=T,f=100,t=d,q=2,i=1,p=1,C=1,m=0;"));

        // Verify multi-chunk framing (>4096 base64 chars).
        let big_payload = vec![0xABu8; 4000];
        let multi = encode_kitty_png(&big_payload, KittyOptions::default());
        assert!(multi.starts_with("\x1b_Ga=T,f=100,t=d,q=2,m=1;"));
        assert!(multi.contains("\x1b\\\x1b_Gm=0;"));
        assert!(multi.ends_with("\x1b\\\n"));

        // Verify tmux DCS passthrough doubles ESC bytes.
        let tmux = encode_kitty_png(
            b"hi",
            KittyOptions {
                cols: None,
                rows: None,
                tmux_passthrough: true,
                trailing_newline: true,
                no_cursor_move: false,
                image_id: None,
            },
        );
        assert!(tmux.starts_with("\x1bPtmux;\x1b\x1b_Ga=T,f=100,t=d,q=2,m=0;"));
        assert!(tmux.ends_with("\x1b\x1b\\\x1b\\\n"));
    }
}
