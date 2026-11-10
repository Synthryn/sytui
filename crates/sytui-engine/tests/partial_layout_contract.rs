#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    Engine, FocusGeometry, LayoutAdapter, LayoutAxis, LayoutCache, LayoutErrorKind, LayoutLength,
    LayoutLimits, LayoutNode, LayoutOverflow, LayoutOverlay, LayoutRequest, LayoutResult,
    LayoutScroll, LayoutScrollIntent, LayoutSize, LayoutViewport,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch, NodeGeneration,
    NodeId, PropertyValue, SessionId, TransactionId,
};

fn request(first_revision: u64, scroll: u32) -> LayoutRequest {
    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(20);
    root.height = LayoutLength::fixed(2);
    root.direction = LayoutAxis::Row;
    root.gap = 1;
    root.scroll = LayoutScroll { columns: scroll, rows: 0 };

    let mut first = LayoutNode::new(2);
    first.width = LayoutLength::fixed(4);
    first.height = LayoutLength::fixed(1);
    first.content_revision = first_revision;
    // A new revision also re-measures: a layout input changes, so the request takes the
    // partial path even though the fixed size keeps the geometry.
    first.intrinsic =
        Some(LayoutSize { width: if first_revision == 0 { 4 } else { 3 }, height: 1 });

    let mut second = LayoutNode::new(3);
    second.width = LayoutLength::fixed(4);
    second.height = LayoutLength::fixed(1);
    second.intrinsic = Some(LayoutSize { width: 4, height: 1 });

    root.set_children(vec![first, second]);
    LayoutRequest::new(LayoutViewport { columns: 20, rows: 2 }, root)
}

fn with_overlay(mut request: LayoutRequest, x: i32) -> LayoutRequest {
    request.overlays.push(LayoutOverlay::rectangle(
        10,
        2,
        sytui_engine::LayoutRect { x, y: 0, width: 1, height: 1 },
        1,
        true,
    ));
    request
}

fn wide_request(children: usize, changed_child: Option<usize>) -> LayoutRequest {
    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(u32::try_from(children).expect("wide request width"));
    root.height = LayoutLength::fixed(1);
    root.direction = LayoutAxis::Row;
    root.set_children((0..children).map(|index| {
        let mut child = LayoutNode::new(u64::try_from(index + 2).expect("wide child ID"));
        child.width = LayoutLength::fixed(1);
        child.height = LayoutLength::fixed(1);
        child.content_revision = u64::from(changed_child == Some(index));
        if changed_child == Some(index) {
            // A re-measured leaf: a layout input changes while the fixed size keeps the geometry.
            child.intrinsic = Some(LayoutSize { width: 1, height: 1 });
        }
        child
    }));
    LayoutRequest::new(
        LayoutViewport { columns: u32::try_from(children).expect("wide viewport"), rows: 1 },
        root,
    )
}

fn chain_request(nodes: usize) -> LayoutRequest {
    let mut root = LayoutNode::new(1);
    for id in 2..=u64::try_from(nodes).expect("chain node count") {
        let mut parent = LayoutNode::new(id);
        parent.push_child(root);
        root = parent;
    }
    LayoutRequest::new(LayoutViewport { columns: 20, rows: 2 }, root)
}

fn measured_scroll_request(width: u32, scroll: u32, heights: &[u32]) -> LayoutRequest {
    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(width);
    root.height = LayoutLength::fixed(4);
    root.direction = LayoutAxis::Column;
    root.overflow_y = Some(LayoutOverflow::Scroll);
    root.scroll.rows = scroll;
    root.set_children(heights.iter().enumerate().map(|(index, height)| {
        let mut child = LayoutNode::new(u64::try_from(index + 2).expect("scroll child ID"));
        child.width = LayoutLength::fixed(width);
        child.intrinsic = Some(LayoutSize { width, height: *height });
        child
    }));
    LayoutRequest::new(LayoutViewport { columns: width, rows: 4 }, root)
}

fn assert_scroll_bounds(result: &LayoutResult, owner_id: u64) {
    let owner = result.placements.iter().find(|item| item.id == owner_id).expect("scroll owner");
    let maximum = owner.scroll_extent.height.saturating_sub(owner.content_rect.height);
    assert!(owner.scroll_offset.rows <= maximum);
}

