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

/// The shadow and the outline reach past a box as long as a frame can hold.
#[test]
fn a_very_tall_box_keeps_its_outline_and_shadow_on_screen() {
    let color = StylePaintColor::Rgba { red: 0, green: 255, blue: 0, alpha: 255 };
    let left_edge = |rows: i64| {
        let mut engine =
            scene(&[("outline-style", "solid"), ("outline-color", "truecolor:ffffff")]);
        let shadow = StyleShadowValue::new(0, 4, 8, 0, color).expect("shadow");
        let card = handle(3);
        amend(
            &mut engine,
            vec![
                style(card, "outline-width", PropertyValue::Integer(2)),
                style(card, "shadow", PropertyValue::Shadow(Some(shadow))),
                style(card, "height", PropertyValue::Integer(rows)),
                style(card, "flex-shrink", PropertyValue::Integer(0)),
            ],
        );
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
                .filter(|(pixel, x)| *x == CARD_LEFT - 1 && **pixel == [255; 4])
                .count();
        }
        white
    };
    for rows in [100, 2_046, 2_048, 32_766, 32_768] {
        assert!(left_edge(rows) >= 90, "{rows} rows: {}", left_edge(rows));
    }
}
