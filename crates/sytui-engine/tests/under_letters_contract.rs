#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]
//! The terminal draws a picture above the background of every cell. Where a box is drawn as one,
//! the letters selected over it still stand on the colour of the selection, and the letter under a
//! block caret on its block.

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod graphics_transform_common;
mod handle_fixture;
mod style_fixture;
use graphics_transform_common::*;

use sytui_engine::{
    AnsiColor, AnsiStyleTable, CommittedFrame, Engine, FramePipelineOptions, GraphicsFrameResource,
    LayoutViewport, NoGraphicsDeferral, PictureCaret, ScreenPoint, ScreenSelection,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch, PropertyValue,
    TransactionId,
};

type Rgb = [u8; 3];
const ROOT: Rgb = [0x10, 0x11, 0x17];
const SURFACE: Rgb = [0x2d, 0x30, 0x40];
/// The colour of the default theme.
const SELECTION: Rgb = [0x3b, 0x4f, 0x9c];
const LABEL: Rgb = [0xcc, 0x44, 0x22];
const FIELD: u64 = 4;

fn int(value: i64) -> PropertyValue {
    PropertyValue::Integer(value)
}

fn property(node: u64, name: &str, value: PropertyValue) -> Mutation {
    let name = BoundedText::try_from_str(name, MAX_TEXT_BYTES).expect("name");
    Mutation::SetProperty { handle: handle(node), name, value }
}

fn selected(start: i64, end: i64) -> Vec<Mutation> {
    vec![
        property(FIELD, "inputSelectionStart", int(start)),
        property(FIELD, "inputSelectionEnd", int(end)),
        property(FIELD, "inputCursor", int(end)),
    ]
}

fn change(engine: &mut Engine, transaction: u64, mut mutations: Vec<Mutation>) {
    let transaction = TransactionId::new(transaction).expect("transaction");
    mutations.push(Mutation::Commit { transaction });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    engine.apply_batch(&batch).expect("batch applies");
}

/// A flat box of 12 columns and `rows` rows with a field of 12 columns and 2 rows in its middle,
/// its text drawn by the terminal.
fn field(rows: i64, extra: Vec<Mutation>) -> Engine {
    let (root, spacer, card, input) = (handle(1), handle(2), handle(3), handle(FIELD));
    let mut engine = flat_scene(&[]);
    engine.set_pixel_text(false);
    let mut mutations = vec![
        style(root, "background", text("truecolor:101117")),
        style(root, "align-items", text("start")),
        style(spacer, "width", int(2)),
        style(card, "width", int(12)),
        style(card, "height", int(rows)),
        style(card, "background", text("truecolor:2d3040")),
        style(card, "direction", text("row")),
        style(card, "align-items", text("center")),
        Mutation::CreateText { handle: input, parent: card, text: bounded("ab cd\nef gh") },
        style(input, "foreground", text("truecolor:e6e6ee")),
        style(input, "width", int(12)),
        style(input, "height", int(2)),
        property(FIELD, "value", text("ab cd\nef gh")),
        property(FIELD, "semanticRole", text("textbox")),
        property(FIELD, "inputMultiline", PropertyValue::Bool(true)),
        property(FIELD, "inputFocused", PropertyValue::Bool(true)),
        property(FIELD, "inputViewportTopLine", int(0)),
        property(FIELD, "inputViewportLeftColumn", int(0)),
        Mutation::Append { parent: card, child: input },
    ];
    mutations.extend(extra);
    amend(&mut engine, mutations);
    engine
}

fn bounded(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

fn drawn_with(engine: &mut Engine, selection: Option<ScreenSelection>) -> CommittedFrame {
    let options = FramePipelineOptions::new(COLUMNS).with_selection(selection);
    let viewport = LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) };
    let layout = engine.layout(viewport).expect("layout");
    kitty_frame_with(engine, &layout, CELL, options, &NoGraphicsDeferral)
}

fn drawn(engine: &mut Engine) -> CommittedFrame {
    drawn_with(engine, None)
}

