use super::*;

#[test]
fn dimensions_and_opacity_accept_their_bounds_and_reject_values_past_them() {
    let valid = packet(record(vec![
        (
            "layout",
            record(vec![
                (
                    "width",
                    record(vec![("kind", text("fraction")), ("weight", number(1_000_000.0))]),
                ),
                (
                    "height",
                    record(vec![("kind", text("percent")), ("basisPoints", number(100_000.0))]),
                ),
                ("padding", number(32_768.0)),
            ]),
        ),
        ("paint", record(vec![("opacity", number(0.002))])),
        ("glyphProfile", text("ascii")),
    ]));
    let mut patch = admit(&valid).expect("bounded patch");
    let layout = patch.layout.as_mut().expect("layout");
    assert_eq!(
        super::super::patch::length(layout.require(1).expect("width")).expect("fraction"),
        crate::LayoutLength::Flex { grow: 1_000_000, shrink: 1 }
    );
    assert_eq!(
        super::super::patch::length(layout.require(2).expect("height")).expect("percent"),
        crate::LayoutLength::Percent(100_000)
    );
    assert_eq!(
        super::super::patch::opacity(
            patch.paint.as_mut().expect("paint").require(13).expect("opacity")
        )
        .expect("thousandths"),
        2
    );
    assert_eq!(patch.glyph_profile, Some("ascii"));
    for invalid in [
        record(vec![("layout", record(vec![("padding", number(32_769.0))]))]),
        record(vec![("layout", record(vec![("gap", number(0.5))]))]),
        record(vec![("paint", record(vec![("opacity", number(0.0019))]))]),
        record(vec![(
            "layout",
            record(vec![("width", record(vec![("kind", text("auto")), ("weight", number(1.0))]))]),
        )]),
        record(vec![("layout", record(vec![("align", text("baseline"))]))]),
    ] {
        assert!(matches!(admit(&packet(invalid)), Err(AuthoringError::Invalid(_))));
    }
}

#[test]
fn nested_rich_and_emphasis_admission_preserves_order_and_rejects_unknowns() {
    let valid = packet(record(vec![
        (
            "paint",
            record(vec![
                ("emphasis", list(&[text("inverse"), text("dim"), text("bold")])),
                (
                    "gradient",
                    record(vec![(
                        "stops",
                        list(&[
                            stop(0.0, "brand"),
                            stop(0.0, "ANSI256:200"),
                            stop(10_000.0, "#123456"),
                        ]),
                    )]),
                ),
                (
                    "shadow",
                    record(vec![
                        ("offset", record(vec![("x", number(-32_768.0)), ("y", number(32_768.0))])),
                        ("blurRadius", number(32_768.0)),
                        ("spread", number(0.0)),
                        ("color", text("default")),
                    ]),
                ),
            ]),
        ),
        ("interaction", record(vec![("disabled", vec![1]), ("pointerEvents", text("auto"))])),
    ]));
    let mut patch = admit(&valid).expect("rich patch");
    assert_eq!(
        super::super::patch::emphasis(
            patch.paint.as_mut().expect("paint").require(2).expect("emphasis")
        )
        .expect("flags"),
        7
    );
    assert!(
        !super::super::fields::boolean(
            patch.interaction.as_mut().expect("interaction").require(0).expect("disabled"),
            "disabled"
        )
        .expect("boolean")
    );
    for invalid in [
        record(vec![("paint", record(vec![("emphasis", list(&[text("bold"), text("bold")]))]))]),
        record(vec![("paint", record(vec![("gradient", record(vec![("stops", list(&[]))]))]))]),
        record(vec![(
            "paint",
            record(vec![(
                "gradient",
                record(vec![("stops", list(&[stop(5.0, "red"), stop(4.0, "blue")]))]),
            )]),
        )]),
        record(vec![("paint", record(vec![("foreground", text("#1234"))]))]),
        record(vec![("paint", record(vec![("foreground", text("ansi256:256"))]))]),
        record(vec![("interaction", record(vec![("disabled", number(1.0))]))]),
        record(vec![("layout", record(vec![("unrecognized", number(1.0))]))]),
    ] {
        assert!(matches!(admit(&packet(invalid)), Err(AuthoringError::Invalid(_))));
    }
}

pub(super) fn theme_packet(extra: Vec<(&str, Vec<u8>)>) -> Vec<u8> {
    let mut fields = vec![
        ("id", text("theme")),
        ("mode", text("adaptive")),
        ("colorDepth", text("truecolor")),
        ("tokens", record(vec![])),
        ("glyphs", record(vec![])),
    ];
    fields.retain(|(name, _)| !extra.iter().any(|(key, _)| key == name));
    fields.extend(extra);
    root_packet(2, &record(fields))
}

#[test]
fn theme_admission_preserves_source_recipe_and_unicode_alias_bounds() {
    let variant = record(vec![
        ("when", record(vec![("state", record(vec![("hover", vec![1])]))])),
        (
            "style",
            record(vec![(
                "layout",
                record(vec![(
                    "width",
                    record(vec![("kind", text("cells")), ("value", number(7.0))]),
                )]),
            )]),
        ),
    ]);
    let alias_name = "字".repeat(43);
    let alias_token = "字".repeat(86);
    let expansion = vec![alias_token.as_str(); 128].join(" ");
    assert!(expansion.len() > 32768);
    let packet = theme_packet(vec![
        ("recipes", record(vec![("panel", record(vec![("variants", list(&vec![variant; 257]))]))])),
        (
            "utilityAliases",
            record(vec![(&alias_name, text(&expansion)), ("spacing", text("p-1\u{feff}p-2"))]),
        ),
        (
            "branches",
            record(vec![(
                "light",
                record(vec![("tokens", record(vec![("brand", text("white"))]))]),
            )]),
        ),
    ]);
    let source = decode_style_authoring(&packet).expect("theme packet");
    let admitted = super::super::theme::Theme::read(&source).expect("borrowed theme");
    assert_eq!(admitted.mode, "adaptive");
    assert_eq!(admitted.depth, crate::StyleColorDepth::TrueColor);
    assert_eq!(admitted.tokens.len(), 0);
    assert_eq!(admitted.utilities.expect("aliases").len(), 2);
    assert_eq!(admitted.recipes.expect("recipes").len(), 1);
    assert_eq!(admitted.light_tokens.expect("light tokens").len(), 1);
    assert!(admitted.dark_tokens.is_none());
    assert!(admitted.aliases.is_none());
}

#[test]
fn unused_recipe_and_alias_records_are_still_semantically_admitted() {
    let invalid = theme_packet(vec![(
        "recipes",
        record(vec![(
            "unused",
            record(vec![(
                "variants",
                list(&[record(vec![
                    ("when", record(vec![("state", record(vec![("readOnly", vec![2])]))])),
                    ("style", record(vec![])),
                ])]),
            )]),
        )]),
    )]);
    let source = decode_style_authoring(&invalid).expect("structural packet");
    assert!(matches!(
        super::super::theme::Theme::read(&source),
        Err(AuthoringError::Unsupported("state predicate"))
    ));
    let invalid =
        theme_packet(vec![("utilityAliases", record(vec![("bad", text("p-1\u{85}p-2"))]))]);
    let source = decode_style_authoring(&invalid).expect("structural alias packet");
    assert!(matches!(
        super::super::theme::Theme::read(&source),
        Err(AuthoringError::Invalid("utility token"))
    ));
}
