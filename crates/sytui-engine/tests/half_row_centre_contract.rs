#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]
//! CSS centres a line on a half row when the free rows are odd. Cells keep the line on the upper
//! whole row; where text is drawn as pixels the box stays on its rows and the words move down the
//! half row.

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod graphics_transform_common;
mod handle_fixture;
mod style_fixture;
use graphics_transform_common::*;

use sytui_engine::{
    AnsiColor, CellRole, DiffOperation, Engine, LayoutOverlay, LayoutViewport, NoGraphicsDeferral,
    diff_frames,
};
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
            // Eight free columns: only the rows leave a half.
            style(card, "width", PropertyValue::Integer(9)),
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
    assert_eq!(cell_route(1), (2, (2, 1)));
    assert_eq!(cell_route(3), (3, (2, 3)));
    // Free rows 1 and 3 centre on a half row: the upper one holds the line.
    assert_eq!(cell_route(2), (2, (2, 2)));
    assert_eq!(cell_route(4), (3, (2, 4)));
}

/// The box rows the cell layer fills, in column 0.
fn filled_rows(frame: &sytui_engine::CommittedFrame) -> Vec<usize> {
    let table = sytui_engine::AnsiStyleTable::new();
    (0..usize::from(ROWS))
        .filter(|&row| {
            let style = frame.screen().cell(row, 0).expect("cell").style();
            table.get(style).background != AnsiColor::Default
        })
        .collect()
}

#[test]
fn pixels_move_the_words_and_keep_the_box_on_its_rows() {
    let drawn = |rows| {
        let frame = kitty_frame(&mut centred(rows));
        (surfaces(&frame), filled_rows(&frame))
    };
    // Cells are 8x16. Rows 2..4: the one picture is the glyph's own cell, not the box's nine
    // columns, and its middle is the box's (pixel 48).
    assert_eq!(drawn(2), (vec![(32, 40, 8, 16)], vec![2, 3]));
    // Rows 2..6: the line straddles the box's middle (pixel 64).
    assert_eq!(drawn(4), (vec![(32, 56, 8, 16)], vec![2, 3, 4, 5]));
    // Whole free rows: the words stay cells.
    assert_eq!(drawn(1), (vec![], vec![2]));
    assert_eq!(drawn(3), (vec![], vec![2, 3, 4]));
}

/// A background box around a `self-stretch` wrapper that centres the line: the wrapper has the
/// free row, the box around it has none, and still the line ends up in the middle of the box.
#[test]
fn pixels_centre_words_inside_a_stretched_wrapper() {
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
    // Rows 2..4: the glyph's picture is in their middle, and the box itself stays cells.
    assert_eq!(surfaces(&frame), vec![(0, 40, 8, 16)]);
}

/// A wide glyph starts in a corner cell and ends inside the box: the corner cell keeps the color
/// behind the box for the arc, and the cell after it keeps the box's fill.
#[test]
fn a_one_letter_button_has_a_whole_fill() {
    let int = PropertyValue::Integer;
    let (root, card, label) = (handle(1), handle(3), handle(4));
    let mut engine = flat_scene(&[]);
    amend(
        &mut engine,
        vec![
            style(root, "background", text("truecolor:101010")),
            style(root, "align-items", text("start")),
            style(card, "width", int(3)),
            style(card, "height", int(2)),
            style(card, "radius", int(8)),
            style(card, "background", text("truecolor:204080")),
            style(card, "align-items", text("center")),
            style(card, "direction", text("row")),
            style(card, "justify-content", text("center")),
            style(card, "text-align", text("center")),
            Mutation::CreateView { handle: label, parent: card },
            Mutation::SetProperty {
                handle: label,
                name: BoundedText::try_from_str("text", MAX_TEXT_BYTES).expect("name"),
                value: text("X"),
            },
            style(label, "foreground", text("truecolor:ffffff")),
            style(label, "flexGrow", int(1)),
            Mutation::Append { parent: card, child: label },
        ],
    );
    let frame = kitty_frame_on(&mut engine, (10, 20), &NoGraphicsDeferral);
    let glyph = |column| frame.screen().cell(0, column).expect("cell").role();
    assert_eq!(
        (glyph(10), glyph(11)),
        (CellRole::Head, CellRole::Continuation { head_column: 10 }),
        "the glyph spans both cells"
    );
    let table = sytui_engine::AnsiStyleTable::new();
    let fill = |column| table.get(frame.screen().cell(0, column).expect("cell").style()).background;
    let behind = AnsiColor::TrueColor { red: 16, green: 16, blue: 16 };
    let boxed = AnsiColor::TrueColor { red: 32, green: 64, blue: 128 };
    assert_eq!((fill(10), fill(11)), (behind, boxed));
    // The terminal gets the same: a blank of the box's color over the glyph's second cell.
    let diff = diff_frames(None, frame.screen()).expect("diff");
    assert!(diff.operations().iter().any(|operation| matches!(
        operation,
        DiffOperation::ReplaceStyle(run) if (run.row, run.column, run.width) == (0, 11, 1)
    )));
}

