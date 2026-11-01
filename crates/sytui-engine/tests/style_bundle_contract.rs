#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use std::{fmt::Write as _, fs};

use sytui_engine::{
    ByteSpan, DEFAULT_MAX_FILE_BYTES, MAX_STYLE_BUNDLE_PROGRAMS, SourceDiagnosticKind,
    SourceScanner, SourceScannerOptions, StyleBundle, StyleBundleBuilder, StyleBundleErrorKind,
    StyleBundleSourceProvenance, StyleTheme, StyleToken, StyleValue, canonical_style_catalog,
    compile_style_program_source,
};

fn catalog() -> &'static sytui_engine::StyleCatalog {
    canonical_style_catalog().expect("canonical catalog")
}

fn program(source: &str) -> sytui_engine::StyleProgram {
    compile_style_program_source(catalog(), &StyleTheme::new(), source).expect("style program")
}

fn source(file: &str, start: usize, end: usize) -> StyleBundleSourceProvenance {
    StyleBundleSourceProvenance::new(file, ByteSpan::new(start, end).expect("source span"))
        .expect("source provenance")
}

fn rechecksum(bytes: &mut [u8]) {
    let payload_len = bytes.len() - 8;
    let mut checksum = 14_695_981_039_346_656_037_u64;
    for byte in &bytes[..payload_len] {
        checksum = (checksum ^ u64::from(*byte)).wrapping_mul(1_099_511_628_211);
    }
    bytes[payload_len..].copy_from_slice(&checksum.to_le_bytes());
}

#[test]
fn equivalent_programs_are_deduplicated_and_order_independent() {
    let mut left = StyleBundleBuilder::new(catalog(), &StyleTheme::new());
    left.add_program_with_provenance(program("bg-red p-2"), [source("b.tsx", 8, 18)])
        .expect("first program");
    left.add_program_with_provenance(program("  bg-red p-2"), [source("a.tsx", 2, 12)])
        .expect("duplicate program");
    let left = left.finish().expect("bundle");

    let mut right = StyleBundleBuilder::new(catalog(), &StyleTheme::new());
    right
        .add_program_with_provenance(program("  bg-red p-2"), [source("a.tsx", 2, 12)])
        .expect("first program");
    right
        .add_program_with_provenance(program("bg-red p-2"), [source("b.tsx", 8, 18)])
        .expect("duplicate program");
    let right = right.finish().expect("bundle");

    assert_eq!(left.programs().len(), 1);
    assert_eq!(left.programs()[0].provenance().len(), 2);
    assert_eq!(
        left.canonical_bytes().expect("left bytes"),
        right.canonical_bytes().expect("right bytes")
    );
}

#[test]
fn duplicate_program_inputs_are_deduplicated_before_the_program_limit() {
    let bundle = StyleBundle::from_programs(
        catalog(),
        &StyleTheme::new(),
        std::iter::repeat_with(|| program("p-2")).take(MAX_STYLE_BUNDLE_PROGRAMS + 1),
    )
    .expect("duplicate programs are deduplicated");

    assert_eq!(bundle.programs().len(), 1);
}

