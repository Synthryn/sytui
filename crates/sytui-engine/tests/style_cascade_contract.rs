#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    LayoutLength, LayoutSize, LayoutViewport, PixelDimensions, ResolvedStyleLength, StyleCascade,
    StyleCascadeErrorKind, StyleCascadeInput, StyleCascadeLayer, StyleCascadeProvenance,
    StyleDeclarations, StyleResolutionContext, StyleResolutionTarget, StyleTheme,
    StyleThemeResolver, StyleToken, StyleTokenReference, StyleValue, StyleValueSource,
    canonical_style_catalog,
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
    assert_eq!(
        result.value(uniform),
        Some(catalog.get(uniform).expect("uniform entry").initial_value())
    );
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
