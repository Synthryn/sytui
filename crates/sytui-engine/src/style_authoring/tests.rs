use super::{AuthoringError, patch::Patch};
use sytui_protocol::decode_style_authoring;

fn framed(tag: u8, count: usize, payload: &[u8]) -> Vec<u8> {
    let mut bytes = vec![tag];
    bytes.extend_from_slice(&u32::try_from(payload.len()).expect("fixture bytes").to_le_bytes());
    bytes.extend_from_slice(&u32::try_from(count).expect("fixture count").to_le_bytes());
    bytes.extend_from_slice(payload);
    bytes
}
fn text(value: &str) -> Vec<u8> {
    let mut bytes = vec![4];
    bytes.extend_from_slice(&u32::try_from(value.len()).expect("fixture text").to_le_bytes());
    bytes.extend_from_slice(value.as_bytes());
    bytes
}
fn number(value: f64) -> Vec<u8> {
    let mut bytes = vec![3];
    bytes.extend_from_slice(&value.to_le_bytes());
    bytes
}
fn record(mut values: Vec<(&str, Vec<u8>)>) -> Vec<u8> {
    values.sort_by(|left, right| left.0.encode_utf16().cmp(right.0.encode_utf16()));
    let mut payload = Vec::new();
    for (key, value) in &values {
        payload.extend_from_slice(&text(key)[1..]);
        payload.extend_from_slice(value);
    }
    framed(6, values.len(), &payload)
}
fn list(values: &[Vec<u8>]) -> Vec<u8> {
    framed(5, values.len(), &values.concat())
}
fn root_packet(kind: u8, root: Vec<u8>) -> Vec<u8> {
    let mut bytes = b"SYSA\x00\x00\x01\x00".to_vec();
    bytes.extend_from_slice(&[
        0xda, 0x41, 0xc3, 0x3d, 0x57, 0xcc, 0xf4, 0xa6, 0x11, 0xbd, 0x63, 0x7b, 0x60, 0xe1, 0x36,
        0x6b, 0xe2, 0xd9, 0x3a, 0x45, 0xf8, 0xe0, 0xc1, 0xb1, 0x5c, 0xe0, 0x30, 0xc8, 0x53, 0x43,
        0x02, 0xfa,
    ]);
    bytes.push(kind);
    bytes.extend_from_slice(&root);
    bytes
}
fn packet(patch: Vec<u8>) -> Vec<u8> {
    root_packet(1, record(vec![("style", patch)]))
}
fn admit(bytes: &[u8]) -> Result<Patch<'_>, AuthoringError> {
    let source = decode_style_authoring(bytes)?;
    super::node::Node::read(&source)?.inline.ok_or(AuthoringError::Invalid("missing fixture patch"))
}
fn stop(position: f64, color: &str) -> Vec<u8> {
    record(vec![("position", number(position)), ("color", text(color))])
}

#[test]
fn authored_dimensions_and_opacity_keep_the_existing_numeric_domain() {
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
        super::patch::length(layout.require(1).expect("width")).expect("fraction"),
        crate::LayoutLength::Flex { grow: 1_000_000, shrink: 1 }
    );
    assert_eq!(
        super::patch::length(layout.require(2).expect("height")).expect("percent"),
        crate::LayoutLength::Percent(100_000)
    );
    assert_eq!(
        super::patch::opacity(patch.paint.as_mut().expect("paint").require(13).expect("opacity"))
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
        super::patch::emphasis(patch.paint.as_mut().expect("paint").require(2).expect("emphasis"))
            .expect("flags"),
        7
    );
    assert!(
        !super::fields::boolean(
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

fn theme_packet(extra: Vec<(&str, Vec<u8>)>) -> Vec<u8> {
    let mut fields = vec![
        ("id", text("theme")),
        ("mode", text("adaptive")),
        ("colorDepth", text("truecolor")),
        ("tokens", record(vec![])),
        ("glyphs", record(vec![])),
    ];
    fields.retain(|(name, _)| !extra.iter().any(|(key, _)| key == name));
    fields.extend(extra);
    root_packet(2, record(fields))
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
    let admitted = super::theme::Theme::read(&source).expect("borrowed theme");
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
        super::theme::Theme::read(&source),
        Err(AuthoringError::Unsupported("state predicate"))
    ));
    let invalid =
        theme_packet(vec![("utilityAliases", record(vec![("bad", text("p-1\u{85}p-2"))]))]);
    let source = decode_style_authoring(&invalid).expect("structural alias packet");
    assert!(matches!(
        super::theme::Theme::read(&source),
        Err(AuthoringError::Invalid("utility token"))
    ));
}

#[test]
fn native_family_order_retains_aliases_shorthands_and_additive_cues() {
    use super::ordering::family_key;
    assert_eq!(family_key("fg-red"), family_key("text-red"));
    assert_eq!(family_key("min-width-4"), family_key("min-w-4"));
    assert!(family_key("p-4") < family_key("pt-1"));
    assert!(family_key("p-4") < family_key("bold"));
    assert_eq!(family_key("font-semibold"), family_key("bold"));
    assert!(family_key("font-mono") < family_key("disabled"));
    assert_eq!(family_key("bold"), family_key("underline"));
    assert!(family_key("bold") < family_key("disabled"));
    assert!(family_key("disabled") < family_key("unknown-family"));
    let mut utilities = ["pt-1", "p-4", "p-2"];
    utilities.sort_by_key(|body| family_key(body));
    assert_eq!(utilities, ["p-4", "p-2", "pt-1"]);
}

struct Quota {
    held: usize,
    limit: usize,
}
impl crate::RichStyleBudget for Quota {
    fn reserve(&mut self, bytes: usize) -> crate::EngineResult<()> {
        let next = self
            .held
            .checked_add(bytes)
            .ok_or_else(|| crate::EngineError::invalid_input("quota overflow"))?;
        if next > self.limit {
            return Err(crate::EngineError::invalid_input("quota"));
        }
        self.held = next;
        Ok(())
    }
    fn release_after_drop(&mut self, bytes: usize) -> crate::EngineResult<()> {
        self.held = self
            .held
            .checked_sub(bytes)
            .ok_or_else(|| crate::EngineError::internal("quota underflow"))?;
        Ok(())
    }
}
fn record_view(bytes: &[u8]) -> sytui_protocol::StyleAuthoringRecord<'_> {
    let source = decode_style_authoring(bytes).expect("packet");
    super::fields::record(source.root().next().expect("record").expect("entry").value, "fixture")
        .expect("record value")
}