fn measured_scroll_engine() -> (Engine, HostHandle, Vec<HostHandle>) {
    let root = handle(1);
    let children = (2..8).map(handle).collect::<Vec<_>>();
    let mut operations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::SetStyle {
            handle: root,
            name: text("direction"),
            value: PropertyValue::Text(text("column")),
        },
        Mutation::SetStyle { handle: root, name: text("width"), value: PropertyValue::Integer(20) },
        Mutation::SetStyle { handle: root, name: text("height"), value: PropertyValue::Integer(4) },
        Mutation::SetStyle {
            handle: root,
            name: text("overflow-y"),
            value: PropertyValue::Text(text("scroll")),
        },
        Mutation::SetProperty {
            handle: root,
            name: text("offsetRow"),
            value: PropertyValue::Integer(10),
        },
    ];
    for child in &children {
        operations.push(Mutation::CreateView { handle: *child, parent: root });
        operations.push(Mutation::SetStyle {
            handle: *child,
            name: text("height"),
            value: PropertyValue::Integer(4),
        });
    }
    let mut engine = Engine::new();
    engine.apply_batch(&batch(1, operations)).expect("initial scroll tree");
    engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("initial measured layout");
    (engine, root, children)
}

fn reflow_scroll_engine(
    engine: &mut Engine,
    root: HostHandle,
    children: &[HostHandle],
    transaction: u64,
    width: u32,
    heights: &[u32],
) -> LayoutResult {
    let mut operations = vec![Mutation::SetStyle {
        handle: root,
        name: text("width"),
        value: PropertyValue::Integer(i64::from(width)),
    }];
    for (child, height) in children.iter().zip(heights) {
        operations.push(Mutation::SetStyle {
            handle: *child,
            name: text("height"),
            value: PropertyValue::Integer(i64::from(*height)),
        });
    }
    engine.apply_batch(&batch(transaction, operations)).expect("measured content reflow");
    engine.layout(LayoutViewport { columns: width, rows: 4 }).expect("reflowed layout")
}

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES).expect("bounded text")
}

fn batch(transaction: u64, operations: Vec<Mutation>) -> MutationBatch {
    let mut operations = operations;
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("valid mutation batch")
}

#[test]
fn no_op_returns_previous_result_without_placement_work() {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let request = request(0, 0);
    adapter.solve_incremental(&request, &mut cache, &[1, 2, 3]).expect("initial solve");
    let before = cache.stats();

    let result = adapter.solve_incremental(&request, &mut cache, &[]).expect("no-op solve");
    let after = cache.stats();

    assert_eq!(result.placements.len(), 3);
    assert_eq!(after.solves, before.solves + 1);
    assert_eq!(after.no_op_solves, before.no_op_solves + 1);
    assert_eq!(after.visited_nodes, before.visited_nodes);
    assert_eq!(after.solved_nodes, before.solved_nodes);
    assert_eq!(after.validated_nodes - before.validated_nodes, result.placements.len());
}

#[test]
fn dirty_hints_are_bounded_and_rejected_atomically() {
    let limits = LayoutLimits::new(8, 8, 32).expect("small layout limits");
    let adapter = LayoutAdapter::with_limits(limits);
    let mut cache = LayoutCache::new();
    let request = request(0, 0);
    adapter.solve_incremental(&request, &mut cache, &[1, 2, 3]).expect("initial solve");
    let before = cache.stats();

    let oversized = vec![1; limits.max_nodes + 1];
    let error = adapter
        .solve_incremental(&request, &mut cache, &oversized)
        .expect_err("oversized dirty hints must fail before allocation");
    assert_eq!(error.kind(), LayoutErrorKind::LimitExceeded);
    assert_eq!(cache.stats(), before);

    let error = adapter
        .solve_incremental(&request, &mut cache, &[2, 2])
        .expect_err("duplicate dirty hints must fail deterministically");
    assert_eq!(error.kind(), LayoutErrorKind::InvalidInput);
    assert_eq!(cache.stats(), before);

    let error = adapter
        .solve_incremental(&request, &mut cache, &[99])
        .expect_err("unrelated dirty hints must fail deterministically");
    assert_eq!(error.kind(), LayoutErrorKind::InvalidInput);
    assert_eq!(cache.stats(), before);
    assert!(cache.has_result());
}

