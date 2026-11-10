use sytui_engine::{
    LayoutAdapter, LayoutAlign, LayoutAxis, LayoutCondition, LayoutErrorKind, LayoutInset,
    LayoutInsets, LayoutJustify, LayoutLength, LayoutLimits, LayoutNode, LayoutOverflow,
    LayoutOverlay, LayoutPosition, LayoutPositionInsets, LayoutRect, LayoutRequest, LayoutScroll,
    LayoutSize, LayoutViewport,
};

fn root(children: Vec<LayoutNode>, width: u32, height: u32) -> LayoutNode {
    root_with_width(children, width, height)
}

fn root_with_width(children: Vec<LayoutNode>, width: u32, height: u32) -> LayoutNode {
    let mut node = LayoutNode::new(1);
    node.direction = LayoutAxis::Row;
    node.width = LayoutLength::fixed(width);
    node.height = LayoutLength::fixed(height);
    node.set_children(children);
    node
}

fn placement(result: &sytui_engine::LayoutResult, id: u64) -> sytui_engine::LayoutPlacement {
    let matching = result.placements.iter().find(|placement| placement.id == id).copied();
    assert!(matching.is_some(), "contract fixture must contain the requested placement");
    matching.unwrap_or_default()
}

#[test]
fn public_positioning_types_construct_absolute_geometry() {
    let mut child = LayoutNode::new(2);
    child.position = LayoutPosition::Absolute;
    child.width = LayoutLength::fixed(3);
    child.height = LayoutLength::fixed(1);
    child.inset = LayoutPositionInsets {
        top: LayoutInset::fixed(2),
        right: LayoutInset::unset(),
        bottom: LayoutInset::auto(),
        left: LayoutInset::fixed(4),
    };
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(
            LayoutViewport { columns: 10, rows: 6 },
            root(vec![child], 10, 6),
        ))
        .expect("public positioning fixture should solve");
    assert_eq!(
        placement(&result, 2).rect,
        sytui_engine::LayoutRect { x: 4, y: 2, width: 3, height: 1 }
    );
}

#[test]
fn absolute_overflow_contributes_to_scroll_bounds_without_joining_flow() {
    for wrapped in [false, true] {
        let mut absolute = LayoutNode::new(2);
        absolute.position = LayoutPosition::Absolute;
        absolute.width = LayoutLength::fixed(4);
        absolute.height = LayoutLength::fixed(3);
        absolute.inset.left = LayoutInset::fixed(8);
        absolute.inset.top = LayoutInset::fixed(4);

        let mut root = root(vec![absolute], 5, 2);
        root.wrap = wrapped;
        root.overflow = LayoutOverflow::Scroll;
        root.scroll = LayoutScroll { columns: 99, rows: 99 };
        let result = LayoutAdapter::new()
            .solve(&LayoutRequest::new(LayoutViewport { columns: 5, rows: 2 }, root))
            .expect("absolute overflow fixture should solve");

        let root_placement = placement(&result, 1);
        assert_eq!(root_placement.scroll_extent, LayoutSize { width: 12, height: 7 });
        assert_eq!(root_placement.scroll_offset, LayoutScroll { columns: 7, rows: 5 });
        assert_eq!(
            placement(&result, 2).rect,
            sytui_engine::LayoutRect { x: 1, y: -1, width: 4, height: 3 }
        );
    }
}

#[test]
fn percent_tracks_round_half_up_edges_and_conserve_five_cells() {
    let mut left = LayoutNode::new(2);
    left.width = LayoutLength::percent(5_000);
    left.height = LayoutLength::fixed(1);
    let mut right = LayoutNode::new(3);
    right.width = LayoutLength::percent(5_000);
    right.height = LayoutLength::fixed(1);

    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(
            LayoutViewport { columns: 5, rows: 1 },
            root(vec![left, right], 5, 1),
        ))
        .expect("percent contract should solve");

    // The shared edge at 2.5 rounds up, so the cells split 3 + 2 without gaining or losing one.
    assert_eq!(placement(&result, 2).rect.width, 3);
    assert_eq!(
        placement(&result, 3).rect,
        sytui_engine::LayoutRect { x: 3, y: 0, width: 2, height: 1 }
    );
}

