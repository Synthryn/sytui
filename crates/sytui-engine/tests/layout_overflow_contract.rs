mod layout_common;
use layout_common::*;
use sytui_engine::SaturatingFrom;

use sytui_engine::{
    LayoutAdapter, LayoutAlign, LayoutAxis, LayoutCondition, LayoutDisplay, LayoutErrorKind,
    LayoutInset, LayoutInsets, LayoutJustify, LayoutLength, LayoutLimits, LayoutNode,
    LayoutOverflow, LayoutOverlay, LayoutPosition, LayoutPositionInsets, LayoutRect, LayoutRequest,
    LayoutScroll, LayoutSize, LayoutViewport,
};

#[test]
fn overflow_clips_and_scroll_translates_child_geometry() {
    let mut overflowing = LayoutNode::new(2);
    overflowing.width = LayoutLength::fixed(6);
    overflowing.height = LayoutLength::fixed(1);
    overflowing.flex_shrink = 0;
    let mut clipped_root = root(vec![overflowing], 4, 2);
    clipped_root.overflow = LayoutOverflow::Clip;
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 10, rows: 2 }, clipped_root))
        .expect("clip contract should solve");
    assert_eq!(placement(&result, 2).rect.width, 6);
    assert_eq!(
        placement(&result, 2).clipped_rect,
        Some(sytui_engine::LayoutRect { x: 0, y: 0, width: 4, height: 1 })
    );

    let mut scrolled = LayoutNode::new(2);
    scrolled.width = LayoutLength::fixed(6);
    scrolled.height = LayoutLength::fixed(1);
    scrolled.flex_shrink = 0;
    let mut scroll_root = root(vec![scrolled], 4, 2);
    scroll_root.overflow = LayoutOverflow::Clip;
    scroll_root.scroll = LayoutScroll { columns: 2, rows: 0 };
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 10, rows: 2 }, scroll_root))
        .expect("scroll contract should solve");
    assert_eq!(placement(&result, 2).rect.x, -2);
    assert_eq!(
        placement(&result, 2).clipped_rect,
        Some(sytui_engine::LayoutRect { x: 0, y: 0, width: 4, height: 1 })
    );
}

fn sticky(id: u64, top: LayoutInset, bottom: LayoutInset) -> LayoutNode {
    let mut node = LayoutNode::new(id);
    node.position = LayoutPosition::Sticky;
    node.width = LayoutLength::fixed(6);
    node.height = LayoutLength::fixed(1);
    node.flex_shrink = 0;
    node.inset = LayoutPositionInsets { top, bottom, ..LayoutPositionInsets::default() };
    node
}

fn solve_scrolled(mut port: LayoutNode, rows: u32) -> sytui_engine::LayoutResult {
    port.overflow = LayoutOverflow::Scroll;
    port.scroll = LayoutScroll { columns: 0, rows };
    LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 6, rows: 4 }, port))
        .unwrap_or_else(|_| unreachable!("sticky scene should solve"))
}

#[test]
fn sticky_box_pins_to_the_scrollport_top_while_siblings_scroll() {
    let scene = || {
        let mut rows: Vec<LayoutNode> = (3..9).map(row).collect();
        rows.insert(0, sticky(2, LayoutInset::Fixed(0), LayoutInset::Unset));
        column(1, rows, 4)
    };
    let resting = solve_scrolled(scene(), 0);
    assert_eq!(placement(&resting, 2).rect.y, 0);
    let scrolled = solve_scrolled(scene(), 3);
    assert_eq!(placement(&scrolled, 2).rect.y, 0, "the header stays at the port top");
    assert_eq!(placement(&scrolled, 3).rect.y, -2, "siblings scroll away under it");
    let inset = {
        let mut rows: Vec<LayoutNode> = (3..9).map(row).collect();
        rows.insert(0, sticky(2, LayoutInset::Fixed(1), LayoutInset::Unset));
        solve_scrolled(column(1, rows, 4), 3)
    };
    assert_eq!(placement(&inset, 2).rect.y, 1, "the top inset offsets the pinned box");
}

