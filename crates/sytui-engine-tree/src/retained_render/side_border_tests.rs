use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

use crate::{
    CommittedFrame, Engine, FramePipelineOptions, LayoutViewport, PixelDimensions, PixelGeometry,
    PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness,
};

const COLUMNS: u16 = 6;
const ROWS: u32 = 3;

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

fn handle(id: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(id).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn style(id: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle: handle(id), name: text(name), value }
}

fn word(id: u64, name: &str, value: &str) -> Mutation {
    style(id, name, PropertyValue::Text(text(value)))
}

/// A red 6x3 box under the root with a one-unit `side` border in `border`.
fn engine(side: &str, border: &str) -> Engine {
    let mutations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        style(1, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(1, "height", PropertyValue::Integer(i64::from(ROWS))),
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::Append { parent: handle(1), child: handle(2) },
        style(2, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(2, "height", PropertyValue::Integer(i64::from(ROWS))),
        word(2, "background", "#ff0000"),
        word(2, "border", border),
        style(2, &format!("border-{side}-width"), PropertyValue::Integer(1)),
        Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
    ];
    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch"))
        .expect("batch applies");
    engine
}

fn pixels(engine: &mut Engine) -> CommittedFrame {
    let layout =
        engine.layout(LayoutViewport { columns: u32::from(COLUMNS), rows: ROWS }).expect("layout");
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
        observed(8, 16),
        observed(u32::from(COLUMNS) * 8, ROWS * 16),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("geometry")
        .expect("observed geometry");
    engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(COLUMNS), geometry)
        .expect("graphics frame")
}

/// The RGBA of the box pixel (`x`, `y`) as the graphics plane shows it: the last placement
/// covering it, or `None` when only cells could paint it.
fn pixel(frame: &CommittedFrame, x: u32, y: u32) -> Option<[u8; 4]> {
    frame.graphics().placements().iter().rev().find_map(|placement| {
        let at = placement.destination();
        let (dx, dy) = (x.checked_add_signed(-at.x)?, y.checked_add_signed(-at.y)?);
        let resource =
            frame.graphics().resources().iter().find(|r| r.resource() == placement.resource())?;
        if dx >= resource.width() || dy >= resource.height() {
            return None;
        }
        let i = usize::try_from((dy * resource.width() + dx) * 4).ok()?;
        resource.rgba()[i..i + 4].try_into().ok()
    })
}

const BOX: u32 = 48;

#[test]
fn a_one_sided_translucent_border_keeps_the_fill_in_the_graphics_image() {
    // (side, border pixel, pixel on the opposite side)
    for (side, edge, far) in [
        ("right", (BOX - 1, 24), (0, 24)),
        ("left", (0, 24), (BOX - 1, 24)),
        ("top", (24, 0), (24, BOX - 1)),
        ("bottom", (24, BOX - 1), (24, 0)),
    ] {
        let frame = pixels(&mut engine(side, "#00ff0040"));
        assert_eq!(pixel(&frame, 24, 24), Some([255, 0, 0, 255]), "{side} fill");
        assert_eq!(pixel(&frame, far.0, far.1), Some([255, 0, 0, 255]), "{side} far side");
        let line = pixel(&frame, edge.0, edge.1).expect("border pixel");
        assert!(line[1] > 0 && line[0] < 255, "{side} border line {line:?}");
        // Only the image draws the line: no box-drawing glyph is stacked under it.
        for column in 0..usize::from(COLUMNS) {
            assert_eq!(frame.screen().text_at(1, column), None, "{side} column {column}");
        }
    }
}

#[test]
fn a_one_sided_opaque_border_is_drawn_with_the_fill_in_the_graphics_image() {
    for (side, edge, far) in [
        ("right", (BOX - 1, 24), (0, 24)),
        ("left", (0, 24), (BOX - 1, 24)),
        ("top", (24, 0), (24, BOX - 1)),
        ("bottom", (24, BOX - 1), (24, 0)),
    ] {
        let frame = pixels(&mut engine(side, "#00ff00"));
        assert_eq!(pixel(&frame, edge.0, edge.1), Some([0, 255, 0, 255]), "{side} border line");
        assert_eq!(pixel(&frame, 24, 24), Some([255, 0, 0, 255]), "{side} fill");
        assert_eq!(pixel(&frame, far.0, far.1), Some([255, 0, 0, 255]), "{side} far side");
        for column in 0..usize::from(COLUMNS) {
            assert_eq!(frame.screen().text_at(1, column), None, "{side} column {column}");
        }
    }
}

#[test]
fn a_transparent_side_does_not_hide_the_others() {
    let sides = |engine: &mut Engine| {
        let mut mutations = vec![word(2, "border", "transparent")];
        for (side, color) in [("right", "#00ff00"), ("bottom", "#0000ff")] {
            mutations.push(word(2, &format!("border-{side}-color"), color));
        }
        for side in ["top", "right", "bottom", "left"] {
            mutations.push(style(2, &format!("border-{side}-width"), PropertyValue::Integer(1)));
        }
        mutations
            .push(Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") });
        engine
            .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch"))
            .expect("batch applies");
    };
    let mut drawn = engine("top", "transparent");
    sides(&mut drawn);
    let frame = pixels(&mut drawn);
    assert_eq!(pixel(&frame, BOX - 1, 24), Some([0, 255, 0, 255]), "right");
    assert_eq!(pixel(&frame, 24, BOX - 1), Some([0, 0, 255, 255]), "bottom");
    assert_eq!(pixel(&frame, 24, 0), Some([255, 0, 0, 255]), "top");
    assert_eq!(pixel(&frame, 0, 24), Some([255, 0, 0, 255]), "left");

    let mut cells = engine("top", "transparent");
    sides(&mut cells);
    cells.layout(LayoutViewport { columns: u32::from(COLUMNS), rows: ROWS }).expect("layout");
    let frame = cells.commit_frame(COLUMNS).expect("cell frame");
    let text = |row, column| frame.screen().text_at(row, column);
    assert_eq!((text(1, 5), text(2, 2)), (Some("│"), Some("─")));
    assert_eq!((text(0, 2), text(1, 0)), (None, None));
}
