#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]
//! A centred line in a box with an odd number of free rows sits on a half row in CSS. Text stays
//! on whole cells, on the upper of the two rows; on the pixel route the box's own decorations
//! move by the half row so the box is still centred around the text.

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod graphics_transform_common;
use graphics_transform_common::*;

use sytui_engine::{Engine, LayoutViewport};
use sytui_protocol::{BoundedText, MAX_TEXT_BYTES, Mutation, PropertyValue};

/// Two spacer rows, then a flat blue box of `rows` rows centring one mono "M".
fn centred(rows: i64) -> Engine {
    let mut engine = flat_scene(&[]);
    let (root, spacer, card, label) = (handle(1), handle(2), handle(3), handle(4));
    amend(
        &mut engine,
        vec![
            style(root, "direction", text("column")),
            style(spacer, "height", PropertyValue::Integer(2)),
            style(card, "height", PropertyValue::Integer(rows)),
            style(card, "align-items", text("center")),
            style(card, "justify-content", text("center")),
            Mutation::CreateText {
                handle: label,
                parent: card,
                text: BoundedText::try_from_str("M", MAX_TEXT_BYTES).expect("text"),
            },
            style(label, "fontFamily", text("mono")),
            Mutation::Append { parent: card, child: label },
        ],
    );
    engine
}

fn viewport() -> LayoutViewport {
    LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) }
}

/// The row of the cell route's "M", and the box's layout rows `(top, height)`.
fn cell_route(rows: i64) -> (usize, (i64, u32)) {
    let mut engine = centred(rows);
    let layout = engine.layout(viewport()).expect("layout");
    let card = layout.placements.iter().find(|placement| placement.id == 3).expect("card");
    let rect = (i64::from(card.rect.y), card.rect.height);
    let frame = engine.commit_frame(COLUMNS).expect("cell frame");
    let row = (0..usize::from(ROWS))
        .find(|&row| (0..usize::from(COLUMNS)).any(|c| frame.screen().text_at(row, c) == Some("M")))
        .expect("the line is drawn");
    (row, rect)
}

#[test]
fn cells_keep_the_line_on_the_upper_of_two_rows() {
    // Free rows 0 and 1 centre on whole rows and are unchanged.
    assert_eq!(cell_route(1), (2, (2, 1)));
    assert_eq!(cell_route(3), (3, (2, 3)));
    // Free rows 1 and 3 centre on a half row: the upper one holds the line.
    assert_eq!(cell_route(2), (2, (2, 2)));
    assert_eq!(cell_route(4), (3, (2, 4)));
}

#[test]
fn pixels_move_the_box_half_a_row_up_around_the_line() {
    let surface = |rows| {
        let mut engine = centred(rows);
        let layout = engine.layout(viewport()).expect("layout");
        let card = layout.placements.iter().find(|placement| placement.id == 3).expect("card");
        let (lift, rect) = (card.paint_lift, card.rect);
        let frame = kitty_frame(&mut centred(rows));
        let glyph_row = (0..usize::from(ROWS))
            .find(|&row| {
                (0..usize::from(COLUMNS)).any(|c| frame.screen().text_at(row, c) == Some("M"))
            })
            .expect("the line stays native text on its cell");
        // The pixel rows the fill covers, on a surface that spans the cells it touches.
        let [resource] = frame.graphics().resources() else {
            return (lift, rect.y, rect.height, glyph_row, vec![], 0..0);
        };
        let [(_, top, width, height)] = surfaces(&frame)[..] else { panic!("one surface") };
        let opaque =
            |y: u32| resource.rgba().get(((y * width + 1) * 4 + 3) as usize) == Some(&u8::MAX);
        let rows: Vec<u32> = (0..height).filter(|&y| opaque(y)).collect();
        let (first, last) = (rows[0], rows[rows.len() - 1] + 1);
        (
            lift,
            rect.y,
            rect.height,
            glyph_row,
            surfaces(&frame),
            (top.cast_unsigned() + first)..(top.cast_unsigned() + last),
        )
    };
    // Rows 2..4, the line on row 2: the box spans pixels 24..56, centred on the line's 24..40.
    assert_eq!(surface(2), (-32, 2, 2, 2, vec![(0, 16, 64, 48)], 24..56));
    // Rows 2..6, the line on row 3: pixels 24..88 centre on 48..64.
    assert_eq!(surface(4), (-32, 2, 4, 3, vec![(0, 16, 64, 80)], 24..88));
    // Whole free rows: no lift, a flat box stays cells.
    for rows in [1, 3] {
        let (lift, .., surfaces, _) = surface(rows);
        assert_eq!((lift, surfaces), (0, vec![]));
    }
}

/// A background box around a `self-stretch` wrapper that centres the line: the wrapper has the
/// free row, the box around it has none, and still its background is centred on the line.
#[test]
fn pixels_centre_a_box_around_a_stretched_wrapper() {
    let mut engine = flat_scene(&[]);
    let (root, spacer, card, wrap, label) = (handle(1), handle(2), handle(3), handle(5), handle(4));
    amend(
        &mut engine,
        vec![
            style(root, "direction", text("column")),
            style(spacer, "height", PropertyValue::Integer(2)),
            style(card, "height", PropertyValue::Integer(2)),
            style(card, "direction", text("row")),
            style(card, "align-items", text("center")),
            Mutation::CreateView { handle: wrap, parent: card },
            style(wrap, "align-self", text("stretch")),
            style(wrap, "direction", text("row")),
            style(wrap, "align-items", text("center")),
            Mutation::Append { parent: card, child: wrap },
            Mutation::CreateText {
                handle: label,
                parent: wrap,
                text: BoundedText::try_from_str("M", MAX_TEXT_BYTES).expect("text"),
            },
            style(label, "fontFamily", text("mono")),
            Mutation::Append { parent: wrap, child: label },
        ],
    );
    let layout = engine.layout(viewport()).expect("layout");
    let lift = |id| layout.placements.iter().find(|p| p.id == id).expect("placement").paint_lift;
    assert_eq!((lift(3), lift(5)), (-32, -32));
    // The cell route paints the same cells with or without the lift: the line is on row 2.
    let cells = engine.commit_frame(COLUMNS).expect("cell frame");
    assert_eq!(cells.screen().text_at(2, 0), Some("M"));
    let frame = kitty_frame(&mut engine);
    // Rows 2..4 with the line on row 2: the box spans pixels 24..56 around the line's 24..40.
    assert_eq!(surfaces(&frame), vec![(0, 16, 64, 48)]);
}
