#![expect(
    clippy::expect_used,
    reason = "Compatibility fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    Engine, FocusDirection, FocusGeometry, FocusQuery, FocusTarget, HitRegion, HitTestIndex,
    InteractionRect, LayoutAdapter, LayoutAlign, LayoutAxis, LayoutInsets, LayoutLength,
    LayoutNode, LayoutOverflow, LayoutOverlay, LayoutRect, LayoutRequest, LayoutViewport,
    PointerEvents, VisualLayer,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch, PropertyValue,
    TransactionId,
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct PlacementRecord {
    id: u64,
    owner_id: Option<u64>,
    rect: LayoutRect,
    content_rect: LayoutRect,
    clipped_rect: Option<LayoutRect>,
    visible: bool,
    is_overlay: bool,
    z_index: i32,
}

fn placement_records(request: &LayoutRequest) -> Vec<PlacementRecord> {
    let result = LayoutAdapter::new().solve(request).expect("compatibility fixture should solve");
    result
        .placements
        .iter()
        .map(|placement| PlacementRecord {
            id: placement.id,
            owner_id: placement.owner_id,
            rect: placement.rect,
            content_rect: placement.content_rect,
            clipped_rect: placement.clipped_rect,
            visible: placement.visible,
            is_overlay: placement.is_overlay,
            z_index: placement.z_index,
        })
        .collect()
}

fn placement(request: &LayoutRequest, id: u64) -> sytui_engine::LayoutPlacement {
    LayoutAdapter::new()
        .solve(request)
        .expect("compatibility fixture should solve")
        .placements
        .into_iter()
        .find(|placement| placement.id == id)
        .expect("compatibility fixture placement should exist")
}

fn flow_fixture() -> LayoutRequest {
    let mut first = LayoutNode::new(2);
    first.width = LayoutLength::fixed(4);
    first.height = LayoutLength::fixed(1);
    first.margin.left = 1;
    first.margin.right = 1;

    let mut second = LayoutNode::new(3);
    second.width = LayoutLength::percent(2_500);
    second.height = LayoutLength::fixed(2);

    let mut third = LayoutNode::new(4);
    third.width = LayoutLength::auto();
    third.height = LayoutLength::auto();
    third.intrinsic = Some(sytui_engine::LayoutSize { width: 3, height: 2 });

    let mut root = LayoutNode::new(1);
    root.direction = LayoutAxis::Row;
    root.width = LayoutLength::fixed(20);
    root.height = LayoutLength::fixed(4);
    root.padding = LayoutInsets { top: 1, right: 1, bottom: 1, left: 1 };
    root.gap = 1;
    root.align = LayoutAlign::Start;
    root.children = vec![first, second, third];

    LayoutRequest::new(LayoutViewport { columns: 20, rows: 4 }, root)
}

fn flex_fixture() -> LayoutRequest {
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

    let mut root = LayoutNode::new(1);
    root.direction = LayoutAxis::Row;
    root.width = LayoutLength::fixed(12);
    root.height = LayoutLength::fixed(1);
    root.gap = 1;
    root.children = vec![bounded, remaining];

    LayoutRequest::new(LayoutViewport { columns: 12, rows: 1 }, root)
}

fn overflow_fixture() -> LayoutRequest {
    let mut overflowing = LayoutNode::new(2);
    overflowing.width = LayoutLength::fixed(6);
    overflowing.height = LayoutLength::fixed(1);
    overflowing.intrinsic = Some(sytui_engine::LayoutSize { width: 6, height: 1 });

    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(4);
    root.height = LayoutLength::fixed(2);
    root.overflow = LayoutOverflow::Clip;
    root.scroll = sytui_engine::LayoutScroll { columns: 2, rows: 0 };
    root.children = vec![overflowing];

    LayoutRequest::new(LayoutViewport { columns: 10, rows: 2 }, root)
}

fn overlay_fixture() -> LayoutRequest {
    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(5);
    root.height = LayoutLength::fixed(3);
    root.overflow = LayoutOverflow::Clip;

    let mut request = LayoutRequest::new(LayoutViewport { columns: 5, rows: 3 }, root);
    request.overlays.push(LayoutOverlay {
        id: 90,
        owner_id: 1,
        x: -2,
        y: 1,
        width: 4,
        height: 2,
        z_index: 3,
        clip_to_owner: true,
    });
    request
}

