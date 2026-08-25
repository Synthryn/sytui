#[test]
fn parser_dependency_is_bounded_and_terminal_is_injected() {
    let manifest = include_str!("../Cargo.toml");

    assert!(manifest.contains("vte = { version = \"0.15.0\", default-features = false }"));
    assert!(!manifest.contains("crossterm"));
    assert!(!manifest.contains("parking_lot"));
    assert!(!manifest.contains("crossbeam"));
}
