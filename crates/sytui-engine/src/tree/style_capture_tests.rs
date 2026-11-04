use super::{Engine, StyleClassProducer};
use crate::{EngineError, EngineResult, RichStyleBudget, StyleCacheContext};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch, NodeGeneration,
    NodeId, SessionId, TransactionId,
};

pub(super) fn handle(id: u64) -> HostHandle {
    handle_with_generation(id, 1)
}

fn handle_with_generation(id: u64, generation: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(id).expect("node"),
        NodeGeneration::new(generation).expect("generation"),
    )
}

pub(super) fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES).expect("text")
}

pub(super) fn batch(transaction: u64, mut operations: Vec<Mutation>) -> MutationBatch {
    operations.push(Mutation::Commit { transaction: TransactionId::new(transaction).expect("tx") });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch")
}

pub(super) fn classes(node: u64, source: &str) -> Mutation {
    Mutation::SetStyleClasses { handle: handle(node), source: text(source) }
}

/// Root 1 with two sibling views 2 and 3.
pub(super) fn scene() -> Engine {
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(
            1,
            vec![
                Mutation::CreateRoot { handle: handle(1) },
                Mutation::CreateView { handle: handle(2), parent: handle(1) },
                Mutation::CreateView { handle: handle(3), parent: handle(1) },
            ],
        ))
        .expect("scene");
    engine
}

pub(super) fn class_of(engine: &Engine) -> Option<StyleClassProducer<'_>> {
    engine.style_class_capture().and_then(|capture| capture.class())
}

fn transaction(engine: &Engine) -> u64 {
    class_of(engine).expect("capture").transaction().expect("stamped").get()
}

#[test]
fn disabled_capture_never_compiles_or_retains_anything() {
    let mut engine = scene();
    let before = crate::style_cache::captured_compile_count_for_test();
    engine.apply_batch(&batch(2, vec![classes(2, "p-2 bg-red-500")])).expect("classes");
    assert_eq!(crate::style_cache::captured_compile_count_for_test(), before);
    assert!(class_of(&engine).is_none());
    assert!(engine.style_class_capture_target().is_none());
}

#[test]
fn selecting_is_not_retroactive_and_the_next_lowering_captures_equal_values() {
    let mut engine = scene();
    engine.apply_batch(&batch(2, vec![classes(2, "p-2 bg-red-500")])).expect("classes");
    engine.select_style_class_capture(Some(handle(2))).expect("select");
    assert_eq!(engine.style_class_capture_target(), Some(handle(2)));
    assert!(class_of(&engine).is_none(), "no retroactive capture");

    engine.apply_batch(&batch(3, vec![classes(2, "p-2 bg-red-500")])).expect("same source");
    let first = class_of(&engine).expect("captured despite equal value");
    assert_eq!(engine.style_class_capture().expect("capture").handle(), handle(2));
    assert_eq!(first.transaction().map(TransactionId::get), Some(3));
    let (first_program, first_revision) = (first.program(), first.revision());
    assert!(first.captured_program().winner_capture().is_some());

    engine.apply_batch(&batch(4, vec![classes(2, "p-2 bg-red-500")])).expect("again");
    let second = class_of(&engine).expect("replaced");
    assert_eq!(second.transaction().map(TransactionId::get), Some(4));
    assert_ne!(second.program(), first_program, "equal-value update replaces provenance");
    assert!(second.revision() >= first_revision);
}

#[test]
fn capture_is_genuine_even_when_the_ordinary_program_cache_is_warm_and_never_pollutes_it() {
    let mut engine = scene();
    engine.apply_batch(&batch(2, vec![classes(3, "p-2 bg-red-500")])).expect("warm ordinary");
    engine.select_style_class_capture(Some(handle(2))).expect("select");
    let before = crate::style_cache::captured_compile_count_for_test();
    engine.apply_batch(&batch(3, vec![classes(2, "p-2 bg-red-500")])).expect("captured");
    assert_eq!(crate::style_cache::captured_compile_count_for_test(), before + 1);
    let view = class_of(&engine).expect("capture");
    assert!(view.captured_program().winner_capture().is_some());

    let compiler = engine.state.style_compiler.as_mut().expect("compiler");
    let ordinary = compiler
        .compile("p-2 bg-red-500", &crate::StyleTheme::tailwind_palette(), StyleCacheContext::new())
        .expect("ordinary lookup");
    assert!(ordinary.winner_capture().is_none(), "captured program leaked into the cache");
}

#[test]
fn unselected_nodes_are_not_captured_while_another_node_is_selected() {
    let mut engine = scene();
    engine.select_style_class_capture(Some(handle(2))).expect("select");
    let before = crate::style_cache::captured_compile_count_for_test();
    engine.apply_batch(&batch(2, vec![classes(3, "p-4")])).expect("other node");
    assert_eq!(crate::style_cache::captured_compile_count_for_test(), before);
    assert!(class_of(&engine).is_none());
}

