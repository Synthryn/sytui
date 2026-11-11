#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! D-32: `translate` and `scale` move and scale boxes on the pixel (Kitty) route; the cell
//! route keeps the layout box.

use sytui_engine::{
    CommittedFrame, Engine, FramePipelineOptions, LayoutViewport, PixelDimensions, PixelGeometry,
    PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness, RasterPromotionProfile,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

const CELL: (u32, u32) = (8, 16);
const COLUMNS: u16 = 30;
const ROWS: u16 = 6;
/// The spacer is ten cells wide, the card eight: it spans pixels 80..144.
const CARD_LEFT: i32 = 80;
const CARD_WIDTH: u32 = 64;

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

/// A rounded card (so it paints as its own surface) after a ten-cell spacer, with the given
/// extra styles on the card.
fn scene(card_styles: &[(&str, &str)]) -> Engine {
    scene_with_child(card_styles, false)
}

/// `scene`, optionally with a two-cell rounded child at the card's top-left.
fn scene_with_child(card_styles: &[(&str, &str)], child: bool) -> Engine {
    let (root, spacer, card, inner) = (handle(1), handle(2), handle(3), handle(4));
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: spacer, parent: root },
        Mutation::CreateView { handle: card, parent: root },
        style(root, "direction", text("row")),
        style(root, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(root, "height", PropertyValue::Integer(i64::from(ROWS))),
        style(spacer, "width", PropertyValue::Integer(10)),
        style(spacer, "height", PropertyValue::Integer(4)),
        style(card, "width", PropertyValue::Integer(8)),
        style(card, "height", PropertyValue::Integer(4)),
        style(card, "radius", PropertyValue::Integer(8)),
        style(card, "background", text("blue")),
    ];
    mutations.extend(card_styles.iter().map(|(name, value)| style(card, name, text(value))));
    if child {
        mutations.extend([
            Mutation::CreateView { handle: inner, parent: card },
            style(inner, "width", PropertyValue::Integer(2)),
            style(inner, "height", PropertyValue::Integer(2)),
            style(inner, "radius", PropertyValue::Integer(8)),
            style(inner, "background", text("red")),
            Mutation::Append { parent: card, child: inner },
        ]);
    }
    mutations.push(Mutation::Append { parent: root, child: spacer });
    mutations.push(Mutation::Append { parent: root, child: card });
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    engine
}

fn kitty_frame(engine: &mut Engine) -> CommittedFrame {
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
        .commit_frame_with_pixel_geometry_profile(
            FramePipelineOptions::new(COLUMNS),
            geometry,
            RasterPromotionProfile::conservative(),
        )
        .expect("graphics frame")
}

/// The box the card's pixels span. A card where layout put it is pixels
/// only at its four corners; a transformed card is one surface.
fn card_destination(card_styles: &[(&str, &str)]) -> (i32, i32, u32, u32) {
    let frame = kitty_frame(&mut scene(card_styles));
    let destinations: Vec<_> = frame
        .graphics()
        .placements()
        .iter()
        .map(|placement| placement.destination())
        .filter(|destination| destination.width < u32::from(COLUMNS) * CELL.0)
        .collect();
    assert!(matches!(destinations.len(), 1 | 4), "{destinations:?}");
    let edge = |origin: i32, extent: u32| origin + i32::try_from(extent).expect("extent");
    let left = destinations.iter().map(|rect| rect.x).min().expect("surface");
    let top = destinations.iter().map(|rect| rect.y).min().expect("surface");
    let right = destinations.iter().map(|rect| edge(rect.x, rect.width)).max().expect("surface");
    let bottom = destinations.iter().map(|rect| edge(rect.y, rect.height)).max().expect("surface");
    (
        left,
        top,
        u32::try_from(right - left).expect("width"),
        u32::try_from(bottom - top).expect("height"),
    )
}

#[test]
fn an_untransformed_card_sits_where_layout_put_it() {
    assert_eq!(card_destination(&[]), (CARD_LEFT, 0, CARD_WIDTH, 64));
}

