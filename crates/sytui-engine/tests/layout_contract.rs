#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod layout_common;
use layout_common::*;

use sytui_engine::{
    LayoutAdapter, LayoutAlign, LayoutAxis, LayoutInset, LayoutJustify, LayoutLength, LayoutNode,
    LayoutOverflow, LayoutPosition, LayoutPositionInsets, LayoutRequest, LayoutScroll, LayoutSize,
    LayoutViewport,
};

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