#[test]
fn current_layout_corpus_is_explicit_and_stable_across_two_solves() {
    let cases = [flow_fixture(), flex_fixture(), overflow_fixture(), overlay_fixture()];

    for request in cases {
        let first = placement_records(&request);
        let second = placement_records(&request);
        assert_eq!(first, second, "layout corpus must be deterministic");
    }

    assert_eq!(
        placement_records(&flow_fixture()),
        vec![
            PlacementRecord {
                id: 1,
                owner_id: None,
                rect: LayoutRect { x: 0, y: 0, width: 20, height: 4 },
                content_rect: LayoutRect { x: 1, y: 1, width: 18, height: 2 },
                clipped_rect: Some(LayoutRect { x: 0, y: 0, width: 20, height: 4 }),
                visible: true,
                is_overlay: false,
                z_index: 0,
            },
            PlacementRecord {
                id: 2,
                owner_id: Some(1),
                rect: LayoutRect { x: 2, y: 1, width: 4, height: 1 },
                content_rect: LayoutRect { x: 2, y: 1, width: 4, height: 1 },
                clipped_rect: Some(LayoutRect { x: 2, y: 1, width: 4, height: 1 }),
                visible: true,
                is_overlay: false,
                z_index: 0,
            },
            PlacementRecord {
                id: 3,
                owner_id: Some(1),
                rect: LayoutRect { x: 8, y: 1, width: 4, height: 2 },
                content_rect: LayoutRect { x: 8, y: 1, width: 4, height: 2 },
                clipped_rect: Some(LayoutRect { x: 8, y: 1, width: 4, height: 2 }),
                visible: true,
                is_overlay: false,
                z_index: 0,
            },
            PlacementRecord {
                id: 4,
                owner_id: Some(1),
                rect: LayoutRect { x: 14, y: 1, width: 2, height: 2 },
                content_rect: LayoutRect { x: 14, y: 1, width: 2, height: 2 },
                clipped_rect: Some(LayoutRect { x: 14, y: 1, width: 2, height: 2 }),
                visible: true,
                is_overlay: false,
                z_index: 0,
            },
        ]
    );

    assert_eq!(placement(&flex_fixture(), 2).rect.width, 3);
    assert_eq!(placement(&flex_fixture(), 3).rect, LayoutRect { x: 7, y: 0, width: 4, height: 1 });

    assert_eq!(
        placement(&overflow_fixture(), 2),
        sytui_engine::LayoutPlacement {
            id: 2,
            generation: 1,
            owner_id: Some(1),
            rect: LayoutRect { x: -2, y: 0, width: 6, height: 1 },
            content_rect: LayoutRect { x: -2, y: 0, width: 6, height: 1 },
            clipped_rect: Some(LayoutRect { x: 0, y: 0, width: 4, height: 1 }),
            scroll_extent: sytui_engine::LayoutSize { width: 6, height: 1 },
            scroll_offset: sytui_engine::LayoutScroll { columns: 0, rows: 0 },
            visible: true,
            is_overlay: false,
            z_index: 0,
            source_order: 1,
        }
    );

    assert_eq!(
        placement(&overlay_fixture(), 90),
        sytui_engine::LayoutPlacement {
            id: 90,
            generation: 1,
            owner_id: Some(1),
            rect: LayoutRect { x: -2, y: 1, width: 4, height: 2 },
            content_rect: LayoutRect { x: -2, y: 1, width: 4, height: 2 },
            clipped_rect: Some(LayoutRect { x: 0, y: 1, width: 2, height: 2 }),
            scroll_extent: sytui_engine::LayoutSize { width: 4, height: 2 },
            scroll_offset: sytui_engine::LayoutScroll { columns: 0, rows: 0 },
            visible: true,
            is_overlay: true,
            z_index: 3,
            source_order: 1,
        }
    );
}

