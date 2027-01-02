#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! Text taller than its box, as in an item stretched to the height of its row, shows past it.

mod handle_fixture;
mod style_fixture;
use sytui_engine::{CommittedFrame, Engine, LayoutViewport};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch, PropertyValue,
    TransactionId,
};

mod promoted_text_common;
use promoted_text_common::*;

fn name(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("name")
}

/// A row 12 by 3 cells that scrolls down, and in it ten lines of text: an item of its own, or the
/// text of an item (`in_box`).
fn row_of_lines(in_box: bool, css: &[(&str, PropertyValue)]) -> Engine {
    let card = [
        ("foreground", text("truecolor:ffffff")),
        ("direction", text("row")),
        ("overflow-y", text("scroll")),
    ];
    let mut engine = labelled_card("", &card);
    let lines: Vec<String> = (0..10).map(|line| format!("line {line}")).collect();
    let mut mutations = Vec::new();
    let parent = if in_box {
        mutations.push(Mutation::CreateView { handle: handle(3), parent: handle(2) });
        handle(3)
    } else {
        handle(2)
    };
    let item = handle(4);
    mutations.push(Mutation::CreateText { handle: item, parent, text: name(&lines.join("\n")) });
    mutations.push(style(item, "white-space", text("pre")));
    mutations.extend(css.iter().map(|(name, value)| style(item, name, value.clone())));
    commit(&mut engine, 2, mutations);
    engine
}

fn commit(engine: &mut Engine, transaction: u64, mut mutations: Vec<Mutation>) {
    let transaction = TransactionId::new(transaction).expect("transaction");
    mutations.push(Mutation::Commit { transaction });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    engine.apply_batch(&batch).expect("batch applies");
}

fn scroll_to(engine: &mut Engine, transaction: u64, row: i64) {
    let value = PropertyValue::Integer(row);
    let offset = Mutation::SetProperty { handle: handle(2), name: name("offsetRow"), value };
    commit(engine, transaction, vec![offset]);
}

fn rows(frame: &CommittedFrame) -> Vec<String> {
    let screen = frame.screen();
    let row = |row| (0..12).map(|at| screen.text_at(row, at).unwrap_or(" ")).collect::<String>();
    (0..4).map(|at| row(at).trim_end().to_owned()).collect()
}

#[test]
fn lines_past_a_box_show_once_scrolled_to() {
    for in_box in [false, true] {
        let mut engine = row_of_lines(in_box, &[]);
        for (transaction, offset) in [(3, 0), (4, 2), (5, 5), (6, 7), (7, 0)] {
            scroll_to(&mut engine, transaction, offset);
            engine.layout(LayoutViewport { columns: 20, rows: 5 }).expect("layout");
            let frame = engine.commit_frame(20).expect("frame");
            let mut expected: Vec<String> =
                (offset..offset + 3).map(|line| format!("line {line}")).collect();
            expected.push(String::new());
            assert_eq!(rows(&frame), expected, "scrolled to {offset}, in a box: {in_box}");
        }
    }
}

#[test]
fn lines_past_a_box_are_drawn_as_pixels_once_scrolled_to() {
    let faded = [("fontFamily", text("mono")), ("opacity", PropertyValue::Integer(128))];
    for in_box in [false, true] {
        let mut engine = row_of_lines(in_box, &faded);
        scroll_to(&mut engine, 3, 6);
        let frame = frame(&mut engine);
        assert_eq!(rows(&frame), ["line 6", "line 7", "line 8", ""], "in a box: {in_box}");
        let inked = |row: u32| {
            frame.graphics().resources().iter().any(|resource| {
                let down = row * CELL.1..((row + 1) * CELL.1).min(resource.height());
                let mut across =
                    (0..resource.width()).flat_map(|x| down.clone().map(move |y| (x, y)));
                across.any(|(x, y)| pixel(resource, x, y)[3] > 0)
            })
        };
        assert!((0..3).all(inked), "every line in view has ink, in a box: {in_box}");
    }
}
