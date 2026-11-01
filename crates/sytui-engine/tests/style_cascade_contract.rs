#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    CompiledStyleValue, LayoutLength, LayoutSize, LayoutViewport, PixelDimensions,
    ResolvedStyleLength, StyleCascade, StyleCascadeDeclaration, StyleCascadeErrorKind,
    StyleCascadeInput, StyleCascadeLayer, StyleCascadePriority, StyleCascadeProvenance,
    StyleCascadeTypedDeclaration, StyleCascadeTypedInput, StyleClassCascadeCompiler,
    StyleDeclarations, StyleLocalVariantCompiler, StyleLocalVariantContext, StyleResolutionContext,
    StyleResolutionTarget, StyleTheme, StyleThemeResolver, StyleToken, StyleTokenReference,
    StyleValue, StyleValueSource, canonical_style_catalog,
};

fn property(name: &str) -> sytui_engine::StylePropertyId {
    canonical_style_catalog()
        .expect("canonical catalog")
        .get_by_name(sytui_engine::STYLE_CORE_NAMESPACE, name)
        .expect("catalog property")
        .id()
}

fn color(token: &str) -> StyleValue {
    StyleValue::SemanticColor(sytui_engine::StyleSemanticColor::Token(token.to_owned()))
}

#[test]
fn compact_layers_apply_in_order_and_retain_the_winning_provenance() {
    let catalog = canonical_style_catalog().expect("canonical catalog");
    let background = property("background-color");
    let mut input = StyleCascadeInput::new();
    for (layer, value) in [
        (StyleCascadeLayer::Defaults, color("surface")),
        (StyleCascadeLayer::Theme, color("accent")),
        (StyleCascadeLayer::ComponentRecipe, color("raised")),
        (StyleCascadeLayer::Class, color("danger")),
        (StyleCascadeLayer::Class, color("warning")),
        (StyleCascadeLayer::Stylesheet, color("success")),
        (StyleCascadeLayer::Inline, color("focus")),
        (StyleCascadeLayer::State, color("selection")),
        (StyleCascadeLayer::User, color("text")),
    ] {
        input.push(layer, background, value).expect("declaration");
    }

    let result = StyleCascade::new(catalog).resolve(&input).expect("cascade");
    let winner = result.get(background).expect("background winner");
    assert_eq!(winner.value(), &color("text"));
    assert_eq!(
        winner.provenance(),
        StyleCascadeProvenance::new(StyleCascadeLayer::User, 1).expect("provenance")
    );
}

#[test]
fn repeated_class_values_are_last_wins_and_reproducible() {
    let catalog = canonical_style_catalog().expect("canonical catalog");
    let direction = property("direction");
    let mut first = StyleCascadeInput::new();
    first
        .push(StyleCascadeLayer::Class, direction, StyleValue::enum_member("row"))
        .expect("first class");
    first
        .push(StyleCascadeLayer::Class, direction, StyleValue::enum_member("column"))
        .expect("second class");
    let second = first.clone();

    let resolver = StyleCascade::new(catalog);
    let left = resolver.resolve(&first).expect("first cascade");
    let right = resolver.resolve(&second).expect("second cascade");
    assert_eq!(left, right);
    let winner = left.get(direction).expect("direction winner");
    assert_eq!(winner.value(), &StyleValue::enum_member("column"));
    assert_eq!(winner.provenance().layer(), StyleCascadeLayer::Class);
    assert_eq!(winner.provenance().order(), 2);
}

#[test]
fn uniform_border_width_resolves_as_four_physical_candidates() {
    let catalog = canonical_style_catalog().expect("canonical catalog");
    let top = property("border-top-width");
    let right = property("border-right-width");
    let bottom = property("border-bottom-width");
    let left = property("border-left-width");
    let uniform = property("border-width");
    let mut input = StyleCascadeInput::new();
    input
        .push(StyleCascadeLayer::Class, top, StyleValue::Length(LayoutLength::fixed(8)))
        .expect("top");
    input
        .push(StyleCascadeLayer::Class, uniform, StyleValue::Length(LayoutLength::fixed(2)))
        .expect("uniform");

    let result = StyleCascade::new(catalog).resolve(&input).expect("cascade");
    for property in [top, right, bottom, left] {
        assert_eq!(result.value(property), Some(&StyleValue::Length(LayoutLength::fixed(2))));
    }
    assert_eq!(result.provenance(top).expect("top provenance").order(), 2);
    assert_eq!(result.provenance(right).expect("right provenance").order(), 2);
    assert_eq!(result.value(uniform), Some(&StyleValue::Length(LayoutLength::fixed(2))));
}

