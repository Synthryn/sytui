#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]
//! The picture of a text holds all of its ink. Accents, marks and shadows leave the line box, and
//! a line centred in an even number of free rows stands on a half row, where nothing else pads it.

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod graphics_transform_common;
mod handle_fixture;
mod style_fixture;
use graphics_transform_common::*;

use std::ops::Range;

use sytui_engine::{CommittedFrame, Engine, NoGraphicsDeferral};
use sytui_protocol::{
    BoundedText, MAX_TEXT_BYTES, Mutation, PropertyValue, StylePaintColor, StyleShadowValue,
};

/// A row, then an unfilled box of 12x2 cells centring `label`.
fn centred(label: &str, extra: Vec<Mutation>) -> Engine {
    let mut engine = flat_scene(&[]);
    let (root, spacer, card, words) = (handle(1), handle(2), handle(3), handle(4));
    let mut mutations = vec![
        style(root, "direction", text("column")),
        style(spacer, "height", PropertyValue::Integer(1)),
        style(card, "background", text("transparent")),
        style(card, "width", PropertyValue::Integer(12)),
        style(card, "height", PropertyValue::Integer(2)),
        style(card, "align-items", text("center")),
        style(card, "justify-content", text("center")),
        Mutation::CreateText {
            handle: words,
            parent: card,
            text: BoundedText::try_from_str(label, MAX_TEXT_BYTES).expect("text"),
        },
        style(words, "foreground", text("truecolor:ffffff")),
        Mutation::Append { parent: card, child: words },
    ];
    mutations.extend(extra);
    amend(&mut engine, mutations);
    engine
}

fn shadow() -> Vec<Mutation> {
    let color = StylePaintColor::Rgba { red: 255, green: 0, blue: 0, alpha: 255 };
    let value = StyleShadowValue::new(1, 3, 0, 0, color).expect("shadow");
    vec![style(handle(4), "textShadow", PropertyValue::Shadow(Some(value)))]
}

/// The pixel rows of the screen the frame's one picture has ink in.
fn ink_rows(frame: &CommittedFrame) -> Range<i32> {
    let graphics = frame.graphics();
    assert_eq!((graphics.placements().len(), graphics.resources().len()), (1, 1));
    let placement = graphics.placements().first().expect("placement");
    let resource = graphics.resources().first().expect("image");
    let stride = usize::try_from(resource.width() * 4).expect("stride");
    let inked: Vec<i32> = (placement.destination().y..)
        .zip(resource.rgba().chunks(stride))
        .filter(|(_, row)| row.iter().skip(3).step_by(4).any(|alpha| *alpha != 0))
        .map(|(y, _)| y)
        .collect();
    let (first, last) = (inked.first().expect("ink"), inked.last().expect("ink"));
    *first..last + 1
}

/// The ink rows of `label` in the picture the frame has of it.
fn own_size(label: &str, cell: (u32, u32), extra: Vec<Mutation>) -> Range<i32> {
    ink_rows(&kitty_frame_on(&mut centred(label, extra), cell, &NoGraphicsDeferral))
}

const VIETNAMESE: &str = "\u{1ea8} \u{1ed8} \u{c5} \u{1ef5}";

#[test]
fn vietnamese_capitals_keep_their_accents_on_a_half_row() {
    assert_eq!(own_size(VIETNAMESE, (8, 16), Vec::new()), 22..40);
    assert_eq!(own_size(VIETNAMESE, (9, 19), Vec::new()), 26..48);
    assert_eq!(own_size(VIETNAMESE, (17, 37), Vec::new()), 52..93);
}

#[test]
fn a_text_shadow_keeps_the_part_below_its_line() {
    assert_eq!(own_size("Agf jy", (10, 22), shadow()), 37..59);
}

#[test]
fn thai_marks_are_whole_where_a_font_has_them() {
    // The fonts are the system's, so the numbers are too: a translucent box is one picture of all
    // its rows and shows where the ink ends.
    let label = "\u{e1b}\u{e39}\u{e48}\u{e0d}\u{e35}\u{e48} \u{1ea8}";
    let translucent = vec![style(handle(3), "opacity", PropertyValue::Integer(254))];
    assert_eq!(own_size(label, (9, 19), Vec::new()), own_size(label, (9, 19), translucent));
}

#[test]
fn a_text_with_ink_outside_its_line_moves_without_a_new_image() {
    let first = kitty_frame(&mut centred(VIETNAMESE, shadow()));
    let moved = vec![style(handle(3), "translate", text("1 0 0 1 0 0"))];
    let mut engine = centred(VIETNAMESE, shadow().into_iter().chain(moved).collect());
    let second = kitty_frame(&mut engine);
    let image = |frame: &CommittedFrame| {
        let images = frame.graphics().resources();
        images.iter().map(sytui_engine::GraphicsFrameResource::resource).collect::<Vec<_>>()
    };
    assert_eq!(image(&first), image(&second));
    assert_eq!(ink_rows(&first).start + 1, ink_rows(&second).start);
}
