#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! Text drawn as pixels that a clip leaves no ink of shows nothing, though its cells are inside
//! the clip.

mod handle_fixture;
#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod promoted_text_common;
mod style_fixture;
use promoted_text_common::*;

use sytui_engine::{AnsiStyleTable, CommittedFrame, Engine, PixelDimensions};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch, PropertyValue,
    TransactionId,
};

/// A box one row high that cuts what it holds: `label` in white with these styles.
fn cut(label: &str, extra: &[(&str, PropertyValue)]) -> CommittedFrame {
    let (root, view, words) = (handle(1), handle(2), handle(3));
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: view, parent: root },
        Mutation::CreateText {
            handle: words,
            parent: view,
            text: BoundedText::try_from_str(label, MAX_TEXT_BYTES).expect("text"),
        },
        style(root, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(root, "height", PropertyValue::Integer(i64::from(ROWS))),
        style(root, "background", text("truecolor:101010")),
        style(view, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(view, "height", PropertyValue::Integer(1)),
        style(view, "overflow", text("hidden")),
        style(words, "foreground", text("truecolor:ffffff")),
        style(words, "flex-shrink", PropertyValue::Integer(0)),
    ];
    mutations.extend(extra.iter().map(|(name, value)| style(words, name, value.clone())));
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    engine.set_cell_pixel_metrics(Some(PixelDimensions::try_new(CELL.0, CELL.1).expect("cell")));
    frame(&mut engine)
}

/// The letters in the cells: those the terminal draws, and those it is told to hide.
fn letters(frame: &CommittedFrame) -> (String, String) {
    let styles = AnsiStyleTable::new();
    let (mut drawn, mut hidden) = (String::new(), String::new());
    for (row, column) in
        (0..usize::from(ROWS)).flat_map(|row| (0..usize::from(COLUMNS)).map(move |at| (row, at)))
    {
        let conceal = styles.get(frame.screen().cell(row, column).expect("cell").style()).conceal;
        let into = if conceal { &mut hidden } else { &mut drawn };
        // Every cell of a letter on several has it.
        let letter = frame.screen().text_at(row, column).unwrap_or_default().trim();
        if !into.ends_with(letter) {
            into.push_str(letter);
        }
    }
    (drawn, hidden)
}

#[test]
fn text_without_ink_inside_its_clip_does_not_show_its_cells() {
    // The first row of a tall line is above its letters.
    let tall = cut("ace", &[("fontSize", PropertyValue::Integer(4))]);
    assert_eq!(letters(&tall), (String::new(), "ace".to_owned()));
    // A row further down its picture is outside the box, and its cells are not.
    let below = [("fontSize", PropertyValue::Integer(4)), ("translate", text("0 0 0 16 0 0"))];
    let moved = cut("ace", &below);
    assert_eq!(letters(&moved), (String::new(), "ace".to_owned()));
    assert!(moved.graphics().placements().is_empty(), "{:?}", moved.graphics().placements());
}

#[test]
fn a_letter_no_font_of_the_pixels_has_stays_in_the_cells() {
    let missing = "\u{f1b2d}";
    let frame = cut(missing, &[]);
    assert_eq!(letters(&frame), (missing.to_owned(), String::new()));
}
