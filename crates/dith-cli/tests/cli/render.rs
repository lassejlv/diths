//! Still renders: `generate`, `apply`, `inspect`, `compare` and `batch`, their flags and recipes.

use serde_json::Value;
use tempfile::TempDir;

use crate::common::{dith_bin, run_json};

#[test]
fn generate_apply_inspect_compare_and_batch_work_end_to_end() {
    let dir = TempDir::new().unwrap();
    let orb_png = dir.path().join("orb.png");
    let orb_svg = dir.path().join("orb.svg");
    let recipe_path = dir.path().join("recipe.json");
    let applied_png = dir.path().join("applied.png");
    let sheet_png = dir.path().join("sheet.png");
    let batch_dir = dir.path().join("batch_out");

    // 1. Generate a dithered 3D sphere with preset + JSON output + emit-recipe.
    let gen_out = dith_bin()
        .args([
            "generate",
            "sphere",
            "-o",
            orb_png.to_str().unwrap(),
            "--preset",
            "risograph",
            "--canvas-width",
            "160",
            "--canvas-height",
            "120",
            "--emit-recipe",
            "--preview",
            "--json",
        ])
        .output()
        .unwrap();
    assert!(
        gen_out.status.success(),
        "generate failed: {}",
        String::from_utf8_lossy(&gen_out.stderr)
    );
    let gen_json: Value = serde_json::from_slice(&gen_out.stdout).unwrap();
    assert_eq!(gen_json["status"], "ok");
    assert_eq!(gen_json["output_dimensions"], serde_json::json!([160, 120]));
    assert!(gen_json["preview_braille"].as_str().unwrap().len() > 10);
    assert!(orb_png.exists());

    // Save emitted recipe JSON to replay it on `apply`.
    std::fs::write(
        &recipe_path,
        serde_json::to_string_pretty(&gen_json["recipe"]).unwrap(),
    )
    .unwrap();

    // 2. Inspect generated image and confirm structured diagnostics + recommendations.
    let insp = dith_bin()
        .args(["inspect", orb_png.to_str().unwrap(), "--json"])
        .output()
        .unwrap();
    assert!(insp.status.success());
    let insp_json: Value = serde_json::from_slice(&insp.stdout).unwrap();
    assert_eq!(insp_json["width"], 160);
    assert_eq!(insp_json["height"], 120);
    assert_ne!(
        insp_json["recommendations"].as_array().unwrap().len(),
        0,
        "expected recommendations"
    );

    // 3. Apply saved recipe + override palette with custom hex colors + export SVG dots.
    let app_svg = dith_bin()
        .args([
            "apply",
            orb_png.to_str().unwrap(),
            "-o",
            orb_svg.to_str().unwrap(),
            "--recipe",
            recipe_path.to_str().unwrap(),
            "--colors",
            "#111111,#f5efe6,#d93829",
            "--max-dim",
            "64",
            "--svg-shape",
            "circle",
            "--svg-skip-bg",
            "--json",
        ])
        .output()
        .unwrap();
    assert!(
        app_svg.status.success(),
        "apply svg failed: {}",
        String::from_utf8_lossy(&app_svg.stderr)
    );
    let svg_text = std::fs::read_to_string(&orb_svg).unwrap();
    assert!(svg_text.starts_with("<svg "));
    assert!(svg_text.contains("a.48.48 0 10.96 0 .48.48 0 10-.96 0"));

    // 4. Dry-run apply validates and plans without writing.
    let dry = dith_bin()
        .args([
            "apply",
            orb_png.to_str().unwrap(),
            "-o",
            applied_png.to_str().unwrap(),
            "--preset",
            "gameboy",
            "--dry-run",
            "--json",
        ])
        .output()
        .unwrap();
    assert!(dry.status.success());
    let dry_json: Value = serde_json::from_slice(&dry.stdout).unwrap();
    assert_eq!(dry_json["dry_run"], true);
    assert!(!applied_png.exists());

    // 5. Compare contact sheet across multiple presets.
    let cmp = dith_bin()
        .args([
            "compare",
            orb_png.to_str().unwrap(),
            "-o",
            sheet_png.to_str().unwrap(),
            "--presets",
            "mac-classic,editorial-print,gameboy,film-stipple",
            "--tile-max-dim",
            "100",
            "--json",
        ])
        .output()
        .unwrap();
    assert!(
        cmp.status.success(),
        "compare failed: {}",
        String::from_utf8_lossy(&cmp.stderr)
    );
    let cmp_json: Value = serde_json::from_slice(&cmp.stdout).unwrap();
    assert_eq!(cmp_json["variants"].as_array().unwrap().len(), 4);
    assert!(sheet_png.exists());

    // 6. Batch process multiple files into out-dir.
    let batch = dith_bin()
        .args([
            "batch",
            orb_png.to_str().unwrap(),
            sheet_png.to_str().unwrap(),
            "--out-dir",
            batch_dir.to_str().unwrap(),
            "--preset",
            "blueprint",
            "--max-dim",
            "80",
            "--json",
        ])
        .output()
        .unwrap();
    assert!(
        batch.status.success(),
        "batch failed: {}",
        String::from_utf8_lossy(&batch.stderr)
    );
    let batch_json: Value = serde_json::from_slice(&batch.stdout).unwrap();
    assert_eq!(batch_json["succeeded"], 2);
    assert_eq!(batch_json["failed"], 0);
}

