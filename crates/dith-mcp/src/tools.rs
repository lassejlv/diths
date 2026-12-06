//! The MCP tools: `apply`, `generate`, `animate` and `list`, mirroring the CLI verbs.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Instant;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use dith_core::animate::{
    AnimDitherOptions, Easing, ProceduralMotion, TemporalMode, apply_ping_pong,
    dither_animation_frames, encode_gif, generate_procedural_frames,
};
use dith_core::color::Rgb;
use dith_core::encode::{OutputFormat, encode_image};
use dith_core::generate::{GenerateOptions, Pattern, generate_pattern};
use dith_core::histogram::ColorUsage;
use dith_core::preprocess::plan_dimensions;
use dith_core::recipe::{DitherRecipe, run_pipeline, run_pipeline_owned};
use rmcp::handler::server::router::tool::ToolRouter;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{CallToolResult, ContentBlock, Implementation, ServerCapabilities, ServerConfig};
use rmcp::{ErrorData, ServerHandler, tool, tool_handler, tool_router};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::Semaphore;

use crate::config::Limits;
use crate::error::ToolError;
use crate::input::{Fetcher, ImageSource, decode_image};
use crate::params::{DitherParams, fit_still_output, hex_colors, reject_unknown};

const INSTRUCTIONS: &str = "dith renders deterministic dithered images: 1-bit, halftone, Risograph, Game Boy, PICO-8 and other retro or print looks. \
Start from a preset (call `list` with kind \"presets\"), then override single values such as palette, pixel_size or contrast. \
`apply` dithers an image you send as base64 or an https URL; `generate` renders procedural art (spheres, meshes, waves, noise) with no input; \
`animate` renders a seamless looping GIF of a procedural pattern. Every result is a PNG or GIF plus a JSON report with the resolved recipe, \
which replays exactly with the dith CLI (`dith apply in.png -o out.png --recipe recipe.json`).";

/// Shared, per-process state behind every MCP session.
#[derive(Debug)]
pub struct AppState {
    pub limits: Limits,
    pub fetcher: Fetcher,
    jobs: Semaphore,
}

impl AppState {
    /// Build the state for `limits`.
    ///
    /// # Errors
    /// Returns an error when the HTTP client for `image_url` cannot be built.
    pub fn new(limits: Limits) -> anyhow::Result<Self> {
        Ok(Self {
            fetcher: Fetcher::new(limits.fetch_timeout)?,
            jobs: Semaphore::new(limits.max_concurrent_jobs),
            limits,
        })
    }
}

/// The dith MCP server handler.
#[derive(Debug, Clone)]
pub struct DithServer {
    state: Arc<AppState>,
    tool_router: ToolRouter<Self>,
}

/// Arguments of the `apply` tool.
#[derive(Debug, Deserialize, JsonSchema)]
pub struct ApplyArgs {
    /// Input image as base64 (PNG, JPEG, WebP, GIF, BMP or TIFF), or a data: URL. Pass this or `image_url`.
    #[serde(default)]
    pub image: Option<String>,
    /// Public https URL of the input image. Pass this or image.
    #[serde(default)]
    pub image_url: Option<String>,
    #[serde(flatten)]
    pub dither: DitherParams,
    #[serde(flatten)]
    #[schemars(skip)]
    pub extra: BTreeMap<String, Value>,
}

/// Arguments of the `generate` tool.
#[derive(Debug, Deserialize, JsonSchema)]
pub struct GenerateArgs {
    /// Procedural source pattern. Call `list` with kind "generators" for what each one draws.
    #[schemars(schema_with = "crate::params::schema::pattern")]
    pub pattern: Pattern,
    #[serde(flatten)]
    pub canvas: CanvasParams,
    #[serde(flatten)]
    pub dither: DitherParams,
    #[serde(flatten)]
    #[schemars(skip)]
    pub extra: BTreeMap<String, Value>,
}

