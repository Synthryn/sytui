#![expect(
    clippy::expect_used,
    reason = "The conformance fixture uses immediate-failure setup assertions."
)]

use sytui_engine::{Engine, LayoutViewport, Runtime, RuntimeErrorKind};
use sytui_protocol::MutationBatch;

// This is the same complete scene batch emitted by the Node host retained-tree
// fixture.  Keeping the bytes here proves the direct Rust API consumes the
// existing semantic boundary rather than a frontend-only representation.
const NODE_INITIAL_FRAME: &str = "5359544d000001000400010100000000000000010000000000000001000000000000000301000000000000000200000000000000020000000000000001000000000000000100000000000000010000000000000005000000726561647905010000000000000001000000000000000100000000000000010000000000000002000000000000000200000000000000070100000000000000";

fn decode_hex(hex: &str) -> Vec<u8> {
    assert_eq!(hex.len() % 2, 0);
    hex.as_bytes()
        .chunks_exact(2)
        .map(|pair| {
            u8::from_str_radix(std::str::from_utf8(pair).expect("fixture is UTF-8"), 16)
                .expect("fixture is hexadecimal")
        })
        .collect()
}

#[test]
fn direct_runtime_matches_headless_node_batch_and_frame() {
    let bytes = decode_hex(NODE_INITIAL_FRAME);
    let batch = MutationBatch::decode(&bytes).expect("Node fixture is valid");
    let mut runtime = Runtime::new();
    let domain = runtime.create_domain().expect("domain");
    let session = runtime.create_session(domain).expect("session");

    runtime.submit_bytes(session, &bytes).expect("direct Rust submission");
    let event = runtime
        .drain_events(session, 1)
        .expect("direct event drain")
        .pop()
        .expect("one completion event");

    let mut expected_engine = Engine::new();
    expected_engine.apply_batch(&batch).expect("headless submission");
    expected_engine.layout(LayoutViewport { columns: 80, rows: 24 }).expect("headless layout");
    let expected = expected_engine.commit_frame(80).expect("headless frame");
    assert_eq!(event.frame(), &expected);
    assert_eq!(
        runtime.drain_output(session, usize::MAX).expect("output drain"),
        event.frame().ansi().bytes()
    );
}

#[test]
fn stale_handles_are_rejected_without_exposing_scene_mutation() {
    let mut runtime = Runtime::new();
    let domain = runtime.create_domain().expect("domain");
    let session = runtime.create_session(domain).expect("session");
    assert!(runtime.session_id(session).expect("session identity").get() > 0);

    runtime.close_domain(domain).expect("close domain");
    let error = runtime
        .submit_bytes(session, &decode_hex(NODE_INITIAL_FRAME))
        .expect_err("closed session must reject stale handle");
    assert_eq!(error.kind(), RuntimeErrorKind::InvalidHandle);
}
