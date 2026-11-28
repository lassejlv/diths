//! Native engine-only timings for packages/diths/bench/run.ts: the dith-core pipeline in process,
//! on the same decoded pixels the TypeScript core gets, so the two compare without process start.
//!
//! ```text
//! native fixture <image> <out.rgba>          decode an image to raw RGBA, print {"width","height"}
//! native bench <cases.json> <in.rgba> <w> <h> <runs>
//!                                            print the median milliseconds of every case as JSON
//! ```
//!
//! A case is `{"id", "recipe"}` (dither the input) or `{"id", "generate", "recipe"?}` (draw a
//! generator, dithering it when a recipe is given). Recipes and generator options are JSON values,
//! read over the CLI's defaults so any field may be left out.

use std::time::Instant;

use dith_core::generate::{GenerateOptions, generate_pattern};
use dith_core::image::RgbaImage;
use dith_core::recipe::{DitherRecipe, run_pipeline_owned};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

/// Lay `patch` over `base`: objects merge key by key, anything else replaces.
fn merge(base: &mut Value, patch: Value) {
    match (base, patch) {
        (Value::Object(base), Value::Object(patch)) => {
            for (key, value) in patch {
                match base.get_mut(&key) {
                    Some(slot) => merge(slot, value),
                    None => {
                        base.insert(key, value);
                    }
                }
            }
        }
        (slot, value) => *slot = value,
    }
}

/// Read `patch` over the JSON form of `defaults`.
fn parse_over<T: Serialize + DeserializeOwned>(defaults: &T, patch: &Value) -> T {
    let mut value = serde_json::to_value(defaults).expect("serializing defaults");
    merge(&mut value, patch.clone());
    serde_json::from_value(value).expect("parsing a case")
}

fn run(case: &Value, input: &RgbaImage) -> RgbaImage {
    let recipe = case
        .get("recipe")
        .filter(|r| !r.is_null())
        .map(|r| parse_over(&DitherRecipe::default(), r));
    let source = match case.get("generate") {
        Some(options) => {
            let defaults = GenerateOptions {
                width: 640,
                height: 480,
                ..GenerateOptions::default()
            };
            generate_pattern(&parse_over(&defaults, options))
        }
        None => input.clone(),
    };
    match recipe {
        Some(recipe) => {
            run_pipeline_owned(source, &recipe)
                .unwrap_or_else(|e| panic!("{}: {e}", case["id"]))
                .image
        }
        None => source,
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("fixture") => {
            let img = dith_core::image::open(&args[1])
                .expect("decoding fixture")
                .into_rgba8();
            std::fs::write(&args[2], img.as_raw()).expect("writing RGBA");
            println!(
                "{}",
                json!({ "width": img.width(), "height": img.height() })
            );
        }
        Some("bench") => {
            let cases: Vec<Value> =
                serde_json::from_str(&std::fs::read_to_string(&args[1]).expect("reading cases"))
                    .expect("parsing cases");
            let input = RgbaImage::from_raw(
                args[3].parse().expect("width"),
                args[4].parse().expect("height"),
                std::fs::read(&args[2]).expect("reading input RGBA"),
            )
            .expect("input RGBA matches width x height");
            let runs: usize = args[5].parse().expect("runs");
            let mut report = serde_json::Map::new();
            for case in &cases {
                let id = case["id"].as_str().expect("case id");
                std::hint::black_box(run(case, &input));
                let mut times: Vec<f64> = (0..runs)
                    .map(|_| {
                        let started = Instant::now();
                        std::hint::black_box(run(case, &input));
                        started.elapsed().as_secs_f64() * 1e3
                    })
                    .collect();
                times.sort_by(f64::total_cmp);
                report.insert(id.to_string(), json!(times[times.len() / 2]));
            }
            println!("{}", Value::Object(report));
        }
        _ => {
            eprintln!("usage: native fixture|bench ... (see the module docs)");
            std::process::exit(2);
        }
    }
}