#[test]
fn border_shorthand_order_uses_source_declarations_at_the_cascade_limit() {
    let catalog = canonical_style_catalog().expect("canonical catalog");
    let top = property("border-top-width");
    let right = property("border-right-width");
    let uniform = property("border-width");
    let mut input = StyleCascadeInput::new();
    for _ in 0..511 {
        input
            .push(StyleCascadeLayer::Class, uniform, StyleValue::Length(LayoutLength::fixed(1)))
            .expect("uniform declaration");
    }
    input
        .push(StyleCascadeLayer::Class, top, StyleValue::Length(LayoutLength::fixed(2)))
        .expect("top declaration");

    let result = StyleCascade::new(catalog).resolve(&input).expect("cascade at source limit");
    assert_eq!(result.value(top), Some(&StyleValue::Length(LayoutLength::fixed(2))));
    assert_eq!(result.value(right), Some(&StyleValue::Length(LayoutLength::fixed(1))));
    assert_eq!(result.provenance(top).expect("top provenance").order(), 512);
    assert_eq!(result.provenance(right).expect("right provenance").order(), 511);

    let mut over = input;
    let error = over
        .push(StyleCascadeLayer::Class, uniform, StyleValue::Length(LayoutLength::fixed(1)))
        .expect_err("source declaration limit");
    assert_eq!(error.kind(), StyleCascadeErrorKind::LimitExceeded);
}

#[test]
fn inactive_candidates_are_validated_but_do_not_change_the_winner() {
    let catalog = canonical_style_catalog().expect("canonical catalog");
    let direction = property("direction");
    let mut input = StyleCascadeInput::new();
    input
        .push(StyleCascadeLayer::Class, direction, StyleValue::enum_member("row"))
        .expect("active class");
    input
        .push_conditional(
            StyleCascadeLayer::State,
            direction,
            StyleValue::enum_member("column"),
            false,
        )
        .expect("inactive class");

    let result = StyleCascade::new(catalog).resolve(&input).expect("cascade");
    let winner = result.get(direction).expect("direction winner");
    assert_eq!(winner.value(), &StyleValue::enum_member("row"));
    assert_eq!(winner.provenance().layer(), StyleCascadeLayer::Class);
}

#[test]
fn state_can_supply_context_values_but_frontends_cannot_override_them() {
    let catalog = canonical_style_catalog().expect("canonical catalog");
    let hover = property("hover");
    let mut state = StyleCascadeInput::new();
    state.push(StyleCascadeLayer::State, hover, StyleValue::Boolean(true)).expect("state value");
    let result = StyleCascade::new(catalog).resolve(&state).expect("cascade");
    assert_eq!(result.get(hover).expect("hover").value(), &StyleValue::Boolean(true));

    let mut user = StyleCascadeInput::new();
    user.push(StyleCascadeLayer::User, hover, StyleValue::Boolean(true)).expect("user value");
    let error = StyleCascade::new(catalog).resolve(&user).expect_err("context-only override");
    assert_eq!(error.kind(), StyleCascadeErrorKind::ContextOnlyProperty);
}

#[test]
fn malformed_and_unknown_declarations_fail_closed() {
    let catalog = canonical_style_catalog().expect("canonical catalog");
    let direction = property("direction");
    let mut malformed = StyleCascadeInput::new();
    malformed
        .push_conditional(
            StyleCascadeLayer::Class,
            direction,
            StyleValue::enum_member("not-a-direction"),
            false,
        )
        .expect("malformed declaration");
    let error =
        StyleCascade::new(catalog).resolve(&malformed).expect_err("malformed inactive declaration");
    assert_eq!(error.kind(), StyleCascadeErrorKind::InvalidValue);

    let unknown = sytui_engine::StylePropertyId::new(10_000).expect("non-zero id");
    let mut input = StyleCascadeInput::new();
    input
        .push(StyleCascadeLayer::User, unknown, StyleValue::Boolean(true))
        .expect("unknown declaration");
    let error = StyleCascade::new(catalog).resolve(&input).expect_err("unknown property");
    assert_eq!(error.kind(), StyleCascadeErrorKind::UnknownProperty);
}

#[test]
fn canonical_defaults_have_compact_default_provenance() {
    let catalog = canonical_style_catalog().expect("canonical catalog");
    let width = property("width");
    let result = StyleCascade::new(catalog).resolve(&StyleCascadeInput::new()).expect("defaults");
    let winner = result.get(width).expect("width default");
    assert_eq!(winner.value(), catalog.get(width).expect("width").initial_value());
    assert_eq!(winner.provenance(), StyleCascadeProvenance::default_value());
}

