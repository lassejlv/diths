//! Helper for packages/diths/oracle/generate.mjs, which freezes v0.8.1's output as the oracle for
//! the TypeScript port. It decodes output files into raw RGBA frames with the same image crate
//! dith uses, and rasterizes SVG fixtures with the same resvg.
//!
//! ~~~text
//! cargo build --release -p dith-core --example oracle
//! target/release/examples/oracle decode <file> <out.rgba>
//! target/release/examples/oracle svg <in.svg> <width> <height> <out.png>
//! ~~~
//!
//! decode prints one JSON line: format, width, height, frames and `delays_ms`. The RGBA file holds
//! every frame, fully composited, one after another.

use std::io::Cursor;
use std::path::Path;

use anyhow::{Context, Result, bail};
use dith_core::image::codecs::gif::GifDecoder;
use dith_core::image::codecs::png::PngDecoder;
use dith_core::image::{self, AnimationDecoder, Frame, ImageFormat};

fn frames_of<'a>(decoder: impl AnimationDecoder<'a>) -> Result<Vec<Frame>> {
    decoder
        .into_frames()
        .collect_frames()
        .context("decoding animation frames")
}

fn decode(input: &Path, output: &Path) -> Result<()> {
    let bytes = std::fs::read(input).with_context(|| format!("reading {}", input.display()))?;
    let format = image::guess_format(&bytes).context("guessing the image format")?;
    let frames = match format {
        ImageFormat::Gif => Some(frames_of(GifDecoder::new(Cursor::new(&bytes))?)?),
        ImageFormat::Png => {
            let png = PngDecoder::new(Cursor::new(&bytes))?;
            if png.is_apng()? {
                Some(frames_of(png.apng()?)?)
            } else {
                None
            }
        }
        _ => None,
    };
    let (width, height, delays, rgba) = if let Some(frames) = frames {
        let first = frames.first().context("animation has no frames")?;
        let (width, height) = first.buffer().dimensions();
        let delays: Vec<u32> = frames
            .iter()
            .map(|f| {
                let (num, den) = f.delay().numer_denom_ms();
                num / den.max(1)
            })
            .collect();
        let mut rgba = Vec::new();
        for frame in &frames {
            rgba.extend_from_slice(frame.buffer().as_raw());
        }
        (width, height, delays, rgba)
    } else {
        let img = image::load_from_memory(&bytes)
            .context("decoding image")?
            .into_rgba8();
        let (width, height) = img.dimensions();
        (width, height, Vec::new(), img.into_raw())
    };
    std::fs::write(output, &rgba).with_context(|| format!("writing {}", output.display()))?;
    let meta = serde_json::json!({
        "format": format!("{format:?}").to_lowercase(),
        "width": width,
        "height": height,
        "frames": delays.len().max(1),
        "delays_ms": delays,
    });
    println!("{meta}");
    Ok(())
}

fn rasterize(input: &Path, width: u32, height: u32, output: &Path) -> Result<()> {
    let bytes = std::fs::read(input).with_context(|| format!("reading {}", input.display()))?;
    dith_core::svg::rasterize(&bytes, width, height)?
        .save_with_format(output, ImageFormat::Png)
        .with_context(|| format!("writing {}", output.display()))
}

fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.as_slice() {
        [cmd, input, output] if cmd == "decode" => decode(Path::new(input), Path::new(output)),
        [cmd, input, width, height, output] if cmd == "svg" => rasterize(
            Path::new(input),
            width.parse().context("width")?,
            height.parse().context("height")?,
            Path::new(output),
        ),
        _ => {
            bail!("usage: oracle decode <file> <out.rgba> | oracle svg <in.svg> <w> <h> <out.png>")
        }
    }
}
