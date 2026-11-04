use super::Engine;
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

fn transaction(engine: &Engine) -> u64 {
    engine.style_class_capture().expect("capture").transaction().expect("stamped").get()
}

#[test]
fn disabled_capture_never_compiles_or_retains_anything() {
    let mut engine = scene();
    let before = crate::style_cache::captured_compile_count_for_test();
    engine.apply_batch(&batch(2, vec![classes(2, "p-2 bg-red-500")])).expect("classes");
    assert_eq!(crate::style_cache::captured_compile_count_for_test(), before);
    assert!(engine.style_class_capture().is_none());
    assert!(engine.style_class_capture_target().is_none());
}

#[test]
fn selecting_is_not_retroactive_and_the_next_lowering_captures_equal_values() {
    let mut engine = scene();
    engine.apply_batch(&batch(2, vec![classes(2, "p-2 bg-red-500")])).expect("classes");
    engine.select_style_class_capture(Some(handle(2))).expect("select");
    assert_eq!(engine.style_class_capture_target(), Some(handle(2)));
    assert!(engine.style_class_capture().is_none(), "no retroactive capture");

    engine.apply_batch(&batch(3, vec![classes(2, "p-2 bg-red-500")])).expect("same source");
    let first = engine.style_class_capture().expect("captured despite equal value");
    assert_eq!(first.handle(), handle(2));
    assert_eq!(first.transaction().map(TransactionId::get), Some(3));
    let (first_program, first_revision) = (first.program(), first.revision());
    assert!(first.captured_program().winner_capture().is_some());

    engine.apply_batch(&batch(4, vec![classes(2, "p-2 bg-red-500")])).expect("again");
    let second = engine.style_class_capture().expect("replaced");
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
    let view = engine.style_class_capture().expect("capture");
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
    assert!(engine.style_class_capture().is_none());
}

#[test]
fn failed_batches_preserve_the_committed_capture() {
    let mut engine = scene();
    engine.select_style_class_capture(Some(handle(2))).expect("select");
    engine.apply_batch(&batch(2, vec![classes(2, "p-2")])).expect("capture");
    let program = engine.style_class_capture().expect("capture").program();
    let result = engine.apply_batch(&batch(
        3,
        vec![classes(2, "p-4 bg-red-500"), classes(2, "definitely-not-a-utility")],
    ));
    assert!(result.is_err());
    let kept = engine.style_class_capture().expect("committed capture survives");
    assert_eq!(kept.program(), program);
    assert_eq!(transaction(&engine), 2);
}

#[test]
fn selection_changes_disable_removal_and_stale_handles_clear_or_refuse() {
    let mut engine = scene();
    engine.select_style_class_capture(Some(handle(2))).expect("select");
    engine.apply_batch(&batch(2, vec![classes(2, "p-2")])).expect("capture");
    assert!(engine.style_class_capture().is_some());

    engine.select_style_class_capture(Some(handle(3))).expect("switch");
    assert!(engine.style_class_capture().is_none(), "switching clears the record");
    engine.apply_batch(&batch(3, vec![classes(3, "p-3")])).expect("capture other");
    assert!(engine.style_class_capture().is_some());
    engine.select_style_class_capture(None).expect("disable");
    assert!(engine.style_class_capture().is_none());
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
    assert!(engine.style_class_capture().is_none());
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
    assert!(engine.style_class_capture().is_none(), "a recreated node is never captured");
    assert!(engine.select_style_class_capture(Some(handle(3))).is_err(), "old generation is stale");
}

#[test]
fn reparenting_the_selected_node_refreshes_its_capture() {
    let mut engine = scene();
    engine.select_style_class_capture(Some(handle(3))).expect("select");
    engine.apply_batch(&batch(2, vec![classes(3, "p-3")])).expect("capture");
    let before = engine.style_class_capture().expect("capture").program();
    engine
        .apply_batch(&batch(
            3,
            vec![
                Mutation::Remove { parent: handle(1), child: handle(3) },
                Mutation::Append { parent: handle(2), child: handle(3) },
            ],
        ))
        .expect("reparent");
    let after = engine.style_class_capture().expect("refreshed");
    assert_ne!(after.program(), before);
    assert_eq!(after.transaction().map(TransactionId::get), Some(3));
}

#[test]
fn emptying_the_class_list_clears_the_record() {
    let mut engine = scene();
    engine.select_style_class_capture(Some(handle(2))).expect("select");
    engine.apply_batch(&batch(2, vec![classes(2, "p-2")])).expect("capture");
    engine.apply_batch(&batch(3, vec![classes(2, "")])).expect("clear classes");
    assert!(engine.style_class_capture().is_none());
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
    let record_bytes = engine
        .style_class_capture()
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

    assert!(engine.style_class_capture().is_none());
}
