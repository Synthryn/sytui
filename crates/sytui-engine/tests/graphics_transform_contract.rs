#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

mod graphics_transform_common;
mod handle_fixture;
mod style_fixture;
use graphics_transform_common::*;

use std::collections::BTreeSet;
use sytui_engine::{
    AnsiColorDepth, CommittedFrame, Engine, FramePipelineOptions, GraphicsDeferral,
    GraphicsFramePlan, LayoutResult, LayoutViewport, NoGraphicsDeferral,
};
use sytui_protocol::{
    BoundedText, HostHandle, MAX_TEXT_BYTES, Mutation, PropertyValue, StylePaintColor,
    StyleShadowValue,
};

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
fn a_rounded_box_is_one_picture_where_cells_have_few_colors() {
    let mut engine = scene(&[]);
    let viewport = LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) };
    let layout = engine.layout(viewport).expect("layout");
    let mut drawn = |depth| {
        let mut options = FramePipelineOptions::new(COLUMNS);
        options.ansi.capabilities.color_depth = depth;
        surfaces(&kitty_frame_with(&mut engine, &layout, CELL, options, &NoGraphicsDeferral))
    };
    assert_eq!(drawn(AnsiColorDepth::TrueColor).len(), 4, "its corners");
    for depth in [AnsiColorDepth::Ansi16, AnsiColorDepth::Ansi256] {
        assert_eq!(drawn(depth), [(CARD_LEFT, 0, CARD_WIDTH, 64)], "{depth:?}");
    }
}

#[test]
fn a_card_whose_shadow_is_on_its_way_has_one_border() {
    /// A terminal that still waits for the picture of the shadow, which reaches past the card.
    struct WaitsForShadow;
    impl GraphicsDeferral for WaitsForShadow {
        fn deferred_source_orders(&self, plan: &GraphicsFramePlan) -> BTreeSet<usize> {
            let past = |width| width > CARD_WIDTH && width < u32::from(COLUMNS) * CELL.0;
            let placements = plan.placements().iter();
            placements
                .filter(|placement| past(placement.destination().width))
                .map(|placement| placement.source_order())
                .collect()
        }
    }
    let card = handle(3);
    let black = StylePaintColor::Rgba { red: 0, green: 0, blue: 0, alpha: 128 };
    let shadow = StyleShadowValue::new(0, 4, 12, 0, black).expect("shadow");
    let mut engine = scene(&[("border", "white")]);
    amend(
        &mut engine,
        vec![
            style(card, "borderWidth", PropertyValue::Integer(1)),
            style(card, "shadow", PropertyValue::Shadow(Some(shadow))),
        ],
    );
    let lines = |frame: &CommittedFrame| {
        let cells = (0..ROWS).flat_map(|row| (0..COLUMNS).map(move |column| (row, column)));
        cells
            .filter_map(|(row, column)| frame.screen().text_at(row.into(), column.into()))
            .filter(|text| text.starts_with(|glyph| ('\u{2500}'..='\u{257f}').contains(&glyph)))
            .count()
    };
    let deferred = kitty_frame_deferring(&mut engine, &WaitsForShadow);
    assert!(
        !WaitsForShadow.deferred_source_orders(deferred.graphics()).is_empty(),
        "the shadow is a picture of its own: {:?}",
        surfaces(&deferred)
    );
    assert_eq!(lines(&deferred), 0, "the picture of the card has its border");
}

#[test]
fn translate_moves_the_surface_by_pixels_percent_and_cells() {
    // 24 logical px at 16 px per cell height is 24 device px (three cells).
    assert_eq!(card_destination(&[("translate", "24 0 0 0 0 0")]), (CARD_LEFT + 24, 0, 64, 64));
    // 100% of the box width.
    assert_eq!(card_destination(&[("translate", "0 100 0 0 0 0")]), (CARD_LEFT + 64, 0, 64, 64));
    // Two cells right and one down: a `ch` is a column wide on either axis.
    assert_eq!(card_destination(&[("translate", "0 0 2 0 0 2")]), (CARD_LEFT + 16, 16, 64, 64));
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

fn cell_frame(engine: &mut Engine) -> (CommittedFrame, LayoutResult) {
    engine.set_pixel_route(false);
    let viewport = LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) };
    let layout = engine.layout(viewport).expect("layout");
    (engine.commit_frame(COLUMNS).expect("cell frame"), layout)
}

fn placed(layout: &LayoutResult, id: u64) -> (i32, i32, bool) {
    let placement =
        layout.placements.all().iter().find(|placement| placement.id == id).expect("placed");
    (placement.rect.x, placement.rect.y, placement.visible)
}