#[test]
fn current_focus_and_hit_corpus_preserves_semantic_geometry() {
    let request = flow_fixture();
    let result = LayoutAdapter::new().solve(&request).expect("focus corpus should solve");
    let placements = result.placements;
    let targets = [FocusTarget::new(2), FocusTarget::new(3), FocusTarget::new(4)];
    let query = FocusQuery::new(&placements, &targets, 2, FocusDirection::Right);
    let candidates = FocusGeometry::candidates(&query).expect("focus corpus should resolve");
    assert_eq!(candidates.iter().map(|candidate| candidate.id).collect::<Vec<_>>(), vec![3, 4]);
    assert_eq!(candidates[0].visible_rect, LayoutRect { x: 8, y: 1, width: 4, height: 2 });
    assert_eq!(candidates[1].source_order, 3);

    let mut index = HitTestIndex::new();
    let mut first = HitRegion::new(handle(2), handle(1), InteractionRect::new(2, 1, 4, 1));
    first.paint_order = 1;
    let mut second = HitRegion::new(handle(3), handle(1), InteractionRect::new(8, 1, 4, 2));
    second.paint_order = 2;
    let mut overlay = HitRegion::new(handle(90), handle(1), InteractionRect::new(-2, 1, 4, 2));
    overlay.clip_rect = Some(InteractionRect::new(0, 1, 2, 2));
    overlay.layer = VisualLayer::Modal;
    overlay.paint_order = 3;
    overlay.pointer_events = PointerEvents::Auto;

    index.replace(&[first, second, overlay]).expect("hit corpus should admit");
    let hit = index
        .hit_test(1, 1)
        .expect("hit corpus should query")
        .expect("modal overlay should win overlap");
    assert_eq!(hit.target(), handle(90));
    assert_eq!(hit.owner(), handle(1));
    assert_eq!(hit.visible_rect(), InteractionRect::new(0, 1, 2, 2));
    assert!(index.hit_test(6, 1).expect("hit corpus miss should query").is_none());
}

fn handle(node: u64) -> sytui_protocol::HostHandle {
    sytui_protocol::HostHandle::new(
        sytui_protocol::SessionId::new(1).expect("session"),
        sytui_protocol::NodeId::new(node).expect("node"),
        sytui_protocol::NodeGeneration::new(1).expect("generation"),
    )
}

#[test]
fn current_retained_style_and_text_corpus_lowers_to_native_geometry() {
    let root = handle(1);
    let text = handle(2);
    let bounded = |value: &str| {
        BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES).expect("bounded text")
    };
    let style = |handle: HostHandle, name: &str, value: PropertyValue| Mutation::SetStyle {
        handle,
        name: bounded(name),
        value,
    };
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: text, parent: root, text: bounded("A😀\nB") },
            style(root, "direction", PropertyValue::Text(bounded("row"))),
            style(root, "width", PropertyValue::Integer(12)),
            style(root, "height", PropertyValue::Integer(3)),
            style(root, "padding", PropertyValue::Integer(1)),
            style(root, "gap", PropertyValue::Integer(1)),
            style(root, "overflow", PropertyValue::Text(bounded("clip"))),
            style(text, "width", PropertyValue::Text(bounded("percent:5000"))),
            style(text, "height", PropertyValue::Text(bounded("auto"))),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("compatibility mutation batch");

    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("compatibility styles should apply");
    let request = engine
        .layout_request(LayoutViewport { columns: 12, rows: 3 })
        .expect("retained styles should lower");
    let retained_root = &request.root.children[0];
    assert_eq!(retained_root.direction, LayoutAxis::Row);
    assert_eq!(retained_root.width, LayoutLength::fixed(12));
    assert_eq!(retained_root.height, LayoutLength::fixed(3));
    assert_eq!(retained_root.padding, LayoutInsets { top: 1, right: 1, bottom: 1, left: 1 });
    assert_eq!(retained_root.gap, 1);
    assert_eq!(retained_root.overflow, LayoutOverflow::Clip);
    assert_eq!(retained_root.children[0].width, LayoutLength::percent(5_000));
    assert_eq!(
        retained_root.children[0].intrinsic,
        Some(sytui_engine::LayoutSize { width: 3, height: 2 })
    );

    let first = engine.layout(LayoutViewport { columns: 12, rows: 3 }).expect("native layout");
    let second = engine.layout(LayoutViewport { columns: 12, rows: 3 }).expect("native layout");
    assert_eq!(first, second, "retained layout corpus must be deterministic");
    assert_eq!(first.geometry_hash(), second.geometry_hash());
    assert_eq!(
        first.placements.iter().find(|placement| placement.id == 2).expect("text placement").rect,
        LayoutRect { x: 1, y: 1, width: 5, height: 1 }
    );
}
