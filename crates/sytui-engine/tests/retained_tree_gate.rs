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
        .chunks_exact(2)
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
