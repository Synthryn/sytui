#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    CURRENT_STYLE_REGISTRY_REVISION, LayoutLength, PaintColor, StyleDeclarations,
    StyleFallbackCategory, StyleInheritance, StylePropertyId, StyleRegistry, StyleRegistryEntry,
    StyleSemanticColor, StyleTheme, StyleThemeDiagnosticCode, StyleThemeResolver, StyleToken,
    StyleTokenReference, StyleTokenValue, StyleValue, StyleValueOrigin, StyleValueSource,
    StyleValueType, resolve_style,
};

fn id(value: u32) -> StylePropertyId {
    StylePropertyId::new(value).expect("valid property id")
}

fn registry() -> StyleRegistry {
    StyleRegistry::new(
        CURRENT_STYLE_REGISTRY_REVISION,
        [
            StyleRegistryEntry::new(
                id(1),
                "sytui.core",
                "color",
                StyleValueType::SemanticColor,
                StyleValue::SemanticColor(StyleSemanticColor::TerminalDefault),
                StyleInheritance::Inherited,
                StyleFallbackCategory::Cell,
            )
            .expect("color metadata"),
            StyleRegistryEntry::new(
                id(2),
                "sytui.core",
                "width",
                StyleValueType::length(),
                StyleValue::Length(LayoutLength::Auto),
                StyleInheritance::NotInherited,
                StyleFallbackCategory::Cell,
            )
            .expect("width metadata"),
        ],
        [],
    )
    .expect("valid registry")
}

fn token(name: &str) -> StyleTokenReference {
    StyleTokenReference::named(name).expect("valid token")
}

#[test]
fn late_bound_tokens_resolve_with_stable_dependencies() {
    let registry = registry();
    let theme = StyleTheme::from_tokens([
        StyleToken::named("surface", StyleValue::Color(PaintColor::rgb(1, 2, 3)))
            .expect("surface token"),
        StyleToken::named("panel", StyleTokenValue::reference(token("surface")))
            .expect("panel token"),
    ])
    .expect("theme");
    let result = StyleThemeResolver::new(&registry, &theme).resolve_token(&token("panel"));

    assert_eq!(result.value(), Some(&StyleValue::Color(PaintColor::rgb(1, 2, 3))));
    assert_eq!(result.diagnostics(), []);
    assert_eq!(result.token_chain(), &[token("panel"), token("surface")]);
    assert!(result.dependencies().contains(&token("panel")));
    assert!(result.dependencies().contains(&token("surface")));
}

#[test]
fn inherited_values_yield_to_valid_local_overrides() {
    let registry = registry();
    let theme = StyleTheme::from_tokens([StyleToken::named(
        "accent",
        StyleValue::Color(PaintColor::rgb(10, 20, 30)),
    )
    .expect("accent token")])
    .expect("theme");
    let mut parent_declarations = StyleDeclarations::new();
    parent_declarations.set(id(1), StyleValueSource::token(token("accent")));
    let parent = resolve_style(&registry, &theme, &parent_declarations, None);
    assert_eq!(parent.get(id(1)), Some(&StyleValue::Color(PaintColor::rgb(10, 20, 30))));
    assert_eq!(
        parent.provenance(id(1)).expect("parent provenance").origin(),
        StyleValueOrigin::ThemeToken
    );

    let child = resolve_style(&registry, &theme, &StyleDeclarations::new(), Some(&parent));
    assert_eq!(child.get(id(1)), parent.get(id(1)));
    let inherited_provenance = child.provenance(id(1)).expect("inherited provenance");
    assert_eq!(inherited_provenance.origin(), StyleValueOrigin::Inherited);
    assert_eq!(inherited_provenance.source(), StyleValueOrigin::ThemeToken);
    assert_eq!(inherited_provenance.token_chain(), &[token("accent")]);

    let mut local = StyleDeclarations::new();
    local.set(id(1), StyleValue::Color(PaintColor::rgb(40, 50, 60)));
    let overridden = resolve_style(&registry, &theme, &local, Some(&parent));
    assert_eq!(overridden.get(id(1)), Some(&StyleValue::Color(PaintColor::rgb(40, 50, 60))));
    assert_eq!(
        overridden.provenance(id(1)).expect("local provenance").origin(),
        StyleValueOrigin::Local
    );
}