/// Canvas and look of a procedural pattern.
#[derive(Debug, Clone, Default, Deserialize, JsonSchema)]
pub struct CanvasParams {
    /// Canvas width in pixels (default 640 for generate, 480 for animate). `width` overrides it.
    #[serde(default)]
    #[schemars(range(min = 1))]
    pub canvas_width: Option<u32>,
    /// Canvas height in pixels (default 480 for generate, 360 for animate). `height` overrides it.
    #[serde(default)]
    #[schemars(range(min = 1))]
    pub canvas_height: Option<u32>,
    /// Direction / light angle in degrees (default 135).
    #[serde(default)]
    #[schemars(range(min = -360.0, max = 360.0))]
    pub angle: Option<f32>,
    /// Pattern frequency / scale factor (default 1.0).
    #[serde(default)]
    #[schemars(range(min = 0.01, max = 64.0))]
    pub frequency: Option<f32>,
    /// Comma-separated source gradient stops interpolated in Oklab, e.g. "#0f172a,#38bdf8,#f8fafc"
    /// (default dark to light).
    #[serde(default)]
    pub stops: Option<String>,
}

/// Arguments of the `animate` tool.
#[derive(Debug, Deserialize, JsonSchema)]
pub struct AnimateArgs {
    /// Procedural pattern to animate. Call `list` with kind "generators" for how each one moves.
    #[schemars(schema_with = "crate::params::schema::pattern")]
    pub pattern: Pattern,
    /// Number of frames in the loop (default 24).
    #[serde(default)]
    #[schemars(range(min = 2, max = 240))]
    pub frames: Option<usize>,
    /// Playback rate in frames per second (default 15).
    #[serde(default)]
    #[schemars(range(min = 1, max = 60))]
    pub fps: Option<u32>,
    /// GIF loop count (0 = loop forever, the default).
    #[serde(default)]
    pub loops: Option<u16>,
    /// Full motion cycles per loop (default 1.0).
    #[serde(default)]
    #[schemars(range(min = 0.0, max = 16.0))]
    pub cycles: Option<f32>,
    /// Starting loop phase offset (default 0.0).
    #[serde(default)]
    #[schemars(range(min = 0.0, max = 1.0))]
    pub phase_offset: Option<f32>,
    /// Motion travel / orbit amplitude multiplier (0 = still, 1 = default, 2 = dramatic).
    #[serde(default)]
    #[schemars(range(min = 0.0, max = 8.0))]
    pub motion_amplitude: Option<f32>,
    /// Motion easing curve (default linear).
    #[serde(default)]
    #[schemars(schema_with = "crate::params::schema::easing")]
    pub easing: Option<Easing>,
    /// Play the motion backwards.
    #[serde(default)]
    pub reverse: Option<bool>,
    /// Append the reversed interior frames for a boomerang loop.
    #[serde(default)]
    pub ping_pong: Option<bool>,
    /// Frame-to-frame dither behaviour (default locked: the screen stays put while the image moves).
    /// Locked is flicker-free with ordered, blue-noise and other per-pixel algorithms.
    #[serde(default)]
    #[schemars(schema_with = "crate::params::schema::temporal")]
    pub temporal: Option<TemporalMode>,
    /// Boil / grain jitter intensity, overriding the temporal mode's default.
    #[serde(default)]
    #[schemars(range(min = 0.0, max = 0.5))]
    pub boil_amount: Option<f32>,
    #[serde(flatten)]
    pub canvas: CanvasParams,
    #[serde(flatten)]
    pub dither: DitherParams,
    #[serde(flatten)]
    #[schemars(skip)]
    pub extra: BTreeMap<String, Value>,
}

/// Catalog sections of the `list` tool.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum ListKind {
    Presets,
    Palettes,
    Algorithms,
    Generators,
}

/// Arguments of the `list` tool.
#[derive(Debug, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct ListArgs {
    /// Catalog section to list.
    pub kind: ListKind,
    /// Keep entries whose tags (or id, description) contain this text, case-insensitive.
    #[serde(default)]
    pub tag: Option<String>,
    /// Keep entries whose category contains this text (palettes and algorithms), e.g. "retro", "ordered".
    #[serde(default)]
    pub category: Option<String>,
}

