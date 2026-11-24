use std::collections::BTreeSet;

use sytui_engine::{
    LayoutPlacement, LayoutRect, LayoutResult, LayoutScroll, LayoutScrollAxes, LayoutSize,
    LayoutViewport, LayoutVisibleChildAnchor,
};

use crate::{NativeInteractionGeometry, TargetBinding};

const ITEMS: u64 = 40;

fn rect(y: i32, height: u32) -> LayoutRect {
    LayoutRect { x: 0, y, width: 20, height }
}

/// `rect` cut to the rows of `clip`; every rectangle here spans the same columns.
fn clipped(rect: LayoutRect, clip: LayoutRect) -> Option<LayoutRect> {
    let top = rect.y.max(clip.y);
    let bottom = (rect.y + rect.height.cast_signed()).min(clip.y + clip.height.cast_signed());
    (bottom > top).then(|| LayoutRect { y: top, height: (bottom - top).cast_unsigned(), ..rect })
}

fn placement(
    id: u64,
    owner_id: Option<u64>,
    rect: LayoutRect,
    clip: LayoutRect,
) -> LayoutPlacement {
    let clipped = clipped(rect, clip);
    LayoutPlacement {
        id,
        generation: 1,
        owner_id,
        rect,
        content_rect: rect,
        clipped_rect: clipped,
        inherited_clip: Some(clip),
        scroll_extent: LayoutSize { width: rect.width, height: rect.height },
        scroll_offset: LayoutScroll::default(),
        scroll_axes: LayoutScrollAxes::default(),
        visible: clipped.is_some(),
        is_overlay: false,
        cell_fallback: false,
        text_lead: None,
        z_index: 0,
        source_order: 0,
    }
}

/// A root holding a list of one-row items; `list_height` clips the items and `grown` is an item
/// laid out two rows tall.
fn document(list_height: u32, grown: Option<u64>) -> LayoutResult {
    let viewport = rect(0, 50);
    let list = rect(0, list_height);
    let mut placements =
        vec![placement(1, None, viewport, viewport), placement(2, Some(1), list, viewport)];
    let mut row = 0;
    for id in 3..3 + ITEMS {
        let height = if grown == Some(id) { 2 } else { 1 };
        placements.push(placement(id, Some(2), rect(row, height), list));
        row += i32::try_from(height).expect("small height");
    }
    for (order, placement) in placements.iter_mut().enumerate() {
        placement.source_order = order;
    }
    LayoutResult {
        viewport: LayoutViewport { columns: 20, rows: 50 },
        placements,
        active_conditions: Vec::new(),
    }
}

/// Every node but the root, which then has no hit region.
fn bindings() -> Vec<TargetBinding> {
    (2..3 + ITEMS)
        .map(|id| TargetBinding { public_node: id + 1000, native_node: id, generation: 1 })
        .collect()
}

/// The full assembly of `layout`, the geometry a patch must reproduce.
fn assembled(layout: &LayoutResult) -> NativeInteractionGeometry {
    NativeInteractionGeometry::from_layout(layout, &[], 1, 1, 1, 1, (&BTreeSet::new(), &[]))
        .expect("layout geometry")
        .bind_targets(&bindings(), &[])
        .expect("bound geometry")
}

fn patched(
    base: &NativeInteractionGeometry,
    layout: &LayoutResult,
) -> Option<super::GeometryPatch> {
    base.patched(layout, &[], base.witness.clone())
}

fn assert_reproduces(base: &NativeInteractionGeometry, layout: &LayoutResult) -> Vec<usize> {
    let patch = patched(base, layout).expect("a move patches");
    let full = assembled(layout);
    assert_eq!(patch.geometry.placements, full.placements);
    assert_eq!(patch.geometry.hit_regions, full.hit_regions);
    assert_eq!(patch.geometry.geometry_hash, full.geometry_hash);
    let differing = (0..full.hit_regions.len())
        .filter(|index| full.hit_regions[*index] != base.hit_regions[*index])
        .collect::<Vec<_>>();
    assert_eq!(patch.moved_regions, differing);
    differing
}

#[test]
fn a_grown_item_patches_to_the_full_assembly() {
    let base = assembled(&document(30, None));
    let moved = assert_reproduces(&base, &document(30, Some(40)));
    // The grown item (the root has no region) and the items under it moved; the ones above did not.
    assert_eq!(moved.first(), Some(&38));
}

