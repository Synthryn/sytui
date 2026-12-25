#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

mod handle_fixture;
mod promoted_text_common;
mod style_fixture;
use promoted_text_common::*;
use sytui_engine::{Engine, PixelDimensions};
use sytui_protocol::PropertyValue;

/// The card with a Tailwind elevation-scale shadow: `(offset y, blur)` logical pixels.
fn shadowed_card(y: i32, blur: u32) -> Engine {
    let shadow = sytui_protocol::StyleShadowValue::new(
        0,
        y,
        blur,
        0,
        sytui_protocol::StylePaintColor::Rgba { red: 0, green: 0, blue: 0, alpha: 0x80 },
    )
    .expect("shadow");
    let mut engine = labelled_card("Hello", &[("shadow", PropertyValue::Shadow(Some(shadow)))]);
    engine.set_cell_pixel_metrics(Some(PixelDimensions::try_new(CELL.0, CELL.1).expect("cell")));
    engine
}

#[test]
fn shadow_presets_are_blurred_offset_layers_on_the_pixel_route_that_grow_with_the_preset() {
    // The 12x3 card covers (0, 0) to (96, 48) device pixels.
    let (card_right, card_bottom) =
        (12 * i32::try_from(CELL.0).expect("cell"), 3 * i32::try_from(CELL.1).expect("cell"));
    let mut areas = Vec::new();
    for (preset, y, blur) in [("sm", 1, 3), ("md", 4, 8), ("lg", 8, 16), ("xl", 12, 24)] {
        let mut engine = shadowed_card(y, blur);
        let frame = frame(&mut engine);
        let [placement] = frame.graphics().placements() else {
            panic!("{preset}: one shadow layer: {:?}", frame.graphics().placements());
        };
        let layer = placement.destination();
        assert!(
            layer.x < 0 && layer.x + i32::try_from(layer.width).expect("width") > card_right,
            "{preset}: the blur reaches past the card's sides: {layer:?}"
        );
        assert!(
            layer.y + i32::try_from(layer.height).expect("height") > card_bottom,
            "{preset}: the offset moves it below the card: {layer:?}"
        );
        // Just under the card's bottom edge the shadow is partial: a blur, not a solid fill. It is
        // blended over the root's `101010`, which the full shadow would darken to 8.
        let resource = frame.graphics().resources().first().expect("shadow layer");
        let [red, _, _, alpha] = pixel(
            resource,
            u32::try_from(card_right / 2 - layer.x).expect("x"),
            u32::try_from(card_bottom + 2 - layer.y).expect("y"),
        );
        assert!(alpha == 255 && red > 8 && red < 16, "{preset}: blurred {red} at {alpha}");
        areas.push(layer.width * layer.height);
    }
    assert!(areas.windows(2).all(|pair| pair[0] <= pair[1]) && areas[0] < areas[3], "{areas:?}");
    // No shadow, no layer.
    let mut plain = labelled_card("Hello", &[]);
    plain.set_cell_pixel_metrics(Some(PixelDimensions::try_new(CELL.0, CELL.1).expect("cell")));
    assert_eq!(frame(&mut plain).graphics().placements(), []);
}
