#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod frame_pipeline_common;
mod handle_fixture;
use frame_pipeline_common::*;

use sytui_engine::{Engine, FramePipelineOptions, LayoutOverlay, LayoutRect, LayoutViewport};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, Mutation, MutationBatch, PropertyValue, TransactionId,
};

fn apply(engine: &mut Engine, transaction: u64, mut mutations: Vec<Mutation>) {
    mutations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    engine.apply_batch(&batch).expect("batch applies");
    engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("layout");
}

/// An 8-cell input (node 2) holding `value`, focused with its caret at byte `cursor`.
fn focused_input(value: &str, cursor: i64) -> Engine {
    let (root, input) = (handle(1), handle(2));
    let mut engine = Engine::new();
    apply(
        &mut engine,
        1,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: input, parent: root, text: text(value) },
            property(input, "value", PropertyValue::Text(text(value))),
            property(input, "inputFocused", PropertyValue::Bool(true)),
            property(input, "inputCursor", PropertyValue::Integer(cursor)),
            style(input, "width", PropertyValue::Integer(8)),
        ],
    );
    engine
}

fn blur(engine: &mut Engine) {
    apply(engine, 2, vec![property(handle(2), "inputFocused", PropertyValue::Bool(false))]);
}

#[test]
fn blurring_an_empty_input_hides_the_cursor_though_no_cell_changed() {
    let mut engine = focused_input("", 0);
    let focused = engine.commit_frame(20).expect("focused frame");
    assert!(focused.ansi().as_str().contains("\x1b[?25h"), "{:?}", focused.ansi());

    blur(&mut engine);
    let blurred = engine.commit_frame(20).expect("blurred frame");
    assert!(blurred.diff().is_noop(), "the caret is no cell, so no cell changed");
    assert!(blurred.ansi().as_str().contains("\x1b[?25l"), "{:?}", blurred.ansi());
}

#[test]
fn a_complete_repaint_without_a_caret_hides_a_cursor_the_cut_short_write_left_shown() {
    let mut engine = focused_input("", 0);
    engine.commit_frame(20).expect("focused frame");

    // The caret leaves, but the frame that would have hidden the cursor never reached the
    // terminal: the host repaints everything from a reset baseline.
    blur(&mut engine);
    engine.reset_frame_baseline();
    let mut options = FramePipelineOptions::new(20);
    options.ansi.full_frame = true;
    let repaint = engine.commit_frame_with_options(options).expect("complete repaint");
    assert!(
        repaint.ansi().as_str().starts_with("\x1b[?2026h\x1b[2J\x1b[H"),
        "{:?}",
        repaint.ansi()
    );
    assert!(repaint.ansi().as_str().contains("\x1b[?25l"), "{:?}", repaint.ansi());
}

#[test]
fn the_cursor_is_parked_after_a_wide_character_and_hidden_when_focus_leaves() {
    let mut engine = focused_input("界a", 3);
    let focused = engine.commit_frame(20).expect("focused frame");
    let ansi = focused.ansi().as_str();
    assert!(ansi.ends_with("\x1b[1;3H\x1b[?25h\x1b[?2026l"), "{ansi:?}");

    blur(&mut engine);
    let blurred = engine.commit_frame(20).expect("blurred frame");
    let ansi = blurred.ansi().as_str();
    assert!(ansi.contains("\x1b[?25l") && !ansi.contains("\x1b[?25h"), "{ansi:?}");
}

#[test]
fn an_input_in_an_overlay_shows_its_caret_and_scrolls_like_any_other() {
    let mut engine = focused_input("0123456789", 10);
    apply(
        &mut engine,
        2,
        vec![
            property(handle(2), "inputViewportTopLine", PropertyValue::Integer(0)),
            property(handle(2), "inputViewportLeftColumn", PropertyValue::Integer(3)),
        ],
    );
    engine
        .layout_with_overlays(
            LayoutViewport { columns: 20, rows: 4 },
            vec![LayoutOverlay::rectangle(
                90,
                2,
                LayoutRect { x: 5, y: 2, width: 8, height: 1 },
                2,
                false,
            )],
        )
        .expect("overlay layout");

    let frame = engine.commit_frame(20).expect("frame");
    let ansi = frame.ansi().as_str();
    assert!(ansi.contains("3456789") && !ansi.contains("0123"), "{ansi:?}");
    assert!(ansi.ends_with("\x1b[3;13H\x1b[?25h\x1b[?2026l"), "{ansi:?}");
}

/// The shape comes from the nearest box that names one, and `auto` is the bar again.
#[test]
fn a_caret_takes_the_shape_its_field_or_a_box_around_it_asks_for() {
    let mut engine = focused_input("abc", 1);
    let bar = engine.commit_frame(20).expect("bar").ansi().as_str().to_owned();
    assert!(bar.contains("\x1b[6 q"), "{bar:?}");
    let steps = [(1, "block", "\x1b[2 q"), (2, "underline", "\x1b[4 q"), (2, "auto", "\x1b[6 q")];
    for (transaction, (id, name, wire)) in (2..).zip(steps) {
        let shape = style(handle(id), "caret-shape", PropertyValue::Text(text(name)));
        apply(&mut engine, transaction, vec![shape]);
        let frame = engine.commit_frame(20).expect("frame");
        assert!(frame.diff().is_noop(), "no cell changed");
        assert!(frame.ansi().as_str().contains(wire), "{name}: {:?}", frame.ansi());
    }
}
