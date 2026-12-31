#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]
//! Where the text of a field is pixels, its caret is a picture between the letters, and the
//! terminal's cursor waits unseen on the cell nearest to it.

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod graphics_transform_common;
mod handle_fixture;
mod style_fixture;
use graphics_transform_common::*;

use sytui_engine::{
    CommittedFrame, Engine, GraphicsFramePlacement, GraphicsFrameResource, NoGraphicsDeferral,
    PaintRect, PictureCaret,
};
use sytui_protocol::{BoundedText, MAX_TEXT_BYTES, Mutation, PropertyValue, TransactionId};

/// A cell large enough that the space between two letters is wider than a pixel.
const LARGE: (u32, u32) = (20, 44);

const FIELD: u64 = 4;

fn integer(value: i64) -> PropertyValue {
    PropertyValue::Integer(value)
}

fn property(node: u64, name: &str, value: PropertyValue) -> Mutation {
    let name = BoundedText::try_from_str(name, MAX_TEXT_BYTES).expect("name");
    Mutation::SetProperty { handle: handle(node), name, value }
}

fn caret_at(offset: i64) -> Mutation {
    property(FIELD, "inputCursor", integer(offset))
}

/// A focused field of ten columns in the middle of a two-row box, half a row off the cells.
fn field(value: &str, extra: Vec<Mutation>) -> Engine {
    let (root, spacer, card, input) = (handle(1), handle(2), handle(3), handle(FIELD));
    let mut engine = flat_scene(&[]);
    let mut mutations = vec![
        style(root, "align-items", text("start")),
        style(spacer, "width", integer(2)),
        style(card, "width", integer(12)),
        style(card, "height", integer(2)),
        style(card, "direction", text("row")),
        style(card, "align-items", text("center")),
        Mutation::CreateText {
            handle: input,
            parent: card,
            text: BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text"),
        },
        style(input, "foreground", text("truecolor:ffffff")),
        style(input, "width", integer(10)),
        property(FIELD, "value", text(value)),
        property(FIELD, "semanticRole", text("textbox")),
        property(FIELD, "inputFocused", PropertyValue::Bool(true)),
        property(FIELD, "inputViewportTopLine", integer(0)),
        property(FIELD, "inputViewportLeftColumn", integer(0)),
        caret_at(0),
        Mutation::Append { parent: card, child: input },
    ];
    mutations.extend(extra);
    amend(&mut engine, mutations);
    engine
}

fn change(engine: &mut Engine, transaction: u64, mut mutations: Vec<Mutation>) {
    let transaction = TransactionId::new(transaction).expect("transaction");
    mutations.push(Mutation::Commit { transaction });
    let batch =
        sytui_protocol::MutationBatch::new(sytui_protocol::CURRENT_PROTOCOL_REVISION, mutations)
            .expect("batch");
    engine.apply_batch(&batch).expect("batch applies");
}

fn drawn(engine: &mut Engine) -> CommittedFrame {
    kitty_frame_on(engine, LARGE, &NoGraphicsDeferral)
}

fn caret(frame: &CommittedFrame) -> &GraphicsFramePlacement {
    let caret = frame.graphics().caret();
    let mut placements = frame.graphics().placements().iter();
    placements
        .find(|placement| caret == Some(PictureCaret::Drawn(placement.source_order())))
        .expect("the caret is a picture")
}

/// The screen columns in which a picture of text shows ink, as `start..end` of each letter that
/// stands apart from the next one.
fn letters(frame: &CommittedFrame) -> Vec<(i32, i32)> {
    let graphics = frame.graphics();
    let order = caret(frame).source_order();
    let mut inked = std::collections::BTreeSet::new();
    for placement in graphics.placements().iter().filter(|at| at.source_order() != order) {
        let mut resources = graphics.resources().iter();
        let picture = resources
            .find(|resource| resource.resource() == placement.resource())
            .expect("picture of the text");
        for (index, pixel) in picture.rgba().as_chunks::<4>().0.iter().enumerate() {
            if pixel[3] > 40 {
                let x = u32::try_from(index).expect("index") % picture.width();
                inked.insert(placement.destination().x + i32::try_from(x).expect("column"));
            }
        }
    }
    let mut letters: Vec<(i32, i32)> = Vec::new();
    for x in inked {
        match letters.last_mut() {
            Some(last) if last.1 == x => last.1 = x + 1,
            _ => letters.push((x, x + 1)),
        }
    }
    letters
}

/// The middle of the caret in half pixels.
fn middle(bounds: PaintRect) -> i32 {
    bounds.x * 2 + i32::try_from(bounds.width).expect("width")
}

