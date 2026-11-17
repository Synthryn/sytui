use crate::*;
use crate::{STYLE_CORE_NAMESPACE, StyleCatalogEntry, StyleRegistryEntry, StyleValueType};
use sytui_engine_style_runtime::*;

fn catalog() -> &'static StyleCatalog {
    crate::canonical_style_catalog().expect("canonical catalog")
}

fn inspect_source(
    catalog: &StyleCatalog,
    source: &str,
) -> (crate::ResolvedStyleInspection, crate::ResolvedStyleInspection) {
    let theme = StyleTheme::new();
    let compilation = crate::compile_style_source(catalog, source).expect("compilation");
    let ordinary = compile_style_program(catalog, &theme, &compilation).expect("program");
    let captured = compile_style_program_with_inspection(catalog, &theme, &compilation)
        .expect("inspection program");
    (
        crate::inspect_style_program(catalog, &captured).expect("program inspection"),
        crate::inspect_theme_style(catalog, ordinary.computed()),
    )
}

fn inspected_property(
    inspection: &crate::ResolvedStyleInspection,
    property: StylePropertyId,
) -> &crate::StylePropertyInspection {
    inspection
        .properties()
        .iter()
        .find(|candidate| candidate.property() == property)
        .expect("inspected property")
}

#[test]
fn current_catalog_program_revalidates_static_lengths_and_slots() {
    let catalog = catalog();
    let program =
        compile_style_program_source(catalog, &StyleTheme::new(), "w-[12vw] h-(--height) p-2")
            .expect("current catalog program");

    let width = catalog.get_by_name(STYLE_CORE_NAMESPACE, "width").expect("width").id();
    let height = catalog.get_by_name(STYLE_CORE_NAMESPACE, "height").expect("height").id();
    let property = |name| catalog.get_by_name(STYLE_CORE_NAMESPACE, name).expect(name).id();
    assert_eq!(program.catalog_identity(), StyleCatalogIdentity::from_catalog(catalog));
    assert_eq!(program.slots().len(), 1);
    // The padding shorthand is followed by its longhands in top/right/bottom/left order.
    assert_eq!(
        program
            .declarations()
            .iter()
            .map(sytui_engine_style::CompiledStyleDeclaration::property)
            .collect::<Vec<_>>(),
        [
            width,
            height,
            property("padding"),
            property("padding-top"),
            property("padding-right"),
            property("padding-bottom"),
            property("padding-left"),
        ]
    );
    assert_eq!(program.slots()[0].property(), height);
    assert_eq!(
        program.declarations()[0].value().style_length(),
        Some(&crate::StyleLength::viewport_width(1_200))
    );
}

#[test]
fn contextual_length_lookup_preserves_last_class_declaration() {
    let catalog = catalog();
    let width = catalog.get_by_name(STYLE_CORE_NAMESPACE, "width").expect("width").id();
    let contextual = compile_style_program_source(catalog, &StyleTheme::new(), "w-[12vw]")
        .expect("contextual program");
    assert_eq!(
        contextual.contextual_length(width),
        Some(&crate::StyleLength::viewport_width(1_200))
    );

    let overridden = compile_style_program_source(catalog, &StyleTheme::new(), "w-[12vw] w-4")
        .expect("overridden program");
    assert_eq!(overridden.contextual_length(width), None);
}

#[test]
fn inspection_capture_tracks_duplicate_and_expanded_declaration_winners() {
    let catalog = catalog();
    let theme = StyleTheme::new();
    let compilation =
        crate::compile_style_source(catalog, "w-4 w-8").expect("duplicate width declarations");
    let ordinary = compile_style_program(catalog, &theme, &compilation).expect("program");
    let captured = compile_style_program_with_inspection(catalog, &theme, &compilation)
        .expect("inspection program");
    assert_eq!(ordinary.computed(), captured.computed());
    assert_eq!(
        ordinary
            .contextual_length(catalog.get_by_name(STYLE_CORE_NAMESPACE, "width").unwrap().id()),
        captured
            .contextual_length(catalog.get_by_name(STYLE_CORE_NAMESPACE, "width").unwrap().id())
    );

    let inspection = crate::inspect_style_program(catalog, &captured).expect("inspection");
    let width = catalog.get_by_name(STYLE_CORE_NAMESPACE, "width").expect("width").id();
    let width = inspection
        .properties()
        .iter()
        .find(|property| property.property() == width)
        .expect("width inspection");
    assert_eq!(width.winner().selected_declaration_index(), Some(1));
    assert_eq!(
        width.winner().program_source().map(crate::StyleProgramSourceInspection::kind),
        Some(crate::StyleProgramSourceKind::Local)
    );
    assert_eq!(
        width.winner().program_source().map(crate::StyleProgramSourceInspection::declaration_index),
        Some(1)
    );

    let border =
        crate::compile_style_source(catalog, "border-2").expect("uniform border shorthand");
    let border_program = compile_style_program_with_inspection(catalog, &theme, &border)
        .expect("border inspection program");
    let border_inspection =
        crate::inspect_style_program(catalog, &border_program).expect("border inspection");
    for (index, declaration) in border.declarations().iter().enumerate() {
        let property = border_inspection
            .properties()
            .iter()
            .find(|property| property.property() == declaration.property())
            .expect("expanded border property");
        assert_eq!(property.winner().selected_declaration_index(), Some(index));
        let source = property.winner().program_source().expect("border source");
        assert_eq!(source.declaration_index(), index);
        assert!(matches!(
            source.kind(),
            crate::StyleProgramSourceKind::Local | crate::StyleProgramSourceKind::ContextualLength
        ));
    }
}