/// An overlay paints its boxes one by one, and a box inside it follows the same rule.
#[test]
fn pixels_move_the_words_of_a_box_inside_an_overlay() {
    let mut engine = centred(2);
    amend(
        &mut engine,
        vec![Mutation::SetProperty {
            handle: handle(3),
            name: BoundedText::try_from_str("overlay", MAX_TEXT_BYTES).expect("name"),
            value: PropertyValue::Bool(true),
        }],
    );
    // The card and its line, projected to column 10, row 3.
    let overlays =
        [(90, 3), (91, 4)].map(|(id, owner)| LayoutOverlay::retained(id, owner, 3, 10, 3, 1));
    let layout = engine.layout_with_overlays(viewport(), overlays.to_vec()).expect("layout");
    assert!(layout.placements.iter().any(|placement| placement.is_overlay));
    // Cells are 8x16: the glyph's picture stands where it does in flow, from the overlay's column 10.
    assert_eq!(
        surfaces(&kitty_frame_of(&mut engine, &layout, CELL, &NoGraphicsDeferral)),
        vec![(112, 56, 8, 16)]
    );
}

/// A flat 16x3 box centring `rows` rows of box: half a row is left over when `rows` is 2.
fn nested(extra: Vec<Mutation>) -> Engine {
    let int = PropertyValue::Integer;
    let (root, card, button, label) = (handle(1), handle(3), handle(5), handle(4));
    let mut engine = flat_scene(&[]);
    let mut mutations = vec![
        style(root, "direction", text("row")),
        style(root, "align-items", text("start")),
        style(card, "width", int(16)),
        style(card, "height", int(3)),
        style(card, "direction", text("row")),
        style(card, "align-items", text("center")),
        style(card, "justify-content", text("start")),
        Mutation::CreateView { handle: button, parent: card },
        style(button, "width", int(9)),
        style(button, "height", int(2)),
        style(button, "flexShrink", int(0)),
        style(button, "background", text("truecolor:cc4422")),
        style(button, "align-items", text("center")),
        style(button, "justify-content", text("center")),
        Mutation::Append { parent: card, child: button },
        Mutation::CreateText {
            handle: label,
            parent: button,
            text: BoundedText::try_from_str("M", MAX_TEXT_BYTES).expect("text"),
        },
        style(label, "fontFamily", text("mono")),
        Mutation::Append { parent: button, child: label },
    ];
    mutations.extend(extra);
    amend(&mut engine, mutations);
    engine
}

#[test]
fn a_box_moved_half_a_row_still_centres_its_own_words() {
    // The card is rows 0..3 (48 px): its 32 px button is at 8..40, and the button's 16 px line
    // is at 16..32, in the middle of both.
    assert_eq!(
        surfaces(&kitty_frame(&mut nested(vec![]))),
        vec![(80, 8, 72, 32), (112, 16, 8, 16)]
    );
}

