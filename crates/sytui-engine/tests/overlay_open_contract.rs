#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! Opening an anchored popover over a page of rounded cards and text leaves the page layer alone.

use std::collections::BTreeSet;

use sytui_engine::{
    CommittedFrame, Engine, FramePipelineOptions, LayoutOverlay, LayoutRect, LayoutViewport,
    PaintRect, PaintResourceRef, PixelDimensions, PixelGeometry, PixelGeometryEvidence,
    PixelGeometryGeneration, PixelGeometryWitness, RasterPromotionProfile,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, StylePaintColor, StyleShadowValue,
    TransactionId,
};

const CELL: (u32, u32) = (16, 30);
const COLUMNS: u16 = 71;
const ROWS: u16 = 29;
const POPOVER: u64 = 20;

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

fn size(node: HostHandle, width: i64, height: i64) -> [Mutation; 2] {
    [
        style(node, "width", PropertyValue::Integer(width)),
        style(node, "height", PropertyValue::Integer(height)),
    ]
}

/// A page: body text, a rounded card holding a bordered trigger, more text below. The popover
/// node only paints once an overlay places it.
fn scene() -> Engine {
    let root = handle(1);
    let mut m =
        vec![Mutation::CreateRoot { handle: root }, style(root, "background", text("#101018"))];
    m.extend(size(root, i64::from(COLUMNS), i64::from(ROWS)));
    let prose = handle(2);
    m.push(Mutation::CreateView { handle: prose, parent: root });
    m.extend(size(prose, 60, 6));
    m.push(label(prose, &"A labelled choice of one option from a popup list. ".repeat(10)));
    m.push(Mutation::Append { parent: root, child: prose });
    let card = handle(3);
    m.push(Mutation::CreateView { handle: card, parent: root });
    m.extend(size(card, 60, 8));
    m.push(style(card, "radius", PropertyValue::Integer(8)));
    m.push(style(card, "background", text("#1c1c28")));
    m.push(style(card, "padding", PropertyValue::Integer(1)));
    let trigger = handle(4);
    m.push(Mutation::CreateView { handle: trigger, parent: card });
    m.extend(size(trigger, 24, 3));
    m.push(style(trigger, "radius", PropertyValue::Integer(6)));
    m.push(style(trigger, "background", text("#2a2a3c")));
    m.push(label(trigger, "Select an item"));
    m.push(Mutation::Append { parent: card, child: trigger });
    let note = handle(6);
    m.push(Mutation::CreateView { handle: note, parent: card });
    m.extend(size(note, 50, 4));
    m.push(label(note, &"Card text that the popover will cover. ".repeat(6)));
    m.push(Mutation::Append { parent: card, child: note });
    let tile = handle(7);
    m.push(Mutation::CreateView { handle: tile, parent: card });
    m.extend(size(tile, 20, 3));
    m.push(style(tile, "radius", PropertyValue::Integer(6)));
    m.push(style(tile, "background", text("#33334a")));
    m.push(label(tile, "tile under the popover"));
    m.push(Mutation::Append { parent: card, child: tile });
    m.push(Mutation::Append { parent: root, child: card });
    let below = handle(5);
    m.push(Mutation::CreateView { handle: below, parent: root });
    m.extend(size(below, 60, 6));
    m.push(label(below, &"Props and keyboard text below the card. ".repeat(12)));
    m.push(Mutation::Append { parent: root, child: below });
    let popover = handle(POPOVER);
    m.push(Mutation::CreateView { handle: popover, parent: root });
    m.extend(size(popover, 1, 1));
    m.push(style(popover, "radius", PropertyValue::Integer(8)));
    m.push(style(popover, "background", text("#2a2a3c")));
    let shadow = StyleShadowValue::new(
        0,
        2,
        8,
        0,
        StylePaintColor::Rgba { red: 0, green: 0, blue: 0, alpha: 160 },
    )
    .expect("shadow");
    m.push(style(popover, "shadow", PropertyValue::Shadow(Some(shadow))));
    m.push(label(popover, "Apple Banana Cherry"));
    m.push(Mutation::Append { parent: root, child: popover });
    m.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, m).expect("batch"))
        .expect("scene");
    engine
}

