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
