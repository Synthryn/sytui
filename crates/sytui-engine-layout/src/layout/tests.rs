use std::sync::Arc;

use super::measurement::IntrinsicMeasurementKey;

use super::*;

fn collision_request(child_width: u32) -> LayoutRequest {
    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(4);
    root.height = LayoutLength::fixed(1);
    root.direction = LayoutAxis::Row;
    let mut child = LayoutNode::new(2);
    child.width = LayoutLength::fixed(child_width);
    child.height = LayoutLength::fixed(1);
    root.push_child(child);
    LayoutRequest::new(LayoutViewport { columns: 4, rows: 1 }, root)
}

#[test]
fn stable_topology_reuses_path_and_range_metadata() {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let initial = collision_request(1);
    adapter.solve_incremental(&initial, &mut cache, &[1, 2]).expect("initial layout should solve");
    let old_paths = Arc::clone(&cache.snapshot.as_ref().expect("initial snapshot").node_paths);
    let old_ranges =
        Arc::clone(&cache.snapshot.as_ref().expect("initial snapshot").placement_ranges);

    let changed = collision_request(2);
    let actual = adapter
        .solve_incremental(&changed, &mut cache, &[1, 2])
        .expect("incremental layout should solve");
    let expected = LayoutAdapter::new().solve(&changed).expect("fresh layout should solve");

    assert_eq!(actual, expected);
    let snapshot = cache.snapshot.as_ref().expect("updated snapshot");
    assert!(Arc::ptr_eq(&old_paths, &snapshot.node_paths));
    assert!(Arc::ptr_eq(&old_ranges, &snapshot.placement_ranges));
    assert_eq!(snapshot.inherited_clips.len(), 2);
    assert_eq!(snapshot.containing_blocks.len(), 2);
}

#[test]
fn structural_change_rebuilds_path_and_range_metadata() {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let initial = collision_request(1);
    adapter.solve_incremental(&initial, &mut cache, &[1, 2]).expect("initial layout should solve");
    let old_paths = Arc::clone(&cache.snapshot.as_ref().expect("initial snapshot").node_paths);
    let old_ranges =
        Arc::clone(&cache.snapshot.as_ref().expect("initial snapshot").placement_ranges);

    let mut changed = collision_request(1);
    changed.root.children[0] = Arc::new(LayoutNode::new(3));
    let actual = adapter
        .solve_incremental(&changed, &mut cache, &[1, 3])
        .expect("structural layout should solve");
    let expected = LayoutAdapter::new().solve(&changed).expect("fresh layout should solve");

    assert_eq!(actual, expected);
    let snapshot = cache.snapshot.as_ref().expect("updated snapshot");
    assert!(!Arc::ptr_eq(&old_paths, &snapshot.node_paths));
    assert!(!Arc::ptr_eq(&old_ranges, &snapshot.placement_ranges));
    assert_eq!(snapshot.inherited_clips.len(), 2);
    assert_eq!(snapshot.containing_blocks.len(), 2);
    assert!(!snapshot.inherited_clips.contains_key(&2));
    assert!(snapshot.inherited_clips.contains_key(&3));
}

#[test]
fn equal_fingerprint_does_not_authorize_structurally_stale_reuse() {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let initial = collision_request(1);
    adapter
        .solve_incremental(&initial, &mut cache, &[1, 2])
        .expect("initial collision fixture solve");

    let changed = collision_request(2);
    let mut changed_cache = LayoutCache::new();
    adapter
        .solve_incremental(&changed, &mut changed_cache, &[1, 2])
        .expect("changed collision fixture solve");
    let changed_fingerprints =
        changed_cache.snapshot.as_ref().expect("changed snapshot").fingerprints.clone();
    let initial_fingerprint = cache
        .snapshot
        .as_ref()
        .expect("initial snapshot")
        .fingerprints
        .get(&(2, 1))
        .copied()
        .expect("initial child fingerprint");
    assert_ne!(initial_fingerprint, changed_fingerprints[&(2, 1)]);

    let snapshot = cache.snapshot.as_mut().expect("mutable initial snapshot");
    for key in [(1, 1), (2, 1)] {
        snapshot.fingerprints.insert(key, changed_fingerprints[&key]);
    }

    let result =
        adapter.solve_incremental(&changed, &mut cache, &[]).expect("collision-safe changed solve");
    assert_eq!(result.placements[1].rect.width, 2);
    assert_eq!(cache.stats().reused_nodes, 0);
}

#[test]
fn absolute_children_leave_flow_and_intrinsic_geometry_untouched() {
    let mut flow = LayoutNode::new(2);
    flow.width = LayoutLength::fixed(3);
    flow.height = LayoutLength::fixed(1);

    let mut absolute = LayoutNode::new(3);
    absolute.position = LayoutPosition::Absolute;
    absolute.width = LayoutLength::fixed(4);
    absolute.height = LayoutLength::fixed(2);
    absolute.inset.left = LayoutInset::fixed(5);
    absolute.inset.top = LayoutInset::fixed(2);

    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(12);
    root.height = LayoutLength::fixed(6);
    root.set_children(vec![flow, absolute]);

    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 12, rows: 6 }, root))
        .expect("absolute layout should solve");
    assert_eq!(result.placements[1].rect, LayoutRect { x: 0, y: 0, width: 3, height: 1 });
    assert_eq!(result.placements[2].rect, LayoutRect { x: 5, y: 2, width: 4, height: 2 });
}

