use super::*;
use crate::{
    AnsiColor, AnsiStyleTable, BorderEdge, PaintClip, PaintClipChain, Rect, RoundedRect,
    StackingMetadata, default_unicode_profile,
};
use sytui_engine_core::SaturatingFrom;

const BORDER: PaintColor = PaintColor::rgb(10, 20, 30);
const FILL: PaintColor = PaintColor::rgb(200, 100, 50);

fn lower(nodes: Vec<PaintNode>) -> CompositeFrame {
    lower_owned(nodes, &BTreeSet::new())
}

/// Lower `nodes` with the placements of `orders` drawn by the graphics layer.
fn lower_owned(nodes: Vec<PaintNode>, orders: &BTreeSet<u64>) -> CompositeFrame {
    let paint = PaintIR::from_nodes(nodes).expect("paint");
    lower_to_composite(
        &paint,
        &CellSidecar::default(),
        &RasterOwnership {
            orders,
            outlines: &BTreeSet::new(),
            text: &BTreeSet::new(),
            interiors: &BTreeMap::new(),
        },
        Target {
            columns: 10,
            rows: 6,
            profile: default_unicode_profile(),
            depth: AnsiColorDepth::TrueColor,
            defaults: crate::DefaultColors::default(),
        },
    )
    .expect("lowered")
}

fn stacking() -> StackingMetadata {
    StackingMetadata::new(0, 1, false)
}

/// A 6x4 box at (1,1): fill plus its four border edges, `width` cells wide.
fn bordered_box(width: u32) -> Vec<PaintNode> {
    let bounds = PaintRect::new(1, 1, 6, 4);
    let edge = |edge, rect| {
        PaintNode::Rect(Rect::new(rect, BORDER).with_border_edge(edge)).with_stacking(stacking())
    };
    vec![
        PaintNode::rect(bounds, FILL).with_stacking(stacking()),
        edge(BorderEdge::Top, PaintRect::new(1, 1, 6, width)),
        edge(BorderEdge::Bottom, PaintRect::new(1, 5 - i32::saturating_from(width), 6, width)),
        edge(BorderEdge::Left, PaintRect::new(1, 1, width, 4)),
        edge(BorderEdge::Right, PaintRect::new(7 - i32::saturating_from(width), 1, width, 4)),
    ]
}

fn rounded(radius: u32, children: Vec<PaintNode>) -> Vec<PaintNode> {
    let chain =
        PaintClipChain::from_clip(PaintClip::rounded_rect(PaintRect::new(1, 1, 6, 4), radius))
            .expect("chain");
    vec![PaintNode::clip_chain(chain, children).with_stacking(stacking())]
}

fn row(frame: &CompositeFrame, row: usize) -> String {
    (0..10).map(|column| frame.screen().text_at(row, column).unwrap_or(" ")).collect()
}

#[test]
fn vector_summary_is_clipped_to_reserved_box_without_geometry_changes() {
    let bounds = PaintRect::new(2, 1, 4, 2);
    let mut path = crate::Path::new(bounds, vec![]);
    path.alt = Some("Chart: 42".to_owned());
    let node = PaintNode::Path(path).with_stacking(stacking());
    assert_eq!(node.bounds(), bounds);
    let frame = lower(vec![node]);
    assert_eq!(row(&frame, 0), "          ");
    assert_eq!(row(&frame, 1), "  Char    ");
    assert_eq!(row(&frame, 3), "          ");
}

fn style_of(frame: &CompositeFrame, row: usize, column: usize) -> crate::AnsiStyle {
    AnsiStyleTable::new().get(frame.screen().cell(row, column).expect("cell").style())
}

#[test]
fn one_cell_borders_become_square_box_drawing_lines_in_the_border_color() {
    let frame = lower(bordered_box(1));
    assert_eq!(row(&frame, 0), "          ");
    assert_eq!(row(&frame, 1), " ┌────┐   ");
    assert_eq!(row(&frame, 2), " │    │   ");
    assert_eq!(row(&frame, 3), " │    │   ");
    assert_eq!(row(&frame, 4), " └────┘   ");
    assert_eq!(
        style_of(&frame, 1, 1).foreground,
        AnsiColor::TrueColor { red: 10, green: 20, blue: 30 }
    );
    // The fill shows between the lines and under them.
    let fill = AnsiColor::TrueColor { red: 200, green: 100, blue: 50 };
    assert_eq!(style_of(&frame, 2, 3).background, fill);
    assert_eq!(style_of(&frame, 1, 3).background, fill);
    assert_eq!(style_of(&frame, 5, 3).background, AnsiColor::Default);
}

