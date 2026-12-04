//! Animated dithers: procedural loops, re-dithered GIFs and image sequences, temporal modes, and GIF, APNG and spritesheet output.

use std::f32::consts::PI;
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::sync::Arc;

use anyhow::Result;
use image::RgbaImage;
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::histogram::ColorUsage;
use crate::palette::Palette;

mod apng;
mod frames;
mod gif;
mod spritesheet;
mod temporal;

pub use apng::encode_apng;
pub use frames::{
    apply_holds, apply_ping_pong, decode_animated_frames, decode_gif_frames,
    generate_procedural_frames,
};
pub use gif::{encode_gif, gif_delay_centis};
pub use spritesheet::compose_spritesheet;
pub use temporal::dither_animation_frames;

/// Parse error for `START..END` sweep ranges or `DX,DY` drift vectors.
#[derive(Debug, Clone, PartialEq, Eq, Error)]
#[error("invalid range/vector '{input}': {expected}")]
pub struct ParseAnimArgError {
    pub input: String,
    pub expected: &'static str,
}

/// Inclusive floating-point parameter sweep `START..END` (e.g. `-0.4..0.2`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct FloatRange {
    pub start: f32,
    pub end: f32,
}

impl FloatRange {
    #[must_use]
    pub fn sample(self, t: f32) -> f32 {
        self.start + (self.end - self.start) * t.clamp(0.0, 1.0)
    }
}

impl FromStr for FloatRange {
    type Err = ParseAnimArgError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        let trimmed = s.trim();
        let (a, b) = trimmed
            .split_once("..")
            .or_else(|| trimmed.split_once(':'))
            .ok_or_else(|| ParseAnimArgError {
                input: trimmed.to_string(),
                expected: "expected START..END (e.g. -0.35..0.35 or 0.0..1.2)",
            })?;
        let start = a.trim().parse::<f32>().map_err(|_| ParseAnimArgError {
            input: trimmed.to_string(),
            expected: "expected valid float before '..'",
        })?;
        let end = b.trim().parse::<f32>().map_err(|_| ParseAnimArgError {
            input: trimmed.to_string(),
            expected: "expected valid float after '..'",
        })?;
        Ok(Self { start, end })
    }
}

/// Inclusive integer parameter sweep `START..END` (e.g. `12..1` for de-pixelation reveals).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct U32Range {
    pub start: u32,
    pub end: u32,
}

impl U32Range {
    #[must_use]
    pub fn sample(self, t: f32) -> u32 {
        let t = t.clamp(0.0, 1.0);
        let v = self.start as f32 + (self.end as f32 - self.start as f32) * t;
        v.round().max(1.0) as u32
    }
}

impl FromStr for U32Range {
    type Err = ParseAnimArgError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        let trimmed = s.trim();
        let (a, b) = trimmed
            .split_once("..")
            .or_else(|| trimmed.split_once(':'))
            .ok_or_else(|| ParseAnimArgError {
                input: trimmed.to_string(),
                expected: "expected START..END (e.g. 12..1 or 1..8)",
            })?;
        let start = a.trim().parse::<u32>().map_err(|_| ParseAnimArgError {
            input: trimmed.to_string(),
            expected: "expected positive integer before '..'",
        })?;
        let end = b.trim().parse::<u32>().map_err(|_| ParseAnimArgError {
            input: trimmed.to_string(),
            expected: "expected positive integer after '..'",
        })?;
        Ok(Self { start, end })
    }
}

/// Per-frame ordered-screen drift velocity `DX,DY` in screen cells (e.g. `1,0` or `0,-1`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct ScreenDrift {
    pub dx: i32,
    pub dy: i32,
}