#[test]
fn oversized_source_diagnostic_does_not_exceed_bundle_span_bound() {
    let root = std::env::temp_dir()
        .join(format!("sytui-style-bundle-oversized-source-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).expect("fixture directory");
    fs::write(root.join("too-large.txt"), vec![b'x'; DEFAULT_MAX_FILE_BYTES + 1])
        .expect("fixture source");

    let scan = SourceScanner::new(SourceScannerOptions::default().with_source_globs(["**/*.txt"]))
        .scan(&root)
        .expect("scan");
    let diagnostic = scan.diagnostics().first().expect("oversized source diagnostic");
    assert_eq!(diagnostic.kind(), SourceDiagnosticKind::FileTooLarge);
    assert_eq!(diagnostic.file(), Some("too-large.txt"));
    assert_eq!(diagnostic.span(), None);

    let bundle = StyleBundle::from_source_scan(catalog(), &StyleTheme::new(), &scan)
        .expect("oversized source diagnostics fit bounded bundle");
    assert_eq!(bundle.diagnostics().len(), 1);
    assert_eq!(bundle.diagnostics()[0].span(), None);
    let bytes = bundle.canonical_bytes().expect("canonical bytes");
    let decoded = StyleBundle::from_bytes(&bytes).expect("bundle round trip");
    assert_eq!(decoded.diagnostics(), bundle.diagnostics());
    fs::remove_dir_all(root).expect("fixture cleanup");
}

#[test]
fn duplicate_scanner_candidates_are_deduplicated_before_the_program_limit() {
    let root = std::env::temp_dir().join("sytui-style-bundle-dedup");
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).expect("fixture directory");
    let source = (0..=MAX_STYLE_BUNDLE_PROGRAMS)
        .map(|index| format!("const style_{index} = \"p-2\";"))
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(root.join("styles.tsx"), source).expect("fixture source");

    let scan = SourceScanner::new(SourceScannerOptions::default().with_source_globs(["**/*.tsx"]))
        .scan(&root)
        .expect("scan");
    assert!(scan.candidates().len() > MAX_STYLE_BUNDLE_PROGRAMS);
    let bundle = StyleBundle::from_source_scan(catalog(), &StyleTheme::new(), &scan)
        .expect("duplicate scanner candidates are deduplicated");

    assert_eq!(bundle.programs().len(), 1);
    fs::remove_dir_all(root).expect("fixture cleanup");
}

#[test]
fn non_style_scanner_candidates_do_not_consume_raw_input_budget() {
    let root = std::env::temp_dir().join("sytui-style-bundle-non-style-raw-inputs");
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).expect("fixture directory");
    let raw_input_limit = MAX_STYLE_BUNDLE_PROGRAMS * 4;
    let mut source = String::new();
    for index in 0..=raw_input_limit {
        let value = if index % 2 == 0 {
            "hover::bg-red".to_owned()
        } else {
            format!("not-a-style-{index}")
        };
        writeln!(source, "const value_{index} = \"{value}\";").expect("fixture source");
    }
    fs::write(root.join("strings.tsx"), source).expect("fixture source");

    let scan = SourceScanner::new(SourceScannerOptions::default().with_source_globs(["**/*.tsx"]))
        .scan(&root)
        .expect("scan");
    assert_eq!(scan.candidates().len(), raw_input_limit + 1);
    StyleBundle::from_source_scan(catalog(), &StyleTheme::new(), &scan)
        .expect("non-style candidates are ignored without exhausting raw input budget");
    fs::remove_dir_all(root).expect("fixture cleanup");
}

#[test]
fn valid_scanner_candidates_still_enforce_raw_input_budget() {
    let root = std::env::temp_dir().join("sytui-style-bundle-valid-raw-inputs");
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).expect("fixture directory");
    let raw_input_limit = MAX_STYLE_BUNDLE_PROGRAMS * 4;
    let mut source = String::new();
    for index in 0..=raw_input_limit {
        writeln!(source, "const style_{index} = \"p-1\";").expect("fixture source");
    }
    fs::write(root.join("styles.tsx"), source).expect("fixture source");

    let scan = SourceScanner::new(SourceScannerOptions::default().with_source_globs(["**/*.tsx"]))
        .scan(&root)
        .expect("scan");
    assert_eq!(scan.candidates().len(), raw_input_limit + 1);
    let error = StyleBundle::from_source_scan(catalog(), &StyleTheme::new(), &scan)
        .expect_err("valid candidates beyond the raw input bound are rejected");
    assert_eq!(error.kind(), StyleBundleErrorKind::LimitExceeded);
    fs::remove_dir_all(root).expect("fixture cleanup");
}

#[test]
fn unique_program_inputs_still_enforce_the_program_limit() {
    let error = StyleBundle::from_programs(
        catalog(),
        &StyleTheme::new(),
        (0..=MAX_STYLE_BUNDLE_PROGRAMS).map(|index| program(&format!("bg-[#00{index:04x}]"))),
    )
    .expect_err("unique programs exceed the deduplicated limit");

    assert_eq!(error.kind(), StyleBundleErrorKind::LimitExceeded);
}

#[test]
fn dynamic_parameters_theme_metadata_and_provenance_round_trip() {
    let theme = StyleTheme::from_tokens([StyleToken::named(
        "accent",
        StyleValue::Text("unused".to_owned()),
    )
    .expect("theme token")])
    .expect("theme");
    let program =
        compile_style_program_source(catalog(), &theme, "bg-(--accent) w-[calc(100%-2c)]")
            .expect("dynamic program");
    let mut builder = StyleBundleBuilder::new(catalog(), &theme);
    builder.add_program_with_provenance(program, [source("styles.tsx", 4, 42)]).expect("program");
    let bundle = builder.finish().expect("bundle");
    let bytes = bundle.canonical_bytes().expect("canonical bytes");
    let decoded = StyleBundle::from_bytes(&bytes).expect("round trip");

    assert_eq!(decoded, bundle);
    assert_eq!(decoded.canonical_bytes().expect("decoded bytes"), bytes);
    assert_eq!(decoded.theme().tokens().len(), 1);
    assert_eq!(decoded.programs()[0].parameters().len(), 2);
    assert_eq!(decoded.programs()[0].provenance()[0].file(), "styles.tsx");
    assert_eq!(decoded.input_identity(), bundle.input_identity());
}