#[test]
fn a_rounded_paint_rounds_the_line_corners() {
    let frame = lower(rounded(1, bordered_box(1)));
    assert_eq!(row(&frame, 1), " ╭────╮   ");
    assert_eq!(row(&frame, 4), " ╰────╯   ");
}

#[test]
fn a_uniform_rounded_ring_is_a_rounded_one_cell_line_border() {
    let ring = PaintNode::RoundedRect(
        RoundedRect::new(PaintRect::new(1, 1, 6, 4), 0, BORDER)
            .with_radii(crate::CornerRadii::uniform(1))
            .with_stroke(1),
    )
    .with_stacking(stacking());
    let frame = lower(vec![ring]);
    assert_eq!(row(&frame, 1), " ╭────╮   ");
    assert_eq!(row(&frame, 2), " │    │   ");
    assert_eq!(row(&frame, 4), " ╰────╯   ");
}

#[test]
fn wide_border_edges_stay_solid_fills_without_glyphs() {
    let frame = lower(bordered_box(2));
    let border = AnsiColor::TrueColor { red: 10, green: 20, blue: 30 };
    for (row, column) in [(1, 1), (1, 6), (2, 1), (2, 2), (3, 6), (4, 3), (4, 5)] {
        assert_eq!(frame.screen().text_at(row, column), None);
        assert_eq!(style_of(&frame, row, column).background, border, "cell {row},{column}");
    }
    // The two-cell edges leave a 2x0 interior; rows 2-3 keep two border columns each side.
    assert_eq!(style_of(&frame, 2, 3).background, border);
}

#[test]
fn a_clip_node_bounds_every_node_beneath_it() {
    let clipped =
        PaintNode::clip(PaintRect::new(0, 0, 4, 3), bordered_box(1)).with_stacking(stacking());
    let frame = lower(vec![clipped]);
    assert_eq!(row(&frame, 1), " ┌──      ");
    assert_eq!(row(&frame, 2), " │        ");
    assert_eq!(row(&frame, 3), "          ");
    assert_eq!(
        style_of(&frame, 2, 3).background,
        AnsiColor::TrueColor { red: 200, green: 100, blue: 50 }
    );
    assert_eq!(style_of(&frame, 2, 4).background, AnsiColor::Default);
}

/// A translucent group over a backdrop; `owned` makes it an image of the graphics layer.
fn faded_box(owned: bool) -> CompositeFrame {
    let at = |order| StackingMetadata::new(0, order, false);
    let bounds = PaintRect::new(1, 1, 6, 4);
    let top = Rect::new(PaintRect::new(1, 1, 6, 1), BORDER).with_border_edge(BorderEdge::Top);
    let group = PaintNode::opacity_group(
        bounds,
        128,
        vec![
            PaintNode::rect(bounds, FILL).with_stacking(at(3)),
            PaintNode::Rect(top).with_stacking(at(3)),
        ],
    )
    .with_stacking(at(2));
    let backdrop = PaintNode::rect(PaintRect::new(0, 0, 10, 6), PaintColor::rgb(16, 16, 16))
        .with_stacking(at(1));
    lower_owned(vec![backdrop, group], &BTreeSet::from_iter(owned.then_some(2)))
}

fn true_color((red, green, blue): Rgb) -> AnsiColor {
    AnsiColor::TrueColor { red, green, blue }
}

#[test]
fn a_group_the_graphics_layer_fades_leaves_its_fills_out_of_the_cells() {
    let (behind, alpha) = ((16, 16, 16), 128);
    let frame = faded_box(true);
    // The image holds the fill at the group's opacity; the cell under it is the backdrop.
    assert_eq!(style_of(&frame, 2, 3).background, true_color(behind));
    // Cells draw the line above the image, so its colour is faded here.
    assert_eq!(row(&frame, 1), " ──────   ");
    assert_eq!(style_of(&frame, 1, 3).background, true_color(behind));
    assert_eq!(style_of(&frame, 1, 3).foreground, true_color(mix((10, 20, 30), behind, alpha)));

    // Without graphics the cells fade the fill themselves.
    let cells = faded_box(false);
    assert_eq!(style_of(&cells, 2, 3).background, true_color(mix((200, 100, 50), behind, alpha)));
}