#[derive(Debug, Serialize)]
struct RenderReport {
    status: &'static str,
    source: String,
    format: &'static str,
    preset: Option<String>,
    algorithm: &'static str,
    palette_name: String,
    palette_colors: Vec<String>,
    source_dimensions: [u32; 2],
    output_dimensions: [u32; 2],
    #[serde(skip_serializing_if = "Option::is_none")]
    frame_count: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    fps: Option<u32>,
    bytes: usize,
    elapsed_ms: u128,
    color_usage: Vec<ColorUsage>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    notes: Vec<String>,
    recipe: DitherRecipe,
}

struct Rendered {
    bytes: Vec<u8>,
    mime: &'static str,
    report: RenderReport,
}

impl Rendered {
    fn into_result(self) -> CallToolResult {
        let report = serde_json::to_string_pretty(&self.report).unwrap_or_default();
        CallToolResult::success(vec![
            ContentBlock::image(BASE64.encode(&self.bytes), self.mime),
            ContentBlock::text(report),
        ])
    }
}

fn respond(result: Result<Rendered, ToolError>) -> CallToolResult {
    result.map_or_else(ToolError::into_result, Rendered::into_result)
}

#[tool_router]
impl DithServer {
    #[must_use]
    pub fn new(state: Arc<AppState>) -> Self {
        Self {
            state,
            tool_router: Self::tool_router(),
        }
    }

    #[tool(
        description = "Dither an input image (like `dith apply`) and return it as PNG with a JSON report. \
Send the image as base64 in `image` or as a public https URL in `image_url`. Start from a `preset` (e.g. mac-classic, risograph, gameboy) \
and override any value; unset values keep the preset's. Large images are scaled down to the server's output limit unless you set a size.",
        annotations(
            title = "Dither an image",
            read_only_hint = true,
            idempotent_hint = true,
            open_world_hint = true
        )
    )]
    async fn apply(
        &self,
        Parameters(args): Parameters<ApplyArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        Ok(respond(self.apply_inner(args).await))
    }

    #[tool(
        description = "Procedurally generate art and dither it in one step (like `dith generate`), returned as PNG with a JSON report. \
No input image: pick a `pattern` (sphere, mesh, waves, noise, plasma, ...), shape it with `angle`, `frequency` and `stops`, \
and style it with a `preset` or palette. Good for hero backgrounds, orbs, textures and posters.",
        annotations(
            title = "Generate dithered art",
            read_only_hint = true,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn generate(
        &self,
        Parameters(args): Parameters<GenerateArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        Ok(respond(self.generate_inner(args).await))
    }

    #[tool(
        description = "Render a seamless looping animated GIF of a procedural pattern (like `dith animate <pattern>`), with a JSON report. \
Control length with `frames` and `fps`, motion with `cycles`, `motion_amplitude`, `easing`, `reverse` and `ping_pong`, \
and the look with a `preset` or palette. Ordered algorithms (bayer4, halftone, blue-noise) stay flicker-free; `temporal` \"boil\" adds film grain.",
        annotations(
            title = "Animate dithered art",
            read_only_hint = true,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    async fn animate(
        &self,
        Parameters(args): Parameters<AnimateArgs>,
    ) -> Result<CallToolResult, ErrorData> {
        Ok(respond(self.animate_inner(args).await))
    }

    #[tool(
        description = "List dith's catalogs as JSON (like `dith list <kind> --json`): built-in presets, palettes (with hex colors), \
dithering algorithms, or procedural generators. Filter with `tag` or `category`. Use it to pick ids for the other tools.",
        annotations(
            title = "List presets, palettes, algorithms, generators",
            read_only_hint = true,
            idempotent_hint = true,
            open_world_hint = false
        )
    )]
    #[allow(clippy::unused_self, reason = "rmcp tools are methods")]
    fn list(&self, Parameters(args): Parameters<ListArgs>) -> CallToolResult {
        let items = list_catalog(&args);
        let text = serde_json::to_string_pretty(&items).unwrap_or_default();
        CallToolResult::success(vec![ContentBlock::text(text)])
    }
}

