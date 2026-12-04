//! `dith animate`: procedural loops, sequences, timing, size limits and temporal modes.

use image::AnimationDecoder;
use serde_json::Value;
use tempfile::TempDir;

use crate::common::{dith_bin, run_json};

#[test]
fn animated_dithers_support_procedural_gif_apng_spritesheet_and_photo_boil() {
    let dir = TempDir::new().unwrap();
    let gif_path = dir.path().join("orb.gif");
    let apng_path = dir.path().join("waves.apng");
    let sheet_path = dir.path().join("rings-sheet.png");
    let frames_dir = dir.path().join("frames");
    let redithered_gif = dir.path().join("redithered.gif");
    let still_png = dir.path().join("still.png");
    let boiled_gif = dir.path().join("boiled.gif");

    // 1. Procedural seamless looping GIF with exact Game Boy palette.
    let anim_gif = dith_bin()
        .args([
            "animate",
            "sphere",
            "-o",
            gif_path.to_str().unwrap(),
            "--preset",
            "gameboy",
            "--canvas-width",
            "64",
            "--canvas-height",
            "48",
            "--frames",
            "8",
            "--fps",
            "16",
            "--temporal",
            "locked",
            "--json",
        ])
        .output()
        .unwrap();
    assert!(
        anim_gif.status.success(),
        "animate gif failed: {}",
        String::from_utf8_lossy(&anim_gif.stderr)
    );
    let gif_json: Value = serde_json::from_slice(&anim_gif.stdout).unwrap();
    assert_eq!(gif_json["status"], "ok");
    assert_eq!(gif_json["frame_count"], 8);
    assert_eq!(gif_json["anim_format"], "gif");
    assert_eq!(gif_json["temporal"], "locked");
    let gif_bytes = std::fs::read(&gif_path).unwrap();
    assert!(gif_bytes.starts_with(b"GIF89a"));

    // 2. Re-dither an existing animated GIF with shared adaptive palette + ping-pong!
    let re_gif = dith_bin()
        .args([
            "animate",
            gif_path.to_str().unwrap(),
            "-o",
            redithered_gif.to_str().unwrap(),
            "--auto-palette",
            "4",
            "--algorithm",
            "blue-noise",
            "--ping-pong",
            "--json",
        ])
        .output()
        .unwrap();
    assert!(
        re_gif.status.success(),
        "re-dither gif failed: {}",
        String::from_utf8_lossy(&re_gif.stderr)
    );
    let re_json: Value = serde_json::from_slice(&re_gif.stdout).unwrap();
    assert_eq!(re_json["frame_count"], 14); // 8 + 6 interior reverse frames

    // 3. Procedural APNG + frames directory export.
    let anim_apng = dith_bin()
        .args([
            "animate",
            "waves",
            "-o",
            apng_path.to_str().unwrap(),
            "--frames-dir",
            frames_dir.to_str().unwrap(),
            "--preset",
            "risograph",
            "--canvas-width",
            "48",
            "--canvas-height",
            "36",
            "--frames",
            "6",
            "--fps",
            "12",
            "--temporal",
            "boil",
            "--json",
        ])
        .output()
        .unwrap();
    assert!(
        anim_apng.status.success(),
        "animate apng failed: {}",
        String::from_utf8_lossy(&anim_apng.stderr)
    );
    let apng_bytes = std::fs::read(&apng_path).unwrap();
    assert!(apng_bytes.windows(4).any(|w| w == b"acTL"));
    assert!(frames_dir.join("frame_0001.png").exists());
    assert!(frames_dir.join("frame_0006.png").exists());

    // 4. Spritesheet export.
    let anim_sheet = dith_bin()
        .args([
            "animate",
            "rings",
            "-o",
            sheet_path.to_str().unwrap(),
            "--anim-format",
            "spritesheet",
            "--sheet-cols",
            "3",
            "--canvas-width",
            "32",
            "--canvas-height",
            "32",
            "--frames",
            "6",
            "--json",
        ])
        .output()
        .unwrap();
    assert!(anim_sheet.status.success());
    let sheet_json: Value = serde_json::from_slice(&anim_sheet.stdout).unwrap();
    assert_eq!(sheet_json["spritesheet_grid"], serde_json::json!([3, 2]));
    assert_eq!(image::image_dimensions(&sheet_path).unwrap(), (96, 64));

    // 5. Static photo -> animated Risograph boil GIF (defaults temporal to boil!).
    let gen_still = dith_bin()
        .args([
            "generate",
            "mesh",
            "-o",
            still_png.to_str().unwrap(),
            "--canvas-width",
            "48",
            "--canvas-height",
            "48",
        ])
        .output()
        .unwrap();
    assert!(gen_still.status.success());

    let boil = dith_bin()
        .args([
            "animate",
            still_png.to_str().unwrap(),
            "-o",
            boiled_gif.to_str().unwrap(),
            "--preset",
            "risograph",
            "--frames",
            "5",
            "--fps",
            "10",
            "--boil-rate",
            "2",
            "--boil-amount",
            "0.07",
            "--hold-end",
            "2",
            "--json",
        ])
        .output()
        .unwrap();
    assert!(boil.status.success());
    let boil_json: Value = serde_json::from_slice(&boil.stdout).unwrap();
    assert_eq!(boil_json["temporal"], "boil");
    assert_eq!(boil_json["frame_count"], 7); // 5 + 2 hold_end
    assert!(boiled_gif.exists());

    // 6. Ink-wash bias dissolve + mosaic pixel-size reveal + palette cycling + duration!
    let custom_gif = dir.path().join("custom-sweep.gif");
    let custom = dith_bin()
        .args([
            "animate",
            "plasma",
            "-o",
            custom_gif.to_str().unwrap(),
            "--palette",
            "sunset-dusk",
            "--algorithm",
            "bayer4",
            "--canvas-width",
            "48",
            "--canvas-height",
            "32",
            "--duration",
            "0.5",
            "--fps",
            "12",
            "--easing",
            "ease-in-out",
            "--sweep-mode",
            "pulse",
            "--sweep-bias",
            "-0.3..0.3",
            "--sweep-pixel-size",
            "6..1",
            "--screen-drift",
            "1,-1",
            "--cycle-palette",
            "--json",
        ])
        .output()
        .unwrap();
    assert!(
        custom.status.success(),
        "custom sweep animate failed: {}",
        String::from_utf8_lossy(&custom.stderr)
    );
    let custom_json: Value = serde_json::from_slice(&custom.stdout).unwrap();
    assert_eq!(custom_json["frame_count"], 6); // 0.5s * 12fps
    assert!(custom_gif.exists());
}

