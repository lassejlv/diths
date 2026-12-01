//! The human and JSON summary printed after every render.

use anyhow::Result;
use dith_core::color::ColorSpace;
use dith_core::histogram::ColorUsage;
use dith_core::recipe::{DitherRecipe, PaletteSpec};
use serde::Serialize;

/// Structured result emitted for `apply` and `generate`.
#[derive(Debug, Serialize)]
pub(crate) struct RenderReport {
    pub(crate) status: &'static str,
    pub(crate) dry_run: bool,
    pub(crate) source: String,
    pub(crate) output: Option<String>,
    pub(crate) format: &'static str,
    pub(crate) preset: Option<String>,
    pub(crate) algorithm: &'static str,
    pub(crate) color_space: ColorSpace,
    pub(crate) palette_name: String,
    pub(crate) palette_colors: Option<Vec<String>>,
    pub(crate) source_dimensions: [u32; 2],
    pub(crate) working_dimensions: [u32; 2],
    pub(crate) output_dimensions: [u32; 2],
    pub(crate) bytes_written: usize,
    pub(crate) elapsed_ms: u128,
    pub(crate) color_usage: Vec<ColorUsage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) preview_braille: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) text_output: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) saved_preset_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) recipe: Option<DitherRecipe>,
}

pub(crate) fn emit_render_report(
    report: &RenderReport,
    as_json: bool,
    wrote_stdout_payload: bool,
) -> Result<()> {
    if as_json {
        println!("{}", serde_json::to_string_pretty(report)?);
        return Ok(());
    }
    if wrote_stdout_payload {
        return Ok(());
    }
    if report.dry_run {
        println!(
            "Dry run: {} -> {} ({}x{}, algo={}, palette={}, format={})",
            report.source,
            report.output.as_deref().unwrap_or("<stdout>"),
            report.output_dimensions[0],
            report.output_dimensions[1],
            report.algorithm,
            report.palette_name,
            report.format,
        );
    } else {
        println!(
            "Wrote {} ({}x{}, {} bytes, algo={}, palette={}, {}ms)",
            report.output.as_deref().unwrap_or("<stdout>"),
            report.output_dimensions[0],
            report.output_dimensions[1],
            report.bytes_written,
            report.algorithm,
            report.palette_name,
            report.elapsed_ms,
        );
    }
    if let Some(preview) = &report.preview_braille {
        println!("\n{preview}");
    }
    if let Some(recipe) = &report.recipe {
        println!("\nRecipe JSON:\n{}", serde_json::to_string_pretty(recipe)?);
    }
    Ok(())
}

pub(crate) fn palette_spec_label(spec: &PaletteSpec) -> String {
    match spec {
        PaletteSpec::Builtin(name) => name.clone(),
        PaletteSpec::Colors(c) => format!("custom({} colors)", c.len()),
        PaletteSpec::File(p) => format!("file:{}", p.display()),
        PaletteSpec::Adaptive(n) => format!("auto-{n}"),
    }
}