#[test]
fn scroll_intent_count_is_bounded_before_stale_intent_filtering() {
    let limits = LayoutLimits::new(1, 1, 32).expect("small layout limits");
    let adapter = LayoutAdapter::with_limits(limits);
    let request = LayoutRequest::new(LayoutViewport { columns: 1, rows: 1 }, LayoutNode::new(1));
    let mut cache = LayoutCache::new();

    let at_limit = [LayoutScrollIntent::new(2, 1)];
    let result = adapter
        .solve_incremental_with_scroll_intents(&request, &mut cache, &[], &at_limit)
        .expect("maximum stale intents are admitted");
    assert_eq!(result.placements.len(), 1);
    assert!(cache.has_result());
    let before = cache.stats();

    let over_limit = [LayoutScrollIntent::new(2, 1), LayoutScrollIntent::new(3, 1)];
    let error = adapter
        .solve_incremental_with_scroll_intents(&request, &mut cache, &[], &over_limit)
        .expect_err("oversized stale intents fail before allocation");
    assert_eq!(error.kind(), LayoutErrorKind::LimitExceeded);
    assert_eq!(error.message(), "layout scroll intent count 2 exceeds maximum 1");
    assert_eq!(cache.stats(), before);
}

#[test]
fn large_tree_no_op_accounts_for_result_copy_without_geometry_work() {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let request = wide_request(128, None);
    let initial = adapter.solve_incremental(&request, &mut cache, &[1]).expect("initial solve");
    let before = cache.stats();

    let result = adapter.solve_incremental(&request, &mut cache, &[]).expect("no-op solve");
    let after = cache.stats();

    assert_eq!(result, initial);
    assert_eq!(after.no_op_solves, before.no_op_solves + 1);
    assert_eq!(after.visited_nodes, before.visited_nodes);
    assert_eq!(after.solved_nodes, before.solved_nodes);
    assert_eq!(after.result_copy_nodes - before.result_copy_nodes, result.placements.len());
}

#[test]
fn large_tree_leaf_update_bounds_fresh_geometry_and_accounts_mapping() {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let initial = wide_request(128, None);
    adapter.solve_incremental(&initial, &mut cache, &[1]).expect("initial solve");
    let before = cache.stats();

    let changed = wide_request(128, Some(63));
    let partial =
        adapter.solve_incremental(&changed, &mut cache, &[65]).expect("leaf update solve");
    let full = adapter.solve(&changed).expect("full solve");
    let after = cache.stats();

    assert_eq!(partial, full);
    assert!(after.reused_nodes >= 127);
    assert!(after.solved_nodes - before.solved_nodes <= 2);
    assert_eq!(after.validated_nodes - before.validated_nodes, 258);
    assert_eq!(after.snapshot_nodes - before.snapshot_nodes, 129);
    assert_eq!(after.result_copy_nodes - before.result_copy_nodes, 129);
}

#[test]
fn shared_leaves_follow_a_sibling_that_changes_width() {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let initial = wide_request(64, None);
    adapter.solve_incremental(&initial, &mut cache, &[1]).expect("initial solve");

    // Every other leaf keeps its allocation but moves right: reuse must not copy stale boxes.
    let mut changed = initial.clone();
    let mut grown = (*changed.root.children[10]).clone();
    grown.width = LayoutLength::fixed(3);
    let grown_id = grown.id;
    changed.root.width = LayoutLength::fixed(66);
    changed.root.children[10] = std::sync::Arc::new(grown);
    let partial =
        adapter.solve_incremental(&changed, &mut cache, &[1, grown_id]).expect("shared leaf solve");
    assert_eq!(partial, adapter.solve(&changed).expect("full solve"));

    let mut shrunk = changed.clone();
    let mut restored = (*shrunk.root.children[10]).clone();
    restored.width = LayoutLength::fixed(1);
    shrunk.root.width = LayoutLength::fixed(64);
    shrunk.root.children[10] = std::sync::Arc::new(restored);
    let partial = adapter
        .solve_incremental(&shrunk, &mut cache, &[1, grown_id])
        .expect("restored leaf solve");
    assert_eq!(partial, adapter.solve(&shrunk).expect("full solve"));
}