#[test]
fn sticky_box_leaves_with_its_containing_block_and_pins_to_the_bottom_edge() {
    let mut wrapper = column(10, vec![sticky(2, LayoutInset::Fixed(0), LayoutInset::Unset)], 3);
    wrapper.children.extend([row(3), row(4)].map(std::rc::Rc::new));
    let scrolled = solve_scrolled(
        column(1, vec![wrapper, column(11, vec![row(5), row(6), row(7), row(8), row(9)], 5)], 4),
        4,
    );
    assert_eq!(placement(&scrolled, 10).rect.y, -4);
    assert_eq!(placement(&scrolled, 2).rect.y, -2, "the box stops at its containing block end");

    let mut below = vec![row(3), row(4), row(5), row(6), row(7)];
    below.push(sticky(2, LayoutInset::Unset, LayoutInset::Fixed(0)));
    let resting = solve_scrolled(column(1, below, 4), 0);
    assert_eq!(placement(&resting, 2).rect.y, 3, "a bottom inset pulls an offscreen box in");
}

#[test]
fn a_sticky_box_keeps_to_no_scrollport_that_does_not_scroll_it() {
    let scene = |position: LayoutPosition, rows: u32| {
        let mut card =
            column(10, vec![row(3), sticky(2, LayoutInset::Unset, LayoutInset::Fixed(0))], 2);
        card.position = position;
        card.inset.top = LayoutInset::Fixed(0);
        let mut port = column(1, vec![row(4), row(5), card], 1);
        port.overflow = LayoutOverflow::Scroll;
        port.scroll.rows = rows;
        let mut page = column(20, vec![port], 4);
        page.position = LayoutPosition::Relative;
        LayoutAdapter::new()
            .solve(&LayoutRequest::new(LayoutViewport { columns: 6, rows: 4 }, page))
            .expect("sticky scene should solve")
    };
    for position in [LayoutPosition::Absolute, LayoutPosition::Fixed] {
        for rows in [0, 1] {
            let solved = scene(position, rows);
            assert_eq!(placement(&solved, 10).rect.y, 0);
            assert_eq!(placement(&solved, 2).rect.y, 1, "{position:?} scrolled by {rows}");
        }
    }
}

#[test]
fn a_fixed_box_without_insets_stays_with_the_absolute_box_that_holds_it() {
    let scene = |rows: u32| {
        let mut pinned = row(2);
        pinned.position = LayoutPosition::Fixed;
        let mut card = column(10, vec![row(3), pinned], 2);
        // In a flex container it would stand where it is the only item.
        card.display = LayoutDisplay::Block;
        card.position = LayoutPosition::Absolute;
        card.inset.top = LayoutInset::Fixed(1);
        let mut port = column(1, vec![row(4), row(5), row(6), card], 2);
        port.overflow = LayoutOverflow::Scroll;
        port.scroll.rows = rows;
        let mut page = column(20, vec![port], 4);
        page.position = LayoutPosition::Relative;
        LayoutAdapter::new()
            .solve(&LayoutRequest::new(LayoutViewport { columns: 6, rows: 4 }, page))
            .expect("scene should solve")
    };
    for rows in [0, 1] {
        let solved = scene(rows);
        assert_eq!(placement(&solved, 10).rect.y, 1, "scrolled by {rows}");
        assert_eq!(placement(&solved, 2).rect.y, 2, "scrolled by {rows}");
    }
}

#[test]
fn hidden_overflow_clips_without_reserving_or_exposing_content() {
    let mut child = LayoutNode::new(2);
    child.width = LayoutLength::fixed(6);
    child.height = LayoutLength::fixed(4);
    child.flex_shrink = 0;

    let mut root = root(vec![child], 4, 2);
    root.overflow = LayoutOverflow::Hidden;
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 4, rows: 2 }, root))
        .expect("hidden overflow should solve");

    assert_eq!(placement(&result, 1).content_rect, LayoutRect { x: 0, y: 0, width: 4, height: 2 });
    assert_eq!(
        placement(&result, 2).clipped_rect,
        Some(LayoutRect { x: 0, y: 0, width: 4, height: 2 })
    );
    assert_eq!(placement(&result, 1).scroll_extent, LayoutSize { width: 6, height: 4 });
}