#[test]
fn translate_moves_the_surface_by_pixels_percent_and_cells() {
    // 24 logical px at 16 px per cell height is 24 device px (three cells).
    assert_eq!(card_destination(&[("translate", "24 0 0 0 0 0")]), (CARD_LEFT + 24, 0, 64, 64));
    // 100% of the box width.
    assert_eq!(card_destination(&[("translate", "0 100 0 0 0 0")]), (CARD_LEFT + 64, 0, 64, 64));
    // Two cells right and one down.
    assert_eq!(card_destination(&[("translate", "0 0 2 0 0 1")]), (CARD_LEFT + 16, 16, 64, 64));
    // Negative moves left, back over the spacer.
    assert_eq!(card_destination(&[("translate", "-16 0 0 0 0 0")]), (CARD_LEFT - 16, 0, 64, 64));
}

#[test]
fn scale_grows_the_surface_about_its_centre() {
    // Twice as wide about the centre (x 112): 48..176.
    assert_eq!(card_destination(&[("scale", "2 1")]), (48, 0, 128, 64));
    // Half as tall about the centre (y 32): 16..48.
    assert_eq!(card_destination(&[("scale", "1 0.5")]), (CARD_LEFT, 16, 64, 32));
}

#[test]
fn translate_and_scale_compose_with_the_translation_applied_last() {
    assert_eq!(
        card_destination(&[("scale", "2 1"), ("translate", "16 0 0 0 0 0")]),
        (64, 0, 128, 64)
    );
}

#[test]
fn a_zero_scale_paints_nothing() {
    let frame = kitty_frame(&mut scene(&[("scale", "0 0")]));
    assert!(
        frame
            .graphics()
            .placements()
            .iter()
            .all(|placement| placement.destination().width >= u32::from(COLUMNS) * CELL.0),
        "{:?}",
        frame.graphics().placements()
    );
}

#[test]
fn the_cell_route_keeps_the_layout_box() {
    let cells = |card_styles: &[(&str, &str)]| {
        let mut engine = scene(card_styles);
        let viewport = LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) };
        engine.layout(viewport).expect("layout");
        engine.commit_frame(COLUMNS).expect("cell frame")
    };
    let plain = cells(&[]);
    let moved = cells(&[("translate", "24 0 0 0 0 0"), ("scale", "2 2")]);
    assert_eq!(plain.ansi().as_str(), moved.ansi().as_str());
    assert_eq!(plain.screen(), moved.screen());
}

#[test]
fn a_transform_carries_the_subtree() {
    let destinations = |card_styles: &[(&str, &str)]| {
        let frame = kitty_frame(&mut scene_with_child(card_styles, true));
        let mut found: Vec<_> = frame
            .graphics()
            .placements()
            .iter()
            .map(|placement| placement.destination())
            .filter(|destination| destination.width < u32::from(COLUMNS) * CELL.0)
            .map(|destination| {
                (destination.x, destination.y, destination.width, destination.height)
            })
            .collect();
        // Card first (wider), then its child; a surface past the viewport edge keeps its full
        // destination and is cropped by `visible_destination`.
        found.sort_unstable_by_key(|destination| std::cmp::Reverse(destination.2));
        found
    };
    // Untransformed, the card is its four corner cells and the child, which
    // sits on one of them, is whole.
    let plain = destinations(&[]);
    assert_eq!(plain.len(), 5, "{plain:?}");
    let child = plain[0];
    assert_eq!(child, (CARD_LEFT, 0, 16, 32), "{plain:?}");
    let moved = destinations(&[("translate", "24 0 0 0 0 0")]);
    assert_eq!(moved.len(), 2, "{moved:?}");
    assert_eq!(moved[0], (CARD_LEFT + 24, 0, CARD_WIDTH, 64), "the card moves as one surface");
    assert_eq!(moved[1], (child.0 + 24, child.1, child.2, child.3), "and carries its child");
    // The child's 16x32 box doubles about the card's centre, so it grows and moves with it.
    let scaled = destinations(&[("scale", "2 2")]);
    assert_eq!(scaled.len(), 2, "{scaled:?}");
    let (card, inner) = (scaled[0], scaled[1]);
    assert_eq!((card.2, card.3), (128, 128), "{scaled:?}");
    assert_eq!((inner.2, inner.3), (32, 64), "{scaled:?}");
}