#[test]
fn cycles_and_missing_tokens_use_initial_fallbacks_and_stable_diagnostics() {
    let registry = registry();
    let theme = StyleTheme::from_tokens([
        StyleToken::named("first", StyleTokenValue::reference(token("second")))
            .expect("first token"),
        StyleToken::named("second", StyleTokenValue::reference(token("first")))
            .expect("second token"),
    ])
    .expect("theme");
    let mut cycle_local = StyleDeclarations::new();
    cycle_local.set(id(1), StyleValueSource::token(token("first")));
    let cycle = resolve_style(&registry, &theme, &cycle_local, None);
    let cycle_diagnostic = cycle.diagnostics().first().expect("cycle diagnostic");
    assert_eq!(cycle_diagnostic.code(), StyleThemeDiagnosticCode::Cycle);
    assert_eq!(
        cycle.get(id(1)),
        Some(&StyleValue::SemanticColor(StyleSemanticColor::TerminalDefault))
    );
    assert!(cycle.provenance(id(1)).expect("cycle fallback").is_fallback());
    assert_eq!(
        cycle_diagnostic.message(),
        "SYTUI_THEME_CYCLE: reference cycle (theme:first -> theme:second -> theme:first)"
    );

    let mut missing_local = StyleDeclarations::new();
    missing_local.set(id(1), StyleValueSource::token(token("missing")));
    let missing = resolve_style(&registry, &theme, &missing_local, None);
    let missing_diagnostic = missing.diagnostics().first().expect("missing diagnostic");
    assert_eq!(missing_diagnostic.code(), StyleThemeDiagnosticCode::Unresolved);
    assert_eq!(
        missing_diagnostic.message(),
        "SYTUI_THEME_UNRESOLVED: unresolved token (theme:missing)"
    );
    assert!(missing.provenance(id(1)).expect("missing fallback").is_fallback());
}

#[test]
fn only_dependent_styles_become_stale_after_a_theme_change() {
    let registry = registry();
    let mut theme = StyleTheme::from_tokens([
        StyleToken::named("color", StyleValue::Color(PaintColor::rgb(1, 2, 3))).expect("color"),
        StyleToken::named("width", StyleValue::Length(LayoutLength::Fixed(4))).expect("width"),
    ])
    .expect("theme");
    let mut local = StyleDeclarations::new();
    local.set(id(1), StyleValueSource::token(token("color")));
    let computed = resolve_style(&registry, &theme, &local, None);
    let generation = computed.theme_generation();
    assert!(!computed.is_stale(&theme));

    assert!(
        theme
            .set_named_token("width", StyleValue::Length(LayoutLength::Fixed(8)))
            .expect("update width")
    );
    assert_eq!(theme.generation(), generation + 1);
    assert!(!computed.is_stale(&theme));

    assert!(
        theme
            .set_named_token("color", StyleValue::Color(PaintColor::rgb(9, 8, 7)))
            .expect("update color")
    );
    assert!(computed.is_stale(&theme));
}

#[test]
fn unchanged_theme_values_do_not_advance_generation() {
    let mut theme = StyleTheme::new();
    assert!(
        theme
            .set_named_token("color", StyleValue::Color(PaintColor::rgb(1, 2, 3)))
            .expect("insert")
    );
    let generation = theme.generation();
    assert!(
        !theme
            .set_named_token("color", StyleValue::Color(PaintColor::rgb(1, 2, 3)))
            .expect("same value")
    );
    assert_eq!(theme.generation(), generation);
}

#[test]
fn equal_generations_from_different_theme_lineages_are_not_reused() {
    let registry = registry();
    let first = StyleTheme::from_tokens([StyleToken::named(
        "color",
        StyleValue::Color(PaintColor::rgb(1, 2, 3)),
    )
    .expect("first color")])
    .expect("first theme");
    let second = StyleTheme::from_tokens([StyleToken::named(
        "color",
        StyleValue::Color(PaintColor::rgb(4, 5, 6)),
    )
    .expect("second color")])
    .expect("second theme");
    assert_eq!(first.generation(), second.generation());
    assert_ne!(first.identity(), second.identity());

    let mut local = StyleDeclarations::new();
    local.set(id(1), StyleValueSource::token(token("color")));
    let computed = resolve_style(&registry, &first, &local, None);
    assert!(computed.is_stale(&second));
    assert!(computed.is_property_stale(&second, id(1)));
}