#[test]
fn animate_max_size_shrinks_frames_until_the_file_fits() {
    let dir = TempDir::new().unwrap();
    let out = dir.path().join("fit.gif");
    let out_s = out.to_str().unwrap();
    let base = [
        "animate",
        "sphere",
        "-o",
        out_s,
        "--algorithm",
        "blue-noise",
        "--temporal",
        "grain",
        "--frames",
        "12",
        "--canvas-width",
        "320",
        "--canvas-height",
        "240",
        "--json",
    ];

    let (ok, full, _) = run_json(&base);
    assert!(ok);
    let full_bytes = full["bytes_written"].as_u64().unwrap();

    let limit = full_bytes / 3;
    let limit_arg = limit.to_string();
    let mut args = base.to_vec();
    args.extend(["--max-size", &limit_arg]);
    let (ok, fit, err) = run_json(&args);
    assert!(ok, "max-size failed: {err}");
    let written = fit["bytes_written"].as_u64().unwrap();
    assert!(written <= limit, "{written} > {limit}");
    assert_eq!(std::fs::metadata(&out).unwrap().len(), written);
    assert_eq!(fit["frame_count"], 12, "frame count must be preserved");
    assert_eq!(fit["max_size_bytes"].as_u64(), Some(limit));
    let scale = fit["size_fit_scale"].as_f64().unwrap();
    assert!(scale < 1.0 && scale > 0.2, "scale {scale}");
    let dims = fit["frame_dimensions"].as_array().unwrap();
    assert!(dims[0].as_u64().unwrap() < 320);

    // An impossible budget fails with a structured, actionable error.
    let mut args = base.to_vec();
    args.extend(["--max-size", "50B"]);
    let (ok, _, err) = run_json(&args);
    assert!(!ok);
    assert_eq!(err["code"], "INVALID_ARGUMENT");
    assert!(err["message"].as_str().unwrap().contains("max-size"));

    // --max-size without an encoded output is rejected.
    let frames_dir = dir.path().join("frames");
    let (ok, _, err) = run_json(&[
        "animate",
        "sphere",
        "--frames-dir",
        frames_dir.to_str().unwrap(),
        "--max-size",
        "1MB",
        "--json",
    ]);
    assert!(!ok);
    assert_eq!(err["code"], "INVALID_ARGUMENT");
}

