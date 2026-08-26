#[test]
fn manifest_has_no_host_or_framework_dependencies() {
    let manifest = include_str!("../Cargo.toml");

    assert!(manifest.contains("unicode-segmentation"));
    assert!(manifest.contains("unicode-width"));
    assert!(!manifest.contains("taffy"));
    assert!(!manifest.contains("crossterm"));
    assert!(!manifest.contains("crossbeam"));
    assert!(!manifest.contains("[dev-dependencies]"));
    assert!(!manifest.contains("[build-dependencies]"));
}

#[test]
fn manifest_keeps_features_opt_in() {
    let manifest = include_str!("../Cargo.toml");

    assert!(manifest.contains("[features]\ndefault = []"));
}

#[test]
fn layout_adapter_keeps_external_handles_and_types_private() {
    let source = include_str!("../src/layout.rs");

    assert!(!source.contains("taffy"));
    assert!(!source.contains("HostHandle"));
    assert!(!source.contains("PropertyValue"));
}
