#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    PaintColor, StyleCache, StyleCacheContext, StyleLength, StyleParameterBatch,
    StyleParameterDeclaration, StyleParameterErrorKind, StyleParameterId, StyleParameterUpdate,
    StyleParameterValue, StyleProgramId, StyleValue, StyleValueType, canonical_style_catalog,
    compile_style_program_source,
};

fn catalog() -> &'static sytui_engine::StyleCatalog {
    canonical_style_catalog().expect("canonical catalog")
}

fn property(name: &str) -> sytui_engine::StylePropertyId {
    catalog().get_by_name(sytui_engine::STYLE_CORE_NAMESPACE, name).expect("catalog property").id()
}

#[test]
fn program_parameters_update_winners_without_recompiling_source() {
    let theme = sytui_engine::StyleTheme::from_tokens([sytui_engine::StyleToken::named(
        "--accent",
        StyleValue::Color(PaintColor::rgb(1, 2, 3)),
    )
    .expect("accent token")])
    .expect("theme");
    let mut program =
        compile_style_program_source(catalog(), &theme, "bg-(--accent) p-1").expect("program");
    let id = program.parameter_id("--accent").expect("parameter id");
    let before_slots = program.slots().to_vec();
    let batch = StyleParameterBatch::new([StyleParameterUpdate::new(
        id,
        StyleValue::Color(PaintColor::rgb(7, 8, 9)),
    )])
    .expect("batch");
    let invalidation = program.update_parameters(&batch).expect("update");

    assert_eq!(program.slots(), before_slots.as_slice());
    assert_eq!(invalidation.parameters(), &[id]);
    assert_eq!(invalidation.properties(), &[property("background-color")]);
    assert_eq!(
        program.value(property("background-color")),
        Some(&StyleValue::Color(PaintColor::rgb(7, 8, 9)))
    );
    assert!(program.dependencies().is_empty());
    assert_eq!(program.parameter_generation(), 1);
}

#[test]
fn slot_ids_are_not_reused_across_compiler_lifetimes() {
    let first =
        sytui_engine::compile_style_source(catalog(), "bg-(--accent)").expect("first compilation");
    let second =
        sytui_engine::compile_style_source(catalog(), "bg-(--accent)").expect("second compilation");
    assert_ne!(first.slots()[0].id(), second.slots()[0].id());
    assert_eq!(first.slots()[0].index(), 0);
    assert_eq!(second.slots()[0].index(), 0);
}

#[test]
fn invalid_batch_is_atomic_and_type_bounds_are_enforced() {
    let program_id = StyleProgramId::new(7).expect("program id");
    let slot = sytui_engine::parse_utility_token("w-(--width)").expect("slot token");
    let declaration = sytui_engine::compile_style_utility(catalog(), &slot).expect("declaration");
    let slot = declaration.value().slot().expect("slot");
    let parameter = StyleParameterDeclaration::for_slot(
        program_id,
        slot,
        StyleValue::Length(sytui_engine::LayoutLength::Fixed(1)),
    )
    .expect("parameter declaration");
    let id = parameter.id();
    let mut store = sytui_engine::StyleParameterStore::new(program_id);
    store.declare(parameter).expect("declare");
    let invalid = StyleParameterBatch::new([StyleParameterUpdate::new(
        id,
        StyleValue::Color(PaintColor::rgb(7, 8, 9)),
    )])
    .expect("batch construction");
    let error = store.update_batch(&invalid).expect_err("schema mismatch");
    assert_eq!(error.kind(), StyleParameterErrorKind::InvalidValue);
    assert_eq!(store.generation(), 0);
    assert_eq!(
        store.value(id),
        Some(&StyleParameterValue::Static(StyleValue::Length(sytui_engine::LayoutLength::Fixed(
            1
        ),)))
    );

    let theme = sytui_engine::StyleTheme::new();
    let mut program =
        compile_style_program_source(catalog(), &theme, "bg-(--accent) opacity-(--opacity)")
            .expect("program");
    let accent = program.parameter_id("--accent").expect("accent parameter");
    let opacity = program.parameter_id("--opacity").expect("opacity parameter");
    let batch = StyleParameterBatch::new([
        StyleParameterUpdate::new(accent, StyleValue::Color(PaintColor::rgb(7, 8, 9))),
        StyleParameterUpdate::new(opacity, StyleValue::Color(PaintColor::rgb(1, 2, 3))),
    ])
    .expect("batch construction");
    let error = program.update_parameters(&batch).expect_err("atomic schema mismatch");
    assert_eq!(error.kind(), StyleParameterErrorKind::InvalidValue);
    assert_eq!(program.parameter_generation(), 0);
}

