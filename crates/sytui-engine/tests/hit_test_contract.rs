#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    CrossPlaneClipMask, Engine, ExactArea, HitRegion, HitTestIndex, InteractionRect, PaintRect,
    PointerEvents, ScrollOffset, VisualLayer,
};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch, NodeGeneration, NodeId,
    SessionId, TransactionId,
};

fn handle(node: u64, generation: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(generation).expect("generation"),
    )
}

fn region(target: HostHandle, rect: InteractionRect) -> HitRegion {
    HitRegion::new(target, target, rect)
}

fn tree() -> (Engine, HostHandle, HostHandle, HostHandle) {
    let root = handle(1, 1);
    let first = handle(2, 1);
    let second = handle(3, 1);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: first, parent: root },
            Mutation::CreateView { handle: second, parent: root },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("tree");
    (engine, root, first, second)
}

#[test]
fn overlap_uses_layer_paint_order_and_node_tie_break() {
    let mut index = HitTestIndex::new();
    let mut content = region(handle(1, 1), InteractionRect::new(0, 0, 4, 4));
    content.paint_order = 50;
    let mut later = region(handle(2, 1), InteractionRect::new(0, 0, 4, 4));
    later.paint_order = 51;
    index.replace(&[content, later]).expect("regions");
    assert_eq!(index.hit_test(1, 1).expect("hit").expect("target").target(), handle(2, 1));

    let mut same_order = region(handle(3, 1), InteractionRect::new(0, 0, 4, 4));
    same_order.paint_order = 51;
    index
        .replace(&[region(handle(2, 1), InteractionRect::new(0, 0, 4, 4)), same_order])
        .expect("regions");
    assert_eq!(index.hit_test(1, 1).expect("hit").expect("target").target(), handle(3, 1));

    let mut modal = region(handle(4, 1), InteractionRect::new(0, 0, 4, 4));
    modal.layer = VisualLayer::Modal;
    modal.paint_order = 0;
    index
        .replace(&[region(handle(1, 1), InteractionRect::new(0, 0, 4, 4)), modal])
        .expect("regions");
    assert_eq!(index.hit_test(1, 1).expect("hit").expect("target").target(), handle(4, 1));
}

#[test]
fn clipping_owner_span_and_scroll_translation_bound_visible_hit() {
    let target = handle(1, 1);
    let mut clipped = region(target, InteractionRect::new(0, 0, 10, 10));
    clipped.clip_rect = Some(InteractionRect::new(2, 2, 6, 6));
    clipped.owner_span = Some(InteractionRect::new(3, 3, 2, 2));
    clipped.scroll_offset = Some(ScrollOffset::new(1, 1));

    let mut index = HitTestIndex::new();
    index.replace(&[clipped]).expect("region");
    let hit = index.hit_test(3, 3).expect("hit").expect("target");
    assert_eq!(hit.target(), target);
    assert_eq!(hit.visible_rect(), InteractionRect::new(3, 3, 2, 2));
    assert!(index.hit_test(2, 3).expect("miss").is_none());
    assert!(index.hit_test(5, 3).expect("miss").is_none());
}

#[test]
fn disjoint_clip_then_owner_span_stays_empty_without_overflow_error() {
    let target = handle(1, 1);
    let mut clipped = region(target, InteractionRect::new(0, 0, 4, 4));
    clipped.clip_rect = Some(InteractionRect::new(8, 0, 1, 1));
    clipped.owner_span = Some(InteractionRect::new(0, 0, 4, 4));

    let mut index = HitTestIndex::new();
    index.replace(&[clipped]).expect("region");
    assert!(index.hit_test(0, 0).expect("empty intersection").is_none());
}