#[test]
fn malformed_partial_requests_reject_atomically_before_dirty_membership() {
    let sized_limits = LayoutLimits::new(3, 8, 32).expect("sized layout limits");
    let sized_adapter = LayoutAdapter::with_limits(sized_limits);
    let mut sized_cache = LayoutCache::new();
    let sized_baseline = request(0, 0);
    sized_adapter
        .solve_incremental(&sized_baseline, &mut sized_cache, &[1, 2, 3])
        .expect("sized baseline solve");
    let sized_before = sized_cache.stats();
    let sized_error = sized_adapter
        .solve_incremental(&chain_request(4), &mut sized_cache, &[99])
        .expect_err("over-sized request tree must be rejected before dirty lookup");
    assert_eq!(sized_error.kind(), LayoutErrorKind::LimitExceeded);
    assert_eq!(sized_cache.stats(), sized_before);
    assert!(sized_cache.has_result());

    let depth_limits = LayoutLimits::new(8, 2, 32).expect("depth layout limits");
    let depth_adapter = LayoutAdapter::with_limits(depth_limits);
    let mut depth_cache = LayoutCache::new();
    depth_adapter
        .solve_incremental(&request(0, 0), &mut depth_cache, &[1, 2, 3])
        .expect("depth baseline solve");
    let depth_before = depth_cache.stats();
    let depth_error = depth_adapter
        .solve_incremental(&chain_request(3), &mut depth_cache, &[99])
        .expect_err("over-depth request tree must be rejected before dirty lookup");
    assert_eq!(depth_error.kind(), LayoutErrorKind::LimitExceeded);
    assert_eq!(depth_cache.stats(), depth_before);
    assert!(depth_cache.has_result());

    let dirty_limits = LayoutLimits::new(8, 8, 32).expect("dirty hint limits");
    let dirty_adapter = LayoutAdapter::with_limits(dirty_limits);
    let mut dirty_cache = LayoutCache::new();
    dirty_adapter
        .solve_incremental(&request(0, 0), &mut dirty_cache, &[1, 2, 3])
        .expect("dirty baseline solve");
    let dirty_before = dirty_cache.stats();
    let oversized_dirty = vec![1; dirty_limits.max_nodes + 1];
    let dirty_error = dirty_adapter
        .solve_incremental(&request(0, 0), &mut dirty_cache, &oversized_dirty)
        .expect_err("over-sized dirty hints must be rejected atomically");
    assert_eq!(dirty_error.kind(), LayoutErrorKind::LimitExceeded);
    assert_eq!(dirty_cache.stats(), dirty_before);
    assert!(dirty_cache.has_result());
}

#[test]
fn leaf_change_reuses_unaffected_sibling_and_matches_full_geometry() {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let initial = request(0, 0);
    adapter.solve_incremental(&initial, &mut cache, &[1, 2, 3]).expect("initial solve");

    let changed = request(1, 0);
    let partial =
        adapter.solve_incremental(&changed, &mut cache, &[2]).expect("partial leaf solve");
    let full = adapter.solve(&changed).expect("full leaf solve");

    assert_eq!(partial.geometry_hash(), full.geometry_hash());
    assert_eq!(partial, full);
    let stats = cache.stats();
    assert!(stats.reused_nodes >= 1);
    assert!(stats.solved_nodes <= 5);
    assert!(stats.partial_solves >= 1);
}

#[test]
fn intrinsic_and_scroll_changes_are_not_stale() {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let initial = request(0, 0);
    adapter.solve_incremental(&initial, &mut cache, &[1, 2, 3]).expect("initial solve");

    let changed_intrinsic = request(2, 0);
    let partial =
        adapter.solve_incremental(&changed_intrinsic, &mut cache, &[2]).expect("intrinsic solve");
    let full = adapter.solve(&changed_intrinsic).expect("full intrinsic solve");
    assert_eq!(partial.geometry_hash(), full.geometry_hash());
    assert_eq!(partial, full);

    let changed_scroll = request(2, 1);
    let partial =
        adapter.solve_incremental(&changed_scroll, &mut cache, &[1]).expect("scroll solve");
    let full = adapter.solve(&changed_scroll).expect("full scroll solve");
    assert_eq!(partial.geometry_hash(), full.geometry_hash());
    assert_eq!(partial, full);
}

#[test]
fn viewport_resize_forces_fresh_geometry() {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let initial = request(0, 0);
    adapter.solve_incremental(&initial, &mut cache, &[1, 2, 3]).expect("initial solve");

    let mut resized = request(0, 0);
    resized.viewport = LayoutViewport { columns: 24, rows: 2 };
    let partial = adapter.solve_incremental(&resized, &mut cache, &[]).expect("resize solve");
    let full = adapter.solve(&resized).expect("full resize solve");

    assert_eq!(partial.geometry_hash(), full.geometry_hash());
    assert_eq!(partial, full);
    let stats = cache.stats();
    assert_eq!(stats.reused_nodes, 0);
    assert!(stats.full_solves >= 2);
}