impl FromStr for ScreenDrift {
    type Err = ParseAnimArgError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        let trimmed = s.trim();
        let (a, b) = trimmed.split_once(',').ok_or_else(|| ParseAnimArgError {
            input: trimmed.to_string(),
            expected: "expected DX,DY integers (e.g. 1,0 or 2,-1)",
        })?;
        let dx = a.trim().parse::<i32>().map_err(|_| ParseAnimArgError {
            input: trimmed.to_string(),
            expected: "expected integer DX before ','",
        })?;
        let dy = b.trim().parse::<i32>().map_err(|_| ParseAnimArgError {
            input: trimmed.to_string(),
            expected: "expected integer DY after ','",
        })?;
        Ok(Self { dx, dy })
    }
}

/// Easing curve applied to procedural phase and parameter sweeps.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "clap", derive(clap::ValueEnum))]
#[serde(rename_all = "kebab-case")]
pub enum Easing {
    /// Constant steady velocity across the loop.
    #[default]
    Linear,
    /// Smooth sinusoidal acceleration and deceleration.
    EaseInOut,
    /// Accelerating quadratic ease-in.
    EaseIn,
    /// Decelerating quadratic ease-out (ideal for dissolves & focus-in reveals).
    EaseOut,
    /// Classic cubic Hermite S-curve.
    Smoothstep,
    /// Playful elastic bounce landing.
    Bounce,
    /// Quantized stop-motion steps (controlled by `--easing-steps`).
    Steps,
}

impl Easing {
    #[must_use]
    pub const fn id(self) -> &'static str {
        match self {
            Self::Linear => "linear",
            Self::EaseInOut => "ease-in-out",
            Self::EaseIn => "ease-in",
            Self::EaseOut => "ease-out",
            Self::Smoothstep => "smoothstep",
            Self::Bounce => "bounce",
            Self::Steps => "steps",
        }
    }

    /// Evaluate the easing curve for `t` in `[0.0, 1.0]`.
    #[must_use]
    pub fn apply(self, t: f32, steps: u32) -> f32 {
        let t = t.clamp(0.0, 1.0);
        match self {
            Self::Linear => t,
            Self::EaseInOut => 0.5 - 0.5 * (t * PI).cos(),
            Self::EaseIn => t * t,
            Self::EaseOut => 1.0 - (1.0 - t) * (1.0 - t),
            Self::Smoothstep => t * t * (3.0 - 2.0 * t),
            Self::Bounce => ease_out_bounce(t),
            Self::Steps => {
                let s = steps.max(2) as f32;
                ((t * s).floor() / (s - 1.0)).clamp(0.0, 1.0)
            }
        }
    }
}

fn ease_out_bounce(t: f32) -> f32 {
    const N1: f32 = 7.5625;
    const D1: f32 = 2.75;
    if t < 1.0 / D1 {
        N1 * t * t
    } else if t < 2.0 / D1 {
        let u = t - 1.5 / D1;
        N1 * u * u + 0.75
    } else if t < 2.5 / D1 {
        let u = t - 2.25 / D1;
        N1 * u * u + 0.9375
    } else {
        let u = t - 2.625 / D1;
        N1 * u * u + 0.984_375
    }
}

/// How parameter sweeps (`--sweep-*`) progress over the animation timeline.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "clap", derive(clap::ValueEnum))]
#[serde(rename_all = "kebab-case")]
pub enum SweepMode {
    /// Progress cleanly from `start` on frame 0 to `end` on the final frame.
    #[default]
    Linear,
    /// Smoothly breathe `start -> end -> start` over a seamless loop (`sin^2(pi * t)`).
    Pulse,
}

impl SweepMode {
    #[must_use]
    pub const fn id(self) -> &'static str {
        match self {
            Self::Linear => "linear",
            Self::Pulse => "pulse",
        }
    }

    #[must_use]
    pub fn shape(self, t: f32) -> f32 {
        let t = t.clamp(0.0, 1.0);
        match self {
            Self::Linear => t,
            Self::Pulse => {
                let s = (t * PI).sin();
                s * s
            }
        }
    }
}