fn padded_port(id_child: LayoutNode, axis: LayoutAxis) -> LayoutNode {
    let mut port = LayoutNode::new(1);
    port.direction = axis;
    port.width = LayoutLength::fixed(20);
    port.height = LayoutLength::fixed(8);
    port.padding = LayoutInsets { top: 2, right: 6, bottom: 2, left: 6 };
    port.set_children(vec![id_child]);
    port
}

fn solve_port(port: LayoutNode) -> sytui_engine::LayoutResult {
    LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 20, rows: 20 }, port))
        .unwrap_or_else(|_| unreachable!("padded overflow port should solve"))
}

#[test]
fn overflow_clips_at_the_padding_box_so_negative_margins_bleed_into_padding() {
    for overflow in [LayoutOverflow::Hidden, LayoutOverflow::Clip, LayoutOverflow::Scroll] {
        // `-mx-[4ch] px-[4ch]` row inside `px-[6ch] overflow-*`: starts at col 2, not col 6.
        let mut highlight = LayoutNode::new(2);
        highlight.margin.left = -4;
        highlight.margin.right = -4;
        highlight.padding = LayoutInsets { left: 4, right: 4, ..LayoutInsets::default() };
        highlight.height = LayoutLength::fixed(1);
        let mut port = padded_port(highlight, LayoutAxis::Column);
        port.overflow_x = Some(overflow);
        let result = solve_port(port);
        assert_eq!(placement(&result, 1).content_rect.x, 6);
        assert_eq!(
            placement(&result, 2).clipped_rect,
            Some(LayoutRect { x: 2, y: 2, width: 16, height: 1 }),
            "{overflow:?}"
        );

        // Same on the vertical axis: `-my-[2rem] py-[2rem]` under `py-[2rem] overflow-y-*`.
        let mut bar = LayoutNode::new(2);
        bar.margin.top = -2;
        bar.margin.bottom = -2;
        bar.padding = LayoutInsets { top: 2, bottom: 2, ..LayoutInsets::default() };
        bar.width = LayoutLength::fixed(3);
        bar.height = LayoutLength::fixed(8);
        let mut port = padded_port(bar, LayoutAxis::Column);
        port.overflow_y = Some(overflow);
        let result = solve_port(port);
        assert_eq!(
            placement(&result, 2).clipped_rect,
            Some(LayoutRect { x: 6, y: 0, width: 3, height: 8 }),
            "{overflow:?}"
        );
    }
}

#[test]
fn padding_box_clip_hides_content_beyond_it_on_both_axes() {
    let mut wide = LayoutNode::new(2);
    wide.margin.left = -4;
    wide.width = LayoutLength::fixed(40);
    wide.height = LayoutLength::fixed(12);
    wide.flex_shrink = 0;
    let mut port = padded_port(wide, LayoutAxis::Column);
    port.overflow_x = Some(LayoutOverflow::Hidden);
    let result = solve_port(port);
    // Edges at the padding box (column 20, row 8); a hidden axis closes the open one.
    assert_eq!(
        placement(&result, 2).clipped_rect,
        Some(LayoutRect { x: 2, y: 2, width: 18, height: 6 })
    );
    // Scroll extent is still measured from the content box.
    assert_eq!(placement(&result, 1).content_rect, LayoutRect { x: 6, y: 2, width: 8, height: 4 });
}

#[test]
fn axis_overflow_clips_only_the_selected_axis() {
    let mut child = LayoutNode::new(2);
    child.width = LayoutLength::fixed(6);
    child.height = LayoutLength::fixed(6);

    let mut root = root(vec![child], 4, 4);
    root.overflow_x = Some(LayoutOverflow::Clip);
    root.overflow_y = Some(LayoutOverflow::Visible);
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 4, rows: 6 }, root))
        .expect("axis overflow should solve");

    assert_eq!(
        placement(&result, 2).clipped_rect,
        Some(LayoutRect { x: 0, y: 0, width: 4, height: 6 })
    );
}

