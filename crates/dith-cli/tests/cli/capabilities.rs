//! `dith capabilities` and the catalogs it describes.

use serde_json::Value;

use crate::common::{dith_bin, run_json};

#[test]
fn capabilities_outputs_valid_self_describing_json() {
    let out = dith_bin().arg("capabilities").output().unwrap();
    assert!(
        out.status.success(),
        "stderr: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let json: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(json["tool"], "dith");
    assert!(json["algorithms"].as_array().unwrap().len() >= 20);
    assert!(json["presets"].as_array().unwrap().len() >= 10);
    assert!(json["palettes"].as_array().unwrap().len() >= 20);
    assert!(json["generators"].as_array().unwrap().len() >= 8);
}

#[test]
fn catalogs_describe_generator_motion_and_algorithm_temporal_stability() {
    let (ok, gens, _) = run_json(&["list", "generators", "--json"]);
    assert!(ok);
    for g in gens.as_array().unwrap() {
        assert!(
            g["motion"].as_str().is_some_and(|m| !m.is_empty()),
            "generator {} lacks a motion description",
            g["id"]
        );
    }

    let (ok, algos, _) = run_json(&["list", "algorithms", "--json"]);
    assert!(ok);
    let stable = |id: &str| {
        algos
            .as_array()
            .unwrap()
            .iter()
            .find(|a| a["id"] == id)
            .unwrap()["temporally_stable"]
            .as_bool()
            .unwrap()
    };
    assert!(stable("bayer4"));
    assert!(stable("blue-noise"));
    assert!(!stable("atkinson"));
    assert!(!stable("riemersma"));
}

#[test]
fn catalogs_list_the_new_command_generator_and_flags() {
    let (ok, caps, _) = run_json(&["capabilities"]);
    assert!(ok);
    let has = |list: &str, key: &str, value: &str| {
        caps[list]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e[key].as_str().is_some_and(|v| v.contains(value)))
    };
    assert!(has("commands", "name", "diff"));
    assert!(has("generators", "id", "inflate"));
    for flag in [
        "--diff-margin",
        "--overlay-alpha",
        "--blend",
        "--ground-shadow",
        "--paint",
        "--timings",
    ] {
        assert!(
            has("parameter_ranges", "flag", flag),
            "capabilities lacks {flag}"
        );
    }
    assert!(has("parameter_ranges", "range", "locked-diff"));
    let (ok, gens, _) = run_json(&["list", "generators", "--json"]);
    assert!(ok);
    assert!(
        gens.as_array()
            .unwrap()
            .iter()
            .any(|g| g["id"] == "inflate")
    );
}
