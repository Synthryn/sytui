#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! Graphics surfaces reach the terminal in one global painter order: a layer
//! above the base content stacks above every surface it overlaps.

use sytui_engine::{
    CommittedFrame, Engine, FramePipelineOptions, GraphicsFramePlacement, LayoutOverlay,
    LayoutRect, LayoutViewport, PixelDimensions, PixelGeometry, PixelGeometryEvidence,
    PixelGeometryGeneration, PixelGeometryWitness, RasterPromotionProfile,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, StylePaintColor, StyleShadowValue,
    TransactionId,
};

const CELL: (u32, u32) = (8, 16);
const COLUMNS: u16 = 30;
const ROWS: u16 = 6;
/// The overlay starts at column 8.
const OVERLAY_LEFT_PX: i32 = 64;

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

fn label(handle: HostHandle, value: &str) -> Mutation {
    Mutation::SetProperty {
        handle,
        name: BoundedText::try_from_str("text", MAX_TEXT_BYTES).expect("name"),
        value: text(value),
    }
}

fn card(node: HostHandle, color: &str, caption: Option<&str>, width: i64) -> Vec<Mutation> {
    let mut mutations = vec![
        style(node, "width", PropertyValue::Integer(width)),
        style(node, "height", PropertyValue::Integer(4)),
        style(node, "radius", PropertyValue::Integer(8)),
        style(node, "background", text(color)),
    ];
    mutations.extend(caption.map(|caption| label(node, caption)));
    mutations
}

/// Two cards side by side and a third owner that an overlay paints over both.
fn scene(captions: [Option<&str>; 3]) -> (Engine, HostHandle) {
    let (root, left, right, dialog) = (handle(1), handle(2), handle(3), handle(4));
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: left, parent: root },
        Mutation::CreateView { handle: right, parent: root },
        Mutation::CreateView { handle: dialog, parent: root },
        style(root, "direction", text("row")),
        style(root, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(root, "height", PropertyValue::Integer(i64::from(ROWS))),
    ];
    mutations.extend(card(left, "blue", captions[0], 14));
    mutations.extend(card(right, "green", captions[1], 14));
    mutations.extend(card(dialog, "red", captions[2], 1));
    for child in [left, right, dialog] {
        mutations.push(Mutation::Append { parent: root, child });
    }
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    (engine, dialog)
}

fn covering_overlay(owner: HostHandle) -> LayoutOverlay {
    LayoutOverlay::rectangle(
        90,
        owner.node().get(),
        LayoutRect { x: 8, y: 1, width: 14, height: 3 },
        2,
        false,
    )
}

fn frame(engine: &mut Engine, overlays: Vec<LayoutOverlay>) -> CommittedFrame {
    let viewport = LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) };
    let layout = engine.layout_with_overlays(viewport, overlays).expect("layout");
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

fn overlaps(left: &GraphicsFramePlacement, right: &GraphicsFramePlacement) -> bool {
    let (a, b) = (left.destination(), right.destination());
    let end = |origin: i32, extent: u32| i64::from(origin) + i64::from(extent);
    i64::from(a.x) < end(b.x, b.width)
        && i64::from(b.x) < end(a.x, a.width)
        && i64::from(a.y) < end(b.y, b.height)
        && i64::from(b.y) < end(a.y, a.height)
}

/// The terminal stacks placements by (z-index, source order).
fn key(placement: &GraphicsFramePlacement) -> (i32, usize) {
    (placement.z_index(), placement.source_order())
}

#[test]
fn an_overlay_surface_stacks_above_every_surface_it_overlaps() {
    let (mut engine, dialog) = scene([None, None, None]);
    let frame = frame(&mut engine, vec![covering_overlay(dialog)]);
    let placements = frame.graphics().placements();

    let overlay = placements
        .iter()
        .find(|placement| placement.destination().x == OVERLAY_LEFT_PX)
        .expect("overlay surface");
    let below: Vec<_> = placements.iter().filter(|other| other.id() != overlay.id()).collect();
    assert!(below.iter().any(|other| overlaps(overlay, other)), "the overlay covers a card");
    for other in below.into_iter().filter(|other| overlaps(overlay, other)) {
        assert!(key(other) < key(overlay), "{other:?} must stack below {overlay:?}");
    }
}