#[test]
fn an_open_axis_beside_a_hidden_one_scrolls_too() {
    let mut child = LayoutNode::new(2);
    child.width = LayoutLength::fixed(8);
    child.height = LayoutLength::fixed(6);
    child.flex_shrink = 0;

    let mut root = root(vec![child], 4, 4);
    root.overflow = LayoutOverflow::Scroll;
    root.overflow_x = Some(LayoutOverflow::Visible);
    root.overflow_y = Some(LayoutOverflow::Hidden);
    root.scroll = LayoutScroll { columns: 99, rows: 99 };
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 4, rows: 4 }, root))
        .expect("explicit axis containment should solve");

    let root_placement = placement(&result, 1);
    // `overflow-x: visible` computes to `auto` beside `overflow-y: hidden`.
    assert_eq!(root_placement.scroll_offset, LayoutScroll { columns: 4, rows: 2 });
    assert!(root_placement.user_scroll_axes.columns && !root_placement.user_scroll_axes.rows);
    assert_eq!(placement(&result, 2).rect, LayoutRect { x: -4, y: -2, width: 8, height: 6 });
    assert_eq!(
        placement(&result, 2).clipped_rect,
        Some(LayoutRect { x: 0, y: 0, width: 4, height: 4 })
    );
}

#[test]
fn explicit_clip_axis_ignores_the_authored_scroll_offset() {
    let mut child = LayoutNode::new(2);
    child.width = LayoutLength::fixed(8);
    child.height = LayoutLength::fixed(1);

    let mut root = root(vec![child], 4, 1);
    root.overflow = LayoutOverflow::Clip;
    root.overflow_x = Some(LayoutOverflow::Clip);
    root.scroll = LayoutScroll { columns: 99, rows: 0 };
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 4, rows: 1 }, root))
        .expect("explicit clip axis should solve");

    assert!(!placement(&result, 1).scroll_axes.columns);
    assert_eq!(placement(&result, 1).scroll_offset.columns, 0);
    assert_eq!(placement(&result, 2).rect.x, 0);
}

#[test]
fn scrollbars_reserve_transposed_cell_gutters_in_the_effective_viewport() {
    let mut child = LayoutNode::new(2);
    child.width = LayoutLength::fixed(8);
    child.height = LayoutLength::fixed(6);
    child.flex_shrink = 0;

    let mut root = root(vec![child], 6, 4);
    root.overflow = LayoutOverflow::Scroll;
    root.scrollbar_width = 1;
    root.scroll = LayoutScroll { columns: 99, rows: 99 };
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 6, rows: 4 }, root))
        .expect("scrollbar reservation should solve");

    assert_eq!(placement(&result, 1).content_rect, LayoutRect { x: 0, y: 0, width: 5, height: 3 });
    assert_eq!(
        placement(&result, 2).clipped_rect,
        Some(LayoutRect { x: 0, y: 0, width: 5, height: 3 })
    );
    assert_eq!(placement(&result, 1).scroll_extent, LayoutSize { width: 8, height: 6 });
    assert_eq!(placement(&result, 1).scroll_offset, LayoutScroll { columns: 3, rows: 3 });
}

#[test]
fn nested_content_clips_intersect_without_exposing_a_hidden_surface() {
    let mut owner = LayoutNode::new(2);
    owner.width = LayoutLength::fixed(4);
    owner.height = LayoutLength::fixed(2);
    owner.padding = sytui_engine::LayoutInsets { top: 0, right: 3, bottom: 0, left: 3 };
    owner.overflow = LayoutOverflow::Clip;

    let mut child = LayoutNode::new(3);
    child.width = LayoutLength::fixed(4);
    child.height = LayoutLength::fixed(1);
    owner.push_child(child);

    let mut root = root(vec![owner], 4, 2);
    root.overflow = LayoutOverflow::Clip;
    let mut request = LayoutRequest::new(LayoutViewport { columns: 4, rows: 2 }, root);
    request.overlays.push(LayoutOverlay::rectangle(
        9,
        3,
        sytui_engine::LayoutRect { x: 3, y: 0, width: 1, height: 1 },
        1,
        true,
    ));

    let result = LayoutAdapter::new().solve(&request).expect("nested clips should solve");
    // The owner's padding box (0..4) is its clip, so the child that spills past the zero-width
    // content box into the right padding stays visible there, and the root's clip still bounds it.
    let spill = Some(LayoutRect { x: 3, y: 0, width: 1, height: 1 });
    assert_eq!(placement(&result, 3).clipped_rect, spill);
    assert_eq!(placement(&result, 9).clipped_rect, spill);
}