#[test]
fn invalid_palette_returns_structured_json_error_with_valid_values() {
    let out = dith_bin()
        .args([
            "generate",
            "linear-gradient",
            "--palette",
            "nonexistent-palette",
            "--format",
            "braille",
            "--json",
        ])
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(2));
    let err_json: Value = serde_json::from_slice(&out.stderr).unwrap();
    assert_eq!(err_json["status"], "error");
    assert_eq!(err_json["code"], "UNKNOWN_PALETTE");
    assert!(err_json["valid_values"].as_array().unwrap().len() >= 15);
}

#[test]
fn braille_text_output_works_without_output_file() {
    let out = dith_bin()
        .args([
            "generate",
            "radial-gradient",
            "--canvas-width",
            "40",
            "--canvas-height",
            "32",
            "--algorithm",
            "bayer4",
            "--format",
            "braille",
            "--text-width",
            "20",
        ])
        .output()
        .unwrap();
    assert!(out.status.success());
    let text = String::from_utf8(out.stdout).unwrap();
    assert!(text.lines().count() >= 4);
}

#[test]
fn procedural_sources_skip_preset_photo_prep_unless_flags_are_explicit() {
    let prep = |args: &[&str]| {
        let (ok, report, err) = run_json(args);
        assert!(ok, "{err}");
        report["recipe"]["preprocess"].clone()
    };

    let generated = prep(&[
        "generate",
        "sphere",
        "-o",
        "x.png",
        "--preset",
        "risograph",
        "--dry-run",
        "--json",
    ]);
    assert_eq!(generated["auto_levels"], false);
    assert_eq!(generated["contrast"], 0.0);
    assert_eq!(generated["sharpen"], 0.0);

    let explicit = prep(&[
        "generate",
        "sphere",
        "-o",
        "x.png",
        "--preset",
        "risograph",
        "--auto-levels",
        "--contrast",
        "0.2",
        "--dry-run",
        "--json",
    ]);
    assert_eq!(explicit["auto_levels"], true);
    assert!((explicit["contrast"].as_f64().unwrap() - 0.2).abs() < 1e-6);

    let animated = prep(&[
        "animate",
        "sphere",
        "-o",
        "x.gif",
        "--preset",
        "risograph",
        "--dry-run",
        "--json",
    ]);
    assert_eq!(animated["auto_levels"], false);

    // Photos keep the preset's full preparation.
    let dir = TempDir::new().unwrap();
    let photo = dir.path().join("photo.png");
    let (ok, _, err) = run_json(&[
        "generate",
        "noise",
        "-o",
        photo.to_str().unwrap(),
        "--canvas-width",
        "32",
        "--canvas-height",
        "32",
        "--json",
    ]);
    assert!(ok, "{err}");
    let applied = prep(&[
        "apply",
        photo.to_str().unwrap(),
        "-o",
        "y.png",
        "--preset",
        "risograph",
        "--dry-run",
        "--json",
    ]);
    assert_eq!(applied["auto_levels"], true);
    assert!(applied["sharpen"].as_f64().unwrap() > 0.0);
}