#[test]
fn modal_scope_allows_active_surface_and_backdrop_only() {
    let background = handle(1, 1);
    let modal = handle(2, 1);
    let backdrop = handle(3, 1);
    let mut background_region = region(background, InteractionRect::new(0, 0, 10, 2));
    background_region.paint_order = 99;
    let mut modal_region = region(modal, InteractionRect::new(0, 0, 10, 2));
    modal_region.layer = VisualLayer::Modal;
    modal_region.modal_scope = Some(modal);
    modal_region.paint_order = 2;
    let mut backdrop_region = region(backdrop, InteractionRect::new(0, 0, 10, 2));
    backdrop_region.layer = VisualLayer::Modal;
    backdrop_region.modal_backdrop = true;
    backdrop_region.paint_order = 1;

    let mut index = HitTestIndex::new();
    index
        .replace(&[background_region.clone(), modal_region, backdrop_region.clone()])
        .expect("regions");
    assert_eq!(index.hit_test(1, 1).expect("hit").expect("target").target(), background);

    index.set_modal_scope(Some(modal));
    assert_eq!(index.hit_test(1, 1).expect("hit").expect("target").target(), modal);

    index.replace(&[background_region, backdrop_region]).expect("regions");
    assert_eq!(index.hit_test(1, 1).expect("hit").expect("target").target(), backdrop);
    index.set_modal_scope(None);
    assert_eq!(index.hit_test(1, 1).expect("hit").expect("target").target(), background);
}

#[test]
fn rounded_modal_corner_falls_through_to_backdrop() {
    let modal = handle(1, 1);
    let backdrop = handle(2, 1);
    let mut modal_region = region(modal, InteractionRect::new(0, 0, 3, 2));
    modal_region.layer = VisualLayer::Modal;
    modal_region.modal_scope = Some(modal);
    modal_region.paint_order = 2;
    modal_region.rounded_mask = Some(
        CrossPlaneClipMask::from_binary_data(
            PaintRect::new(0, 0, 3, 2),
            1,
            1,
            &[0, u8::MAX, 0, u8::MAX, u8::MAX, u8::MAX],
        )
        .expect("rounded mask"),
    );
    let mut backdrop_region = region(backdrop, InteractionRect::new(0, 0, 3, 2));
    backdrop_region.layer = VisualLayer::Modal;
    backdrop_region.modal_backdrop = true;
    backdrop_region.paint_order = 1;

    let mut index = HitTestIndex::new();
    index.replace(&[modal_region, backdrop_region]).expect("regions");
    index.set_modal_scope(Some(modal));

    assert_eq!(index.hit_test(0, 0).expect("corner").expect("backdrop").target(), backdrop);
    assert_eq!(index.hit_test(1, 0).expect("interior").expect("modal").target(), modal);
}

#[test]
fn disabled_and_pointer_events_none_regions_are_transparent() {
    let enabled = handle(1, 1);
    let disabled = handle(2, 1);
    let transparent = handle(3, 1);
    let mut disabled_region = region(disabled, InteractionRect::new(0, 0, 3, 3));
    disabled_region.disabled = true;
    disabled_region.paint_order = 10;
    let mut transparent_region = region(transparent, InteractionRect::new(0, 0, 3, 3));
    transparent_region.pointer_events = PointerEvents::None;
    transparent_region.paint_order = 9;
    let enabled_region = region(enabled, InteractionRect::new(0, 0, 3, 3));

    let mut index = HitTestIndex::new();
    index.replace(&[enabled_region, transparent_region, disabled_region]).expect("regions");
    assert_eq!(index.hit_test(1, 1).expect("hit").expect("target").target(), enabled);
}

#[test]
fn capture_requires_an_eligible_target_and_terminates_when_it_is_hidden() {
    let target = handle(1, 1);
    let mut index = HitTestIndex::new();
    index.replace(&[region(target, InteractionRect::new(0, 0, 3, 2))]).expect("region");
    index.capture(1, target).expect("eligible target capture");
    assert_eq!(index.captured(1), Some(target));
    assert!(
        index
            .resolve_pointer_hit(1, 50, 50, (0, 0))
            .expect("captured hit")
            .expect("captured target")
            .captured()
    );

    let mut hidden = region(target, InteractionRect::new(0, 0, 3, 2));
    hidden.visible = false;
    index.replace(&[hidden]).expect("hidden region");
    assert_eq!(index.captured(1), None);
    assert!(index.capture(1, target).is_err());

    assert!(index.capture(2, handle(2, 1)).is_err());
}