#[test]
fn inherited_dependencies_exclude_non_inherited_parent_properties() {
    let registry = registry();
    let mut theme = StyleTheme::from_tokens([
        StyleToken::named("color", StyleValue::Color(PaintColor::rgb(1, 2, 3))).expect("color"),
        StyleToken::named("width", StyleValue::Length(LayoutLength::Fixed(4))).expect("width"),
    ])
    .expect("theme");
    let mut parent_local = StyleDeclarations::new();
    parent_local.set(id(1), StyleValueSource::token(token("color")));
    parent_local.set(id(2), StyleValueSource::token(token("width")));
    let parent = resolve_style(&registry, &theme, &parent_local, None);
    let child = resolve_style(&registry, &theme, &StyleDeclarations::new(), Some(&parent));

    assert!(child.dependencies().contains(&token("color")));
    assert!(!child.dependencies().contains(&token("width")));
    assert!(
        child.property_dependencies(id(1)).expect("color dependencies").contains(&token("color"))
    );
    assert!(child.property_dependencies(id(2)).expect("width dependencies").is_empty());

    theme
        .set_named_token("width", StyleValue::Length(LayoutLength::Fixed(8)))
        .expect("width update");
    assert!(!child.is_stale(&theme));
    assert!(!child.is_property_stale(&theme, id(1)));
}

fn rich_theme_registry(initial: StyleValue) -> StyleRegistry {
    StyleRegistry::new(
        CURRENT_STYLE_REGISTRY_REVISION,
        [
            StyleRegistryEntry::new(
                id(139),
                "sytui.core",
                "gradient",
                StyleValueType::Gradient,
                initial,
                StyleInheritance::NotInherited,
                StyleFallbackCategory::CompositedMedia,
            )
            .expect("gradient entry"),
            StyleRegistryEntry::new(
                id(141),
                "sytui.core",
                "shadow",
                StyleValueType::Shadow,
                StyleValue::Shadow(None),
                StyleInheritance::NotInherited,
                StyleFallbackCategory::CompositedMedia,
            )
            .expect("shadow entry"),
        ],
        [],
    )
    .expect("rich registry")
}

fn token_gradient(name: &str) -> sytui_engine::StyleGradient {
    sytui_engine::StyleGradient::try_new(vec![
        sytui_engine::StyleGradientStop::try_new(0, StyleSemanticColor::TerminalDefault.into())
            .expect("default"),
        sytui_engine::StyleGradientStop::try_new(
            0,
            StyleSemanticColor::token(name).expect("token").into(),
        )
        .expect("themed"),
        sytui_engine::StyleGradientStop::try_new(10_000, PaintColor::rgba(1, 2, 3, 4).into())
            .expect("rgba"),
    ])
    .expect("gradient")
}

#[test]
fn nested_rich_theme_colors_preserve_identity_geometry_and_all_dependencies() {
    use sytui_engine::{PaintPoint, StyleGradient, StyleGradientStop, StyleShadow};
    let registry = rich_theme_registry(StyleValue::Gradient(None));
    let theme = StyleTheme::from_tokens([
        StyleToken::named("surface", StyleValue::Gradient(Some(token_gradient("accent"))))
            .expect("surface"),
        StyleToken::named("accent", StyleTokenValue::reference(token("palette"))).expect("accent"),
        StyleToken::named("palette", StyleValue::SemanticColor(StyleSemanticColor::Ansi256(200)))
            .expect("palette"),
        StyleToken::named("shade", StyleValue::Color(PaintColor::rgba(9, 8, 7, 6))).expect("shade"),
    ])
    .expect("theme");
    let mut local = StyleDeclarations::new();
    local.set(id(139), StyleValueSource::token(token("surface")));
    local.set(
        id(141),
        StyleValue::Shadow(Some(
            StyleShadow::try_new(
                PaintPoint::new(-2, 1),
                3,
                4,
                StyleSemanticColor::token("shade").expect("token").into(),
            )
            .expect("shadow"),
        )),
    );
    let computed = resolve_style(&registry, &theme, &local, None);
    let gradient = StyleValue::Gradient(Some(
        StyleGradient::try_new(vec![
            StyleGradientStop::try_new(0, StyleSemanticColor::TerminalDefault.into())
                .expect("default"),
            StyleGradientStop::try_new(0, StyleSemanticColor::Ansi256(200).into())
                .expect("palette"),
            StyleGradientStop::try_new(10_000, PaintColor::rgba(1, 2, 3, 4).into()).expect("rgba"),
        ])
        .expect("gradient"),
    ));
    assert_eq!(computed.get(id(139)), Some(&gradient));
    assert_eq!(
        computed.get(id(141)),
        Some(&StyleValue::Shadow(Some(
            StyleShadow::try_new(PaintPoint::new(-2, 1), 3, 4, PaintColor::rgba(9, 8, 7, 6).into())
                .expect("resolved shadow")
        )))
    );
    assert_eq!(computed.diagnostics(), []);
    for name in ["surface", "accent", "palette", "shade"] {
        assert!(computed.dependencies().contains(&token(name)), "missing {name}");
    }
    assert_eq!(computed.provenance(id(139)).expect("origin").token_chain(), &[token("surface")]);
    let direct = StyleThemeResolver::new(&registry, &theme).resolve_token(&token("surface"));
    assert_eq!(direct.value(), Some(&gradient));
    assert!(direct.dependencies().contains(&token("palette")));
}