#[test]
fn theme_value_flows_through_cascade_ir_and_context_snapping() {
    let catalog = canonical_style_catalog().expect("canonical catalog");
    let width = property("width");
    let token = StyleTokenReference::named("panel-width").expect("token");
    let theme = StyleTheme::from_tokens([StyleToken::new(
        "theme",
        "panel-width",
        StyleValue::Length(LayoutLength::Percent(3_500)),
    )
    .expect("theme token")])
    .expect("theme");

    let mut local = StyleDeclarations::new();
    local.set(width, StyleValueSource::token(token));
    let themed = StyleThemeResolver::new(catalog.registry(), &theme).resolve_style(&local, None);
    let themed_width = themed.value(width).expect("resolved theme width").clone();
    assert_eq!(themed_width, StyleValue::Length(LayoutLength::Percent(3_500)));

    let mut input = StyleCascadeInput::new();
    input.push(StyleCascadeLayer::Theme, width, themed_width).expect("theme cascade value");
    let context = StyleResolutionContext::with_sizes(
        LayoutSize { width: 10, height: 4 },
        LayoutViewport { columns: 80, rows: 24 },
    )
    .with_pixel_metrics(PixelDimensions::try_new(8, 16).expect("pixel metrics"));
    let resolver = StyleCascade::new(catalog);

    assert_eq!(
        resolver
            .resolve_lengths(&input, &context, StyleResolutionTarget::Cell)
            .expect("cell resolution"),
        (
            ResolvedStyleLength::Cells(4),
            ResolvedStyleLength::Unresolved(sytui_engine::StyleUnresolved::MissingIntrinsic),
        )
    );
    assert_eq!(
        resolver
            .resolve_lengths(&input, &context, StyleResolutionTarget::Native)
            .expect("native resolution")
            .0,
        ResolvedStyleLength::Pixels(28)
    );
}

fn assert_priority_winner(
    input: &StyleCascadeInput,
    target: sytui_engine::StylePropertyId,
    expected: &StyleValue,
    priority: StyleCascadePriority,
) {
    let catalog = canonical_style_catalog().expect("catalog");
    let resolver = StyleCascade::new(catalog);
    let scalar = resolver.resolve(input).expect("scalar cascade");
    let winner = scalar.get(target).expect("scalar winner");
    assert_eq!(winner.value(), expected);
    assert_eq!(winner.priority(), priority);

    let mut typed = StyleCascadeTypedInput::new();
    for declaration in input.declarations() {
        typed
            .push_declaration(
                StyleCascadeTypedDeclaration::conditional(
                    declaration.layer(),
                    declaration.property(),
                    CompiledStyleValue::Static(declaration.value().clone()),
                    declaration.is_active(),
                )
                .with_priority(declaration.priority()),
            )
            .expect("typed input");
    }
    let typed = resolver.resolve_typed(&typed).expect("typed cascade");
    let typed_winner = typed.get(target).expect("typed winner");
    assert_eq!(typed_winner.value().static_value(), Some(expected));
    assert_eq!(typed_winner.priority(), priority);
    assert_eq!(typed_winner.provenance(), winner.provenance());
}

#[test]
fn importance_precedes_application_layers_and_inline_wins_equal_importance() {
    let background = property("background-color");
    for inline_important in [false, true] {
        let sheet_priority = StyleCascadePriority::new(true, None, [u16::MAX; 3]);
        let inline_priority = StyleCascadePriority::new(inline_important, None, [0; 3]);
        let mut input = StyleCascadeInput::new();
        input
            .push_declaration(
                StyleCascadeDeclaration::new(
                    StyleCascadeLayer::Inline,
                    background,
                    color("accent"),
                )
                .with_priority(inline_priority),
            )
            .expect("inline declaration");
        input
            .push_declaration(
                StyleCascadeDeclaration::new(
                    StyleCascadeLayer::Stylesheet,
                    background,
                    color("danger"),
                )
                .with_priority(sheet_priority),
            )
            .expect("stylesheet declaration");
        let (expected, priority) = if inline_important {
            (color("accent"), inline_priority)
        } else {
            (color("danger"), sheet_priority)
        };
        assert_priority_winner(&input, background, &expected, priority);
    }
}

