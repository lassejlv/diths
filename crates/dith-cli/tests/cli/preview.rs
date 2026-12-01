//! `dith preview` and `--view`: Kitty graphics output.

use serde_json::Value;

use crate::common::dith_bin;

#[test]
fn preview_and_view_flag_emit_valid_kitty_graphics_protocol() {
    // 1. Dedicated `preview` subcommand defaults to Kitty graphics protocol.
    let prev = dith_bin()
        .args([
            "preview",
            "--pattern",
            "sphere",
            "--preset",
            "risograph",
            "--canvas-width",
            "64",
            "--canvas-height",
            "48",
            "--cols",
            "36",
        ])
        .output()
        .unwrap();
    assert!(
        prev.status.success(),
        "preview failed: {}",
        String::from_utf8_lossy(&prev.stderr)
    );
    let seq = String::from_utf8(prev.stdout).unwrap();
    assert!(seq.starts_with("\x1b_Ga=T,f=100,t=d,q=2,c=36,m="));
    assert!(seq.ends_with("\x1b\\\n"));

    // 2. `generate --view` works without `-o` and renders via Kitty graphics protocol.
    let view_gen = dith_bin()
        .args([
            "generate",
            "linear-gradient",
            "--canvas-width",
            "48",
            "--canvas-height",
            "32",
            "--preset",
            "mac-classic",
            "--view",
        ])
        .output()
        .unwrap();
    assert!(view_gen.status.success());
    let gen_seq = String::from_utf8(view_gen.stdout).unwrap();
    assert!(gen_seq.starts_with("\x1b_Ga=T,f=100,t=d,q=2,m="));

    // 3. `compare --view` works without `-o` and renders contact sheet via Kitty graphics protocol.
    let view_cmp = dith_bin()
        .args([
            "compare",
            "--pattern",
            "sphere",
            "--presets",
            "mac-classic,gameboy",
            "--tile-max-dim",
            "64",
            "--view",
        ])
        .output()
        .unwrap();
    assert!(view_cmp.status.success());
    let cmp_seq = String::from_utf8(view_cmp.stdout).unwrap();
    assert!(cmp_seq.starts_with("\x1b_Ga=T,f=100,t=d,q=2,m="));

    // 4. `preview --json` reports fullscreen=true by default and never hangs when non-TTY.
    let prev_json = dith_bin()
        .args([
            "preview",
            "--pattern",
            "rings",
            "--canvas-width",
            "48",
            "--canvas-height",
            "48",
            "--json",
        ])
        .output()
        .unwrap();
    assert!(prev_json.status.success());
    let parsed: Value = serde_json::from_slice(&prev_json.stdout).unwrap();
    assert_eq!(parsed["status"], "ok");
    assert_eq!(parsed["mode"], "kitty");
    assert_eq!(parsed["fullscreen"], true);
    assert!(
        parsed["preview_payload"]
            .as_str()
            .unwrap()
            .starts_with("\x1b_Ga=T,f=100,t=d,q=2,m=")
    );

    // 5. `preview --inline --json` switches fullscreen off cleanly.
    let inline_json = dith_bin()
        .args([
            "preview",
            "--pattern",
            "rings",
            "--canvas-width",
            "32",
            "--canvas-height",
            "32",
            "--inline",
            "--json",
        ])
        .output()
        .unwrap();
    assert!(inline_json.status.success());
    let parsed_inline: Value = serde_json::from_slice(&inline_json.stdout).unwrap();
    assert_eq!(parsed_inline["fullscreen"], false);
}