#[test]
fn failed_batches_preserve_the_committed_capture() {
    let mut engine = scene();
    engine.select_style_class_capture(Some(handle(2))).expect("select");
    engine.apply_batch(&batch(2, vec![classes(2, "p-2")])).expect("capture");
    let program = class_of(&engine).expect("capture").program();
    let result = engine.apply_batch(&batch(
        3,
        vec![classes(2, "p-4 bg-red-500"), classes(2, "definitely-not-a-utility")],
    ));
    assert!(result.is_err());
    let kept = class_of(&engine).expect("committed capture survives");
    assert_eq!(kept.program(), program);
    assert_eq!(transaction(&engine), 2);
}

#[test]
fn selection_changes_disable_removal_and_stale_handles_clear_or_refuse() {
    let mut engine = scene();
    engine.select_style_class_capture(Some(handle(2))).expect("select");
    engine.apply_batch(&batch(2, vec![classes(2, "p-2")])).expect("capture");
    assert!(class_of(&engine).is_some());

    engine.select_style_class_capture(Some(handle(3))).expect("switch");
    assert!(class_of(&engine).is_none(), "switching clears the record");
    engine.apply_batch(&batch(3, vec![classes(3, "p-3")])).expect("capture other");
    assert!(class_of(&engine).is_some());
    engine.select_style_class_capture(None).expect("disable");
    assert!(class_of(&engine).is_none());
    assert!(engine.style_class_capture_target().is_none());

    for refused in [
        handle_with_generation(3, 2),
        handle(99),
        HostHandle::new(
            SessionId::new(2).expect("session"),
            NodeId::new(3).expect("node"),
            NodeGeneration::new(1).expect("generation"),
        ),
    ] {
        assert!(engine.select_style_class_capture(Some(refused)).is_err(), "{refused:?}");
        assert!(engine.style_class_capture_target().is_none());
    }

    engine.select_style_class_capture(Some(handle(3))).expect("reselect");
    engine.apply_batch(&batch(4, vec![classes(3, "p-3")])).expect("capture");
    engine
        .apply_batch(&batch(
            5,
            vec![
                Mutation::Remove { parent: handle(1), child: handle(3) },
                Mutation::Delete { handle: handle(3) },
            ],
        ))
        .expect("delete selected node");
    assert!(class_of(&engine).is_none());
    assert!(engine.style_class_capture_target().is_none(), "deleted target is dropped");

    engine
        .apply_batch(&batch(
            6,
            vec![
                Mutation::CreateView { handle: handle_with_generation(3, 2), parent: handle(1) },
                Mutation::SetStyleClasses {
                    handle: handle_with_generation(3, 2),
                    source: text("p-9"),
                },
            ],
        ))
        .expect("recreate under a new generation");
    assert!(class_of(&engine).is_none(), "a recreated node is never captured");
    assert!(engine.select_style_class_capture(Some(handle(3))).is_err(), "old generation is stale");
}

#[test]
fn reparenting_the_selected_node_refreshes_its_capture() {
    let mut engine = scene();
    engine.select_style_class_capture(Some(handle(3))).expect("select");
    engine.apply_batch(&batch(2, vec![classes(3, "p-3")])).expect("capture");
    let before = class_of(&engine).expect("capture").program();
    engine
        .apply_batch(&batch(
            3,
            vec![
                Mutation::Remove { parent: handle(1), child: handle(3) },
                Mutation::Append { parent: handle(2), child: handle(3) },
            ],
        ))
        .expect("reparent");
    let after = class_of(&engine).expect("refreshed");
    assert_ne!(after.program(), before);
    assert_eq!(after.transaction().map(TransactionId::get), Some(3));
}

#[test]
fn emptying_the_class_list_clears_the_record() {
    let mut engine = scene();
    engine.select_style_class_capture(Some(handle(2))).expect("select");
    engine.apply_batch(&batch(2, vec![classes(2, "p-2")])).expect("capture");
    engine.apply_batch(&batch(3, vec![classes(2, "")])).expect("clear classes");
    assert!(class_of(&engine).is_none());
    assert_eq!(engine.style_class_capture_target(), Some(handle(2)));
}

struct Budget {
    held: usize,
}

impl RichStyleBudget for Budget {
    fn reserve(&mut self, bytes: usize) -> EngineResult<()> {
        self.held = self.held.checked_add(bytes).ok_or_else(|| EngineError::invalid_input("q"))?;
        Ok(())
    }
    fn release_after_drop(&mut self, bytes: usize) -> EngineResult<()> {
        self.held =
            self.held.checked_sub(bytes).ok_or_else(|| EngineError::internal("underflow"))?;
        Ok(())
    }
}