#[test]
fn a_box_out_of_flow_does_not_follow_the_half_row() {
    let scrim = handle(6);
    let covering = |position: &str| {
        let mut engine = nested(vec![
            Mutation::CreateView { handle: scrim, parent: handle(3) },
            style(scrim, "position", text(position)),
            style(scrim, "width", PropertyValue::Integer(12)),
            style(scrim, "height", PropertyValue::Integer(1)),
            style(scrim, "background", text("truecolor:00000080")),
            Mutation::Append { parent: handle(3), child: scrim },
        ]);
        let frame = kitty_frame(&mut engine);
        surfaces(&frame).into_iter().filter(|surface| surface.2 == 96).collect::<Vec<_>>()
    };
    // Its own row and no more; half a row down it would touch two. Without insets either stands
    // where the flow would put it.
    for position in ["absolute", "fixed"] {
        assert_eq!(covering(position), vec![(80, 16, 96, 16)], "{position}");
    }
}

#[test]
fn a_dialog_layer_keeps_its_boxes_on_whole_rows() {
    let mut engine = nested(vec![Mutation::SetProperty {
        handle: handle(3),
        name: BoundedText::try_from_str("overlay", MAX_TEXT_BYTES).expect("name"),
        value: PropertyValue::Bool(true),
    }]);
    let overlays = [(90, 3), (91, 5), (92, 4)]
        .map(|(id, owner)| LayoutOverlay::retained(id, owner, 3, 0, 0, 1));
    let layout = engine.layout_with_overlays(viewport(), overlays.to_vec()).expect("layout");
    let button = layout.placements.iter().find(|p| p.id == 91).expect("button").rect;
    let drawn = surfaces(&kitty_frame_of(&mut engine, &layout, CELL, &NoGraphicsDeferral));
    // Only the word needs a picture: the button stays cells, and the word sits in its middle.
    assert_eq!(drawn.len(), 1, "{drawn:?}");
    let word = drawn[0];
    assert_eq!(word.1 * 2 + i32::try_from(word.3).expect("height"), (button.y * 2 + 2) * 16);
}

/// A two-row button and a one-row box with a word side by side, centred in a two-row line.
fn beside(extra: Vec<Mutation>) -> Engine {
    let int = PropertyValue::Integer;
    let (root, line, button, badge, label) =
        (handle(1), handle(3), handle(5), handle(6), handle(4));
    let mut engine = flat_scene(&[]);
    let mut mutations = vec![
        style(root, "align-items", text("start")),
        style(line, "width", int(16)),
        style(line, "height", int(2)),
        style(line, "direction", text("row")),
        style(line, "align-items", text("center")),
        Mutation::CreateView { handle: button, parent: line },
        style(button, "width", int(4)),
        style(button, "height", int(2)),
        style(button, "background", text("truecolor:cc4422")),
        Mutation::Append { parent: line, child: button },
        Mutation::CreateView { handle: badge, parent: line },
        style(badge, "width", int(5)),
        style(badge, "height", int(1)),
        style(badge, "align-items", text("start")),
        style(badge, "background", text("truecolor:204080")),
        Mutation::Append { parent: line, child: badge },
        Mutation::CreateText {
            handle: label,
            parent: badge,
            text: BoundedText::try_from_str("M", MAX_TEXT_BYTES).expect("text"),
        },
        style(label, "fontFamily", text("mono")),
        Mutation::Append { parent: badge, child: label },
    ];
    mutations.extend(extra);
    amend(&mut engine, mutations);
    engine
}