#[test]
fn percent_vectors_use_canonical_basis_points_and_admit_oversized_values() {
    for (basis_points, columns, expected_width) in
        [(5_000, 20, 10), (10_000, 20, 20), (1_234, 100, 12), (100_000, 20, 200)]
    {
        let mut child = LayoutNode::new(2);
        child.width = LayoutLength::percent(basis_points);
        child.height = LayoutLength::fixed(1);
        // The vector pins the resolved percentage, not flex-shrink: an
        // oversized item would otherwise shrink to the container.
        child.flex_shrink = 0;
        let result = LayoutAdapter::new()
            .solve(&LayoutRequest::new(
                LayoutViewport { columns, rows: 1 },
                root(vec![child], columns, 1),
            ))
            .expect("canonical percentage vector should solve");
        assert_eq!(placement(&result, 2).rect.width, expected_width);
    }
}

#[test]
fn flex_tracks_honor_maximum_after_margin_and_gap_budget() {
    let mut bounded = LayoutNode::new(2);
    bounded.width = LayoutLength::flex(1, 0);
    bounded.height = LayoutLength::fixed(1);
    bounded.max_width = Some(3);
    bounded.margin.left = 1;
    bounded.margin.right = 1;

    let mut remaining = LayoutNode::new(3);
    remaining.width = LayoutLength::flex(1, 0);
    remaining.height = LayoutLength::fixed(1);
    remaining.margin.left = 1;
    remaining.margin.right = 1;

    let mut root = root(vec![bounded, remaining], 12, 1);
    root.gap = 1;
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 12, rows: 1 }, root))
        .expect("flex contract should solve");

    assert_eq!(placement(&result, 2).rect.width, 3);
    assert_eq!(placement(&result, 3).rect.width, 4);
    assert_eq!(placement(&result, 3).rect.x, 7);
}

#[test]
fn reverse_tracks_mirror_source_order_without_losing_cells() {
    let mut first = LayoutNode::new(2);
    first.width = LayoutLength::percent(5_000);
    first.height = LayoutLength::fixed(1);
    let mut second = LayoutNode::new(3);
    second.width = LayoutLength::percent(5_000);
    second.height = LayoutLength::fixed(1);
    let mut root = root(vec![first, second], 5, 1);
    root.reverse = true;

    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 5, rows: 1 }, root))
        .expect("reverse contract should solve");

    assert_eq!(
        placement(&result, 2).rect,
        sytui_engine::LayoutRect { x: 3, y: 0, width: 2, height: 1 }
    );
    assert_eq!(
        placement(&result, 3).rect,
        sytui_engine::LayoutRect { x: 0, y: 0, width: 3, height: 1 }
    );
}

#[test]
fn shrink_tracks_honor_intrinsic_basis_and_minimums() {
    let mut first = LayoutNode::new(2);
    first.intrinsic = Some(LayoutSize { width: 8, height: 1 });
    first.min_width = Some(4);
    first.width = LayoutLength::flex(0, 1);
    let mut second = LayoutNode::new(3);
    second.intrinsic = Some(LayoutSize { width: 8, height: 1 });
    second.min_width = Some(4);
    second.width = LayoutLength::flex(0, 1);

    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(
            LayoutViewport { columns: 10, rows: 1 },
            root(vec![first, second], 10, 1),
        ))
        .expect("shrink contract should solve");

    assert_eq!(placement(&result, 2).rect.width, 5);
    assert_eq!(
        placement(&result, 3).rect,
        sytui_engine::LayoutRect { x: 5, y: 0, width: 5, height: 1 }
    );
}

#[test]
fn shrink_tracks_never_become_negative_when_maximums_exhaust_zero_space() {
    let mut bounded = LayoutNode::new(2);
    bounded.intrinsic = Some(LayoutSize { width: 8, height: 1 });
    bounded.width = LayoutLength::flex(0, 1);
    bounded.max_width = Some(3);

    let mut intrinsic = LayoutNode::new(3);
    intrinsic.intrinsic = Some(LayoutSize { width: 8, height: 1 });
    intrinsic.width = LayoutLength::flex(0, 1);

    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(
            LayoutViewport { columns: 20, rows: 1 },
            root_with_width(vec![bounded, intrinsic], 0, 1),
        ))
        .expect("zero-space shrink vector should solve");

    assert_eq!(placement(&result, 2).rect.width, 0);
    assert_eq!(placement(&result, 3).rect.width, 0);
}

