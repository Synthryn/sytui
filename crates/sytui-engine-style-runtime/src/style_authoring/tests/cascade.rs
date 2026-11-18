use super::*;

#[test]
fn native_family_order_retains_aliases_shorthands_and_additive_cues() {
    use super::super::ordering::family_key;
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

pub(super) struct Quota {
    pub(super) held: usize,
    pub(super) limit: usize,
}
impl crate::RichStyleBudget for Quota {
    fn reserve(&mut self, additional: usize) -> crate::EngineResult<()> {
        let next = self
            .held
            .checked_add(additional)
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
    super::super::fields::record(
        source.root().next().expect("record").expect("entry").value,
        "fixture",
    )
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
        &record(vec![("conditions", list(&[text("beta"), text("alpha"), text("alpha")]))]),
    );
    let source = decode_style_authoring(&conditions_packet).expect("conditions packet");
    let conditions = super::super::node::Node::read(&source).expect("node").conditions;
    let bytes = 3 * core::mem::size_of::<&str>();
    let mut refused = Quota { held: 0, limit: bytes - 1 };
    assert!(matches!(
        super::super::conditions::Conditions::read(conditions.clone(), &mut refused),
        Err(AuthoringError::Resource(_))
    ));
    assert_eq!(refused.held, 0);
    let mut quota = Quota { held: 0, limit: bytes };
    let conditions = super::super::conditions::Conditions::read(conditions, &mut quota)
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
        super::super::predicate::matches(record_view(&predicate), context, &conditions)
            .expect("predicate")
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
    StyleCascade::new(catalog).resolve_with_budget(&input, &[], &mut quota).unwrap_err();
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
        * (1024 + 12 * core::mem::size_of::<(StylePropertyId, crate::StyleCascadeValue)>())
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
    use super::super::colors::{Colors, Mode};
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
    let theme = super::super::theme::Theme::read(&source).expect("theme");
    let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
    let mut parent = Some(&mut quota as &mut dyn RichStyleBudget);
    let mut scope = crate::RichStyleScope::new(&mut parent);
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
        let owned = crate::owned_value_bytes(&actual, crate::RichStyleMeasure::Resident)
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
    let mut scope = crate::RichStyleScope::new(&mut parent);
    let mut colors = Colors::new(&theme, false, StyleColorDepth::TrueColor);
    assert!(matches!(
        colors.resolve("alias", Mode::Rich, &mut scope),
        Err(AuthoringError::Resource(_))
    ));
    drop(colors);
    scope.finish(0).expect("refusal cleanup");
    assert_eq!(tiny.held, 0);
}

/// The component recipe patch of the shared-cascade test.
fn mixed_component_patch() -> Vec<u8> {
    record(vec![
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
    ])
}

/// The inline patch of the shared-cascade test; it overrides part of the component patch.
fn mixed_inline_patch() -> Vec<u8> {
    record(vec![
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
    ])
}

/// The retained values the shared-cascade test expects.
fn assert_mixed_retained(
    retained: &std::collections::BTreeMap<String, sytui_protocol::PropertyValue>,
) {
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
}

#[test]
fn typed_component_and_inline_patches_share_cascade_and_retained_projection() {
    use crate::{
        RichStyleBudget, StyleCascade, StyleCascadeInput, StyleCascadeLayer, StyleColorDepth,
    };
    let component = mixed_component_patch();
    let inline = mixed_inline_patch();
    let bytes = root_packet(1, &record(vec![("componentVariant", component), ("style", inline)]));
    let source = decode_style_authoring(&bytes).expect("source");
    let mut node = super::super::node::Node::read(&source).expect("node");
    let theme_bytes = theme_packet(vec![(
        "tokens",
        record(vec![("red", text("blue")), ("text", text("dark-text"))]),
    )]);
    let theme_source = decode_style_authoring(&theme_bytes).expect("theme source");
    let theme = super::super::theme::Theme::read(&theme_source).expect("theme");
    let catalog = crate::canonical_style_catalog().expect("catalogue");
    let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
    let mut parent = Some(&mut quota as &mut dyn RichStyleBudget);
    let mut scope = crate::RichStyleScope::new(&mut parent);
    let mut colors = super::super::colors::Colors::new(&theme, false, StyleColorDepth::TrueColor);
    let mut component =
        super::super::layer::Layer::new(catalog, StyleCascadeLayer::ComponentRecipe);
    super::super::emit::apply(
        node.component.take().expect("component"),
        &mut component,
        &mut colors,
        &mut scope,
    )
    .expect("component lowering");
    let mut inline = super::super::layer::Layer::new(catalog, StyleCascadeLayer::Inline);
    super::super::emit::apply(
        node.inline.take().expect("inline"),
        &mut inline,
        &mut colors,
        &mut scope,
    )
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
    let style = crate::StyleIR::try_from_cascade(catalog, &computed).expect("style");
    let retained = style
        .retained_styles(
            catalog,
            |property| computed.value(property),
            properties.iter().copied(),
            StyleColorDepth::TrueColor,
        )
        .expect("retained");
    assert_mixed_retained(&retained);
    drop(retained);
    drop(style);
    drop(computed);
    drop(input);
    drop(colors);
    scope.finish(0).expect("source temporary retirement");
    assert_eq!(quota.held, 0);
}

fn cells(value: f64) -> Vec<u8> {
    record(vec![("kind", text("cells")), ("value", number(value))])
}

/// A `panel` recipe with 257 focus variants and a compound variant, all under one condition.
fn panel_recipe_theme() -> Vec<u8> {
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
                record(vec![("width", cells(2.0)), ("paddingTop", number(2.0))]),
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
                record(vec![("width", cells(7.0)), ("paddingTop", number(7.0))]),
            )]),
        ),
    ]));
    let compound = record(vec![
        ("when", when),
        (
            "style",
            record(vec![("layout", record(vec![("width", cells(9.0)), ("height", cells(4.0))]))]),
        ),
    ]);
    theme_packet(vec![(
        "recipes",
        record(vec![(
            "panel",
            record(vec![
                ("base", record(vec![("layout", record(vec![("width", cells(1.0))]))])),
                ("variants", list(&variants)),
                ("compoundVariants", list(&[compound])),
            ]),
        )]),
    )])
}

