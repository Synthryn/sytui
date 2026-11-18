use sytui_engine::Engine;
use sytui_protocol::{MutationBatch, TransactionId};

// These vectors are emitted by HostIdentityReconciler for a root with one
// keyed text child, then a text-only update. Keeping both frames here proves
// that the TS identity table and Rust retained storage share the same bytes.
const TS_INITIAL_FRAME: &str = "5359544d000001000400010100000000000000010000000000000001000000000000000301000000000000000200000000000000020000000000000001000000000000000100000000000000010000000000000005000000726561647905010000000000000001000000000000000100000000000000010000000000000002000000000000000200000000000000070100000000000000";
const TS_UPDATE_FRAME: &str = "5359544d000001000200040100000000000000020000000000000002000000000000000700000075706461746564070200000000000000";

#[expect(
    clippy::expect_used,
    reason = "The fixture is test-owned data; malformed hex is a test author error."
)]
fn decode_hex(hex: &str) -> Vec<u8> {
    assert_eq!(hex.len() % 2, 0);
    hex.as_bytes()
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| {
            u8::from_str_radix(std::str::from_utf8(pair).expect("hex is UTF-8"), 16)
                .expect("hex byte")
        })
        .collect()
}

#[test]
fn ts_identity_frames_apply_incrementally_to_retained_storage() {
    let initial = MutationBatch::decode(&decode_hex(TS_INITIAL_FRAME)).expect("initial frame");
    let update = MutationBatch::decode(&decode_hex(TS_UPDATE_FRAME)).expect("update frame");
    let mut engine = Engine::new();

    engine.apply_batch(&initial).expect("initial frame applies");
    assert_eq!(engine.node_count(), 2);
    assert_eq!(engine.revision(), 1);
    assert_eq!(engine.last_transaction().map(TransactionId::get), Some(1));

    let root = engine.roots().into_iter().next().expect("root retained");
    let root_snapshot = engine.node(root).expect("root snapshot");
    assert_eq!(root_snapshot.children().len(), 1);
    let text = root_snapshot.children()[0];
    assert_eq!(engine.node(text).expect("text snapshot").text(), Some("ready"));

    engine.apply_batch(&update).expect("update frame applies");
    assert_eq!(engine.node_count(), 2);
    assert_eq!(engine.revision(), 2);
    assert_eq!(engine.last_transaction().map(TransactionId::get), Some(2));
    assert_eq!(engine.node(text).expect("updated snapshot").text(), Some("updated"));
}

#[test]
fn borrowed_node_views_preserve_identity_and_reject_stale_or_foreign_handles() {
    use sytui_engine::NodeKind;
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, CallbackToken, HostHandle, Mutation,
        NodeGeneration, NodeId, PropertyValue, SessionId,
    };
    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::decode(&decode_hex(TS_INITIAL_FRAME)).expect("initial"))
        .expect("apply");
    let root = engine.roots()[0];
    let child = HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(2).expect("node"),
        NodeGeneration::new(2).expect("generation"),
    );
    engine
        .apply_batch(
            &MutationBatch::new(
                CURRENT_PROTOCOL_REVISION,
                vec![
                    Mutation::CallbackToken {
                        handle: child,
                        token: CallbackToken::new(9).expect("token"),
                    },
                    Mutation::SetStyle {
                        handle: child,
                        name: BoundedText::try_from_str("gradient", 100).expect("name"),
                        value: PropertyValue::Gradient(None),
                    },
                    Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
                ],
            )
            .expect("batch"),
        )
        .expect("update");
    let view = engine.node_ref(child).expect("borrowed child");
    assert_eq!(view.kind(), NodeKind::Text);
    assert_eq!(view.parent(), Some(root));
    assert_eq!(view.text(), Some("ready"));
    assert_eq!(view.callback_token().map(CallbackToken::get), Some(9));
    assert_eq!(view.styles().get("gradient"), Some(&PropertyValue::Gradient(None)));
    assert_eq!(engine.node_ref(root).expect("root").children_ids(), &[child.node()]);
    let stale = HostHandle::new(
        child.session(),
        child.node(),
        NodeGeneration::new(1).expect("old generation"),
    );
    let foreign = HostHandle::new(
        SessionId::new(2).expect("foreign session"),
        child.node(),
        child.generation(),
    );
    engine.node_ref(stale).unwrap_err();
    engine.node_ref(foreign).unwrap_err();
    engine
        .apply_batch(
            &MutationBatch::new(
                CURRENT_PROTOCOL_REVISION,
                vec![
                    Mutation::Delete { handle: child },
                    Mutation::Commit { transaction: TransactionId::new(3).expect("transaction") },
                ],
            )
            .expect("delete batch"),
        )
        .expect("delete");
    engine.node_ref(child).unwrap_err();
}

#[test]
fn rich_resident_measure_includes_inline_and_effective_map_owners() {
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, Mutation, PropertyValue, StyleGradientStop,
        StyleGradientValue, StylePaintColor,
    };
    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::decode(&decode_hex(TS_INITIAL_FRAME)).expect("initial"))
        .expect("apply");
    assert_eq!(engine.rich_style_resident_bytes().expect("empty measure"), 0);
    let root = engine.roots()[0];
    let gradient = StyleGradientValue::new(vec![
        StyleGradientStop::new(0, StylePaintColor::Ansi16(12)).expect("stop"),
    ])
    .expect("gradient");
    engine
        .apply_batch(
            &MutationBatch::new(
                CURRENT_PROTOCOL_REVISION,
                vec![
                    Mutation::SetStyle {
                        handle: root,
                        name: BoundedText::try_from_str("gradient", 100).expect("name"),
                        value: PropertyValue::Gradient(Some(gradient)),
                    },
                    Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
                ],
            )
            .expect("batch"),
        )
        .expect("update");
    let expected = 2
        * (1024
            + core::mem::size_of::<(String, PropertyValue)>()
            + 8
            + core::mem::size_of::<StyleGradientStop>());
    assert_eq!(engine.rich_style_resident_bytes().expect("resident"), expected);
    assert_eq!(engine.rich_style_clone_reservation().expect("clone"), expected);
    engine
        .apply_batch(
            &MutationBatch::new(
                CURRENT_PROTOCOL_REVISION,
                vec![
                    Mutation::RemoveStyle {
                        handle: root,
                        name: BoundedText::try_from_str("gradient", 100).expect("name"),
                    },
                    Mutation::Commit { transaction: TransactionId::new(3).expect("transaction") },
                ],
            )
            .expect("batch"),
        )
        .expect("remove");
    assert_eq!(engine.rich_style_resident_bytes().expect("released measure"), 0);
}