#[test]
fn capture_follows_active_modal_scope_without_leaking_background_state() {
    let background = handle(1, 1);
    let modal = handle(2, 1);
    let mut modal_region = region(modal, InteractionRect::new(2, 0, 2, 1));
    modal_region.modal_scope = Some(modal);
    let mut index = HitTestIndex::new();
    index
        .replace(&[region(background, InteractionRect::new(0, 0, 2, 1)), modal_region])
        .expect("regions");
    index.capture(1, background).expect("background capture");

    index.set_modal_scope(Some(modal));
    assert_eq!(index.captured(1), None);
    assert!(index.capture(2, background).is_err());
    index.capture(3, modal).expect("modal capture");
    assert_eq!(index.captured(3), Some(modal));
}

#[test]
fn replacement_rejects_bounds_atomically() {
    let first = region(handle(1, 1), InteractionRect::new(0, 0, 2, 2));
    let second = region(handle(2, 1), InteractionRect::new(2, 0, 2, 2));
    let mut index = HitTestIndex::with_max_regions(1);
    index.replace(std::slice::from_ref(&first)).expect("initial region");

    index.replace(&[first.clone(), second]).unwrap_err();
    assert_eq!(index.region_count(), 1);
    assert_eq!(index.hit_test(1, 1).expect("old hit").expect("target").target(), handle(1, 1));

    let mut malformed = first;
    malformed.rect = InteractionRect::new(i64::MAX, 0, 1, 1);
    index.replace(&[malformed]).unwrap_err();
    assert_eq!(index.hit_test(1, 1).expect("old hit").expect("target").target(), handle(1, 1));
    index.hit_test(-1, 0).unwrap_err();
}

#[test]
fn rounded_mask_replacement_rejects_oversized_input_before_index_validation() {
    let mut index = HitTestIndex::with_max_regions(1);
    index
        .replace(&[region(handle(1, 1), InteractionRect::new(0, 0, 1, 1))])
        .expect("initial region");
    let mask = CrossPlaneClipMask::from_binary_data(PaintRect::new(0, 0, 1, 1), 1, 1, &[u8::MAX])
        .expect("mask");

    let error = index
        .replace_rounded_masks(&[(0, mask.clone()), (1, mask)])
        .expect_err("oversized replacements are rejected");

    assert_eq!(error.message(), "rounded hit mask limit exceeded: at most 1 replacements");
    assert_eq!(index.region_count(), 1);
    assert_eq!(index.hit_test(0, 0).expect("old hit").expect("target").target(), handle(1, 1));
}

#[test]
fn rounded_mask_duplicate_error_precedes_absent_region_error() {
    let mut index = HitTestIndex::with_max_regions(2);
    index
        .replace(&[region(handle(1, 1), InteractionRect::new(0, 0, 1, 1))])
        .expect("initial region");
    let mask = CrossPlaneClipMask::from_binary_data(PaintRect::new(0, 0, 1, 1), 1, 1, &[u8::MAX])
        .expect("mask");

    let error = index
        .replace_rounded_masks(&[(usize::MAX, mask.clone()), (usize::MAX, mask)])
        .expect_err("duplicate indices are rejected first");

    assert_eq!(error.message(), "rounded hit mask regions must be unique");
}

#[test]
fn rounded_mask_replacement_rejects_absent_regions_atomically() {
    let target = handle(1, 1);
    let mut index = HitTestIndex::with_max_regions(2);
    index.replace(&[region(target, InteractionRect::new(0, 0, 1, 1))]).expect("initial region");
    let mask =
        CrossPlaneClipMask::from_binary_data(PaintRect::new(0, 0, 1, 1), 1, 1, &[0]).expect("mask");

    let error = index.replace_rounded_masks(&[(1, mask)]).expect_err("absent region is rejected");

    assert_eq!(error.message(), "rounded hit mask region is absent from the retained index");
    assert_eq!(index.hit_test(0, 0).expect("old hit").expect("target").target(), target);
}

