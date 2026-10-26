use super::*;
use crate::{
    LayoutAdapter, LayoutAxis, LayoutJustify, LayoutLength, LayoutNode, LayoutOverflow,
    LayoutOverlay, LayoutPlacement, LayoutRequest, LayoutResult, LayoutScroll, LayoutViewport,
    MAX_LAYOUT_DIMENSION,
};

fn layout(root: LayoutNode, columns: u32, rows: u32) -> LayoutResult {
    LayoutAdapter::new()
        .solve(&LayoutRequest::new(LayoutViewport { columns, rows }, root))
        .expect("container-query fixture should solve")
}

fn row_root(width: u32, height: u32, child: LayoutNode) -> LayoutNode {
    let mut root = LayoutNode::new(1);
    root.direction = LayoutAxis::Row;
    root.width = LayoutLength::fixed(width);
    root.height = LayoutLength::fixed(height);
    root.children.push(child);
    root
}

fn child_query(width: u32, generation: u64) -> (LayoutNode, ContainerQuery) {
    let child = LayoutNode::new(2);
    let query = ContainerQuery::new(
        7,
        ContainerIdentity::new(2, generation),
        ContainerQueryTarget::nearest(),
        vec![ContainerQueryPredicate::min_width(width)],
    );
    (child, query)
}

#[test]
fn stable_query_uses_final_inner_viewport() {
    let (child, query) = child_query(4, 1);
    let mut root = row_root(8, 2, child);
    root.padding.left = 1;
    root.padding.right = 1;
    root.overflow = LayoutOverflow::Scroll;
    root.scrollbar_width = 1;
    root.scroll = LayoutScroll { columns: 99, rows: 99 };
    let solved = layout(root, 8, 2);
    let stable_layout = solved.clone();
    let mut runtime = ContainerQueryRuntime::new();
    let result = runtime
        .stabilize(
            solved,
            &[ContainerQueryContainer::new(ContainerIdentity::new(1, 1))],
            &[query],
            1,
            |_| Ok::<_, ContainerQueryError>(stable_layout.clone()),
        )
        .expect("stable query should resolve");
    assert!(result.is_stable());
    assert_eq!(result.passes, 2);
    assert!(result.evaluation.is_active(7));
    assert_eq!(result.evaluation.measurements[&ContainerIdentity::new(1, 1)].width, 5);
}

#[test]
fn resize_rechecks_predicates_and_reports_only_affected_consumer() {
    let (child, query) = child_query(6, 1);
    let wide = layout(row_root(8, 1, child.clone()), 8, 1);
    let narrow = layout(row_root(4, 1, child), 4, 1);
    let runtime = ContainerQueryRuntime::new();
    let container = ContainerQueryContainer::new(ContainerIdentity::new(1, 1));
    let first = runtime
        .evaluate(&wide, &[container.clone()], std::slice::from_ref(&query), 1)
        .expect("wide query should evaluate");
    let second = runtime
        .evaluate(&narrow, &[container], std::slice::from_ref(&query), 1)
        .expect("narrow query should evaluate");
    assert!(first.is_active(7));
    assert!(!second.is_active(7));
    assert!(second.invalidated_consumers(&first).contains(&ContainerIdentity::new(2, 1)));
}

#[test]
fn nearest_and_named_targets_follow_nested_ancestor_order() {
    let mut leaf = LayoutNode::new(3);
    leaf.width = LayoutLength::fixed(1);
    let mut inner = row_root(5, 1, leaf);
    inner.id = 2;
    let mut root = row_root(10, 1, inner);
    let solved = layout(root.clone(), 10, 1);
    let queries = [
        ContainerQuery::new(
            1,
            ContainerIdentity::new(3, 1),
            ContainerQueryTarget::nearest(),
            vec![ContainerQueryPredicate::min_width(5)],
        ),
        ContainerQuery::new(
            2,
            ContainerIdentity::new(3, 1),
            ContainerQueryTarget::named("shell"),
            vec![ContainerQueryPredicate::min_width(10)],
        ),
    ];
    let containers = [
        ContainerQueryContainer::named(ContainerIdentity::new(1, 1), "shell"),
        ContainerQueryContainer::new(ContainerIdentity::new(2, 1)),
    ];
    let runtime = ContainerQueryRuntime::new();
    let evaluation =
        runtime.evaluate(&solved, &containers, &queries, 1).expect("nested query should evaluate");
    assert!(evaluation.is_active(1));
    assert!(evaluation.is_active(2));
    assert!(
        evaluation
            .dependencies
            .iter()
            .any(|edge| edge.query_id == 2 && edge.container.node_id == 1)
    );
    root.children[0].width = LayoutLength::fixed(3);
    let changed = layout(root, 10, 1);
    let changed_eval = runtime
        .evaluate(&changed, &containers, &queries, 1)
        .expect("changed nested query should evaluate");
    assert!(
        changed_eval.invalidated_consumers(&evaluation).contains(&ContainerIdentity::new(3, 1))
    );
}