#[test]
fn scroll_extent_clamps_both_axes_before_translating_children() {
    let mut child = LayoutNode::new(2);
    child.width = LayoutLength::fixed(10);
    child.height = LayoutLength::fixed(5);
    child.flex_shrink = 0;

    let mut scroll_root = root(vec![child], 4, 2);
    scroll_root.overflow = LayoutOverflow::Scroll;
    scroll_root.scroll = LayoutScroll { columns: 99, rows: 99 };
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 20, rows: 10 }, scroll_root))
        .expect("bounded scroll should solve");

    let root_placement = placement(&result, 1);
    assert_eq!(root_placement.scroll_extent, LayoutSize { width: 10, height: 5 });
    assert_eq!(root_placement.scroll_offset, LayoutScroll { columns: 6, rows: 3 });
    assert_eq!(
        placement(&result, 2).rect,
        sytui_engine::LayoutRect { x: -6, y: -3, width: 10, height: 5 }
    );
    assert_eq!(
        placement(&result, 2).clipped_rect,
        Some(sytui_engine::LayoutRect { x: 0, y: 0, width: 4, height: 2 })
    );
}

#[test]
fn scroll_extent_includes_reverse_leading_overflow() {
    let mut child = LayoutNode::new(2);
    child.width = LayoutLength::fixed(8);
    child.height = LayoutLength::fixed(1);
    child.flex_shrink = 0;

    let mut scroll_root = root(vec![child], 5, 1);
    scroll_root.reverse = true;
    scroll_root.overflow = LayoutOverflow::Scroll;
    scroll_root.scroll = LayoutScroll { columns: 99, rows: 0 };
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 20, rows: 1 }, scroll_root))
        .expect("reverse leading overflow should solve");

    let root_placement = placement(&result, 1);
    assert_eq!(root_placement.scroll_extent.width, 8);
    assert_eq!(root_placement.scroll_offset.columns, 3);
}

#[test]
fn horizontal_overflow_of_a_reversed_box_is_reachable_up_to_its_main_start() {
    // A reversed box opens at its main start, the far edge, and what is justified past that edge
    // cannot be scrolled to.
    for (justify, expected_x) in
        [(LayoutJustify::Start, -4), (LayoutJustify::Center, -2), (LayoutJustify::End, 0)]
    {
        for offset in [0, 4] {
            let mut child = LayoutNode::new(2);
            child.width = LayoutLength::fixed(9);
            child.height = LayoutLength::fixed(1);
            child.flex_shrink = 0;

            let mut scroll_root = root(vec![child], 5, 1);
            scroll_root.justify = justify;
            scroll_root.reverse = true;
            scroll_root.overflow = LayoutOverflow::Scroll;
            scroll_root.scroll = LayoutScroll { columns: offset, rows: 0 };
            let result = LayoutAdapter::new()
                .solve(&LayoutRequest::new(LayoutViewport { columns: 5, rows: 1 }, scroll_root))
                .expect("horizontal leading overflow should solve");

            assert_eq!(
                placement(&result, 2).rect,
                sytui_engine::LayoutRect { x: expected_x, y: 0, width: 9, height: 1 }
            );
            assert_eq!(
                placement(&result, 2).clipped_rect,
                Some(sytui_engine::LayoutRect { x: 0, y: 0, width: 5, height: 1 })
            );
        }
    }
}