#[test]
fn rounded_mask_replacement_preserves_hit_coverage() {
    let target = handle(1, 1);
    let mut index = HitTestIndex::new();
    index.replace(&[region(target, InteractionRect::new(0, 0, 2, 1))]).expect("initial region");
    let mask =
        CrossPlaneClipMask::from_binary_data(PaintRect::new(0, 0, 2, 1), 1, 1, &[u8::MAX, 0])
            .expect("mask");

    assert!(index.replace_rounded_masks(&[(0, mask)]).expect("mask replacement"));

    assert_eq!(index.hit_test(0, 0).expect("retained hit").expect("target").target(), target);
    assert!(index.hit_test(1, 0).expect("clipped hit").is_none());
}

#[test]
fn engine_rejects_stale_regions_and_releases_capture_on_delete_and_reuse() {
    let (mut engine, root, first, _second) = tree();
    let mut first_region = region(first, InteractionRect::new(0, 0, 3, 3));
    first_region.owner = root;
    engine.replace_hit_regions(&[first_region.clone()]).expect("region");
    engine.capture_pointer(1, first).expect("capture");
    assert_eq!(engine.captured_pointer(1), Some(first));

    engine
        .apply_batch(
            &MutationBatch::new(
                CURRENT_PROTOCOL_REVISION,
                vec![
                    Mutation::Delete { handle: first },
                    Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
                ],
            )
            .expect("delete batch"),
        )
        .expect("delete");
    assert_eq!(engine.captured_pointer(1), None);
    assert_eq!(engine.hit_region_count(), 0);
    assert!(engine.hit_test(1, 1).expect("no stale hit").is_none());

    let reused = handle(first.node().get(), 2);
    engine
        .apply_batch(
            &MutationBatch::new(
                CURRENT_PROTOCOL_REVISION,
                vec![
                    Mutation::CreateView { handle: reused, parent: root },
                    Mutation::Commit { transaction: TransactionId::new(3).expect("transaction") },
                ],
            )
            .expect("reuse batch"),
        )
        .expect("reuse");
    engine.replace_hit_regions(&[first_region]).unwrap_err();
    engine
        .replace_hit_regions(&[region(reused, InteractionRect::new(0, 0, 3, 3))])
        .expect("new generation region");
    assert!(engine.capture_pointer(1, first).is_err());
    engine.capture_pointer(1, reused).expect("new capture");
    assert_eq!(engine.release_pointer_capture(1), Some(reused));
    assert_eq!(engine.captured_pointer(1), None);
}

#[test]
fn pointer_resolution_prefers_capture_then_modal_hit_owner() {
    let (mut engine, root, first, second) = tree();
    let mut first_region = region(first, InteractionRect::new(0, 0, 2, 2));
    first_region.owner = root;
    let mut second_region = region(second, InteractionRect::new(2, 0, 2, 2));
    second_region.owner = root;
    engine.replace_hit_regions(&[first_region, second_region]).expect("regions");
    assert_eq!(engine.resolve_pointer_target(1, 3, 1).expect("hit"), Some(second));
    engine.capture_pointer(1, first).expect("capture");
    assert_eq!(engine.resolve_pointer_target(1, 99, 99).expect("capture"), Some(first));
}

fn actionable_region(target: u64, rect: InteractionRect, paint_order: u64) -> HitRegion {
    let mut hit = region(handle(target, 1), rect);
    hit.actionable = true;
    hit.paint_order = paint_order;
    hit
}

#[test]
fn the_topmost_region_takes_the_pointer_from_an_actionable_one_beneath() {
    let rect = InteractionRect::new(0, 0, 4, 1);
    let mut cover = region(handle(3, 1), rect);
    cover.paint_order = 9;
    let mut index = HitTestIndex::new();
    index.replace(&[actionable_region(2, rect, 1), cover.clone()]).expect("regions");
    let hit = index.hit_test(1, 0).expect("hit").expect("target");
    assert_eq!(hit.target(), handle(3, 1));
    assert!(!hit.actionable());
    assert!(hit.selection_start_allowed());

    cover.pointer_events = PointerEvents::None;
    index.replace(&[actionable_region(2, rect, 1), cover]).expect("regions");
    assert_eq!(index.hit_test(1, 0).expect("hit").expect("target").target(), handle(2, 1));
}

