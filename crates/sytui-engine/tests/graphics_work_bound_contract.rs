#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! A direct raster group spanning the screen costs its surface once plus each
//! entry's own area, so a screen-wide frame of many small shapes (here with a
//! shadow, as a card elevation paints) stays on the graphics route.

use sytui_engine::{
    Engine, FramePipelineOptions, LayoutViewport, PixelDimensions, PixelGeometry,
    PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, StylePaintColor, StyleShadowValue,
    TransactionId,
};

const CELL: (u32, u32) = (8, 16);
const COLUMNS: u16 = 240;
const ROWS: u16 = 68;
const PANELS: u64 = 60;

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn style(handle: HostHandle, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle {
        handle,
        name: BoundedText::try_from_str(name, MAX_TEXT_BYTES).expect("name"),
        value,
    }
}

fn text(value: &str) -> PropertyValue {
    PropertyValue::Text(BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text"))
}

#[test]
fn a_screen_wide_group_of_small_shapes_keeps_graphics() {
    let root = handle(1);
    let wrap = handle(1000);
    let shadow = StyleShadowValue::new(
        0,
        4,
        6,
        0,
        StylePaintColor::Rgba { red: 0, green: 0, blue: 0, alpha: 128 },
    )
    .expect("shadow");
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        style(root, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(root, "height", PropertyValue::Integer(i64::from(ROWS))),
        Mutation::CreateView { handle: wrap, parent: root },
        style(wrap, "opacity", PropertyValue::Integer(128)),
        Mutation::Append { parent: root, child: wrap },
    ];
    for index in 0..PANELS {
        let panel = handle(index + 2);
        mutations.extend([
            Mutation::CreateView { handle: panel, parent: wrap },
            style(panel, "width", PropertyValue::Integer(3 + i64::try_from(index).expect("i") * 4)),
            style(panel, "height", PropertyValue::Integer(1)),
            style(panel, "shadow", PropertyValue::Shadow(Some(shadow))),
        ]);
        mutations.push(Mutation::Append { parent: wrap, child: panel });
    }
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let layout = engine
        .layout(LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) })
        .expect("layout");
    let generation = PixelGeometryGeneration::new(1, "kitty", 1).expect("generation");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(CELL.0, CELL.1).expect("cell"),
            generation.clone(),
        ),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(u32::from(COLUMNS) * CELL.0, u32::from(ROWS) * CELL.1)
                .expect("window"),
            generation.clone(),
        ),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("geometry")
        .expect("observed geometry");
    let frame = engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(COLUMNS), geometry)
        .expect("graphics frame");
    assert!(
        !frame.graphics().is_cell_only_fallback(),
        "fallback: {:?}",
        frame.graphics().fallback_error()
    );
    assert!(!frame.graphics().resources().is_empty());
}
