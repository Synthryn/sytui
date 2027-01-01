#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod graphics_transform_common;
mod handle_fixture;
mod style_fixture;
use graphics_transform_common::*;

use sytui_protocol::{PropertyValue, StylePaintColor, StyleShadowValue};

#[test]
fn an_outer_ring_on_graphics_emits_no_cell_frame() {
    let mut engine = scene(&[]);
    let color = StylePaintColor::Rgba { red: 255, green: 0, blue: 0, alpha: 255 };
    let ring = StyleShadowValue::new(0, 0, 0, 1, color).expect("shadow");
    amend(&mut engine, vec![style(handle(3), "shadow", PropertyValue::Shadow(Some(ring)))]);
    let frame = kitty_frame(&mut engine);
    for row in 0..usize::from(ROWS) {
        for column in 0..usize::from(COLUMNS) {
            let cell = frame.screen().text_at(row, column);
            assert!(cell.is_none_or(|cell| cell.trim().is_empty()), "{row},{column}: {cell:?}");
        }
    }
}

/// How many pixels of column `x` are white in the pictures of a card `rows` rows tall.
fn white_in_column(
    styles: &[(&str, &str)],
    more: &[(&str, PropertyValue)],
    rows: i64,
    x: i32,
) -> usize {
    let mut engine = scene(styles);
    let card = handle(3);
    let mut operations = vec![
        style(card, "height", PropertyValue::Integer(rows)),
        style(card, "flex-shrink", PropertyValue::Integer(0)),
    ];
    operations.extend(more.iter().map(|(name, value)| style(card, name, value.clone())));
    amend(&mut engine, operations);
    let frame = kitty_frame(&mut engine);
    let mut white = 0;
    for placement in frame.graphics().placements() {
        let picture = frame
            .graphics()
            .resources()
            .iter()
            .find(|resource| resource.resource() == placement.resource())
            .expect("picture");
        let across = (placement.destination().x..).take(picture.width() as usize).cycle();
        white += picture
            .rgba()
            .as_chunks::<4>()
            .0
            .iter()
            .zip(across)
            .filter(|(pixel, column)| *column == x && **pixel == [255; 4])
            .count();
    }
    white
}

/// The shadow and the outline reach past a box as long as a frame can hold.
#[test]
fn a_very_tall_box_keeps_its_outline_and_shadow_on_screen() {
    let color = StylePaintColor::Rgba { red: 0, green: 255, blue: 0, alpha: 255 };
    let shadow = StyleShadowValue::new(0, 4, 8, 0, color).expect("shadow");
    let more = [
        ("outline-width", PropertyValue::Integer(2)),
        ("shadow", PropertyValue::Shadow(Some(shadow))),
    ];
    let outline = [("outline-style", "solid"), ("outline-color", "truecolor:ffffff")];
    for rows in [100, 2_046, 2_048, 32_766, 32_768] {
        let white = white_in_column(&outline, &more, rows, CARD_LEFT - 1);
        assert!(white >= 90, "{rows} rows: {white}");
    }
}

/// A list or table with a border is as tall as its rows.
#[test]
fn a_very_tall_box_keeps_its_border_on_screen() {
    let border = [("border", "truecolor:ffffff")];
    let widths = ["top", "right", "bottom", "left"].map(|side| format!("border-{side}-width"));
    for radius in [0, 8] {
        let mut more = vec![("radius", PropertyValue::Integer(radius))];
        more.extend(widths.iter().map(|name| (name.as_str(), PropertyValue::Integer(1))));
        for rows in [100, 130, 300, 2_048, 32_768] {
            let white = white_in_column(&border, &more, rows, CARD_LEFT);
            assert!(white >= 80, "{rows} rows, radius {radius}: {white}");
        }
    }
}
