#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use std::fmt::Write as _;

use sytui_engine::{
    CJK_WIDE_UNICODE_PROFILE, CellRole, CommittedFrame, Engine, FramePipelineOptions,
    LayoutViewport, NodeKind, default_unicode_profile, hard_bound, truncate_text, wrap_text,
};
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

/// The committed screen as one string per row; a wide grapheme appears once.
fn screen_rows(frame: &CommittedFrame) -> Vec<String> {
    let screen = frame.screen();
    (0..screen.rows())
        .map(|row| {
            (0..screen.columns())
                .filter(|&column| {
                    screen.cell(row, column).is_some_and(|cell| cell.role() == CellRole::Head)
                })
                .filter_map(|column| screen.text_at(row, column))
                .collect()
        })
        .collect()
}

/// Size the root to the viewport width and lay the tree out; every committed frame needs a
/// current layout, and an unsized root takes its content's single-line width instead.
fn lay_out(engine: &mut Engine, columns: u16, rows: u32) {
    if engine.node(handle(1)).is_ok() {
        let width = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::SetStyle {
                    handle: handle(1),
                    name: text("width"),
                    value: PropertyValue::Integer(i64::from(columns)),
                },
                Mutation::Commit {
                    transaction: TransactionId::new(engine.revision() + 100).expect("transaction"),
                },
            ],
        )
        .expect("width batch");
        engine.apply_batch(&width).expect("root width");
    }
    engine.layout(LayoutViewport { columns: u32::from(columns), rows }).expect("layout");
}

fn committed_rows(value: &str, columns: u16, rows: u32) -> Vec<String> {
    let mut engine = Engine::new();
    engine.apply_batch(&first_frame(value)).expect("first frame");
    lay_out(&mut engine, columns, rows);
    screen_rows(&engine.commit_frame(columns).expect("frame"))
}

#[test]
fn commits_text_from_the_origin_and_updates_it_in_place() {
    let mut engine = Engine::new();
    engine.apply_batch(&first_frame("ready")).expect("first frame");
    lay_out(&mut engine, 20, 1);
    assert_eq!(screen_rows(&engine.commit_frame(20).expect("frame")), ["ready"]);

    let update = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetText { handle: handle(3), text: text("界a") },
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ],
    )
    .expect("update");
    engine.apply_batch(&update).expect("updated frame");

    lay_out(&mut engine, 80, 1);
    assert_eq!(screen_rows(&engine.commit_frame(80).expect("frame")), ["界a"]);
    assert_eq!(engine.node(handle(3)).expect("text node").kind(), NodeKind::Text);
}

#[test]
fn empty_and_invalid_width_frames_are_deterministic() {
    let mut engine = Engine::new();
    lay_out(&mut engine, 20, 1);
    assert_eq!(screen_rows(&engine.commit_frame(20).expect("empty frame")), [""]);
    engine.commit_frame(0).unwrap_err();
}

#[test]
fn committed_text_uses_the_selected_unicode_profile_and_escapes_controls() {
    let mut engine = Engine::new();
    engine.apply_batch(&first_frame("·界\t\u{1b}")).expect("first frame");

    lay_out(&mut engine, 40, 1);
    let frame = engine
        .commit_frame_with_options(
            FramePipelineOptions::new(40).with_profile(CJK_WIDE_UNICODE_PROFILE),
        )
        .expect("frame");
    let rows = screen_rows(&frame);

    // The CJK profile makes "·" two columns wide; the escape byte is shown, not sent.
    assert_eq!(
        frame.screen().cell(0, 1).map(sytui_engine::ScreenCell::role),
        Some(CellRole::Continuation { head_column: 0 })
    );
    assert_eq!(rows[0].trim_end_matches("\\x1B").trim_end(), "·界");
    assert!(rows[0].ends_with("\\x1B"));
    assert!(!rows[0].contains('\u{1b}'));
}

#[test]
fn committed_text_escapes_bidi_controls_and_preserves_rtl_text() {
    let controls = [
        '\u{061c}', '\u{200e}', '\u{200f}', '\u{202a}', '\u{202b}', '\u{202c}', '\u{202d}',
        '\u{202e}', '\u{2066}', '\u{2067}', '\u{2068}', '\u{2069}',
    ];
    let text = format!("עברית{}عربي", controls.iter().collect::<String>());
    let mut escaped = String::from("עברית");
    for control in controls {
        write!(&mut escaped, "\\u{{{:X}}}", u32::from(control))
            .expect("writing to a String cannot fail");
    }
    escaped.push_str("عربي");

    let rows = committed_rows(&text, 240, 1);

    assert_eq!(rows.concat(), escaped);
}

#[test]
fn committed_text_splits_explicit_hard_breaks_into_rows() {
    assert_eq!(committed_rows("A\r\nB", 2, 2), ["A", "B"]);
    assert_eq!(committed_rows("A\r\n", 2, 2)[0], "A");
}

#[test]
fn native_line_layout_keeps_words_and_graphemes_atomic_at_narrow_bounds() {
    let lines = wrap_text("ab cd", 3, default_unicode_profile()).expect("word wrap");
    assert_eq!(lines.iter().map(|line| line.text.as_str()).collect::<Vec<_>>(), ["ab ", "cd"]);
    let grapheme_lines =
        wrap_text("a\u{301}bc", 1, default_unicode_profile()).expect("grapheme wrap");
    assert_eq!(
        grapheme_lines.iter().map(|line| line.text.as_str()).collect::<Vec<_>>(),
        ["a\u{301}", "b", "c"]
    );
    assert!(
        wrap_text("界", 1, CJK_WIDE_UNICODE_PROFILE)
            .expect("wide wrap")
            .first()
            .is_some_and(|line| line.overflow)
    );
    assert_eq!(truncate_text("界abcdef", 5, default_unicode_profile()).expect("ellipsis"), "界...");
    assert_eq!(hard_bound("界abcdef", 1, default_unicode_profile()).expect("hard bound"), "�");
}

#[test]
fn committed_text_wraps_at_its_box_width() {
    // Layout measures text on unwrapped lines; a box taller than that shows the wrapped rows.
    let mut engine = Engine::new();
    engine.apply_batch(&first_frame("ab cd")).expect("first frame");
    let tall = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetStyle {
                handle: handle(3),
                name: text("height"),
                value: PropertyValue::Integer(2),
            },
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ],
    )
    .expect("height batch");
    engine.apply_batch(&tall).expect("text height");
    lay_out(&mut engine, 3, 2);
    assert_eq!(screen_rows(&engine.commit_frame(3).expect("frame")), ["ab ", "cd"]);
}
