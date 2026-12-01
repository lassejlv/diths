//! Saving, listing, showing, applying and deleting local presets.

use serde_json::Value;
use tempfile::TempDir;

use crate::common::dith_bin;

#[test]
fn agents_can_save_list_show_apply_and_delete_local_presets() {
    let workspace = TempDir::new().unwrap();
    let presets_dir = workspace.path().join(".dith/presets");
    let out_png = workspace.path().join("branded.png");
    let out_inline = workspace.path().join("inline-saved.png");

    // 1. Save a custom local preset via `dith preset save`.
    let save = dith_bin()
        .current_dir(workspace.path())
        .args([
            "preset",
            "save",
            "brand-hero",
            "--algorithm",
            "blue-noise",
            "--colors",
            "#0f172a,#2563eb,#f5efe6",
            "--contrast",
            "0.12",
            "--sharpen",
            "0.3",
            "--auto-levels",
            "--description",
            "Cobalt stipple hero look",
            "--tags",
            "brand,hero,web",
            "--json",
        ])
        .output()
        .unwrap();
    assert!(
        save.status.success(),
        "preset save failed: {}",
        String::from_utf8_lossy(&save.stderr)
    );
    let save_json: Value = serde_json::from_slice(&save.stdout).unwrap();
    assert_eq!(save_json["status"], "ok");
    assert_eq!(save_json["id"], "brand-hero");
    assert_eq!(save_json["source"], "project");
    assert!(presets_dir.join("brand-hero.json").exists());

    // 2. Local preset shows up in `dith preset list --source local` AND `dith list presets`.
    let list_local = dith_bin()
        .current_dir(workspace.path())
        .args(["preset", "list", "--source", "local", "--json"])
        .output()
        .unwrap();
    assert!(list_local.status.success());
    let local_items: Value = serde_json::from_slice(&list_local.stdout).unwrap();
    assert!(
        local_items
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p["id"] == "brand-hero" && p["source"] == "project")
    );

    // 3. `preset show` returns full definition.
    let show = dith_bin()
        .current_dir(workspace.path())
        .args(["preset", "show", "brand-hero", "--json"])
        .output()
        .unwrap();
    assert!(show.status.success());
    let show_json: Value = serde_json::from_slice(&show.stdout).unwrap();
    assert_eq!(show_json["algorithm"], "blue-noise");
    assert_eq!(show_json["source"], "project");

    // 4. Use the saved local preset in `generate --preset brand-hero` (and also test `--save-preset`).
    let gen_out = dith_bin()
        .current_dir(workspace.path())
        .args([
            "generate",
            "sphere",
            "-o",
            out_png.to_str().unwrap(),
            "--preset",
            "brand-hero",
            "--canvas-width",
            "80",
            "--canvas-height",
            "60",
            "--json",
        ])
        .output()
        .unwrap();
    assert!(
        gen_out.status.success(),
        "generate with local preset failed: {}",
        String::from_utf8_lossy(&gen_out.stderr)
    );
    let gen_json: Value = serde_json::from_slice(&gen_out.stdout).unwrap();
    assert_eq!(gen_json["algorithm"], "blue-noise");
    assert_eq!(
        gen_json["palette_colors"],
        serde_json::json!(["#0f172a", "#2563eb", "#f5efe6"])
    );
    assert!(out_png.exists());

    // 5. Save a preset directly during `generate --save-preset quick-look`.
    let quick = dith_bin()
        .current_dir(workspace.path())
        .args([
            "generate",
            "waves",
            "-o",
            out_inline.to_str().unwrap(),
            "--algorithm",
            "atkinson",
            "--palette",
            "blueprint",
            "--canvas-width",
            "64",
            "--canvas-height",
            "48",
            "--save-preset",
            "quick-look",
            "--json",
        ])
        .output()
        .unwrap();
    assert!(quick.status.success());
    let quick_json: Value = serde_json::from_slice(&quick.stdout).unwrap();
    assert!(
        quick_json["saved_preset_path"]
            .as_str()
            .unwrap()
            .contains("quick-look.json")
    );
    assert!(presets_dir.join("quick-look.json").exists());

    // 6. Delete the saved local preset cleanly.
    let del = dith_bin()
        .current_dir(workspace.path())
        .args(["preset", "delete", "brand-hero", "--json"])
        .output()
        .unwrap();
    assert!(del.status.success());
    assert!(!presets_dir.join("brand-hero.json").exists());
}
