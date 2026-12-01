//! Agent-friendly Clap CLI definitions, shared recipe flags, and command dispatch.

use anyhow::Result;

use clap::{Parser, Subcommand};

pub use crate::commands::animate::AnimateArgs;

pub use crate::commands::apply::ApplyArgs;

pub use crate::commands::batch::BatchArgs;

pub use crate::commands::compare::CompareArgs;

pub use crate::commands::diff::DiffArgs;

pub use crate::commands::generate::GenerateArgs;

pub use crate::commands::inspect::InspectArgs;

pub use crate::commands::list::ListArgs;

pub use crate::commands::preset::PresetArgs;

pub use crate::commands::preview::PreviewArgs;

pub use crate::commands::update::UpdateArgs;

use crate::commands::{
    animate::handle_animate, apply::handle_apply, batch::handle_batch,
    capabilities::handle_capabilities, compare::handle_compare, diff::handle_diff,
    generate::handle_generate, inspect::handle_inspect, list::handle_list, preset::handle_preset,
    preview::handle_preview, update::handle_update,
};

/// Top-level CLI entrypoint.
#[derive(Debug, Parser)]
#[command(
    name = "dith",
    version,
    about = "Agent-friendly CLI for crafting beautiful dithers, halftones, Risograph prints, procedural art, looping animations, and vector SVGs.",
    long_about = "Dith is a high-craft, deterministic image dithering CLI designed for both AI agents and humans.\n\nQuick discovery for agents:\n  dith capabilities\n  dith list presets --json\n  dith inspect photo.png --json\n  dith generate sphere -o orb.png --preset risograph --json"
)]
pub struct Cli {
    /// Emit stable machine-readable JSON output (and structured JSON errors on failure).
    #[arg(long, global = true)]
    pub json: bool,

    #[command(subcommand)]
    pub command: Command,
}

#[derive(Debug, Subcommand)]
pub enum Command {
    /// Dither an input image (or '-' for stdin) into PNG, WebP, SVG, Kitty graphics, Braille, or ASCII.
    Apply(ApplyArgs),
    /// Procedurally generate gradients, 3D spheres, meshes, waves, or noise and dither in one step.
    Generate(GenerateArgs),
    /// Create animated dithers from procedural loops, GIFs, frame sequences, or boiled photos (GIF, APNG, spritesheet, or live --view).
    #[command(alias = "anim")]
    Animate(Box<AnimateArgs>),
    /// Render a dithered (or raw) fullscreen preview in the terminal via Kitty graphics protocol (or --inline / Braille / ASCII).
    #[command(alias = "view")]
    Preview(PreviewArgs),
    /// Save, list, inspect, or delete persistent local presets (.dith/presets/ or ~/.config/dith/presets/).
    Preset(PresetArgs),
    /// Render a labeled contact sheet (or folder of variants, or fullscreen --view) comparing algorithms, presets, or palettes.
    Compare(CompareArgs),
    /// Dither multiple input images in parallel into an output directory.
    Batch(BatchArgs),
    /// Count, locate and highlight changed pixels between two images or consecutive animation frames.
    Diff(DiffArgs),
    /// Analyze an image (dimensions, luminance, dominant colors) and recommend dithering commands.
    Inspect(InspectArgs),
    /// List available algorithms, palettes, presets, generators, or formats.
    List(ListArgs),
    /// Update dith to the latest GitHub Release binary (and refresh agent skills).
    Update(UpdateArgs),
    /// Dump a complete self-describing JSON manifest of all commands, options, ranges, presets, and palettes.
    #[command(alias = "schema")]
    Capabilities,
}

/// Execute the parsed CLI command.
///
/// # Errors
/// Returns an error if validation, I/O, or image processing fails.
pub fn dispatch(cli: Cli) -> Result<()> {
    match cli.command {
        Command::Capabilities => handle_capabilities(),
        Command::List(args) => handle_list(&args, cli.json),
        Command::Inspect(args) => handle_inspect(&args, cli.json),
        Command::Apply(args) => handle_apply(&args, cli.json),
        Command::Generate(args) => handle_generate(&args, cli.json),
        Command::Animate(args) => handle_animate(&args, cli.json),
        Command::Preview(args) => handle_preview(&args, cli.json),
        Command::Preset(args) => handle_preset(&args, cli.json),
        Command::Compare(args) => handle_compare(&args, cli.json),
        Command::Batch(args) => handle_batch(&args, cli.json),
        Command::Diff(args) => handle_diff(&args, cli.json),
        Command::Update(args) => handle_update(&args, cli.json),
    }
}