#[test]
fn recipe_negation_never_promotes_unknown_or_stale_native_evidence() {
    use crate::{
        StyleCacheContext, StyleCapabilityEvidence, StyleCapabilityTier, StyleColorDepth,
        StyleEnvironment, StyleEnvironmentGenerations, StyleLocalStateKey, StyleMotionEvidence,
        StyleMotionPreference, StyleRouteEvidence, StyleRouteKind,
    };
    let conditions_packet = root_packet(
        1,
        record(vec![("conditions", list(&[text("beta"), text("alpha"), text("alpha")]))]),
    );
    let source = decode_style_authoring(&conditions_packet).expect("conditions packet");
    let conditions = super::node::Node::read(&source).expect("node").conditions;
    let bytes = 3 * core::mem::size_of::<&str>();
    let mut refused = Quota { held: 0, limit: bytes - 1 };
    assert!(matches!(
        super::conditions::Conditions::read(conditions.clone(), &mut refused),
        Err(AuthoringError::Resource(_))
    ));
    assert_eq!(refused.held, 0);
    let mut quota = Quota { held: 0, limit: bytes };
    let conditions = super::conditions::Conditions::read(conditions, &mut quota)
        .expect("exact condition budget");
    assert_eq!(quota.held, bytes);
    let predicate = packet(record(vec![
        ("state", record(vec![("focus", vec![1])])),
        (
            "capabilities",
            record(vec![
                ("mouse", vec![1]),
                ("reducedMotion", vec![1]),
                ("colorDepth", text("ansi16")),
            ]),
        ),
        ("conditions", list(&[text("alpha")])),
    ]));
    let evaluate = |context| {
        super::predicate::matches(record_view(&predicate), context, &conditions).expect("predicate")
    };
    assert!(!evaluate(StyleCacheContext::new()));
    let observed = StyleCacheContext::new()
        .with_local_variant_state(StyleLocalStateKey::Focus, false)
        .with_environment(StyleEnvironment::for_generation(
            7,
            StyleCapabilityEvidence::new(StyleCapabilityTier::Cell, 7)
                .with_color_depth(StyleColorDepth::Ansi16)
                .with_mouse(false),
            StyleRouteEvidence::new(StyleRouteKind::Local, 7),
            StyleMotionEvidence::new(StyleMotionPreference::Standard, 7),
        ));
    assert!(evaluate(observed));
    assert!(!evaluate(observed.with_local_variant_state(StyleLocalStateKey::Focus, true)));
    assert!(!evaluate(
        observed.with_environment_generations(StyleEnvironmentGenerations::new(8, 8, 8))
    ));
    drop(conditions);
    crate::RichStyleBudget::release_after_drop(&mut quota, bytes).expect("release conditions");
    assert_eq!(quota.held, 0);
}

#[test]
fn canonical_cascade_admits_only_winner_clones_and_settles_scratch() {
    use crate::{
        RichStyleBudget, StyleCascade, StyleCascadeDeclaration, StyleCascadeInput,
        StyleCascadeLayer, StyleGradient, StyleGradientStop, StylePropertyId, StyleSemanticColor,
        StyleValue,
    };
    let catalog = crate::canonical_style_catalog().expect("catalogue");
    let property = StylePropertyId::new(139).expect("gradient");
    let payload = 2 * core::mem::size_of::<StyleGradientStop>();
    let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
    let mut input = StyleCascadeInput::new();
    for (layer, color) in [(StyleCascadeLayer::ComponentRecipe, 1), (StyleCascadeLayer::Inline, 12)]
    {
        quota.reserve(payload).expect("gradient admission");
        let value = StyleValue::Gradient(Some(
            StyleGradient::try_new(vec![
                StyleGradientStop::try_new(0, StyleSemanticColor::Ansi16(color).into())
                    .expect("first"),
                StyleGradientStop::try_new(10000, StyleSemanticColor::TerminalDefault.into())
                    .expect("last"),
            ])
            .expect("gradient"),
        ));
        input.push_with_budget(layer, property, value, &mut quota).expect("declaration admission");
    }
    let input_bytes = 4 * core::mem::size_of::<StyleCascadeDeclaration>() + 2 * payload;
    assert_eq!(input.owned_storage_bytes(), Some(input_bytes));
    assert_eq!(quota.held, input_bytes);
    quota.limit = input_bytes;
    assert!(StyleCascade::new(catalog).resolve_with_budget(&input, &[], &mut quota).is_err());
    assert_eq!(quota.held, input_bytes);
    quota.limit = 4 * 1024 * 1024;
    let computed = StyleCascade::new(catalog)
        .resolve_with_budget(&input, &[], &mut quota)
        .expect("admitted cascade");
    let initial_bytes: usize = catalog
        .entries()
        .iter()
        .map(|entry| match entry.initial_value() {
            StyleValue::Text(value)
            | StyleValue::Enum(value)
            | StyleValue::SemanticColor(StyleSemanticColor::Token(value)) => value.len(),
            StyleValue::Bytes(value) => value.len(),
            _ => 0,
        })
        .sum();
    let output_bytes = catalog.len()
        * (1024
            + 12 * core::mem::size_of::<(StylePropertyId, crate::style_cascade::StyleCascadeValue)>(
            ))
        + initial_bytes
        + payload;
    assert_eq!(computed.owned_storage_bytes(), Some(output_bytes));
    assert_eq!(quota.held, input_bytes + output_bytes);
    let Some(StyleValue::Gradient(Some(gradient))) = computed.value(property) else {
        panic!("gradient winner");
    };
    assert_eq!(
        gradient.stops()[0].color(),
        &crate::StylePaintColor::Semantic(StyleSemanticColor::Ansi16(12))
    );
    drop(computed);
    quota.release_after_drop(output_bytes).expect("drop winner");
    drop(input);
    quota.release_after_drop(input_bytes).expect("drop source");
    assert_eq!(quota.held, 0);
}

