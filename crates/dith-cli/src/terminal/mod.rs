//! Terminal output: the fullscreen viewer, inline Kitty previews and tmux detection.

pub(crate) mod viewer;

use std::io::{self, IsTerminal, Write};

use anyhow::{Context, Result};
use dith_core::encode::{ExportOptions, KittyOptions, render_kitty};
use image::RgbaImage;

/// Whether Kitty escape sequences need tmux DCS passthrough: only when running interactively
/// inside tmux.
pub(crate) fn tmux_passthrough() -> bool {
    std::env::var_os("TMUX").is_some() && std::io::IsTerminal::is_terminal(&std::io::stdout())
}

pub(crate) fn emit_inline_kitty(
    img: &RgbaImage,
    export: &ExportOptions,
    as_json: bool,
) -> Result<()> {
    if as_json && !io::stderr().is_terminal() {
        return Ok(());
    }
    let kitty_opts = KittyOptions {
        cols: export.view_cols.or(export.text_width),
        rows: export.view_rows,
        tmux_passthrough: if as_json {
            std::env::var_os("TMUX").is_some() && io::stderr().is_terminal()
        } else {
            crate::terminal::tmux_passthrough()
        },
        trailing_newline: true,
        no_cursor_move: false,
        image_id: None,
    };
    let seq = render_kitty(img, kitty_opts)?;
    if as_json {
        let mut stderr = io::stderr().lock();
        stderr
            .write_all(seq.as_bytes())
            .context("writing Kitty graphics preview to stderr")?;
        stderr.flush().context("flushing stderr")?;
    } else {
        let mut stdout = io::stdout().lock();
        stdout
            .write_all(seq.as_bytes())
            .context("writing Kitty graphics preview to stdout")?;
        stdout.flush().context("flushing stdout")?;
    }
    Ok(())
}