#[test]
fn generation_change_invalidates_old_container_dependencies() {
    let (child, query) = child_query(1, 1);
    let solved = layout(row_root(4, 1, child), 4, 1);
    let runtime = ContainerQueryRuntime::new();
    let old = runtime
        .evaluate(
            &solved,
            &[ContainerQueryContainer::new(ContainerIdentity::new(1, 1))],
            &[query],
            1,
        )
        .expect("old generation should evaluate");
    let mut replaced = LayoutNode::new(2);
    replaced.generation = 2;
    let replaced_layout = layout(row_root(4, 1, replaced), 4, 1);
    let mut next_query = child_query(1, 2).1;
    next_query.id = 7;
    let next = runtime
        .evaluate(
            &replaced_layout,
            &[ContainerQueryContainer::new(ContainerIdentity::new(1, 1))],
            &[next_query],
            1,
        )
        .expect("new generation should evaluate");
    assert!(next.invalidated_consumers(&old).contains(&ContainerIdentity::new(2, 2)));
}

#[test]
fn oscillation_returns_fail_closed_fallback_and_diagnostic() {
    let (child, query) = child_query(4, 1);
    let initial = layout(row_root(8, 1, child), 8, 1);
    let mut runtime = ContainerQueryRuntime::with_limits(
        ContainerQueryLimits::new(4, 4, 4, 4).expect("bounded test limits"),
    )
    .expect("runtime limits should validate");
    let mut flip = false;
    let result = runtime
        .stabilize(
            initial.clone(),
            &[ContainerQueryContainer::new(ContainerIdentity::new(1, 1))],
            &[query],
            1,
            |_evaluation| {
                flip = !flip;
                let width = if flip { 3 } else { 8 };
                Ok(layout(row_root(width, 1, LayoutNode::new(2)), width, 1))
            },
        )
        .expect("oscillation should return a fallback result");
    assert!(result.used_fallback());
    assert_eq!(
        result.diagnostic,
        Some(ContainerQueryDiagnostic::Oscillation { first_pass: 0, repeated_pass: 2 })
    );
    assert_eq!(result.passes, 3);
    assert!(result.evaluation.active_queries().is_empty());
    assert_eq!(result.layout.geometry_hash(), initial.geometry_hash());
}

#[test]
fn pass_cap_returns_deterministic_fallback_without_looping() {
    let (child, query) = child_query(1, 1);
    let initial = layout(row_root(4, 1, child), 4, 1);
    let initial_geometry = initial.geometry_hash();
    let limits = ContainerQueryLimits::new(4, 4, 4, 2).expect("bounded pass limits");
    let mut runtime = ContainerQueryRuntime::with_limits(limits).expect("runtime limits");
    let result = runtime
        .stabilize(
            initial,
            &[ContainerQueryContainer::new(ContainerIdentity::new(1, 1))],
            &[query],
            1,
            |_evaluation| Ok(layout(row_root(3, 1, LayoutNode::new(2)), 3, 1)),
        )
        .expect("pass cap should return fallback");
    assert_eq!(
        result.diagnostic,
        Some(ContainerQueryDiagnostic::PassLimit { passes: 2, max_passes: 2 })
    );
    assert_eq!(result.passes, 2);
    assert_eq!(result.layout.geometry_hash(), initial_geometry);
    assert_eq!(result.evaluation.measurements[&ContainerIdentity::new(1, 1)].width, 4);
    assert!(result.evaluation.active_queries().is_empty());
}

