#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    LayoutLength, PaintColor, StylePropertyId, StyleTheme, StyleThemeDiagnosticCode, StyleToken,
    StyleTokenValue, StyleValue, StyleValueSlotExpression, canonical_style_catalog,
    compile_style_program_source,
};

fn catalog() -> &'static sytui_engine::StyleCatalog {
    canonical_style_catalog().expect("canonical catalog")
}

fn property(name: &str) -> StylePropertyId {
    catalog().get_by_name(sytui_engine::STYLE_CORE_NAMESPACE, name).expect("catalog property").id()
}

fn token(name: &str) -> sytui_engine::StyleTokenReference {
    sytui_engine::StyleTokenReference::named(name).expect("token reference")
}

#[test]
fn theme_values_resolve_without_discarding_typed_slots() {
    let theme = StyleTheme::from_tokens([
        StyleToken::named("panel-width", StyleValue::Length(LayoutLength::Fixed(8)))
            .expect("width token"),
        StyleToken::named("--accent", StyleValue::Color(PaintColor::rgb(1, 2, 3)))
            .expect("accent token"),
    ])
    .expect("theme");

    let program =
        compile_style_program_source(catalog(), &theme, "w-[theme(panel-width)] bg-(--accent)")
            .expect("program");

    assert_eq!(program.value(property("width")), Some(&StyleValue::Length(LayoutLength::Fixed(8))));
    assert_eq!(
        program.value(property("background-color")),
        Some(&StyleValue::Color(PaintColor::rgb(1, 2, 3)))
    );
    assert!(program.dependencies().contains(&token("panel-width")));
    assert!(program.dependencies().contains(&token("--accent")));
    assert_eq!(program.slots().len(), 2);
    assert!(
        program
            .slots()
            .iter()
            .all(|slot| matches!(slot.expression(), StyleValueSlotExpression::Variable(_)))
    );
    assert_eq!(program.theme_generation(), theme.generation());
}

#[test]
fn unrelated_theme_changes_do_not_stale_a_program() {
    let mut theme = StyleTheme::from_tokens([
        StyleToken::named("panel", StyleValue::Length(LayoutLength::Fixed(4))).expect("panel"),
        StyleToken::named("other", StyleValue::Length(LayoutLength::Fixed(6))).expect("other"),
    ])
    .expect("theme");
    let panel = compile_style_program_source(catalog(), &theme, "w-[theme(panel)]").expect("panel");
    let other = compile_style_program_source(catalog(), &theme, "w-[theme(other)]").expect("other");

    theme
        .set_named_token("panel", StyleValue::Length(LayoutLength::Fixed(8)))
        .expect("panel update");
    assert!(panel.is_stale(&theme));
    assert!(!other.is_stale(&theme));
}

#[test]
fn fallback_dependencies_include_a_themed_initial_value() {
    let mut theme = StyleTheme::from_tokens([StyleToken::named(
        "canvas",
        StyleValue::Color(PaintColor::rgb(1, 1, 1)),
    )
    .expect("canvas")])
    .expect("theme");
    let program =
        compile_style_program_source(catalog(), &theme, "bg-(--missing)").expect("program");

    assert!(program.dependencies().contains(&token("--missing")));
    assert!(program.dependencies().contains(&token("canvas")));
    assert_eq!(program.dependencies(), program.computed().dependencies());
    theme
        .set_named_token("canvas", StyleValue::Color(PaintColor::rgb(2, 2, 2)))
        .expect("canvas update");
    assert!(program.is_stale(&theme));
}

#[test]
fn overridden_variable_slots_do_not_remain_final_dependencies() {
    let mut theme = StyleTheme::from_tokens([
        StyleToken::named("--a", StyleValue::Color(PaintColor::rgb(1, 2, 3))).expect("a"),
        StyleToken::named("--b", StyleValue::Color(PaintColor::rgb(4, 5, 6))).expect("b"),
    ])
    .expect("theme");
    let program =
        compile_style_program_source(catalog(), &theme, "bg-(--a) bg-(--b)").expect("program");

    assert!(!program.dependencies().contains(&token("--a")));
    assert!(program.dependencies().contains(&token("--b")));
    assert_eq!(program.dependencies(), program.computed().dependencies());
    let background_dependencies =
        program.property_dependencies(property("background-color")).expect("background deps");
    assert!(!background_dependencies.contains(&token("--a")));
    assert!(background_dependencies.contains(&token("--b")));
    theme.set_named_token("--a", StyleValue::Color(PaintColor::rgb(7, 8, 9))).expect("a update");
    assert!(!program.is_stale(&theme));
}

#[test]
fn unresolved_and_cyclic_variables_use_catalog_fallbacks() {
    let theme = StyleTheme::from_tokens([
        StyleToken::named("--first", StyleTokenValue::reference(token("--second"))).expect("first"),
        StyleToken::named("--second", StyleTokenValue::reference(token("--first")))
            .expect("second"),
    ])
    .expect("theme");

    let cycle = compile_style_program_source(catalog(), &theme, "bg-(--first)").expect("cycle");
    assert_eq!(
        cycle.value(property("background-color")),
        Some(&StyleValue::SemanticColor(sytui_engine::StyleSemanticColor::Token(
            "canvas".to_owned(),
        )))
    );
    assert_eq!(
        cycle.diagnostics().first().expect("cycle diagnostic").code(),
        StyleThemeDiagnosticCode::Cycle
    );
    assert!(cycle.dependencies().contains(&token("--first")));
    assert!(cycle.dependencies().contains(&token("--second")));

    let missing = compile_style_program_source(catalog(), &StyleTheme::new(), "bg-(--missing)")
        .expect("missing");
    assert_eq!(
        missing.diagnostics().first().expect("missing diagnostic").code(),
        StyleThemeDiagnosticCode::Unresolved
    );
    assert_eq!(
        missing.value(property("background-color")),
        Some(&StyleValue::SemanticColor(sytui_engine::StyleSemanticColor::Token(
            "canvas".to_owned(),
        )))
    );
}

#[test]
fn equal_inputs_produce_equal_frontend_neutral_programs() {
    let theme = StyleTheme::from_tokens([StyleToken::named(
        "panel",
        StyleValue::Length(LayoutLength::Fixed(4)),
    )
    .expect("panel")])
    .expect("theme");
    let left =
        compile_style_program_source(catalog(), &theme, "w-[theme(panel)] p-2").expect("left");
    let right =
        compile_style_program_source(catalog(), &theme, "w-[theme(panel)] p-2").expect("right");
    assert_eq!(left, right);
}
