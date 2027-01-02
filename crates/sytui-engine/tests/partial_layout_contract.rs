#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

mod partial_layout_common;
use partial_layout_common::*;

use sytui_engine::{
    LayoutAdapter, LayoutCache, LayoutErrorKind, LayoutLength, LayoutLimits, LayoutNode,
    LayoutRequest, LayoutScrollIntent, LayoutViewport,
};

fn chain_request(nodes: usize) -> LayoutRequest {
    let mut root = LayoutNode::new(1);
    for id in 2..=u64::try_from(nodes).expect("chain node count") {
        let mut parent = LayoutNode::new(id);
        parent.push_child(root);
        root = parent;
    }
    LayoutRequest::new(LayoutViewport { columns: 20, rows: 2 }, root)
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

    let at_limit = [LayoutScrollIntent::new(2, 1, sytui_engine::ScrollAxis::Rows)];
    let result = adapter
        .solve_incremental_with_scroll_intents(&request, &mut cache, &[], &at_limit)
        .expect("maximum stale intents are admitted");
    assert_eq!(result.placements.len(), 1);
    assert!(cache.has_result());
    let before = cache.stats();

    let over_limit = [
        LayoutScrollIntent::new(2, 1, sytui_engine::ScrollAxis::Rows),
        LayoutScrollIntent::new(3, 1, sytui_engine::ScrollAxis::Rows),
    ];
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
    changed.root.children[10] = std::rc::Rc::new(grown);
    let partial =
        adapter.solve_incremental(&changed, &mut cache, &[1, grown_id]).expect("shared leaf solve");
    assert_eq!(partial, adapter.solve(&changed).expect("full solve"));

    let mut shrunk = changed.clone();
    let mut restored = (*shrunk.root.children[10]).clone();
    restored.width = LayoutLength::fixed(1);
    shrunk.root.width = LayoutLength::fixed(64);
    shrunk.root.children[10] = std::rc::Rc::new(restored);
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
    assert_eq!(
        narrow.placements.all().iter().find(|item| item.id == 4).expect("anchor").rect.y,
        -2
    );

    let medium = measured_scroll_request(80, 10, &[2, 1, 5, 2, 4, 3]);
    let medium =
        adapter.solve_incremental(&medium, &mut cache, &[]).expect("80-column measured reflow");
    let anchor = medium.placements.all().iter().find(|item| item.id == 4).expect("anchor");
    assert_eq!(anchor.rect.y, -2);
    assert_eq!(medium.placements.all()[0].scroll_offset.rows, 5);

    let wide = measured_scroll_request(120, 10, &[2, 1, 1, 2, 2, 2]);
    let wide =
        adapter.solve_incremental(&wide, &mut cache, &[]).expect("120-column measured reflow");
    let anchor = wide.placements.all().iter().find(|item| item.id == 4).expect("shrunken anchor");
    assert_eq!(anchor.rect.y, 0);
    assert_eq!(wide.placements.all()[0].scroll_offset.rows, 3);
}
