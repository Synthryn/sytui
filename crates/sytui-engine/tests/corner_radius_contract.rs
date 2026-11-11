#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! Per-corner border radii, rendered through the retained graphics path.
//!
//! A corner override (`radiusTopLeft` and friends) replaces the shared
//! `radius` for that corner only; like CSS, radii that would overlap on one
//! side shrink proportionally.

use sytui_engine::{
    CornerRadii, Engine, FramePipelineOptions, LayoutViewport, PixelDimensions, PixelGeometry,
    PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

const CELL: (u32, u32) = (8, 16);
const COLUMNS: u16 = 4;
const ROWS: u16 = 2;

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

/// RGBA of one white 32x32-pixel box with the given radius keys, as the terminal shows it.
fn render(radii: &[(&str, i64)]) -> (u32, Vec<u8>) {
    let root = handle(1);
    let panel = handle(2);
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: panel, parent: root },
        style(root, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(root, "height", PropertyValue::Integer(i64::from(ROWS))),
        style(panel, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(panel, "height", PropertyValue::Integer(i64::from(ROWS))),
        style(
            panel,
            "background",
            PropertyValue::Text(BoundedText::try_from_str("white", MAX_TEXT_BYTES).expect("text")),
        ),
    ];
    for (key, radius) in radii {
        mutations.push(style(panel, key, PropertyValue::Integer(*radius)));
    }
    mutations.push(Mutation::Append { parent: root, child: panel });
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
    // Cells fill the box; each surface replaces the cells it covers.
    let (width, height) = (u32::from(COLUMNS) * CELL.0, u32::from(ROWS) * CELL.1);
    let mut rgba = vec![255; usize::try_from(width * height * 4).expect("box bytes")];
    let graphics = frame.graphics();
    for placement in graphics.placements() {
        let resource = graphics
            .resources()
            .iter()
            .find(|resource| resource.resource() == placement.resource())
            .expect("placed resource");
        let destination = placement.destination();
        let (left, top) = (
            u32::try_from(destination.x).expect("left"),
            u32::try_from(destination.y).expect("top"),
        );
        for row in 0..resource.height() {
            let source = usize::try_from(row * resource.width() * 4).expect("source");
            let target = usize::try_from(((top + row) * width + left) * 4).expect("target");
            let length = usize::try_from(resource.width() * 4).expect("row bytes");
            rgba[target..target + length]
                .copy_from_slice(&resource.rgba()[source..source + length]);
        }
    }
    (width, rgba)
}

fn alpha(surface: &(u32, Vec<u8>), x: u32, y: u32) -> u8 {
    let (width, rgba) = surface;
    rgba[usize::try_from((y * width + x) * 4 + 3).expect("index")]
}

/// Corner pixels clockwise from the top-left of the 32x32 box.
fn corner_alphas(surface: &(u32, Vec<u8>)) -> [u8; 4] {
    [alpha(surface, 0, 0), alpha(surface, 31, 0), alpha(surface, 31, 31), alpha(surface, 0, 31)]
}

#[test]
fn a_corner_override_squares_or_rounds_only_its_own_corner() {
    assert_eq!(corner_alphas(&render(&[("radius", 8)])), [0; 4], "shared radius");
    assert_eq!(
        corner_alphas(&render(&[("radius", 8), ("radiusTopLeft", 0)])),
        [255, 0, 0, 0],
        "rounded-lg rounded-tl-none"
    );
    assert_eq!(
        corner_alphas(&render(&[("radiusTopRight", 8), ("radiusBottomLeft", 8)])),
        [255, 0, 255, 0],
        "only the named corners round"
    );
    let center = render(&[("radius", 8), ("radiusBottomRight", 0)]);
    assert_eq!(alpha(&center, 16, 16), 255, "the body stays opaque");
}

#[test]
fn radii_that_overlap_on_a_side_shrink_proportionally_like_css() {
    // Top side: 30 + 10 > 20, so every radius scales by 20 / 40.
    let radii = CornerRadii { top_left: 30, top_right: 10, bottom_right: 6, bottom_left: 0 };
    assert_eq!(
        radii.fitted(20, 100),
        CornerRadii { top_left: 15, top_right: 5, bottom_right: 3, bottom_left: 0 }
    );
    assert_eq!(CornerRadii::uniform(4).fitted(20, 100), CornerRadii::uniform(4), "fits as is");
}
