//! Size and time for every still-image encoder, with no dependency beyond the crate itself.
//!
//! ```text
//! cargo bench -p dith-core --bench encode                      # synthetic dithered stills
//! cargo bench -p dith-core --bench encode -- png webp          # only names containing a filter
//! DITH_BENCH_STILLS=dir/ cargo bench -p dith-core --bench encode
//! DITH_BENCH_OUT=out/ cargo bench -p dith-core --bench encode  # also write every encoding
//! ```
//!
//! Each encoding runs `DITH_BENCH_RUNS` times (default 5); the output size and the median wall
//! clock are printed. `DITH_BENCH_STILLS` points at a directory of already dithered `.png` files.

use std::hint::black_box;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use dith_core::encode::SvgShape;
use dith_core::generate::{GenerateOptions, Pattern, generate_pattern};
use dith_core::recipe::{DitherRecipe, run_pipeline};
use dith_core::{ExportOptions, OutputFormat, encode_image};
use image::RgbaImage;

/// Encoder variants: name, file extension, format and export options.
fn variants() -> Vec<(&'static str, &'static str, OutputFormat, ExportOptions)> {
    let plain = ExportOptions::default;
    let optimized = || ExportOptions {
        optimize: true,
        ..ExportOptions::default()
    };
    let circles = || ExportOptions {
        svg_shape: SvgShape::Circle,
        ..ExportOptions::default()
    };
    vec![
        ("png", "png", OutputFormat::Png, plain()),
        ("png-opt", "opt.png", OutputFormat::Png, optimized()),
        ("webp", "webp", OutputFormat::Webp, plain()),
        ("gif", "gif", OutputFormat::Gif, plain()),
        ("bmp", "bmp", OutputFormat::Bmp, plain()),
        ("tiff", "tiff", OutputFormat::Tiff, plain()),
        ("jpeg", "jpg", OutputFormat::Jpeg, plain()),
        ("jpeg-opt", "opt.jpg", OutputFormat::Jpeg, optimized()),
        ("svg", "svg", OutputFormat::Svg, plain()),
        ("svg-circle", "circle.svg", OutputFormat::Svg, circles()),
    ]
}

/// The stills to encode: every `.png` in `DITH_BENCH_STILLS`, or a few dithered sources.
fn stills() -> Vec<(String, RgbaImage)> {
    if let Some(dir) = std::env::var_os("DITH_BENCH_STILLS") {
        let mut paths: Vec<PathBuf> = std::fs::read_dir(&dir)
            .unwrap_or_else(|err| panic!("reading {}: {err}", dir.display()))
            .filter_map(|entry| entry.ok().map(|e| e.path()))
            .filter(|p| p.extension().is_some_and(|e| e == "png"))
            .collect();
        paths.sort();
        return paths
            .into_iter()
            .map(|path| {
                let img = image::open(&path)
                    .unwrap_or_else(|err| panic!("decoding {}: {err}", path.display()))
                    .to_rgba8();
                let stem = path
                    .file_stem()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into();
                (stem, img)
            })
            .collect();
    }
    [
        ("sphere-mac-classic", Pattern::Sphere, "mac-classic"),
        ("noise-risograph", Pattern::Noise, "risograph"),
        ("rings-gameboy", Pattern::Rings, "gameboy"),
    ]
    .into_iter()
    .map(|(name, pattern, preset)| {
        let source = generate_pattern(&GenerateOptions {
            pattern,
            width: 1024,
            height: 1024,
            ..GenerateOptions::default()
        });
        let mut recipe = DitherRecipe::from_builtin_preset(preset).expect("built-in preset");
        recipe.strip_photo_prep();
        let out = run_pipeline(&source, &recipe).expect("dither");
        (name.to_string(), out.image)
    })
    .collect()
}

fn main() {
    let filters: Vec<String> = std::env::args()
        .skip(1)
        .filter(|arg| !arg.starts_with("--"))
        .collect();
    let runs: usize = std::env::var("DITH_BENCH_RUNS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(5);
    let out_dir = std::env::var_os("DITH_BENCH_OUT").map(PathBuf::from);
    if let Some(dir) = &out_dir {
        std::fs::create_dir_all(dir).expect("creating DITH_BENCH_OUT");
    }

    for (stem, img) in stills() {
        for (format_name, extension, format, export) in variants() {
            let name = format!("{stem}/{format_name}");
            if !filters.is_empty() && !filters.iter().any(|f| name.contains(f.as_str())) {
                continue;
            }
            let mut bytes = Vec::new();
            let mut times: Vec<Duration> = (0..runs.max(1))
                .map(|_| {
                    let started = Instant::now();
                    bytes = black_box(encode_image(&img, format, &export).expect("encode"));
                    started.elapsed()
                })
                .collect();
            times.sort();
            let median = times[times.len() / 2];
            println!(
                "{name:36} {:>10} bytes {:9.2} ms",
                bytes.len(),
                median.as_secs_f64() * 1e3
            );
            if let Some(dir) = &out_dir {
                std::fs::write(dir.join(format!("{stem}.{extension}")), &bytes)
                    .expect("writing encoding");
            }
        }
    }
}
