use super::*;

/// A `width` x `height` surface at `(x, y)`, opaque everywhere or only on its outermost pixels.
fn surface(
    plan: &mut KittyFramePlan,
    id: u64,
    z_index: i32,
    (x, y, width, height): (i32, i32, u32, u32),
    ring_only: bool,
) {
    let rect = ClipRect::new(x, y, width, height);
    let rgba = (0..height)
        .flat_map(|row| (0..width).map(move |column| (column, row)))
        .flat_map(|(column, row)| {
            let edge = column == 0 || row == 0 || column == width - 1 || row == height - 1;
            [1, 2, 3, if ring_only && !edge { 0 } else { 255 }]
        })
        .collect::<Vec<_>>()
        .into();
    plan.resources.push(KittyFrameResource { id, generation: 1, width, height, rgba });
    plan.placements.push(KittyFramePlacement {
        id,
        resource_id: id,
        resource_generation: 1,
        destination: rect,
        visible_destination: Some(rect),
        crop: None,
        z_index,
        source_order: id,
        alpha: 255,
        text_layer: crate::PlacementTextLayer::BelowText,
    });
}

#[test]
fn a_frame_left_to_cells_takes_only_the_surfaces_under_its_ring_with_it() {
    let mut plan = bridge_plan(ClipRect::new(0, 0, 8, 16), None);
    plan.resources.clear();
    plan.placements.clear();
    // A field inside the frame, a field on its border, and the frame's ring over the window.
    surface(&mut plan, 1, 0, (16, 32, 8, 16), false);
    surface(&mut plan, 2, 0, (0, 32, 8, 16), false);
    surface(&mut plan, 3, 20, (0, 0, 80, 80), true);
    let mut bridge = KittyFrameBridge::new();
    // Room for the fields, not for the ring.
    bridge.resource_budget.quota = 2 * 8 * 16 * 4;
    assert_eq!(bridge.deferred_source_orders(&plan), BTreeSet::from([2, 3]));
}