#[test]
fn captioned_cards_and_an_overlay_keep_their_surfaces_apart_in_stacking_order() {
    let (mut engine, dialog) = scene([Some("left card"), Some("right card"), Some("confirm")]);
    let frame = frame(&mut engine, vec![covering_overlay(dialog)]);
    let mut placements: Vec<_> = frame.graphics().placements().iter().collect();

    // A caption is its own surface and a card is its corners, so no surface is
    // widened to the scene, and everything of the overlay paints last.
    placements.sort_by_key(|placement| key(placement));
    assert!(placements.iter().all(|placement| placement.destination().width <= 112));
    let overlay_end = OVERLAY_LEFT_PX + 112;
    let within_overlay = |placement: &&GraphicsFramePlacement| {
        let destination = placement.destination();
        destination.x >= OVERLAY_LEFT_PX
            && i64::from(destination.x) + i64::from(destination.width) <= i64::from(overlay_end)
    };
    let first_of_overlay = placements
        .iter()
        .position(|placement| placement.z_index() == placements.last().expect("overlay").z_index())
        .expect("overlay");
    assert!(first_of_overlay > 0, "the cards paint first: {placements:?}");
    assert!(placements.iter().skip(first_of_overlay).all(within_overlay), "{placements:?}");
}

/// Three equal shadowed cards in a row; the middle one is translucent, so it
/// composites as its own surface. The root owns the shadows of the outer
/// cards, which sit before and after that surface in painter order.
fn translucent_middle_scene() -> Engine {
    let (root, left, middle, right) = (handle(1), handle(2), handle(3), handle(4));
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: left, parent: root },
        Mutation::CreateView { handle: middle, parent: root },
        Mutation::CreateView { handle: right, parent: root },
        style(root, "direction", text("row")),
        style(root, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(root, "height", PropertyValue::Integer(i64::from(ROWS))),
    ];
    mutations.extend(card(left, "blue", None, 8));
    mutations.extend(card(middle, "green", None, 8));
    mutations.push(style(middle, "opacity", PropertyValue::Integer(128)));
    mutations.extend(card(right, "red", None, 8));
    let black = StylePaintColor::Rgba { red: 0, green: 0, blue: 0, alpha: 255 };
    let shadow =
        PropertyValue::Shadow(Some(StyleShadowValue::new(1, 1, 0, 0, black).expect("shadow")));
    for card in [left, middle, right] {
        mutations.push(style(card, "shadow", shadow.clone()));
    }
    for child in [left, middle, right] {
        mutations.push(Mutation::Append { parent: root, child });
    }
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    engine
}

#[test]
fn direct_paint_is_not_merged_across_another_surface() {
    let mut engine = translucent_middle_scene();
    let frame = frame(&mut engine, Vec::new());
    let mut placements: Vec<_> = frame.graphics().placements().iter().collect();
    // The root's two shadows (left and right card) are separated by the left card's own
    // paint, and the translucent surface is a fifth: five surfaces, not four.
    assert_eq!(placements.len(), 5, "{placements:?}");
    // A translucent box stacks with the positioned boxes (css-color-3 section 3.2), above the
    // in-flow cards around it; those keep source order.
    placements.sort_by_key(|placement| key(placement));
    let translucent = placements.pop().expect("translucent surface");
    assert_eq!(translucent.destination().x, 64, "the middle card is on top: {translucent:?}");
    for pair in placements.windows(2) {
        assert!(pair[0].source_order() < pair[1].source_order(), "in-flow order: {pair:?}");
    }
}
