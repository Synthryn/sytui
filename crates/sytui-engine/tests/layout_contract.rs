use sytui_engine::{
    LayoutAdapter, LayoutAlign, LayoutAxis, LayoutErrorKind, LayoutJustify, LayoutLength,
    LayoutLimits, LayoutNode, LayoutRequest, LayoutSize, LayoutViewport,
};

fn root(children: Vec<LayoutNode>, width: u32, height: u32) -> LayoutNode {
    let mut node = LayoutNode::new(1);
    node.direction = LayoutAxis::Row;
    node.width = LayoutLength::fixed(width);
    node.height = LayoutLength::fixed(height);
    node.children = children;
    node
}

fn placement(result: &sytui_engine::LayoutResult, id: u64) -> sytui_engine::LayoutPlacement {
    let matching = result.placements.iter().find(|placement| placement.id == id).copied();
    assert!(matching.is_some(), "contract fixture must contain the requested placement");
    matching.unwrap_or_default()
}

#[test]
fn percent_tracks_use_half_to_even_edges_and_conserve_five_cells() {
    let mut left = LayoutNode::new(2);
    left.width = LayoutLength::percent(50_000);
    left.height = LayoutLength::fixed(1);
    let mut right = LayoutNode::new(3);
    right.width = LayoutLength::percent(50_000);
    right.height = LayoutLength::fixed(1);

    let result = LayoutAdapter::new()
        .solve(&LayoutRequest {
            viewport: LayoutViewport { columns: 5, rows: 1 },
            root: root(vec![left, right], 5, 1),
        })
        .expect("percent contract should solve");

    assert_eq!(placement(&result, 2).rect.width, 2);
    assert_eq!(
        placement(&result, 3).rect,
        sytui_engine::LayoutRect { x: 2, y: 0, width: 3, height: 1 }
    );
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
        .solve(&LayoutRequest { viewport: LayoutViewport { columns: 12, rows: 1 }, root })
        .expect("flex contract should solve");

    assert_eq!(placement(&result, 2).rect.width, 3);
    assert_eq!(placement(&result, 3).rect.width, 4);
    assert_eq!(placement(&result, 3).rect.x, 7);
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
        .solve(&LayoutRequest { viewport: LayoutViewport { columns: 8, rows: 3 }, root })
        .expect("intrinsic contract should solve");

    assert_eq!(
        placement(&result, 2).rect,
        sytui_engine::LayoutRect { x: 3, y: 1, width: 2, height: 1 }
    );
}

#[test]
fn twenty_column_viewport_is_admitted_without_float_conversion() {
    let result = LayoutAdapter::new()
        .solve(&LayoutRequest {
            viewport: LayoutViewport { columns: 20, rows: 1 },
            root: LayoutNode::new(1),
        })
        .expect("twenty-column viewport should solve");

    assert_eq!(placement(&result, 1).rect.width, 20);
    assert_eq!(placement(&result, 1).rect.height, 1);
}

#[test]
fn malformed_and_over_limit_requests_fail_before_layout() {
    let mut duplicate = root(Vec::new(), 4, 1);
    duplicate.children.push(LayoutNode::new(1));
    let duplicate_error = LayoutAdapter::new()
        .solve(&LayoutRequest { viewport: LayoutViewport { columns: 4, rows: 1 }, root: duplicate })
        .expect_err("duplicate IDs must be rejected");
    assert_eq!(duplicate_error.kind(), LayoutErrorKind::InvalidInput);

    let limits = LayoutLimits::new(1, 1, 20).expect("test limits are bounded");
    let mut over_limit = LayoutNode::new(1);
    over_limit.children.push(LayoutNode::new(2));
    let limit_error = LayoutAdapter::with_limits(limits)
        .solve(&LayoutRequest {
            viewport: LayoutViewport { columns: 20, rows: 1 },
            root: over_limit,
        })
        .expect_err("node budget must be enforced before allocation");
    assert_eq!(limit_error.kind(), LayoutErrorKind::LimitExceeded);
}

#[test]
fn public_contract_uses_only_sytui_layout_types() {
    let adapter = LayoutAdapter::new();
    let request = LayoutRequest {
        viewport: LayoutViewport { columns: 20, rows: 1 },
        root: LayoutNode::new(1),
    };
    let result = adapter.solve(&request).expect("public API contract should compile and solve");
    let _: Vec<sytui_engine::LayoutPlacement> = result.placements;
}