#[test]
fn a_one_row_box_beside_a_two_row_one_is_in_its_middle() {
    let mut engine = beside(vec![]);
    let layout = engine.layout(viewport()).expect("layout");
    let shift = |id| layout.placements.iter().find(|p| p.id == id).expect("placement").row_shift;
    assert_eq!((shift(3), shift(5), shift(6)), (0, 0, 32));
    // The box is at 8..24 of the line's 0..32, and so is its word; the button has whole free
    // rows and stays cells.
    assert_eq!(surfaces(&kitty_frame(&mut engine)), vec![(112, 8, 40, 16), (112, 8, 8, 16)]);
    // Cells keep the upper row.
    let mut engine = beside(vec![]);
    engine.layout(viewport()).expect("layout");
    let cells = engine.commit_frame(COLUMNS).expect("cell frame");
    assert_eq!(cells.screen().text_at(0, 14), Some("M"));
}

#[test]
fn an_input_beside_a_two_row_box_is_in_its_middle() {
    let label = surfaces(&kitty_frame(&mut beside(vec![])));
    // Controlled inputs carry `value`, uncontrolled ones only the focus marker.
    for (name, value) in [("value", text("M")), ("inputFocused", PropertyValue::Bool(false))] {
        let mut engine = beside(vec![Mutation::SetProperty {
            handle: handle(4),
            name: BoundedText::try_from_str(name, MAX_TEXT_BYTES).expect("name"),
            value,
        }]);
        assert_eq!(surfaces(&kitty_frame(&mut engine)), label, "{name}");
    }
}

/// A field, a button and a select of two rows in the middle of a header of three.
#[test]
fn a_field_a_button_and_a_select_stand_on_one_line() {
    let int = PropertyValue::Integer;
    let (root, header) = (handle(1), handle(3));
    let bounded = |value| BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text");
    let mut engine = flat_scene(&[]);
    let mut mutations = vec![
        style(root, "align-items", text("start")),
        style(handle(2), "width", int(0)),
        style(header, "width", int(30)),
        style(header, "height", int(3)),
        style(header, "direction", text("row")),
        style(header, "align-items", text("center")),
    ];
    // The select is a box with a value and a mark, the field a box around an edited text.
    for (control, words) in [(10, &["Find"][..]), (20, &["Send"]), (30, &["Small", "v"])] {
        let shell = handle(control);
        mutations.extend([
            Mutation::CreateView { handle: shell, parent: header },
            style(shell, "width", int(10)),
            style(shell, "height", int(2)),
            style(shell, "direction", text("row")),
            style(shell, "align-items", text("center")),
            style(shell, "background", text("truecolor:cc4422")),
            Mutation::Append { parent: header, child: shell },
        ]);
        for (label, word) in (control + 1..).map(handle).zip(words) {
            mutations.extend([
                Mutation::CreateText { handle: label, parent: shell, text: bounded(word) },
                style(label, "foreground", text("truecolor:ffffff")),
                Mutation::Append { parent: shell, child: label },
            ]);
        }
    }
    mutations.push(Mutation::SetProperty {
        handle: handle(11),
        name: bounded("value"),
        value: text("Find"),
    });
    amend(&mut engine, mutations);
    let drawn = surfaces(&kitty_frame(&mut engine));
    // Rows 0..3 are 0..48: the boxes are 8..40 and each line is 16..32.
    let (boxes, words): (Vec<_>, Vec<_>) = drawn.into_iter().partition(|surface| surface.3 == 32);
    let rows = |of: Vec<(i32, i32, u32, u32)>| of.into_iter().map(|at| (at.1, at.3)).collect();
    let (boxes, words): (Vec<_>, Vec<_>) = (rows(boxes), rows(words));
    assert_eq!(boxes, vec![(8, 32); 3]);
    assert_eq!(words, vec![(16, 16); 4]);
}