#[test]
fn measured_scroll_anchor_survives_20_80_120_reflow() {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let narrow = measured_scroll_request(20, 10, &[4, 4, 4, 4, 4, 4]);
    let narrow = adapter
        .solve_incremental(&narrow, &mut cache, &[1, 2, 3, 4, 5, 6, 7])
        .expect("20-column measured layout");
    assert_eq!(narrow.placements.iter().find(|item| item.id == 4).expect("anchor").rect.y, -2);

    let medium = measured_scroll_request(80, 10, &[2, 1, 5, 2, 4, 3]);
    let medium =
        adapter.solve_incremental(&medium, &mut cache, &[]).expect("80-column measured reflow");
    let anchor = medium.placements.iter().find(|item| item.id == 4).expect("anchor");
    assert_eq!(anchor.rect.y, -2);
    assert_eq!(medium.placements[0].scroll_offset.rows, 5);

    let wide = measured_scroll_request(120, 10, &[2, 1, 1, 2, 2, 2]);
    let wide =
        adapter.solve_incremental(&wide, &mut cache, &[]).expect("120-column measured reflow");
    let anchor = wide.placements.iter().find(|item| item.id == 4).expect("shrunken anchor");
    assert_eq!(anchor.rect.y, 0);
    assert_eq!(wide.placements[0].scroll_offset.rows, 3);
}

#[test]
fn committed_visible_child_anchor_tracks_reflow_and_rejects_stale_geometry() {
    let (mut engine, root, children) = measured_scroll_engine();
    let narrow = reflow_scroll_engine(&mut engine, root, &children, 2, 20, &[4, 4, 4, 4, 4, 4]);
    let narrow_anchor = engine
        .visible_scroll_anchors(&narrow)
        .and_then(|anchors| anchors.first())
        .copied()
        .expect("committed narrow anchor");
    assert_eq!(narrow_anchor.owner_id, 1);
    assert_eq!(narrow_anchor.owner_generation, 1);
    assert_eq!(narrow_anchor.child_id, 4);
    assert_eq!(narrow_anchor.child_generation, 1);
    assert_eq!(narrow_anchor.intra_child_row, 2);
    assert_eq!(narrow_anchor.viewport_row, 0);

    let medium = reflow_scroll_engine(&mut engine, root, &children, 3, 80, &[2, 1, 5, 2, 4, 3]);
    assert_eq!(engine.visible_scroll_anchors(&narrow), None);
    let medium_anchor = engine
        .visible_scroll_anchors(&medium)
        .and_then(|anchors| anchors.first())
        .copied()
        .expect("committed medium anchor");
    assert_eq!(medium_anchor.child_id, narrow_anchor.child_id);
    assert_eq!(medium_anchor.intra_child_row, narrow_anchor.intra_child_row);
    assert_eq!(medium_anchor.viewport_row, narrow_anchor.viewport_row);

    let wide = reflow_scroll_engine(&mut engine, root, &children, 4, 120, &[2, 1, 1, 2, 4, 4]);
    let wide_anchor = engine
        .visible_scroll_anchors(&wide)
        .and_then(|anchors| anchors.first())
        .copied()
        .expect("committed wide anchor");
    assert_eq!(wide_anchor.child_id, narrow_anchor.child_id);
    assert_eq!(wide_anchor.intra_child_row, 0);
    assert_eq!(wide_anchor.viewport_row, 0);
}

#[test]
fn committed_visible_child_anchor_uses_surviving_child_after_clamp() {
    let (mut engine, root, children) = measured_scroll_engine();
    let removals = children
        .iter()
        .skip(2)
        .map(|child| Mutation::Remove { parent: root, child: *child })
        .collect();
    engine.apply_batch(&batch(2, removals)).expect("remove content below anchor");
    let layout = engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("clamped layout");

    let owner = layout.placements.iter().find(|placement| placement.id == 1).expect("scroll owner");
    assert_eq!(owner.scroll_offset.rows, 4);
    let anchor = engine
        .visible_scroll_anchors(&layout)
        .and_then(|anchors| anchors.first())
        .copied()
        .expect("committed surviving anchor");
    assert_eq!(anchor.child_id, 3);
    assert_eq!(anchor.child_generation, 1);
    assert_eq!(anchor.intra_child_row, 0);
    assert_eq!(anchor.viewport_row, 0);
}