#[test]
fn a_hairline_takes_a_cell_only_from_a_pointer_that_is_on_it() {
    let rect = InteractionRect::new(0, 0, 4, 1);
    let area = |top, bottom| ExactArea { left: 0, top, right: 4 * 256, bottom };
    let mut button = actionable_region(2, rect, 1);
    button.exact = Some(area(0, 256));
    let mut line = region(handle(3, 1), rect);
    line.paint_order = 9;
    line.exact = Some(area(244, 256));
    let mut index = HitTestIndex::new();
    index.replace(&[button.clone(), line.clone()]).expect("regions");
    let target = |index: &HitTestIndex, offset| {
        index.hit_test_within(1, 0, offset).expect("hit").map(|hit| hit.target())
    };
    assert_eq!(target(&index, (0, 0)), Some(handle(2, 1)));
    assert_eq!(target(&index, (128, 128)), Some(handle(2, 1)));
    assert_eq!(target(&index, (128, 250)), Some(handle(3, 1)));

    // Nothing else fills the cell.
    index.replace(std::slice::from_ref(&line)).expect("regions");
    assert_eq!(target(&index, (0, 0)), Some(handle(3, 1)));

    // Half of the cell is not a hairline, and a handler keeps a thin area reachable.
    let mut half = line.clone();
    half.exact = Some(area(128, 256));
    index.replace(&[button.clone(), half]).expect("regions");
    assert_eq!(target(&index, (0, 0)), Some(handle(3, 1)));
    line.actionable = true;
    index.replace(&[button, line]).expect("regions");
    assert_eq!(target(&index, (0, 0)), Some(handle(3, 1)));
}

#[test]
fn a_higher_layer_blocks_an_actionable_region() {
    let rect = InteractionRect::new(0, 0, 4, 1);
    let mut backdrop = region(handle(4, 1), rect);
    backdrop.layer = VisualLayer::Modal;
    let mut index = HitTestIndex::new();
    index.replace(&[actionable_region(2, rect, 9), backdrop]).expect("regions");
    let hit = index.hit_test(1, 0).expect("hit").expect("target");
    assert_eq!(hit.target(), handle(4, 1));
    assert!(hit.selection_start_allowed());
}

#[test]
fn selection_start_is_blocked_inside_actionables_and_allowed_in_plain_text() {
    let mut index = HitTestIndex::new();
    index
        .replace(&[
            actionable_region(2, InteractionRect::new(0, 0, 3, 1), 1),
            region(handle(3, 1), InteractionRect::new(3, 0, 3, 1)),
        ])
        .expect("regions");
    assert!(!index.hit_test(1, 0).expect("hit").expect("button").selection_start_allowed());
    assert!(index.hit_test(4, 0).expect("hit").expect("text").selection_start_allowed());
}

/// A one-cell control at (10, 5) inside a parent covering (0, 0, 40, 20), grown to a 6 by 3 cell target.
fn slop_control(target: u64, rect: InteractionRect, paint_order: u64) -> HitRegion {
    let slop = actionable_region(target, rect, paint_order)
        .hit_slop_area(6, 3, InteractionRect::new(0, 0, 40, 20))
        .expect("slop");
    let mut control = actionable_region(target, rect, paint_order);
    control.slop = Some(slop);
    control
}

#[test]
fn hit_slop_area_grows_evenly_and_clips_to_the_parent() {
    let control = actionable_region(2, InteractionRect::new(10, 5, 1, 1), 2);
    let area = |bounds| control.hit_slop_area(6, 3, bounds).expect("slop");
    assert_eq!(area(InteractionRect::new(0, 0, 40, 20)), InteractionRect::new(8, 4, 6, 3));
    assert_eq!(area(InteractionRect::new(9, 5, 40, 20)), InteractionRect::new(9, 5, 5, 2));
    let wide = actionable_region(2, InteractionRect::new(10, 5, 8, 1), 2);
    let kept = wide.hit_slop_area(6, 3, InteractionRect::new(0, 0, 40, 20)).expect("slop");
    assert_eq!(kept, InteractionRect::new(10, 4, 8, 3));
}