#[test]
fn palette_theme_values_and_program_defaults_round_trip() {
    let theme = StyleTheme::from_tokens([
        StyleToken::named(
            "named",
            StyleValue::SemanticColor(sytui_engine::StyleSemanticColor::Ansi16(12)),
        )
        .expect("named"),
        StyleToken::named(
            "indexed",
            StyleValue::SemanticColor(sytui_engine::StyleSemanticColor::Ansi256(255)),
        )
        .expect("indexed"),
    ])
    .expect("theme");
    let program =
        compile_style_program_source(catalog(), &theme, "fg-bright-blue bg-[ansi256:255]")
            .expect("program");
    let bundle = StyleBundle::from_programs(catalog(), &theme, [program]).expect("bundle");
    let bytes = bundle.canonical_bytes().expect("bytes");
    let decoded = StyleBundle::from_bytes(&bytes).expect("decode");
    assert_eq!(decoded, bundle);
    assert_eq!(decoded.canonical_bytes().expect("canonical"), bytes);
}

#[test]
fn programs_must_use_the_bundle_theme_identity() {
    let theme = StyleTheme::from_tokens([StyleToken::named(
        "accent",
        StyleValue::Text("theme".to_owned()),
    )
    .expect("theme token")])
    .expect("theme");
    let mut builder = StyleBundleBuilder::new(catalog(), &theme);
    let error = builder.add_program(program("p-2")).expect_err("theme mismatch");
    assert_eq!(error.kind(), StyleBundleErrorKind::ThemeMismatch);
}

#[test]
fn checksum_and_bounds_fail_closed() {
    let bundle = StyleBundle::from_programs(catalog(), &StyleTheme::new(), [program("p-2")])
        .expect("bundle");
    let mut bytes = bundle.canonical_bytes().expect("canonical bytes");
    let index = bytes.len() / 2;
    bytes[index] ^= 1;
    let error = StyleBundle::from_bytes(&bytes).expect_err("checksum mismatch");
    assert_eq!(error.kind(), StyleBundleErrorKind::InvalidChecksum);

    let error = StyleBundleSourceProvenance::new(
        "x".repeat(sytui_engine::DEFAULT_MAX_PATH_BYTES + 1),
        ByteSpan::new(0, 1).expect("span"),
    )
    .expect_err("source path bound");
    assert_eq!(error.kind(), StyleBundleErrorKind::InvalidProvenance);

    let mut incompatible = bundle.canonical_bytes().expect("canonical bytes");
    incompatible[6..8].copy_from_slice(&u16::MAX.to_le_bytes());
    rechecksum(&mut incompatible);
    let error = StyleBundle::from_bytes(&incompatible).expect_err("revision mismatch");
    assert_eq!(error.kind(), StyleBundleErrorKind::IncompatibleRevision);

    let mut old_layout = bundle.canonical_bytes().expect("canonical bytes");
    old_layout[6..8].copy_from_slice(&1_u16.to_le_bytes());
    rechecksum(&mut old_layout);
    let error = StyleBundle::from_bytes(&old_layout).expect_err("old layout revision");
    assert_eq!(error.kind(), StyleBundleErrorKind::IncompatibleRevision);

    let mut old_bundle = bundle.canonical_bytes().expect("canonical bytes");
    old_bundle[6..8].copy_from_slice(&2_u16.to_le_bytes());
    rechecksum(&mut old_bundle);
    let error = StyleBundle::from_bytes(&old_bundle).expect_err("old extension layout");
    assert_eq!(error.kind(), StyleBundleErrorKind::IncompatibleRevision);

    let parameter_bundle =
        StyleBundle::from_programs(catalog(), &StyleTheme::new(), [program("bg-(--accent)")])
            .expect("parameter bundle");
    let mut malformed = parameter_bundle.canonical_bytes().expect("canonical bytes");
    let offset = malformed[..malformed.len() - 8]
        .windows(b"--accent".len())
        .position(|window| window == b"--accent")
        .expect("stored parameter name");
    malformed[offset + 2] = b'b';
    rechecksum(&mut malformed);
    let error = StyleBundle::from_bytes(&malformed).expect_err("parameter name mismatch");
    assert_eq!(error.kind(), StyleBundleErrorKind::InvalidProgram);
}