#[test]
fn rounded_borders_draw_real_edges_in_unicode_and_ascii_cells() {
    let bounds = PaintRect::new(1, 1, 6, 4);
    let edge = |edge, rect, ascii: bool| {
        let rect = Rect::new(rect, BORDER).with_border_edge(edge);
        PaintNode::Rect(if ascii { rect.with_ascii_lines() } else { rect })
            .with_stacking(stacking())
    };
    let boxed = |ascii| {
        vec![
            PaintNode::rect(bounds, FILL).with_stacking(stacking()),
            edge(BorderEdge::Top, PaintRect::new(1, 1, 6, 1), ascii),
            edge(BorderEdge::Bottom, PaintRect::new(1, 4, 6, 1), ascii),
            edge(BorderEdge::Left, PaintRect::new(1, 1, 1, 4), ascii),
            edge(BorderEdge::Right, PaintRect::new(6, 1, 1, 4), ascii),
        ]
    };
    for (ascii, top, side, bottom) in [
        (false, " ╭────╮   ", " │    │   ", " ╰────╯   "),
        (true, " .----.   ", " |    |   ", " '----'   "),
    ] {
        let frame = lower(rounded(1, boxed(ascii)));
        assert_eq!(row(&frame, 1), top);
        assert_eq!(row(&frame, 2), side);
        assert_eq!(row(&frame, 4), bottom);
        let ring = PaintNode::RoundedRect({
            let ring = RoundedRect::new(bounds, 0, BORDER)
                .with_radii(crate::CornerRadii::uniform(1))
                .with_stroke(1);
            if ascii { ring.with_ascii_lines() } else { ring }
        })
        .with_stacking(stacking());
        let ring_frame = lower(vec![ring]);
        assert_eq!(row(&ring_frame, 1), top);
        assert_eq!(row(&ring_frame, 4), bottom);
    }

    let square = PaintNode::RoundedRect(
        RoundedRect::new(bounds, 0, BORDER)
            .with_radii(crate::CornerRadii::uniform(0))
            .with_stroke(1),
    )
    .with_stacking(stacking());
    let frame = lower(vec![square]);
    assert_eq!(row(&frame, 1), " ┌────┐   ");
    assert_eq!(row(&frame, 4), " └────┘   ");
}

#[test]
fn rounded_raster_overlay_preserves_multi_tone_backdrop_behind_corners_and_clears_text() {
    let at = |order| StackingMetadata::new(0, order, false);
    let left_bg = (30, 60, 120);
    let right_bg = (140, 50, 70);
    let overlay_fill = PaintColor::rgb(240, 240, 245);
    let left_pane = PaintNode::rect(
        PaintRect::new(0, 0, 5, 6),
        PaintColor::rgb(left_bg.0, left_bg.1, left_bg.2),
    )
    .with_stacking(at(1));
    let right_pane = PaintNode::rect(
        PaintRect::new(5, 0, 5, 6),
        PaintColor::rgb(right_bg.0, right_bg.1, right_bg.2),
    )
    .with_stacking(at(2));
    // Straddles the boundary x=5: left corners over `left_bg`, right corners over `right_bg`.
    let overlay_bounds = PaintRect::new(2, 1, 6, 4);
    let rounded_overlay = PaintNode::RoundedRect(
        RoundedRect::new(overlay_bounds, 0, overlay_fill)
            .with_radii(crate::CornerRadii::uniform(2)),
    )
    .with_stacking(at(3));

    let frame = lower_owned(
        vec![left_pane.clone(), right_pane.clone(), rounded_overlay],
        &BTreeSet::from([3]),
    );
    // Left half of the overlay (including top-left & bottom-left corners) preserves `left_bg`.
    for row_index in 1..=4 {
        for column in 2..=4 {
            assert_eq!(
                style_of(&frame, row_index, column).background,
                true_color(left_bg),
                "left corner/cell ({row_index},{column}) must keep left backdrop"
            );
        }
        // Right half (including top-right & bottom-right corners) preserves `right_bg`.
        for column in 5..=7 {
            assert_eq!(
                style_of(&frame, row_index, column).background,
                true_color(right_bg),
                "right corner/cell ({row_index},{column}) must keep right backdrop"
            );
        }
    }

    // Same guarantee for an opaque raster-owned gradient straddling both backdrops.
    let gradient = PaintNode::Gradient(crate::Gradient::new(
        overlay_bounds,
        crate::PaintPoint::new(2, 1),
        crate::PaintPoint::new(8, 5),
        vec![
            GradientStop::new(0, PaintColor::rgb(10, 20, 30)),
            GradientStop::new(10_000, PaintColor::rgb(60, 80, 100)),
        ],
    ))
    .with_stacking(at(3));
    let gradient_frame = lower_owned(vec![left_pane, right_pane, gradient], &BTreeSet::from([3]));
    assert_eq!(style_of(&gradient_frame, 1, 2).background, true_color(left_bg));
    assert_eq!(style_of(&gradient_frame, 4, 2).background, true_color(left_bg));
    assert_eq!(style_of(&gradient_frame, 1, 7).background, true_color(right_bg));
    assert_eq!(style_of(&gradient_frame, 4, 7).background, true_color(right_bg));
}

