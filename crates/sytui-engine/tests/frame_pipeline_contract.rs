#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{AnsiEncodeOptions, Engine, FramePipelineOptions};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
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
fn one_revision_publishes_cells_diff_and_ansi_together() {
    let mut engine = Engine::new();
    engine.apply_batch(&first_frame("ready")).expect("batch");

    let frame = engine.commit_frame(8).expect("frame");
    assert_eq!(frame.revision(), engine.revision());
    assert_eq!(frame.screen().columns(), 8);
    assert!(!frame.diff().is_noop());
    assert!(frame.ansi().as_str().starts_with("\x1b[2J\x1b[H"));
}

#[test]
fn repeated_commit_without_new_revision_is_a_noop() {
    let mut engine = Engine::new();
    engine.apply_batch(&first_frame("ready")).expect("batch");
    let first = engine.commit_frame(8).expect("first frame");
    let second = engine.commit_frame(8).expect("second frame");

    assert_eq!(first.revision(), second.revision());
    assert!(second.is_noop());
    assert!(second.ansi().bytes().is_empty());
    let stats = engine.render_cache_stats();
    assert_eq!(stats.misses, 1);
    assert_eq!(stats.hits, 1);
}

#[test]
fn accepted_update_is_ordered_after_the_previous_committed_screen() {
    let mut engine = Engine::new();
    engine.apply_batch(&first_frame("ready")).expect("batch");
    let first = engine.commit_frame(8).expect("first frame");
    let update = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetText { handle: handle(3), text: text("updated") },
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ],
    )
    .expect("update");
    engine.apply_batch(&update).expect("update applies");
    let second = engine.commit_frame(8).expect("second frame");

    assert!(second.revision() > first.revision());
    assert!(!second.is_noop());
    assert!(second.diff().operation_count() < second.screen().cell_count());
}

#[test]
fn failed_output_build_does_not_replace_the_last_committed_screen() {
    let mut engine = Engine::new();
    engine.apply_batch(&first_frame("ready")).expect("batch");
    let first = engine.commit_frame(8).expect("first frame");
    let update = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetText { handle: handle(3), text: text("changed") },
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ],
    )
    .expect("update");
    engine.apply_batch(&update).expect("update applies");
    let options = FramePipelineOptions {
        columns: 8,
        profile: sytui_engine::default_unicode_profile(),
        ansi: AnsiEncodeOptions { maximum_bytes: 1, ..AnsiEncodeOptions::default() },
    };
    assert!(engine.commit_frame_with_options(options).is_err());

    let recovered = engine.commit_frame(8).expect("rebuild");
    assert!(!recovered.is_noop());
    assert_eq!(first.screen().text_at(0, 0), Some("r"));
    assert_eq!(recovered.screen().text_at(0, 0), Some("c"));
}

#[test]
fn root_text_and_named_emphasis_are_rendered_by_the_native_pipeline() {
    let root = handle(1);
    let emphasis = text("bold");
    let mut engine = Engine::new();
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::SetText { handle: root, text: text("styled") },
            Mutation::SetStyle {
                handle: root,
                name: text("emphasis"),
                value: PropertyValue::Text(emphasis),
            },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    engine.apply_batch(&batch).expect("batch applies");

    let options = FramePipelineOptions {
        columns: 12,
        profile: sytui_engine::default_unicode_profile(),
        ansi: AnsiEncodeOptions {
            capabilities: sytui_engine::AnsiCapabilities::monochrome(),
            ..AnsiEncodeOptions::default()
        },
    };
    let frame = engine.commit_frame_with_options(options).expect("frame");
    assert_eq!(frame.screen().text_at(0, 0), Some("s"));
    assert!(frame.ansi().as_str().contains("\x1b[0;1m"));
    assert!(frame.ansi().as_str().contains('s'));
}
