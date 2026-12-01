//! Ink overlays and the `inflate` generator for SVG shapes.

use tempfile::TempDir;

use crate::common::run_json;

#[test]
fn ink_overlays_are_exact_snap_to_the_pixel_grid_and_change_per_frame() {
    let dir = TempDir::new().unwrap();
    let path = |name: &str| dir.path().join(name).to_str().unwrap().to_string();
    std::fs::write(
        path("eye.svg"),
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 48"><ellipse cx="20" cy="20" rx="5" ry="7" fill="#000"/><circle cx="19" cy="17" r="2" fill="#fff"/></svg>"##,
    )
    .unwrap();
    std::fs::write(
        path("shut.svg"),
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 48"><path d="M15 21 Q20 26 25 21" stroke="#000" stroke-width="2" fill="none"/></svg>"##,
    )
    .unwrap();
    let common = [
        "--canvas-width",
        "64",
        "--canvas-height",
        "48",
        "--algorithm",
        "atkinson",
        "--colors",
        "#F5F1EA,#171717",
        "--pixel-size",
        "2",
    ];
    let mut args = vec!["generate", "sphere", "-o"];
    let out = path("eyes.png");
    args.push(&out);
    args.extend(common);
    let eye = path("eye.svg");
    args.extend(["--overlay", eye.as_str(), "--emit-recipe", "--json"]);
    let (ok, report, err) = run_json(&args);
    assert!(ok, "{err}");
    assert_eq!(report["recipe"]["overlay"]["layers"][0], eye.as_str());
    let img = image::open(&out).unwrap().to_rgba8();
    assert_eq!(
        img.get_pixel(20, 23).0,
        [0x17, 0x17, 0x17, 255],
        "eye is solid ink"
    );
    assert_eq!(
        img.get_pixel(19, 17).0,
        [0xF5, 0xF1, 0xEA, 255],
        "highlight snaps to paper"
    );
    for by in 0..24 {
        for bx in 0..32 {
            let p = img.get_pixel(bx * 2, by * 2);
            for (dx, dy) in [(1, 0), (0, 1), (1, 1)] {
                assert_eq!(
                    img.get_pixel(bx * 2 + dx, by * 2 + dy),
                    p,
                    "block {bx},{by}"
                );
            }
        }
    }

    std::fs::write(path("r.json"), report["recipe"].to_string()).unwrap();
    let (ok, _, err) = run_json(&[
        "apply",
        &path("eyes.png"),
        "-o",
        &path("noop.png"),
        "--recipe",
        &path("r.json"),
        "--json",
    ]);
    assert!(ok, "{err}");

    let (ok, red, err) = run_json(&[
        "generate",
        "sphere",
        "-o",
        &path("red.png"),
        "--canvas-width",
        "64",
        "--canvas-height",
        "48",
        "--overlay",
        &eye,
        "--overlay-color",
        "#ff0000",
        "--json",
    ]);
    assert!(ok, "{err}");
    assert_eq!(red["status"], "ok");
    let red = image::open(path("red.png")).unwrap().to_rgba8();
    assert_eq!(red.get_pixel(19, 17).0, [255, 0, 0, 255]);

    let (ok, _, err) = run_json(&[
        "generate",
        "sphere",
        "-o",
        &path("x.png"),
        "--overlay",
        &path("missing.svg"),
        "--json",
    ]);
    assert!(!ok);
    assert_eq!(err["code"], "INVALID_ASSET");

    let still = path("eyes.png");
    let frames = format!("{eye},{}", path("shut.svg"));
    let blink = path("blink.gif");
    let mut anim = vec![
        "animate",
        still.as_str(),
        still.as_str(),
        "-o",
        blink.as_str(),
        "--overlay-frames",
        frames.as_str(),
        "--json",
    ];
    anim.extend(common.iter().skip(4));
    let (ok, report, err) = run_json(&anim);
    assert!(ok, "{err}");
    assert!(report["frames"][1]["changed_pixels"].as_u64().unwrap() > 0);
    let (ok, d, err) = run_json(&["diff", "--frames", &blink, "--json"]);
    assert!(ok, "{err}");
    let bbox = &d["union"]["bbox"];
    let (x, y) = (bbox["x"].as_u64().unwrap(), bbox["y"].as_u64().unwrap());
    let (w, h) = (
        bbox["width"].as_u64().unwrap(),
        bbox["height"].as_u64().unwrap(),
    );
    assert!(
        x >= 14 && x + w <= 26 && y >= 12 && y + h <= 28,
        "changes stay on the eye: {bbox}"
    );

    let one = path("shut.svg");
    let (ok, _, err) = run_json(&[
        "animate",
        &still,
        &still,
        "-o",
        &path("x.gif"),
        "--overlay-frames",
        &one,
        "--json",
    ]);
    assert!(!ok);
    assert!(
        err["message"].as_str().unwrap().contains("1 overlays"),
        "{err}"
    );
}