#[test]
fn an_owner_moving_its_clip_moves_every_owned_span() {
    let base = assembled(&document(30, None));
    let moved = assert_reproduces(&base, &document(20, None));
    assert!(moved.contains(&0), "the list itself moved");
    assert!(moved.contains(&1), "an item the list still shows spans its smaller clip");
}

#[test]
fn an_unmoved_layout_patches_to_the_same_geometry() {
    let layout = document(30, None);
    let moved = assert_reproduces(&assembled(&layout), &layout);
    assert_eq!(moved, Vec::<usize>::new());
}

#[test]
fn a_replaced_node_or_a_wide_move_is_left_to_the_full_assembly() {
    let base = assembled(&document(30, None));
    let mut replaced = document(30, None);
    replaced.placements[5].generation = 2;
    assert!(patched(&base, &replaced).is_none());
    let mut removed = document(30, None);
    removed.placements.pop();
    assert!(patched(&base, &removed).is_none());
    // Growing the first item moves every item under it, more than a patch is worth.
    assert!(patched(&base, &document(30, Some(3))).is_none());
}

/// `ITEMS` one-row items in a ten-row list scrolled `offset` rows, and the anchor the list holds.
fn scrolled(offset: u32) -> (LayoutResult, [LayoutVisibleChildAnchor; 1]) {
    let mut layout = document(10, None);
    let list_rect = rect(0, 10);
    let offset_rows = i32::try_from(offset).expect("small offset");
    for placement in layout.placements.iter_mut().skip(2) {
        let moved = LayoutRect { y: placement.rect.y - offset_rows, ..placement.rect };
        *placement = LayoutPlacement {
            rect: moved,
            content_rect: moved,
            clipped_rect: clipped(moved, list_rect),
            visible: clipped(moved, list_rect).is_some(),
            ..*placement
        };
    }
    let list = &mut layout.placements[1];
    list.scroll_offset = LayoutScroll { columns: 0, rows: offset };
    list.scroll_axes = LayoutScrollAxes { columns: false, rows: true };
    let anchor = LayoutVisibleChildAnchor {
        owner_id: 2,
        owner_generation: 1,
        child_id: 3 + u64::from(offset),
        child_generation: 1,
        intra_child_row: 0,
        viewport_row: 0,
    };
    (layout, [anchor])
}

fn assembled_scrolled(offset: u32) -> NativeInteractionGeometry {
    let (layout, anchors) = scrolled(offset);
    NativeInteractionGeometry::from_layout(&layout, &anchors, 1, 1, 1, 1, (&BTreeSet::new(), &[]))
        .expect("layout geometry")
        .bind_targets(&bindings(), &[])
        .expect("bound geometry")
}

#[test]
fn a_scrolled_list_reports_the_items_out_of_view_where_no_scroll_moves_them() {
    let (near_layout, _) = scrolled(5);
    let (far_layout, _) = scrolled(6);
    let near = assembled_scrolled(5);
    let far = assembled_scrolled(6);
    let item = |geometry: &NativeInteractionGeometry, id: u64| {
        geometry.placements.iter().find(|placement| placement.native_node.get() == id).copied()
    };
    // Item 30 is far below the list at either offset: its record is the same.
    assert!(!near_layout.placements[29].visible && !far_layout.placements[29].visible);
    assert_eq!(item(&near, 30).expect("item"), item(&far, 30).expect("item"));
    // Item 8 is in view at offset 5 and above the list at offset 6: its record changes.
    assert!(near_layout.placements[7].visible && !far_layout.placements[7].visible);
    assert_ne!(item(&near, 8).expect("item"), item(&far, 8).expect("item"));
}

#[test]
fn a_scroll_by_a_row_patches_the_items_that_cross_the_edge_and_the_changed_anchor() {
    let base = assembled_scrolled(5);
    let (layout, anchors) = scrolled(6);
    let patch = base.patched(&layout, &anchors, base.witness.clone()).expect("a scroll patches");
    let full = assembled_scrolled(6);
    assert_eq!(patch.geometry.placements, full.placements);
    assert_eq!(patch.geometry.hit_regions, full.hit_regions);
    // The list, the item that left and the item that entered, not the other ~35 items.
    assert!(patch.moved_regions.len() <= 14, "{} regions moved", patch.moved_regions.len());
}