#[test]
fn scalar_names_and_rich_theme_colors_keep_distinct_source_semantics() {
    use super::colors::{Colors, Mode};
    use crate::{RichStyleBudget, StyleColorDepth, StyleSemanticColor, StyleValue};
    let packet = theme_packet(vec![
        (
            "tokens",
            record(vec![
                ("a", text("b")),
                ("b", text("green")),
                ("red", text("blue")),
                ("text", text("dark-text")),
            ]),
        ),
        (
            "tokenAliases",
            record(vec![
                ("alias", text("red")),
                ("hashalias", text("#123456")),
                ("cycleA", text("cycleB")),
                ("cycleB", text("cycleA")),
            ]),
        ),
    ]);
    let source = decode_style_authoring(&packet).expect("theme packet");
    let theme = super::theme::Theme::read(&source).expect("theme");
    let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
    let mut parent = Some(&mut quota as &mut dyn RichStyleBudget);
    let mut scope = crate::rich_style_budget::RichStyleScope::new(&mut parent);
    let mut colors = Colors::new(&theme, false, StyleColorDepth::TrueColor);
    for (name, mode, expected) in [
        ("red", Mode::Scalar, StyleValue::SemanticColor(StyleSemanticColor::Ansi16(4))),
        ("red", Mode::Rich, StyleValue::SemanticColor(StyleSemanticColor::Ansi16(1))),
        ("a", Mode::Scalar, StyleValue::SemanticColor(StyleSemanticColor::Token("b".to_owned()))),
        ("a", Mode::Rich, StyleValue::SemanticColor(StyleSemanticColor::Ansi16(2))),
        (
            "text",
            Mode::Scalar,
            StyleValue::SemanticColor(StyleSemanticColor::Token("dark-text".to_owned())),
        ),
        ("text", Mode::Rich, StyleValue::SemanticColor(StyleSemanticColor::Ansi16(7))),
        ("alias", Mode::Scalar, StyleValue::SemanticColor(StyleSemanticColor::Ansi16(4))),
        ("alias", Mode::Rich, StyleValue::SemanticColor(StyleSemanticColor::Ansi16(4))),
    ] {
        let actual = colors.resolve(name, mode, &mut scope).expect("color");
        assert_eq!(actual, expected);
        let owned = crate::style_value_residency::owned_value_bytes(
            &actual,
            crate::rich_style_budget::RichStyleMeasure::Resident,
        )
        .expect("owned value");
        drop(actual);
        scope.release_after_drop(owned).expect("drop returned color");
    }
    for (name, mode) in [
        ("cycleA", Mode::Scalar),
        ("cycleA", Mode::Rich),
        ("hashalias", Mode::Scalar),
        ("hashalias", Mode::Rich),
        ("unregistered", Mode::Rich),
    ] {
        let before = scope.checkpoint();
        assert!(matches!(colors.resolve(name, mode, &mut scope), Err(AuthoringError::Invalid(_))));
        assert_eq!(scope.checkpoint(), before);
    }
    drop(colors);
    scope.finish(0).expect("drop color caches");
    assert_eq!(quota.held, 0);
    let mut tiny = Quota { held: 0, limit: 1 };
    let mut parent = Some(&mut tiny as &mut dyn RichStyleBudget);
    let mut scope = crate::rich_style_budget::RichStyleScope::new(&mut parent);
    let mut colors = Colors::new(&theme, false, StyleColorDepth::TrueColor);
    assert!(matches!(
        colors.resolve("alias", Mode::Rich, &mut scope),
        Err(AuthoringError::Resource(_))
    ));
    drop(colors);
    scope.finish(0).expect("refusal cleanup");
    assert_eq!(tiny.held, 0);
}

#[test]
fn typed_component_and_inline_patches_share_cascade_and_retained_projection() {
    use crate::{
        RichStyleBudget, StyleCascade, StyleCascadeInput, StyleCascadeLayer, StyleColorDepth,
    };
    let component = record(vec![
        (
            "layout",
            record(vec![
                ("padding", number(3.0)),
                ("paddingLeft", number(8.0)),
                ("overflowX", text("hidden")),
            ]),
        ),
        (
            "paint",
            record(vec![
                ("borderWidth", number(2.0)),
                ("borderLeftWidth", number(5.0)),
                ("emphasis", list(&[text("bold"), text("inverse")])),
                ("foreground", text("red")),
                (
                    "gradient",
                    record(vec![("stops", list(&[stop(0.0, "red"), stop(10000.0, "text")]))]),
                ),
            ]),
        ),
        ("interaction", record(vec![("disabled", vec![2]), ("pointerEvents", text("auto"))])),
    ]);
    let inline = record(vec![
        (
            "layout",
            record(vec![
                ("padding", number(1.0)),
                ("paddingTop", number(4.0)),
                ("overflow", text("scroll")),
            ]),
        ),
        (
            "paint",
            record(vec![
                ("borderTopWidth", number(0.0)),
                ("emphasis", list(&[])),
                ("truncate", vec![2]),
                ("opacity", number(0.5)),
                ("background", text("transparent")),
            ]),
        ),
        ("interaction", record(vec![("disabled", vec![1]), ("focusable", vec![2])])),
    ]);
    let bytes = root_packet(1, record(vec![("componentVariant", component), ("style", inline)]));
    let source = decode_style_authoring(&bytes).expect("source");
    let mut node = super::node::Node::read(&source).expect("node");
    let theme_bytes = theme_packet(vec![(
        "tokens",
        record(vec![("red", text("blue")), ("text", text("dark-text"))]),
    )]);
    let theme_source = decode_style_authoring(&theme_bytes).expect("theme source");
    let theme = super::theme::Theme::read(&theme_source).expect("theme");
    let catalog = crate::canonical_style_catalog().expect("catalogue");
    let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
    let mut parent = Some(&mut quota as &mut dyn RichStyleBudget);
    let mut scope = crate::rich_style_budget::RichStyleScope::new(&mut parent);
    let mut colors = super::colors::Colors::new(&theme, false, StyleColorDepth::TrueColor);
    let mut component = super::layer::Layer::new(catalog, StyleCascadeLayer::ComponentRecipe);
    super::emit::apply(
        node.component.take().expect("component"),
        &mut component,
        &mut colors,
        &mut scope,
    )
    .expect("component lowering");
    let mut inline = super::layer::Layer::new(catalog, StyleCascadeLayer::Inline);
    super::emit::apply(node.inline.take().expect("inline"), &mut inline, &mut colors, &mut scope)
        .expect("inline lowering");
    let mut input = StyleCascadeInput::new();
    component.append_to(&mut input, &mut scope).expect("component declarations");
    inline.append_to(&mut input, &mut scope).expect("inline declarations");
    let computed =
        StyleCascade::new(catalog).resolve_with_budget(&input, &[], &mut scope).expect("cascade");
    let properties = input
        .declarations()
        .iter()
        .map(crate::StyleCascadeDeclaration::property)
        .collect::<std::collections::BTreeSet<_>>();
    let style = crate::style_ir::StyleIR::try_from_cascade(catalog, &computed).expect("style");
    let retained = style
        .retained_styles(
            catalog,
            |property| computed.value(property),
            properties.iter().copied(),
            StyleColorDepth::TrueColor,
        )
        .expect("retained");
    for (name, expected) in [
        ("padding", 1),
        ("padding-top", 4),
        ("padding-left", 1),
        ("borderWidth", 2),
        ("borderTopWidth", 0),
        ("borderLeftWidth", 5),
        ("opacity", 128),
    ] {
        assert_eq!(
            retained.get(name),
            Some(&sytui_protocol::PropertyValue::Integer(expected)),
            "{name}"
        );
    }
    for (name, expected) in [
        ("overflow", "scroll"),
        ("overflowX", "scroll"),
        ("overflowY", "scroll"),
        ("pointerEvents", "auto"),
        ("emphasis", ""),
        ("foreground", "blue"),
        ("background", "transparent"),
    ] {
        let Some(sytui_protocol::PropertyValue::Text(value)) = retained.get(name) else {
            panic!("missing {name}");
        };
        assert_eq!(value.as_str(), expected, "{name}");
    }
    assert_eq!(retained.get("disabled"), Some(&sytui_protocol::PropertyValue::Bool(false)));
    assert_eq!(retained.get("focusable"), Some(&sytui_protocol::PropertyValue::Bool(true)));
    assert_eq!(
        retained.get("borderWidthsExplicit"),
        Some(&sytui_protocol::PropertyValue::Bool(true))
    );
    let Some(sytui_protocol::PropertyValue::Gradient(Some(gradient))) = retained.get("gradient")
    else {
        panic!("gradient");
    };
    assert_eq!(gradient.stops()[0].color(), sytui_protocol::StylePaintColor::Ansi16(1));
    assert_eq!(gradient.stops()[1].color(), sytui_protocol::StylePaintColor::Ansi16(7));
    drop(retained);
    drop(style);
    drop(computed);
    drop(input);
    drop(colors);
    scope.finish(0).expect("source temporary retirement");
    assert_eq!(quota.held, 0);
}