fn popover_overlay() -> Vec<LayoutOverlay> {
    vec![LayoutOverlay::rectangle(
        90,
        POPOVER,
        LayoutRect { x: 3, y: 9, width: 27, height: 5 },
        1,
        false,
    )]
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

fn placed(frame: &CommittedFrame) -> Vec<(PaintResourceRef, PaintRect, i32)> {
    frame
        .graphics()
        .placements()
        .iter()
        .map(|placement| (placement.resource(), placement.destination(), placement.z_index()))
        .collect()
}

/// Resources `next` holds that `previous` did not: what the terminal must be sent.
fn uploads<'a>(
    previous: &CommittedFrame,
    next: &'a CommittedFrame,
) -> Vec<&'a sytui_engine::GraphicsFrameResource> {
    let held: BTreeSet<_> = previous
        .graphics()
        .resources()
        .iter()
        .map(sytui_engine::GraphicsFrameResource::resource)
        .collect();
    next.graphics()
        .resources()
        .iter()
        .filter(|resource| !held.contains(&resource.resource()))
        .collect()
}

/// A rounded card holding text under the popover used to count as interleaved with its own
/// corner arcs below the text and the popover above it, so opening the popover rasterized
/// the whole card as one surface and replaced its corner tiles. The card paints its fill in
/// cells and only its arcs in pixels, so the text sits above all of it.
#[test]
fn opening_a_popover_keeps_every_page_surface_and_uploads_only_the_popover() {
    let mut engine = scene();
    let closed = frame(&mut engine, Vec::new());
    let open = frame(&mut engine, popover_overlay());
    let (closed_placed, open_placed) = (placed(&closed), placed(&open));
    assert_eq!(
        open_placed[..closed_placed.len()],
        closed_placed[..],
        "page placements keep their resource, destination and z-order"
    );
    let fresh = uploads(&closed, &open);
    let mut sizes: Vec<_> = fresh.iter().map(|r| (r.width(), r.height())).collect();
    sizes.sort_unstable();
    assert_eq!(sizes, [(432, 150), (464, 210)], "the popover body and its shadow only");
    let popover_z = open_placed[closed_placed.len()..].iter().map(|placed| placed.2).min();
    let page_z = closed_placed.iter().map(|placed| placed.2).max();
    assert!(popover_z > page_z, "the popover stacks above the page");
}

#[test]
fn closing_a_popover_restores_the_exact_page_placements() {
    let mut engine = scene();
    let closed = frame(&mut engine, Vec::new());
    frame(&mut engine, popover_overlay());
    let reclosed = frame(&mut engine, Vec::new());
    assert_eq!(placed(&reclosed), placed(&closed));
    assert!(uploads(&closed, &reclosed).is_empty(), "nothing new to upload on close");
}

fn alpha(resource: &sytui_engine::GraphicsFrameResource, x: u32, y: u32) -> u8 {
    resource.rgba()[((y * resource.width() + x) * 4 + 3) as usize]
}

/// The first frame that presents the popover already carries its corner radius, and so does
/// every later frame when the popover moves or resizes.
#[test]
fn the_popover_surface_is_rounded_on_its_first_frame_and_after_a_resize() {
    let mut engine = scene();
    let closed = frame(&mut engine, Vec::new());
    let mut previous = closed;
    for width in [27, 30, 24] {
        let overlay = LayoutOverlay::rectangle(
            90,
            POPOVER,
            LayoutRect { x: 3, y: 9, width, height: 5 },
            1,
            false,
        );
        let open = frame(&mut engine, vec![overlay]);
        let body = uploads(&previous, &open)
            .into_iter()
            .find(|resource| resource.width() == width * CELL.0 && resource.height() == 150)
            .expect("the popover body surface is uploaded with the frame that places it");
        assert_eq!(alpha(body, 0, 0), 0, "top-left arc is transparent at width {width}");
        assert_eq!(alpha(body, body.width() - 1, body.height() - 1), 0, "bottom-right arc");
        assert_eq!(alpha(body, body.width() / 2, body.height() / 2), 255, "body is opaque");
        previous = open;
    }
}
