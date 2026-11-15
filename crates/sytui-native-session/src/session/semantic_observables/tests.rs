use super::*;

use crate::BindingErrorKind;
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch, NodeGeneration, NodeId,
    PropertyValue, SessionId, TransactionId,
};

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn bounded_text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("bounded text")
}

fn apply(engine: &mut Engine, mut operations: Vec<Mutation>, transaction: u64) {
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch");
    engine.apply_batch(&batch).expect("batch applies");
}

fn clipped_scene(text_nodes: usize) -> Engine {
    let root = handle(1);
    let clipped = handle(2);
    let mut engine = Engine::new();
    apply(
        &mut engine,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: clipped, parent: root },
            Mutation::SetStyle {
                handle: clipped,
                name: bounded_text("overflow"),
                value: PropertyValue::Text(bounded_text("hidden")),
            },
            Mutation::SetStyleClasses { handle: clipped, source: bounded_text("p-1 p-1") },
            Mutation::Append { parent: root, child: clipped },
        ],
        1,
    );

    let text = bounded_text(&"x".repeat(MAX_TEXT_BYTES as usize));
    let ids = (3..3 + text_nodes as u64).collect::<Vec<_>>();
    for (batch_index, chunk) in ids.chunks(12).enumerate() {
        let mut operations = Vec::with_capacity(chunk.len() * 3);
        for id in chunk {
            let child = handle(*id);
            operations.extend([
                Mutation::CreateText { handle: child, parent: clipped, text: text.clone() },
                Mutation::SetProperty {
                    handle: child,
                    name: bounded_text("semanticRole"),
                    value: PropertyValue::Text(bounded_text("button")),
                },
                Mutation::Append { parent: clipped, child },
            ]);
        }
        apply(&mut engine, operations, batch_index as u64 + 2);
    }
    engine
}

fn class_heavy_scene(class_nodes: usize) -> Engine {
    let root = handle(1);
    let mut engine = Engine::new();
    apply(&mut engine, vec![Mutation::CreateRoot { handle: root }], 1);

    // `w-1` is a single declaration; shorthands such as `p-1` expand fivefold and would
    // hit the declaration limit before the snapshot text budget under test.
    let source = std::iter::repeat_n("w-1", 256).collect::<Vec<_>>().join(" ");
    let classes = bounded_text(&source);
    let ids = (2..2 + class_nodes as u64).collect::<Vec<_>>();
    for (batch_index, chunk) in ids.chunks(24).enumerate() {
        let mut operations = Vec::with_capacity(chunk.len() * 3);
        for id in chunk {
            let child = handle(*id);
            operations.extend([
                Mutation::CreateView { handle: child, parent: root },
                Mutation::SetStyleClasses { handle: child, source: classes.clone() },
                Mutation::Append { parent: root, child },
            ]);
        }
        apply(&mut engine, operations, batch_index as u64 + 2);
    }
    engine
}

#[test]
fn aggregate_clipped_text_is_rejected_before_snapshot_construction() {
    let engine = clipped_scene(22);

    let error = authority_snapshot(&engine, 3, &CommitContext::default(), None)
        .expect_err("aggregate snapshot text exceeds its budget");

    assert_eq!(error.kind(), BindingErrorKind::InvalidState);
    assert!(error.message().contains("native authority snapshot text exceeds"));
}

#[test]
fn repeated_class_tokens_are_charged_per_retained_occurrence() {
    let engine = class_heavy_scene(2);

    let error = preflight_authority_snapshot(&engine, 1_000)
        .expect_err("repeated class strings exceed the snapshot budget");

    assert_eq!(error.kind(), BindingErrorKind::InvalidState);
    assert!(error.message().contains("native authority snapshot text exceeds"));
}

#[test]
fn retained_snapshot_text_stays_within_budget() {
    let engine = clipped_scene(1);

    let snapshot =
        authority_snapshot(&engine, 2, &CommitContext::default(), None).expect("bounded snapshot");
    let text_bytes = snapshot.text_bytes();

    assert_eq!(text_bytes, MAX_TEXT_BYTES as usize * 3 + 6);
    assert_eq!(text_bytes, snapshot.recount_text_bytes());
    assert_eq!(snapshot.to_native().style.classes, ["p-1", "p-1"]);
    assert!(text_bytes <= MAX_AUTHORITY_SNAPSHOT_TEXT_BYTES);
}