#[test]
fn longer_cycle_reports_deterministic_passes_and_initial_fallback() {
    let (child, query) = child_query(1, 1);
    let initial = layout(row_root(4, 1, child), 4, 1);
    let initial_geometry = initial.geometry_hash();
    let mut runtime = ContainerQueryRuntime::with_limits(
        ContainerQueryLimits::new(4, 4, 4, 5).expect("bounded pass limits"),
    )
    .expect("runtime limits");
    let mut pass = 0_usize;
    let result = runtime
        .stabilize(
            initial,
            &[ContainerQueryContainer::new(ContainerIdentity::new(1, 1))],
            &[query],
            1,
            |_| {
                let width = [3, 2, 4][pass];
                pass = pass.saturating_add(1);
                Ok(layout(row_root(width, 1, LayoutNode::new(2)), width, 1))
            },
        )
        .expect("cycle should return fallback");
    assert_eq!(
        result.diagnostic,
        Some(ContainerQueryDiagnostic::Cycle { first_pass: 0, repeated_pass: 3 })
    );
    assert_eq!(result.passes, 4);
    assert_eq!(result.layout.geometry_hash(), initial_geometry);
    assert_eq!(result.evaluation.measurements[&ContainerIdentity::new(1, 1)].width, 4);
    assert!(result.evaluation.active_queries().is_empty());
}

#[test]
fn changed_initial_layout_cannot_reuse_same_generation_stable_fallback() {
    let (child, query) = child_query(4, 1);
    let initial = layout(row_root(8, 1, child), 8, 1);
    let mut runtime = ContainerQueryRuntime::new();
    let stable_layout = initial.clone();
    runtime
        .stabilize(
            initial,
            &[ContainerQueryContainer::new(ContainerIdentity::new(1, 1))],
            std::slice::from_ref(&query),
            1,
            |_| Ok::<_, ContainerQueryError>(stable_layout.clone()),
        )
        .expect("initial query should stabilize");

    let (resized_child, resized_query) = child_query(4, 1);
    let resized = layout(row_root(5, 1, resized_child), 5, 1);
    let mut flip = false;
    let result = runtime
        .stabilize(
            resized,
            &[ContainerQueryContainer::new(ContainerIdentity::new(1, 1))],
            &[resized_query],
            1,
            |_evaluation| {
                flip = !flip;
                let width = if flip { 3 } else { 5 };
                Ok(layout(row_root(width, 1, LayoutNode::new(2)), width, 1))
            },
        )
        .expect("resize oscillation should fall back");
    assert!(result.used_fallback());
    assert_eq!(result.layout.placements[0].rect.width, 5);
    assert_eq!(result.evaluation.measurements[&ContainerIdentity::new(1, 1)].width, 5);
    assert!(result.evaluation.active_queries().is_empty());
}

#[test]
fn changed_active_conditions_cannot_reuse_same_geometry_stable_fallback() {
    let (child, query) = child_query(4, 1);
    let initial = layout(row_root(8, 1, child), 8, 1);
    let mut runtime = ContainerQueryRuntime::new();
    let stable_layout = initial.clone();
    runtime
        .stabilize(
            initial,
            &[ContainerQueryContainer::new(ContainerIdentity::new(1, 1))],
            std::slice::from_ref(&query),
            1,
            |_| Ok::<_, ContainerQueryError>(stable_layout.clone()),
        )
        .expect("initial query should stabilize");

    let mut conditioned = stable_layout;
    conditioned.active_conditions.push(String::from("wide"));
    let mut flip = false;
    let result = runtime
        .stabilize(
            conditioned,
            &[ContainerQueryContainer::new(ContainerIdentity::new(1, 1))],
            &[query],
            1,
            |_| {
                flip = !flip;
                let width = if flip { 3 } else { 8 };
                Ok(layout(row_root(width, 1, LayoutNode::new(2)), width, 1))
            },
        )
        .expect("condition change should use the current request fallback");
    assert!(result.used_fallback());
    assert_eq!(result.layout.active_conditions, ["wide"]);
    assert_eq!(result.evaluation.measurements[&ContainerIdentity::new(1, 1)].width, 8);
    assert!(result.evaluation.active_queries().is_empty());
}