/// The colour under the glyph at a pixel of the screen: the cell's own, a selected one's included,
/// with every picture over it.
fn behind(frame: &CommittedFrame, x: u32, y: u32) -> Rgb {
    let at = |value: u32, step: u32| usize::try_from(value / step).expect("cell");
    let cell = frame.screen().cell(at(y, CELL.1), at(x, CELL.0)).expect("cell");
    let mut shown = match AnsiStyleTable::new().get(cell.style()).background {
        _ if cell.selected() => SELECTION,
        AnsiColor::TrueColor { red, green, blue } => [red, green, blue],
        _ => [0; 3],
    };
    let graphics = frame.graphics();
    let mut placements: Vec<_> = graphics.placements().iter().collect();
    placements.sort_by_key(|placement| placement.z_index());
    for placement in placements {
        let to = placement.destination();
        let inside = |value: u32, start: i32, length: u32| {
            u32::try_from(i64::from(value) - i64::from(start)).ok().filter(|at| *at < length)
        };
        let (Some(dx), Some(dy)) = (inside(x, to.x, to.width), inside(y, to.y, to.height)) else {
            continue;
        };
        let mut resources = graphics.resources().iter();
        let picture = resources
            .find(|resource| resource.resource() == placement.resource())
            .expect("the picture of the placement");
        // A picture is stretched over its destination.
        let (column, row) = (dx * picture.width() / to.width, dy * picture.height() / to.height);
        let index = usize::try_from(row * picture.width() + column).expect("index");
        let pixel = picture.rgba().as_chunks::<4>().0[index];
        let alpha = u32::from(pixel[3]);
        for (shown, over) in shown.iter_mut().zip(pixel) {
            let mixed = u32::from(over) * alpha + u32::from(*shown) * (255 - alpha);
            *shown = u8::try_from((mixed + 127) / 255).expect("channel");
        }
    }
    shown
}

/// The one colour behind all pixels of a cell, `None` where it has more.
fn fill(frame: &CommittedFrame, (row, column): (u32, u32)) -> Option<Rgb> {
    let mut pixels = (0..CELL.1)
        .flat_map(|y| (0..CELL.0).map(move |x| (column * CELL.0 + x, row * CELL.1 + y)))
        .map(|(x, y)| behind(frame, x, y));
    let first = pixels.next()?;
    pixels.all(|pixel| pixel == first).then_some(first)
}

/// Row and column of a letter that the terminal draws.
fn place_of(frame: &CommittedFrame, letter: &str) -> (u32, u32) {
    (0..u32::from(ROWS))
        .flat_map(|row| (0..u32::from(COLUMNS)).map(move |column| (row, column)))
        .find(|&(row, column)| {
            let (row, column) = (row as usize, column as usize);
            frame.screen().text_at(row, column) == Some(letter)
        })
        .expect("the terminal draws the letter")
}

#[test]
fn a_field_half_a_row_off_its_cells_shows_the_fill_of_its_selection() {
    // One spare row: the field and its picture stand half a row off the cells.
    let mut layer = vec![style(handle(FIELD), "background", text("truecolor:2d3040"))];
    layer.extend(selected(1, 8));
    let frame = drawn(&mut field(3, layer));
    assert!(!frame.graphics().placements().is_empty(), "the field is over a picture");
    let ((row, a), (below, e)) = (place_of(&frame, "a"), place_of(&frame, "e"));
    assert_eq!(below, row + 1);
    let first: Vec<_> = (a..a + 5).map(|column| fill(&frame, (row, column))).collect();
    // "a" is not selected, the blank between the words is.
    assert_eq!(first[1..], [Some(SELECTION); 4]);
    assert_eq!(first[0], Some(SURFACE));
    let second: Vec<_> = (e..e + 5).map(|column| fill(&frame, (below, column))).collect();
    assert_eq!(second[..2], [Some(SELECTION); 2]);
    assert_eq!(second[2..], [Some(SURFACE); 3]);
}