#[test]
fn all_matching_recipe_variants_compact_before_component_and_inline_layers() {
    use crate::{
        LayoutLength, RichStyleBudget, StyleCacheContext, StyleCascade, StyleCascadeInput,
        StyleCascadeLayer, StyleColorDepth, StyleLocalStateKey, StyleValue,
    };
    let width = |value| record(vec![("kind", text("cells")), ("value", number(value))]);
    let when = record(vec![
        ("state", record(vec![("focus", vec![1])])),
        ("conditions", list(&[text("on")])),
    ]);
    let variant = record(vec![
        ("when", when.clone()),
        (
            "style",
            record(vec![(
                "layout",
                record(vec![("width", width(2.0)), ("paddingTop", number(2.0))]),
            )]),
        ),
    ]);
    let mut variants = vec![variant; 256];
    variants.push(record(vec![
        ("when", when.clone()),
        (
            "style",
            record(vec![(
                "layout",
                record(vec![("width", width(7.0)), ("paddingTop", number(7.0))]),
            )]),
        ),
    ]));
    let compound = record(vec![
        ("when", when),
        (
            "style",
            record(vec![("layout", record(vec![("width", width(9.0)), ("height", width(4.0))]))]),
        ),
    ]);
    let bytes = theme_packet(vec![(
        "recipes",
        record(vec![(
            "panel",
            record(vec![
                ("base", record(vec![("layout", record(vec![("width", width(1.0))]))])),
                ("variants", list(&variants)),
                ("compoundVariants", list(&[compound])),
            ]),
        )]),
    )]);
    let source = decode_style_authoring(&bytes).expect("theme packet");
    let theme = super::theme::Theme::read(&source).expect("recipe theme");
    let catalog = crate::canonical_style_catalog().expect("catalogue");
    let property =
        |name| catalog.get_by_name(crate::STYLE_CORE_NAMESPACE, name).expect("property").id();
    for (observed, component, inline, expected_width, expected_top) in [
        (false, false, false, 1, 0),
        (true, false, false, 9, 7),
        (true, true, false, 11, 11),
        (true, true, true, 13, 11),
    ] {
        let mut fields = vec![("recipe", text("panel")), ("conditions", list(&[text("on")]))];
        if component {
            fields.push((
                "componentVariant",
                record(vec![(
                    "layout",
                    record(vec![("width", width(11.0)), ("paddingTop", number(11.0))]),
                )]),
            ));
        }
        if inline {
            fields.push(("style", record(vec![("layout", record(vec![("width", width(13.0))]))])));
        }
        let node_bytes = root_packet(1, record(fields));
        let node_source = decode_style_authoring(&node_bytes).expect("node source");
        let mut node = super::node::Node::read(&node_source).expect("node");
        let context = if observed {
            StyleCacheContext::new().with_local_variant_state(StyleLocalStateKey::Focus, false)
        } else {
            StyleCacheContext::new()
        };
        let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
        let mut parent = Some(&mut quota as &mut dyn RichStyleBudget);
        let mut scope = crate::rich_style_budget::RichStyleScope::new(&mut parent);
        let conditions = super::conditions::Conditions::read(node.conditions.take(), &mut scope)
            .expect("conditions");
        let mut colors = super::colors::Colors::new(&theme, false, StyleColorDepth::TrueColor);
        let mut recipe = super::layer::Layer::new(catalog, StyleCascadeLayer::ComponentRecipe);
        super::recipe::apply(
            node.recipe,
            &theme,
            context,
            &conditions,
            &mut recipe,
            &mut colors,
            &mut scope,
        )
        .expect("recipe");
        if let Some(component) = node.component {
            super::emit::apply(component, &mut recipe, &mut colors, &mut scope).expect("component");
        }
        let mut input = StyleCascadeInput::new();
        recipe.append_to(&mut input, &mut scope).expect("compact recipe");
        if let Some(inline) = node.inline {
            let mut layer = super::layer::Layer::new(catalog, StyleCascadeLayer::Inline);
            super::emit::apply(inline, &mut layer, &mut colors, &mut scope).expect("inline");
            layer.append_to(&mut input, &mut scope).expect("inline declarations");
        }
        let computed = StyleCascade::new(catalog)
            .resolve_with_budget(&input, &[], &mut scope)
            .expect("cascade");
        assert_eq!(
            computed.value(property("width")),
            Some(&StyleValue::Length(LayoutLength::Fixed(expected_width)))
        );
        assert_eq!(
            computed.value(property("padding-top")),
            Some(&StyleValue::Length(LayoutLength::Fixed(expected_top)))
        );
        if observed {
            assert_eq!(
                computed.value(property("height")),
                Some(&StyleValue::Length(LayoutLength::Fixed(4)))
            );
        }
        drop(computed);
        drop(input);
        drop(colors);
        drop(conditions);
        scope.finish(0).expect("retirement");
        assert_eq!(quota.held, 0);
    }
}