#[test]
fn unresolved_named_search_indexes_path_and_later_container_is_invalidation() {
    let mut leaf = LayoutNode::new(3);
    leaf.width = LayoutLength::fixed(1);
    let mut inner = row_root(5, 1, leaf);
    inner.id = 2;
    let root = row_root(10, 1, inner);
    let solved = layout(root, 10, 1);
    let query = ContainerQuery::new(
        11,
        ContainerIdentity::new(3, 1),
        ContainerQueryTarget::named("shell"),
        vec![ContainerQueryPredicate::min_width(5)],
    );
    let runtime = ContainerQueryRuntime::new();
    let unresolved = runtime
        .evaluate(&solved, &[], std::slice::from_ref(&query), 1)
        .expect("unresolved named query should fail closed");
    assert!(unresolved.unresolved_queries.contains(&11));
    assert!(unresolved.dependencies.iter().any(|edge| edge.container.node_id == 1));
    assert!(unresolved.dependencies.iter().any(|edge| edge.container.node_id == 2));

    let mut capped = ContainerQueryRuntime::with_limits(
        ContainerQueryLimits::new(4, 4, 4, 1).expect("one-pass limit"),
    )
    .expect("runtime limits");
    let fallback = capped
        .stabilize(solved.clone(), &[], std::slice::from_ref(&query), 1, |_| {
            Err(ContainerQueryError::invalid("callback must not run at the cap"))
        })
        .expect("one-pass unresolved query should fail closed");
    assert!(fallback.used_fallback());
    assert!(fallback.evaluation.unresolved_queries.contains(&11));
    assert_eq!(fallback.evaluation.measurements, unresolved.measurements);
    assert_eq!(fallback.evaluation.dependencies, unresolved.dependencies);
    assert!(fallback.evaluation.active_queries().is_empty());

    let resolved = runtime
        .evaluate(
            &solved,
            &[ContainerQueryContainer::named(ContainerIdentity::new(1, 1), "shell")],
            std::slice::from_ref(&query),
            1,
        )
        .expect("named query should resolve after container introduction");
    assert!(resolved.is_active(11));
    assert!(resolved.invalidated_consumers(&unresolved).contains(&ContainerIdentity::new(3, 1)));

    let nearer = runtime
        .evaluate(
            &solved,
            &[
                ContainerQueryContainer::named(ContainerIdentity::new(1, 1), "shell"),
                ContainerQueryContainer::named(ContainerIdentity::new(2, 1), "shell"),
            ],
            std::slice::from_ref(&query),
            1,
        )
        .expect("nearer named container should resolve");
    assert!(nearer.dependencies.iter().any(|edge| edge.container.node_id == 2));
    assert!(nearer.invalidated_consumers(&resolved).contains(&ContainerIdentity::new(3, 1)));
}

#[test]
fn nearest_introduction_and_reparenting_invalidate_the_consumer() {
    let mut leaf = LayoutNode::new(3);
    leaf.width = LayoutLength::fixed(1);
    let mut inner = row_root(5, 1, leaf.clone());
    inner.id = 2;
    let nested = layout(row_root(10, 1, inner.clone()), 10, 1);
    let query = ContainerQuery::new(
        12,
        ContainerIdentity::new(3, 1),
        ContainerQueryTarget::nearest(),
        vec![ContainerQueryPredicate::min_width(1)],
    );
    let runtime = ContainerQueryRuntime::new();
    let unresolved = runtime
        .evaluate(&nested, &[], std::slice::from_ref(&query), 1)
        .expect("nearest query should be unresolved without declarations");
    let containers = [
        ContainerQueryContainer::new(ContainerIdentity::new(1, 1)),
        ContainerQueryContainer::new(ContainerIdentity::new(2, 1)),
    ];
    let resolved = runtime
        .evaluate(&nested, &containers, std::slice::from_ref(&query), 1)
        .expect("nearest query should resolve after declaration");
    assert!(resolved.invalidated_consumers(&unresolved).contains(&query.consumer));

    inner.children.clear();
    let mut reparented_root = row_root(10, 1, inner);
    reparented_root.children.push(leaf);
    let reparented = layout(reparented_root, 10, 1);
    let moved = runtime
        .evaluate(&reparented, &containers, std::slice::from_ref(&query), 1)
        .expect("reparented query should resolve against the root");
    assert!(moved.invalidated_consumers(&resolved).contains(&query.consumer));
    assert!(moved.dependencies.iter().any(|edge| {
        edge.query_id == query.id
            && edge.container.node_id == 1
            && edge.kind == ContainerQueryDependencyKind::Size
    }));
}