/// Controls how the dither pattern evolves across animation frames.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "clap", derive(clap::ValueEnum))]
#[serde(rename_all = "kebab-case")]
pub enum TemporalMode {
    /// Fixed screen & seed across frames. Ordered, blue-noise, ign, and random algorithms leave unchanged
    /// pixels identical; error diffusion still shimmers downstream of anything that moves.
    #[default]
    Locked,
    /// Hand-drawn Risograph / 16mm film boil using golden-ratio shifted screen offsets & subtle jitter.
    Boil,
    /// Energetic animated newsprint/photocopy stipple grain every frame.
    Grain,
    /// Locked, and only pixels near a source change are redrawn: everything else keeps the previous
    /// output frame, so error diffusion cannot ripple a small change across the picture.
    LockedDiff,
}

impl TemporalMode {
    #[must_use]
    pub const fn id(self) -> &'static str {
        match self {
            Self::Locked => "locked",
            Self::Boil => "boil",
            Self::Grain => "grain",
            Self::LockedDiff => "locked-diff",
        }
    }

    #[must_use]
    pub const fn description(self) -> &'static str {
        match self {
            Self::Locked => {
                "Fixed screen & seed across frames. With ordered, blue-noise, ign, or random algorithms unchanged pixels stay identical (zero flicker); error-diffusion algorithms still shimmer below/right of anything that moves (Atkinson least)"
            }
            Self::Boil => {
                "Subtle hand-drawn Risograph / 16mm film boil via frame-shifted blue noise & micro-jitter"
            }
            Self::Grain => {
                "Lively animated stipple grain every frame (photocopy / punk zine energy)"
            }
            Self::LockedDiff => {
                "Locked, plus each frame only redraws pixels within --diff-margin of a source change (--diff-threshold); everything else is copied from the previous frame, so error-diffusion animations stay still outside what moves"
            }
        }
    }
}

/// Output container format for animated dithers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "clap", derive(clap::ValueEnum))]
#[serde(rename_all = "kebab-case")]
pub enum AnimFormat {
    /// Lossless exact-palette looping GIF (direct global color table, tiny file size).
    #[default]
    Gif,
    /// Lossless Animated PNG (indexed palette, delta-encoded frames, alpha, crisp web playback).
    Apng,
    /// Single packed PNG sprite sheet (for CSS `steps()` or game engines).
    Spritesheet,
    /// Directory of numbered lossless PNG frames (`frame_0001.png`, ...).
    Frames,
}

impl AnimFormat {
    /// Infer animation container from output path extension.
    #[must_use]
    pub fn infer_from_path(path: &Path) -> Self {
        match path
            .extension()
            .and_then(|e| e.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref()
        {
            Some("apng") => Self::Apng,
            Some("png") => Self::Spritesheet,
            _ => Self::Gif,
        }
    }

    #[must_use]
    pub const fn id(self) -> &'static str {
        match self {
            Self::Gif => "gif",
            Self::Apng => "apng",
            Self::Spritesheet => "spritesheet",
            Self::Frames => "frames",
        }
    }
}