#[test]
fn all_matching_recipe_variants_compact_before_component_and_inline_layers() {
    use crate::{
        LayoutLength, RichStyleBudget, StyleCacheContext, StyleCascade, StyleCascadeInput,
        StyleCascadeLayer, StyleColorDepth, StyleLocalStateKey, StyleValue,
    };
    let bytes = panel_recipe_theme();
    let source = decode_style_authoring(&bytes).expect("theme packet");
    let theme = super::super::theme::Theme::read(&source).expect("recipe theme");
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
                    record(vec![("width", cells(11.0)), ("paddingTop", number(11.0))]),
                )]),
            ));
        }
        if inline {
            fields.push(("style", record(vec![("layout", record(vec![("width", cells(13.0))]))])));
        }
        let node_bytes = root_packet(1, &record(fields));
        let node_source = decode_style_authoring(&node_bytes).expect("node source");
        let mut node = super::super::node::Node::read(&node_source).expect("node");
        let context = if observed {
            StyleCacheContext::new().with_local_variant_state(StyleLocalStateKey::Focus, false)
        } else {
            StyleCacheContext::new()
        };
        let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
        let mut parent = Some(&mut quota as &mut dyn RichStyleBudget);
        let mut scope = crate::RichStyleScope::new(&mut parent);
        let conditions =
            super::super::conditions::Conditions::read(node.conditions.take(), &mut scope)
                .expect("conditions");
        let mut colors =
            super::super::colors::Colors::new(&theme, false, StyleColorDepth::TrueColor);
        let mut recipe =
            super::super::layer::Layer::new(catalog, StyleCascadeLayer::ComponentRecipe);
        super::super::recipe::apply(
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
            super::super::emit::apply(component, &mut recipe, &mut colors, &mut scope)
                .expect("component");
        }
        let mut input = StyleCascadeInput::new();
        recipe.append_to(&mut input, &mut scope).expect("compact recipe");
        if let Some(inline) = node.inline {
            let mut layer = super::super::layer::Layer::new(catalog, StyleCascadeLayer::Inline);
            super::super::emit::apply(inline, &mut layer, &mut colors, &mut scope).expect("inline");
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