#[test]
fn inspection_capture_correlates_slot_source_with_theme_success_and_fallback() {
    let catalog = catalog();
    let compilation = crate::compile_style_source(catalog, "bg-(--accent) h-(--height)")
        .expect("slot declarations");
    let theme = StyleTheme::from_tokens([crate::StyleToken::named(
        "--accent",
        StyleValue::Color(crate::PaintColor::rgb(1, 2, 3)),
    )
    .expect("accent token")])
    .expect("theme");

    let ordinary = compile_style_program(catalog, &theme, &compilation).expect("program");
    let captured = compile_style_program_with_inspection(catalog, &theme, &compilation)
        .expect("inspection program");
    assert_eq!(ordinary.computed(), captured.computed());
    assert_eq!(ordinary.diagnostics(), captured.diagnostics());

    let inspection = crate::inspect_style_program(catalog, &captured).expect("inspection");
    for (index, declaration) in compilation.declarations().iter().enumerate() {
        let property = inspection
            .properties()
            .iter()
            .find(|property| property.property() == declaration.property())
            .expect("slot property");
        assert_eq!(property.winner().selected_declaration_index(), Some(index));
        let source = property.winner().program_source().expect("parameter source");
        assert_eq!(source.kind(), crate::StyleProgramSourceKind::Parameter);
        assert_eq!(source.declaration_index(), index);
        assert_eq!(
            property.winner().is_fallback(),
            declaration.property() == compilation.declarations()[1].property()
        );
        if index == 0 {
            assert!(property.winner().has_token_source());
        }
    }
}

#[test]
fn inspection_reports_contextual_lengths_without_claiming_a_local_map_winner() {
    let catalog = catalog();
    let compilation = crate::compile_style_source(catalog, "w-[12vw]").expect("contextual width");
    let ordinary =
        compile_style_program(catalog, &StyleTheme::new(), &compilation).expect("program");
    let captured = compile_style_program_with_inspection(catalog, &StyleTheme::new(), &compilation)
        .expect("inspection program");
    let width = catalog.get_by_name(STYLE_CORE_NAMESPACE, "width").expect("width").id();
    assert_eq!(ordinary.computed(), captured.computed());
    assert_eq!(ordinary.contextual_length(width), captured.contextual_length(width));

    let inspection = crate::inspect_style_program(catalog, &captured).expect("inspection");
    let width = inspection
        .properties()
        .iter()
        .find(|property| property.property() == width)
        .expect("width inspection");
    assert_eq!(width.winner().selected_declaration_index(), None);
    assert_eq!(
        width.winner().program_source().map(crate::StyleProgramSourceInspection::kind),
        Some(crate::StyleProgramSourceKind::ContextualLength)
    );
    assert_eq!(
        width.winner().program_source().map(crate::StyleProgramSourceInspection::declaration_index),
        Some(0)
    );
    assert!(matches!(
        width
            .winner()
            .program_source()
            .and_then(crate::StyleProgramSourceInspection::contextual_length),
        Some(crate::StyleLengthInspection::Viewport { basis_points: 1_200, .. })
    ));
}