#[test]
fn a_field_over_a_rounded_corner_shows_the_fill_of_its_selection() {
    let mut rounded = vec![style(handle(3), "radius", int(12))];
    rounded.extend(selected(0, 11));
    let frame = drawn(&mut field(2, rounded));
    let (row, a) = place_of(&frame, "a");
    let cells: Vec<_> = (a..a + 5).map(|column| fill(&frame, (row, column))).collect();
    assert_eq!(cells, [Some(SELECTION); 5]);
    // The corner past the selection keeps its arc.
    assert_eq!(fill(&frame, (row, a + 11)), None);
    assert_eq!(behind(&frame, (a + 12) * CELL.0 - 1, row * CELL.1), ROOT);
}

#[test]
fn a_selection_of_the_screen_shows_its_fill_over_a_picture() {
    let engine = || {
        let selectable = property(FIELD, "selectable", PropertyValue::Bool(true));
        field(2, vec![style(handle(3), "radius", int(12)), selectable])
    };
    let (row, a) = place_of(&drawn(&mut engine()), "a");
    let point = |column: u32| ScreenPoint::new(row as usize, column as usize);
    let selection = ScreenSelection::new(point(a), point(a + 1));
    let frame = drawn_with(&mut engine(), Some(selection));
    let cells: Vec<_> = (a..a + 2).map(|column| fill(&frame, (row, column))).collect();
    assert_eq!(cells, [Some(SELECTION); 2]);
    assert_eq!(fill(&frame, (row, a + 3)), Some(SURFACE));
}

#[test]
fn a_selection_that_no_picture_hides_adds_none() {
    // Two spare rows: the field stands on its cells, whose own backgrounds show.
    let frame = drawn(&mut field(4, selected(0, 11)));
    assert_eq!(frame.graphics().placements().len(), 0);
    let (row, a) = place_of(&frame, "a");
    assert_eq!(fill(&frame, (row, a)), Some(SELECTION));
}

#[test]
fn a_selection_that_grows_sends_no_new_picture() {
    let mut engine = field(2, vec![style(handle(3), "radius", int(12))]);
    let pictures = |frame: &CommittedFrame| {
        let mut names: Vec<_> =
            frame.graphics().resources().iter().map(GraphicsFrameResource::resource).collect();
        names.sort_unstable();
        names
    };
    let mut select = |transaction, end| {
        change(&mut engine, transaction, selected(0, end));
        pictures(&drawn(&mut engine))
    };
    assert_eq!(select(3, 1), select(4, 11));
}

#[test]
fn a_picture_above_the_field_stays_above_its_selection() {
    let badge = handle(5);
    let mut cover = vec![
        style(handle(3), "radius", int(12)),
        style(handle(3), "position", text("relative")),
        Mutation::CreateView { handle: badge, parent: handle(3) },
        style(badge, "position", text("absolute")),
        style(badge, "top", int(0)),
        style(badge, "left", int(1)),
        style(badge, "width", int(3)),
        style(badge, "height", int(2)),
        style(badge, "radius", int(4)),
        style(badge, "background", text("truecolor:cc4422")),
        Mutation::Append { parent: handle(3), child: badge },
    ];
    cover.extend(selected(0, 11));
    let frame = drawn(&mut field(2, cover));
    let (row, a) = place_of(&frame, "a");
    assert_eq!(fill(&frame, (row, a)), Some(SELECTION));
    assert_eq!(behind(&frame, (a + 2) * CELL.0 + 4, row * CELL.1 + 12), LABEL);
}

#[test]
fn the_outline_of_a_field_stays_over_its_selection_and_its_caret() {
    let ringed = |extra: Vec<Mutation>| {
        let mut styles = vec![
            style(handle(3), "radius", int(12)),
            style(handle(FIELD), "radius", int(12)),
            style(handle(FIELD), "outline-style", text("solid")),
            style(handle(FIELD), "outline-color", text("truecolor:cc4422")),
            style(handle(FIELD), "outline-width", int(2)),
            style(handle(FIELD), "outline-offset", int(-2)),
        ];
        styles.extend(extra);
        drawn(&mut field(2, styles))
    };
    let mut block = vec![style(handle(FIELD), "caret-shape", text("block"))];
    block.extend(selected(8, 8));
    for frame in [ringed(selected(0, 11)), ringed(block)] {
        let (row, e) = place_of(&frame, "e");
        let bottom = (row + 1) * CELL.1 - 1;
        let across = (e + 2) * CELL.0;
        for x in across..across + CELL.0 {
            assert_eq!(behind(&frame, x, bottom), LABEL, "the line at {x}");
            assert_ne!(behind(&frame, x, bottom - 8), LABEL);
            assert_ne!(behind(&frame, x, bottom - 8), SURFACE, "the fill at {x}");
        }
    }
}