#[test]
fn a_click_outside_a_control_but_inside_its_slop_hits_the_control() {
    let mut index = HitTestIndex::new();
    let mut parent = region(handle(1, 1), InteractionRect::new(0, 0, 40, 20));
    parent.paint_order = 1;
    index.replace(&[parent, slop_control(2, InteractionRect::new(10, 5, 1, 1), 2)]).expect("index");

    for (column, row) in [(8, 4), (13, 6), (10, 4), (12, 5)] {
        let hit = index.hit_test(column, row).expect("hit").expect("target");
        assert_eq!(hit.target(), handle(2, 1), "({column}, {row})");
    }
    for (column, row) in [(7, 5), (14, 5), (10, 3), (10, 7)] {
        let hit = index.hit_test(column, row).expect("hit").expect("target");
        assert_eq!(hit.target(), handle(1, 1), "({column}, {row})");
    }
}

#[test]
fn a_pointer_inside_a_shared_gap_goes_to_the_nearer_control() {
    let mut index = HitTestIndex::new();
    index
        .replace(&[
            slop_control(2, InteractionRect::new(10, 5, 1, 1), 2),
            slop_control(3, InteractionRect::new(10, 7, 1, 1), 3),
        ])
        .expect("index");
    let target = |offset| {
        index.hit_test_within(10, 6, (128, offset)).expect("hit").expect("target").target()
    };
    assert_eq!(target(16), handle(2, 1));
    assert_eq!(target(240), handle(3, 1));
    // Known only to the cell: the control painted later keeps it.
    assert_eq!(target(0), handle(3, 1));
}

#[test]
fn a_sibling_visible_bounds_win_over_a_neighbours_slop() {
    let mut index = HitTestIndex::new();
    let mut parent = region(handle(1, 1), InteractionRect::new(0, 0, 40, 20));
    parent.paint_order = 1;
    // The sibling is painted before the slop owner and sits inside its slop area.
    index
        .replace(&[
            parent,
            actionable_region(3, InteractionRect::new(12, 5, 1, 1), 2),
            slop_control(2, InteractionRect::new(10, 5, 1, 1), 3),
        ])
        .expect("index");
    assert_eq!(index.hit_test(12, 5).expect("hit").expect("target").target(), handle(3, 1));
    assert_eq!(index.hit_test(11, 5).expect("hit").expect("target").target(), handle(2, 1));
    assert_eq!(index.hit_test(9, 5).expect("hit").expect("target").target(), handle(2, 1));
}

#[test]
fn plain_text_beside_a_control_keeps_its_clicks_from_the_slop() {
    let mut index = HitTestIndex::new();
    let mut parent = region(handle(1, 1), InteractionRect::new(0, 0, 40, 20));
    parent.paint_order = 1;
    let mut text = region(handle(3, 1), InteractionRect::new(10, 4, 5, 1));
    text.paint_order = 2;
    index
        .replace(&[parent, text, slop_control(2, InteractionRect::new(10, 5, 1, 1), 3)])
        .expect("index");
    assert_eq!(index.hit_test(10, 4).expect("hit").expect("target").target(), handle(3, 1));
    assert_eq!(index.hit_test(10, 5).expect("hit").expect("target").target(), handle(2, 1));
    assert_eq!(index.hit_test(10, 6).expect("hit").expect("target").target(), handle(2, 1));
}

