use crate::*;

#[test]
fn retained_catalog_parity_preserves_author_intent() {
    use crate::{StyleCatalog, StyleTheme, compile_style_program_source};
    use std::collections::BTreeSet;
    use sytui_protocol::PropertyValue;

    let catalog = StyleCatalog::canonical().expect("catalog");
    let program = compile_style_program_source(
        catalog,
        &StyleTheme::new(),
        "p-2 [padding-top:5] scrollbar-width-2 bold dim inverse italic underline fg-bright-blue border-default [disabled:true] [focusable:true] opacity-50",
    ).expect("parity program");
    let style = StyleIR::try_from_theme(catalog, program.computed()).expect("style");
    let properties = program
        .declarations()
        .iter()
        .map(crate::CompiledStyleDeclaration::property)
        .collect::<BTreeSet<_>>();
    let retained = style
        .retained_styles(
            catalog,
            |property| program.computed().value(property),
            properties.iter().copied(),
            crate::StyleColorDepth::TrueColor,
        )
        .expect("retained");
    assert_eq!(retained.get("padding"), Some(&PropertyValue::Integer(2)));
    assert_eq!(retained.get("padding-top"), Some(&PropertyValue::Integer(5)));
    assert_eq!(retained.get("scrollbarWidth"), Some(&PropertyValue::Integer(2)));
    assert_eq!(retained.get("disabled"), Some(&PropertyValue::Bool(true)));
    assert_eq!(retained.get("focusable"), Some(&PropertyValue::Bool(true)));
    for (key, value) in [
        ("foreground", "bright-blue"),
        ("border", "default"),
        ("emphasis", "bold dim inverse italic underline"),
    ] {
        assert!(
            matches!(retained.get(key), Some(PropertyValue::Text(actual)) if actual.as_str() == value),
            "{key}"
        );
    }
    let opacity = catalog.get_by_name(crate::STYLE_CORE_NAMESPACE, "opacity").expect("opacity");
    let canonical = program.computed().value(opacity.id()).expect("canonical opacity");
    assert_eq!(canonical, &crate::StyleValue::FixedPoint { raw: 500, scale: 3 });
    let registry = crate::StyleRegistry::new(
        crate::CURRENT_STYLE_REGISTRY_REVISION,
        [crate::StyleRegistryEntry::new(
            opacity.id(),
            crate::STYLE_CORE_NAMESPACE,
            "opacity",
            opacity.value_type().clone(),
            canonical.clone(),
            opacity.inheritance(),
            opacity.fallback(),
        )
        .expect("opacity entry")],
        [],
    )
    .expect("registry");
    let decoded = crate::StyleRegistry::from_bytes(&registry.canonical_bytes().expect("bytes"))
        .expect("decode");
    assert_eq!(decoded.entries()[0].initial_value(), canonical);
    assert_eq!(retained.get("opacity"), Some(&PropertyValue::Integer(128)));
}

#[test]
fn explicit_normal_emphasis_clears_a_previous_nonempty_retained_value() {
    use crate::{StyleCatalog, StyleTheme, compile_style_program_source};
    use std::collections::BTreeSet;
    use sytui_protocol::PropertyValue;

    let catalog = StyleCatalog::canonical().expect("catalog");
    let mut retained = std::collections::BTreeMap::new();
    for (source, expected) in [
        ("bold dim inverse italic underline", "bold dim inverse italic underline"),
        (
            "[font-weight:400] [text-intensity:normal] [text-inverse:normal] [font-style:normal] [text-decoration:none]",
            "",
        ),
    ] {
        let program =
            compile_style_program_source(catalog, &StyleTheme::new(), source).expect("program");
        let style = StyleIR::try_from_theme(catalog, program.computed()).expect("style");
        let properties = program
            .declarations()
            .iter()
            .map(crate::CompiledStyleDeclaration::property)
            .collect::<BTreeSet<_>>();
        retained.extend(
            style
                .retained_styles(
                    catalog,
                    |property| program.computed().value(property),
                    properties.iter().copied(),
                    crate::StyleColorDepth::TrueColor,
                )
                .expect("retained"),
        );
        assert!(
            matches!(retained.get("emphasis"), Some(PropertyValue::Text(value)) if value.as_str() == expected)
        );
    }
}

