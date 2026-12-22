use std::process::Command;

use serde_json::Value;

fn dependencies() -> Vec<Value> {
    let output = Command::new(env!("CARGO"))
        .args([
            "metadata",
            "--no-deps",
            "--format-version",
            "1",
            "--locked",
            "--manifest-path",
            concat!(env!("CARGO_MANIFEST_DIR"), "/Cargo.toml"),
        ])
        .output()
        .unwrap_or_else(|error| unreachable!("cargo metadata did not run: {error}"));
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    let metadata: Value = serde_json::from_slice(&output.stdout)
        .unwrap_or_else(|error| unreachable!("cargo metadata is not JSON: {error}"));
    metadata["packages"]
        .as_array()
        .and_then(|packages| packages.iter().find(|package| package["name"] == "sytui-terminal"))
        .and_then(|package| package["dependencies"].as_array())
        .cloned()
        .unwrap_or_else(|| unreachable!("cargo metadata did not describe sytui-terminal"))
}

#[test]
fn terminal_crate_has_no_ui_backend_or_production_parser_dependency() {
    for dependency in dependencies() {
        let name = dependency["name"].as_str().unwrap_or_default();
        assert!(
            !["crossterm", "parking_lot", "crossbeam"].contains(&name),
            "forbidden dependency {name}"
        );
        assert!(name != "vte" || dependency["kind"] == "dev", "vte is a test-only dependency");
    }
}