#[test]
fn selector_specificity_is_lexicographic_and_equal_specificity_is_last_wins() {
    let width = property("width");
    for (first, second, first_wins) in [
        ([1, 0, 0], [0, u16::MAX, u16::MAX], true),
        ([0, 1, 0], [0, 0, u16::MAX], true),
        ([0, 2, 1], [0, 2, 1], false),
    ] {
        let mut input = StyleCascadeInput::new();
        let first_priority = StyleCascadePriority::new(false, None, first);
        let second_priority = StyleCascadePriority::new(false, None, second);
        for (value, priority) in [(1, first_priority), (2, second_priority)] {
            input
                .push_declaration(
                    StyleCascadeDeclaration::new(
                        StyleCascadeLayer::Stylesheet,
                        width,
                        StyleValue::Length(LayoutLength::fixed(value)),
                    )
                    .with_priority(priority),
                )
                .expect("rule");
        }
        let (value, priority) = if first_wins { (1, first_priority) } else { (2, second_priority) };
        assert_priority_winner(
            &input,
            width,
            &StyleValue::Length(LayoutLength::fixed(value)),
            priority,
        );
    }
}

#[test]
fn named_stylesheet_layers_reverse_for_important_rules_before_specificity() {
    let width = property("width");
    for (important, first_layer, second_layer, first_wins) in [
        (false, Some(0), Some(1), false),
        (false, None, Some(1), true),
        (true, Some(0), Some(1), true),
        (true, None, Some(1), false),
    ] {
        let low = [0, 0, 1];
        let high = [1, 0, 0];
        let first =
            StyleCascadePriority::new(important, first_layer, if first_wins { low } else { high });
        let second =
            StyleCascadePriority::new(important, second_layer, if first_wins { high } else { low });
        let mut input = StyleCascadeInput::new();
        for (value, priority) in [(1, first), (2, second)] {
            input
                .push_declaration(
                    StyleCascadeDeclaration::new(
                        StyleCascadeLayer::Stylesheet,
                        width,
                        StyleValue::Length(LayoutLength::fixed(value)),
                    )
                    .with_priority(priority),
                )
                .expect("layer rule");
        }
        let (value, priority) = if first_wins { (1, first) } else { (2, second) };
        assert_priority_winner(
            &input,
            width,
            &StyleValue::Length(LayoutLength::fixed(value)),
            priority,
        );
    }
}

#[test]
fn authored_named_defaults_are_not_hidden_by_the_implicit_catalog_value() {
    let width = property("width");
    let priority = StyleCascadePriority::new(false, Some(0), [0; 3]);
    let expected = StyleValue::Length(LayoutLength::fixed(12));
    let mut input = StyleCascadeInput::new();
    input
        .push_declaration(
            StyleCascadeDeclaration::new(StyleCascadeLayer::Defaults, width, expected.clone())
                .with_priority(priority),
        )
        .expect("authored default");
    assert_priority_winner(&input, width, &expected, priority);
}

#[test]
fn important_border_shorthand_retains_priority_on_every_physical_edge() {
    let priority = StyleCascadePriority::new(true, Some(1), [0, 1, 0]);
    let mut input = StyleCascadeInput::new();
    input
        .push_declaration(
            StyleCascadeDeclaration::new(
                StyleCascadeLayer::Stylesheet,
                property("border-width"),
                StyleValue::Length(LayoutLength::fixed(3)),
            )
            .with_priority(priority),
        )
        .expect("important border");
    input
        .push(
            StyleCascadeLayer::Inline,
            property("border-left-width"),
            StyleValue::Length(LayoutLength::fixed(9)),
        )
        .expect("normal inline edge");
    for name in
        ["border-top-width", "border-right-width", "border-bottom-width", "border-left-width"]
    {
        assert_priority_winner(
            &input,
            property(name),
            &StyleValue::Length(LayoutLength::fixed(3)),
            priority,
        );
    }
}

#[test]
fn class_and_local_variant_compilers_preserve_priority_and_inactive_rules() {
    let catalog = canonical_style_catalog().expect("catalog");
    let background = property("background-color");
    let priority = StyleCascadePriority::new(true, Some(2), [1, 2, 3]);
    let mut input = StyleCascadeInput::new();
    input
        .push_declaration(
            StyleCascadeDeclaration::new(
                StyleCascadeLayer::Stylesheet,
                background,
                color("danger"),
            )
            .with_priority(priority),
        )
        .expect("important stylesheet");
    input.push(StyleCascadeLayer::Inline, background, color("accent")).expect("normal inline");
    input
        .push_declaration(
            StyleCascadeDeclaration::conditional(
                StyleCascadeLayer::User,
                background,
                color("selection"),
                false,
            )
            .with_priority(StyleCascadePriority::new(true, None, [u16::MAX; 3])),
        )
        .expect("inactive important rule");
    assert_priority_winner(&input, background, &color("danger"), priority);
    let class =
        StyleClassCascadeCompiler::new(catalog).compile_source("p-1", &input).expect("classes");
    let local = StyleLocalVariantCompiler::new(catalog)
        .compile_source("p-1", &input, &StyleLocalVariantContext::new())
        .expect("local variants");
    for result in [&class, local.computed()] {
        let winner = result.get(background).expect("background");
        assert_eq!(winner.value().static_value(), Some(&color("danger")));
        assert_eq!(winner.priority(), priority);
        assert_eq!(winner.provenance().layer(), StyleCascadeLayer::Stylesheet);
        assert_eq!(winner.provenance().order(), 1);
    }
}