impl DithServer {
    /// Run CPU-bound rendering on the blocking pool, at most `max_concurrent_jobs` at a time.
    async fn render<T: Send + 'static>(
        &self,
        work: impl FnOnce() -> Result<T, ToolError> + Send + 'static,
    ) -> Result<T, ToolError> {
        let _permit = self.state.jobs.acquire().await.map_err(|_| {
            ToolError::new(
                "SHUTTING_DOWN",
                "the server is shutting down",
                "Retry shortly.",
            )
        })?;
        tokio::task::spawn_blocking(work).await.map_err(|e| {
            ToolError::new(
                "RUNTIME_ERROR",
                format!("render task failed: {e}"),
                "Retry the call.",
            )
        })?
    }

    async fn apply_inner(&self, args: ApplyArgs) -> Result<Rendered, ToolError> {
        reject_unknown(&args.extra)?;
        let source = ImageSource::from_args(args.image.as_deref(), args.image_url.as_deref())?;
        let mut recipe = args.dither.recipe(false)?;
        let explicit_size = args.dither.sets_size();
        // The base64 argument is copied into `source`; free the original before the wait for a
        // render slot, and `source` itself once its bytes are decoded.
        drop(args);
        let bytes = source.load(&self.state.fetcher, &self.state.limits).await?;
        let label = match &source {
            ImageSource::Base64(_) => "base64".to_string(),
            ImageSource::Url(url) => url.to_string(),
        };
        drop(source);
        let limits = self.state.limits.clone();
        self.render(move || {
            let src = decode_image(&bytes, &limits)?;
            drop(bytes);
            let note = fit_still_output(&mut recipe, src.dimensions(), explicit_size, &limits)?;
            let out = run_pipeline_owned(src, &recipe)?;
            let png = encode_image(&out.image, OutputFormat::Png, &recipe.export)
                .map_err(|e| ToolError::runtime(&e))?;
            Ok(Rendered {
                report: RenderReport {
                    status: "ok",
                    source: label,
                    format: "png",
                    preset: recipe.preset.clone(),
                    algorithm: recipe.dither.algorithm.id(),
                    palette_name: out.palette.name.clone(),
                    palette_colors: out.palette.hex_colors(),
                    source_dimensions: [out.source_width, out.source_height],
                    output_dimensions: [out.output_width, out.output_height],
                    frame_count: None,
                    fps: None,
                    bytes: png.len(),
                    elapsed_ms: out.elapsed_ms,
                    color_usage: out.histogram,
                    notes: note.into_iter().collect(),
                    recipe,
                },
                bytes: png,
                mime: "image/png",
            })
        })
        .await
    }

    async fn generate_inner(&self, args: GenerateArgs) -> Result<Rendered, ToolError> {
        reject_unknown(&args.extra)?;
        let mut recipe = args.dither.recipe(true)?;
        let opts = generate_options(args.pattern, &args.canvas, &mut recipe, (640, 480))?;
        let limits = &self.state.limits;
        let canvas = (opts.width, opts.height);
        let planned = plan_dimensions(canvas.0, canvas.1, &recipe.preprocess);
        for (what, (w, h)) in [("canvas", canvas), ("output", planned)] {
            if w.max(h) > limits.max_output_dim
                || u64::from(w) * u64::from(h) > limits.max_output_pixels
            {
                return Err(ToolError::too_large(
                    format!(
                        "{what} would be {w}x{h}; this server renders at most {} px on the longest side and {} MP",
                        limits.max_output_dim,
                        limits.max_output_pixels as f64 / 1e6
                    ),
                    "Lower canvas_width, canvas_height, width, height or scale.",
                ));
            }
        }
        self.render(move || {
            let started = Instant::now();
            let src = generate_pattern(&opts);
            let out = run_pipeline(&src, &recipe)?;
            let png = encode_image(&out.image, OutputFormat::Png, &recipe.export)
                .map_err(|e| ToolError::runtime(&e))?;
            Ok(Rendered {
                report: RenderReport {
                    status: "ok",
                    source: format!("generate:{}", opts.pattern.id()),
                    format: "png",
                    preset: recipe.preset.clone(),
                    algorithm: recipe.dither.algorithm.id(),
                    palette_name: out.palette.name.clone(),
                    palette_colors: out.palette.hex_colors(),
                    source_dimensions: [out.source_width, out.source_height],
                    output_dimensions: [out.output_width, out.output_height],
                    frame_count: None,
                    fps: None,
                    bytes: png.len(),
                    elapsed_ms: started.elapsed().as_millis(),
                    color_usage: out.histogram,
                    notes: Vec::new(),
                    recipe,
                },
                bytes: png,
                mime: "image/png",
            })
        })
        .await
    }

    async fn animate_inner(&self, args: AnimateArgs) -> Result<Rendered, ToolError> {
        reject_unknown(&args.extra)?;
        let limits = &self.state.limits;
        let frames = args.frames.unwrap_or(24);
        if !(2..=240).contains(&frames) {
            return Err(ToolError::invalid(
                format!("invalid argument 'frames': must be in 2..=240 (got {frames})"),
                "Pass between 2 and 240 frames.",
            ));
        }
        let fps = args.fps.unwrap_or(15);
        if !(1..=60).contains(&fps) {
            return Err(ToolError::invalid(
                format!("invalid argument 'fps': must be in 1..=60 (got {fps})"),
                "Pass a playback rate between 1 and 60.",
            ));
        }
        let cycles = finite("cycles", args.cycles.unwrap_or(1.0), 0.0..=16.0)?;
        let phase_offset = finite("phase_offset", args.phase_offset.unwrap_or(0.0), 0.0..=1.0)?;
        let motion_amplitude = finite(
            "motion_amplitude",
            args.motion_amplitude.unwrap_or(1.0),
            0.0..=8.0,
        )?;
        let ping_pong = args.ping_pong.unwrap_or(false);
        let total_frames = if ping_pong { frames * 2 - 2 } else { frames };

        let mut recipe = args.dither.recipe(true)?;
        let mut opts = generate_options(args.pattern, &args.canvas, &mut recipe, (480, 360))?;
        opts.motion_amplitude = motion_amplitude;
        let canvas = (opts.width, opts.height);
        let planned = plan_dimensions(canvas.0, canvas.1, &recipe.preprocess);
        let largest = (u64::from(canvas.0) * u64::from(canvas.1))
            .max(u64::from(planned.0) * u64::from(planned.1));
        if canvas.0.max(canvas.1).max(planned.0).max(planned.1) > limits.max_anim_dim {
            return Err(ToolError::too_large(
                format!(
                    "animation frames would be {}x{}; this server animates at most {} px on the longest side",
                    planned.0, planned.1, limits.max_anim_dim
                ),
                "Lower canvas_width, canvas_height, width, height or scale.",
            ));
        }
        if total_frames > limits.max_anim_frames
            || largest * total_frames as u64 > limits.max_anim_pixels
        {
            return Err(ToolError::too_large(
                format!(
                    "{total_frames} frames of {}x{} exceed this server's animation budget ({} frames, {} MP in total)",
                    planned.0,
                    planned.1,
                    limits.max_anim_frames,
                    limits.max_anim_pixels as f64 / 1e6
                ),
                "Use fewer frames or a smaller canvas.",
            ));
        }
        if let Some(amount) = args.boil_amount {
            finite("boil_amount", amount, 0.0..=0.5)?;
        }
        let anim_opts = AnimDitherOptions {
            temporal: args.temporal.unwrap_or(TemporalMode::Locked),
            boil_amount: args.boil_amount,
            easing: args.easing.unwrap_or_default(),
            ..AnimDitherOptions::default()
        };
        let motion = ProceduralMotion {
            frame_count: frames,
            fps,
            cycles,
            phase_offset,
            easing: anim_opts.easing,
            easing_steps: anim_opts.easing_steps,
            reverse: args.reverse.unwrap_or(false),
        };
        let loops = args.loops.unwrap_or(0);
        self.render(move || {
            let started = Instant::now();
            let mut raw = generate_procedural_frames(&opts, motion);
            if ping_pong {
                apply_ping_pong(&mut raw);
            }
            let anim = dither_animation_frames(&raw, &recipe, &anim_opts)?;
            drop(raw);
            let gif = encode_gif(&anim.frames, &anim.palette, loops, false)
                .map_err(|e| ToolError::runtime(&e))?;
            Ok(Rendered {
                report: RenderReport {
                    status: "ok",
                    source: format!("animate:{}", opts.pattern.id()),
                    format: "gif",
                    preset: recipe.preset.clone(),
                    algorithm: recipe.dither.algorithm.id(),
                    palette_name: anim.palette.name.clone(),
                    palette_colors: anim.palette.hex_colors(),
                    source_dimensions: anim.source_dimensions,
                    output_dimensions: anim.output_dimensions,
                    frame_count: Some(anim.frames.len()),
                    fps: Some(fps),
                    bytes: gif.len(),
                    elapsed_ms: started.elapsed().as_millis(),
                    color_usage: anim.histogram,
                    notes: Vec::new(),
                    recipe,
                },
                bytes: gif,
                mime: "image/gif",
            })
        })
        .await
    }
}