#[test]
fn explicit_scroll_intent_reapplies_authored_offset_after_measured_anchor() {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let initial = measured_scroll_request(20, 10, &[4, 4, 4, 4, 4, 4]);
    let initial = adapter
        .solve_incremental(&initial, &mut cache, &[1, 2, 3, 4, 5, 6, 7])
        .expect("initial measured layout");
    assert_eq!(initial.placements[0].scroll_offset.rows, 10);

    let reflow = measured_scroll_request(80, 10, &[2, 1, 5, 2, 4, 3]);
    let anchored = adapter
        .solve_incremental(&reflow, &mut cache, &[])
        .expect("measured reflow preserves the visible child");
    assert_eq!(anchored.placements[0].scroll_offset.rows, 5);
    assert_scroll_bounds(&anchored, 1);
    let no_op_solves = cache.stats().no_op_solves;

    let explicit = adapter
        .solve_incremental_with_scroll_intents(
            &reflow,
            &mut cache,
            &[],
            &[LayoutScrollIntent::new(1, 1)],
        )
        .expect("explicit scroll intent reapplies authored offset");
    assert_eq!(explicit.placements[0].scroll_offset.rows, 10);
    assert_scroll_bounds(&explicit, 1);
    assert_eq!(cache.stats().no_op_solves, no_op_solves);
}

#[test]
fn stale_scroll_intent_generation_does_not_override_the_retained_anchor() {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let initial = measured_scroll_request(20, 10, &[4, 4, 4, 4, 4, 4]);
    adapter
        .solve_incremental(&initial, &mut cache, &[1, 2, 3, 4, 5, 6, 7])
        .expect("initial measured layout");

    let reflow = measured_scroll_request(80, 10, &[2, 1, 5, 2, 4, 3]);
    let anchored = adapter
        .solve_incremental(&reflow, &mut cache, &[])
        .expect("measured reflow preserves the visible child");
    assert_eq!(anchored.placements[0].scroll_offset.rows, 5);
    let no_op_solves = cache.stats().no_op_solves;

    let stale = adapter
        .solve_incremental_with_scroll_intents(
            &reflow,
            &mut cache,
            &[],
            &[LayoutScrollIntent::new(1, 2)],
        )
        .expect("stale generation is ignored");
    assert_eq!(stale.placements[0].scroll_offset.rows, 5);
    assert_eq!(cache.stats().no_op_solves, no_op_solves + 1);
}

#[test]
fn measured_scroll_follows_appends_only_from_the_previous_end() {
    let adapter = LayoutAdapter::new();
    for (old_scroll, new_scroll, expected) in [(4, 4, 7), (1, 1, 1), (1, 2, 2), (4, 3, 3)] {
        let mut cache = LayoutCache::new();
        let mut initial = measured_scroll_request(20, old_scroll, &[2, 2, 2, 2]);
        initial.root.follow_end = true;
        let initial = adapter
            .solve_incremental(&initial, &mut cache, &[1, 2, 3, 4, 5])
            .expect("initial measured layout");
        let old_child_y =
            initial.placements.iter().find(|item| item.id == 2).expect("child").rect.y;

        let mut appended = measured_scroll_request(20, new_scroll, &[2, 2, 2, 2, 3]);
        appended.root.follow_end = true;
        let appended = adapter
            .solve_incremental(&appended, &mut cache, &[1, 6])
            .expect("appended measured layout");
        assert_eq!(appended.placements[0].scroll_offset.rows, expected);
        if old_scroll == new_scroll && old_scroll != 4 {
            assert_eq!(
                appended.placements.iter().find(|item| item.id == 2).expect("child").rect.y,
                old_child_y
            );
        }
    }
}

#[test]
fn measured_scroll_clamps_when_its_anchor_is_removed() {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let initial = measured_scroll_request(20, 5, &[2, 2, 2, 2, 2, 2]);
    adapter
        .solve_incremental(&initial, &mut cache, &[1, 2, 3, 4, 5, 6, 7])
        .expect("initial measured layout");

    let removed = measured_scroll_request(20, 5, &[2, 2]);
    let removed =
        adapter.solve_incremental(&removed, &mut cache, &[1]).expect("removed measured anchor");
    assert_eq!(removed.placements[0].scroll_offset.rows, 0);
}

#[test]
fn engine_keeps_authored_scroll_across_measured_reflow() {
    let (mut engine, root, children) = measured_scroll_engine();
    let resized = reflow_scroll_engine(&mut engine, root, &children, 2, 80, &[2, 1, 5, 2, 4, 3]);
    let scroll_owner = resized.placements.iter().find(|item| item.id == 1).expect("scroll owner");
    assert_eq!(scroll_owner.scroll_offset.rows, 5);
    assert_scroll_bounds(&resized, 1);
    assert_eq!(
        engine.node(root).expect("root snapshot").properties().get("offsetRow"),
        Some(&PropertyValue::Integer(10))
    );

    let wide = reflow_scroll_engine(&mut engine, root, &children, 3, 120, &[2, 1, 1, 2, 4, 4]);
    let scroll_owner = wide.placements.iter().find(|item| item.id == 1).expect("scroll owner");
    assert_eq!(scroll_owner.scroll_offset.rows, 3);
    assert_scroll_bounds(&wide, 1);
    assert_eq!(
        engine.node(root).expect("root snapshot").properties().get("offsetRow"),
        Some(&PropertyValue::Integer(10))
    );
}