#[test]
fn optimize_flag_shrinks_png_losslessly_and_round_trips_through_recipes() {
    let dir = TempDir::new().unwrap();
    let path = |name: &str| dir.path().join(name).to_str().unwrap().to_string();
    let generate = |extra: &[&str], out: &str| {
        let result = dith_bin()
            .args([
                "generate",
                "sphere",
                "--canvas-width",
                "96",
                "--canvas-height",
                "64",
            ])
            .args(["--json", "-o", out])
            .args(extra)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "generate failed: {}",
            String::from_utf8_lossy(&result.stderr)
        );
        serde_json::from_slice::<Value>(&result.stdout).unwrap()
    };

    generate(&["--preset", "risograph"], &path("default.png"));
    let report = generate(
        &["--preset", "risograph", "--optimize", "--emit-recipe"],
        &path("optimized.png"),
    );
    assert_eq!(report["recipe"]["export"]["optimize"], true);

    let default_bytes = std::fs::read(path("default.png")).unwrap();
    let optimized_bytes = std::fs::read(path("optimized.png")).unwrap();
    assert!(optimized_bytes.len() < default_bytes.len());
    assert_eq!(
        image::load_from_memory(&optimized_bytes)
            .unwrap()
            .to_rgba8(),
        image::load_from_memory(&default_bytes).unwrap().to_rgba8()
    );

    let mut recipe = report["recipe"].clone();
    std::fs::write(path("optimize.json"), recipe.to_string()).unwrap();
    generate(&["--recipe", &path("optimize.json")], &path("replayed.png"));
    assert_eq!(
        std::fs::read(path("replayed.png")).unwrap(),
        optimized_bytes
    );

    recipe["export"].as_object_mut().unwrap().remove("optimize");
    std::fs::write(path("legacy.json"), recipe.to_string()).unwrap();
    generate(&["--recipe", &path("legacy.json")], &path("legacy.png"));
    assert_eq!(std::fs::read(path("legacy.png")).unwrap(), default_bytes);
}

#[test]
fn solid_ink_flags_validate_reach_catalogs_and_round_trip_through_recipes() {
    let dir = TempDir::new().unwrap();
    let path = |name: &str| dir.path().join(name).to_str().unwrap().to_string();
    let (ok, _, err) = run_json(&[
        "generate",
        "sphere",
        "--canvas-width",
        "120",
        "--canvas-height",
        "90",
        "-o",
        &path("src.png"),
        "--json",
    ]);
    assert!(ok, "{err}");

    for (flag, value) in [
        ("--ink-below", "1.2"),
        ("--paper-above", "-0.1"),
        ("--ink-lines", "3"),
    ] {
        let (ok, _, err) = run_json(&[
            "apply",
            &path("src.png"),
            "-o",
            &path("bad.png"),
            flag,
            value,
            "--dry-run",
            "--json",
        ]);
        assert!(!ok);
        assert_eq!(err["code"], "INVALID_ARGUMENT", "{flag}");
        assert!(
            err["message"].as_str().unwrap().contains("0.0..=1.0"),
            "{err}"
        );
    }

    let (ok, presets, _) = run_json(&["list", "presets", "--json"]);
    assert!(ok);
    let manga = presets
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == "manga")
        .expect("manga preset is listed");
    assert_eq!(manga["recipe"]["dither"]["algorithm"], "halftone");
    assert!(manga["recipe"]["dither"]["ink_lines"].as_f64().unwrap() > 0.0);

    let (ok, caps, _) = run_json(&["capabilities"]);
    assert!(ok);
    let flags: Vec<&str> = caps["parameter_ranges"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|r| r["flag"].as_str())
        .collect();
    for flag in ["--ink-below", "--paper-above", "--ink-lines"] {
        assert!(flags.contains(&flag), "capabilities lacks {flag}");
    }

    let (ok, report, err) = run_json(&[
        "apply",
        &path("src.png"),
        "-o",
        &path("manga.png"),
        "--preset",
        "manga",
        "--ink-lines",
        "0.8",
        "--emit-recipe",
        "--json",
    ]);
    assert!(ok, "{err}");
    assert_eq!(
        report["recipe"]["dither"]["ink_below"].as_f64().unwrap() as f32,
        0.22
    );
    assert_eq!(
        report["recipe"]["dither"]["ink_lines"].as_f64().unwrap() as f32,
        0.8
    );
    std::fs::write(path("manga.json"), report["recipe"].to_string()).unwrap();
    let (ok, _, err) = run_json(&[
        "apply",
        &path("src.png"),
        "-o",
        &path("replayed.png"),
        "--recipe",
        &path("manga.json"),
        "--json",
    ]);
    assert!(ok, "{err}");
    assert_eq!(
        std::fs::read(path("replayed.png")).unwrap(),
        std::fs::read(path("manga.png")).unwrap()
    );
}