fn finite(field: &str, value: f32, range: std::ops::RangeInclusive<f32>) -> Result<f32, ToolError> {
    if value.is_finite() && range.contains(&value) {
        Ok(value)
    } else {
        Err(ToolError::invalid(
            format!(
                "invalid argument '{field}': must be in {}..={} (got {value})",
                range.start(),
                range.end()
            ),
            format!(
                "Pass a value between {} and {}.",
                range.start(),
                range.end()
            ),
        ))
    }
}

/// Build the generator options for a procedural tool call. Like the CLI, `width`/`height` set the
/// canvas and are then cleared from the recipe so the pattern is not resized twice.
fn generate_options(
    pattern: Pattern,
    canvas: &CanvasParams,
    recipe: &mut DitherRecipe,
    default_size: (u32, u32),
) -> Result<GenerateOptions, ToolError> {
    if pattern == Pattern::Inflate {
        return Err(ToolError::new(
            "UNSUPPORTED_PATTERN",
            "the inflate pattern needs shape files and is only available in the dith CLI",
            "Pick another pattern; call `list` with kind \"generators\".",
        ));
    }
    let stops = match &canvas.stops {
        Some(spec) => hex_colors("stops", spec)?,
        None => vec![Rgb::from_u32(0x0A0A0D), Rgb::from_u32(0xF7F7F9)],
    };
    let width = recipe
        .preprocess
        .width
        .or(canvas.canvas_width)
        .unwrap_or(default_size.0);
    let height = recipe
        .preprocess
        .height
        .or(canvas.canvas_height)
        .unwrap_or(default_size.1);
    if width == 0 || height == 0 {
        return Err(ToolError::invalid(
            "invalid argument 'canvas_width'/'canvas_height': must be at least 1",
            "Pass a canvas size in pixels.",
        ));
    }
    recipe.preprocess.width = None;
    recipe.preprocess.height = None;
    Ok(GenerateOptions {
        pattern,
        width,
        height,
        angle: finite("angle", canvas.angle.unwrap_or(135.0), -360.0..=360.0)?,
        frequency: finite("frequency", canvas.frequency.unwrap_or(1.0), 0.01..=64.0)?,
        stops,
        seed: recipe.dither.seed,
        ..GenerateOptions::default()
    })
}