#[test]
fn a_translucent_rounded_fill_gets_caps_composited_over_the_backdrop() {
    let at = |order| StackingMetadata::new(0, order, false);
    let behind = (16, 32, 48);
    let backdrop = PaintNode::rect(PaintRect::new(0, 0, 10, 6), PaintColor::rgb(16, 32, 48))
        .with_stacking(at(1));
    let fill = PaintColor::rgba(200, 100, 50, 64);
    let pill = PaintNode::RoundedRect(
        RoundedRect::new(PaintRect::new(1, 1, 6, 1), 0, fill)
            .with_cell_caps(crate::CornerRadii::uniform(1)),
    )
    .with_stacking(at(2));
    let frame = lower(vec![backdrop, pill]);
    assert_eq!(frame.screen().text_at(1, 1), Some("\u{2590}"));
    assert_eq!(frame.screen().text_at(1, 6), Some("\u{258c}"));
    assert_eq!(style_of(&frame, 1, 1).foreground, true_color(mix((200, 100, 50), behind, 64)));
    assert_eq!(style_of(&frame, 1, 1).background, true_color(behind));
}

#[test]
fn a_thumb_ending_flush_in_a_rounded_track_ends_on_the_outside_not_the_track() {
    let at = |order| StackingMetadata::new(0, order, false);
    let outside = (16, 32, 48);
    let (track, thumb) = ((90, 90, 240), (250, 250, 250));
    let ends = |bounds, color: Rgb, order| {
        PaintNode::RoundedRect(
            RoundedRect::new(bounds, 0, PaintColor::rgb(color.0, color.1, color.2))
                .with_cell_caps(crate::CornerRadii::uniform(1)),
        )
        .with_stacking(at(order))
    };
    let backdrop = PaintNode::rect(PaintRect::new(0, 0, 10, 3), PaintColor::rgb(16, 32, 48))
        .with_stacking(at(1));
    let frame = lower(vec![
        backdrop,
        ends(PaintRect::new(1, 1, 4, 1), track, 2),
        ends(PaintRect::new(3, 1, 2, 1), thumb, 3),
    ]);
    assert_eq!(frame.screen().text_at(1, 4), Some("\u{258c}"));
    assert_eq!(style_of(&frame, 1, 4).foreground, true_color(thumb));
    assert_eq!(style_of(&frame, 1, 4).background, true_color(outside));
    // The track's own left end is unaffected.
    assert_eq!(style_of(&frame, 1, 1).foreground, true_color(track));
}

#[test]
fn a_one_row_pill_ends_in_half_blocks_and_a_taller_box_stays_square() {
    let at = |order| StackingMetadata::new(0, order, false);
    let rounded = |bounds| {
        PaintNode::RoundedRect(
            RoundedRect::new(bounds, 0, PaintColor::rgb(9, 9, 9))
                .with_cell_caps(crate::CornerRadii::uniform(1)),
        )
        .with_stacking(at(2))
    };
    let backdrop =
        PaintNode::rect(PaintRect::new(0, 0, 10, 6), PaintColor::rgb(1, 2, 3)).with_stacking(at(1));
    let frame = lower(vec![backdrop.clone(), rounded(PaintRect::new(1, 1, 6, 1))]);
    assert_eq!(row(&frame, 1), " \u{2590}    \u{258c}   ");
    let frame = lower(vec![backdrop, rounded(PaintRect::new(1, 1, 6, 3))]);
    for index in 1..=3 {
        assert!(!row(&frame, index).chars().any(|c| ('\u{2580}'..='\u{259f}').contains(&c)));
    }
}