#[test]
fn inflate_generator_puffs_svg_shapes_and_validates_its_flags() {
    let dir = TempDir::new().unwrap();
    let path = |name: &str| dir.path().join(name).to_str().unwrap().to_string();
    std::fs::write(
        path("blob.svg"),
        r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 64"><circle cx="34" cy="32" r="18"/><circle cx="62" cy="32" r="18"/></svg>"#,
    )
    .unwrap();
    std::fs::write(
        path("paint.svg"),
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 64"><circle cx="62" cy="32" r="10" fill="#000"/></svg>"##,
    )
    .unwrap();
    let blob = path("blob.svg");
    let render = |out: &str, extra: &[&str]| {
        let mut args = vec![
            "generate",
            "inflate",
            "-o",
            out,
            "--shape",
            &blob,
            "--canvas-width",
            "96",
            "--canvas-height",
            "64",
            "--stops",
            "#000000,#ffffff",
            "--algorithm",
            "threshold",
            "--json",
        ];
        args.extend(extra);
        run_json(&args)
    };
    let (ok, _, err) = render(&path("hard.png"), &[]);
    assert!(ok, "{err}");
    let (ok, _, err) = render(
        &path("soft.png"),
        &[
            "--blend",
            "16",
            "--ground-shadow",
            "0.9",
            "--paint",
            &path("paint.svg"),
        ],
    );
    assert!(ok, "{err}");
    let hard = image::open(path("hard.png")).unwrap().to_rgba8();
    let soft = image::open(path("soft.png")).unwrap().to_rgba8();
    assert_eq!(
        hard.get_pixel(1, 1).0,
        [255, 255, 255, 255],
        "background is the light stop"
    );
    assert_eq!(
        hard.get_pixel(48, 15).0,
        [255, 255, 255, 255],
        "hard union leaves the waist open"
    );
    assert_eq!(
        soft.get_pixel(62, 32).0,
        [0, 0, 0, 255],
        "paint darkens the surface"
    );
    assert_eq!(hard.get_pixel(62, 32).0, [255, 255, 255, 255]);
    let (ok, again, err) = render(
        &path("soft2.png"),
        &[
            "--blend",
            "16",
            "--ground-shadow",
            "0.9",
            "--paint",
            &path("paint.svg"),
        ],
    );
    assert!(ok, "{err}");
    assert_eq!(again["status"], "ok");
    assert_eq!(
        std::fs::read(path("soft.png")).unwrap(),
        std::fs::read(path("soft2.png")).unwrap()
    );

    let (ok, _, err) = run_json(&["generate", "inflate", "-o", &path("x.png"), "--json"]);
    assert!(!ok);
    assert_eq!(err["code"], "INVALID_ARGUMENT");
    assert!(
        err["message"].as_str().unwrap().contains("--shape"),
        "{err}"
    );
    let (ok, _, err) = run_json(&[
        "generate",
        "sphere",
        "-o",
        &path("x.png"),
        "--shape",
        &path("blob.svg"),
        "--json",
    ]);
    assert!(!ok);
    assert!(
        err["message"]
            .as_str()
            .unwrap()
            .contains("only apply to inflate"),
        "{err}"
    );
    let (ok, _, err) = render(&path("x.png"), &["--depth", "9"]);
    assert!(!ok);
    assert!(err["message"].as_str().unwrap().contains("depth"), "{err}");
    let (ok, _, err) = run_json(&[
        "generate",
        "inflate",
        "-o",
        &path("x.png"),
        "--shape",
        &path("nope.svg"),
        "--json",
    ]);
    assert!(!ok);
    assert_eq!(err["code"], "INVALID_ASSET");

    let (ok, anim, err) = run_json(&[
        "animate",
        "inflate",
        "-o",
        &path("orbit.gif"),
        "--shape",
        &path("blob.svg"),
        "--frames",
        "4",
        "--canvas-width",
        "96",
        "--canvas-height",
        "64",
        "--json",
    ]);
    assert!(ok, "{err}");
    assert!(
        anim["changed_pixels_total"].as_u64().unwrap() > 0,
        "the light orbits"
    );
    let (ok, still, err) = run_json(&[
        "animate",
        "inflate",
        "-o",
        &path("still.gif"),
        "--shape",
        &path("blob.svg"),
        "--frames",
        "4",
        "--cycles",
        "0",
        "--canvas-width",
        "96",
        "--canvas-height",
        "64",
        "--json",
    ]);
    assert!(ok, "{err}");
    assert_eq!(
        still["changed_pixels_total"], 0,
        "--cycles 0 keeps the light still"
    );
}
