#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{CellRole, HeadlessEngine, HeadlessError};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, SessionId, TransactionId,
};

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn batch() -> MutationBatch {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::CreateText {
                handle: handle(2),
                parent: handle(1),
                text: BoundedText::try_from_str("headless", MAX_TEXT_BYTES).expect("text"),
            },
            Mutation::Append { parent: handle(1), child: handle(2) },
            Mutation::Commit { transaction: TransactionId::new(7).expect("transaction") },
        ],
    )
    .expect("batch")
}

#[test]
fn protocol_bytes_run_through_cells_and_ansi_without_terminal_or_napi() {
    let bytes = batch().encode().expect("encoded batch");
    let mut engine = HeadlessEngine::new(12, 3);
    engine.apply_bytes(&bytes).expect("headless apply");
    let frame = engine.frame().expect("headless frame");

    assert_eq!(frame.revision(), 1);
    assert_eq!(frame.screen().columns(), 12);
    assert_eq!(frame.screen().text_at(0, 0), Some("h"));
    assert!(frame.ansi().as_str().contains('h'));
}

#[test]
fn headless_frame_preserves_wide_grapheme_cell_ownership() {
    let mut engine = HeadlessEngine::new(12, 3);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::CreateText {
                handle: handle(2),
                parent: handle(1),
                text: BoundedText::try_from_str("界", MAX_TEXT_BYTES).expect("text"),
            },
            Mutation::Append { parent: handle(1), child: handle(2) },
            Mutation::Commit { transaction: TransactionId::new(8).expect("transaction") },
        ],
    )
    .expect("batch");
    engine.apply_batch(&batch).expect("headless apply");

    let frame = engine.frame().expect("headless frame");
    let screen = frame.screen();
    let head = screen.cell(0, 0).expect("wide head");
    let continuation = screen.cell(0, 1).expect("wide continuation");
    assert_eq!(head.role(), CellRole::Head);
    assert_eq!(continuation.role(), CellRole::Continuation { head_column: 0 });
    assert_eq!(head.glyph_id(), continuation.glyph_id());
    assert_eq!(screen.cell_text(head), Some("界"));
}

#[test]
fn headless_frame_rejects_an_empty_viewport_before_building_a_frame() {
    for (columns, rows) in [(0, 3), (12, 0)] {
        let mut engine = HeadlessEngine::new(columns, rows);
        let error = engine.frame().expect_err("an empty viewport must be rejected");
        assert!(
            matches!(error, HeadlessError::Layout(_) | HeadlessError::Frame(_)),
            "{columns}x{rows}: {error:?}"
        );
        assert_eq!(engine.revision(), 0);
    }
}

#[test]
fn headless_frame_lays_out_for_its_viewport_height() {
    let mut engine = HeadlessEngine::new(12, 3);
    engine.apply_batch(&batch()).expect("batch");
    assert_eq!(engine.frame().expect("frame").screen().rows(), 3);
    engine.set_options(sytui_engine::FramePipelineOptions::new(12), 5);
    assert_eq!(engine.frame().expect("taller frame").screen().rows(), 5);
}

#[test]
fn malformed_protocol_bytes_fail_closed_before_engine_mutation() {
    let mut engine = HeadlessEngine::new(12, 3);
    let error = engine.apply_bytes(b"bad").expect_err("invalid bytes");
    assert!(matches!(error, HeadlessError::Protocol(_)));
    assert_eq!(engine.revision(), 0);
    assert!(engine.frame().expect("empty frame").is_noop());
}

#[test]
fn repeated_headless_frame_is_a_deterministic_noop() {
    let mut engine = HeadlessEngine::new(12, 3);
    engine.apply_batch(&batch()).expect("batch");
    let first = engine.frame().expect("first");
    let second = engine.frame().expect("second");
    assert!(!first.is_noop());
    assert!(second.is_noop());
    assert!(second.ansi().bytes().is_empty());
}

#[test]
fn a_cloned_engine_mutates_independently_of_its_origin() {
    let mut origin = HeadlessEngine::new(12, 3);
    origin.apply_batch(&batch()).expect("batch");
    origin.frame().expect("first frame");
    let mut fork = origin.clone();

    let edit = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetText {
                handle: handle(2),
                text: BoundedText::try_from_str("forked", MAX_TEXT_BYTES).expect("text"),
            },
            Mutation::Commit { transaction: TransactionId::new(9).expect("transaction") },
        ],
    )
    .expect("edit");
    fork.apply_batch(&edit).expect("fork edit");

    assert_eq!(fork.frame().expect("fork frame").screen().text_at(0, 0), Some("f"));
    let origin_frame = origin.frame().expect("origin frame");
    assert!(origin_frame.is_noop(), "the origin saw none of the fork's edit");
    assert_eq!(origin_frame.screen().text_at(0, 0), Some("h"));
    assert_eq!(origin.revision() + 1, fork.revision());
}