#[test]
fn retained_parity_properties_cascade_without_losing_their_values() {
    let catalog = canonical_style_catalog().expect("catalog");
    let mut input = StyleCascadeInput::new();
    for (name, first, last) in [
        ("scrollbar-width", StyleValue::Integer(1), StyleValue::Integer(3)),
        ("text-intensity", StyleValue::enum_member("normal"), StyleValue::enum_member("dim")),
        ("text-inverse", StyleValue::enum_member("normal"), StyleValue::enum_member("inverse")),
    ] {
        input.push(StyleCascadeLayer::Class, property(name), first).expect("class");
        input.push(StyleCascadeLayer::Inline, property(name), last.clone()).expect("inline");
        let result = StyleCascade::new(catalog).resolve(&input).expect("cascade");
        assert_eq!(result.value(property(name)), Some(&last));
    }
}

#[test]
fn rich_layer_winners_preserve_payloads_none_and_revealed_component_values() {
    use sytui_engine::{
        PaintColor, PaintPoint, StyleGradient, StyleGradientStop, StyleSemanticColor, StyleShadow,
    };
    let catalog = canonical_style_catalog().expect("catalogue");
    let gradient_id = property("background-gradient");
    let shadow_id = property("box-shadow");
    let gradient = StyleValue::Gradient(Some(
        StyleGradient::try_new(vec![
            StyleGradientStop::try_new(0, StyleSemanticColor::Ansi16(12).into()).expect("palette"),
            StyleGradientStop::try_new(0, PaintColor::rgba(1, 2, 3, 128).into()).expect("alpha"),
            StyleGradientStop::try_new(10000, StyleSemanticColor::TerminalDefault.into())
                .expect("default"),
        ])
        .expect("gradient"),
    ));
    let shadow = StyleValue::Shadow(Some(
        StyleShadow::try_new(PaintPoint::new(-2, 1), 3, 4, StyleSemanticColor::Ansi256(200).into())
            .expect("shadow"),
    ));
    let mut component = StyleCascadeInput::new();
    component
        .push(StyleCascadeLayer::ComponentRecipe, gradient_id, StyleValue::Gradient(None))
        .expect("recipe gradient");
    component
        .push(StyleCascadeLayer::ComponentRecipe, shadow_id, StyleValue::Shadow(None))
        .expect("recipe shadow");
    component
        .push(StyleCascadeLayer::ComponentRecipe, gradient_id, gradient.clone())
        .expect("component gradient");
    component
        .push(StyleCascadeLayer::ComponentRecipe, shadow_id, shadow.clone())
        .expect("component shadow");
    let mut class = component.clone();
    class
        .push(StyleCascadeLayer::Class, gradient_id, StyleValue::Gradient(None))
        .expect("class gradient none");
    class
        .push(StyleCascadeLayer::Class, shadow_id, StyleValue::Shadow(None))
        .expect("class shadow none");
    let mut inline = class.clone();
    inline.push(StyleCascadeLayer::Inline, gradient_id, gradient.clone()).expect("inline gradient");
    inline.push(StyleCascadeLayer::Inline, shadow_id, shadow.clone()).expect("inline shadow");
    for (input, expected_gradient, expected_shadow, layer) in [
        (inline, gradient.clone(), shadow.clone(), StyleCascadeLayer::Inline),
        (class, StyleValue::Gradient(None), StyleValue::Shadow(None), StyleCascadeLayer::Class),
        (component, gradient, shadow, StyleCascadeLayer::ComponentRecipe),
    ] {
        let result = StyleCascade::new(catalog).resolve(&input).expect("cascade");
        assert_eq!(result.value(gradient_id), Some(&expected_gradient));
        assert_eq!(result.value(shadow_id), Some(&expected_shadow));
        assert_eq!(result.provenance(gradient_id).expect("gradient provenance").layer(), layer);
        assert_eq!(result.provenance(shadow_id).expect("shadow provenance").layer(), layer);
    }
}