#[test]
fn retained_rich_capture_reconciles_with_the_rich_budget() {
    let mut budget = Budget { held: 0 };
    let mut engine = Engine::new();
    engine
        .apply_batch_with_rich_budget(
            &batch(
                1,
                vec![
                    Mutation::CreateRoot { handle: handle(1) },
                    Mutation::CreateView { handle: handle(2), parent: handle(1) },
                ],
            ),
            &mut budget,
        )
        .expect("scene");
    engine.select_style_class_capture(Some(handle(2))).expect("select");
    engine
        .apply_batch_with_rich_budget(&batch(2, vec![classes(2, "shadow-md")]), &mut budget)
        .expect("captured rich class");
    let record_bytes = class_of(&engine)
        .expect("capture")
        .captured_program()
        .rich_style_bytes(crate::rich_style_budget::RichStyleMeasure::Resident)
        .expect("record bytes");
    assert!(record_bytes > 0, "the retained program owns rich storage");
    let with_capture = engine.rich_style_resident_bytes().expect("resident");
    assert_eq!(budget.held, with_capture, "retained capture is charged exactly once");

    engine.select_style_class_capture(None).expect("disable");
    assert_eq!(
        engine.rich_style_resident_bytes().expect("resident"),
        with_capture - record_bytes,
        "dropping the record releases exactly its rich storage"
    );

    assert!(class_of(&engine).is_none());
}

#[test]
fn merge_follows_class_inline_precedence_and_exists_without_any_class_record() {
    use crate::StyleMergeSource;
    let mut engine = scene();
    engine.select_style_class_capture(Some(handle(2))).expect("select");
    // First publication after selecting is inline-only: no class record at all.
    engine
        .apply_batch(&batch(
            2,
            vec![Mutation::SetStyle {
                handle: handle(2),
                name: text("background"),
                value: sytui_protocol::PropertyValue::Text(text("truecolor:010203")),
            }],
        ))
        .expect("inline style");
    assert!(class_of(&engine).is_none());
    let capture = engine.style_class_capture().expect("merge-only capture");
    let merge = capture.merge().expect("merge");
    assert_eq!(merge.transaction().get(), 2);
    let sources = |engine: &Engine| {
        engine
            .style_class_capture()
            .and_then(|capture| capture.merge())
            .map(|merge| {
                merge
                    .inspection()
                    .entries()
                    .iter()
                    .map(|entry| (entry.name().to_owned(), entry.source()))
                    .collect::<Vec<_>>()
            })
            .expect("merge")
    };
    assert_eq!(sources(&engine), vec![("background".to_owned(), StyleMergeSource::Inline)]);

    engine.apply_batch(&batch(3, vec![classes(2, "bg-red gap-2")])).expect("classes");
    assert_eq!(
        sources(&engine),
        vec![
            ("background".to_owned(), StyleMergeSource::InlineOverClass),
            ("gap".to_owned(), StyleMergeSource::Class),
        ]
    );
    let capture = engine.style_class_capture().expect("capture");
    assert_eq!(capture.merge().expect("merge").transaction().get(), 3);
    assert_eq!(capture.class().expect("class").transaction().map(TransactionId::get), Some(3));

    // An unrelated batch neither changes the merge nor restamps it.
    engine.apply_batch(&batch(4, vec![classes(3, "p-1")])).expect("other node");
    let capture = engine.style_class_capture().expect("capture");
    assert_eq!(capture.merge().expect("merge").transaction().get(), 3);
    assert_eq!(capture.class().expect("class").transaction().map(TransactionId::get), Some(3));
}

#[test]
fn token_variants_report_which_authored_tokens_survived() {
    let mut engine = scene();
    engine.select_style_class_capture(Some(handle(2))).expect("select");
    engine
        .apply_batch(&batch(2, vec![classes(2, "p-1 hover:bg-red focus:bg-blue")]))
        .expect("classes");
    let class = class_of(&engine).expect("class");
    let tokens = class.variants().variants();
    assert_eq!(tokens.len(), 3);
    assert_eq!(tokens.iter().map(|token| token.ordinal()).collect::<Vec<_>>(), vec![0, 1, 2]);
    assert!(tokens[0].is_active(), "an unprefixed token is always present");
    assert!(!tokens[1].is_active() && !tokens[2].is_active(), "no state evidence supplied");
    assert_eq!(tokens[1].reason_code(), Some("predicate-inactive"));
    assert!(format!("{tokens:?}").contains("hover") || tokens[1].code() == "hover");
}

#[test]
fn projection_plan_is_exact_for_the_built_projection_and_refuses_an_under_promising_plan() {
    let mut engine = scene();
    engine.select_style_class_capture(Some(handle(2))).expect("select");
    engine.apply_batch(&batch(2, vec![classes(2, "p-2 bg-red-500 w-4")])).expect("classes");
    let class = class_of(&engine).expect("class");
    let plan = class.projection_plan().expect("plan");
    let built = class.build_projection(plan).expect("projection");
    assert_eq!(built.properties().len(), plan.properties());
    assert_eq!(built.checked_heap_bytes(), Some(plan.heap_bytes()), "plan equals built heap");
    let catalog = crate::canonical_style_catalog().expect("catalog");
    assert_eq!(
        built,
        crate::inspect_style_program(catalog, class.captured_program()).expect("inspection"),
        "the public inspector shares the same walk"
    );
    for reduced in [
        plan.reduced_for_test(plan.properties() - 1, plan.heap_bytes()),
        plan.reduced_for_test(plan.properties(), plan.heap_bytes() - 1),
    ] {
        let error =
            class.build_projection(reduced).expect_err("an under-promising plan is refused");
        assert_eq!(error.kind(), crate::StyleInspectionErrorKind::LimitExceeded);
    }
}
