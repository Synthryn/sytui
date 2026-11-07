#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! A scene that shrinks is diffed against the previous frame, never repainted
//! from an empty baseline: a terminal that retains images frees every one of
//! them on a full clear.

use sytui_engine::{CellRole, DiffOperation, Engine, FramePipelineOptions, LayoutViewport};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, SessionId, TransactionId,
};

const COLUMNS: u16 = 12;
const ROWS: u32 = 4;

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn row(node: u64, text: &str) -> [Mutation; 2] {
    [
        Mutation::CreateText {
            handle: handle(node),
            parent: handle(1),
            text: BoundedText::try_from_str(text, MAX_TEXT_BYTES).expect("text"),
        },
        Mutation::Append { parent: handle(1), child: handle(node) },
    ]
}

fn batch(transaction: u64, mut operations: Vec<Mutation>) -> MutationBatch {
    operations.push(Mutation::Commit { transaction: TransactionId::new(transaction).expect("tx") });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch")
}

fn frame(engine: &mut Engine) -> sytui_engine::CommittedFrame {
    frame_with_cursor(engine, true)
}

fn frame_with_cursor(engine: &mut Engine, cursor: bool) -> sytui_engine::CommittedFrame {
    engine.layout(LayoutViewport { columns: u32::from(COLUMNS), rows: ROWS }).expect("layout");
    let mut options = FramePipelineOptions::new(COLUMNS);
    options.ansi.capabilities.cursor = cursor;
    engine.commit_frame_with_options(options).expect("frame")
}

#[test]
fn removed_rows_are_cleared_by_a_sparse_diff_without_a_screen_clear() {
    let mut engine = Engine::new();
    let mut operations = vec![Mutation::CreateRoot { handle: handle(1) }];
    for (node, text) in [(2, "alpha"), (3, "bravo"), (4, "charlie")] {
        operations.extend(row(node, text));
    }
    engine.apply_batch(&batch(1, operations)).expect("scene");
    let first = frame(&mut engine);
    assert_eq!(first.screen().text_at(2, 0), Some("c"));

    engine
        .apply_batch(&batch(
            2,
            vec![Mutation::Delete { handle: handle(3) }, Mutation::Delete { handle: handle(4) }],
        ))
        .expect("shrink");
    let second = frame(&mut engine);

    assert_eq!(second.screen().cell(1, 0).expect("cell").role(), CellRole::Empty);
    assert_eq!(second.screen().cell(2, 0).expect("cell").role(), CellRole::Empty);
    let ansi = String::from_utf8_lossy(second.ansi().bytes()).into_owned();
    assert!(!ansi.contains("\x1b[2J"), "a shrink never clears the screen: {ansi:?}");
    let cleared_rows = second
        .diff()
        .operations()
        .iter()
        .filter_map(|operation| match operation {
            DiffOperation::ReplaceSpan(replacement) if replacement.new.is_none() => {
                Some(replacement.row)
            }
            _ => None,
        })
        .collect::<std::collections::BTreeSet<_>>();
    assert!(cleared_rows.contains(&1) && cleared_rows.contains(&2), "{cleared_rows:?}");
}

#[test]
fn a_cursorless_route_still_blanks_the_removed_rows_without_a_screen_clear() {
    let mut engine = Engine::new();
    let mut operations = vec![Mutation::CreateRoot { handle: handle(1) }];
    for (node, text) in [(2, "alpha"), (3, "bravo"), (4, "charlie")] {
        operations.extend(row(node, text));
    }
    engine.apply_batch(&batch(1, operations)).expect("scene");
    let first = frame_with_cursor(&mut engine, false);
    assert_eq!(first.screen().text_at(2, 0), Some("c"));

    engine
        .apply_batch(&batch(
            2,
            vec![Mutation::Delete { handle: handle(3) }, Mutation::Delete { handle: handle(4) }],
        ))
        .expect("shrink");
    let second = frame_with_cursor(&mut engine, false);

    assert_eq!(second.screen().cell(1, 0).expect("cell").role(), CellRole::Empty);
    let ansi = String::from_utf8_lossy(second.ansi().bytes()).into_owned();
    assert!(!ansi.contains("\x1b[2J"), "a shrink never clears the screen: {ansi:?}");
    assert!(
        !second.ansi().bytes().is_empty() && !ansi.contains("charlie") && !ansi.contains("bravo"),
        "the removed rows are repainted blank on a cursorless route: {ansi:?}"
    );
}