#[test]
fn intrinsic_auto_and_cross_alignment_are_native_cell_values() {
    let mut child = LayoutNode::new(2);
    child.width = LayoutLength::auto();
    child.height = LayoutLength::auto();
    child.intrinsic = Some(LayoutSize { width: 2, height: 1 });

    let mut root = root(vec![child], 8, 3);
    root.padding = sytui_engine::LayoutInsets { top: 1, right: 1, bottom: 1, left: 1 };
    root.justify = LayoutJustify::Center;
    root.align = LayoutAlign::Center;
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 8, rows: 3 }, root))
        .expect("intrinsic contract should solve");

    assert_eq!(
        placement(&result, 2).rect,
        sytui_engine::LayoutRect { x: 3, y: 1, width: 2, height: 1 }
    );
}

#[test]
fn baseline_alignment_uses_measured_first_line_metrics() {
    let mut short = LayoutNode::new(2).with_baseline(1);
    short.width = LayoutLength::fixed(2);
    short.height = LayoutLength::fixed(2);
    let mut tall = LayoutNode::new(3).with_baseline(2);
    tall.width = LayoutLength::fixed(2);
    tall.height = LayoutLength::fixed(3);

    let mut root = root(vec![short, tall], 8, 4);
    root.align = LayoutAlign::Baseline;
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 8, rows: 4 }, root))
        .expect("baseline metrics should solve");

    assert_eq!(placement(&result, 2).rect.y, 1);
    assert_eq!(placement(&result, 3).rect.y, 0);
}

#[test]
fn baseline_align_self_forms_a_baseline_group_independently() {
    let mut short = LayoutNode::new(2).with_baseline(1);
    short.width = LayoutLength::fixed(2);
    short.height = LayoutLength::fixed(2);
    short.align_self = Some(LayoutAlign::Baseline);
    let mut tall = LayoutNode::new(3).with_baseline(2);
    tall.width = LayoutLength::fixed(2);
    tall.height = LayoutLength::fixed(3);
    tall.align_self = Some(LayoutAlign::Baseline);

    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(
            LayoutViewport { columns: 8, rows: 4 },
            root(vec![short, tall], 8, 4),
        ))
        .expect("baseline align-self metrics should solve");

    assert_eq!(placement(&result, 2).rect.y, 1);
    assert_eq!(placement(&result, 3).rect.y, 0);
}

#[test]
fn baseline_alignment_falls_back_to_cross_start_without_evidence() {
    let mut text = LayoutNode::new(2).with_baseline(1);
    text.width = LayoutLength::fixed(2);
    text.height = LayoutLength::fixed(2);
    let mut non_text = LayoutNode::new(3);
    non_text.width = LayoutLength::fixed(2);
    non_text.height = LayoutLength::fixed(3);

    let mut root = root(vec![text, non_text], 8, 4);
    root.align = LayoutAlign::Baseline;
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 8, rows: 4 }, root))
        .expect("baseline fallback should solve");

    assert_eq!(placement(&result, 2).rect.y, 0);
    assert_eq!(placement(&result, 3).rect.y, 0);
}

#[test]
fn baseline_alignment_on_a_column_uses_cross_start_fallback() {
    let mut child = LayoutNode::new(2).with_baseline(1);
    child.width = LayoutLength::fixed(2);
    child.height = LayoutLength::fixed(2);

    let mut root = LayoutNode::new(1);
    root.direction = LayoutAxis::Column;
    root.width = LayoutLength::fixed(6);
    root.height = LayoutLength::fixed(4);
    root.align = LayoutAlign::Baseline;
    root.set_children(vec![child]);
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 6, rows: 4 }, root))
        .expect("column baseline fallback should solve");

    assert_eq!(placement(&result, 2).rect.x, 0);
}

#[test]
fn baseline_intrinsic_extent_accounts_for_asymmetric_ascent_and_descent() {
    let mut first = LayoutNode::new(3).with_baseline(1);
    first.width = LayoutLength::auto();
    first.height = LayoutLength::auto();
    first.intrinsic = Some(LayoutSize { width: 2, height: 2 });
    let mut second = LayoutNode::new(4).with_baseline(2);
    second.width = LayoutLength::auto();
    second.height = LayoutLength::auto();
    second.intrinsic = Some(LayoutSize { width: 2, height: 2 });

    let mut row = LayoutNode::new(2);
    row.direction = LayoutAxis::Row;
    row.width = LayoutLength::auto();
    row.height = LayoutLength::auto();
    row.align = LayoutAlign::Baseline;
    row.set_children(vec![first, second]);

    let mut root = LayoutNode::new(1);
    root.direction = LayoutAxis::Column;
    root.width = LayoutLength::fixed(4);
    root.height = LayoutLength::fixed(8);
    root.set_children(vec![row]);
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 4, rows: 8 }, root))
        .expect("baseline intrinsic extent should solve");

    assert_eq!(placement(&result, 2).rect.height, 3);
    assert_eq!(placement(&result, 3).rect.y, 1);
    assert_eq!(placement(&result, 4).rect.y, 0);
}

