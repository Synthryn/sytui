#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    PaintColor, StyleCache, StyleCacheContext, StyleParameterBatch, StyleParameterErrorKind,
    StyleParameterUpdate, StyleValue, canonical_style_catalog, compile_style_program_source,
};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch, NodeGeneration, NodeId,
    SessionId, StyleParameterValue as WireParameterValue, TransactionId,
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
        Some(&StyleValue::SemanticColor(sytui_engine::StyleSemanticColor::Ansi16(1)))
    );
    assert_eq!(
        program.typed_value(property("background-color")),
        Some(sytui_engine::CompiledStyleValue::Static(StyleValue::SemanticColor(
            sytui_engine::StyleSemanticColor::Ansi16(1)
        )))
    );
}

#[test]
fn standalone_declarations_reject_out_of_bounds_defaults() {
    let mut program = compile_style_program_source(
        catalog(),
        &sytui_engine::StyleTheme::new(),
        "opacity-(--opacity)",
    )
    .expect("program");
    let id = program.parameter_id("--opacity").expect("parameter id");
    let batch = StyleParameterBatch::new([StyleParameterUpdate::new(
        id,
        StyleValue::Color(PaintColor::rgb(7, 8, 9)),
    )])
    .expect("batch");
    let error = program.update_parameters(&batch).expect_err("schema mismatch");
    assert_eq!(error.kind(), StyleParameterErrorKind::InvalidValue);
    assert_eq!(program.parameter_generation(), 0);
}

#[test]
fn protocol_parameter_updates_apply_to_registered_programs_atomically() {
    let catalog = catalog();
    let theme = sytui_engine::StyleTheme::new();
    let program = compile_style_program_source(catalog, &theme, "bg-(--accent)").expect("program");
    let parameter = program.parameter_id("--accent").expect("parameter id");
    let wire_parameter = parameter.to_protocol().expect("wire parameter id");
    let program_id = program.id();
    let mut engine = sytui_engine::Engine::new();
    engine.register_style_program(catalog, program).expect("register program");
    let value = WireParameterValue::Color { red: 7, green: 8, blue: 9, alpha: 255 };
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetStyleParameter { parameter: wire_parameter, value },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("parameter batch");
    engine.apply_batch(&batch).expect("parameter update");
    assert_eq!(
        engine.style_program(program_id).expect("registered program").value(
            catalog
                .get_by_name(sytui_engine::STYLE_CORE_NAMESPACE, "background-color")
                .expect("background property")
                .id(),
        ),
        Some(&StyleValue::Color(PaintColor::rgb(7, 8, 9)))
    );

    let replacement = WireParameterValue::Color { red: 1, green: 2, blue: 3, alpha: 255 };
    let rejected = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetStyleParameter { parameter: wire_parameter, value: replacement },
            Mutation::SetText {
                handle: HostHandle::new(
                    SessionId::new(1).expect("session"),
                    NodeId::new(99).expect("node"),
                    NodeGeneration::new(1).expect("generation"),
                ),
                text: sytui_protocol::BoundedText::try_from_str(
                    "invalid",
                    sytui_protocol::MAX_TEXT_BYTES,
                )
                .expect("text"),
            },
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ],
    )
    .expect("rejected batch shape");
    assert!(engine.apply_batch(&rejected).is_err());
    assert_eq!(
        engine.style_program(program_id).expect("registered program").value(
            catalog
                .get_by_name(sytui_engine::STYLE_CORE_NAMESPACE, "background-color")
                .expect("background property")
                .id(),
        ),
        Some(&StyleValue::Color(PaintColor::rgb(7, 8, 9)))
    );
}