#[test]
fn unselected_ancestor_resize_does_not_invalidate_named_or_identity_queries() {
    let mut leaf = LayoutNode::new(3);
    leaf.width = LayoutLength::fixed(1);
    let mut inner = row_root(5, 1, leaf.clone());
    inner.id = 2;
    let initial = layout(row_root(10, 1, inner), 10, 1);
    let queries = [
        ContainerQuery::new(
            13,
            ContainerIdentity::new(3, 1),
            ContainerQueryTarget::named("shell"),
            vec![ContainerQueryPredicate::min_width(10)],
        ),
        ContainerQuery::new(
            14,
            ContainerIdentity::new(3, 1),
            ContainerQueryTarget::identity(ContainerIdentity::new(1, 1)),
            vec![ContainerQueryPredicate::min_width(10)],
        ),
    ];
    let containers = [
        ContainerQueryContainer::named(ContainerIdentity::new(1, 1), "shell"),
        ContainerQueryContainer::named(ContainerIdentity::new(2, 1), "panel"),
    ];
    let runtime = ContainerQueryRuntime::new();
    let first = runtime
        .evaluate(&initial, &containers, &queries, 1)
        .expect("queries should resolve to the root");

    let mut resized_inner = row_root(3, 1, leaf);
    resized_inner.id = 2;
    let resized = layout(row_root(10, 1, resized_inner), 10, 1);
    let second = runtime
        .evaluate(&resized, &containers, &queries, 1)
        .expect("resized unselected ancestor should remain inspectable");
    assert_ne!(first.measurements, second.measurements);
    assert!(second.dependencies.invalidated(&[ContainerIdentity::new(2, 1)]).is_empty());
    assert_eq!(
        second.dependencies.invalidated(&[ContainerIdentity::new(1, 1)]),
        [ContainerIdentity::new(3, 1)].into_iter().collect()
    );
    assert!(second.invalidated_consumers(&first).is_empty());
}

#[test]
fn public_measurement_boundaries_reject_malformed_layouts_and_placements() {
    let solved = layout(row_root(4, 1, LayoutNode::new(2)), 4, 1);
    let container = ContainerQueryContainer::new(ContainerIdentity::new(1, 1));

    let mut malformed_layout = solved.clone();
    malformed_layout.placements[1].generation = 0;
    assert_eq!(
        container
            .measure(&malformed_layout)
            .expect_err("the complete public layout must be validated")
            .kind(),
        ContainerQueryErrorKind::InvalidInput
    );

    let mut malformed_placement = solved.placements[0];
    malformed_placement.content_rect.width = MAX_LAYOUT_DIMENSION.saturating_add(1);
    assert_eq!(
        ContainerQueryMeasurement::from_placement(&malformed_placement, None)
            .expect_err("standalone placement geometry must be bounded")
            .kind(),
        ContainerQueryErrorKind::LimitExceeded
    );
}

#[test]
fn public_layout_validation_enforces_retained_overlay_and_preorder_contracts() {
    let solved = layout(LayoutNode::new(1), 4, 1);
    let root = solved.placements[0];

    let mut retained = Vec::with_capacity(MAX_CONTAINER_QUERY_CONTAINERS.saturating_add(1));
    for source_order in 0..=MAX_CONTAINER_QUERY_CONTAINERS {
        retained.push(LayoutPlacement {
            id: u64::try_from(source_order).unwrap_or(u64::MAX).saturating_add(1),
            owner_id: (source_order != 0).then_some(1),
            source_order,
            ..root
        });
    }
    let overfull_retained = LayoutResult {
        viewport: solved.viewport,
        placements: retained,
        active_conditions: Vec::new(),
    };
    assert_eq!(
        ContainerQueryRuntime::new()
            .evaluate(&overfull_retained, &[], &[], 1)
            .expect_err("retained placement count must be bounded independently")
            .kind(),
        ContainerQueryErrorKind::LimitExceeded
    );

    let mut request =
        LayoutRequest::new(LayoutViewport { columns: 4, rows: 1 }, LayoutNode::new(1));
    request.overlays.push(LayoutOverlay {
        id: 2,
        owner_id: 1,
        x: 0,
        y: 0,
        width: 1,
        height: 1,
        z_index: 1,
        clip_to_owner: false,
        retained_root_id: None,
    });
    let with_overlay = LayoutAdapter::new().solve(&request).expect("overlay fixture should solve");
    ContainerQueryRuntime::new()
        .evaluate(&with_overlay, &[], &[], 1)
        .expect("valid solved overlay layout should be admitted");
    let overlay = with_overlay.placements[1];
    let mut overlays = vec![root];
    for offset in 0..=MAX_CONTAINER_QUERY_CONTAINERS {
        let source_order = offset.saturating_add(1);
        overlays.push(LayoutPlacement {
            id: u64::try_from(source_order).unwrap_or(u64::MAX).saturating_add(1),
            source_order,
            ..overlay
        });
    }
    let overfull_overlays = LayoutResult {
        viewport: solved.viewport,
        placements: overlays,
        active_conditions: Vec::new(),
    };
    assert_eq!(
        ContainerQueryRuntime::new()
            .evaluate(&overfull_overlays, &[], &[], 1)
            .expect_err("overlay placement count must be bounded independently")
            .kind(),
        ContainerQueryErrorKind::LimitExceeded
    );

    let mut malformed_overlay = with_overlay;
    malformed_overlay.placements[1].generation = 2;
    assert_eq!(
        ContainerQueryRuntime::new()
            .evaluate(&malformed_overlay, &[], &[], 1)
            .expect_err("overlay generation must match the solved contract")
            .kind(),
        ContainerQueryErrorKind::InvalidInput
    );

    let mut malformed_preorder = LayoutResult {
        viewport: solved.viewport,
        placements: vec![root; 4],
        active_conditions: Vec::new(),
    };
    for (source_order, placement) in malformed_preorder.placements.iter_mut().enumerate() {
        placement.id = u64::try_from(source_order).unwrap_or(u64::MAX).saturating_add(1);
        placement.owner_id = match source_order {
            0 => None,
            1 | 2 => Some(1),
            _ => Some(2),
        };
        placement.source_order = source_order;
    }
    assert_eq!(
        ContainerQueryRuntime::new()
            .evaluate(&malformed_preorder, &[], &[], 1)
            .expect_err("ownership must agree with preorder traversal")
            .kind(),
        ContainerQueryErrorKind::InvalidInput
    );
}