fn shows_the_cursor(frame: &CommittedFrame) -> bool {
    frame.ansi().as_str().contains("\x1b[?25h")
}

#[test]
fn the_caret_stands_between_the_letters_and_not_on_a_cell() {
    let at = |offset| drawn(&mut field("HHH", vec![caret_at(offset)]));
    let frames = [at(0), at(1), at(2), at(3)];
    let letters = letters(&frames[0]);
    assert_eq!(letters.len(), 3, "{letters:?}");
    let bounds = frames.each_ref().map(|frame| caret(frame).destination());
    // The field starts at column 2.
    assert_eq!(bounds[0].x, 40);
    for (index, pair) in letters.windows(2).enumerate() {
        let middle = middle(bounds[index + 1]);
        assert!(
            pair[0].1 * 2 <= middle && middle <= pair[1].0 * 2,
            "caret {middle}/2 stands between {pair:?}"
        );
    }
    assert!(middle(bounds[3]) >= letters[2].1 * 2, "{:?} after {letters:?}", bounds[3]);
    // As thin as Kitty's beam (1.5 px at 16 px), as tall as the line, in the middle of two rows.
    assert!(bounds.iter().all(|caret| (caret.y, caret.width, caret.height) == (22, 4, 44)));
}

/// The bullets of a masked field are longer in bytes than the letters they stand for.
#[test]
fn the_caret_of_a_masked_field_stands_between_its_bullets() {
    let mask = property(FIELD, "inputMask", PropertyValue::Bool(true));
    let frame = drawn(&mut field("abc", vec![mask, caret_at(2)]));
    let bullets = letters(&frame);
    assert_eq!(bullets.len(), 3, "{bullets:?}");
    let middle = middle(caret(&frame).destination());
    assert!(bullets[1].1 * 2 <= middle && middle <= bullets[2].0 * 2, "{middle}/2 in {bullets:?}");
}

#[test]
fn moving_the_caret_moves_one_picture_and_the_unseen_cursor() {
    let mut engine = field("HHH", vec![]);
    let first = drawn(&mut engine);
    change(&mut engine, 3, vec![caret_at(3)]);
    let second = drawn(&mut engine);
    assert_ne!(caret(&first).destination(), caret(&second).destination());
    let pictures = |frame: &CommittedFrame| {
        let mut ids: Vec<_> =
            frame.graphics().resources().iter().map(GraphicsFrameResource::resource).collect();
        ids.sort_unstable();
        ids
    };
    assert_eq!(pictures(&first), pictures(&second), "nothing new to send");
    let moved = second.ansi().as_str();
    assert!(!moved.contains(' ') && !moved.contains("\x1b[?25"), "no cell changes: {moved:?}");
    for frame in [&first, &second] {
        let cursor = frame.composite().cursor().expect("cursor");
        assert!(!cursor.visible() && !shows_the_cursor(frame), "{:?}", frame.ansi());
        let cell = i32::try_from(cursor.column() * 20).expect("pixel");
        assert!(cell.abs_diff(caret(frame).destination().x) <= 10, "{cursor:?}");
        let address = format!("\x1b[{};{}H\x1b[?2026l", cursor.row() + 1, cursor.column() + 1);
        assert!(frame.ansi().as_str().ends_with(&address), "{:?}", frame.ansi());
    }
}

/// The next frame then knows that its cells are the same without comparing them.
#[test]
fn a_picture_caret_does_not_copy_the_cells_of_an_unchanged_frame() {
    let mut engine = field("HHH", vec![]);
    let first = drawn(&mut engine);
    let second = drawn(&mut engine);
    caret(&second);
    assert!(std::ptr::eq(first.screen().cells(), second.screen().cells()));
}

#[test]
fn a_field_that_loses_the_focus_has_no_caret() {
    let mut engine = field("HHH", vec![]);
    drawn(&mut engine);
    change(&mut engine, 3, vec![property(FIELD, "inputFocused", PropertyValue::Bool(false))]);
    let frame = drawn(&mut engine);
    assert_eq!(frame.graphics().caret(), None);
    assert!(!shows_the_cursor(&frame));
    // A split footer keeps the caret of a frame that does not mention it.
    assert!(frame.ansi().as_str().contains("\x1b[?25l"), "{:?}", frame.ansi());
    let still = drawn(&mut engine);
    assert_eq!(still.ansi().as_str(), "", "said once");
}

#[test]
fn an_empty_field_has_its_caret_where_the_first_letter_will_stand() {
    let filled = drawn(&mut field("HHH", vec![]));
    let empty = drawn(&mut field("", vec![]));
    assert_eq!(caret(&filled).destination(), caret(&empty).destination());
}