fn list_catalog(args: &ListArgs) -> Value {
    let tag = args.tag.as_deref().map(str::to_ascii_lowercase);
    let category = args.category.as_deref().map(str::to_ascii_lowercase);
    let has = |text: &str, needle: Option<&str>| {
        needle.is_none_or(|n| text.to_ascii_lowercase().contains(n))
    };
    let items: Vec<Value> = match args.kind {
        ListKind::Presets => dith_core::preset::all_presets()
            .iter()
            .filter(|p| {
                tag.as_deref()
                    .is_none_or(|t| p.tags.iter().any(|tg| has(tg, Some(t))) || has(p.id, Some(t)))
            })
            .filter_map(|p| serde_json::to_value(p).ok())
            .collect(),
        ListKind::Palettes => dith_core::palette::list_builtin_palettes()
            .into_iter()
            .filter(|p| has(p.category, category.as_deref()))
            .filter(|p| {
                tag.as_deref()
                    .is_none_or(|t| p.tags.iter().any(|tg| has(tg, Some(t))) || has(p.id, Some(t)))
            })
            .filter_map(|p| serde_json::to_value(p).ok())
            .collect(),
        ListKind::Algorithms => dith_core::Algorithm::ALL
            .iter()
            .map(|a| a.info())
            .filter(|a| has(a.category, category.as_deref()))
            .filter(|a| {
                tag.as_deref().is_none_or(|t| {
                    has(a.description, Some(t))
                        || has(a.best_for, Some(t))
                        || has(a.category, Some(t))
                })
            })
            .filter_map(|a| serde_json::to_value(a).ok())
            .collect(),
        ListKind::Generators => Pattern::ALL
            .iter()
            .filter(|p| **p != Pattern::Inflate)
            .map(|p| p.info())
            .filter(|g| {
                tag.as_deref().is_none_or(|t| {
                    has(g.id, Some(t)) || has(g.description, Some(t)) || has(g.best_for, Some(t))
                })
            })
            .filter_map(|g| serde_json::to_value(g).ok())
            .collect(),
    };
    Value::Array(items)
}