#[test]
fn utility_alias_expansion_preserves_groups_prefixes_and_utf16_names() {
    use crate::RichStyleBudget;
    let unicode = "字".repeat(43);
    let theme_bytes = theme_packet(vec![(
        "utilityAliases",
        record(vec![
            ("wide", text("narrow w-4")),
            ("narrow", text("px-2")),
            (&unicode, text("p-5")),
        ]),
    )]);
    let theme_source = decode_style_authoring(&theme_bytes).expect("theme packet");
    let theme = super::theme::Theme::read(&theme_source).expect("theme");
    let node_bytes = root_packet(
        1,
        record(vec![
            ("classUtilities", text("hover:wide p-1")),
            ("utilities", list(&[text("p-3"), text(&unicode)])),
        ]),
    );
    let node_source = decode_style_authoring(&node_bytes).expect("node packet");
    let node = super::node::Node::read(&node_source).expect("node");
    let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
    let mut parent = Some(&mut quota as &mut dyn RichStyleBudget);
    let mut scope = crate::rich_style_budget::RichStyleScope::new(&mut parent);
    let leaves = super::utility_source::expand(&node, &theme, &mut scope).expect("expanded");
    let expected =
        [("hover:px-2", 0, 0), ("hover:w-4", 0, 1), ("p-1", 0, 2), ("p-3", 1, 3), ("p-5", 1, 4)];
    assert_eq!(
        leaves
            .iter()
            .map(|leaf| (leaf.source.as_str(), leaf.group, leaf.order))
            .collect::<Vec<_>>(),
        expected
    );
    let bytes = 8 * core::mem::size_of::<super::utility_source::Leaf>()
        + expected.iter().map(|(source, _, _)| source.len()).sum::<usize>();
    assert_eq!(scope.checkpoint(), bytes);
    drop(leaves);
    scope.finish(0).expect("retirement");
    assert_eq!(quota.held, 0);
}

#[test]
fn alias_cycles_and_expansion_exhaustion_refund_partial_leaves() {
    use crate::RichStyleBudget;
    let many = vec!["p-1"; 256].join(" ");
    let theme_bytes = theme_packet(vec![(
        "utilityAliases",
        record(vec![("cycleA", text("cycleB")), ("cycleB", text("cycleA")), ("many", text(&many))]),
    )]);
    let source = decode_style_authoring(&theme_bytes).expect("theme packet");
    let theme = super::theme::Theme::read(&source).expect("theme");
    for input in ["p-2 cycleA", "many p-2", "p-2 [unterminated"] {
        let bytes = root_packet(1, record(vec![("classUtilities", text(input))]));
        let source = decode_style_authoring(&bytes).expect("node packet");
        let node = super::node::Node::read(&source).expect("node");
        let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
        let mut parent = Some(&mut quota as &mut dyn RichStyleBudget);
        let mut scope = crate::rich_style_budget::RichStyleScope::new(&mut parent);
        assert!(matches!(
            super::utility_source::expand(&node, &theme, &mut scope),
            Err(AuthoringError::Invalid(_))
        ));
        assert_eq!(scope.checkpoint(), 0);
        scope.finish(0).expect("refusal retirement");
        assert_eq!(quota.held, 0);
    }
}

#[test]
fn admitted_utility_compilation_settles_parser_and_slot_owners() {
    use crate::RichStyleBudget;
    let catalog = crate::canonical_style_catalog().expect("catalogue");
    let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
    let mut parent = Some(&mut quota as &mut dyn RichStyleBudget);
    let mut scope = crate::rich_style_budget::RichStyleScope::new(&mut parent);
    for (source, prefixes) in [("p-2", 0), ("hover:p-2", 5)] {
        let compiled =
            crate::style_value_compiler::compile_single_admitted(catalog, source, &mut scope)
                .expect("compiled");
        let expected = 8 * core::mem::size_of::<crate::CompiledStyleDeclaration>()
            + prefixes * core::mem::size_of::<crate::ByteSpan>();
        assert_eq!(compiled.declarations().len(), 5);
        assert_eq!(scope.checkpoint(), expected);
        drop(compiled);
        scope.release_after_drop(expected).expect("drop compilation");
    }
    let declaration = core::mem::size_of::<crate::CompiledStyleDeclaration>();
    for (source, expected, slots) in [
        ("w-(--gap)", declaration + core::mem::size_of::<crate::StyleValueSlot>() + 20, 1),
        ("[grid-template-columns:minmax(1c,2c)]", declaration + "minmax(1c,2c)".len(), 0),
        ("w-1/3", declaration, 0),
    ] {
        let compiled =
            crate::style_value_compiler::compile_single_admitted(catalog, source, &mut scope)
                .expect("structured compilation");
        assert_eq!(compiled.slots().len(), slots);
        if source == "w-1/3" {
            assert_eq!(
                compiled.declarations()[0].value().static_value(),
                Some(&crate::StyleValue::Length(crate::LayoutLength::Percent(3333)))
            );
        }
        assert_eq!(scope.checkpoint(), expected);
        drop(compiled);
        scope.release_after_drop(expected).expect("drop structured compilation");
    }
    let error = crate::style_value_compiler::compile_single_admitted(
        catalog,
        "hover:[private-unknown:1]",
        &mut scope,
    )
    .expect_err("invalid inactive leaf still refuses");
    assert!(!error.to_string().contains("private-unknown"));
    assert_eq!(scope.checkpoint(), 0);
    scope.finish(0).expect("retirement");
    assert_eq!(quota.held, 0);
    let mut tiny = Quota { held: 0, limit: 1 };
    let mut parent = Some(&mut tiny as &mut dyn RichStyleBudget);
    let mut scope = crate::rich_style_budget::RichStyleScope::new(&mut parent);
    assert!(
        crate::style_value_compiler::compile_single_admitted(catalog, "p-2", &mut scope).is_err()
    );
    assert_eq!(scope.checkpoint(), 0);
    scope.finish(0).expect("refusal retirement");
    assert_eq!(tiny.held, 0);
}