/// Two lines of three columns, broken by the field itself.
#[test]
fn the_caret_of_a_wrapped_text_stands_in_its_own_line() {
    let at = |offset| {
        let wrapped = vec![
            style(handle(FIELD), "width", integer(3)),
            style(handle(FIELD), "height", integer(2)),
            property(FIELD, "inputWrap", PropertyValue::Bool(true)),
            caret_at(offset),
        ];
        caret(&drawn(&mut field("HHHHHH", wrapped))).destination()
    };
    let (first, second) = (at(1), at(4));
    assert_eq!((second.x, second.y), (first.x, first.y + 44));
    // After the last letter of a full line it is still in the field, where its clip shows it.
    let end = at(6);
    assert!(40 <= end.x && end.x + 4 <= 100, "{end:?}");
}

#[test]
fn the_caret_takes_the_authored_colour() {
    let color = style(handle(FIELD), "caret-color", text("truecolor:ff8800"));
    let frame = drawn(&mut field("HHH", vec![color]));
    let resource = caret(&frame).resource();
    let mut pictures = frame.graphics().resources().iter();
    let picture = pictures.find(|picture| picture.resource() == resource).expect("caret");
    assert!(picture.rgba().as_chunks::<4>().0.iter().all(|pixel| *pixel == [255, 136, 0, 255]));
}

/// A five-column box over the start of the field.
fn cover(background: &str) -> Vec<Mutation> {
    let over = handle(9);
    vec![
        Mutation::CreateView { handle: over, parent: handle(1) },
        style(over, "position", text("absolute")),
        style(over, "left", integer(1)),
        style(over, "top", integer(0)),
        style(over, "width", integer(5)),
        style(over, "height", integer(2)),
        style(over, "background", text(background)),
        Mutation::Append { parent: handle(1), child: over },
    ]
}

#[test]
fn a_dialog_over_the_field_covers_its_caret() {
    let frame = drawn(&mut field("HHH", cover("truecolor:204080")));
    assert_eq!(frame.graphics().caret(), Some(PictureCaret::Unseen));
    assert!(!shows_the_cursor(&frame), "{:?}", frame.ansi());

    // Beside the dialog the caret is not under it.
    let mut beside = cover("truecolor:204080");
    beside.push(caret_at(9));
    let frame = drawn(&mut field("HHHHHHHHHHHH", beside));
    caret(&frame);

    // A scrim is a picture, and it lies over the caret as over the text.
    let frame = drawn(&mut field("HHH", cover("truecolor:20408080")));
    let order = caret(&frame).z_index();
    let above = frame.graphics().placements().iter().filter(|at| at.z_index() > order).count();
    assert_eq!(above, 1);
}

#[test]
fn a_clip_cuts_the_caret_with_its_line() {
    let at = |offset| {
        let mut engine = field(
            "HHHHHH",
            vec![
                style(handle(3), "overflow", text("hidden")),
                style(handle(3), "align-items", text("start")),
                style(handle(FIELD), "margin-top", integer(1)),
                style(handle(FIELD), "width", integer(3)),
                style(handle(FIELD), "height", integer(2)),
                style(handle(FIELD), "flexShrink", integer(0)),
                property(FIELD, "inputWrap", PropertyValue::Bool(true)),
                caret_at(offset),
            ],
        );
        drawn(&mut engine)
    };
    // The box ends after the first of the two lines.
    assert_eq!(caret(&at(1)).destination().y, 44);
    let below = at(4);
    assert_eq!(below.graphics().caret(), Some(PictureCaret::Unseen));
    assert!(!shows_the_cursor(&below), "{:?}", below.ansi());
}

/// A field in cells keeps the terminal's own cursor.
#[test]
fn a_field_drawn_in_cells_keeps_the_terminal_cursor() {
    let mono = vec![
        style(handle(FIELD), "fontFamily", text("mono")),
        style(handle(3), "height", integer(1)),
    ];
    let frame = drawn(&mut field("HHH", mono));
    assert_eq!(frame.graphics().caret(), None);
    assert!(shows_the_cursor(&frame));
}

/// A focus ring drawn as an outline is painted after the field and has a hole in its middle.
#[test]
fn a_focus_outline_around_the_field_leaves_its_caret() {
    for node in [3, FIELD] {
        let frame = drawn(&mut field(
            "HHH",
            vec![
                style(handle(node), "outline-style", text("solid")),
                style(handle(node), "outline-width", integer(2)),
                style(handle(node), "outline-color", text("truecolor:3388ff")),
            ],
        ));
        assert!(
            matches!(frame.graphics().caret(), Some(PictureCaret::Drawn(_)))
                || shows_the_cursor(&frame),
            "outline on {node}: {:?}, no caret at all",
            frame.graphics().caret()
        );
    }
}