#[test]
fn cache_updates_resident_program_without_a_parse_or_compile_miss() {
    let theme = sytui_engine::StyleTheme::from_tokens([sytui_engine::StyleToken::named(
        "--accent",
        StyleValue::Color(PaintColor::rgb(1, 2, 3)),
    )
    .expect("accent token")])
    .expect("theme");
    let mut cache = StyleCache::new(catalog());
    let program =
        cache.program("bg-(--accent)", &theme, StyleCacheContext::new()).expect("program");
    let program_id = program.id();
    let slot_id = program.slots()[0].id();
    let cached =
        cache.program("bg-(--accent)", &theme, StyleCacheContext::new()).expect("cached program");
    assert_eq!(cached.id(), program_id);
    assert_eq!(cached.slots()[0].id(), slot_id);
    let parse_count = cache.stats().parses;
    let id = program.parameter_id("--accent").expect("parameter id");
    let batch = StyleParameterBatch::new([StyleParameterUpdate::new(
        id,
        StyleValue::Color(PaintColor::rgb(9, 8, 7)),
    )])
    .expect("batch");
    cache.update_program_parameters(program.id(), &batch).expect("resident update");
    let updated =
        cache.program("bg-(--accent)", &theme, StyleCacheContext::new()).expect("updated program");

    assert_eq!(cache.stats().parses, parse_count);
    assert_eq!(
        updated.value(property("background-color")),
        Some(&StyleValue::Color(PaintColor::rgb(9, 8, 7)))
    );
}

#[test]
fn non_winning_slot_updates_do_not_invalidate_computed_properties() {
    let theme = sytui_engine::StyleTheme::new();
    let mut program =
        compile_style_program_source(catalog(), &theme, "bg-(--old) bg-red").expect("program");
    let id = program.parameter_id("--old").expect("parameter id");
    let batch = StyleParameterBatch::new([StyleParameterUpdate::new(
        id,
        StyleValue::Color(PaintColor::rgb(9, 8, 7)),
    )])
    .expect("batch");
    let invalidation = program.update_parameters(&batch).expect("update");

    assert_eq!(invalidation.parameters(), &[id]);
    assert!(invalidation.properties().is_empty());
    assert_eq!(
        program.value(property("background-color")),
        Some(&StyleValue::Color(PaintColor::rgb(128, 0, 0)))
    );
    assert_eq!(
        program.typed_value(property("background-color")),
        Some(sytui_engine::CompiledStyleValue::Static(StyleValue::Color(PaintColor::rgb(
            128, 0, 0
        ),)))
    );
}

#[test]
fn context_length_parameters_remain_typed_until_layout_resolution() {
    let theme = sytui_engine::StyleTheme::new();
    let mut program =
        compile_style_program_source(catalog(), &theme, "w-(--width)").expect("program");
    let id = program.parameter_id("--width").expect("parameter id");
    let batch = StyleParameterBatch::new([StyleParameterUpdate::new(
        id,
        StyleLength::viewport_width(5_000),
    )])
    .expect("batch");
    program.update_parameters(&batch).expect("update");
    assert_eq!(
        program.typed_value(property("width")),
        Some(sytui_engine::CompiledStyleValue::Length(StyleLength::viewport_width(5_000)))
    );
    assert!(
        !program.dependencies().contains(
            &sytui_engine::StyleTokenReference::named("--width").expect("parameter token")
        )
    );
    assert_eq!(program.parameter_generation(), 1);
}

#[test]
fn standalone_declarations_reject_out_of_bounds_defaults() {
    let program = StyleProgramId::new(11).expect("program id");
    let dynamic = sytui_engine::compile_style_utility(
        catalog(),
        &sytui_engine::parse_utility_token("opacity-(--opacity)").expect("token"),
    )
    .expect("dynamic declaration");
    let slot = dynamic.value().slot().expect("dynamic slot");
    let error = StyleParameterDeclaration::new(
        StyleParameterId::new(program, slot.id()),
        "opacity",
        StyleValueType::fixed_point(3, 0, 1_000).expect("schema"),
        StyleValue::fixed_point(1_001, 3),
    )
    .expect_err("out-of-bounds default");
    assert_eq!(error.kind(), StyleParameterErrorKind::InvalidValue);
}