fn historical_registry_catalog() -> sytui_engine::StyleCatalog {
    sytui_engine::StyleCatalog::new_with_registry_revision(
        catalog().revision(),
        sytui_protocol::Revision::new(0, 3),
        catalog()
            .entries()
            .iter()
            .filter(|entry| {
                !matches!(
                    entry.value_type(),
                    sytui_engine::StyleValueType::Gradient | sytui_engine::StyleValueType::Shadow
                )
            })
            .cloned(),
    )
    .expect("historical registry catalog")
}

fn historical_bundle_bytes(bundle: &StyleBundle) -> Vec<u8> {
    let historical = historical_registry_catalog();
    let registry = historical.canonical_bytes().expect("historical registry bytes");
    let mut bytes = bundle.canonical_bytes().expect("current bundle bytes");
    let registry_len = u32::from_le_bytes(bytes[36..40].try_into().expect("registry length"));
    let old_len = usize::try_from(registry_len).expect("registry length");
    bytes[36..40].copy_from_slice(
        &u32::try_from(registry.len()).expect("new registry length").to_le_bytes(),
    );
    bytes[14..16].copy_from_slice(&3_u16.to_le_bytes());
    bytes[16..24].copy_from_slice(&historical.content_digest().to_le_bytes());
    bytes.splice(88..88 + old_len, registry);
    refresh_bundle_identities(&mut bytes);
    bytes
}

fn refresh_bundle_identities(bytes: &mut [u8]) {
    bytes[80..88].fill(0);
    rechecksum(bytes);
    let input_digest: [u8; 8] = bytes[bytes.len() - 8..].try_into().expect("input identity");
    bytes[80..88].copy_from_slice(&input_digest);
    rechecksum(bytes);
}

#[test]
fn palette_revision_rejects_historical_bundle_construction() {
    let historical = historical_registry_catalog();
    let theme = StyleTheme::from_tokens([StyleToken::named(
        "accent",
        StyleValue::SemanticColor(sytui_engine::StyleSemanticColor::Ansi16(12)),
    )
    .expect("palette token")])
    .expect("theme");
    let result = StyleBundleBuilder::new(&historical, &theme).finish();
    assert!(result.is_err(), "registry0.3 bundle accepted new palette grammar");
    assert_eq!(
        result.expect_err("revision refusal").kind(),
        StyleBundleErrorKind::IncompatibleRevision
    );
    let legacy = StyleBundleBuilder::new(&historical, &StyleTheme::new())
        .finish()
        .expect("legacy empty theme");
    let bytes = legacy.canonical_bytes().expect("legacy bytes");
    assert_eq!(StyleBundle::from_bytes(&bytes).expect("legacy decode"), legacy);
}

#[test]
fn palette_revision_rejects_historical_bundle_theme_and_static_values() {
    let theme = StyleTheme::from_tokens([StyleToken::named(
        "accent",
        StyleValue::SemanticColor(sytui_engine::StyleSemanticColor::Ansi16(12)),
    )
    .expect("palette token")])
    .expect("theme");
    let bundles = [
        StyleBundleBuilder::new(catalog(), &theme).finish().expect("current palette theme"),
        StyleBundle::from_programs(catalog(), &StyleTheme::new(), [program("fg-bright-blue")])
            .expect("current palette declaration"),
    ];
    for bundle in bundles {
        assert_eq!(
            StyleBundle::from_bytes(&bundle.canonical_bytes().expect("current bytes"))
                .expect("current decode"),
            bundle
        );
        let bytes = historical_bundle_bytes(&bundle);
        let result = StyleBundle::from_bytes(&bytes);
        assert!(result.is_err(), "historical registry header decoded new palette grammar");
        assert_eq!(
            result.expect_err("revision refusal").kind(),
            StyleBundleErrorKind::IncompatibleRevision
        );
    }
}

