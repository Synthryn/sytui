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
fn terminal_crate_depends_only_on_the_allowed_crates() {
    const NORMAL: &[&str] = &[
        "miniz_oxide",
        "rustix",
        "sytui-engine",
        "sytui-protocol",
        "unicode-segmentation",
        "unicode-width",
        "windows-sys",
    ];
    const DEV: &[&str] = &["proptest", "serde_json", "sha2", "vte"];
    for dependency in dependencies() {
        let name = dependency["name"].as_str().unwrap_or_default();
        let allowed = match dependency["kind"].as_str() {
            None => NORMAL,
            Some("dev") => DEV,
            Some(_) => &[],
        };
        assert!(allowed.contains(&name), "unexpected dependency {name}");
    }
}