/// The box of a labelled field starts below its label, as that of a select does.
#[test]
fn a_labelled_field_keeps_its_rows_below_the_label() {
    let control = |is_field: bool, slide: &str| {
        let int = PropertyValue::Integer;
        let bounded = |value| BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text");
        let (root, spacer, card, label, value) =
            (handle(1), handle(2), handle(3), handle(4), handle(5));
        let mut engine = flat_scene(&[]);
        let mut mutations = vec![
            style(root, "direction", text("column")),
            style(root, "align-items", text("start")),
            style(root, "translate", text(slide)),
            style(spacer, "height", int(1)),
            Mutation::CreateText { handle: label, parent: spacer, text: bounded("Name") },
            style(label, "fontFamily", text("mono")),
            Mutation::Append { parent: spacer, child: label },
            style(card, "height", int(2)),
            style(card, "background", text("truecolor:cc4422")),
            style(card, "direction", text("row")),
            style(card, "align-items", text("center")),
            Mutation::CreateText { handle: value, parent: card, text: bounded("M") },
            style(value, "fontFamily", text("mono")),
            Mutation::Append { parent: card, child: value },
        ];
        if is_field {
            let value =
                Mutation::SetProperty { handle: value, name: bounded("value"), value: text("M") };
            mutations.push(value);
        }
        amend(&mut engine, mutations);
        let frame = kitty_frame(&mut engine);
        (surfaces(&frame), filled_rows(&frame))
    };
    let still = "0 0 0 0 0 0";
    // Rows 1..3 are 16..48, and the text is in their middle.
    assert_eq!(control(true, still), (vec![(0, 24, 8, 16)], vec![1, 2]));
    // A slide moves it as it stands.
    for slide in [still, "0 0 0 16 0 0"] {
        assert_eq!(control(true, slide), control(false, slide), "{slide}");
    }
}

/// The device rows `top..bottom` in which a surface shows the red of a box.
fn red_rows(frame: &sytui_engine::CommittedFrame) -> (i32, i32) {
    let mut rows: Option<(i32, i32)> = None;
    for placement in frame.graphics().placements() {
        let resources = frame.graphics().resources();
        let resource = resources.iter().find(|held| held.resource() == placement.resource());
        let resource = resource.expect("surface resource");
        for (row, line) in (0..).zip(resource.rgba().chunks_exact(resource.width() as usize * 4)) {
            if line.chunks_exact(4).any(|pixel| pixel == [0xcc, 0x44, 0x22, 255]) {
                let y = placement.destination().y + row;
                let (top, bottom) = rows.unwrap_or((y, y + 1));
                rows = Some((top.min(y), bottom.max(y + 1)));
            }
        }
    }
    rows.expect("the box is pixels")
}

/// Where text stays on cells a box rises half a row to stand around it. Right under other words it
/// keeps its height, and rises over no more than the blank pixels cells leave below letters.
#[test]
fn a_filled_box_under_a_line_of_words_keeps_its_height() {
    let under = |above: &str, fill: Option<&str>| {
        let bounded = |value| BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text");
        let (root, spacer, card, label, value) =
            (handle(1), handle(2), handle(3), handle(4), handle(5));
        let mut engine = flat_scene(&[]);
        engine.set_pixel_text(false);
        let mut mutations = vec![
            style(root, "direction", text("column")),
            style(spacer, "height", PropertyValue::Integer(1)),
            Mutation::CreateText { handle: label, parent: spacer, text: bounded(above) },
            Mutation::Append { parent: spacer, child: label },
            style(card, "height", PropertyValue::Integer(2)),
            style(card, "background", text("truecolor:cc4422")),
            style(card, "direction", text("row")),
            style(card, "align-items", text("center")),
            Mutation::CreateText { handle: value, parent: card, text: bounded("M") },
            Mutation::Append { parent: card, child: value },
        ];
        mutations.extend(fill.map(|fill| style(spacer, "background", text(fill))));
        amend(&mut engine, mutations);
        red_rows(&kitty_frame(&mut engine))
    };
    // Rows 1..3 are 16..48; the words are on row 1, whose middle is 24.
    assert_eq!(under(" ", None), (8, 40));
    assert_eq!(under("Name", None), (13, 45));
    assert_eq!(under("Name", Some("truecolor:102030")), (16, 48));
}
