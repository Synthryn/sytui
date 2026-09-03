#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use std::fs;

use sytui_engine::{
    SourceScanner, SourceScannerOptions, StyleBundle, StyleSourceContribution, StyleSourceSite,
    StyleTheme, canonical_style_catalog,
};

fn catalog() -> &'static sytui_engine::StyleCatalog {
    canonical_style_catalog().expect("canonical catalog")
}

#[test]
fn scanner_candidates_map_to_absolute_tokens_and_round_trip() {
    let root = std::env::temp_dir().join("sytui-style-provenance-contract");
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).expect("fixture directory");
    let source = r#"const label = "not a style"; const classes = "bg-red bg-blue";"#;
    fs::write(root.join("panel.tsx"), source).expect("fixture source");

    let scan = SourceScanner::new(SourceScannerOptions::default().with_source_globs(["**/*.tsx"]))
        .scan(&root)
        .expect("scan");
    let bundle =
        StyleBundle::from_source_scan(catalog(), &StyleTheme::new(), &scan).expect("bundle");

    assert_eq!(bundle.programs().len(), 1);
    let entries = bundle.provenance().entries();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].file(), Some("panel.tsx"));
    assert_eq!(entries[0].token_text(), Some("bg-red"));
    assert_eq!(entries[0].property(), entries[1].property());
    assert_eq!(entries[0].contribution(), StyleSourceContribution::Overridden);
    assert_eq!(entries[1].contribution(), StyleSourceContribution::Winner);
    let candidate = scan
        .candidates()
        .iter()
        .find(|candidate| candidate.source() == "bg-red bg-blue")
        .expect("candidate");
    assert_eq!(entries[0].candidate_span(), Some(candidate.span()));
    assert_eq!(entries[0].token_span().map(sytui_engine::ByteSpan::len), Some("bg-red".len()));
    assert!(entries[0].token_span().expect("token span").start() >= candidate.span().start());

    let bytes = bundle.canonical_bytes().expect("canonical bytes");
    let decoded = StyleBundle::from_bytes(&bytes).expect("round trip");
    assert_eq!(decoded.provenance(), bundle.provenance());
    assert_eq!(decoded.canonical_bytes().expect("canonical bytes"), bytes);
    fs::remove_dir_all(root).expect("fixture cleanup");
}

#[test]
fn runtime_provenance_is_explicitly_synthetic() {
    let program = sytui_engine::compile_style_program_source(catalog(), &StyleTheme::new(), "p-2")
        .expect("program");
    let bundle =
        StyleBundle::from_programs(catalog(), &StyleTheme::new(), [program]).expect("bundle");
    let entry = bundle.provenance().entries().first().expect("runtime entry");
    assert!(
        matches!(entry.site(), StyleSourceSite::Synthetic { identity } if identity == "runtime")
    );
    assert_eq!(entry.file(), None);
    assert_eq!(entry.candidate_span(), None);
    assert_eq!(entry.token_span(), None);
    assert_eq!(entry.token_text(), None);
}