/// A one-cell outline ring (what `ring-1` paints) around `bounds`, rounded, at paint `order`.
fn outline_ring(bounds: PaintRect, order: u64, ascii: bool) -> Vec<PaintNode> {
    let stacking = StackingMetadata::new(0, order, false);
    let (x, y, width, height) = (bounds.x, bounds.y, bounds.width, bounds.height);
    let last = |origin: i32, length: u32| origin + i32::saturating_from(length) - 1;
    let edge = |side, rect| {
        let rect = Rect::new(rect, BORDER).with_border_edge(side).as_outline();
        PaintNode::Rect(if ascii { rect.with_ascii_lines() } else { rect }).with_stacking(stacking)
    };
    vec![
        // Transparent: it only tells the placement its corners are rounded.
        PaintNode::RoundedRect(
            RoundedRect::new(bounds, 0, PaintColor::rgba(0, 0, 0, 0))
                .with_radii(crate::CornerRadii::uniform(1)),
        )
        .with_stacking(stacking),
        edge(BorderEdge::Top, PaintRect::new(x, y, width, 1)),
        edge(BorderEdge::Bottom, PaintRect::new(x, last(y, height), width, 1)),
        edge(BorderEdge::Left, PaintRect::new(x, y, 1, height)),
        edge(BorderEdge::Right, PaintRect::new(last(x, width), y, 1, height)),
    ]
}

fn rows(frame: &CompositeFrame) -> Vec<String> {
    (0..6).map(|index| row(frame, index)).collect()
}

#[test]
fn rings_sharing_a_row_join_into_one_frame_column() {
    // Two outset rings with a one-row gap: the first's bottom and the second's top are one row.
    let frame = lower(
        [
            outline_ring(PaintRect::new(1, 0, 6, 4), 1, false),
            outline_ring(PaintRect::new(1, 3, 6, 3), 2, false),
        ]
        .concat(),
    );
    assert_eq!(
        rows(&frame),
        [" ╭────╮   ", " │    │   ", " │    │   ", " ├────┤   ", " │    │   ", " ╰────╯   "]
    );
}

#[test]
fn a_ring_meeting_a_wider_ring_joins_tees_on_its_run() {
    let frame = lower(
        [
            outline_ring(PaintRect::new(0, 0, 8, 3), 1, false),
            outline_ring(PaintRect::new(2, 2, 4, 4), 2, false),
        ]
        .concat(),
    );
    assert_eq!(row(&frame, 2), "╰─┬──┬─╯  ");
    assert_eq!(row(&frame, 3), "  │  │    ");
    assert_eq!(row(&frame, 5), "  ╰──╯    ");
}

#[test]
fn ascii_rings_sharing_a_row_join_without_plus() {
    let frame = lower(
        [
            outline_ring(PaintRect::new(1, 0, 6, 4), 1, true),
            outline_ring(PaintRect::new(1, 3, 6, 3), 2, true),
        ]
        .concat(),
    );
    assert_eq!(
        rows(&frame),
        [" .----.   ", " |    |   ", " |    |   ", " |----|   ", " |    |   ", " '----'   "]
    );
}

#[test]
fn a_ring_whose_side_is_off_screen_is_drawn_on_the_box_edge_cells() {
    // The box is columns 0-5; its outset ring's left side would be column -1.
    let frame = lower(outline_ring(PaintRect::new(-1, 0, 8, 5), 1, false));
    assert_eq!(
        rows(&frame),
        ["          ", "╭────╮    ", "│    │    ", "╰────╯    ", "          ", "          "]
    );
}

