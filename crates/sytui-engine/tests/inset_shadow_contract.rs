#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! Inset shadows paint inside their box, as CSS `box-shadow: inset` does.
//! Expected pixels follow from the geometry: with no blur or spread, the
//! shadow covers exactly the strip the offset hole uncovers.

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

/// RGBA of a 16x16 white box with an opaque black inset shadow.
fn render(offset_x: i32, spread: u32, alpha: u8, blur_radius: u32) -> (u32, Vec<u8>) {
    let root = handle(1);
    let panel = handle(2);
    let shadow = StyleShadowValue::new(
        offset_x,
        0,
        blur_radius,
        spread,
        StylePaintColor::Rgba { red: 0, green: 0, blue: 0, alpha },
    )
    .expect("shadow");
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: panel, parent: root },
            style(root, "width", PropertyValue::Integer(2)),
            style(root, "height", PropertyValue::Integer(1)),
            style(panel, "width", PropertyValue::Integer(2)),
            style(panel, "height", PropertyValue::Integer(1)),
            style(panel, "background", text("truecolor:ffffff")),
            style(panel, "shadow", PropertyValue::Shadow(Some(shadow))),
            style(panel, "shadowInset", PropertyValue::Bool(true)),
            Mutation::Append { parent: root, child: panel },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let layout = engine.layout(LayoutViewport { columns: 2, rows: 1 }).expect("layout");
    let generation = PixelGeometryGeneration::new(1, "kitty", 1).expect("generation");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(CELL.0, CELL.1).expect("cell"),
            generation.clone(),
        ),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(2 * CELL.0, CELL.1).expect("window"),
            generation.clone(),
        ),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("geometry")
        .expect("observed geometry");
    let frame = engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(2), geometry)
        .expect("graphics frame");
    assert_eq!(frame.graphics().resources().len(), 1, "one surface");
    let resource = frame.graphics().resources().first().expect("resource");
    // A uniform surface (a collapsed hole) is retained as one 1x1 pixel the
    // terminal scales over the box.
    assert!(
        matches!((resource.width(), resource.height()), (16, 16) | (1, 1)),
        "the shadow stays in its box"
    );
    (resource.width(), resource.rgba().to_vec())
}

fn pixel(surface: &(u32, Vec<u8>), x: u32, y: u32) -> [u8; 4] {
    let (width, rgba) = surface;
    if rgba.len() == 4 {
        return rgba[..].try_into().expect("uniform pixel");
    }
    let index = usize::try_from((y * width + x) * 4).expect("index");
    rgba[index..index + 4].try_into().expect("pixel")
}

const BLACK: [u8; 4] = [0, 0, 0, 255];
// The opaque square background stays in cells beneath the placement, so the
// surface holds only the shadow; the hole is transparent.
const CLEAR: [u8; 4] = [0, 0, 0, 0];

#[test]
fn an_offset_inset_shadow_fills_the_strip_the_hole_uncovers() {
    // Offset 3 to the right: the hole spans x 3..19, so x 0..3 is shadowed.
    let surface = render(3, 0, 255, 0);
    for y in [0, 8, 15] {
        assert_eq!(pixel(&surface, 0, y), BLACK);
        assert_eq!(pixel(&surface, 2, y), BLACK);
        assert_eq!(pixel(&surface, 3, y), CLEAR);
        assert_eq!(pixel(&surface, 15, y), CLEAR);
    }
}

#[test]
fn a_negative_offset_shadows_the_opposite_edge() {
    let surface = render(-3, 0, 255, 0);
    assert_eq!(pixel(&surface, 0, 8), CLEAR);
    assert_eq!(pixel(&surface, 12, 8), CLEAR);
    assert_eq!(pixel(&surface, 13, 8), BLACK);
    assert_eq!(pixel(&surface, 15, 8), BLACK);
}

#[test]
fn spread_shrinks_the_hole_into_a_ring() {
    // Spread 2 with no offset: the hole spans 2..14 on both axes.
    let surface = render(0, 2, 255, 0);
    assert_eq!(pixel(&surface, 1, 8), BLACK);
    assert_eq!(pixel(&surface, 8, 1), BLACK);
    assert_eq!(pixel(&surface, 14, 8), BLACK);
    assert_eq!(pixel(&surface, 2, 2), CLEAR);
    assert_eq!(pixel(&surface, 8, 8), CLEAR);
}

#[test]
fn a_translucent_inset_shadow_keeps_its_alpha() {
    let surface = render(3, 0, 128, 0);
    assert_eq!(pixel(&surface, 1, 8), [0, 0, 0, 128]);
    assert_eq!(pixel(&surface, 8, 8), CLEAR);
}

#[test]
fn blur_does_not_invent_transparency_at_the_raster_surface_boundary() {
    // Spread 8 collapses the 16x16 hole. A constant shadow field stays
    // constant under blur, including the box and surface boundaries.
    let surface = render(0, 8, 255, 3);
    for y in 0..16 {
        for x in 0..16 {
            assert_eq!(pixel(&surface, x, y), BLACK, "({x},{y})");
        }
    }
}