#[allow(
    clippy::unused_async_trait_impl,
    reason = "generated by rmcp's tool_handler"
)]
#[tool_handler(router = self.tool_router)]
impl ServerHandler for DithServer {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().build())
            .with_server_info(
                Implementation::new("dith-mcp", env!("CARGO_PKG_VERSION"))
                    .with_title("dith")
                    .with_description("Dither images and generate dithered art and animated GIFs."),
            )
            .with_instructions(INSTRUCTIONS)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn server() -> DithServer {
        DithServer::new(Arc::new(AppState::new(Limits::default()).unwrap()))
    }

    fn png_b64(w: u32, h: u32) -> String {
        let img = dith_core::image::RgbaImage::from_fn(w, h, |x, _| {
            let v = (x * 255 / w.max(2).saturating_sub(1)) as u8;
            dith_core::image::Rgba([v, v, v, 255])
        });
        let mut out = std::io::Cursor::new(Vec::new());
        img.write_to(&mut out, dith_core::image::ImageFormat::Png)
            .unwrap();
        BASE64.encode(out.into_inner())
    }

    fn args<T: serde::de::DeserializeOwned>(v: Value) -> T {
        serde_json::from_value(v).unwrap()
    }

    #[tokio::test]
    async fn apply_returns_palette_exact_png() {
        let out = server()
            .apply_inner(args(
                json!({ "image": png_b64(32, 8), "palette": "bw", "algorithm": "atkinson" }),
            ))
            .await
            .unwrap();
        assert_eq!(out.mime, "image/png");
        let img = dith_core::image::load_from_memory(&out.bytes)
            .unwrap()
            .into_rgba8();
        assert_eq!(img.dimensions(), (32, 8));
        assert!(
            img.pixels()
                .all(|p| p.0 == [0, 0, 0, 255] || p.0 == [255, 255, 255, 255])
        );
        assert_eq!(out.report.algorithm, "atkinson");
    }

    #[tokio::test]
    async fn apply_scales_large_sources_down_to_the_output_limit() {
        let s = DithServer::new(Arc::new(
            AppState::new(Limits {
                max_output_dim: 16,
                max_output_pixels: 256,
                ..Limits::default()
            })
            .unwrap(),
        ));
        let out = s
            .apply_inner(args(json!({ "image": png_b64(64, 8) })))
            .await
            .unwrap();
        assert_eq!(out.report.output_dimensions, [16, 2]);
        assert_eq!(out.report.notes.len(), 1);
        let err = s
            .apply_inner(args(json!({ "image": png_b64(64, 8), "width": 64 })))
            .await
            .err()
            .unwrap();
        assert_eq!(err.code, "LIMIT_EXCEEDED");
    }

    #[tokio::test]
    async fn apply_rejects_unknown_arguments_and_missing_input() {
        let err = server()
            .apply_inner(args(json!({ "image": png_b64(4, 4), "pixelsize": 2 })))
            .await
            .err()
            .unwrap();
        assert!(err.message.contains("pixelsize"));
        let err = server()
            .apply_inner(args(json!({ "palette": "bw" })))
            .await
            .err()
            .unwrap();
        assert_eq!(err.code, "INVALID_ARGUMENT");
    }

    #[tokio::test]
    async fn generate_uses_width_and_height_as_the_canvas() {
        let out = server()
            .generate_inner(args(
                json!({ "pattern": "sphere", "width": 48, "height": 32, "preset": "risograph" }),
            ))
            .await
            .unwrap();
        assert_eq!(out.report.output_dimensions, [48, 32]);
        assert_eq!(out.report.source, "generate:sphere");
    }

    #[tokio::test]
    async fn generate_enforces_canvas_limits_and_refuses_inflate() {
        let err = server()
            .generate_inner(args(json!({ "pattern": "mesh", "canvas_width": 5000 })))
            .await
            .err()
            .unwrap();
        assert_eq!(err.code, "LIMIT_EXCEEDED");
        let err = server()
            .generate_inner(args(json!({ "pattern": "inflate" })))
            .await
            .err()
            .unwrap();
        assert_eq!(err.code, "UNSUPPORTED_PATTERN");
    }

    #[tokio::test]
    async fn animate_returns_a_looping_gif() {
        let out = server()
            .animate_inner(args(json!({
                "pattern": "waves", "frames": 4, "fps": 10, "canvas_width": 40, "canvas_height": 24,
                "algorithm": "bayer4", "palette": "gameboy", "ping_pong": true
            })))
            .await
            .unwrap();
        assert_eq!(out.mime, "image/gif");
        assert!(out.bytes.starts_with(b"GIF89a"));
        assert_eq!(out.report.frame_count, Some(6));
        assert_eq!(out.report.output_dimensions, [40, 24]);
    }

    #[tokio::test]
    async fn animate_enforces_its_budget() {
        let s = DithServer::new(Arc::new(
            AppState::new(Limits {
                max_anim_pixels: 10_000,
                ..Limits::default()
            })
            .unwrap(),
        ));
        let err = s
            .animate_inner(args(json!({ "pattern": "noise", "frames": 10, "canvas_width": 40, "canvas_height": 40 })))
            .await
            .err()
            .unwrap();
        assert_eq!(err.code, "LIMIT_EXCEEDED");
        let err = server()
            .animate_inner(args(json!({ "pattern": "noise", "frames": 500 })))
            .await
            .err()
            .unwrap();
        assert_eq!(err.code, "INVALID_ARGUMENT");
        let err = server()
            .animate_inner(args(json!({ "pattern": "noise", "canvas_width": 4000 })))
            .await
            .err()
            .unwrap();
        assert_eq!(err.code, "LIMIT_EXCEEDED");
    }

    #[test]
    fn list_filters_catalogs() {
        let all = list_catalog(&args(json!({ "kind": "presets" })));
        assert!(
            all.as_array()
                .unwrap()
                .iter()
                .any(|p| p["id"] == "mac-classic")
        );
        let palettes = list_catalog(&args(json!({ "kind": "palettes", "tag": "gameboy" })));
        assert!(
            palettes
                .as_array()
                .unwrap()
                .iter()
                .any(|p| p["id"] == "gameboy")
        );
        let generators = list_catalog(&args(json!({ "kind": "generators" })));
        assert!(
            generators
                .as_array()
                .unwrap()
                .iter()
                .all(|g| g["id"] != "inflate")
        );
        assert!(serde_json::from_value::<ListArgs>(json!({ "kind": "formats" })).is_err());
    }
}