#[test]
fn fractional_scroll_viewport_retains_its_local_scroll_range() {
    let mut wide_child = row_root(3, 1, LayoutNode::new(4));
    wide_child.id = 3;
    let mut overflow_child = row_root(1, 1, wide_child);
    overflow_child.id = 2;
    overflow_child.overflow = LayoutOverflow::Scroll;
    overflow_child.scroll.columns = 2;
    let mut fractional_root = row_root(2, 1, overflow_child);
    fractional_root.justify = LayoutJustify::Center;
    let fractional = layout(fractional_root, 2, 1);
    let placement = fractional
        .placements
        .iter()
        .find(|placement| placement.id == 2)
        .expect("fractional scroll placement");
    assert_eq!(placement.content_rect.width, 2);
    assert_eq!(placement.scroll_extent.width, 4);
    assert_eq!(placement.scroll_offset.columns, 2);
    ContainerQueryRuntime::new()
        .evaluate(&fractional, &[], &[], 1)
        .expect("fractional local scroll viewport should remain valid");
}

#[test]
fn public_layout_validation_rejects_incoherent_clip_extent_and_offsets() {
    let runtime = ContainerQueryRuntime::new();
    let mut outside_viewport = layout(row_root(5, 1, LayoutNode::new(2)), 4, 1);
    outside_viewport.placements[0].clipped_rect =
        Some(crate::LayoutRect { x: 4, y: 0, width: 1, height: 1 });

    let solved = layout(row_root(4, 1, LayoutNode::new(2)), 4, 1);
    let mut undersized_extent = solved.clone();
    undersized_extent.placements[0].scroll_extent.width = 3;

    let mut disabled_offset = solved.clone();
    disabled_offset.placements[0].scroll_axes.columns = false;
    disabled_offset.placements[0].scroll_extent.width = 5;
    disabled_offset.placements[0].scroll_offset.columns = 1;

    let mut excessive_offset = solved;
    excessive_offset.placements[0].scroll_axes.columns = true;
    excessive_offset.placements[0].scroll_extent.width = 5;
    excessive_offset.placements[0].scroll_offset.columns = 2;

    for (malformed, expected) in [
        (outside_viewport, "clip must stay inside the viewport"),
        (undersized_extent, "extent must cover the content viewport"),
        (disabled_offset, "disabled axes must have zero offsets"),
        (excessive_offset, "enabled offsets must fit the scroll range"),
    ] {
        assert_eq!(
            runtime.evaluate(&malformed, &[], &[], 1).expect_err(expected).kind(),
            ContainerQueryErrorKind::InvalidInput
        );
    }
}

#[test]
fn malformed_public_layout_is_rejected_before_query_maps() {
    let mut malformed = layout(LayoutNode::new(1), 4, 1);
    malformed.placements[0].generation = 0;
    let error = ContainerQueryRuntime::new()
        .evaluate(&malformed, &[], &[], 1)
        .expect_err("zero placement generation must be rejected");
    assert_eq!(error.kind(), ContainerQueryErrorKind::InvalidInput);
}