#[test]
fn overlapping_slops_go_to_the_nearer_control() {
    let mut index = HitTestIndex::new();
    index
        .replace(&[
            slop_control(2, InteractionRect::new(10, 5, 1, 1), 2),
            slop_control(3, InteractionRect::new(14, 5, 1, 1), 3),
        ])
        .expect("index");
    assert_eq!(index.hit_test(11, 5).expect("hit").expect("target").target(), handle(2, 1));
    assert_eq!(index.hit_test(13, 5).expect("hit").expect("target").target(), handle(3, 1));
}

#[test]
fn a_region_with_parts_is_hit_on_them_and_not_between() {
    // Two lines: columns 6..10 of the first row, 0..3 of the second.
    let (link, text) = (handle(2, 1), handle(3, 1));
    let mut region = HitRegion::new(link, link, InteractionRect::new(5, 2, 10, 2));
    region.paint_order = 1;
    region.actionable = true;
    region.parts = Some(vec![InteractionRect::new(6, 0, 4, 1), InteractionRect::new(0, 1, 3, 1)]);
    // The area a coarse pointer may miss it by does not bring the gap back.
    region.slop = Some(InteractionRect::new(4, 1, 12, 4));
    let block = HitRegion::new(text, text, InteractionRect::new(0, 0, 20, 6));
    let mut index = HitTestIndex::new();
    index.replace(&[block, region]).expect("regions");
    let target = |column, row| {
        index.hit_test(column, row).expect("hit test").map(|hit| hit.target().node().get())
    };
    assert_eq!([target(10, 2), target(11, 2), target(14, 2)], [Some(3), Some(2), Some(2)]);
    assert_eq!([target(5, 3), target(7, 3), target(8, 3)], [Some(2), Some(2), Some(3)]);
}

#[test]
fn a_region_drawn_between_cells_is_hit_on_its_own_area_when_the_point_is_known() {
    let mut index = HitTestIndex::new();
    let mut square = region(handle(2, 1), InteractionRect::new(1, 0, 2, 1));
    square.exact = Some(ExactArea { left: 200, top: 0, right: 700, bottom: 200 });
    index.replace(&[square]).expect("index");
    let hit = |column, offset| index.hit_test_within(column, 0, offset).expect("hit").is_some();
    // Past the cells the square rounds to, and short of their end.
    assert!(hit(0, (200, 1)));
    assert!(!hit(0, (199, 1)));
    assert!(hit(2, (187, 1)));
    assert!(!hit(2, (188, 1)));
    assert!(!hit(1, (128, 200)));
    // Known only to the cell: the cells decide.
    assert!(hit(2, (0, 0)) && !hit(0, (0, 0)));
}

#[test]
fn a_box_of_which_an_edge_shows_a_part_of_a_cell_is_hit_there() {
    let mut index = HitTestIndex::new();
    // Rows of 16 pixels in cells of 22, scrolled by one cell: ten pixels of the first show.
    let area = |top, bottom| Some(ExactArea { left: 0, top, right: 1024, bottom });
    let mut first = region(handle(2, 1), InteractionRect::new(0, -1, 4, 1));
    first.clip_rect = Some(InteractionRect::new(0, 0, 4, 1));
    first.exact = area(0, 116);
    let mut second = region(handle(3, 1), InteractionRect::new(0, 0, 4, 1));
    second.exact = area(116, 302);
    index.replace(&[first, second]).expect("index");
    let hit = |row, offset| {
        let hit = index.hit_test_within(1, row, offset).expect("hit");
        hit.map(|hit| hit.target().node().get())
    };
    assert_eq!([hit(0, (128, 1)), hit(0, (128, 115))], [Some(2), Some(2)]);
    assert_eq!([hit(0, (128, 116)), hit(1, (128, 45))], [Some(3), Some(3)]);
    // Known only to the cell: it is the row's that fills it.
    assert_eq!(hit(0, (0, 0)), Some(3));

    index.capture(1, handle(2, 1)).expect("a box in part on screen takes the pointer");
    let captured = index.resolve_pointer_hit(1, 3, 5, (128, 128)).expect("hit").expect("capture");
    assert!(captured.captured() && captured.target() == handle(2, 1));
    assert_eq!(captured.visible_rect(), InteractionRect::new(0, 0, 4, 1));
}