#[test]
fn explicit_none_overrides_rich_initial_theme_and_unresolved_initial_never_leaks_tokens() {
    let registry = rich_theme_registry(StyleValue::Gradient(Some(token_gradient("accent"))));
    let theme = StyleTheme::from_tokens([StyleToken::named(
        "accent",
        StyleValue::SemanticColor(StyleSemanticColor::Ansi16(12)),
    )
    .expect("accent")])
    .expect("theme");
    let inherited = resolve_style(&registry, &theme, &StyleDeclarations::new(), None);
    let Some(StyleValue::Gradient(Some(gradient))) = inherited.get(id(139)) else {
        panic!("resolved gradient");
    };
    assert_eq!(
        gradient.stops()[1].color(),
        &sytui_engine::StylePaintColor::Semantic(StyleSemanticColor::Ansi16(12))
    );
    let mut local = StyleDeclarations::new();
    local.set(id(139), StyleValue::Gradient(None));
    let absent = resolve_style(&registry, &theme, &local, None);
    assert_eq!(absent.get(id(139)), Some(&StyleValue::Gradient(None)));
    assert!(!absent.dependencies().contains(&token("accent")));
    let empty = StyleTheme::from_tokens([]).expect("empty theme");
    let fallback = resolve_style(&registry, &empty, &StyleDeclarations::new(), None);
    assert_eq!(fallback.get(id(139)), Some(&StyleValue::Gradient(None)));
    assert!(fallback.provenance(id(139)).expect("provenance").is_fallback());
    assert_eq!(fallback.diagnostics()[0].code(), StyleThemeDiagnosticCode::Unresolved);
    assert!(fallback.dependencies().contains(&token("accent")));
}

#[test]
fn nested_rich_tokens_reject_non_colors_cycles_and_missing_values() {
    let registry = rich_theme_registry(StyleValue::Gradient(None));
    let themes = [
        (StyleTheme::from_tokens([]).expect("empty"), StyleThemeDiagnosticCode::Unresolved),
        (
            StyleTheme::from_tokens([StyleToken::named(
                "accent",
                StyleValue::Gradient(Some(token_gradient("accent"))),
            )
            .expect("noncolor")])
            .expect("noncolor theme"),
            StyleThemeDiagnosticCode::SchemaMismatch,
        ),
        (
            StyleTheme::from_tokens([StyleToken::named(
                "accent",
                StyleTokenValue::reference(token("accent")),
            )
            .expect("cycle")])
            .expect("cycle theme"),
            StyleThemeDiagnosticCode::Cycle,
        ),
    ];
    let mut local = StyleDeclarations::new();
    local.set(id(139), StyleValue::Gradient(Some(token_gradient("accent"))));
    for (theme, diagnostic) in themes {
        let computed = resolve_style(&registry, &theme, &local, None);
        assert_eq!(computed.get(id(139)), Some(&StyleValue::Gradient(None)));
        assert_eq!(computed.diagnostics()[0].code(), diagnostic);
        assert!(computed.provenance(id(139)).expect("fallback").is_fallback());
        assert!(computed.dependencies().contains(&token("accent")));
    }
}