#[test]
fn vertical_overflow_of_a_reversed_box_is_reachable_up_to_its_main_start() {
    // A reversed box opens at its main start, the far edge, and what is justified past that edge
    // cannot be scrolled to.
    for (justify, expected_y) in
        [(LayoutJustify::Start, -4), (LayoutJustify::Center, -2), (LayoutJustify::End, 0)]
    {
        for offset in [0, 4] {
            let mut child = LayoutNode::new(2);
            child.width = LayoutLength::fixed(1);
            child.height = LayoutLength::fixed(9);
            child.flex_shrink = 0;

            let mut scroll_root = LayoutNode::new(1);
            scroll_root.direction = LayoutAxis::Column;
            scroll_root.width = LayoutLength::fixed(1);
            scroll_root.height = LayoutLength::fixed(5);
            scroll_root.justify = justify;
            scroll_root.reverse = true;
            scroll_root.overflow = LayoutOverflow::Scroll;
            scroll_root.scroll = LayoutScroll { columns: 0, rows: offset };
            scroll_root.set_children(vec![child]);
            let result = LayoutAdapter::new()
                .solve(&LayoutRequest::new(LayoutViewport { columns: 1, rows: 5 }, scroll_root))
                .expect("vertical leading overflow should solve");

            assert_eq!(
                placement(&result, 2).rect,
                sytui_engine::LayoutRect { x: 0, y: expected_y, width: 1, height: 9 }
            );
            assert_eq!(
                placement(&result, 2).clipped_rect,
                Some(sytui_engine::LayoutRect { x: 0, y: 0, width: 1, height: 5 })
            );
        }
    }
}

#[test]
fn scroll_range_uses_quantized_fractional_edges() {
    let mut child = LayoutNode::new(2);
    child.width = LayoutLength::percent(11_200);
    child.height = LayoutLength::fixed(1);
    child.flex_shrink = 0;

    let mut scroll_root = root(vec![child], 5, 1);
    scroll_root.overflow = LayoutOverflow::Scroll;
    scroll_root.scroll = LayoutScroll { columns: 99, rows: 0 };
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 20, rows: 1 }, scroll_root))
        .expect("fractional overflow should solve");

    let root_placement = placement(&result, 1);
    assert_eq!(root_placement.scroll_extent.width, 6);
    assert_eq!(root_placement.scroll_offset.columns, 1);
}

#[test]
fn conditions_and_owner_clipped_overlays_preserve_source_order() {
    let mut request =
        LayoutRequest::new(LayoutViewport { columns: 5, rows: 3 }, root(Vec::new(), 5, 3));
    request.conditions = vec![
        LayoutCondition {
            name: String::from("compact"),
            min_columns: None,
            max_columns: Some(5),
            min_rows: None,
            max_rows: None,
        },
        LayoutCondition {
            name: String::from("wide"),
            min_columns: Some(6),
            max_columns: None,
            min_rows: None,
            max_rows: None,
        },
    ];
    request.overlays.push(LayoutOverlay::rectangle(
        9,
        1,
        sytui_engine::LayoutRect { x: -2, y: 1, width: 4, height: 2 },
        3,
        true,
    ));
    let result = LayoutAdapter::new().solve(&request).expect("overlay contract should solve");
    assert_eq!(result.active_conditions, vec![String::from("compact")]);
    let overlay = placement(&result, 9);
    assert_eq!(overlay.source_order, 1);
    assert!(overlay.is_overlay);
    assert_eq!(overlay.z_index, 3);
    assert_eq!(
        overlay.clipped_rect,
        Some(sytui_engine::LayoutRect { x: 0, y: 1, width: 2, height: 2 })
    );
}

#[test]
fn malformed_and_over_limit_requests_fail_before_layout() {
    let mut duplicate = root(Vec::new(), 4, 1);
    duplicate.push_child(LayoutNode::new(1));
    let duplicate_error = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 4, rows: 1 }, duplicate))
        .expect_err("duplicate IDs must be rejected");
    assert_eq!(duplicate_error.kind(), LayoutErrorKind::InvalidInput);

    let limits = LayoutLimits::new(1, 1, 20).expect("test limits are bounded");
    let mut over_limit = LayoutNode::new(1);
    over_limit.push_child(LayoutNode::new(2));
    let limit_error = LayoutAdapter::with_limits(limits)
        .solve(&LayoutRequest::new(LayoutViewport { columns: 20, rows: 1 }, over_limit))
        .expect_err("node budget must be enforced before allocation");
    assert_eq!(limit_error.kind(), LayoutErrorKind::LimitExceeded);

    let mut inverted = LayoutNode::new(1);
    inverted.min_width = Some(2);
    inverted.max_width = Some(1);
    let bounds_error = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 4, rows: 1 }, inverted))
        .expect_err("inverted constraints must be rejected");
    assert_eq!(bounds_error.kind(), LayoutErrorKind::InvalidInput);

    let mut overlay_request =
        LayoutRequest::new(LayoutViewport { columns: 4, rows: 1 }, LayoutNode::new(1));
    overlay_request.overlays.push(LayoutOverlay::rectangle(
        1,
        1,
        sytui_engine::LayoutRect { x: 0, y: 0, width: 1, height: 1 },
        0,
        true,
    ));
    let overlay_error = LayoutAdapter::new()
        .solve(&overlay_request)
        .expect_err("overlay IDs must not collide with nodes");
    assert_eq!(overlay_error.kind(), LayoutErrorKind::InvalidInput);

    let mut oversized_scroll = LayoutNode::new(1);
    oversized_scroll.scroll = LayoutScroll { columns: u32::MAX, rows: 0 };
    let scroll_error = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 4, rows: 1 }, oversized_scroll))
        .expect_err("scroll offsets outside the admitted dimension bound must fail");
    assert_eq!(scroll_error.kind(), LayoutErrorKind::LimitExceeded);
}