#[test]
fn a_bordered_box_taller_than_one_text_run_holds_draws_the_rows_on_screen() {
    for height in [16_385_u32, 20_003] {
        // Scrolled so the middle of the box fills the screen, then so its end is in view.
        for (y, last) in
            [(-100_i32, " │    │   "), (4 - i32::saturating_from(height), " └────┘   ")]
        {
            let edge = |edge, rect| {
                PaintNode::Rect(Rect::new(rect, BORDER).with_border_edge(edge))
                    .with_stacking(stacking())
            };
            let bottom = y + i32::saturating_from(height) - 1;
            let frame = lower(vec![
                edge(BorderEdge::Top, PaintRect::new(1, y, 6, 1)),
                edge(BorderEdge::Bottom, PaintRect::new(1, bottom, 6, 1)),
                edge(BorderEdge::Left, PaintRect::new(1, y, 1, height)),
                edge(BorderEdge::Right, PaintRect::new(6, y, 1, height)),
            ]);
            assert_eq!(row(&frame, 0), " │    │   ", "height {height}");
            assert_eq!(row(&frame, 3), last, "height {height}");
        }
    }
}

/// A 2x1 cell picture from its eight samples, row by row.
fn picture(samples: [Option<PaintColor>; 8], alt: &str) -> PaintNode {
    let rgba = samples
        .iter()
        .flat_map(|sample| sample.map_or([0; 4], |color| [color.red, color.green, color.blue, 255]))
        .collect();
    let resource = crate::PaintResourceRef::image(1, 1).expect("resource");
    let mut image = crate::Image::new(resource, PaintRect::new(1, 1, 2, 1));
    image.alt = Some(alt.to_owned());
    image.decoded = Some(std::sync::Arc::new(crate::DecodedImage {
        width: 4,
        height: 2,
        rgba,
        content_hash: crate::GraphicsResourceContentHash::from_bytes(b"picture"),
    }));
    PaintNode::Image(image).with_stacking(stacking())
}

#[test]
fn a_picture_on_cells_is_quadrant_blocks_over_what_is_behind_it() {
    let (dark, light) = (Some(BORDER), Some(FILL));
    // The first cell is light above dark; the second inks only its left half.
    let node = picture([light, light, light, None, dark, dark, light, None], "a lake");
    let under = PaintNode::rect(PaintRect::new(0, 0, 10, 6), PaintColor::rgb(1, 2, 3))
        .with_stacking(StackingMetadata::new(0, 0, false));
    let frame = lower(vec![under, node]);
    assert_eq!(row(&frame, 1), " ▀▌       ");
}

#[test]
fn a_picture_of_one_colour_is_a_filled_cell() {
    let solid = Some(FILL);
    let node = picture([solid, solid, None, None, solid, solid, None, None], "a square");
    let frame = lower(vec![node]);
    assert_eq!(row(&frame, 1), "          ");
    let fill = AnsiColor::TrueColor { red: FILL.red, green: FILL.green, blue: FILL.blue };
    assert_eq!(style_of(&frame, 1, 1).background, fill);
    assert_eq!(style_of(&frame, 1, 2).background, AnsiColor::Default);
}

/// The four one-cell edges of a bordered box.
fn frame_edges(order: u64, bounds: PaintRect) -> Vec<PaintNode> {
    let right = bounds.x + i32::saturating_from(bounds.width) - 1;
    let bottom = bounds.y + i32::saturating_from(bounds.height) - 1;
    [
        (BorderEdge::Top, PaintRect::new(bounds.x, bounds.y, bounds.width, 1)),
        (BorderEdge::Bottom, PaintRect::new(bounds.x, bottom, bounds.width, 1)),
        (BorderEdge::Left, PaintRect::new(bounds.x, bounds.y, 1, bounds.height)),
        (BorderEdge::Right, PaintRect::new(right, bounds.y, 1, bounds.height)),
    ]
    .into_iter()
    .map(|(edge, rect)| rule(order, edge, rect, BORDER))
    .collect()
}

/// A rule of its own box, as a separator inside a frame is.
fn rule(order: u64, edge: BorderEdge, rect: PaintRect, color: PaintColor) -> PaintNode {
    PaintNode::Rect(Rect::new(rect, color).with_border_edge(edge))
        .with_stacking(StackingMetadata::new(0, order, false))
}

