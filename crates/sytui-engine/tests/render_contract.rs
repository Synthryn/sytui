#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{CJK_WIDE_UNICODE_PROFILE, Engine, NodeKind};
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

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

fn first_frame(value: &str) -> MutationBatch {
    let root = handle(1);
    let view = handle(2);
    let text_node = handle(3);
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: view, parent: root },
            Mutation::CreateText { handle: text_node, parent: view, text: text(value) },
            Mutation::Append { parent: view, child: text_node },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch")
}

#[test]
fn renders_fixed_width_20_column_golden() {
    let mut engine = Engine::new();
    engine.apply_batch(&first_frame("ready")).expect("first frame");

    let frame = engine.render_ansi(20).expect("render");

    assert_eq!(frame.columns(), 20);
    assert_eq!(frame.rows(), 1);
    assert_eq!(frame.as_str(), "\x1b[2J\x1b[Hready               \r\n");
}

#[test]
fn renders_fixed_width_80_updated_golden() {
    let mut engine = Engine::new();
    engine.apply_batch(&first_frame("ready")).expect("first frame");
    let update = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetText { handle: handle(3), text: text("界a") },
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ],
    )
    .expect("update");
    engine.apply_batch(&update).expect("updated frame");

    let frame = engine.render_ansi(80).expect("render");

    assert_eq!(frame.columns(), 80);
    assert_eq!(frame.rows(), 1);
    assert_eq!(frame.as_str(), format!("\x1b[2J\x1b[H界a{}\r\n", " ".repeat(77)));
    assert_eq!(engine.node(handle(3)).expect("text node").kind(), NodeKind::Text);
}

#[test]
fn empty_and_invalid_width_frames_are_deterministic() {
    let engine = Engine::new();
    let empty = engine.render_ansi(20).expect("empty frame");

    assert_eq!(empty.as_str(), "\x1b[2J\x1b[H                    \r\n");
    assert!(engine.render_ansi(0).is_err());
}

#[test]
fn render_uses_the_selected_unicode_profile_for_width_and_safe_controls() {
    let mut engine = Engine::new();
    engine.apply_batch(&first_frame("·界\t\u{1b}")).expect("first frame");

    let frame = engine.render_ansi_with_profile(12, CJK_WIDE_UNICODE_PROFILE).expect("render");

    assert_eq!(frame.as_str(), "\x1b[2J\x1b[H·界    \\x1B\r\n");
}

#[test]
fn render_splits_explicit_hard_breaks_without_emitting_terminal_controls() {
    let mut engine = Engine::new();
    engine.apply_batch(&first_frame("A\r\nB")).expect("first frame");

    let frame = engine.render_ansi(2).expect("render");

    assert_eq!(frame.rows(), 2);
    assert_eq!(frame.as_str(), "\x1b[2J\x1b[HA \r\nB \r\n");

    let mut trailing_engine = Engine::new();
    trailing_engine.apply_batch(&first_frame("A\r\n")).expect("trailing break frame");
    let trailing = trailing_engine.render_ansi(2).expect("trailing break render");
    assert_eq!(trailing.rows(), 1);
    assert_eq!(trailing.as_str(), "\x1b[2J\x1b[HA \r\n");
}