#[test]
fn palette_revision_rejects_historical_bundle_parameter_defaults() {
    let theme = StyleTheme::from_tokens([StyleToken::named(
        "accent",
        StyleValue::SemanticColor(sytui_engine::StyleSemanticColor::Ansi16(12)),
    )
    .expect("palette token")])
    .expect("theme");
    let compiled = compile_style_program_source(catalog(), &theme, "[color:theme(accent)]")
        .expect("parameter program");
    let bundle =
        StyleBundle::from_programs(catalog(), &theme, [compiled]).expect("parameter bundle");
    let mut bytes = historical_bundle_bytes(&bundle);
    let registry_len =
        usize::try_from(u32::from_le_bytes(bytes[36..40].try_into().expect("registry length")))
            .expect("length");
    let mut cursor = 88 + registry_len;
    for _ in 0..2 {
        let length = usize::try_from(u32::from_le_bytes(
            bytes[cursor..cursor + 4].try_into().expect("token text length"),
        ))
        .expect("text length");
        cursor += 4 + length;
    }
    assert_eq!(&bytes[cursor..cursor + 4], &[0, 6, 2, 12]);
    bytes.splice(cursor + 1..cursor + 4, [5, 17, 23, 31, 255]);
    let literal = StyleTheme::from_tokens([StyleToken::named(
        "accent",
        StyleValue::Color(sytui_engine::PaintColor::rgb(17, 23, 31)),
    )
    .expect("literal token")])
    .expect("literal theme");
    bytes[48..56].copy_from_slice(&literal.content_revision().to_le_bytes());
    refresh_bundle_identities(&mut bytes);
    let result = StyleBundle::from_bytes(&bytes);
    assert!(result.is_err(), "historical registry header decoded a palette parameter default");
    assert_eq!(
        result.expect_err("revision refusal").kind(),
        StyleBundleErrorKind::IncompatibleRevision
    );
}

#[test]
fn rich_theme_and_explicit_none_bundle_preserve_identity_and_revision_gate() {
    use sytui_engine::{
        PaintColor, PaintPoint, StyleGradient, StyleGradientStop, StylePaintColor,
        StyleSemanticColor, StyleShadow, StyleTokenValue, StyleValueType,
    };
    let gradient = StyleValue::Gradient(Some(
        StyleGradient::try_new(vec![
            StyleGradientStop::try_new(
                0,
                StylePaintColor::Semantic(StyleSemanticColor::Ansi16(12)),
            )
            .expect("palette"),
            StyleGradientStop::try_new(0, PaintColor::rgba(1, 2, 3, 128).into()).expect("alpha"),
            StyleGradientStop::try_new(
                10000,
                StylePaintColor::Semantic(StyleSemanticColor::TerminalDefault),
            )
            .expect("default"),
        ])
        .expect("gradient"),
    ));
    let shadow = StyleValue::Shadow(Some(
        StyleShadow::try_new(
            PaintPoint::new(-32768, 32768),
            32768,
            0,
            StylePaintColor::Semantic(StyleSemanticColor::Ansi256(200)),
        )
        .expect("shadow"),
    ));
    let theme = StyleTheme::from_tokens([
        StyleToken::named("gradient", gradient.clone()).expect("gradient token"),
        StyleToken::named("shadow", shadow.clone()).expect("shadow token"),
    ])
    .expect("theme");
    let compiled = compile_style_program_source(
        catalog(),
        &theme,
        "[background-gradient:none] [box-shadow:none]",
    )
    .expect("explicit none");
    let bundle = StyleBundle::from_programs(catalog(), &theme, [compiled]).expect("bundle");
    let bytes = bundle.canonical_bytes().expect("encoding");
    let decoded = StyleBundle::from_bytes(&bytes).expect("decoding");
    assert_eq!(decoded.theme().tokens()[0].value(), &StyleTokenValue::Literal(gradient));
    assert_eq!(decoded.theme().tokens()[1].value(), &StyleTokenValue::Literal(shadow));
    assert_eq!(decoded, bundle);
    let mut old_header = bytes;
    old_header[6..8].copy_from_slice(&3_u16.to_le_bytes());
    rechecksum(&mut old_header);
    assert_eq!(
        StyleBundle::from_bytes(&old_header).expect_err("old bundle header").kind(),
        StyleBundleErrorKind::IncompatibleRevision
    );
    let old_registry = sytui_engine::StyleCatalog::new_with_registry_revision(
        catalog().revision(),
        sytui_protocol::Revision::new(0, 4),
        catalog()
            .entries()
            .iter()
            .filter(|entry| {
                !matches!(entry.value_type(), StyleValueType::Gradient | StyleValueType::Shadow)
            })
            .cloned(),
    )
    .expect("old registry");
    assert_eq!(
        StyleBundleBuilder::new(&old_registry, &theme).finish().expect_err("old rich theme").kind(),
        StyleBundleErrorKind::IncompatibleRevision
    );
}