#[test]
fn wrapped_baseline_lines_reserve_each_group_cross_extent() {
    let children = [(3, 1), (4, 2), (5, 1), (6, 2)]
        .into_iter()
        .map(|(id, baseline)| {
            let mut child = LayoutNode::new(id).with_baseline(baseline);
            child.width = LayoutLength::fixed(2);
            child.height = LayoutLength::auto();
            child.intrinsic = Some(LayoutSize { width: 2, height: 2 });
            child
        })
        .collect::<Vec<_>>();

    let mut wrapped = LayoutNode::new(2);
    wrapped.direction = LayoutAxis::Row;
    wrapped.width = LayoutLength::fixed(4);
    wrapped.height = LayoutLength::auto();
    wrapped.wrap = true;
    wrapped.align = LayoutAlign::Baseline;
    wrapped.set_children(children);

    let mut root = LayoutNode::new(1);
    root.direction = LayoutAxis::Column;
    root.width = LayoutLength::fixed(4);
    root.height = LayoutLength::fixed(8);
    root.set_children(vec![wrapped]);
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 4, rows: 8 }, root))
        .expect("wrapped baseline extent should solve");

    assert_eq!(placement(&result, 2).rect.height, 6);
    assert_eq!(placement(&result, 3).rect.y, 1);
    assert_eq!(placement(&result, 4).rect.y, 0);
    assert_eq!(placement(&result, 5).rect.y, 4);
    assert_eq!(placement(&result, 6).rect.y, 3);
    assert!(placement(&result, 5).rect.y >= placement(&result, 3).rect.y + 2);
}

#[test]
fn wrap_reverse_withholds_baseline_evidence_in_the_reversed_physical_axis() {
    let mut short = LayoutNode::new(2).with_baseline(1);
    short.width = LayoutLength::fixed(2);
    short.height = LayoutLength::auto();
    short.intrinsic = Some(LayoutSize { width: 2, height: 2 });
    let mut tall = LayoutNode::new(3).with_baseline(2);
    tall.width = LayoutLength::fixed(2);
    tall.height = LayoutLength::auto();
    tall.intrinsic = Some(LayoutSize { width: 2, height: 3 });

    let mut root = root(vec![short, tall], 4, 3);
    root.wrap = true;
    root.wrap_reverse = true;
    root.align = LayoutAlign::Baseline;
    root.align_content = LayoutAlign::Start;
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 4, rows: 3 }, root))
        .expect("reversed baseline fallback should solve");

    assert_eq!(placement(&result, 2).rect.y, 1);
    assert_eq!(placement(&result, 3).rect.y, 0);
}

#[test]
fn nested_center_or_end_align_self_withholds_unsafe_container_baseline() {
    let mut inner = LayoutNode::new(3).with_baseline(1);
    inner.width = LayoutLength::fixed(2);
    inner.height = LayoutLength::fixed(1);
    inner.align_self = Some(LayoutAlign::End);

    let mut nested = LayoutNode::new(2);
    nested.direction = LayoutAxis::Row;
    nested.width = LayoutLength::fixed(2);
    nested.height = LayoutLength::fixed(3);
    nested.align = LayoutAlign::Start;
    nested.set_children(vec![inner]);

    let mut sibling = LayoutNode::new(4).with_baseline(2);
    sibling.width = LayoutLength::fixed(2);
    sibling.height = LayoutLength::fixed(3);

    let mut root = root(vec![nested, sibling], 4, 3);
    root.align = LayoutAlign::Baseline;
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 4, rows: 3 }, root))
        .expect("nested baseline fallback should solve");

    assert_eq!(placement(&result, 2).rect.y, 0);
    assert_eq!(placement(&result, 4).rect.y, 0);
    assert_eq!(placement(&result, 3).rect.y, 2);
}

#[test]
fn twenty_column_viewport_is_admitted_without_float_conversion() {
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 20, rows: 1 }, LayoutNode::new(1)))
        .expect("twenty-column viewport should solve");

    assert_eq!(placement(&result, 1).rect.width, 20);
    assert_eq!(placement(&result, 1).rect.height, 1);
}