/// Full animation customization parameters applied during per-frame dithering.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AnimDitherOptions {
    pub temporal: TemporalMode,
    /// Boil cadence: update boil pattern every N frames (`1` = every frame, `2` = on twos, `3` = on threes).
    pub boil_rate: u32,
    /// Optional explicit boil/grain jitter intensity (`0.0..=0.5`).
    pub boil_amount: Option<f32>,
    /// Optional per-frame screen cell drift `(dx, dy)` for scrolling halftone/Bayer/scanlines.
    pub screen_drift: Option<ScreenDrift>,
    /// Easing curve for parameter sweeps.
    pub easing: Easing,
    /// Step count when `easing == Easing::Steps`.
    pub easing_steps: u32,
    /// Sweep progression shape (`linear` vs seamless `pulse`).
    pub sweep_mode: SweepMode,
    /// Animate dither threshold bias across frames (ink-wash dissolve!).
    pub sweep_bias: Option<FloatRange>,
    /// Animate contrast across frames.
    pub sweep_contrast: Option<FloatRange>,
    /// Animate brightness across frames (dithered fade-in/fade-out!).
    pub sweep_brightness: Option<FloatRange>,
    /// Animate gamma across frames.
    pub sweep_gamma: Option<FloatRange>,
    /// Animate dither strength across frames (posterize <-> full stipple!).
    pub sweep_strength: Option<FloatRange>,
    /// Animate chunky `pixel_size` across frames (mosaic focus-in reveal!).
    pub sweep_pixel_size: Option<U32Range>,
    /// Classic 90s VGA/Amiga palette color-cycling across frames.
    pub cycle_palette: bool,
    /// Extract an adaptive palette per frame instead of locking one shared global palette.
    pub per_frame_palette: bool,
    /// One overlay file (SVG or PNG) per frame, composited after dithering on top of the recipe's
    /// own overlays, so eyes or lettering can change while the dithered picture stays put.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub overlay_frames: Vec<PathBuf>,
    /// `locked-diff`: source luminance change (`0.0..=1.0`) a pixel needs to count as changed
    /// (`0` = any change at all).
    #[serde(default)]
    pub diff_threshold: f32,
    /// `locked-diff`: pixels the changed area grows by before it is redrawn (rounded up to whole
    /// `pixel_size` cells).
    #[serde(default = "default_diff_margin")]
    pub diff_margin: u32,
}

const fn default_diff_margin() -> u32 {
    4
}

impl Default for AnimDitherOptions {
    fn default() -> Self {
        Self {
            temporal: TemporalMode::Locked,
            boil_rate: 1,
            boil_amount: None,
            screen_drift: None,
            easing: Easing::Linear,
            easing_steps: 6,
            sweep_mode: SweepMode::Linear,
            sweep_bias: None,
            sweep_contrast: None,
            sweep_brightness: None,
            sweep_gamma: None,
            sweep_strength: None,
            sweep_pixel_size: None,
            cycle_palette: false,
            per_frame_palette: false,
            overlay_frames: Vec::new(),
            diff_threshold: 0.0,
            diff_margin: default_diff_margin(),
        }
    }
}

/// Parameters controlling procedural phase progression across frames.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ProceduralMotion {
    pub frame_count: usize,
    pub fps: u32,
    pub cycles: f32,
    pub phase_offset: f32,
    pub easing: Easing,
    pub easing_steps: u32,
    pub reverse: bool,
}

/// A single RGBA animation frame paired with its display delay in milliseconds.
///
/// The image is shared, so repeating a frame (a hold, the way back of a ping-pong, every frame of
/// a boiled still) copies no pixels, and frames that share an image are prepared and dithered once.
#[derive(Debug, Clone)]
pub struct AnimFrame {
    pub image: Arc<RgbaImage>,
    pub delay_ms: u32,
}

/// Result of dithering an entire animation sequence.
#[derive(Debug, Clone)]
pub struct AnimatedOutput {
    pub frames: Vec<AnimFrame>,
    pub palette: Palette,
    pub source_dimensions: [u32; 2],
    pub output_dimensions: [u32; 2],
    pub histogram: Vec<ColorUsage>,
    /// Pixels of each output frame that differ from the frame before it (`0` for the first).
    pub changed_pixels: Vec<u64>,
    pub elapsed_ms: u128,
}

#[cfg(test)]
mod tests {
    use super::test_support::assert_gif_roundtrips_exactly;
    use super::*;
    use crate::generate::GenerateOptions;
    use crate::generate::Pattern;
    use crate::recipe::DitherRecipe;
    use image::Rgba;

    use std::fs;

