#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

mod handle_fixture;
use handle_fixture::handle;
mod partial_layout_common;
use partial_layout_common::*;

use sytui_engine::{
    Engine, FocusGeometry, LayoutAdapter, LayoutCache, LayoutDisplay, LayoutInset, LayoutLength,
    LayoutNode, LayoutOverflow, LayoutOverlay, LayoutPosition, LayoutPositionInsets, LayoutRequest,
    LayoutResult, LayoutScrollIntent, LayoutText, LayoutTextPolicy, LayoutViewport, ScrollAxis,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch, PropertyValue,
    TransactionId,
};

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

fn assert_scroll_bounds(result: &LayoutResult, owner_id: u64) {
    let owner =
        result.placements.all().iter().find(|item| item.id == owner_id).expect("scroll owner");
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

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES).expect("bounded text")
}

fn batch(transaction: u64, mut operations: Vec<Mutation>) -> MutationBatch {
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("valid mutation batch")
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
fn a_container_stays_where_its_anchor_put_it_however_often_it_is_solved() {
    // The host asks for row 10, two rows into child 4.
    for (heights, held_at) in [([2, 1, 5, 2, 4, 3], 5), ([0, 0, 1, 9, 9, 9], 0)] {
        let (mut engine, root, children) = measured_scroll_engine();
        let anchored = reflow_scroll_engine(&mut engine, root, &children, 2, 20, &heights);
        assert_eq!(scroll_rows(&anchored, 1), held_at);
        let again = reflow_scroll_engine(&mut engine, root, &children, 3, 30, &heights);
        assert_eq!(scroll_rows(&again, 1), held_at, "solved again");
        let gone = Mutation::Delete { handle: children[2] };
        engine.apply_batch(&batch(4, vec![gone])).expect("the anchor leaves");
        let without = engine.layout(LayoutViewport { columns: 30, rows: 4 }).expect("layout");
        assert_eq!(scroll_rows(&without, 1), held_at, "without its anchor");
    }
}

#[test]
fn a_container_with_too_few_rows_reaches_the_asked_one_once_it_has_them() {
    let (mut engine, root, children) = measured_scroll_engine();
    let short = reflow_scroll_engine(&mut engine, root, &children, 2, 20, &[1, 1, 1, 1, 1, 1]);
    assert_eq!(scroll_rows(&short, 1), 2);
    let long = reflow_scroll_engine(&mut engine, root, &children, 3, 20, &[1, 1, 9, 9, 9, 9]);
    assert_eq!(scroll_rows(&long, 1), 2, "the child it showed still shows");
    let (mut engine, root, children) = measured_scroll_engine();
    reflow_scroll_engine(&mut engine, root, &children, 2, 20, &[1, 0, 0, 0, 0, 0]);
    let long = reflow_scroll_engine(&mut engine, root, &children, 3, 20, &[9, 9, 9, 9, 9, 9]);
    assert_eq!(scroll_rows(&long, 1), 10);
}

#[test]
fn a_sticky_child_is_no_scroll_anchor() {
    let (mut engine, _, children) = measured_scroll_engine();
    let header = children[0];
    engine
        .apply_batch(&batch(
            2,
            vec![
                Mutation::SetStyle {
                    handle: header,
                    name: text("position"),
                    value: PropertyValue::Text(text("sticky")),
                },
                Mutation::SetStyle {
                    handle: header,
                    name: text("top"),
                    value: PropertyValue::Integer(0),
                },
            ],
        ))
        .expect("sticky header");
    let result = engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("sticky layout");
    let anchor = engine
        .visible_scroll_anchors(&result)
        .and_then(|anchors| anchors.first())
        .copied()
        .expect("a scrolled row anchors");

    // The header stays on the top row at every offset, so only a row that moves can anchor.
    assert_ne!(anchor.child_id, 2, "node 2 is the sticky header");
}

#[test]
fn a_child_showing_only_in_the_padding_is_no_scroll_anchor() {
    let (mut engine, root, children) = measured_scroll_engine();
    // Four rows with two of padding on each side leave no row that scrolls.
    engine
        .apply_batch(&batch(
            2,
            vec![Mutation::SetStyle {
                handle: root,
                name: text("padding"),
                value: PropertyValue::Integer(2),
            }],
        ))
        .expect("padded scroll owner");
    let layout = engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("padded layout");

    let shows = |id: u64| layout.placements.all().iter().any(|item| item.id == id && item.visible);
    assert!(children.iter().any(|child| shows(child.node().get())), "a child shows in the padding");
    assert_eq!(engine.visible_scroll_anchors(&layout), Some(&[][..]));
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

    let owner =
        layout.placements.all().iter().find(|placement| placement.id == 1).expect("scroll owner");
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
    assert_eq!(initial.placements.all()[0].scroll_offset.rows, 10);

    let reflow = measured_scroll_request(80, 10, &[2, 1, 5, 2, 4, 3]);
    let anchored = adapter
        .solve_incremental(&reflow, &mut cache, &[])
        .expect("measured reflow preserves the visible child");
    assert_eq!(anchored.placements.all()[0].scroll_offset.rows, 5);
    assert_scroll_bounds(&anchored, 1);
    let no_op_solves = cache.stats().no_op_solves;

    let explicit = adapter
        .solve_incremental_with_scroll_intents(
            &reflow,
            &mut cache,
            &[],
            &[LayoutScrollIntent::new(1, 1, sytui_engine::ScrollAxis::Rows)],
        )
        .expect("explicit scroll intent reapplies authored offset");
    assert_eq!(explicit.placements.all()[0].scroll_offset.rows, 10);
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
    assert_eq!(anchored.placements.all()[0].scroll_offset.rows, 5);
    let no_op_solves = cache.stats().no_op_solves;

    let stale = adapter
        .solve_incremental_with_scroll_intents(
            &reflow,
            &mut cache,
            &[],
            &[LayoutScrollIntent::new(1, 2, sytui_engine::ScrollAxis::Rows)],
        )
        .expect("stale generation is ignored");
    assert_eq!(stale.placements.all()[0].scroll_offset.rows, 5);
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
            initial.placements.all().iter().find(|item| item.id == 2).expect("child").rect.y;

        let mut appended = measured_scroll_request(20, new_scroll, &[2, 2, 2, 2, 3]);
        appended.root.follow_end = true;
        let appended = adapter
            .solve_incremental(&appended, &mut cache, &[1, 6])
            .expect("appended measured layout");
        assert_eq!(appended.placements.all()[0].scroll_offset.rows, expected);
        if old_scroll == new_scroll && old_scroll != 4 {
            assert_eq!(
                appended.placements.all().iter().find(|item| item.id == 2).expect("child").rect.y,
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
    assert_eq!(removed.placements.all()[0].scroll_offset.rows, 0);
}

#[test]
fn engine_keeps_authored_scroll_across_measured_reflow() {
    let (mut engine, root, children) = measured_scroll_engine();
    let resized = reflow_scroll_engine(&mut engine, root, &children, 2, 80, &[2, 1, 5, 2, 4, 3]);
    let scroll_owner =
        resized.placements.all().iter().find(|item| item.id == 1).expect("scroll owner");
    assert_eq!(scroll_owner.scroll_offset.rows, 5);
    assert_scroll_bounds(&resized, 1);
    assert_eq!(
        engine.node(root).expect("root snapshot").properties().get("offsetRow"),
        Some(&PropertyValue::Integer(10))
    );

    let wide = reflow_scroll_engine(&mut engine, root, &children, 3, 120, &[2, 1, 1, 2, 4, 4]);
    let scroll_owner =
        wide.placements.all().iter().find(|item| item.id == 1).expect("scroll owner");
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
        resized
            .placements
            .all()
            .iter()
            .find(|item| item.id == 1)
            .expect("owner")
            .scroll_offset
            .rows,
        5
    );

    let wide = reflow_scroll_engine(&mut engine, root, &children, 3, 120, &[2, 1, 1, 2, 4, 4]);
    let focus = FocusGeometry::scroll_into_view(&wide.placements, 7, None, false)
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
    engine.layout(LayoutViewport { columns: u32::MAX, rows: 4 }).unwrap_err();
    let focused = engine
        .layout(LayoutViewport { columns: 80, rows: 4 })
        .expect("explicit focus scroll layout");
    assert_eq!(
        focused
            .placements
            .all()
            .iter()
            .find(|item| item.id == 1)
            .expect("owner")
            .scroll_offset
            .rows,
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
        .all()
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
fn a_container_told_to_follow_starts_at_the_end_it_reaches_then() {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let mut solve = |follow_end: bool, heights: &[u32]| {
        let mut request = measured_scroll_request(20, 4, heights);
        request.root.follow_end = follow_end;
        let result = adapter.solve_incremental(&request, &mut cache, &[]).expect("layout");
        scroll_rows(&result, 1)
    };
    // At the end of what is mounted, with more to come: not at the end of the list.
    assert_eq!(solve(false, &[4, 4]), 4);
    assert_eq!(solve(true, &[4, 4, 4]), 4);
    // Followed since the last frame, but not at the end.
    assert_eq!(solve(true, &[4, 4, 5]), 4);
    let mut end = LayoutCache::new();
    let mut request = measured_scroll_request(20, 4, &[4, 4]);
    request.root.follow_end = true;
    adapter.solve_incremental(&request, &mut end, &[]).expect("layout at the end");
    let mut grown = measured_scroll_request(20, 4, &[4, 4, 4]);
    grown.root.follow_end = true;
    let grown = adapter.solve_incremental(&grown, &mut end, &[]).expect("grown layout");
    assert_eq!(scroll_rows(&grown, 1), 8);
}

#[test]
fn scroll_owner_at_its_origin_stays_there_when_content_grows_above_the_first_child() {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let fitting = measured_scroll_request(20, 0, &[2, 2]);
    adapter.solve_incremental(&fitting, &mut cache, &[]).expect("fitting layout");
    // A new first child (a heading mounting above the rows) pushes the old rows down.
    let mut grown = measured_scroll_request(20, 0, &[2, 2, 2]);
    grown.root.children.rotate_right(1);
    let grown = adapter.solve_incremental(&grown, &mut cache, &[]).expect("grown layout");
    assert_eq!(grown.placements.all()[0].scroll_offset.rows, 0);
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
    assert_eq!(partial.placements.all().last().expect("overlay placement").rect.x, 2);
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
        assert_eq!(
            grown.placements.all()[0].scroll_offset.rows,
            expected,
            "follow_end={follow_end}"
        );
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

/// A box scrolled to its fifth row, whose first child is an inline box on many lines that
/// `position: relative` moves by `inset`, with `grown` more rows below it.
fn scrolled_inline(inset: LayoutPositionInsets, grown: u32) -> LayoutRequest {
    let mut text = LayoutNode::new(4);
    text.display = LayoutDisplay::Inline;
    let content = "one two three four five six seven eight nine ten eleven twelve thirteen";
    let policy = LayoutTextPolicy { inline: true, ..LayoutTextPolicy::default() };
    text.text = Some(LayoutText { content: content.into(), policy, size: 1, measure: None });
    let mut span = LayoutNode::new(3);
    span.display = LayoutDisplay::Inline;
    span.position = LayoutPosition::Relative;
    span.inset = inset;
    span.push_child(text);
    let mut more = LayoutNode::new(5);
    more.height = LayoutLength::fixed(2 + grown);
    let mut port = LayoutNode::new(2);
    port.display = LayoutDisplay::Block;
    (port.width, port.height) = (LayoutLength::fixed(9), LayoutLength::fixed(4));
    port.overflow_y = Some(LayoutOverflow::Scroll);
    port.scroll.rows = 4;
    port.push_child(span);
    port.push_child(more);
    LayoutRequest::new(LayoutViewport { columns: 30, rows: 12 }, port)
}

#[test]
fn content_that_grows_below_a_relative_inline_box_moves_no_scroll_box() {
    let unset = LayoutPositionInsets::default();
    let insets = [
        unset,
        LayoutPositionInsets { top: LayoutInset::Signed(-1), ..unset },
        LayoutPositionInsets { top: LayoutInset::Fixed(1), ..unset },
        LayoutPositionInsets { bottom: LayoutInset::Fixed(1), ..unset },
        // Of the height of the box that scrolls.
        LayoutPositionInsets { top: LayoutInset::Percent(5_000), ..unset },
    ];
    for inset in insets {
        let (adapter, mut cache) = (LayoutAdapter::new(), LayoutCache::new());
        let named = [LayoutScrollIntent::new(2, 1, ScrollAxis::Rows)];
        let offsets: Vec<u32> = (0..5)
            .map(|grown| {
                let (changed, intents): (&[u64], &[_]) =
                    if grown == 0 { (&[], &named) } else { (&[5], &[]) };
                let request = scrolled_inline(inset, grown);
                let result = adapter
                    .solve_incremental_with_scroll_intents(&request, &mut cache, changed, intents)
                    .expect("layout");
                result.placements.of_node(2).expect("scroll box").scroll_offset.rows
            })
            .collect();
        assert_eq!(offsets, [4; 5], "{inset:?}");
    }
}