#[test]
fn fallback_text_is_display_only_without_duplicate_semantics_or_tab_stops() {
    let mut engine = Engine::new();
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::CreateView { handle: handle(3), parent: handle(2) },
        Mutation::CreateText {
            handle: handle(4),
            parent: handle(3),
            text: bounded_text("duplicate"),
        },
        Mutation::SetProperty {
            handle: handle(3),
            name: bounded_text("cellFallback"),
            value: PropertyValue::Bool(true),
        },
    ];
    for id in [2, 3, 4] {
        operations.extend([
            Mutation::SetProperty {
                handle: handle(id),
                name: bounded_text("semanticRole"),
                value: PropertyValue::Text(bounded_text("button")),
            },
            Mutation::SetStyle {
                handle: handle(id),
                name: bounded_text("focusable"),
                value: PropertyValue::Bool(true),
            },
        ]);
    }
    apply(&mut engine, operations, 1);
    assert!(focusable_node(&engine, handle(2)));
    assert!(!focusable_node(&engine, handle(3)));
    assert!(!focusable_node(&engine, handle(4)));
    let snapshot = authority_snapshot(&engine, 1, &CommitContext::default(), None)
        .expect("snapshot")
        .to_native();
    assert_eq!(snapshot.focus.order, ["2"]);
    assert!(snapshot.semantic_snapshot.nodes.iter().all(|node| node.id != "3" && node.id != "4"));
    assert!(
        snapshot
            .semantic_snapshot
            .textual_projection
            .iter()
            .all(|text| !text.text.contains("duplicate"))
    );
}

#[test]
fn text_updates_patch_to_exactly_the_rebuilt_snapshot() {
    let mut engine = Engine::new();
    apply(
        &mut engine,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::CreateView { handle: handle(2), parent: handle(1) },
            Mutation::CreateText { handle: handle(3), parent: handle(2), text: bounded_text("a") },
            Mutation::CreateText { handle: handle(4), parent: handle(2), text: bounded_text("b") },
            Mutation::SetProperty {
                handle: handle(2),
                name: bounded_text("semanticRole"),
                value: PropertyValue::Text(bounded_text("button")),
            },
            Mutation::SetProperty {
                handle: handle(3),
                name: bounded_text("semanticRole"),
                value: PropertyValue::Text(bounded_text("textbox")),
            },
            Mutation::SetProperty {
                handle: handle(3),
                name: bounded_text("semanticValue"),
                value: PropertyValue::Text(bounded_text("old value")),
            },
            Mutation::SetStyle {
                handle: handle(3),
                name: bounded_text("focusable"),
                value: PropertyValue::Bool(true),
            },
            Mutation::Append { parent: handle(2), child: handle(3) },
            Mutation::Append { parent: handle(2), child: handle(4) },
        ],
        1,
    );
    let context = CommitContext::default();
    let before = authority_snapshot(&engine, 1, &context, Some(handle(3))).expect("snapshot");

    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetText { handle: handle(3), text: bounded_text("a longer text") },
            Mutation::SetText { handle: handle(4), text: bounded_text("c") },
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ],
    )
    .expect("batch");
    assert_eq!(patchable_batch(&batch), Some(PatchableBatch::Text));
    engine.apply_batch(&batch).expect("batch applies");

    let patched =
        before.patched(&engine, 2, &context, Some(handle(3))).expect("patch").expect("patchable");
    let rebuilt = authority_snapshot(&engine, 2, &context, Some(handle(3))).expect("rebuilt");
    assert_eq!(format!("{:?}", patched.to_native()), format!("{:?}", rebuilt.to_native()));
    assert_eq!(patched.text_bytes(), rebuilt.text_bytes());
    assert_eq!(patched.text_bytes(), patched.recount_text_bytes());
    assert_ne!(patched.text_bytes(), before.text_bytes());
}

#[test]
fn batches_that_change_observables_are_not_patchable() {
    let kind = |other: Mutation| {
        let batch = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::SetText { handle: handle(3), text: bounded_text("x") },
                other,
                Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
            ],
        )
        .expect("batch");
        patchable_batch(&batch)
    };
    let property = |name: &str| Mutation::SetProperty {
        handle: handle(3),
        name: bounded_text(name),
        value: PropertyValue::Integer(1),
    };
    assert_eq!(kind(property("offsetRow")), Some(PatchableBatch::Layout));
    assert_eq!(
        kind(Mutation::RetirePrograms { program_ids: vec![1] }),
        Some(PatchableBatch::Layout)
    );
    // Any other property may be a role, a name, a route or the cell fallback mark.
    assert_eq!(kind(property("semanticRole")), None);
    assert_eq!(
        kind(Mutation::RemoveProperty { handle: handle(3), name: bounded_text("offsetRow") }),
        None
    );
    assert_eq!(
        kind(Mutation::SetStyleClasses { handle: handle(3), source: bounded_text("p-1") }),
        None
    );
    assert_eq!(
        kind(Mutation::SetStyle {
            handle: handle(3),
            name: bounded_text("focusable"),
            value: PropertyValue::Bool(true),
        }),
        None
    );
}