/// The cell of the caret where it is a picture, as row and column.
fn drawn_caret(frame: &CommittedFrame) -> Option<(u32, u32)> {
    let Some(PictureCaret::Drawn(order)) = frame.graphics().caret() else { return None };
    let mut placements = frame.graphics().placements().iter();
    let bounds = placements.find(|at| at.source_order() == order)?.visible_destination()?;
    assert_eq!((bounds.width, bounds.height), CELL);
    let cell = |at: i32, size: u32| u32::try_from(at).expect("on the screen") / size;
    Some((cell(bounds.y, CELL.1), cell(bounds.x, CELL.0)))
}

fn shows_the_cursor(frame: &CommittedFrame) -> bool {
    frame.ansi().as_str().contains("\x1b[?25h")
}

fn caret(rows: i64, shape: &str, offset: i64) -> Engine {
    let mut extra = vec![style(handle(FIELD), "caret-shape", text(shape))];
    extra.extend(selected(offset, offset));
    if rows == 2 {
        extra.push(style(handle(3), "radius", int(12)));
    }
    field(rows, extra)
}

#[test]
fn a_block_caret_over_a_picture_is_a_picture_under_its_letter() {
    // Half a row off the cells, and over a rounded corner; on a letter, and after the last one.
    for (rows, offset, down, across) in [(3, 1, 0, 1), (2, 0, 0, 0), (2, 11, 1, 5)] {
        let frame = drawn(&mut caret(rows, "block", offset));
        let (row, a) = place_of(&frame, "a");
        let at = (row + down, a + across);
        assert_eq!(drawn_caret(&frame), Some(at), "{rows} rows, offset {offset}");
        assert!(!shows_the_cursor(&frame), "one caret");
        // Lighter than the box, and not beside it.
        let block = behind(&frame, at.1 * CELL.0 + 4, at.0 * CELL.1 + 8);
        assert!(block.iter().zip(SURFACE).all(|(block, below)| *block > below + 40), "{block:?}");
        assert_eq!(behind(&frame, (at.1 + 1) * CELL.0 + 4, at.0 * CELL.1 + 8), SURFACE);
    }
}

#[test]
fn a_caret_that_no_picture_hides_stays_the_cursor_of_the_terminal() {
    // A bar is drawn with the letters, and a box of cells hides no block.
    for (rows, shape) in [(3, "bar"), (3, "underline"), (4, "block")] {
        let frame = drawn(&mut caret(rows, shape, 1));
        assert_eq!(frame.graphics().caret(), None, "{shape} in {rows} rows");
        assert!(shows_the_cursor(&frame), "{shape} in {rows} rows");
    }
}

#[test]
fn a_cell_that_shows_one_image_draws_the_block_caret_only_where_it_has_no_letter() {
    let one_image = |offset| {
        let mut engine = caret(2, "block", offset);
        let viewport = LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) };
        let layout = engine.layout(viewport).expect("layout");
        let options =
            FramePipelineOptions { one_image_per_cell: true, ..FramePipelineOptions::new(COLUMNS) };
        kitty_frame_with(&mut engine, &layout, CELL, options, &NoGraphicsDeferral)
    };
    let letter = one_image(0);
    assert!(drawn_caret(&letter).is_none() && shows_the_cursor(&letter));
    let blank = one_image(11);
    assert!(drawn_caret(&blank).is_some() && !shows_the_cursor(&blank));
}
