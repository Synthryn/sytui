use super::*;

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
    let theme = super::super::theme::Theme::read(&theme_source).expect("theme");
    let node_bytes = root_packet(
        1,
        record(vec![
            ("classUtilities", text("hover:wide p-1")),
            ("utilities", list(&[text("p-3"), text(&unicode)])),
        ]),
    );
    let node_source = decode_style_authoring(&node_bytes).expect("node packet");
    let node = super::super::node::Node::read(&node_source).expect("node");
    let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
    let mut parent = Some(&mut quota as &mut dyn RichStyleBudget);
    let mut scope = crate::RichStyleScope::new(&mut parent);
    let leaves = super::super::utility_source::expand(&node, &theme, &mut scope).expect("expanded");
    let expected =
        [("hover:px-2", 0, 0), ("hover:w-4", 0, 1), ("p-1", 0, 2), ("p-3", 1, 3), ("p-5", 1, 4)];
    assert_eq!(
        leaves
            .iter()
            .map(|leaf| (leaf.source.as_str(), leaf.group, leaf.order))
            .collect::<Vec<_>>(),
        expected
    );
    let bytes = 8 * core::mem::size_of::<super::super::utility_source::Leaf>()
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
    let theme = super::super::theme::Theme::read(&source).expect("theme");
    for input in ["p-2 cycleA", "many p-2", "p-2 [unterminated"] {
        let bytes = root_packet(1, record(vec![("classUtilities", text(input))]));
        let source = decode_style_authoring(&bytes).expect("node packet");
        let node = super::super::node::Node::read(&source).expect("node");
        let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
        let mut parent = Some(&mut quota as &mut dyn RichStyleBudget);
        let mut scope = crate::RichStyleScope::new(&mut parent);
        assert!(matches!(
            super::super::utility_source::expand(&node, &theme, &mut scope),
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
    let mut scope = crate::RichStyleScope::new(&mut parent);
    for (source, prefixes) in [("p-2", 0), ("hover:p-2", 5)] {
        let compiled =
            crate::compile_single_admitted(catalog, source, &mut scope).expect("compiled");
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
        let compiled = crate::compile_single_admitted(catalog, source, &mut scope)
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
    let error = crate::compile_single_admitted(catalog, "hover:[private-unknown:1]", &mut scope)
        .expect_err("invalid inactive leaf still refuses");
    assert!(!error.to_string().contains("private-unknown"));
    assert_eq!(scope.checkpoint(), 0);
    scope.finish(0).expect("retirement");
    assert_eq!(quota.held, 0);
    let mut tiny = Quota { held: 0, limit: 1 };
    let mut parent = Some(&mut tiny as &mut dyn RichStyleBudget);
    let mut scope = crate::RichStyleScope::new(&mut parent);
    assert!(crate::compile_single_admitted(catalog, "p-2", &mut scope).is_err());
    assert_eq!(scope.checkpoint(), 0);
    scope.finish(0).expect("refusal retirement");
    assert_eq!(tiny.held, 0);
}

#[test]
fn prepared_utilities_preserve_family_variant_and_group_precedence() {
    use crate::{RichStyleBudget, StyleCacheContext, StyleLocalStateKey};
    let theme_bytes = theme_packet(vec![]);
    let theme_source = decode_style_authoring(&theme_bytes).expect("theme packet");
    let theme = super::super::theme::Theme::read(&theme_source).expect("theme");
    let bytes = root_packet(
        1,
        record(vec![
            ("classUtilities", text("hover:p-2 p-4 p-1 focus:p-3 pt-9 hover:bold bold")),
            ("utilities", text("p-6")),
        ]),
    );
    let source = decode_style_authoring(&bytes).expect("node packet");
    let node = super::super::node::Node::read(&source).expect("node");
    let catalog = crate::canonical_style_catalog().expect("catalogue");
    for mouse in [false, true] {
        let context = StyleCacheContext::new()
            .with_local_variant_state(StyleLocalStateKey::Hover, true)
            .with_local_mouse(mouse);
        let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
        let mut parent = Some(&mut quota as &mut dyn RichStyleBudget);
        let mut scope = crate::RichStyleScope::new(&mut parent);
        let prepared = super::super::utility::prepare(&node, &theme, catalog, context, &mut scope)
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
    let theme = super::super::theme::Theme::read(&theme_source).expect("theme");
    let catalog = crate::canonical_style_catalog().expect("catalogue");
    let context =
        StyleCacheContext::new().with_viewport(LayoutViewport { columns: 800, rows: 24 }, 1);
    let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
    let mut parent = Some(&mut quota as &mut dyn RichStyleBudget);
    let mut scope = crate::RichStyleScope::new(&mut parent);
    let bytes = root_packet(
        1,
        record(vec![("utilities", text("max-sm:p-2 max-lg:p-4 p-1 sm:p-3 md:p-5"))]),
    );
    let source = decode_style_authoring(&bytes).expect("node packet");
    let node = super::super::node::Node::read(&source).expect("node");
    let prepared = super::super::utility::prepare(&node, &theme, catalog, context, &mut scope)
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
    let node = super::super::node::Node::read(&source).expect("node");
    let result = super::super::utility::prepare(&node, &theme, catalog, context, &mut scope);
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
    let theme = super::super::theme::Theme::read(&theme_source).expect("theme");
    let catalog = crate::canonical_style_catalog().expect("catalogue");
    let context =
        StyleCacheContext::new().with_viewport(LayoutViewport { columns: 1000, rows: 24 }, 1);
    for utilities in ["min-900px:p-9 min-640px:p-6", "min-640px:p-6 min-900px:p-9"] {
        let bytes = root_packet(1, record(vec![("utilities", text(utilities))]));
        let source = decode_style_authoring(&bytes).expect("node packet");
        let node = super::super::node::Node::read(&source).expect("node");
        let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
        let mut parent = Some(&mut quota as &mut dyn RichStyleBudget);
        let mut scope = crate::RichStyleScope::new(&mut parent);
        let prepared = super::super::utility::prepare(&node, &theme, catalog, context, &mut scope)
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
    use super::super::colors::{Colors, UtilityColor};
    use crate::{PaintColor, RichStyleBudget, StyleColorDepth, StyleSemanticColor, StyleValue};
    let bytes = theme_packet(vec![
        ("tokens", record(vec![("red", text("blue")), ("red-500", text("blue"))])),
        ("tokenAliases", record(vec![("accentAlias", text("pink-500"))])),
    ]);
    let source = decode_style_authoring(&bytes).expect("theme packet");
    let theme = super::super::theme::Theme::read(&source).expect("theme");
    let mut colors = Colors::new(&theme, false, StyleColorDepth::TrueColor);
    let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
    let mut parent = Some(&mut quota as &mut dyn RichStyleBudget);
    let mut scope = crate::RichStyleScope::new(&mut parent);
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
    use super::super::colors::{Colors, UtilityColor};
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
    let theme = super::super::theme::Theme::read(&source).expect("theme");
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
    let mut scope = crate::RichStyleScope::new(&mut parent);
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
    use super::super::{colors::Colors, layer::Layer};
    use crate::{
        LayoutLength, PaintColor, RichStyleBudget, StyleCacheContext, StyleCascade,
        StyleCascadeInput, StyleCascadeLayer, StyleColorDepth, StyleLocalStateKey,
        StyleSemanticColor, StyleValue,
    };
    let theme_bytes = theme_packet(vec![("tokens", record(vec![("red-500", text("blue"))]))]);
    let theme_source = decode_style_authoring(&theme_bytes).expect("theme packet");
    let theme = super::super::theme::Theme::read(&theme_source).expect("theme");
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
    let node = super::super::node::Node::read(&source).expect("node");
    let catalog = crate::canonical_style_catalog().expect("catalogue");
    let property =
        |name| catalog.get_by_name(crate::STYLE_CORE_NAMESPACE, name).expect("property").id();
    let context = StyleCacheContext::new()
        .with_local_variant_state(StyleLocalStateKey::Hover, true)
        .with_local_mouse(true);
    let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
    let mut parent = Some(&mut quota as &mut dyn RichStyleBudget);
    let mut scope = crate::RichStyleScope::new(&mut parent);
    let prepared = super::super::utility::prepare(&node, &theme, catalog, context, &mut scope)
        .expect("prepared");
    let mut colors = Colors::new(&theme, false, StyleColorDepth::TrueColor);
    let mut layer = Layer::new(catalog, StyleCascadeLayer::Class);
    super::super::utility_emit::apply(prepared, catalog, &mut colors, &mut layer, &mut scope)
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
    use super::super::{colors::Colors, layer::Layer};
    use crate::{
        LayoutLength, RichStyleBudget, StyleCacheContext, StyleCascade, StyleCascadeInput,
        StyleCascadeLayer, StyleColorDepth, StyleValue,
    };
    let theme_bytes = theme_packet(vec![]);
    let theme_source = decode_style_authoring(&theme_bytes).expect("theme packet");
    let theme = super::super::theme::Theme::read(&theme_source).expect("theme");
    let catalog = crate::canonical_style_catalog().expect("catalogue");
    let property =
        |name| catalog.get_by_name(crate::STYLE_CORE_NAMESPACE, name).expect("property").id();
    for classes in ["col p-1 py-0", "py-0 col p-1", "py-0 px-3 p-1"] {
        let bytes = root_packet(1, record(vec![("classUtilities", text(classes))]));
        let source = decode_style_authoring(&bytes).expect("node packet");
        let node = super::super::node::Node::read(&source).expect("node");
        let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
        let mut parent = Some(&mut quota as &mut dyn RichStyleBudget);
        let mut scope = crate::RichStyleScope::new(&mut parent);
        let prepared = super::super::utility::prepare(
            &node,
            &theme,
            catalog,
            StyleCacheContext::new(),
            &mut scope,
        )
        .expect("prepared");
        let mut colors = Colors::new(&theme, false, StyleColorDepth::TrueColor);
        let mut layer = Layer::new(catalog, StyleCascadeLayer::Class);
        super::super::utility_emit::apply(prepared, catalog, &mut colors, &mut layer, &mut scope)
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
fn pointer_events_utilities_reach_the_cascade() {
    use super::super::{colors::Colors, layer::Layer};
    use crate::{
        RichStyleBudget, StyleCacheContext, StyleCascade, StyleCascadeInput, StyleCascadeLayer,
        StyleColorDepth,
    };
    let theme_bytes = theme_packet(vec![]);
    let theme_source = decode_style_authoring(&theme_bytes).expect("theme packet");
    let theme = super::super::theme::Theme::read(&theme_source).expect("theme");
    let catalog = crate::canonical_style_catalog().expect("catalogue");
    let id =
        catalog.get_by_name(crate::STYLE_CORE_NAMESPACE, "pointer-events").expect("property").id();
    let mut resolved = Vec::new();
    for classes in
        ["pointer-events-none", "pointer-events-auto", "pointer-events-none pointer-events-auto"]
    {
        let bytes = root_packet(1, record(vec![("classUtilities", text(classes))]));
        let source = decode_style_authoring(&bytes).expect("node packet");
        let node = super::super::node::Node::read(&source).expect("node");
        let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
        let mut parent = Some(&mut quota as &mut dyn RichStyleBudget);
        let mut scope = crate::RichStyleScope::new(&mut parent);
        let prepared = super::super::utility::prepare(
            &node,
            &theme,
            catalog,
            StyleCacheContext::new(),
            &mut scope,
        )
        .expect("prepared");
        let mut colors = Colors::new(&theme, false, StyleColorDepth::TrueColor);
        let mut layer = Layer::new(catalog, StyleCascadeLayer::Class);
        super::super::utility_emit::apply(prepared, catalog, &mut colors, &mut layer, &mut scope)
            .expect("executed");
        let mut input = StyleCascadeInput::new();
        layer.append_to(&mut input, &mut scope).expect("class layer");
        let computed = StyleCascade::new(catalog)
            .resolve_with_budget(&input, &[], &mut scope)
            .expect("cascade");
        resolved.push(format!("{:?}", computed.value(id).expect(classes)));
    }
    assert_ne!(resolved[0], resolved[1]);
    assert_eq!(resolved[1], resolved[2]);
}

#[test]
fn utility_execution_refuses_invalid_inactive_values_and_output_quota_exhaustion() {
    use super::super::{colors::Colors, layer::Layer};
    use crate::{RichStyleBudget, StyleCacheContext, StyleCascadeLayer, StyleColorDepth};
    let theme_bytes = theme_packet(vec![("tokens", record(vec![("brand", text("blue"))]))]);
    let theme_source = decode_style_authoring(&theme_bytes).expect("theme packet");
    let theme = super::super::theme::Theme::read(&theme_source).expect("theme");
    let catalog = crate::canonical_style_catalog().expect("catalogue");
    for utilities in [
        "p-2 hover:fg-missing",
        "hover:w-(--gap)",
        "hover:bg-red-500/50",
        "hover:text-[brand]",
        "p-2",
    ] {
        let bytes = root_packet(1, record(vec![("utilities", text(utilities))]));
        let source = decode_style_authoring(&bytes).expect("node packet");
        let node = super::super::node::Node::read(&source).expect("node");
        let mut quota = Quota { held: 0, limit: 4 * 1024 * 1024 };
        let mut parent = Some(&mut quota as &mut dyn RichStyleBudget);
        let mut scope = crate::RichStyleScope::new(&mut parent);
        let prepared = super::super::utility::prepare(
            &node,
            &theme,
            catalog,
            StyleCacheContext::new(),
            &mut scope,
        )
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
        let result = super::super::utility_emit::apply(
            prepared,
            catalog,
            &mut colors,
            &mut layer,
            &mut scope,
        );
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