#[test]
fn typed_terminal_colors_survive_raw_values_cascade_and_retained_projection() {
    use crate::{
        StyleCatalog, StyleSemanticColor, StyleTheme, StyleValue, compile_style_program_source,
    };
    use std::collections::BTreeSet;
    use sytui_protocol::PropertyValue;

    let catalog = StyleCatalog::canonical().expect("catalog");
    for (source, expected) in [
        (
            "fg-bright-blue bg-ansi256-12 border-red",
            [
                ("color", "foreground", StyleSemanticColor::Ansi16(12), "bright-blue"),
                ("background-color", "background", StyleSemanticColor::Ansi256(12), "ansi256:12"),
                ("border-color", "border", StyleSemanticColor::Ansi16(1), "red"),
            ],
        ),
        (
            "[color:ANSI16:BRIGHT-BLUE] [background-color:ANSI256:12] [border-color:RED]",
            [
                ("color", "foreground", StyleSemanticColor::Ansi16(12), "bright-blue"),
                ("background-color", "background", StyleSemanticColor::Ansi256(12), "ansi256:12"),
                ("border-color", "border", StyleSemanticColor::Ansi16(1), "red"),
            ],
        ),
    ] {
        let program =
            compile_style_program_source(catalog, &StyleTheme::new(), source).expect("program");
        let style = StyleIR::try_from_theme(catalog, program.computed()).expect("style");
        let properties = program
            .declarations()
            .iter()
            .map(crate::CompiledStyleDeclaration::property)
            .collect::<BTreeSet<_>>();
        let retained = style
            .retained_styles(
                catalog,
                |property| program.computed().value(property),
                properties.iter().copied(),
                crate::StyleColorDepth::TrueColor,
            )
            .expect("retained");
        for (name, key, color, spelling) in expected {
            let id = catalog.get_by_name(crate::STYLE_CORE_NAMESPACE, name).expect("property").id();
            assert_eq!(program.computed().value(id), Some(&StyleValue::SemanticColor(color)));
            assert!(
                matches!(retained.get(key), Some(PropertyValue::Text(value)) if value.as_str() == spelling),
                "{key}: {retained:?}"
            );
        }
    }
    for value in [
        "ansi256:256",
        "ansi256:00012",
        "ansi256:000256",
        "ansi256-0256",
        "ANSI256:012",
        "ansi256:+12",
    ] {
        assert!(
            compile_style_program_source(catalog, &StyleTheme::new(), &format!("[color:{value}]"))
                .is_err(),
            "{value}"
        );
    }
}

#[test]
fn retained_compound_effects_respect_source_winners_and_final_safety() {
    let catalog = crate::canonical_style_catalog().expect("catalogue");
    for (source, property, expected) in [
        ("truncate overflow-scroll", "overflow", "scroll"),
        ("overflow-scroll truncate", "overflow", "clip"),
        ("truncate [overflow-x:scroll]", "overflowX", "scroll"),
        ("[overflow-x:scroll] truncate", "overflowX", "clip"),
        ("[pointer-events:auto] disabled", "pointerEvents", "none"),
        ("disabled [disabled:false] [pointer-events:auto]", "pointerEvents", "auto"),
    ] {
        let program =
            crate::compile_style_program_source(catalog, &crate::StyleTheme::new(), source)
                .expect("program");
        let style = StyleIR::try_from_theme(catalog, program.computed()).expect("style");
        let properties = program
            .declarations()
            .iter()
            .map(crate::CompiledStyleDeclaration::property)
            .collect::<std::collections::BTreeSet<_>>();
        let retained = style
            .retained_styles(
                catalog,
                |property| program.computed().value(property),
                properties.iter().copied(),
                crate::StyleColorDepth::TrueColor,
            )
            .expect("projection");
        let Some(sytui_protocol::PropertyValue::Text(value)) = retained.get(property) else {
            panic!("missing {property} for {source}");
        };
        assert_eq!(value.as_str(), expected, "{source}");
    }
}
