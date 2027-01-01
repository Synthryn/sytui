use super::*;

use crate::BindingErrorKind;
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, NodeGeneration, PropertyValue, SessionId,
    TransactionId,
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

    let error = bounded_snapshot(&engine, 2, &CommitContext::default(), None, 1_000)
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
    engine.apply_batch(&batch).expect("batch applies");

    let patched =
        before.patched(&engine, 2, &context, Some(handle(3))).expect("patch").expect("patchable");
    let rebuilt = authority_snapshot(&engine, 2, &context, Some(handle(3))).expect("rebuilt");
    assert_eq!(format!("{:?}", patched.to_native()), format!("{:?}", rebuilt.to_native()));
    assert_eq!(patched.text_bytes(), rebuilt.text_bytes());
    assert_ne!(patched.text_bytes(), before.text_bytes());
}

#[test]
fn batches_that_change_routes_or_hit_states_are_told_apart() {
    let batch = |mut operations: Vec<Mutation>| {
        operations
            .push(Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") });
        MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch")
    };
    let patches = |other: Mutation| {
        let edit = Mutation::SetText { handle: handle(3), text: bounded_text("x") };
        let batch = batch(vec![edit, other]);
        assert_eq!(keeps_routes(&batch), keeps_hit_states(&batch));
        keeps_routes(&batch)
    };
    let property = |name: &str| Mutation::SetProperty {
        handle: handle(3),
        name: bounded_text(name),
        value: PropertyValue::Integer(1),
    };
    for name in
        ["offsetRow", "value", "semanticValue", "inputCursor", "inputFocused", "data-hovered"]
    {
        assert!(patches(property(name)), "{name}");
    }
    assert!(patches(Mutation::RemoveProperty {
        handle: handle(3),
        name: bounded_text("inputCursor"),
    }));
    assert!(patches(Mutation::RetirePrograms { program_ids: vec![1] }));
    // Any other property may be a role, a name, a route, a hit state or the cell fallback mark.
    for name in ["semanticRole", "disabled", "hitSlop", "cellFallback", "data-exiting"] {
        assert!(!patches(property(name)), "{name}");
    }
    assert!(!patches(Mutation::SetStyleClasses { handle: handle(3), source: bounded_text("p-1") }));
    assert!(!patches(Mutation::SetStyle {
        handle: handle(3),
        name: bounded_text("focusable"),
        value: PropertyValue::Bool(true),
    }));
    // What a node the batch brings says is not a change of one that was there.
    let create = Mutation::CreateView { handle: handle(4), parent: handle(1) };
    let append = |child| Mutation::Append { parent: handle(1), child: handle(child) };
    let role = Mutation::SetProperty {
        handle: handle(4),
        name: bounded_text("disabled"),
        value: PropertyValue::Bool(true),
    };
    let brought = batch(vec![create.clone(), append(4), role.clone()]);
    assert!(keeps_hit_states(&brought) && !keeps_routes(&brought));
    assert!(keeps_hit_states(&batch(vec![Mutation::Delete { handle: handle(3) }])));
    // One that only changes its place inherits from others there.
    assert!(!keeps_hit_states(&batch(vec![create, append(3)])));
    assert!(!keeps_hit_states(&batch(vec![role])));
}

#[test]
fn typing_patches_the_value_and_its_projection_to_exactly_the_rebuilt_snapshot() {
    let text_property = |name: &str, value: &str| Mutation::SetProperty {
        handle: handle(2),
        name: bounded_text(name),
        value: PropertyValue::Text(bounded_text(value)),
    };
    let mut engine = Engine::new();
    apply(
        &mut engine,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::CreateText { handle: handle(2), parent: handle(1), text: bounded_text("a") },
            text_property("semanticRole", "textbox"),
            text_property("semanticName", "Search"),
            text_property("value", "a"),
        ],
        1,
    );
    let context = CommitContext::default();
    let mut held = authority_snapshot(&engine, 1, &context, None).expect("snapshot");
    // The second step changes the value while the drawn text stays, as a masked field does.
    for (transaction, shown, value) in [(2, "ab", "ab"), (3, "ab", "abc"), (4, "", "")] {
        // A plain field also publishes its value for screen readers, and none while it is empty.
        let published = if value.is_empty() {
            Mutation::RemoveProperty { handle: handle(2), name: bounded_text("semanticValue") }
        } else {
            text_property("semanticValue", value)
        };
        let batch = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::SetText { handle: handle(2), text: bounded_text(shown) },
                text_property("value", value),
                published,
                Mutation::Commit { transaction: TransactionId::new(transaction).expect("id") },
            ],
        )
        .expect("batch");
        engine.apply_batch(&batch).expect("batch applies");
        held = held
            .patched(&engine, transaction, &context, None)
            .expect("patch")
            .expect("typing is patchable");
        let rebuilt = authority_snapshot(&engine, transaction, &context, None).expect("rebuilt");
        assert_eq!(format!("{:?}", held.to_native()), format!("{:?}", rebuilt.to_native()));
        assert_eq!(held.to_native().semantic_snapshot.nodes[0].value.as_deref(), Some(value));
        assert_eq!(held.text_bytes(), rebuilt.text_bytes());
    }
}

