#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! A rasterized surface whose inputs did not change is reused from the
//! previous graphics frame instead of being painted and hashed again.

use sytui_engine::{
    CommittedFrame, Engine, FramePipelineOptions, LayoutViewport, PixelDimensions, PixelGeometry,
    PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

const CELL: (u32, u32) = (8, 16);
const COLUMNS: u16 = 8;
const ROWS: u16 = 4;

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn text(value: &str) -> PropertyValue {
    PropertyValue::Text(BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text"))
}

fn style(handle: HostHandle, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle {
        handle,
        name: BoundedText::try_from_str(name, MAX_TEXT_BYTES).expect("name"),
        value,
    }
}

fn apply(engine: &mut Engine, transaction: u64, mut mutations: Vec<Mutation>) {
    mutations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    engine.apply_batch(&batch).expect("batch applies");
}

fn frame(engine: &mut Engine) -> CommittedFrame {
    let viewport = LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) };
    let layout = engine.layout(viewport).expect("layout");
    let generation = PixelGeometryGeneration::new(1, "kitty", 1).expect("generation");
    let observed = |width, height| {
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(width, height).expect("dimensions"),
            generation.clone(),
        )
    };
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        observed(CELL.0, CELL.1),
        observed(u32::from(COLUMNS) * CELL.0, u32::from(ROWS) * CELL.1),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("geometry")
        .expect("observed geometry");
    engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(COLUMNS), geometry)
        .expect("graphics frame")
}

/// Address of the first raster resource's pixels.
fn pixels(frame: &CommittedFrame) -> *const u8 {
    frame.graphics().resources().first().expect("raster resource").rgba().as_ptr()
}

#[test]
fn an_unchanged_surface_reuses_its_pixels_and_a_changed_one_repaints() {
    let root = handle(1);
    let card = handle(2);
    let label = handle(3);
    let mut engine = Engine::new();
    apply(
        &mut engine,
        1,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: card, parent: root },
            Mutation::CreateView { handle: label, parent: root },
            style(card, "width", PropertyValue::Integer(6)),
            style(card, "height", PropertyValue::Integer(2)),
            style(card, "radius", PropertyValue::Integer(8)),
            style(card, "background", text("blue")),
            style(label, "width", PropertyValue::Integer(2)),
            style(label, "height", PropertyValue::Integer(1)),
            Mutation::Append { parent: root, child: card },
            Mutation::Append { parent: root, child: label },
        ],
    );
    let first = frame(&mut engine);

    // An unrelated change elsewhere keeps the card's raster input.
    apply(&mut engine, 2, vec![style(label, "background", text("red"))]);
    let unrelated = frame(&mut engine);
    assert_eq!(pixels(&unrelated), pixels(&first), "unchanged card reuses its pixels");

    apply(&mut engine, 3, vec![style(card, "background", text("green"))]);
    let recolored = frame(&mut engine);
    assert_ne!(pixels(&recolored), pixels(&first), "a recolored card repaints");
    assert_ne!(
        recolored.graphics().resources()[0].rgba(),
        first.graphics().resources()[0].rgba(),
        "and its pixels change"
    );
}