#[test]
fn the_cell_route_translates_a_box_and_its_content_by_whole_cells() {
    // Two columns right is where a spacer two columns wider would put the card.
    for build in [scene, flat_scene] {
        let mut wider = build(&[]);
        amend(&mut wider, vec![style(handle(2), "width", PropertyValue::Integer(12))]);
        let (moved, _) = cell_frame(&mut build(&[("translate", "16 0 0 0 0 0")]));
        assert_eq!(moved.screen(), cell_frame(&mut wider).0.screen());
    }
    let mut engine = scene_with_child(&[("translate", "0 -50 0 16 0 0")], true);
    let (_, layout) = cell_frame(&mut engine);
    assert_eq!(placed(&layout, 3), (6, 1, true), "-50% of eight columns, 16px of rows");
    assert_eq!(placed(&layout, 4), (6, 1, true), "the child goes with its box");
}

#[test]
fn half_a_cell_and_scale_leave_a_box_on_its_cells() {
    let (plain, _) = cell_frame(&mut scene(&[]));
    let (same, _) = cell_frame(&mut scene(&[("translate", "4 0 0 8 0 0"), ("scale", "2 2")]));
    assert_eq!(plain.screen(), same.screen());
}

#[test]
fn a_box_translated_past_the_viewport_is_not_visible() {
    let (_, layout) = cell_frame(&mut scene(&[("translate", "0 300 0 0 0 0")]));
    assert_eq!(placed(&layout, 3), (34, 0, false));
}

#[test]
fn an_exiting_box_with_nothing_to_play_is_settled() {
    let none = [] as [sytui_protocol::NodeId; 0];
    let name = || BoundedText::try_from_str("data-exiting", 64).expect("name");
    let exit = || Mutation::SetProperty {
        handle: handle(3),
        name: name(),
        value: PropertyValue::Bool(true),
    };
    let mut engine = scene(&[]);
    assert_eq!(engine.settled_exits(), none);
    amend(&mut engine, vec![exit()]);
    assert_eq!(engine.settled_exits(), [handle(3).node()]);
    amend(&mut engine, vec![Mutation::RemoveProperty { handle: handle(3), name: name() }]);
    assert_eq!(engine.settled_exits(), none, "it stays after all");
    amend(&mut engine, vec![exit()]);
    amend(&mut engine, vec![Mutation::Delete { handle: handle(3) }]);
    assert_eq!(engine.settled_exits(), none, "it is gone");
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

    // 5 px right, half as wide about the moved centre (x 117): pixels 101..133.
    let scaled = kitty_frame(&mut flat_scene(&[("translate", "5 0 0 0 0 0"), ("scale", "0.5 1")]));
    assert_eq!(surfaces(&scaled), [(101, 0, 32, 64)]);
    assert!(!cells_fill_the_layout_box(&scaled), "the cell fill stayed at the layout box");
    let [surface] = scaled.graphics().resources() else {
        panic!("{:?}", scaled.graphics().resources().len())
    };
    assert!(
        surface.rgba().iter().skip(3).step_by(4).all(|alpha| *alpha == u8::MAX),
        "the fill takes every pixel of its surface"
    );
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
fn a_box_moved_pixel_by_pixel_keeps_its_images_and_looks_like_a_fresh_drawing() {
    let images = |frame: &CommittedFrame| {
        frame
            .graphics()
            .resources()
            .iter()
            .map(sytui_engine::GraphicsFrameResource::resource)
            .collect::<BTreeSet<_>>()
    };
    let mut engine = scene_with_child(&[("translate", "1 1 0 0 0 0")], true);
    let first = images(&kitty_frame(&mut engine));
    assert_eq!(first.len(), 2, "the card and its child");
    for step in 2..=61 {
        let translate = format!("{step} 0 0 {step} 0 0");
        amend(&mut engine, vec![style(handle(3), "translate", text(&translate))]);
        let moved = kitty_frame(&mut engine);
        assert_eq!(images(&moved), first, "step {step} needs no new image");
        let fresh = kitty_frame(&mut scene_with_child(&[("translate", &translate)], true));
        assert_eq!(moved.graphics().placements(), fresh.graphics().placements(), "step {step}");
        assert_eq!(moved.screen(), fresh.screen(), "step {step}");
    }
}

#[test]
fn a_one_pixel_move_makes_a_flat_box_a_surface() {
    // Pixels 81..145.
    let frame = kitty_frame(&mut flat_scene(&[("translate", "1 0 0 0 0 0")]));
    assert_eq!(surfaces(&frame), [(CARD_LEFT + 1, 0, CARD_WIDTH, 64)]);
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

/// Defers every surface but the given one, as a terminal whose upload budget the rest exceed.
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
        kitty_frame_deferring(&mut build(&[("translate", "0 0 0 0 0 -2")]), &ShowsOnly(moved));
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
