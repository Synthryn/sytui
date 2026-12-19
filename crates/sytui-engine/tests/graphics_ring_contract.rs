#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]
//! A ring is one box-shadow: on the pixel route it is drawn as pixels only. The one-cell line
//! frame belongs to the cell route and must not appear around a ringed box on graphics.

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod graphics_transform_common;
use graphics_transform_common::*;

use sytui_protocol::{Mutation, PropertyValue, StylePaintColor, StyleShadowValue};

fn ringed() -> Vec<Vec<String>> {
    let mut engine = card_scene(&[], false, 8);
    let card = handle(3);
    let color = StylePaintColor::Rgba { red: 255, green: 0, blue: 0, alpha: 255 };
    let ring = StyleShadowValue::new(0, 0, 0, 1, color).expect("shadow");
    let mut mutations = vec![style(card, "shadow", PropertyValue::Shadow(Some(ring)))];
    mutations.push(Mutation::Commit {
        transaction: sytui_protocol::TransactionId::new(2).expect("transaction"),
    });
    let batch =
        sytui_protocol::MutationBatch::new(sytui_protocol::CURRENT_PROTOCOL_REVISION, mutations)
            .expect("batch");
    engine.apply_batch(&batch).expect("applies");
    let frame = kitty_frame(&mut engine);
    (0..usize::from(ROWS))
        .map(|row| {
            (0..usize::from(COLUMNS))
                .map(|column| frame.screen().text_at(row, column).unwrap_or(" ").to_owned())
                .collect()
        })
        .collect()
}

#[test]
fn an_outer_ring_on_graphics_emits_no_cell_frame() {
    let grid = ringed();
    for (row, cells) in grid.iter().enumerate() {
        assert!(cells.iter().all(|cell| cell.trim().is_empty()), "row {row}: {cells:?}");
    }
}
