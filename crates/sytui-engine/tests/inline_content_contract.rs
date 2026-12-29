#![expect(clippy::expect_used, reason = "Contract fixtures fail immediately on invalid setup.")]

//! An inline element on two lines of its block is painted, linked and copied as one element.
//!
//! The scene is a block of 12 columns with "see " then an inline element "the long  link" and
//! " end", which CSS breaks as
//!
//! ```text
//! see the long
//! link end
//! ```

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod frame_pipeline_common;
mod handle_fixture;
use frame_pipeline_common::*;

use sytui_engine::{
    AnsiCapabilities, AnsiColor, AnsiEncodeOptions, AnsiStyleTable, CommittedFrame, Engine,
    FramePipelineOptions, intern_link,
};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, Mutation, MutationBatch, PropertyValue, TransactionId,
};

const LINK: u64 = 4;
const LABEL: u64 = 5;

fn frame(extra: Vec<Mutation>) -> CommittedFrame {
    let word = |value: &str| PropertyValue::Text(text(value));
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        style(handle(2), "display", word("block")),
        style(handle(2), "width", PropertyValue::Integer(12)),
        Mutation::CreateText { handle: handle(3), parent: handle(2), text: text("see ") },
        Mutation::CreateView { handle: handle(LINK), parent: handle(2) },
        style(handle(LINK), "display", word("inline")),
        Mutation::CreateText {
            handle: handle(LABEL),
            parent: handle(LINK),
            text: text("the long  link"),
        },
        Mutation::CreateText { handle: handle(6), parent: handle(2), text: text(" end") },
    ];
    operations.extend(extra);
    operations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch"))
        .expect("batch applies");
    lay_out(&mut engine, 12, 2);
    let options = FramePipelineOptions::new(12).with_ansi(AnsiEncodeOptions {
        capabilities: AnsiCapabilities { osc8: true, ..AnsiCapabilities::supported() },
        ..AnsiEncodeOptions::default()
    });
    engine.commit_frame_with_options(options).expect("frame")
}

fn row(frame: &CommittedFrame, row: usize) -> String {
    (0..12).map(|column| frame.screen().text_at(row, column).unwrap_or(" ")).collect()
}

#[test]
fn a_background_covers_the_element_on_each_line_and_nothing_between() {
    let frame = frame(vec![style(
        handle(LINK),
        "background",
        PropertyValue::Text(text("truecolor:102030")),
    )]);
    assert_eq!([row(&frame, 0), row(&frame, 1)], ["see the long", "link end    "]);
    let styles = AnsiStyleTable::new();
    let fill = AnsiColor::TrueColor { red: 0x10, green: 0x20, blue: 0x30 };
    let filled = |line: usize| -> String {
        (0..12)
            .map(|column| {
                let style = frame.screen().cell(line, column).expect("cell").style();
                let background = styles.get(style).background;
                if background == fill { '#' } else { '.' }
            })
            .collect()
    };
    assert_eq!([filled(0), filled(1)], ["....########", "####........"]);
}

#[test]
fn both_lines_of_a_link_carry_one_hyperlink_id() {
    let href = "https://a.test/long";
    let frame = frame(vec![property(handle(LINK), "href", PropertyValue::Text(text(href)))]);
    let id = intern_link(href).expect("safe link");
    let open = format!("\x1b]8;id={id};{href}\x1b\\");
    let output = frame.ansi().as_str();
    assert!(output.contains(&format!("{open}the long")), "{output:?}");
    assert!(output.contains(&format!("{open}link")), "{output:?}");
    assert!(!output.contains(&format!("{open}see")), "{output:?}");
}

#[test]
fn text_after_a_collapsed_space_and_a_line_break_keeps_its_source_offsets() {
    // "the long  link": the second space is dropped, and the line breaks at the first.
    let frame = frame(Vec::new());
    let source = |line: usize, column: usize| {
        let glyph = frame.screen().glyph_at(line, column).expect("glyph");
        (glyph.source_owner(), glyph.source_utf16_range())
    };
    assert_eq!(source(0, 4), (Some(LABEL), (0, 1)));
    assert_eq!(source(0, 11), (Some(LABEL), (7, 8)));
    assert_eq!(source(1, 0), (Some(LABEL), (10, 11)));
    assert_eq!(source(1, 3), (Some(LABEL), (13, 14)));
    assert_eq!(source(1, 5), (Some(6), (1, 2)));
}