/// A frame whose border is a ring without a fill, over the field.
#[test]
fn a_border_without_a_fill_over_the_field_leaves_its_caret() {
    let over = handle(9);
    let frame = drawn(&mut field(
        "HHH",
        vec![
            Mutation::CreateView { handle: over, parent: handle(1) },
            style(over, "position", text("absolute")),
            style(over, "left", integer(0)),
            style(over, "top", integer(0)),
            style(over, "width", integer(20)),
            style(over, "height", integer(4)),
            style(over, "radius", integer(8)),
            style(over, "border", text("truecolor:3388ff")),
            style(over, "borderWidth", integer(1)),
            Mutation::Append { parent: handle(1), child: over },
        ],
    ));
    assert!(
        matches!(frame.graphics().caret(), Some(PictureCaret::Drawn(_)))
            || shows_the_cursor(&frame),
        "{:?}",
        frame.graphics().caret()
    );
}

/// The image of the text waits for the terminal, that of the caret is there already.
struct DefersText;

impl sytui_engine::GraphicsDeferral for DefersText {
    fn deferred_source_orders(
        &self,
        plan: &sytui_engine::GraphicsFramePlan,
    ) -> std::collections::BTreeSet<usize> {
        let orders = plan.placements().iter().map(|at| at.source_order());
        orders.filter(|order| plan.caret() != Some(PictureCaret::Drawn(*order))).collect()
    }
}

#[test]
fn a_field_whose_text_waits_in_cells_has_the_terminal_cursor() {
    let mut engine = field("HHHiii", vec![caret_at(6)]);
    drawn(&mut engine);
    let value = BoundedText::try_from_str("HHHiiil", MAX_TEXT_BYTES).expect("text");
    change(
        &mut engine,
        3,
        vec![
            Mutation::SetText { handle: handle(FIELD), text: value },
            property(FIELD, "value", text("HHHiiil")),
            caret_at(7),
        ],
    );
    let frame = kitty_frame_on(&mut engine, LARGE, &DefersText);
    let cursor = frame.composite().cursor().expect("cursor");
    let letters: Vec<_> = (0..12)
        .map(|column| frame.screen().text_at(cursor.row(), column).unwrap_or(".").to_owned())
        .collect();
    assert!(
        shows_the_cursor(&frame),
        "cells draw {letters:?} on row {} and the caret belongs at pixel {}, but it is drawn at {:?}",
        cursor.row(),
        cursor.column() * 20,
        caret(&frame).destination()
    );
}

/// A card at half opacity holds the field and an opaque list over it.
#[test]
fn an_opaque_box_in_the_same_translucent_card_covers_the_caret() {
    let over = handle(9);
    let frame = drawn(&mut field(
        "HHH",
        vec![
            style(handle(3), "opacity", integer(128)),
            Mutation::CreateView { handle: over, parent: handle(3) },
            style(over, "position", text("absolute")),
            style(over, "left", integer(0)),
            style(over, "top", integer(0)),
            style(over, "width", integer(8)),
            style(over, "height", integer(2)),
            style(over, "background", text("truecolor:204080")),
            Mutation::Append { parent: handle(3), child: over },
        ],
    ));
    assert_eq!(frame.graphics().caret(), Some(PictureCaret::Unseen));
}

#[test]
fn a_block_or_underline_caret_is_as_wide_as_the_letter_it_stands_on() {
    let at = |shape: &str| {
        let shape = style(handle(FIELD), "caret-shape", text(shape));
        drawn(&mut field("iHHH", vec![caret_at(1), shape]))
    };
    let (block, underline) = (at("block"), at("underline"));
    let (start, end) = letters(&block)[1];
    let holds = |caret: PaintRect| {
        let right = caret.x + i32::try_from(caret.width).expect("width");
        caret.x <= start && end <= right && right <= letters(&block)[2].0 + 1
    };
    let (tall, thin) = (caret(&block).destination(), caret(&underline).destination());
    assert!(holds(tall) && holds(thin), "{tall:?} and {thin:?} on {start}..{end}");
    assert_eq!((tall.y, tall.height, thin.y, thin.height), (22, 44, 62, 4));
    let graphics = block.graphics();
    let reference = caret(&block).resource();
    let picture = graphics.resources().iter().find(|resource| resource.resource() == reference);
    let pixels = picture.expect("picture").rgba();
    assert!(pixels.iter().skip(3).step_by(4).any(|alpha| *alpha < 200), "the letter shows through");
}