#[test]
fn prepared_utilities_preserve_family_variant_and_group_precedence() {
    use crate::{RichStyleBudget, StyleCacheContext, StyleLocalStateKey};
    let theme_bytes = theme_packet(vec![]);
    let theme_source = decode_style_authoring(&theme_bytes).expect("theme packet");
    let theme = super::theme::Theme::read(&theme_source).expect("theme");
    let bytes = root_packet(
        1,
        record(vec![
            ("classUtilities", text("hover:p-2 p-4 p-1 focus:p-3 pt-9 hover:bold bold")),
            ("utilities", text("p-6")),
        ]),
    );
    let source = decode_style_authoring(&bytes).expect("node packet");
    let node = super::node::Node::read(&source).expect("node");
    let catalog = crate::canonical_style_catalog().expect("catalogue");
    for mouse in [false, true] {
        let context = StyleCacheContext::new()
            .with_local_variant_state(StyleLocalStateKey::Hover, true)
            .with_local_mouse(mouse);
        let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
        let mut parent = Some(&mut quota as &mut dyn RichStyleBudget);
        let mut scope = crate::rich_style_budget::RichStyleScope::new(&mut parent);
        let prepared = super::utility::prepare(&node, &theme, catalog, context, &mut scope)
            .expect("prepared utilities");
        assert_eq!(
            prepared.iter().map(|value| value.source.as_str()).collect::<Vec<_>>(),
            ["p-4", "p-1", "hover:p-2", "focus:p-3", "pt-9", "hover:bold", "bold", "p-6"]
        );
        assert_eq!(prepared[2].active, mouse);
        assert!(!prepared[3].active, "unknown focus is inactive");
        assert_eq!(prepared[5].active, mouse);
        assert!(prepared[7].active);
        drop(prepared);
        scope.finish(0).expect("retirement");
        assert_eq!(quota.held, 0);
    }
}

#[test]
fn responsive_utility_precedence_and_inactive_errors_remain_native() {
    use crate::{LayoutViewport, RichStyleBudget, StyleCacheContext};
    let theme_bytes = theme_packet(vec![]);
    let theme_source = decode_style_authoring(&theme_bytes).expect("theme packet");
    let theme = super::theme::Theme::read(&theme_source).expect("theme");
    let catalog = crate::canonical_style_catalog().expect("catalogue");
    let context =
        StyleCacheContext::new().with_viewport(LayoutViewport { columns: 800, rows: 24 }, 1);
    let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
    let mut parent = Some(&mut quota as &mut dyn RichStyleBudget);
    let mut scope = crate::rich_style_budget::RichStyleScope::new(&mut parent);
    let bytes = root_packet(
        1,
        record(vec![("utilities", text("max-sm:p-2 max-lg:p-4 p-1 sm:p-3 md:p-5"))]),
    );
    let source = decode_style_authoring(&bytes).expect("node packet");
    let node = super::node::Node::read(&source).expect("node");
    let prepared = super::utility::prepare(&node, &theme, catalog, context, &mut scope)
        .expect("responsive utilities");
    assert_eq!(
        prepared.iter().map(|value| (value.source.as_str(), value.active)).collect::<Vec<_>>(),
        [
            ("p-1", true),
            ("max-lg:p-4", true),
            ("max-sm:p-2", false),
            ("sm:p-3", true),
            ("md:p-5", true)
        ]
    );
    let held = scope.checkpoint();
    drop(prepared);
    scope.release_after_drop(held).expect("prepared retirement");
    let bytes = root_packet(1, record(vec![("utilities", text("p-2 hover:[private-unknown:1]"))]));
    let source = decode_style_authoring(&bytes).expect("node packet");
    let node = super::node::Node::read(&source).expect("node");
    let result = super::utility::prepare(&node, &theme, catalog, context, &mut scope);
    let error = match result {
        Err(error) => error,
        Ok(_) => panic!("invalid inactive utility admitted"),
    };
    assert!(!error.to_string().contains("private-unknown"));
    assert_eq!(scope.checkpoint(), 0, "partial compilation owners refunded");
    scope.finish(0).expect("refusal retirement");
    assert_eq!(quota.held, 0);
}

#[test]
fn prepared_unit_thresholds_use_numeric_order_and_native_evidence() {
    use crate::{LayoutViewport, RichStyleBudget, StyleCacheContext};
    let theme_bytes = theme_packet(vec![]);
    let theme_source = decode_style_authoring(&theme_bytes).expect("theme packet");
    let theme = super::theme::Theme::read(&theme_source).expect("theme");
    let catalog = crate::canonical_style_catalog().expect("catalogue");
    let context =
        StyleCacheContext::new().with_viewport(LayoutViewport { columns: 1000, rows: 24 }, 1);
    for utilities in ["min-900px:p-9 min-640px:p-6", "min-640px:p-6 min-900px:p-9"] {
        let bytes = root_packet(1, record(vec![("utilities", text(utilities))]));
        let source = decode_style_authoring(&bytes).expect("node packet");
        let node = super::node::Node::read(&source).expect("node");
        let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
        let mut parent = Some(&mut quota as &mut dyn RichStyleBudget);
        let mut scope = crate::rich_style_budget::RichStyleScope::new(&mut parent);
        let prepared = super::utility::prepare(&node, &theme, catalog, context, &mut scope)
            .expect("unit thresholds");
        assert_eq!(
            prepared.iter().map(|value| (value.source.as_str(), value.active)).collect::<Vec<_>>(),
            [("min-640px:p-6", true), ("min-900px:p-9", true)]
        );
        drop(prepared);
        scope.finish(0).expect("retirement");
        assert_eq!(quota.held, 0);
    }
}