    #[test]
    fn ranges_and_easings_parse_and_evaluate_cleanly() {
        let fr: FloatRange = "-0.4..0.2".parse().unwrap();
        assert!((fr.sample(0.0) - (-0.4)).abs() < 1e-5);
        assert!((fr.sample(1.0) - 0.2).abs() < 1e-5);

        let ur: U32Range = "12..2".parse().unwrap();
        assert_eq!(ur.sample(0.0), 12);
        assert_eq!(ur.sample(1.0), 2);

        let drift: ScreenDrift = "2,-1".parse().unwrap();
        assert_eq!((drift.dx, drift.dy), (2, -1));

        for easing in [
            Easing::Linear,
            Easing::EaseInOut,
            Easing::EaseIn,
            Easing::EaseOut,
            Easing::Smoothstep,
            Easing::Bounce,
            Easing::Steps,
        ] {
            assert!(easing.apply(0.0, 5) <= 1e-4, "easing {easing:?} at 0");
            assert!(
                (easing.apply(1.0, 5) - 1.0).abs() <= 1e-4,
                "easing {easing:?} at 1"
            );
        }
    }

    #[test]
    fn procedural_animation_with_sweeps_and_cycling_encodes_gif_and_apng() {
        let gen_opts = GenerateOptions {
            pattern: Pattern::Sphere,
            width: 48,
            height: 36,
            ..Default::default()
        };
        let raw = generate_procedural_frames(
            &gen_opts,
            ProceduralMotion {
                frame_count: 6,
                fps: 12,
                cycles: 1.0,
                phase_offset: 0.0,
                easing: Easing::EaseInOut,
                easing_steps: 4,
                reverse: false,
            },
        );
        assert_eq!(raw.len(), 6);

        let recipe = DitherRecipe::from_builtin_preset("gameboy").unwrap();
        let anim_opts = AnimDitherOptions {
            temporal: TemporalMode::Boil,
            boil_rate: 2,
            boil_amount: Some(0.06),
            screen_drift: Some(ScreenDrift { dx: 1, dy: 0 }),
            sweep_bias: Some(FloatRange {
                start: -0.2,
                end: 0.2,
            }),
            sweep_pixel_size: Some(U32Range { start: 4, end: 1 }),
            cycle_palette: true,
            ..Default::default()
        };
        let anim = dither_animation_frames(&raw, &recipe, &anim_opts).unwrap();
        assert_eq!(anim.frames.len(), 6);
        assert_eq!(anim.output_dimensions, [48, 36]);

        let gif_bytes = encode_gif(&anim.frames, &anim.palette, 0, false).unwrap();
        assert!(gif_bytes.starts_with(b"GIF89a"));

        let apng_bytes = encode_apng(&anim.frames, 0, false).unwrap();
        assert!(apng_bytes.starts_with(b"\x89PNG\r\n\x1a\n"));
        assert!(
            apng_bytes.windows(4).any(|w| w == b"acTL"),
            "expected APNG acTL animation control chunk"
        );

        let (sheet, cols, rows) = compose_spritesheet(&anim.frames, Some(3));
        assert_eq!((cols, rows), (3, 2));
        assert_eq!(sheet.dimensions(), (48 * 3, 36 * 2));

        // Verify decode_animated_frames decodes both GIF and APNG cleanly.
        let dir = tempfile::tempdir().unwrap();
        let gif_path = dir.path().join("loop.gif");
        let apng_path = dir.path().join("loop.apng");
        fs::write(&gif_path, &gif_bytes).unwrap();
        fs::write(&apng_path, &apng_bytes).unwrap();
        let dec_gif = decode_animated_frames(&gif_path, None, None)
            .unwrap()
            .expect("gif has multiple frames");
        let dec_apng = decode_animated_frames(&apng_path, None, None)
            .unwrap()
            .expect("apng has multiple frames");
        assert_eq!(dec_gif.len(), 6);
        assert_eq!(dec_apng.len(), 6);
    }