#[test]
fn inspection_separates_contextual_values_from_scalar_map_provenance() {
    let catalog = catalog();
    let width = catalog.get_by_name(STYLE_CORE_NAMESPACE, "width").expect("width").id();
    let min_width = catalog.get_by_name(STYLE_CORE_NAMESPACE, "min-width").expect("min-width").id();

    let (width_inspection, scalar_inspection) = inspect_source(catalog, "w-[12vw]");
    let value = inspected_property(&width_inspection, width);
    let scalar = inspected_property(&scalar_inspection, width);
    assert_eq!(value.value(), scalar.value());
    assert_eq!(value.winner().origin(), scalar.winner().origin());
    assert_eq!(value.winner().is_fallback(), scalar.winner().is_fallback());
    assert_eq!(value.winner().selected_declaration_index(), None);
    let source = value.winner().program_source().expect("contextual source");
    assert_eq!(source.kind(), crate::StyleProgramSourceKind::ContextualLength);
    assert_eq!(source.declaration_index(), 0);
    assert!(matches!(
        source.contextual_length(),
        Some(crate::StyleLengthInspection::Viewport { basis_points: 1_200, .. })
    ));

    let (width_inspection, scalar_inspection) = inspect_source(catalog, "w-4 w-[12vw]");
    let value = inspected_property(&width_inspection, width);
    let scalar = inspected_property(&scalar_inspection, width);
    assert_eq!(value.value(), scalar.value());
    assert_eq!(value.winner().origin(), scalar.winner().origin());
    assert_eq!(value.winner().is_fallback(), scalar.winner().is_fallback());
    assert_eq!(value.winner().selected_declaration_index(), Some(0));
    assert_eq!(
        value.value(),
        crate::StyleValueInspection::Length(crate::StyleLengthInspection::Fixed(4))
    );
    let source = value.winner().program_source().expect("contextual source");
    assert_eq!(source.kind(), crate::StyleProgramSourceKind::ContextualLength);
    assert_eq!(source.declaration_index(), 1);
    assert!(matches!(
        source.contextual_length(),
        Some(crate::StyleLengthInspection::Viewport { basis_points: 1_200, .. })
    ));

    let (width_inspection, scalar_inspection) = inspect_source(catalog, "w-[12vw] w-4");
    let value = inspected_property(&width_inspection, width);
    let scalar = inspected_property(&scalar_inspection, width);
    assert_eq!(value.value(), scalar.value());
    assert_eq!(value.winner().origin(), scalar.winner().origin());
    assert_eq!(value.winner().is_fallback(), scalar.winner().is_fallback());
    assert_eq!(value.winner().selected_declaration_index(), Some(1));
    let source = value.winner().program_source().expect("static source");
    assert_eq!(source.kind(), crate::StyleProgramSourceKind::Local);
    assert_eq!(source.declaration_index(), 1);
    assert_eq!(source.contextual_length(), None);

    let (width_inspection, scalar_inspection) = inspect_source(catalog, "w-[12vw] w-(--width)");
    let value = inspected_property(&width_inspection, width);
    let scalar = inspected_property(&scalar_inspection, width);
    assert_eq!(value.value(), scalar.value());
    assert_eq!(value.winner().origin(), scalar.winner().origin());
    assert_eq!(value.winner().is_fallback(), scalar.winner().is_fallback());
    assert_eq!(value.winner().selected_declaration_index(), Some(1));
    let source = value.winner().program_source().expect("parameter source");
    assert_eq!(source.kind(), crate::StyleProgramSourceKind::Parameter);
    assert_eq!(source.declaration_index(), 1);
    assert_eq!(source.contextual_length(), None);

    let (min_width_inspection, scalar_inspection) = inspect_source(catalog, "min-w-4 min-w-[12vw]");
    let value = inspected_property(&min_width_inspection, min_width);
    let scalar = inspected_property(&scalar_inspection, min_width);
    assert_eq!(value.value(), scalar.value());
    assert_eq!(value.winner().origin(), scalar.winner().origin());
    assert_eq!(value.winner().is_fallback(), scalar.winner().is_fallback());
    assert_eq!(value.winner().selected_declaration_index(), Some(0));
    let source = value.winner().program_source().expect("unsupported contextual source");
    assert_eq!(source.kind(), crate::StyleProgramSourceKind::UnsupportedContextualLength);
    assert_eq!(source.declaration_index(), 1);
    assert_eq!(source.contextual_length(), None);
}

#[test]
fn style_program_inspection_requires_opt_in_capture() {
    let catalog = catalog();
    let program =
        compile_style_program_source(catalog, &StyleTheme::new(), "p-2").expect("program");
    let error = crate::inspect_style_program(catalog, &program)
        .expect_err("ordinary program has no winner capture");
    assert_eq!(error.kind(), crate::StyleInspectionErrorKind::InvalidInput);
}

#[test]
fn catalog_content_mismatch_is_rejected_before_theme_substitution() {
    let canonical = catalog();
    let direction = canonical.get_by_name(STYLE_CORE_NAMESPACE, "direction").expect("direction");
    let metadata = StyleRegistryEntry::new(
        direction.id(),
        direction.namespace(),
        direction.name(),
        StyleValueType::enumeration(["column", "row", "diagonal"]).expect("schema"),
        direction.initial_value().clone(),
        direction.inheritance(),
        direction.fallback(),
    )
    .expect("metadata");
    let replacement = StyleCatalogEntry::new(
        metadata,
        direction.family(),
        direction.invalidation(),
        direction.support().clone(),
    );
    let changed = StyleCatalog::new_with_registry_revision(
        canonical.revision(),
        canonical.registry_revision(),
        canonical.entries().iter().map(|entry| {
            if entry.id() == direction.id() { replacement.clone() } else { entry.clone() }
        }),
    )
    .expect("changed catalog");
    let compilation = crate::compile_style_source(canonical, "row").expect("compilation");

    let error = compile_style_program(&changed, &StyleTheme::new(), &compilation)
        .expect_err("stale catalog must be rejected");
    match error {
        StyleProgramError::CatalogMismatch { expected, actual } => {
            assert_eq!(expected, StyleCatalogIdentity::from_catalog(&changed));
            assert_eq!(actual, StyleCatalogIdentity::from_catalog(canonical));
            assert_ne!(expected, actual);
        }
        other => panic!("expected catalog mismatch, got {other:?}"),
    }
}
