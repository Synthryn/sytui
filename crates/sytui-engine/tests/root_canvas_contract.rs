#![expect(clippy::expect_used, reason = "Contract fixtures fail immediately on invalid setup.")]

//! CSS canvas propagation: the root element's background paints every viewport
//! cell that no element paints.

use sytui_engine::{
    Engine, FramePipelineOptions, LayoutViewport, PixelDimensions, PixelGeometry,
    PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("bounded text")
}

fn handle(value: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(value).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn set(target: HostHandle, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle: target, name: text(name), value }
}

/// A 4x1 root in an 8x3 viewport, optionally with a red 2x1 child.
fn styles(root_background: Option<&str>) -> Vec<Mutation> {
    let (root, child) = (handle(1), handle(2));
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: child, parent: root },
        set(root, "width", PropertyValue::Integer(4)),
        set(root, "height", PropertyValue::Integer(1)),
        set(child, "width", PropertyValue::Integer(2)),
        set(child, "height", PropertyValue::Integer(1)),
        set(child, "background", PropertyValue::Text(text("red"))),
    ];
    if let Some(color) = root_background {
        mutations.push(set(root, "background", PropertyValue::Text(text(color))));
    }
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    mutations
}

fn styles_at(root_background: Option<&str>) -> Vec<Vec<sytui_engine::TextStyle>> {
    let mut engine = Engine::new();
    engine
        .apply_batch(
            &MutationBatch::new(CURRENT_PROTOCOL_REVISION, styles(root_background)).expect("batch"),
        )
        .expect("apply");
    engine.layout(LayoutViewport { columns: 8, rows: 3 }).expect("layout");
    let frame = engine.commit_frame(8).expect("frame");
    let screen = frame.screen();
    (0..3)
        .map(|row| (0..8).map(|column| screen.cell(row, column).expect("cell").style()).collect())
        .collect()
}

#[test]
fn the_root_background_fills_cells_no_element_paints() {
    let blue = styles_at(Some("blue"));
    let bare = styles_at(None);
    // The root's own cells and every cell outside it share the root color.
    for (row, column) in [(0, 2), (0, 3), (0, 4), (0, 7), (1, 0), (2, 7)] {
        assert_eq!(blue[row][column], blue[0][3], "cell {row},{column}");
    }
    assert_ne!(blue[0][3], bare[0][3], "the root color must differ from the unpainted cell");
    assert_eq!(bare[1][0], bare[2][7], "without a root background nothing is filled");
    // The red child still paints over the canvas.
    assert_ne!(blue[0][0], blue[0][3]);
}

#[test]
fn the_pixel_route_paints_the_root_background_across_the_viewport() {
    let mut engine = Engine::new();
    engine
        .apply_batch(
            &MutationBatch::new(CURRENT_PROTOCOL_REVISION, styles(Some("blue"))).expect("batch"),
        )
        .expect("apply");
    let layout = engine.layout(LayoutViewport { columns: 8, rows: 3 }).expect("layout");
    let generation = PixelGeometryGeneration::new(1, "canvas", 1).expect("generation");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(8, 16).expect("cell"),
            generation.clone(),
        ),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(64, 48).expect("window"),
            generation.clone(),
        ),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("projection")
        .expect("observed geometry");
    let frame = engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(8), geometry)
        .expect("frame");
    let screen = frame.screen();
    let canvas = screen.cell(0, 3).expect("cell").style();
    for (row, column) in [(0, 7), (1, 0), (2, 7)] {
        assert_eq!(screen.cell(row, column).expect("cell").style(), canvas, "cell {row},{column}");
    }
}
