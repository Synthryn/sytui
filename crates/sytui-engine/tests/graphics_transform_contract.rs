#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! D-32: `translate` and `scale` move and scale boxes on the pixel (Kitty) route; the cell
//! route keeps the layout box.

use std::collections::BTreeSet;

use sytui_engine::{
    AnsiStyleTable, CommittedFrame, Engine, EngineResult, FramePipelineOptions, GraphicsDeferral,
    GraphicsFramePlan, LayoutViewport, NoGraphicsDeferral, PixelDimensions, PixelGeometry,
    PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness, ProgramEnvironment,
    RichStyleBudget,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, StylePaintColor, StyleShadowValue,
    TransactionId,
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

/// `scene` with a square-cornered card: at rest it is cells only.
fn flat_scene(card_styles: &[(&str, &str)]) -> Engine {
    card_scene(card_styles, false, 0)
}

fn scene_with_child(card_styles: &[(&str, &str)], child: bool) -> Engine {
    card_scene(card_styles, child, 8)
}

/// The card scene, optionally with a two-cell rounded child at the card's top-left.
fn card_scene(card_styles: &[(&str, &str)], child: bool, radius: i64) -> Engine {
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
        style(card, "radius", PropertyValue::Integer(radius)),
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

/// Apply `mutations` to a built scene as its next transaction.
fn amend(engine: &mut Engine, mut mutations: Vec<Mutation>) {
    mutations.push(Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    engine.apply_batch(&batch).expect("batch applies");
}

/// A view of `size` cells appended to `parent`, with a background and further text styles.
fn view(
    node: HostHandle,
    parent: HostHandle,
    size: (i64, i64),
    background: &str,
    styles: &[(&str, &str)],
) -> Vec<Mutation> {
    let mut mutations = vec![
        Mutation::CreateView { handle: node, parent },
        style(node, "width", PropertyValue::Integer(size.0)),
        style(node, "height", PropertyValue::Integer(size.1)),
        style(node, "background", text(background)),
    ];
    mutations.extend(styles.iter().map(|(name, value)| style(node, name, text(value))));
    mutations.push(Mutation::Append { parent, child: node });
    mutations
}

struct Unlimited;

impl RichStyleBudget for Unlimited {
    fn reserve(&mut self, _additional: usize) -> EngineResult<()> {
        Ok(())
    }

    fn release_after_drop(&mut self, _bytes: usize) -> EngineResult<()> {
        Ok(())
    }
}

fn kitty_frame(engine: &mut Engine) -> CommittedFrame {
    kitty_frame_deferring(engine, &NoGraphicsDeferral)
}

/// The Kitty frame of a terminal that does not show the surfaces `deferral` names this frame.
fn kitty_frame_deferring(engine: &mut Engine, deferral: &dyn GraphicsDeferral) -> CommittedFrame {
    kitty_frame_on(engine, CELL, deferral)
}

/// The Kitty frame of a terminal whose cells are `cell` pixels.
fn kitty_frame_on(
    engine: &mut Engine,
    cell: (u32, u32),
    deferral: &dyn GraphicsDeferral,
) -> CommittedFrame {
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
        observed(cell.0, cell.1),
        observed(u32::from(COLUMNS) * cell.0, u32::from(ROWS) * cell.1),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("geometry")
        .expect("observed geometry");
    engine
        .commit_frame_with_rich_budget(
            FramePipelineOptions::new(COLUMNS),
            Some(&geometry),
            &mut Unlimited,
            deferral,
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
    // The rounded card and the flat one.
    for build in [scene, flat_scene] {
        let cells = |card_styles: &[(&str, &str)]| {
            let mut engine = build(card_styles);
            let viewport = LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) };
            engine.layout(viewport).expect("layout");
            engine.commit_frame(COLUMNS).expect("cell frame")
        };
        let plain = cells(&[]);
        let moved = cells(&[("translate", "24 0 0 0 0 0"), ("scale", "2 2")]);
        assert_eq!(plain.ansi().as_str(), moved.ansi().as_str());
        assert_eq!(plain.screen(), moved.screen());
    }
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

/// Surfaces smaller than the viewport, as `(x, y, width, height)`.
fn surfaces(frame: &CommittedFrame) -> Vec<(i32, i32, u32, u32)> {
    frame
        .graphics()
        .placements()
        .iter()
        .map(|placement| placement.destination())
        .filter(|destination| destination.width < u32::from(COLUMNS) * CELL.0)
        .map(|destination| (destination.x, destination.y, destination.width, destination.height))
        .collect()
}

/// Whether a cell inside the card's layout box carries the fill the flat card has at rest.
fn cells_fill_the_layout_box(frame: &CommittedFrame) -> bool {
    let style = |frame: &CommittedFrame| frame.screen().cell(1, 11).expect("cell").style().id();
    style(frame) == style(&kitty_frame(&mut flat_scene(&[])))
}

#[test]
fn a_flat_box_moves_as_one_surface_and_leaves_no_cells_behind() {
    // Two cells right: the layout box's first two columns are vacated.
    let moved = kitty_frame(&mut flat_scene(&[("translate", "0 0 2 0 0 0")]));
    assert_eq!(surfaces(&moved), [(CARD_LEFT + 16, 0, CARD_WIDTH, 64)]);
    assert!(!cells_fill_the_layout_box(&moved), "the cell fill stayed at the layout box");

    // 5 px right, half as wide about the moved centre (x 117): pixels 101..133, on a
    // surface that spans the whole cells they touch (96..136).
    let scaled = kitty_frame(&mut flat_scene(&[("translate", "5 0 0 0 0 0"), ("scale", "0.5 1")]));
    assert_eq!(surfaces(&scaled), [(96, 0, 40, 64)]);
    assert!(!cells_fill_the_layout_box(&scaled), "the cell fill stayed at the layout box");
    let [surface] = scaled.graphics().resources() else {
        panic!("{:?}", scaled.graphics().resources().len())
    };
    let opaque: Vec<usize> =
        (0..40).filter(|x| surface.rgba().get(x * 4 + 3) == Some(&u8::MAX)).collect();
    assert_eq!(opaque, (5..37).collect::<Vec<_>>(), "the fill sits at pixels 101..133");
}

#[test]
fn a_flat_box_with_an_identity_transform_stays_cells() {
    let plain = kitty_frame(&mut flat_scene(&[]));
    assert_eq!(surfaces(&plain), []);
    assert!(cells_fill_the_layout_box(&plain));
    let identity = kitty_frame(&mut flat_scene(&[("translate", "0 0 0 0 0 0"), ("scale", "1 1")]));
    assert_eq!(surfaces(&identity), []);
    assert_eq!(plain.ansi().as_str(), identity.ansi().as_str());
    assert_eq!(plain.screen(), identity.screen());
}

#[test]
fn a_flat_box_returns_to_cells_in_the_frame_its_transform_ends() {
    let mut engine = flat_scene(&[("translate", "0 0 2 0 0 0")]);
    let moved = kitty_frame(&mut engine);
    assert_eq!(surfaces(&moved).len(), 1);
    amend(&mut engine, vec![style(handle(3), "translate", text("0 0 0 0 0 0"))]);
    let settled = kitty_frame(&mut engine);
    assert_eq!(surfaces(&settled), [], "the surface is gone");
    assert!(cells_fill_the_layout_box(&settled), "and the cells are back in the same frame");
}

#[test]
fn a_transform_that_moves_no_pixel_leaves_a_flat_box_cells() {
    let plain = kitty_frame(&mut flat_scene(&[]));
    // A third of a pixel right; a 64 px box a thousandth larger about its centre.
    for card_styles in [[("translate", "0.3 0 0 0 0 0")], [("scale", "1.001 1.001")]] {
        let frame = kitty_frame(&mut flat_scene(&card_styles));
        assert_eq!(surfaces(&frame), [], "{card_styles:?}");
        assert_eq!(plain.ansi().as_str(), frame.ansi().as_str(), "{card_styles:?}");
        assert_eq!(plain.screen(), frame.screen(), "{card_styles:?}");
    }
}

#[test]
fn a_one_pixel_move_makes_a_flat_box_a_surface() {
    // Pixels 81..145, on the whole cells they touch.
    let frame = kitty_frame(&mut flat_scene(&[("translate", "1 0 0 0 0 0")]));
    assert_eq!(surfaces(&frame), [(CARD_LEFT, 0, CARD_WIDTH + 8, 64)]);
    assert!(!cells_fill_the_layout_box(&frame), "the cell fill stayed at the layout box");
}

/// The flat card with a red two-cell child at its top-left, which has `child_styles`.
fn flat_scene_with_child(
    card_styles: &[(&str, &str)],
    child_size: (i64, i64),
    child_styles: &[(&str, &str)],
) -> Engine {
    let mut engine = flat_scene(card_styles);
    amend(&mut engine, view(handle(4), handle(3), child_size, "red", child_styles));
    engine
}

fn style_at(frame: &CommittedFrame, row: usize, column: usize) -> u64 {
    frame.screen().cell(row, column).expect("cell").style().id()
}

#[test]
fn a_moved_flat_box_carries_a_flat_child() {
    let rest = kitty_frame(&mut flat_scene_with_child(&[], (2, 2), &[]));
    assert_eq!(surfaces(&rest), []);
    let moved =
        kitty_frame(&mut flat_scene_with_child(&[("translate", "0 0 2 0 0 0")], (2, 2), &[]));
    // The card, then its child above it, each two cells right of its layout box.
    assert_eq!(
        surfaces(&moved),
        [(CARD_LEFT + 16, 0, CARD_WIDTH, 64), (CARD_LEFT + 16, 0, 16, 32)]
    );
    assert_ne!(
        style_at(&moved, 0, 10),
        style_at(&rest, 0, 10),
        "the child's cell fill stayed at its layout box"
    );
}

#[test]
fn a_box_inside_a_scaled_ancestor_is_a_surface_even_where_layout_put_it() {
    // The card is three times its size and the child, as large as the card, a third of its
    // own: the child's pixels do not move, but cells would lie under the card's surface.
    let frame = kitty_frame(&mut flat_scene_with_child(
        &[("scale", "3 3")],
        (8, 4),
        &[("scale", "0.3333 0.3333")],
    ));
    assert_eq!(surfaces(&frame), [(16, -64, 192, 192), (CARD_LEFT, 0, CARD_WIDTH, 64)]);
}

/// Defers every surface but the one at `0`, as a terminal whose upload budget the rest exceed.
struct ShowsOnly((i32, i32, u32, u32));

impl GraphicsDeferral for ShowsOnly {
    fn deferred_source_orders(&self, plan: &GraphicsFramePlan) -> BTreeSet<usize> {
        plan.placements()
            .iter()
            .filter(|placement| {
                let at = placement.destination();
                (at.x, at.y, at.width, at.height) != self.0
            })
            .map(|placement| placement.source_order())
            .collect()
    }
}

#[test]
fn a_moved_flat_box_is_not_drawn_by_cells_when_the_surface_around_it_is_deferred() {
    // A rounded card over its own shadow holds a flat child. The shadow is an image beneath
    // the card, so the card is one surface instead of four corners.
    let build = |child_styles: &[(&str, &str)]| {
        let (card, child) = (handle(3), handle(5));
        let black = StylePaintColor::Rgba { red: 0, green: 0, blue: 0, alpha: 255 };
        let shadow = StyleShadowValue::new(0, 0, 0, 0, black).expect("shadow");
        let mut engine = scene(&[]);
        let mut children = view(child, card, (2, 2), "red", child_styles);
        children.push(style(card, "shadow", PropertyValue::Shadow(Some(shadow))));
        amend(&mut engine, children);
        engine
    };
    let rest = kitty_frame(&mut build(&[]));
    assert!(
        surfaces(&rest).contains(&(CARD_LEFT, 0, CARD_WIDTH, 64)),
        "the card is one surface: {:?}",
        surfaces(&rest)
    );
    // The child two cells right of its layout box (columns 10 and 11, rows 0 and 1).
    let moved = (CARD_LEFT + 16, 0, 16, 32);
    let frame =
        kitty_frame_deferring(&mut build(&[("translate", "0 0 2 0 0 0")]), &ShowsOnly(moved));
    assert!(
        surfaces(&frame).contains(&moved),
        "the moved box is a surface of its own bounds: {:?}",
        surfaces(&frame)
    );
    assert_ne!(
        style_at(&frame, 0, 10),
        style_at(&rest, 0, 10),
        "cells drew the moved box where layout put it"
    );
}

#[test]
fn a_flat_box_moved_over_a_label_does_not_join_the_card_around_them() {
    // A rounded card holds a label clear of its arcs and, a row below, a flat child.
    let build = |child_styles: &[(&str, &str)]| {
        let (card, holder, child, label) = (handle(3), handle(4), handle(5), handle(6));
        let mut engine = scene(&[]);
        let mut children = view(holder, card, (4, 1), "blue", &[]);
        children.extend([
            Mutation::CreateText {
                handle: label,
                parent: holder,
                text: BoundedText::try_from_str("MM", MAX_TEXT_BYTES).expect("text"),
            },
            style(card, "padding-left", PropertyValue::Integer(1)),
            style(label, "foreground", text("truecolor:ffffff")),
            Mutation::Append { parent: holder, child: label },
        ]);
        children.extend(view(child, card, (2, 2), "red", child_styles));
        amend(&mut engine, children);
        engine
    };
    let rest = kitty_frame(&mut build(&[]));
    // The child one row up, over the label: rows 0 and 1 of columns 11 and 12.
    let moved = (CARD_LEFT + 8, 0, 16, 32);
    let frame =
        kitty_frame_deferring(&mut build(&[("translate", "0 0 0 0 0 -1")]), &ShowsOnly(moved));
    assert!(
        surfaces(&frame).contains(&moved) && !surfaces(&frame).contains(&(CARD_LEFT, 0, 64, 64)),
        "the moved box is a surface of its own bounds, not part of the card's: {:?}",
        surfaces(&frame)
    );
    assert_ne!(
        style_at(&frame, 2, 11),
        style_at(&rest, 2, 11),
        "cells drew the moved box where layout put it"
    );
}

#[test]
fn a_flat_box_carries_its_border_on_the_surface() {
    let mut engine = flat_scene(&[("translate", "0 0 2 0 0 0"), ("border", "white")]);
    amend(&mut engine, vec![style(handle(3), "borderWidth", PropertyValue::Integer(1))]);
    let frame = kitty_frame(&mut engine);
    assert_eq!(surfaces(&frame), [(CARD_LEFT + 16, 0, CARD_WIDTH, 64)]);
    let [surface] = frame.graphics().resources() else {
        panic!("{:?}", frame.graphics().resources().len())
    };
    let pixel = |x: usize, y: usize| surface.rgba().get((y * 64 + x) * 4..(y * 64 + x) * 4 + 4);
    let (edge, inside) = (pixel(0, 0).expect("edge"), pixel(32, 32).expect("inside"));
    assert_eq!(edge[3], u8::MAX);
    assert_ne!(edge, inside, "the edge pixel is the border, not the fill");
    for column in 10..12 {
        assert_eq!(frame.screen().text_at(0, column), None, "no border cell stays behind");
    }
}

#[test]
fn a_flat_box_carries_a_border_of_unequal_widths_on_the_surface() {
    // A border colour alone is one pixel on every side here; the top is two.
    let mut engine = flat_scene(&[("translate", "0 0 2 0 0 0"), ("border", "white")]);
    amend(&mut engine, vec![style(handle(3), "borderTopWidth", PropertyValue::Integer(2))]);
    let frame = kitty_frame(&mut engine);
    assert_eq!(surfaces(&frame), [(CARD_LEFT + 16, 0, CARD_WIDTH, 64)]);
    let [surface] = frame.graphics().resources() else {
        panic!("{:?}", frame.graphics().resources().len())
    };
    let pixel = |x: usize, y: usize| surface.rgba().get((y * 64 + x) * 4..(y * 64 + x) * 4 + 4);
    let inside = pixel(32, 32);
    assert_ne!(pixel(32, 1), inside, "the second pixel row is the top edge");
    assert_eq!(pixel(32, 62), inside, "the row above the last is the fill");
    assert_ne!(pixel(32, 63), inside, "the last row is the bottom edge");
    for column in 10..20 {
        assert_eq!(frame.screen().text_at(0, column), None, "no border cell is drawn");
    }
}

/// The flat card holding the white label "MM" one cell in from its left edge, as a button's
/// padding puts it: layout pixels 88..104 of row 0.
fn labelled_scene(card_styles: &[(&str, &str)]) -> Engine {
    styled_label_scene(card_styles, &[("foreground", "truecolor:ffffff")])
}

/// `labelled_scene` with the label styled by `label_styles` alone.
fn styled_label_scene(card_styles: &[(&str, &str)], label_styles: &[(&str, &str)]) -> Engine {
    let mut engine = flat_scene(card_styles);
    let label = handle(4);
    let mut mutations = vec![
        Mutation::CreateText {
            handle: label,
            parent: handle(3),
            text: BoundedText::try_from_str("MM", MAX_TEXT_BYTES).expect("text"),
        },
        style(handle(3), "padding-left", PropertyValue::Integer(1)),
        Mutation::Append { parent: handle(3), child: label },
    ];
    mutations.extend(label_styles.iter().map(|(name, value)| style(label, name, text(value))));
    amend(&mut engine, mutations);
    engine
}

/// The glyphs the terminal draws as cells; a concealed cell holds text a surface draws.
fn cell_glyphs(frame: &CommittedFrame) -> String {
    let table = AnsiStyleTable::new();
    (0..usize::from(ROWS))
        .flat_map(|row| (0..usize::from(COLUMNS)).map(move |column| (row, column)))
        .filter(|&(row, column)| {
            !table.get(frame.screen().cell(row, column).expect("cell").style()).conceal
        })
        .filter_map(|(row, column)| frame.screen().text_at(row, column))
        .collect::<String>()
        .replace(' ', "")
}

/// The device box `(left, top, right, bottom)` of the white label ink on the frame's surfaces.
fn label_ink(frame: &CommittedFrame) -> Option<(i32, i32, i32, i32)> {
    let mut ink: Option<(i32, i32, i32, i32)> = None;
    for placement in frame.graphics().placements() {
        let resource = frame
            .graphics()
            .resources()
            .iter()
            .find(|resource| resource.resource() == placement.resource())
            .expect("surface resource");
        let destination = placement.destination();
        let width = resource.width() as usize;
        for (index, pixel) in resource.rgba().chunks_exact(4).enumerate() {
            // A uniform surface is one pixel the terminal scales: a fill, never a glyph.
            if resource.rgba().len() == 4 || pixel[..3].iter().any(|channel| *channel < 200) {
                continue;
            }
            let x = destination.x + i32::try_from(index % width).expect("x");
            let y = destination.y + i32::try_from(index / width).expect("y");
            let (left, top, right, bottom) = ink.unwrap_or((x, y, x + 1, y + 1));
            ink = Some((left.min(x), top.min(y), right.max(x + 1), bottom.max(y + 1)));
        }
    }
    ink
}

#[test]
fn the_label_of_a_box_at_rest_is_cell_glyphs() {
    let plain = kitty_frame(&mut labelled_scene(&[]));
    assert_eq!(cell_glyphs(&plain), "MM");
    assert_eq!(surfaces(&plain), []);
    // An identity transform, and one too small to move a pixel.
    for card_styles in
        [&[("translate", "0 0 0 0 0 0"), ("scale", "1 1")][..], &[("translate", "0.3 0 0 0 0 0")]]
    {
        let frame = kitty_frame(&mut labelled_scene(card_styles));
        assert_eq!(surfaces(&frame), [], "{card_styles:?}");
        assert_eq!(plain.ansi().as_str(), frame.ansi().as_str(), "{card_styles:?}");
        assert_eq!(plain.screen(), frame.screen(), "{card_styles:?}");
    }
}

#[test]
fn the_label_of_a_translated_box_is_drawn_where_the_box_is() {
    // Two cells right: the label's box is pixels 104..120 of row 0.
    let whole = kitty_frame(&mut labelled_scene(&[("translate", "0 0 2 0 0 0")]));
    assert_eq!(cell_glyphs(&whole), "", "cells drew the label at its layout cells");
    let (left, top, right, bottom) = label_ink(&whole).expect("the label is drawn as pixels");
    assert!(104 <= left && right <= 120 && 0 <= top && bottom <= 16, "{:?}", label_ink(&whole));
    // The label is a surface of its own text box, stacked above the card's.
    assert_eq!(surfaces(&whole), [(CARD_LEFT + 16, 0, CARD_WIDTH, 64), (104, 0, 56, 16)]);
    let [card, label] = whole.graphics().placements() else { panic!("two surfaces") };
    assert!(card.z_index() < label.z_index());

    // 5 px right: the same ink, 11 px left of where the two-cell move put it.
    let fraction = kitty_frame(&mut labelled_scene(&[("translate", "5 0 0 0 0 0")]));
    assert_eq!(cell_glyphs(&fraction), "", "cells drew the label at its layout cells");
    assert_eq!(label_ink(&fraction), Some((left - 11, top, right - 11, bottom)));
}

#[test]
fn the_label_of_a_scaled_box_is_drawn_inside_the_scaled_box() {
    // `scale-95` about the centre (112, 32): the 64 px card spans 82..142 by 2..62. Glyphs
    // keep their size and follow the centre, so the first row's ink moves down with it.
    let rest = label_ink(&kitty_frame(&mut labelled_scene(&[("translate", "0 0 2 0 0 0")])))
        .expect("the label is drawn as pixels");
    let frame = kitty_frame(&mut labelled_scene(&[("scale", "0.95 0.95")]));
    assert_eq!(cell_glyphs(&frame), "", "cells drew the label at its layout cells");
    let (left, top, right, bottom) = label_ink(&frame).expect("the label is drawn as pixels");
    assert!(82 <= left && right <= 142 && 2 <= top && bottom <= 62, "{:?}", label_ink(&frame));
    assert!(rest.1 < top && right - left == rest.2 - rest.0, "{:?}", label_ink(&frame));
}

#[test]
fn the_label_returns_to_cells_in_the_frame_the_transform_ends() {
    let mut engine = labelled_scene(&[("translate", "0 0 2 0 0 0")]);
    assert_eq!(cell_glyphs(&kitty_frame(&mut engine)), "");
    let mut end = vec![style(handle(3), "translate", text("0 0 0 0 0 0"))];
    end.push(Mutation::Commit { transaction: TransactionId::new(3).expect("transaction") });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, end).expect("batch");
    engine.apply_batch(&batch).expect("batch applies");
    let frame = kitty_frame(&mut engine);
    assert_eq!(cell_glyphs(&frame), "MM");
    assert_eq!(label_ink(&frame), None);
}

/// The pixels of every surface of the frame, in placement order.
fn surface_pixels(frame: &CommittedFrame) -> Vec<Vec<u8>> {
    frame
        .graphics()
        .placements()
        .iter()
        .map(|placement| {
            frame
                .graphics()
                .resources()
                .iter()
                .find(|resource| resource.resource() == placement.resource())
                .expect("surface resource")
                .rgba()
                .to_vec()
        })
        .collect()
}

const MOVED_TWO_CELLS: [(&str, &str); 1] = [("translate", "0 0 2 0 0 0")];

#[test]
fn default_colour_text_of_a_translated_box_is_drawn_in_the_scheme_foreground() {
    // The engine knows the terminal's colour scheme, not its colours: a dark scheme, and an
    // unstated one, draw the palette's white, a light scheme its black.
    for (dark, assumed) in [
        (None, "truecolor:e5e5e5"),
        (Some(true), "truecolor:e5e5e5"),
        (Some(false), "truecolor:000000"),
    ] {
        let frame_of = |label_styles: &[(&str, &str)]| {
            let mut engine = styled_label_scene(&MOVED_TWO_CELLS, label_styles);
            engine.set_program_environment(ProgramEnvironment { dark, ..Default::default() });
            kitty_frame(&mut engine)
        };
        let frame = frame_of(&[]);
        assert_eq!(cell_glyphs(&frame), "", "{dark:?}: cells drew the label at its layout cells");
        // The card's surface and, above it, the label's: pixels 104..120 of row 0 hold "MM".
        assert_eq!(surfaces(&frame), [(CARD_LEFT + 16, 0, CARD_WIDTH, 64), (104, 0, 56, 16)]);
        assert_eq!(
            surface_pixels(&frame),
            surface_pixels(&frame_of(&[("foreground", assumed)])),
            "{dark:?}"
        );
    }
    let (left, top, right, bottom) =
        label_ink(&kitty_frame(&mut styled_label_scene(&MOVED_TWO_CELLS, &[])))
            .expect("the label is drawn as pixels");
    assert!(104 <= left && right <= 120 && 0 <= top && bottom <= 16);
}

#[test]
fn reverse_video_text_of_a_translated_box_is_drawn_reversed_where_the_box_is() {
    // Reverse video fills the text's cells with the foreground and inks the glyphs with the
    // background, here the blue card's: (36, 114, 200).
    let ink = [36, 114, 200];
    for (label_styles, fill) in [
        (&[("emphasis", "inverse")][..], [229, 229, 229]),
        (&[("emphasis", "inverse"), ("foreground", "truecolor:ff0000")], [255, 0, 0]),
    ] {
        let frame = kitty_frame(&mut styled_label_scene(&MOVED_TWO_CELLS, label_styles));
        assert_eq!(cell_glyphs(&frame), "", "cells drew the label at its layout cells");
        let table = AnsiStyleTable::new();
        for column in 11..13 {
            let style = table.get(frame.screen().cell(0, column).expect("cell").style());
            assert!(!style.reverse, "a reversed block stayed at layout column {column}");
        }
        assert_eq!(surfaces(&frame), [(CARD_LEFT + 16, 0, CARD_WIDTH, 64), (104, 0, 56, 16)]);
        let pixels = surface_pixels(&frame);
        let label = &pixels[1];
        let pixel = |x: usize, y: usize| &label[(y * 56 + x) * 4..][..4];
        // The two cells of "MM" are filled; the rest of the text box is clear.
        assert_eq!(pixel(0, 0), [fill[0], fill[1], fill[2], 255]);
        assert_eq!(pixel(15, 15), [fill[0], fill[1], fill[2], 255]);
        assert_eq!(pixel(16, 0), [0, 0, 0, 0]);
        let cells: Vec<_> =
            (0..16).flat_map(|y| (0..16).map(move |x| (x, y))).map(|(x, y)| pixel(x, y)).collect();
        // Every pixel is the fill, the ink or a glyph edge between them.
        for value in &cells {
            for channel in 0..3 {
                let (low, high) =
                    (ink[channel].min(fill[channel]), ink[channel].max(fill[channel]));
                assert!((low..=high).contains(&value[channel]) && value[3] == 255, "{value:?}");
            }
        }
        // Glyph cores are nearer the ink than the fill.
        let near_ink = |value: &&&[u8]| {
            (0..3).all(|channel| {
                value[channel].abs_diff(ink[channel]) < value[channel].abs_diff(fill[channel])
                    || ink[channel] == fill[channel]
            })
        };
        assert!(cells.iter().filter(near_ink).count() >= 8, "no glyph ink in the moved cells");
    }
}

fn push_text(out: &mut Vec<u8>, value: &str) {
    out.extend(u32::try_from(value.len()).expect("length").to_le_bytes());
    out.extend(value.as_bytes());
}

/// An unconditional class program of one declaration, as the Tailwind compiler registers it.
fn class_program(program_id: u32, candidate: &str, property: &str, value: &str) -> Vec<u8> {
    let mut out = b"SYTP\0\0\x04\0".to_vec();
    out.extend(program_id.to_le_bytes());
    push_text(&mut out, "class");
    push_text(&mut out, candidate);
    out.extend(1_u32.to_le_bytes());
    push_text(&mut out, property);
    push_text(&mut out, value);
    out.push(0);
    push_text(&mut out, "utilities");
    for part in [0_u32, 1, 0, 1] {
        out.extend(part.to_le_bytes());
    }
    out.push(0);
    out.extend(0_u32.to_le_bytes());
    push_text(&mut out, "self");
    out.push(0);
    out.extend(0_u32.to_le_bytes());
    out.extend(0_u32.to_le_bytes());
    push_text(&mut out, "tailwindcss@4.3.5");
    push_text(&mut out, "");
    push_text(&mut out, "");
    out
}

#[test]
fn the_inverse_utility_fills_a_moved_label_like_inline_reverse_video() {
    let inline = kitty_frame(&mut styled_label_scene(&MOVED_TWO_CELLS, &[("emphasis", "inverse")]));
    let mut engine = styled_label_scene(&MOVED_TWO_CELLS, &[]);
    amend(
        &mut engine,
        vec![
            Mutation::RegisterPrograms {
                packets: vec![class_program(1, "inverse", "text-inverse", "inverse")],
            },
            Mutation::AttachPrograms { handle: handle(4), program_ids: vec![1], theme_scope_id: 0 },
        ],
    );
    let frame = kitty_frame(&mut engine);
    assert_eq!(cell_glyphs(&frame), "", "cells drew the label at its layout cells");
    assert_eq!(surfaces(&frame), surfaces(&inline));
    assert_eq!(surface_pixels(&frame), surface_pixels(&inline));
    let plain = kitty_frame(&mut styled_label_scene(&MOVED_TWO_CELLS, &[]));
    assert_ne!(surface_pixels(&frame), surface_pixels(&plain), "the label is not reversed");
}

#[test]
fn default_colour_and_reverse_video_labels_at_rest_stay_cells() {
    for label_styles in [&[][..], &[("emphasis", "inverse")]] {
        let plain = kitty_frame(&mut styled_label_scene(&[], label_styles));
        assert_eq!(cell_glyphs(&plain), "MM");
        assert_eq!(surfaces(&plain), []);
        let identity = [("translate", "0 0 0 0 0 0"), ("scale", "1 1")];
        let frame = kitty_frame(&mut styled_label_scene(&identity, label_styles));
        assert_eq!(surfaces(&frame), [], "{label_styles:?}");
        assert_eq!(plain.ansi().as_str(), frame.ansi().as_str(), "{label_styles:?}");
        assert_eq!(plain.screen(), frame.screen(), "{label_styles:?}");
    }
}

/// A one-row rounded box after the ten-cell spacer, padded two cells each side around the
/// seven-cell label "Default": columns 10..21, the label in columns 12..19.
fn padded_label_scene(card_translate: &str, label_styles: &[(&str, &str)]) -> Engine {
    let (root, spacer, card, label) = (handle(1), handle(2), handle(3), handle(4));
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: spacer, parent: root },
        Mutation::CreateView { handle: card, parent: root },
        Mutation::CreateText {
            handle: label,
            parent: card,
            text: BoundedText::try_from_str("Default", MAX_TEXT_BYTES).expect("text"),
        },
        style(root, "direction", text("row")),
        style(root, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(root, "height", PropertyValue::Integer(i64::from(ROWS))),
        style(spacer, "width", PropertyValue::Integer(10)),
        style(spacer, "height", PropertyValue::Integer(1)),
        style(card, "height", PropertyValue::Integer(1)),
        style(card, "padding-left", PropertyValue::Integer(2)),
        style(card, "padding-right", PropertyValue::Integer(2)),
        style(card, "radius", PropertyValue::Integer(6)),
        style(card, "background", text("blue")),
        style(card, "translate", text(card_translate)),
    ];
    mutations.extend(label_styles.iter().map(|(name, value)| style(label, name, text(value))));
    mutations.extend([
        Mutation::Append { parent: card, child: label },
        Mutation::Append { parent: root, child: spacer },
        Mutation::Append { parent: root, child: card },
        Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
    ]);
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    engine
}

/// The frame's surfaces as a terminal shows them: each resource over its destination, cut to
/// the visible part, blended in placement order onto a transparent screen of `cell` cells.
fn composed(frame: &CommittedFrame, cell: (u32, u32)) -> (usize, Vec<[u8; 4]>) {
    let width = usize::from(COLUMNS) * cell.0 as usize;
    let height = usize::from(ROWS) * cell.1 as usize;
    let mut screen = vec![[0_u8; 4]; width * height];
    for placement in frame.graphics().placements() {
        let Some(visible) = placement.visible_destination() else { continue };
        let resource = frame
            .graphics()
            .resources()
            .iter()
            .find(|resource| resource.resource() == placement.resource())
            .expect("surface resource");
        let destination = placement.destination();
        for y in visible.y..visible.y + i32::try_from(visible.height).expect("height") {
            for x in visible.x..visible.x + i32::try_from(visible.width).expect("width") {
                let (Ok(column), Ok(row)) = (usize::try_from(x), usize::try_from(y)) else {
                    continue;
                };
                if column >= width || row >= height {
                    continue;
                }
                let source = |at: i32, origin: i32, shown: u32, stored: u32| {
                    (at - origin) as usize * stored as usize / shown as usize
                };
                let from = source(y, destination.y, destination.height, resource.height())
                    * resource.width() as usize
                    + source(x, destination.x, destination.width, resource.width());
                let pixel = &resource.rgba()[from * 4..][..4];
                let under = &mut screen[row * width + column];
                let alpha = u32::from(pixel[3]);
                for channel in 0..3 {
                    let mixed = u32::from(pixel[channel]) * alpha
                        + u32::from(under[channel]) * (255 - alpha);
                    under[channel] = u8::try_from(mixed / 255).expect("channel");
                }
                under[3] = under[3].max(pixel[3]);
            }
        }
    }
    (width, screen)
}

/// The box `(left, top, right, bottom)` of the composed pixels `matches` accepts.
fn pixel_box(
    (width, screen): &(usize, Vec<[u8; 4]>),
    matches: impl Fn(&[u8; 4]) -> bool,
) -> Option<(i32, i32, i32, i32)> {
    let mut found: Option<(i32, i32, i32, i32)> = None;
    for (index, _) in screen.iter().enumerate().filter(|(_, pixel)| matches(pixel)) {
        let x = i32::try_from(index % width).expect("x");
        let y = i32::try_from(index / width).expect("y");
        let (left, top, right, bottom) = found.unwrap_or((x, y, x + 1, y + 1));
        found = Some((left.min(x), top.min(y), right.max(x + 1), bottom.max(y + 1)));
    }
    found
}

#[test]
fn the_label_of_a_box_moved_part_of_a_row_keeps_its_glyph_size_and_its_box_its_height() {
    // `translate-y-1`: four logical pixels, a sixteenth of the cell height each.
    const PART: &str = "0 0 0 4 0 0";
    const ONE_ROW: &str = "0 0 0 16 0 0";
    // The blue box is (36, 114, 200); white and the scheme's default foreground are brighter.
    let bright = |pixel: &[u8; 4]| pixel[3] == 255 && pixel[0] > 132;
    let painted = |pixel: &[u8; 4]| pixel[3] == 255;
    for cell in [(8_u32, 16_u32), (10, 22)] {
        let (wide, tall) =
            (i32::try_from(cell.0).expect("width"), i32::try_from(cell.1).expect("height"));
        let shift = (tall + 2) / 4;
        let frame_of = |card_translate: &str, label_styles: &[(&str, &str)]| {
            let mut engine = padded_label_scene(card_translate, label_styles);
            let frame = kitty_frame_on(&mut engine, cell, &NoGraphicsDeferral);
            assert_eq!(cell_glyphs(&frame), "", "{cell:?}: cells drew the label");
            composed(&frame, cell)
        };
        for label_styles in [&[][..], &[("foreground", "truecolor:ffffff")]] {
            let part = frame_of(PART, label_styles);
            // The box keeps its one-row layout height, four logical pixels down.
            assert_eq!(
                pixel_box(&part, painted),
                Some((10 * wide, shift, 21 * wide, shift + tall)),
                "{cell:?} {label_styles:?}"
            );
            // The same glyphs as one whole row down, where every pixel lands on the cell grid.
            let (left, top, right, bottom) =
                pixel_box(&part, bright).expect("the label is drawn as pixels");
            let whole = pixel_box(&frame_of(ONE_ROW, label_styles), bright);
            assert_eq!(
                Some((left, top - shift + tall, right, bottom - shift + tall)),
                whole,
                "{cell:?} {label_styles:?}"
            );
            // Ink inside the label's seven cells, a capital's height: over half a row, under one.
            assert!(12 * wide <= left && right <= 19 * wide, "{cell:?} {left}..{right}");
            assert!(right - left > 6 * wide, "{cell:?} {left}..{right}");
            assert!(shift < top && bottom < shift + tall, "{cell:?} {top}..{bottom}");
            assert!(bottom - top > tall / 2, "{cell:?} {top}..{bottom}");
        }
        // Reverse video fills exactly the label's cells; the glyphs are the box's blue.
        let reversed = frame_of(PART, &[("emphasis", "inverse")]);
        assert_eq!(
            pixel_box(&reversed, bright),
            Some((12 * wide, shift, 19 * wide, shift + tall)),
            "{cell:?}"
        );
        let blue = |pixel: &[u8; 4]| pixel[3] == 255 && pixel[0] < 132;
        let glyphs = reversed.1.iter().enumerate().filter(|(index, pixel)| {
            let x = i32::try_from(index % reversed.0).expect("x");
            (12 * wide..19 * wide).contains(&x) && blue(pixel)
        });
        assert!(glyphs.count() >= 8, "{cell:?}: no glyph ink in the reversed cells");
    }
}