#[test]
fn absolute_insets_use_percentage_basis_and_deterministic_size_precedence() {
    let mut absolute = LayoutNode::new(2);
    absolute.position = LayoutPosition::Absolute;
    absolute.width = LayoutLength::fixed(4);
    absolute.height = LayoutLength::auto();
    absolute.inset.left = LayoutInset::percent(2_500);
    absolute.inset.right = LayoutInset::percent(2_500);
    absolute.inset.top = LayoutInset::percent(5_000);
    absolute.inset.bottom = LayoutInset::fixed(1);
    absolute.min_height = Some(3);
    absolute.max_height = Some(4);

    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(20);
    root.height = LayoutLength::fixed(10);
    root.push_child(absolute);

    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 20, rows: 10 }, root))
        .expect("absolute inset layout should solve");
    assert_eq!(result.placements[1].rect, LayoutRect { x: 5, y: 5, width: 4, height: 4 });
}

#[test]
fn absolute_descendants_use_the_nearest_positioned_padding_box() {
    let mut absolute = LayoutNode::new(3);
    absolute.position = LayoutPosition::Absolute;
    absolute.width = LayoutLength::fixed(2);
    absolute.height = LayoutLength::fixed(1);
    absolute.inset.left = LayoutInset::fixed(1);
    absolute.inset.top = LayoutInset::fixed(1);

    let mut positioned = LayoutNode::new(2);
    positioned.position = LayoutPosition::Relative;
    positioned.width = LayoutLength::fixed(8);
    positioned.height = LayoutLength::fixed(5);
    positioned.padding.left = 2;
    positioned.padding.top = 1;
    positioned.push_child(absolute);

    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(20);
    root.height = LayoutLength::fixed(10);
    root.padding.left = 3;
    root.padding.top = 2;
    root.push_child(positioned);

    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 20, rows: 10 }, root))
        .expect("nested absolute layout should solve");
    assert_eq!(result.placements[1].rect, LayoutRect { x: 3, y: 2, width: 8, height: 5 });
    // CSS 2.1 10.1: insets resolve against the containing block's padding box, so the
    // positioned ancestor's own padding (2, 1) no longer shifts the child (was 6, 4).
    assert_eq!(result.placements[2].rect, LayoutRect { x: 4, y: 3, width: 2, height: 1 });
}

#[test]
fn absolute_child_without_insets_sits_at_its_static_parent_origin() {
    let mut absolute = LayoutNode::new(3);
    absolute.position = LayoutPosition::Absolute;
    absolute.width = LayoutLength::fixed(0);
    absolute.height = LayoutLength::fixed(0);

    let mut item = LayoutNode::new(4);
    item.width = LayoutLength::fixed(6);
    item.height = LayoutLength::fixed(2);

    let mut parent = LayoutNode::new(2);
    parent.direction = LayoutAxis::Column;
    parent.set_children(vec![item, absolute]);

    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(20);
    root.height = LayoutLength::fixed(10);
    root.padding.left = 3;
    root.padding.top = 4;
    root.push_child(parent);

    let result = LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns: 20, rows: 10 }, root))
        .expect("static parent layout should solve");
    assert_eq!(result.placements[1].rect, LayoutRect { x: 3, y: 4, width: 17, height: 2 });
    assert_eq!(result.placements[2].rect, LayoutRect { x: 3, y: 4, width: 6, height: 2 });
    assert_eq!(result.placements[3].rect, LayoutRect { x: 3, y: 4, width: 0, height: 0 });
}

#[test]
fn intrinsic_cache_index_preserves_lru_and_invalidation() {
    let limits = IntrinsicMeasurementLimits::new(2, 8, 8, 8).expect("cache limits");
    let mut cache = IntrinsicMeasurementCache::with_limits(limits).expect("cache");
    let nodes = [LayoutNode::new(1), LayoutNode::new(2), LayoutNode::new(3)];
    let keys =
        nodes.map(|node| IntrinsicMeasurementKey::leaf(node.id, 1, 0, 0, 0, [0, 0], [20, 2]));

    for (key, width) in keys.iter().zip(1..=2) {
        cache.insert(key, LayoutSize { width, height: 1 }, 1);
    }
    assert_eq!(cache.get(&keys[0]).expect("first entry").width, 1);
    cache.insert(&keys[2], LayoutSize { width: 3, height: 1 }, 1);

    assert!(cache.get(&keys[0]).is_some());
    assert!(cache.get(&keys[1]).is_none());
    assert!(cache.get(&keys[2]).is_some());

    cache.invalidate_identity(1);
    assert_eq!(cache.stats().entries, 1);
    assert_eq!(cache.stats().weight, 1);
    cache.clear();
    assert_eq!(cache.stats().entries, 0);
    assert_eq!(cache.stats().weight, 0);
}

#[test]
fn dirty_leaf_with_only_a_new_content_revision_returns_the_retained_result_without_solving() {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let initial = collision_request(2);
    adapter.solve_incremental(&initial, &mut cache, &[1, 2]).expect("initial layout should solve");
    let before = cache.stats();

    let mut edited = collision_request(2);
    edited.root.child_mut(0).content_revision = 7;
    let actual = adapter
        .solve_incremental(&edited, &mut cache, &[2])
        .expect("unchanged layout should solve");
    let expected = LayoutAdapter::new().solve(&edited).expect("fresh layout should solve");

    assert_eq!(actual, expected);
    assert_eq!(cache.stats().no_op_solves, before.no_op_solves + 1);
    assert_eq!(cache.stats().solved_nodes, before.solved_nodes);

    let mut resized = collision_request(3);
    resized.root.child_mut(0).content_revision = 8;
    let actual = adapter.solve_incremental(&resized, &mut cache, &[2]).expect("resized layout");
    assert_eq!(actual, LayoutAdapter::new().solve(&resized).expect("fresh layout"));
    assert_eq!(cache.stats().no_op_solves, before.no_op_solves + 1);
}