#[test]
fn utility_color_names_preserve_namespace_and_alias_precedence() {
    use super::colors::{Colors, UtilityColor};
    use crate::{PaintColor, RichStyleBudget, StyleColorDepth, StyleSemanticColor, StyleValue};
    let bytes = theme_packet(vec![
        ("tokens", record(vec![("red", text("blue")), ("red-500", text("blue"))])),
        ("tokenAliases", record(vec![("accentAlias", text("pink-500"))])),
    ]);
    let source = decode_style_authoring(&bytes).expect("theme packet");
    let theme = super::theme::Theme::read(&source).expect("theme");
    let mut colors = Colors::new(&theme, false, StyleColorDepth::TrueColor);
    let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
    let mut parent = Some(&mut quota as &mut dyn RichStyleBudget);
    let mut scope = crate::rich_style_budget::RichStyleScope::new(&mut parent);
    let blue = StyleValue::SemanticColor(StyleSemanticColor::Ansi16(4));
    let red500 = StyleValue::Color(PaintColor::rgb(251, 44, 54));
    for (name, kind, expected) in [
        // Terminal slot names bind to their ANSI16 slot in every namespace, as in TypeScript;
        // the declared `red` token only wins where it always did (not for `bg-`).
        ("red", UtilityColor::Background, StyleValue::SemanticColor(StyleSemanticColor::Ansi16(1))),
        ("red", UtilityColor::Foreground, blue.clone()),
        ("red", UtilityColor::Text, blue.clone()),
        ("red", UtilityColor::Border, blue.clone()),
        ("red-500", UtilityColor::Border, blue),
        ("red-500/100", UtilityColor::Background, red500.clone()),
        ("red-500/100", UtilityColor::Text, red500.clone()),
        ("RED-500/1e2", UtilityColor::Text, red500.clone()),
        ("red-500/100", UtilityColor::Border, red500),
        ("accentAlias", UtilityColor::Border, StyleValue::Color(PaintColor::rgb(246, 51, 154))),
        // Gradient stops resolve terminal slots, then the Tailwind palette, to literals.
        ("red", UtilityColor::Gradient, StyleValue::SemanticColor(StyleSemanticColor::Ansi16(1))),
        ("sky-500", UtilityColor::Gradient, StyleValue::Color(PaintColor::rgb(0, 166, 244))),
        ("sky-500/100", UtilityColor::Gradient, StyleValue::Color(PaintColor::rgb(0, 166, 244))),
        ("white", UtilityColor::Gradient, StyleValue::SemanticColor(StyleSemanticColor::Ansi16(7))),
        ("gray", UtilityColor::Gradient, StyleValue::SemanticColor(StyleSemanticColor::Ansi16(8))),
    ] {
        assert_eq!(colors.utility(name, kind, &mut scope).expect("utility color"), expected);
    }
    let transparent = colors
        .utility("transparent", UtilityColor::Background, &mut scope)
        .expect("background transparency intent");
    assert_eq!(
        transparent,
        StyleValue::SemanticColor(StyleSemanticColor::Token("transparent".to_owned()))
    );
    drop(transparent);
    scope.release_after_drop(11).expect("returned intent owner");
    for kind in [UtilityColor::Foreground, UtilityColor::Text, UtilityColor::Background] {
        assert!(matches!(
            colors.validate_utility("accentAlias", kind),
            Err(AuthoringError::Invalid(_))
        ));
    }
    drop(colors);
    scope.finish(0).expect("retirement");
    assert_eq!(quota.held, 0);
}

#[test]
fn inactive_or_monochrome_utility_colors_still_require_valid_declared_sources() {
    use super::colors::{Colors, UtilityColor};
    use crate::{RichStyleBudget, StyleColorDepth};
    let bytes = theme_packet(vec![(
        "tokenAliases",
        record(vec![
            ("cycleA", text("cycleB")),
            ("cycleB", text("cycleA")),
            ("hashAlias", text("#123456")),
        ]),
    )]);
    let source = decode_style_authoring(&bytes).expect("theme packet");
    let theme = super::theme::Theme::read(&source).expect("theme");
    let mut colors = Colors::new(&theme, false, StyleColorDepth::Monochrome);
    for name in ["missing", "cycleA", "hashAlias"] {
        assert!(matches!(
            colors.validate_utility(name, UtilityColor::Text),
            Err(AuthoringError::Invalid(_))
        ));
    }
    for kind in [UtilityColor::Text, UtilityColor::Background, UtilityColor::Border] {
        assert!(matches!(
            colors.validate_utility("red-500/50", kind),
            Err(AuthoringError::Unsupported(_))
        ));
    }
    for kind in [UtilityColor::Text, UtilityColor::Border] {
        assert!(matches!(
            colors.validate_utility("transparent", kind),
            Err(AuthoringError::Unsupported(_))
        ));
    }
    let mut quota = Quota { held: 0, limit: 1 };
    let mut parent = Some(&mut quota as &mut dyn RichStyleBudget);
    let mut scope = crate::rich_style_budget::RichStyleScope::new(&mut parent);
    assert!(matches!(
        colors.utility("missing", UtilityColor::Text, &mut scope),
        Err(AuthoringError::Invalid(_))
    ));
    assert!(colors.utility("transparent", UtilityColor::Background, &mut scope).is_err());
    assert_eq!(scope.checkpoint(), 0, "refused intent has no owner");
    drop(colors);
    scope.finish(0).expect("refusal retirement");
    assert_eq!(quota.held, 0);
}

#[test]
fn utility_execution_transfers_values_into_shared_cascade() {
    use super::{colors::Colors, layer::Layer};
    use crate::{
        LayoutLength, PaintColor, RichStyleBudget, StyleCacheContext, StyleCascade,
        StyleCascadeInput, StyleCascadeLayer, StyleColorDepth, StyleLocalStateKey,
        StyleSemanticColor, StyleValue,
    };
    let theme_bytes = theme_packet(vec![("tokens", record(vec![("red-500", text("blue"))]))]);
    let theme_source = decode_style_authoring(&theme_bytes).expect("theme packet");
    let theme = super::theme::Theme::read(&theme_source).expect("theme");
    let bytes = root_packet(
        1,
        record(vec![
            (
                "classUtilities",
                text(
                    "flex-row p-2 pt-4 w-px bg-red-500 text-red-500 size-3 rounded-full border-x-2 hover:opacity-50",
                ),
            ),
            ("utilities", text("width-7 rounded-none")),
        ]),
    );
    let source = decode_style_authoring(&bytes).expect("node packet");
    let node = super::node::Node::read(&source).expect("node");
    let catalog = crate::canonical_style_catalog().expect("catalogue");
    let property =
        |name| catalog.get_by_name(crate::STYLE_CORE_NAMESPACE, name).expect("property").id();
    let context = StyleCacheContext::new()
        .with_local_variant_state(StyleLocalStateKey::Hover, true)
        .with_local_mouse(true);
    let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
    let mut parent = Some(&mut quota as &mut dyn RichStyleBudget);
    let mut scope = crate::rich_style_budget::RichStyleScope::new(&mut parent);
    let prepared =
        super::utility::prepare(&node, &theme, catalog, context, &mut scope).expect("prepared");
    let mut colors = Colors::new(&theme, false, StyleColorDepth::TrueColor);
    let mut layer = Layer::new(catalog, StyleCascadeLayer::Class);
    super::utility_emit::apply(prepared, catalog, &mut colors, &mut layer, &mut scope)
        .expect("executed");
    let mut input = StyleCascadeInput::new();
    layer.append_to(&mut input, &mut scope).expect("class layer");
    let input_bytes = input.owned_storage_bytes().expect("input owners");
    let color_cache = 1024 + 12 * core::mem::size_of::<(String, StyleValue)>() + 7;
    assert_eq!(
        scope.checkpoint(),
        input_bytes + color_cache,
        "only transferred declarations and one scalar cache entry remain"
    );
    let computed =
        StyleCascade::new(catalog).resolve_with_budget(&input, &[], &mut scope).expect("cascade");
    for (name, value) in [
        ("width", 7),
        ("height", 3),
        ("padding-top", 4),
        ("padding-left", 2),
        ("border-left-width", 2),
        ("border-right-width", 2),
        ("border-top-width", 0),
    ] {
        assert_eq!(
            computed.value(property(name)),
            Some(&StyleValue::Length(LayoutLength::Fixed(value))),
            "{name}"
        );
    }
    assert_eq!(computed.value(property("direction")), Some(&StyleValue::Enum("row".to_owned())));
    assert_eq!(computed.value(property("border-radius")), Some(&StyleValue::Integer(0)));
    assert_eq!(
        computed.value(property("color")),
        Some(&StyleValue::SemanticColor(StyleSemanticColor::Ansi16(4)))
    );
    assert_eq!(
        computed.value(property("background-color")),
        Some(&StyleValue::Color(PaintColor::rgb(251, 44, 54)))
    );
    assert_eq!(
        computed.value(property("opacity")),
        Some(&StyleValue::FixedPoint { raw: 500, scale: 3 })
    );
    let computed_bytes = computed.owned_storage_bytes().expect("computed owners");
    drop(computed);
    scope.release_after_drop(computed_bytes).expect("computed retirement");
    drop(input);
    scope.release_after_drop(input_bytes).expect("input retirement");
    drop(colors);
    scope.release_after_drop(color_cache).expect("cache retirement");
    assert_eq!(scope.checkpoint(), 0);
    scope.finish(0).expect("retirement");
    assert_eq!(quota.held, 0);
}