#[test]
fn public_default_adapter_rejects_nodes_above_retained_capacity() {
    let node_count = sytui_engine::MAX_LAYOUT_NODES as u64 + 1;
    let mut root = root(Vec::new(), 1, 1);
    root.set_children((2_u64..=node_count).map(LayoutNode::new));
    let error = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 1, rows: 1 }, root))
        .expect_err("the public adapter must reserve no synthetic-root slot");
    assert_eq!(error.kind(), LayoutErrorKind::LimitExceeded);
}

#[test]
fn standalone_layout_maximum_identity_is_not_reserved() {
    let mut request =
        LayoutRequest::new(LayoutViewport { columns: 4, rows: 1 }, LayoutNode::new(u64::MAX));
    request.overlays.push(LayoutOverlay::rectangle(
        9,
        u64::MAX,
        sytui_engine::LayoutRect { x: 0, y: 0, width: 1, height: 1 },
        0,
        true,
    ));

    let result = LayoutAdapter::new()
        .solve(&request)
        .expect("the public adapter must preserve standalone node identities");
    assert_eq!(placement(&result, u64::MAX).id, u64::MAX);
    assert_eq!(placement(&result, 9).owner_id, Some(u64::MAX));
}

#[test]
fn placements_retain_generation_witnesses_and_hash_deterministically() {
    let mut root = LayoutNode::new(1);
    root.generation = 9;
    root.width = LayoutLength::fixed(8);
    root.height = LayoutLength::fixed(2);
    let mut child = LayoutNode::new(2);
    child.generation = 7;
    child.width = LayoutLength::fixed(4);
    child.height = LayoutLength::fixed(1);
    root.push_child(child);
    let request = LayoutRequest::new(LayoutViewport { columns: 8, rows: 2 }, root);

    let first = LayoutAdapter::new().solve(&request).expect("generation geometry should solve");
    let second = LayoutAdapter::new().solve(&request).expect("same geometry should solve");

    assert_eq!(first.geometry_hash(), second.geometry_hash());
    assert_eq!(placement(&first, 1).generation, 9);
    assert_eq!(placement(&first, 2).generation, 7);
}

/// A row of `count` equal flex boxes, each padded by one cell around a flex label.
fn padded_flex_row(count: u64, columns: u32, gap: u32) -> LayoutRequest {
    let mut row = root(Vec::new(), columns, 3);
    row.gap = gap;
    for index in 0..count {
        let mut label = LayoutNode::new(100 + index);
        label.width = LayoutLength::flex(1, 0);
        label.height = LayoutLength::fixed(1);
        let mut shell = LayoutNode::new(10 + index);
        shell.direction = LayoutAxis::Row;
        shell.width = LayoutLength::flex(1, 0);
        shell.height = LayoutLength::fixed(3);
        shell.padding = LayoutInsets { top: 1, right: 1, bottom: 1, left: 1 };
        shell.push_child(label);
        row.push_child(shell);
    }
    LayoutRequest::new(LayoutViewport { columns, rows: 3 }, row)
}