#[test]
fn overflow_clips_and_scroll_translates_child_geometry() {
    let mut overflowing = LayoutNode::new(2);
    overflowing.width = LayoutLength::fixed(6);
    overflowing.height = LayoutLength::fixed(1);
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
    node.inset = LayoutPositionInsets { top, bottom, ..LayoutPositionInsets::default() };
    node
}

fn column(id: u64, children: Vec<LayoutNode>, height: u32) -> LayoutNode {
    let mut node = LayoutNode::new(id);
    node.direction = LayoutAxis::Column;
    node.width = LayoutLength::fixed(6);
    node.height = LayoutLength::fixed(height);
    node.set_children(children);
    node
}

fn row(id: u64) -> LayoutNode {
    let mut node = LayoutNode::new(id);
    node.width = LayoutLength::fixed(6);
    node.height = LayoutLength::fixed(1);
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
    wrapper.children.extend([row(3), row(4)].map(std::sync::Arc::new));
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
fn hidden_overflow_clips_without_reserving_or_exposing_content() {
    let mut child = LayoutNode::new(2);
    child.width = LayoutLength::fixed(6);
    child.height = LayoutLength::fixed(4);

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
fn explicit_axis_policy_contains_only_scrollable_ranges() {
    let mut child = LayoutNode::new(2);
    child.width = LayoutLength::fixed(8);
    child.height = LayoutLength::fixed(6);

    let mut root = root(vec![child], 4, 4);
    root.overflow = LayoutOverflow::Scroll;
    root.overflow_x = Some(LayoutOverflow::Visible);
    root.overflow_y = Some(LayoutOverflow::Hidden);
    root.scroll = LayoutScroll { columns: 99, rows: 99 };
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 4, rows: 4 }, root))
        .expect("explicit axis containment should solve");

    let root_placement = placement(&result, 1);
    assert!(!root_placement.scroll_axes.columns);
    assert!(root_placement.scroll_axes.rows);
    assert_eq!(root_placement.scroll_offset, LayoutScroll { columns: 0, rows: 2 });
    assert_eq!(placement(&result, 2).rect, LayoutRect { x: 0, y: -2, width: 8, height: 6 });
    assert_eq!(
        placement(&result, 2).clipped_rect,
        Some(LayoutRect { x: 0, y: 0, width: 4, height: 4 })
    );
}

#[test]
fn explicit_clip_axis_does_not_reuse_legacy_scroll_compatibility() {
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
    assert_eq!(placement(&result, 3).clipped_rect, None);
    assert_eq!(placement(&result, 9).clipped_rect, None);
}

#[test]
fn scroll_extent_clamps_both_axes_before_translating_children() {
    let mut child = LayoutNode::new(2);
    child.width = LayoutLength::fixed(10);
    child.height = LayoutLength::fixed(5);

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
fn horizontal_leading_overflow_is_normalized_for_reverse_justify_modes() {
    for justify in [LayoutJustify::Start, LayoutJustify::Center, LayoutJustify::End] {
        for (offset, expected_x) in [(0, 0), (3, -3)] {
            let mut child = LayoutNode::new(2);
            child.width = LayoutLength::fixed(8);
            child.height = LayoutLength::fixed(1);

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
                sytui_engine::LayoutRect { x: expected_x, y: 0, width: 8, height: 1 }
            );
            assert_eq!(
                placement(&result, 2).clipped_rect,
                Some(sytui_engine::LayoutRect { x: 0, y: 0, width: 5, height: 1 })
            );
        }
    }
}

#[test]
fn vertical_leading_overflow_is_normalized_for_reverse_justify_modes() {
    for justify in [LayoutJustify::Start, LayoutJustify::Center, LayoutJustify::End] {
        for (offset, expected_y) in [(0, 0), (3, -3)] {
            let mut child = LayoutNode::new(2);
            child.width = LayoutLength::fixed(1);
            child.height = LayoutLength::fixed(8);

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
                sytui_engine::LayoutRect { x: 0, y: expected_y, width: 1, height: 8 }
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
fn public_contract_uses_only_sytui_layout_types() {
    let adapter = LayoutAdapter::new();
    let request = LayoutRequest::new(LayoutViewport { columns: 20, rows: 1 }, LayoutNode::new(1));
    let result = adapter.solve(&request).expect("public API contract should compile and solve");
    let _: Vec<sytui_engine::LayoutPlacement> = result.placements;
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
        for columns in (count as u32 * 4)..=(count as u32 * 4 + 40) {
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