#[test]
fn axis_padding_utilities_beat_the_shorthand_in_either_class_order() {
    use super::{colors::Colors, layer::Layer};
    use crate::{
        LayoutLength, RichStyleBudget, StyleCacheContext, StyleCascade, StyleCascadeInput,
        StyleCascadeLayer, StyleColorDepth, StyleValue,
    };
    let theme_bytes = theme_packet(vec![]);
    let theme_source = decode_style_authoring(&theme_bytes).expect("theme packet");
    let theme = super::theme::Theme::read(&theme_source).expect("theme");
    let catalog = crate::canonical_style_catalog().expect("catalogue");
    let property =
        |name| catalog.get_by_name(crate::STYLE_CORE_NAMESPACE, name).expect("property").id();
    for classes in ["col p-1 py-0", "py-0 col p-1", "py-0 px-3 p-1"] {
        let bytes = root_packet(1, record(vec![("classUtilities", text(classes))]));
        let source = decode_style_authoring(&bytes).expect("node packet");
        let node = super::node::Node::read(&source).expect("node");
        let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
        let mut parent = Some(&mut quota as &mut dyn RichStyleBudget);
        let mut scope = crate::rich_style_budget::RichStyleScope::new(&mut parent);
        let prepared = super::utility::prepare(
            &node,
            &theme,
            catalog,
            StyleCacheContext::new(),
            &mut scope,
        )
        .expect("prepared");
        let mut colors = Colors::new(&theme, false, StyleColorDepth::TrueColor);
        let mut layer = Layer::new(catalog, StyleCascadeLayer::Class);
        super::utility_emit::apply(prepared, catalog, &mut colors, &mut layer, &mut scope)
            .expect("executed");
        let mut input = StyleCascadeInput::new();
        layer.append_to(&mut input, &mut scope).expect("class layer");
        let computed = StyleCascade::new(catalog)
            .resolve_with_budget(&input, &[], &mut scope)
            .expect("cascade");
        let left = if classes.contains("px-3") { 3 } else { 1 };
        for (name, value) in [
            ("padding-top", 0),
            ("padding-bottom", 0),
            ("padding-left", left),
            ("padding-right", left),
        ] {
            assert_eq!(
                computed.value(property(name)),
                Some(&StyleValue::Length(LayoutLength::Fixed(value))),
                "{classes}: {name}"
            );
        }
    }
}

#[test]
fn utility_execution_refuses_invalid_inactive_values_and_output_quota_exhaustion() {
    use super::{colors::Colors, layer::Layer};
    use crate::{RichStyleBudget, StyleCacheContext, StyleCascadeLayer, StyleColorDepth};
    let theme_bytes = theme_packet(vec![("tokens", record(vec![("brand", text("blue"))]))]);
    let theme_source = decode_style_authoring(&theme_bytes).expect("theme packet");
    let theme = super::theme::Theme::read(&theme_source).expect("theme");
    let catalog = crate::canonical_style_catalog().expect("catalogue");
    for utilities in [
        "p-2 hover:fg-missing",
        "hover:pointer-events-none",
        "hover:w-(--gap)",
        "hover:bg-red-500/50",
        "hover:text-[brand]",
        "p-2",
    ] {
        let bytes = root_packet(1, record(vec![("utilities", text(utilities))]));
        let source = decode_style_authoring(&bytes).expect("node packet");
        let node = super::node::Node::read(&source).expect("node");
        let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
        let mut parent = Some(&mut quota as &mut dyn RichStyleBudget);
        let mut scope = crate::rich_style_budget::RichStyleScope::new(&mut parent);
        let prepared =
            super::utility::prepare(&node, &theme, catalog, StyleCacheContext::new(), &mut scope)
                .expect("syntactic compilation");
        let filler = if utilities == "p-2" {
            let bytes = 4 * 1024 * 1024 - scope.checkpoint();
            scope.reserve(bytes).expect("existing owner reservation");
            vec![0_u8; bytes]
        } else {
            Vec::new()
        };
        let mut layer = Layer::new(catalog, StyleCascadeLayer::Class);
        let mut colors = Colors::new(&theme, false, StyleColorDepth::TrueColor);
        let result =
            super::utility_emit::apply(prepared, catalog, &mut colors, &mut layer, &mut scope);
        if utilities == "p-2" {
            assert!(matches!(result, Err(AuthoringError::Resource(_))));
        } else {
            assert!(
                matches!(result, Err(AuthoringError::Invalid(_) | AuthoringError::Unsupported(_))),
                "{utilities}"
            );
        }
        drop(layer);
        drop(colors);
        let filler_bytes = filler.capacity();
        drop(filler);
        scope.release_after_drop(filler_bytes).expect("existing owner retirement");
        scope.finish(0).expect("aborted assembly retirement");
        assert_eq!(quota.held, 0);
    }
}

#[path = "tests/assembly.rs"]
mod assembly;
mod rich_parity;

#[path = "tests/transition.rs"]
mod transition;
