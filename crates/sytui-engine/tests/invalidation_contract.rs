#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{DirtyFlags, Engine};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch, NodeGeneration,
    NodeId, PropertyValue, SessionId, TransactionId,
};

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES).expect("text")
}

fn batch(transaction: u64, operations: Vec<Mutation>) -> MutationBatch {
    let mut operations = operations;
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch")
}

fn tree() -> (Engine, HostHandle, HostHandle, HostHandle, HostHandle) {
    let root = handle(1);
    let view = handle(2);
    let text_node = handle(3);
    let sibling = handle(4);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(
            1,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: view, parent: root },
                Mutation::CreateText { handle: text_node, parent: view, text: text("stable") },
                Mutation::CreateView { handle: sibling, parent: root },
            ],
        ))
        .expect("tree");
    (engine, root, view, text_node, sibling)
}

#[test]
fn text_invalidation_propagates_only_affected_categories_and_ancestors() {
    let (mut engine, root, view, text_node, sibling) = tree();
    engine.clear_all_dirty();
    let before = engine.revision();

    engine
        .apply_batch(&batch(
            2,
            vec![Mutation::SetText { handle: text_node, text: text("changed") }],
        ))
        .expect("text update");

    assert_eq!(engine.revision(), before + 1);
    let text_dirty = engine.dirty(text_node).expect("text dirty");
    assert!(text_dirty.flags().contains(DirtyFlags::TEXT));
    assert!(text_dirty.flags().contains(DirtyFlags::LAYOUT));
    assert!(text_dirty.flags().contains(DirtyFlags::PAINT));
    assert!(text_dirty.flags().contains(DirtyFlags::SEMANTICS));
    assert!(text_dirty.flags().contains(DirtyFlags::HIT_TEST));
    let ancestor_dirty = engine.dirty(view).expect("view dirty");
    assert!(!ancestor_dirty.flags().contains(DirtyFlags::TEXT));
    assert!(ancestor_dirty.flags().contains(DirtyFlags::LAYOUT));
    assert!(engine.dirty(root).expect("root dirty").is_dirty());
    assert!(engine.dirty(sibling).expect("sibling clean").flags().is_empty());
    assert_eq!(engine.dirty_nodes(DirtyFlags::TEXT), vec![text_node]);
}

#[test]
fn text_properties_invalidate_rendered_text_categories_on_node_and_ancestors() {
    const NODE_FLAGS: DirtyFlags = DirtyFlags::TEXT
        .union(DirtyFlags::LAYOUT)
        .union(DirtyFlags::PAINT)
        .union(DirtyFlags::SEMANTICS)
        .union(DirtyFlags::HIT_TEST);
    const ANCESTOR_FLAGS: DirtyFlags = NODE_FLAGS.difference(DirtyFlags::TEXT);
    let (mut engine, root, view, _text_node, sibling) = tree();
    let assert_flags = |engine: &Engine| {
        assert_eq!(engine.dirty(view).expect("view dirty").flags(), NODE_FLAGS);
        assert_eq!(engine.dirty(root).expect("root dirty").flags(), ANCESTOR_FLAGS);
        assert!(engine.dirty(sibling).expect("sibling clean").flags().is_empty());
        assert_eq!(engine.dirty_nodes(DirtyFlags::TEXT), vec![view]);
    };

    for (transaction, name) in [(2, "text"), (3, "text-content")] {
        engine.clear_all_dirty();
        engine
            .apply_batch(&batch(
                transaction,
                vec![Mutation::SetProperty {
                    handle: view,
                    name: text(name),
                    value: PropertyValue::Text(text("changed")),
                }],
            ))
            .expect("text property update");
        assert_flags(&engine);

        engine.clear_all_dirty();
        engine
            .apply_batch(&batch(
                transaction + 10,
                vec![Mutation::RemoveProperty { handle: view, name: text(name) }],
            ))
            .expect("text property removal");
        assert_flags(&engine);
    }
}

#[test]
fn clearing_is_category_scoped_and_does_not_rewind_revisions() {
    let (mut engine, _root, _view, text_node, _sibling) = tree();
    let revision = engine.revision();
    let before = engine.dirty(text_node).expect("dirty state");
    assert_eq!(before.revision(), revision);

    engine
        .clear_dirty(text_node, DirtyFlags::TEXT | DirtyFlags::PAINT)
        .expect("clear selected categories");
    let selected = engine.dirty(text_node).expect("selected state");
    assert!(!selected.flags().contains(DirtyFlags::TEXT));
    assert!(!selected.flags().contains(DirtyFlags::PAINT));
    assert!(selected.flags().contains(DirtyFlags::LAYOUT));
    assert_eq!(selected.text_revision(), revision);
    assert_eq!(selected.paint_revision(), revision);

    engine.clear_all_dirty();
    assert!(engine.dirty(text_node).expect("cleared state").flags().is_empty());
    assert_eq!(engine.revision(), revision);
}

#[test]
fn equal_mutations_and_commit_only_batches_are_noops() {
    let (mut engine, _root, _view, text_node, _sibling) = tree();
    engine.clear_all_dirty();
    let revision = engine.revision();

    engine
        .apply_batch(&batch(2, vec![Mutation::SetText { handle: text_node, text: text("stable") }]))
        .expect("equal text update");
    assert_eq!(engine.revision(), revision);
    assert_eq!(engine.dirty_nodes(DirtyFlags::ALL).len(), 0);

    engine.apply_batch(&batch(3, Vec::new())).expect("commit-only batch");
    assert_eq!(engine.revision(), revision);
    assert_eq!(engine.dirty_nodes(DirtyFlags::ALL).len(), 0);
}
