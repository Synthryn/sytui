use std::collections::BTreeSet;

use sytui_engine::{
    LayoutPlacement, LayoutRect, LayoutResult, LayoutScroll, LayoutScrollAxes, LayoutSize,
    LayoutViewport,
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
        user_scroll_axes: LayoutScrollAxes::default(),
        scroll_style: sytui_engine::LayoutScrollStyle::default(),
        padding: sytui_engine::LayoutInsets::default(),
        visible: clipped.is_some(),
        is_overlay: false,
        cell_fallback: false,
        paint_lift: 0,
        column_shift: 0,
        row_shift: 0,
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
        placements: placements.into(),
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
    NativeInteractionGeometry::from_layout((layout, None), &[], 1, 1, 1, 1, (&BTreeSet::new(), &[]))
        .expect("layout geometry")
        .bind_targets(&bindings(), &[])
        .expect("bound geometry")
}

fn patched(
    base: &NativeInteractionGeometry,
    layout: &LayoutResult,
) -> Option<super::GeometryPatch> {
    base.patched((layout, None), &[], base.witness.clone())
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
    let mut placements = replaced.placements.to_vec();
    placements[5].generation = 2;
    replaced.placements = placements.into();
    assert!(patched(&base, &replaced).is_none());
    let mut removed = document(30, None);
    removed.placements = removed.placements[..removed.placements.len() - 1].to_vec().into();
    assert!(patched(&base, &removed).is_none());
    // Resizing every item is a change of each, which more than a patch is worth.
    let mut resized = document(30, None);
    let mut placements = resized.placements.to_vec();
    for item in &mut placements[2..] {
        item.rect.width = 10;
        item.content_rect.width = 10;
    }
    resized.placements = placements.into();
    assert!(patched(&base, &resized).is_none());
}

#[test]
fn a_uniform_shift_patches_however_many_items_it_moves() {
    let base = assembled(&document(30, None));
    let list = rect(0, 30);
    let mut layout = document(30, None);
    let mut placements = layout.placements.to_vec();
    for (index, id) in (3..3 + ITEMS).enumerate() {
        let row = i32::try_from(index).expect("small index") - 1;
        placements[index + 2] = LayoutPlacement {
            source_order: index + 2,
            ..placement(id, Some(2), rect(row, 1), list)
        };
    }
    layout.placements = placements.into();
    // Every item moved a row, far more than the budget, but only the first and the one scrolled
    // into the list differ otherwise.
    let moved = assert_reproduces(&base, &layout);
    assert!(moved.len() > 40 / 8 + 16);
}