#[test]
fn engine_reapplies_same_value_scroll_intent_after_failed_layout() {
    let (mut engine, root, children) = measured_scroll_engine();
    let resized = reflow_scroll_engine(&mut engine, root, &children, 2, 80, &[2, 1, 5, 2, 4, 3]);
    assert_eq!(
        resized.placements.iter().find(|item| item.id == 1).expect("owner").scroll_offset.rows,
        5
    );

    let wide = reflow_scroll_engine(&mut engine, root, &children, 3, 120, &[2, 1, 1, 2, 4, 4]);
    let focus = FocusGeometry::scroll_into_view(&wide.placements, 7)
        .expect("focus scroll geometry")
        .into_iter()
        .find(|adjustment| adjustment.container_id == 1)
        .expect("focus adjustment for scroll owner");
    assert_eq!(focus.requested_offset.rows, 10);
    let revision = engine.revision();
    engine
        .apply_batch(&batch(
            4,
            vec![Mutation::SetProperty {
                handle: root,
                name: text("offsetRow"),
                value: PropertyValue::Integer(i64::from(focus.requested_offset.rows)),
            }],
        ))
        .expect("explicit focus scroll update");
    assert_eq!(engine.revision(), revision + 1);
    assert_eq!(
        engine.node(root).expect("root snapshot").properties().get("offsetRow"),
        Some(&PropertyValue::Integer(10))
    );
    assert!(engine.layout(LayoutViewport { columns: u32::MAX, rows: 4 }).is_err());
    let focused = engine
        .layout(LayoutViewport { columns: 80, rows: 4 })
        .expect("explicit focus scroll layout");
    assert_eq!(
        focused.placements.iter().find(|item| item.id == 1).expect("owner").scroll_offset.rows,
        10
    );
    assert_scroll_bounds(&focused, 1);
    assert_eq!(
        engine.node(root).expect("root snapshot").properties().get("offsetRow"),
        Some(&PropertyValue::Integer(10))
    );
}

#[test]
fn engine_does_not_materialize_tail_follow_scroll_as_authored_property() {
    let (engine, root, appended) = appended_scroll_engine(Some(true));
    assert_eq!(scroll_rows(&appended, 1), 1);
    assert_scroll_bounds(&appended, 1);
    let anchor = engine
        .visible_scroll_anchors(&appended)
        .and_then(|anchors| anchors.first())
        .copied()
        .expect("tail-follow commit anchor");
    assert_eq!(anchor.child_id, 3);
    assert_eq!(engine.node(root).expect("root snapshot").properties().get("offsetRow"), None);
}

#[test]
fn scroll_owner_holds_its_offset_when_followed_content_appends_without_follow_end() {
    let (_, _, held) = appended_scroll_engine(None);
    assert_eq!(scroll_rows(&held, 1), 0);
    assert_scroll_bounds(&held, 1);
    let (_, _, explicit_off) = appended_scroll_engine(Some(false));
    assert_eq!(scroll_rows(&explicit_off, 1), 0);
}

fn scroll_rows(result: &LayoutResult, owner_id: u64) -> u32 {
    result
        .placements
        .iter()
        .find(|item| item.id == owner_id)
        .expect("scroll owner")
        .scroll_offset
        .rows
}

/// A four-row scroll owner whose content fits, then gains one child row.
fn appended_scroll_engine(follow_end: Option<bool>) -> (Engine, HostHandle, LayoutResult) {
    let root = handle(1);
    let children = (2..6).map(handle).collect::<Vec<_>>();
    let mut operations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::SetStyle {
            handle: root,
            name: text("direction"),
            value: PropertyValue::Text(text("column")),
        },
        Mutation::SetStyle { handle: root, name: text("width"), value: PropertyValue::Integer(20) },
        Mutation::SetStyle { handle: root, name: text("height"), value: PropertyValue::Integer(4) },
        Mutation::SetStyle {
            handle: root,
            name: text("overflow-y"),
            value: PropertyValue::Text(text("scroll")),
        },
    ];
    for child in &children {
        operations.push(Mutation::CreateView { handle: *child, parent: root });
        operations.push(Mutation::SetStyle {
            handle: *child,
            name: text("height"),
            value: PropertyValue::Integer(1),
        });
    }
    if let Some(follow_end) = follow_end {
        operations.push(Mutation::SetProperty {
            handle: root,
            name: text("followEnd"),
            value: PropertyValue::Bool(follow_end),
        });
    }
    let mut engine = Engine::new();
    engine.apply_batch(&batch(1, operations)).expect("initial scroll tree");
    engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("initial layout");

    let tail = handle(6);
    engine
        .apply_batch(&batch(
            2,
            vec![
                Mutation::CreateView { handle: tail, parent: root },
                Mutation::SetStyle {
                    handle: tail,
                    name: text("height"),
                    value: PropertyValue::Integer(1),
                },
            ],
        ))
        .expect("append tail child");
    let appended = engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("tail layout");
    (engine, root, appended)
}

