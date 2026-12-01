//! Helpers shared by every CLI test.

use std::process::Command;

use serde_json::Value;

pub fn dith_bin() -> Command {
    Command::new(env!("CARGO_BIN_EXE_dith"))
}

pub fn run_json(args: &[&str]) -> (bool, Value, Value) {
    let out = dith_bin().args(args).output().unwrap();
    let stdout = serde_json::from_slice(&out.stdout).unwrap_or(Value::Null);
    let stderr = serde_json::from_slice(&out.stderr).unwrap_or(Value::Null);
    (out.status.success(), stdout, stderr)
}