    #[test]
    fn delta_encoding_shrinks_static_regions() {
        // A static image with a small moving square: deltas should be far smaller than full frames.
        let frames: Vec<AnimFrame> = (0..10u32)
            .map(|i| {
                let mut img = RgbaImage::from_fn(120, 90, |x, y| {
                    if (x + y) % 2 == 0 {
                        Rgba([0, 0, 0, 255])
                    } else {
                        Rgba([255, 255, 255, 255])
                    }
                });
                for y in 10..20 {
                    for x in (i * 8)..(i * 8 + 10) {
                        img.put_pixel(x, y, Rgba([255, 255, 255, 255]));
                    }
                }
                AnimFrame {
                    image: img.into(),
                    delay_ms: 100,
                }
            })
            .collect();
        let palette = Palette::from_hex_list("#000000,#ffffff").unwrap();
        let delta_size = assert_gif_roundtrips_exactly(&frames, &palette);
        let single = encode_gif(&frames[..1], &palette, 0, false).unwrap().len();
        assert!(
            delta_size < single * 3,
            "10 delta frames ({delta_size} B) should cost far less than 10 full frames (~{} B)",
            single * 10
        );
    }

    #[test]
    fn ping_pong_and_holds_preserve_expected_delays() {
        let img = Arc::new(RgbaImage::from_pixel(4, 4, Rgba([0, 0, 0, 255])));
        let mut frames = vec![
            AnimFrame {
                image: img.clone(),
                delay_ms: 10,
            },
            AnimFrame {
                image: img.clone(),
                delay_ms: 20,
            },
            AnimFrame {
                image: img.clone(),
                delay_ms: 30,
            },
            AnimFrame {
                image: img,
                delay_ms: 40,
            },
        ];
        apply_ping_pong(&mut frames);
        apply_holds(&mut frames, 1, 2);
        let delays: Vec<u32> = frames.iter().map(|f| f.delay_ms).collect();
        assert_eq!(delays, vec![10, 10, 20, 30, 40, 30, 20, 20, 20]);
    }
}

#[cfg(test)]
mod test_support {
    use super::*;
    use image::AnimationDecoder;

    use image::codecs::png::PngDecoder;
    use std::fs;

    pub(crate) fn assert_gif_roundtrips_exactly(frames: &[AnimFrame], palette: &Palette) -> usize {
        let bytes = encode_gif(frames, palette, 0, false).unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("roundtrip.gif");
        fs::write(&path, &bytes).unwrap();
        let decoded = decode_gif_frames(&path, None, None).unwrap();
        assert_eq!(decoded.len(), frames.len());
        for (i, (dec, src)) in decoded.iter().zip(frames).enumerate() {
            assert_eq!(
                dec.image.dimensions(),
                src.image.dimensions(),
                "frame {i} size"
            );
            for (d, s) in dec.image.pixels().zip(src.image.pixels()) {
                assert_eq!(
                    &d.0[..3],
                    &s.0[..3],
                    "frame {i} differs after delta encoding"
                );
                assert_eq!(d.0[3], 255, "frame {i} has unexpected transparency");
            }
        }
        bytes.len()
    }

    pub(crate) fn assert_apng_roundtrips_exactly(frames: &[AnimFrame]) {
        for optimize in [false, true] {
            let bytes = encode_apng(frames, 0, optimize).unwrap();
            let decoded: Vec<RgbaImage> = PngDecoder::new(std::io::Cursor::new(bytes))
                .unwrap()
                .apng()
                .unwrap()
                .into_frames()
                .map(|f| f.unwrap().into_buffer())
                .collect();
            assert_eq!(decoded.len(), frames.len());
            for (i, (dec, frame)) in decoded.iter().zip(frames).enumerate() {
                assert_eq!(
                    dec, &*frame.image,
                    "APNG frame {i} differs after decode (optimize: {optimize})"
                );
            }
        }
    }
}