fn assert_padding_and_gaps_survive(count: u64, columns: u32, gap: u32) {
    let result = LayoutAdapter::new()
        .solve(&padded_flex_row(count, columns, gap))
        .unwrap_or_else(|_| unreachable!("padded flex row should solve"));
    let mut previous_end = None;
    let mut total = 0;
    for index in 0..count {
        let shell = placement(&result, 10 + index).rect;
        let label = placement(&result, 100 + index).rect;
        let context = format!("{count} children, {columns} columns, gap {gap}, child {index}");
        assert_eq!(label.x, shell.x + 1, "left inset collapsed: {context}");
        assert_eq!(
            label.x + i32::try_from(label.width).unwrap_or_else(|_| unreachable!("width fits")),
            shell.x + i32::try_from(shell.width).unwrap_or_else(|_| unreachable!("width fits")) - 1,
            "right inset collapsed: {context}"
        );
        if let Some(end) = previous_end {
            assert_eq!(
                shell.x,
                end + i32::try_from(gap).unwrap_or_else(|_| unreachable!("gap fits")),
                "gap changed: {context}"
            );
        }
        previous_end = Some(
            shell.x + i32::try_from(shell.width).unwrap_or_else(|_| unreachable!("width fits")),
        );
        total += shell.width;
    }
    let gaps = gap * u32::try_from(count - 1).unwrap_or_else(|_| unreachable!("count fits"));
    assert_eq!(total + gaps, columns, "cells lost or gained: {count} at {columns} gap {gap}");
}

#[test]
fn fractional_flex_children_keep_padding_and_gaps_at_half_cell_boundaries() {
    // 94 columns, gap 1, four children: each is 22.75 wide, the third starts at x = 47.5 and its
    // padded label at 48.5, which ties-to-even rounding collapsed onto the same cell.
    assert_padding_and_gaps_survive(4, 94, 1);
    let result = LayoutAdapter::new()
        .solve(&padded_flex_row(4, 94, 1))
        .expect("gallery-shaped row should solve");
    assert_eq!(placement(&result, 12).rect.x, 48);
    assert_eq!(placement(&result, 102).rect.x, 49);
}

#[test]
fn fractional_flex_children_preserve_insets_for_every_indivisible_split() {
    for count in 2..=9 {
        for columns in (u32::saturating_from(count) * 4)..=(u32::saturating_from(count) * 4 + 40) {
            for gap in 0..=2 {
                assert_padding_and_gaps_survive(count, columns, gap);
            }
        }
    }
}

#[test]
fn percentage_max_width_resolves_against_the_containing_block() {
    for (points, expected) in [(10_000_u32, 40_u32), (5_000, 20)] {
        let mut child = LayoutNode::new(2);
        child.width = LayoutLength::fixed(60);
        child.height = LayoutLength::fixed(1);
        child.percent_bounds.max_width = Some(points);
        let mut parent = LayoutNode::new(1);
        parent.direction = LayoutAxis::Column;
        parent.width = LayoutLength::fixed(40);
        parent.height = LayoutLength::fixed(4);
        parent.set_children(vec![child]);
        let result = LayoutAdapter::new()
            .solve(&LayoutRequest::new(LayoutViewport { columns: 40, rows: 4 }, parent))
            .expect("percentage bound solves");
        assert_eq!(placement(&result, 2).rect.width, expected, "{points} basis points");
    }
}

#[test]
fn overlay_root_align_center_centres_children_across_the_main_axis() {
    let mut content = LayoutNode::new(3);
    content.width = LayoutLength::fixed(10);
    content.height = LayoutLength::fixed(2);
    let mut overlay = LayoutNode::new(2);
    overlay.overlay = true;
    overlay.direction = LayoutAxis::Column;
    overlay.align = LayoutAlign::Center;
    overlay.width = LayoutLength::fixed(30);
    overlay.height = LayoutLength::fixed(4);
    overlay.set_children(vec![content]);
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(
            LayoutViewport { columns: 40, rows: 12 },
            root(vec![overlay], 40, 12),
        ))
        .expect("overlay solves");
    let overlay = placement(&result, 2).rect;
    assert_eq!(placement(&result, 3).rect.x, overlay.x + 10);
}