/// Deterministic xorshift, so a failing sequence replays.
struct Random(u64);

impl Random {
    fn below(&mut self, bound: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        usize::try_from(self.0 % bound as u64).expect("index")
    }
}

/// One change of a tree whose nodes `live` are known; the tree refuses some.
fn change(random: &mut Random, live: &mut Vec<u64>, last: &mut u64) -> Mutation {
    let node = |random: &mut Random, live: &[u64]| handle(live[random.below(live.len())]);
    let flag = |name: &str, on: bool| (bounded_text(name), PropertyValue::Bool(on));
    let picked = node(random, live);
    let other = node(random, live);
    match random.below(12) {
        0 | 1 => {
            *last += 1;
            live.push(*last);
            Mutation::CreateView { handle: handle(*last), parent: picked }
        }
        2 | 3 => {
            *last += 1;
            live.push(*last);
            let text = bounded_text(&format!("text {last}"));
            Mutation::CreateText { handle: handle(*last), parent: picked, text }
        }
        4 => Mutation::SetText { handle: picked, text: bounded_text(&"x".repeat(random.below(9))) },
        5 => Mutation::Append { parent: picked, child: other },
        6 => Mutation::InsertBefore { parent: picked, child: other, before: node(random, live) },
        7 => Mutation::Remove { parent: picked, child: other },
        8 => Mutation::Delete { handle: picked },
        9 => {
            let (name, value) = flag("focusable", random.below(2) == 0);
            Mutation::SetStyle { handle: picked, name, value }
        }
        10 => {
            let (name, value) = flag("cellFallback", random.below(2) == 0);
            Mutation::SetProperty { handle: picked, name, value }
        }
        _ => Mutation::SetProperty {
            handle: picked,
            name: bounded_text("semanticRole"),
            value: PropertyValue::Text(bounded_text(["button", "textbox", "x"][random.below(3)])),
        },
    }
}

#[test]
fn nodes_that_come_and_go_patch_to_exactly_the_rebuilt_snapshot() {
    let context = CommitContext::default();
    let (mut patches, mut rebuilds, mut shrunk) = (0, 0, 0);
    for seed in 1..=20_u64 {
        let mut random = Random(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        let mut engine = Engine::new();
        apply(&mut engine, vec![Mutation::CreateRoot { handle: handle(1) }], 1);
        let mut held = authority_snapshot(&engine, 1, &context, None).expect("snapshot");
        let (mut live, mut last) = (vec![1], 1);
        for transaction in 2..150 {
            // Several commits of the engine may pass between two snapshots, and a refused change
            // leaves the tree as it was.
            for _ in 0..=random.below(4) {
                let mut operations = vec![change(&mut random, &mut live, &mut last)];
                operations.push(Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                });
                let _refused = MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
                    .is_ok_and(|batch| engine.apply_batch(&batch).is_err());
                live.retain(|id| *id == 1 || engine.node_ref(handle(*id)).is_ok());
            }
            let rebuilt = authority_snapshot(&engine, transaction, &context, None).expect("fresh");
            let before = held.nodes.len();
            held = if let Some(patched) =
                held.patched(&engine, transaction, &context, None).expect("patch")
            {
                patches += 1;
                patched
            } else {
                rebuilds += 1;
                rebuilt.clone()
            };
            shrunk += usize::from(held.nodes.len() < before);
            assert_eq!(
                format!("{:?}", held.to_native()),
                format!("{:?}", rebuilt.to_native()),
                "seed {seed}, transaction {transaction}"
            );
            assert_eq!(held.text_bytes(), rebuilt.text_bytes());
            assert_eq!(held.nodes.len(), rebuilt.nodes.len());
        }
    }
    assert!(patches > 2000 && rebuilds > 10 && shrunk > 50, "{patches} {rebuilds} {shrunk}");
}