#[test]
fn overlay_change_reuses_tree_but_matches_full_overlay_geometry() {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let initial = with_overlay(request(0, 0), 0);
    adapter.solve_incremental(&initial, &mut cache, &[1, 2, 3]).expect("initial overlay solve");

    let changed = with_overlay(request(0, 0), 2);
    let partial =
        adapter.solve_incremental(&changed, &mut cache, &[]).expect("partial overlay solve");
    let full = adapter.solve(&changed).expect("full overlay solve");

    assert_eq!(partial, full);
    assert_eq!(partial.placements.last().expect("overlay placement").rect.x, 2);
    assert!(cache.stats().reused_nodes >= 3);
}

#[test]
fn retained_invalidation_drives_no_op_and_leaf_partial_work() {
    let root = handle(1);
    let branch = handle(2);
    let leaf = handle(3);
    let sibling = handle(4);
    let mut engine = Engine::new();
    engine
        .apply_batch(&batch(
            1,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: branch, parent: root },
                Mutation::CreateText { handle: leaf, parent: branch, text: text("one") },
                Mutation::CreateView { handle: sibling, parent: root },
            ],
        ))
        .expect("initial retained tree");

    engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("initial layout");
    let initial_stats = engine.layout_work_stats();
    engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("no-op layout");
    let no_op_stats = engine.layout_work_stats();
    assert_eq!(no_op_stats.no_op_solves, initial_stats.no_op_solves + 1);

    engine
        .apply_batch(&batch(2, vec![Mutation::SetText { handle: leaf, text: text("two") }]))
        .expect("leaf text update");
    engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("partial layout");
    let partial_stats = engine.layout_work_stats();
    assert!(partial_stats.reused_nodes >= 1);
    let partial_solved = partial_stats.solved_nodes.saturating_sub(no_op_stats.solved_nodes);
    assert!(partial_solved < initial_stats.solved_nodes);
}

#[test]
fn scroll_owner_without_follow_end_holds_its_offset_when_fitting_content_grows() {
    let adapter = LayoutAdapter::new();
    for (follow_end, expected) in [(true, 2), (false, 0)] {
        let mut cache = LayoutCache::new();
        let mut fitting = measured_scroll_request(20, 0, &[2, 2]);
        fitting.root.follow_end = follow_end;
        adapter.solve_incremental(&fitting, &mut cache, &[]).expect("fitting layout");
        let mut grown = measured_scroll_request(20, 0, &[2, 2, 2]);
        grown.root.follow_end = follow_end;
        let grown = adapter.solve_incremental(&grown, &mut cache, &[]).expect("grown layout");
        assert_eq!(grown.placements[0].scroll_offset.rows, expected, "follow_end={follow_end}");
    }
}

#[test]
fn text_revision_only_change_reuses_every_placement_without_validation_or_solve() {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let initial = wide_request(128, None);
    adapter.solve_incremental(&initial, &mut cache, &[1]).expect("initial solve");
    let before = cache.stats();

    let mut changed = wide_request(128, None);
    changed.root.child_mut(63).content_revision = 7;
    let reused =
        adapter.solve_incremental(&changed, &mut cache, &[65]).expect("revision-only solve");
    let full = adapter.solve(&changed).expect("full solve");
    let after = cache.stats();

    assert_eq!(reused, full);
    assert_eq!(after.no_op_solves, before.no_op_solves + 1);
    assert_eq!(after.solved_nodes, before.solved_nodes);
    assert_eq!(after.validated_nodes, before.validated_nodes);
    assert_eq!(after.reused_nodes - before.reused_nodes, 129);
    assert_eq!(after.result_copy_nodes - before.result_copy_nodes, 129);
}