#[test]
fn rules_inside_a_frame_join_it_in_tees_and_a_cross() {
    let mut nodes = frame_edges(1, PaintRect::new(0, 0, 9, 5));
    nodes.push(rule(2, BorderEdge::Top, PaintRect::new(1, 2, 7, 1), BORDER));
    nodes.push(rule(3, BorderEdge::Left, PaintRect::new(4, 1, 1, 1), BORDER));
    nodes.push(rule(4, BorderEdge::Left, PaintRect::new(4, 3, 1, 1), BORDER));
    assert_eq!(
        rows(&lower(nodes))[..5],
        ["┌───┬───┐ ", "│   │   │ ", "├───┼───┤ ", "│   │   │ ", "└───┴───┘ "]
    );
}

#[test]
fn a_rule_of_another_colour_or_under_another_box_stays_apart() {
    let mut nodes = frame_edges(1, PaintRect::new(0, 0, 9, 3));
    nodes.push(rule(2, BorderEdge::Top, PaintRect::new(1, 1, 7, 1), FILL));
    // A rule of the page that runs into a dialog's side.
    nodes.push(rule(3, BorderEdge::Top, PaintRect::new(0, 4, 4, 1), BORDER));
    nodes.extend(frame_edges(4, PaintRect::new(3, 3, 5, 3)));
    let drawn = rows(&lower(nodes));
    assert_eq!(drawn[1], "│───────│ ");
    assert!(drawn[4].starts_with("───│"), "{}", drawn[4]);
}

#[test]
fn a_heavy_side_is_a_heavy_line_and_takes_a_rule_in_a_tee() {
    let mut nodes: Vec<PaintNode> = frame_edges(1, PaintRect::new(0, 0, 6, 3))
        .into_iter()
        .map(|node| match node {
            PaintNode::Rect(edge) => {
                PaintNode::Rect(edge.with_line_style(crate::BorderLineStyle::Heavy))
            }
            other => other,
        })
        .collect();
    nodes.push(rule(2, BorderEdge::Top, PaintRect::new(1, 1, 4, 1), BORDER));
    assert_eq!(rows(&lower(nodes))[..3], ["┏━━━━┓    ", "┣────┫    ", "┗━━━━┛    "]);
}

#[test]
fn a_shadow_ends_in_half_cells_towards_its_box() {
    let shadow =
        crate::Shadow::new(PaintRect::new(1, 1, 4, 2), crate::PaintPoint::new(1, 1), 0, 0, BORDER)
            .with_cell_blocks(true);
    let frame = lower(vec![PaintNode::Shadow(shadow).with_stacking(stacking())]);
    assert_eq!(row(&frame, 2), "     \u{258c}    ");
    assert_eq!(row(&frame, 3), "  \u{2580}\u{2580}\u{2580}\u{2598}    ");
}

#[test]
fn a_gradient_down_a_box_shows_two_colours_in_a_cell() {
    let bounds = PaintRect::new(0, 0, 4, 2);
    let gradient = crate::Gradient::new(
        bounds,
        crate::PaintPoint::new(0, 0),
        crate::PaintPoint::new(0, 2),
        vec![GradientStop::new(0, BORDER), GradientStop::new(10_000, FILL)],
    )
    .with_cell_blocks(true);
    let frame = lower(vec![PaintNode::Gradient(gradient).with_stacking(stacking())]);
    assert_eq!(row(&frame, 0), "\u{2580}\u{2580}\u{2580}\u{2580}      ");
    assert_eq!(row(&frame, 1), "\u{2580}\u{2580}\u{2580}\u{2580}      ");
}

#[test]
fn a_ring_moved_onto_a_fill_that_hides_it_is_drawn_in_a_colour_that_shows() {
    for (fill, ink) in [((20_u8, 30_u8, 40_u8), 255_u8), ((10, 20, 30), 255), ((0, 90, 0), 255)] {
        let mut nodes = vec![
            PaintNode::Rect(Rect::new(
                PaintRect::new(0, 0, 6, 5),
                PaintColor::rgb(fill.0, fill.1, fill.2),
            ))
            .with_stacking(StackingMetadata::new(0, 0, false)),
        ];
        nodes.extend(outline_ring(PaintRect::new(-1, 0, 8, 5), 1, false));
        let frame = lower(nodes);
        assert_eq!(
            style_of(&frame, 1, 1).foreground,
            AnsiColor::TrueColor { red: ink, green: ink, blue: ink }
        );
    }
}