#[test]
fn animate_sequences_take_per_frame_times_from_inputs_or_a_timings_file() {
    let dir = TempDir::new().unwrap();
    let path = |name: &str| dir.path().join(name).to_str().unwrap().to_string();
    for (name, shade) in [("a.png", 0u8), ("b.png", 255u8)] {
        image::RgbaImage::from_pixel(24, 16, image::Rgba([shade, shade, shade, 255]))
            .save(path(name))
            .unwrap();
    }
    let timed = |name: &str, spec: &str| format!("{}:{spec}", path(name));

    let (ok, apng, err) = run_json(&[
        "animate",
        &timed("a.png", "4200ms"),
        &timed("b.png", "1f"),
        &timed("a.png", "105ms"),
        "-o",
        &path("blink.apng"),
        "--fps",
        "20",
        "--json",
    ]);
    assert!(ok, "{err}");
    let delays: Vec<u64> = apng["frames"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["delay_ms"].as_u64().unwrap())
        .collect();
    assert_eq!(delays, vec![4200, 50, 105]);
    assert_eq!(apng["total_duration_ms"], 4355);
    assert_eq!(apng["timing_note"], Value::Null, "APNG keeps exact delays");
    let decoded: Vec<u32> = image::codecs::png::PngDecoder::new(std::io::BufReader::new(
        std::fs::File::open(path("blink.apng")).unwrap(),
    ))
    .unwrap()
    .apng()
    .unwrap()
    .into_frames()
    .map(|f| {
        let (n, d) = f.unwrap().delay().numer_denom_ms();
        n / d
    })
    .collect();
    assert_eq!(decoded, vec![4200, 50, 105]);

    let (ok, gif, err) = run_json(&[
        "animate",
        &timed("a.png", "4200ms"),
        &timed("b.png", "1f"),
        &timed("a.png", "105ms"),
        "-o",
        &path("blink.gif"),
        "--fps",
        "20",
        "--json",
    ]);
    assert!(ok, "{err}");
    assert_eq!(gif["frames"][2]["encoded_delay_ms"], 110);
    assert!(
        gif["timing_note"]
            .as_str()
            .unwrap()
            .contains("105 ms -> 110 ms")
    );
    assert_eq!(gif["frames"][1]["changed_pixels"], 24 * 16);
    assert_eq!(gif["changed_pixels_total"], 2 * 24 * 16);

    std::fs::write(path("t.json"), r#"[4200, "50ms", "2f"]"#).unwrap();
    let three = [path("a.png"), path("b.png"), path("a.png")];
    let (ok, from_file, err) = run_json(&[
        "animate",
        &three[0],
        &three[1],
        &three[2],
        "-o",
        &path("t.gif"),
        "--timings",
        &path("t.json"),
        "--fps",
        "20",
        "--hold-end",
        "1",
        "--json",
    ]);
    assert!(ok, "{err}");
    let delays: Vec<u64> = from_file["frames"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["delay_ms"].as_u64().unwrap())
        .collect();
    assert_eq!(
        delays,
        vec![4200, 50, 100, 100],
        "hold-end repeats the last frame at its delay"
    );

    let (ok, _, err) = run_json(&[
        "animate",
        &three[0],
        &three[1],
        "-o",
        &path("x.gif"),
        "--timings",
        &path("t.json"),
        "--json",
    ]);
    assert!(!ok);
    assert!(
        err["message"].as_str().unwrap().contains("3 frame times"),
        "{err}"
    );
    let (ok, _, err) = run_json(&[
        "animate",
        &timed("a.png", "50ms"),
        &three[1],
        &three[2],
        "-o",
        &path("x.gif"),
        "--timings",
        &path("t.json"),
        "--json",
    ]);
    assert!(!ok);
    assert_eq!(err["code"], "INVALID_ARGUMENT");
    let (ok, _, err) = run_json(&[
        "animate",
        &timed("a.png", "5ms"),
        &three[1],
        "-o",
        &path("x.gif"),
        "--json",
    ]);
    assert!(!ok);
    assert!(
        err["message"].as_str().unwrap().contains("10..=65535"),
        "{err}"
    );

    let (ok, dry, err) = run_json(&[
        "animate",
        &timed("a.png", "4200ms"),
        &timed("b.png", "50ms"),
        "-o",
        &path("dry.gif"),
        "--dry-run",
        "--json",
    ]);
    assert!(ok, "{err}");
    assert_eq!(dry["total_duration_ms"], 4250);
    assert!(!std::path::Path::new(&path("dry.gif")).exists());
}

#[test]
fn animate_sequence_reports_the_first_unreadable_frame() {
    let dir = TempDir::new().unwrap();
    let path = |name: &str| dir.path().join(name).to_str().unwrap().to_string();
    image::RgbaImage::from_pixel(24, 16, image::Rgba([40, 40, 40, 255]))
        .save(path("ok.png"))
        .unwrap();
    // Frames load in parallel; the error must still be the one a frame-by-frame load hits first.
    let mut inputs = vec![path("ok.png")];
    for i in 0..12 {
        inputs.push(path(&format!("missing-{i:02}.png")));
        inputs.push(path("ok.png"));
    }
    let mut args = vec!["animate"];
    args.extend(inputs.iter().map(String::as_str));
    let out = path("out.gif");
    args.extend(["-o", &out, "--json"]);
    let (ok, _, err) = run_json(&args);
    assert!(!ok);
    let message = err["message"].as_str().unwrap();
    assert!(message.contains("missing-00.png"), "{message}");
}

#[test]
fn animate_summary_and_report_only_claim_an_fps_for_uniform_timing() {
    let dir = TempDir::new().unwrap();
    let path = |name: &str| dir.path().join(name).to_str().unwrap().to_string();
    for (name, shade) in [("a.png", 0u8), ("b.png", 255u8)] {
        image::RgbaImage::from_pixel(24, 16, image::Rgba([shade, shade, shade, 255]))
            .save(path(name))
            .unwrap();
    }
    let timed = |name: &str, spec: &str| format!("{}:{spec}", path(name));
    let summary = |args: &[&str]| {
        let out = dith_bin().args(args).output().unwrap();
        assert!(out.status.success());
        String::from_utf8(out.stdout).unwrap()
    };

    let uniform = [
        "animate",
        &path("a.png"),
        &path("b.png"),
        "-o",
        &path("uniform.apng"),
        "--fps",
        "10",
    ];
    assert!(summary(&uniform).contains("(2 frames @ 10fps, 24x16,"));
    let (ok, report, err) = run_json(&[&uniform[..], &["--json"]].concat());
    assert!(ok, "{err}");
    assert_eq!(report["fps"], 10);

    let variable = [
        "animate",
        &timed("a.png", "4200ms"),
        &timed("b.png", "50ms"),
        &timed("a.png", "100ms"),
        &timed("b.png", "50ms"),
        "-o",
        &path("blink.apng"),
        "--fps",
        "20",
    ];
    let text = summary(&variable);
    assert!(
        text.contains("(4 frames, 4.40 s, variable timing, 24x16,"),
        "{text}"
    );
    assert!(!text.contains("fps"), "{text}");
    let (ok, report, err) = run_json(&[&variable[..], &["--json"]].concat());
    assert!(ok, "{err}");
    assert_eq!(report["fps"], Value::Null);
    assert_eq!(report["total_duration_ms"], 4400);

    let text = summary(&[&variable[..], &["--dry-run"]].concat());
    assert!(
        text.contains("(4 frames, 4.40 s, variable timing, 24x16,"),
        "{text}"
    );
    let (ok, report, err) = run_json(&[&variable[..], &["--dry-run", "--json"]].concat());
    assert!(ok, "{err}");
    assert_eq!(report["fps"], Value::Null);

    std::fs::write(path("slow.json"), "[2000, 2000]").unwrap();
    let text = summary(&[
        "animate",
        &path("a.png"),
        &path("b.png"),
        "-o",
        &path("slow.apng"),
        "--timings",
        &path("slow.json"),
    ]);
    assert!(text.contains("(2 frames, 4.00 s, 24x16,"), "{text}");
}

#[test]
fn locked_diff_keeps_error_diffusion_still_outside_what_moves() {
    let dir = TempDir::new().unwrap();
    let path = |name: &str| dir.path().join(name).to_str().unwrap().to_string();
    let face = |name: &str, eye_ry: f32| {
        std::fs::write(
            path(name),
            format!(
                r##"<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="-1 -1 2 2"><defs><radialGradient id="g" cx="0.35" cy="0.3" r="0.8"><stop offset="0" stop-color="#eee"/><stop offset="1" stop-color="#555"/></radialGradient></defs><rect x="-1" y="-1" width="2" height="2" fill="#F5F1EA"/><ellipse cx="0" cy="0.1" rx="0.66" ry="0.54" fill="url(#g)"/><ellipse cx="-0.25" cy="0.04" rx="0.075" ry="{eye_ry}" fill="#171717"/><ellipse cx="0.25" cy="0.04" rx="0.075" ry="{eye_ry}" fill="#171717"/></svg>"##
            ),
        )
        .unwrap();
    };
    face("open.svg", 0.10);
    face("shut.svg", 0.012);
    let run = |temporal: &str, out: &str| {
        let (ok, report, err) = run_json(&[
            "animate",
            &format!("{}:400ms", path("open.svg")),
            &format!("{}:100ms", path("shut.svg")),
            "-o",
            &path(out),
            "--temporal",
            temporal,
            "--algorithm",
            "atkinson",
            "--colors",
            "#F5F1EA,#171717",
            "--json",
        ]);
        assert!(ok, "{err}");
        let (ok, diff, err) = run_json(&["diff", "--frames", &path(out), "--json"]);
        assert!(ok, "{err}");
        (report, diff)
    };
    let (locked, locked_frames) = run("locked", "locked.gif");
    let (fixed, fixed_frames) = run("locked-diff", "fixed.gif");
    let changed = |r: &Value| r["frames"][1]["changed_pixels"].as_u64().unwrap();
    assert!(
        changed(&fixed) * 3 < changed(&locked),
        "locked-diff {} vs locked {}",
        changed(&fixed),
        changed(&locked)
    );
    assert_eq!(
        changed(&fixed),
        fixed_frames["frames"][0]["changed_pixels"]
            .as_u64()
            .unwrap()
    );
    // Eyes span x 42..54 and 74..86, y 61..72 at 128px; the default 4px margin may add a little.
    let bbox = &fixed_frames["union"]["bbox"];
    let (x, y) = (bbox["x"].as_u64().unwrap(), bbox["y"].as_u64().unwrap());
    let (w, h) = (
        bbox["width"].as_u64().unwrap(),
        bbox["height"].as_u64().unwrap(),
    );
    assert!(x >= 37 && x + w <= 91 && y >= 56 && y + h <= 78, "{bbox}");
    assert!(locked_frames["union"]["bbox"]["height"].as_u64().unwrap() > h);
    assert!(
        std::fs::metadata(path("fixed.gif")).unwrap().len()
            < std::fs::metadata(path("locked.gif")).unwrap().len()
    );

    let (ok, _, err) = run_json(&[
        "animate",
        &path("open.svg"),
        &path("shut.svg"),
        "-o",
        &path("x.gif"),
        "--diff-margin",
        "2",
        "--json",
    ]);
    assert!(!ok);
    assert!(
        err["message"].as_str().unwrap().contains("locked-diff"),
        "{err}"
    );
    let (ok, _, err) = run_json(&[
        "animate",
        &path("open.svg"),
        &path("shut.svg"),
        "-o",
        &path("x.gif"),
        "--temporal",
        "locked-diff",
        "--diff-threshold",
        "2",
        "--json",
    ]);
    assert!(!ok);
    assert_eq!(err["code"], "INVALID_ARGUMENT");
}

#[test]
fn animated_input_honours_max_frames_and_reverse_and_broken_files_boil_as_stills() {
    let dir = TempDir::new().unwrap();
    let path = |name: &str| dir.path().join(name).to_str().unwrap().to_string();
    let (ok, _, err) = run_json(&[
        "animate",
        "sphere",
        "-o",
        &path("src.gif"),
        "--canvas-width",
        "48",
        "--canvas-height",
        "32",
        "--frames",
        "6",
        "--json",
    ]);
    assert!(ok, "{err}");
    let frames = |name: &str| -> Vec<image::RgbaImage> {
        let file = std::io::BufReader::new(std::fs::File::open(path(name)).unwrap());
        image::codecs::gif::GifDecoder::new(file)
            .unwrap()
            .into_frames()
            .map(|f| f.unwrap().into_buffer())
            .collect()
    };
    let redither = |out: &str, extra: &[&str]| {
        let (src, out) = (path("src.gif"), path(out));
        let mut args = vec!["animate", &src, "-o", &out, "-a", "bayer4", "--json"];
        args.extend(extra);
        run_json(&args)
    };

    let (ok, all, err) = redither("all.gif", &[]);
    assert!(ok, "{err}");
    assert_eq!(all["frame_count"], 6);
    assert_eq!(all["temporal"], "locked");

    let (ok, capped, err) = redither("capped.gif", &["--max-frames", "4"]);
    assert!(ok, "{err}");
    assert_eq!(capped["frame_count"], 4);
    assert_eq!(frames("capped.gif"), frames("all.gif")[..4]);

    let (ok, _, err) = redither("reversed.gif", &["--max-frames", "4", "--reverse"]);
    assert!(ok, "{err}");
    let mut expected = frames("all.gif");
    expected.truncate(4);
    expected.reverse();
    assert_eq!(frames("reversed.gif"), expected);

    let (ok, _, err) = redither("one.gif", &["--max-frames", "1"]);
    assert!(!ok);
    let message = err["message"].as_str().unwrap();
    assert!(
        message.contains("does not contain multiple animation frames"),
        "{message}"
    );

    // A file whose later frames do not decode is not an animation: its first frame is boiled.
    let bytes = std::fs::read(path("src.gif")).unwrap();
    std::fs::write(path("cut.gif"), &bytes[..bytes.len() * 2 / 3]).unwrap();
    let (ok, cut, err) = run_json(&[
        "animate",
        &path("cut.gif"),
        "-o",
        &path("cut-out.gif"),
        "--frames",
        "3",
        "--json",
    ]);
    assert!(ok, "{err}");
    assert_eq!(cut["temporal"], "boil");
    assert_eq!(cut["frame_count"], 3);
}
