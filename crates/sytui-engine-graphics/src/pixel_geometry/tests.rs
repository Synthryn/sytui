use super::*;
use crate::{LayoutAdapter, LayoutAxis, LayoutLength, LayoutNode, LayoutRequest};
use crate::{LayoutPlacement, LayoutRect, LayoutResult, LayoutViewport, PixelDimensions};

fn layout(viewport: LayoutViewport, placements: Vec<LayoutPlacement>) -> LayoutResult {
    LayoutResult { viewport, placements: placements.into(), active_conditions: Vec::new() }
}

fn placement(id: u64, rect: LayoutRect) -> LayoutPlacement {
    LayoutPlacement {
        id,
        generation: 1,
        owner_id: None,
        rect,
        content_rect: rect,
        clipped_rect: Some(rect),
        inherited_clip: Some(rect),
        scroll_extent: crate::LayoutSize { width: rect.width, height: rect.height },
        scroll_offset: crate::LayoutScroll::default(),
        scroll_axes: crate::LayoutScrollAxes::default(),
        user_scroll_axes: crate::LayoutScrollAxes::default(),
        scroll_style: crate::LayoutScrollStyle::default(),
        padding: crate::LayoutInsets::default(),
        visible: rect.width > 0 && rect.height > 0,
        is_overlay: false,
        cell_fallback: false,
        text_lead: None,
        paint_lift: 0,
        column_shift: 0,
        row_shift: 0,
        z_index: 0,
        source_order: 0,
    }
}

fn generation(session: u64, route: &str, resize: u64) -> PixelGeometryGeneration {
    PixelGeometryGeneration::new(session, route, resize).expect("bounded generation")
}

fn witness(
    viewport: LayoutViewport,
    cell_width: u32,
    cell_height: u32,
    generation: &PixelGeometryGeneration,
) -> PixelGeometryWitness {
    let cell = PixelGeometryEvidence::observed(
        PixelDimensions::try_new(cell_width, cell_height).expect("positive cell dimensions"),
        generation.clone(),
    );
    let window = PixelGeometryEvidence::observed(
        PixelDimensions::try_new(viewport.columns * cell_width, viewport.rows * cell_height)
            .expect("positive window dimensions"),
        generation.clone(),
    );
    PixelGeometryWitness::try_new(viewport, generation.clone(), cell, window)
        .expect("consistent geometry witness")
}

fn solve(viewport: LayoutViewport, children: Vec<LayoutNode>) -> LayoutResult {
    let mut root = LayoutNode::new(1);
    root.direction = LayoutAxis::Row;
    root.width = LayoutLength::fixed(viewport.columns);
    root.height = LayoutLength::fixed(viewport.rows);
    root.set_children(children);
    LayoutAdapter::new()
        .solve(&LayoutRequest::new(viewport, root))
        .expect("pixel geometry fixture should solve")
}

#[test]
fn maps_layout_edges_to_exact_device_boundaries() {
    let viewport = LayoutViewport { columns: 5, rows: 3 };
    let generation = generation(4, "pty-1", 0);
    let result =
        layout(viewport, vec![placement(1, LayoutRect { x: 1, y: 1, width: 3, height: 1 })]);
    let observed = witness(viewport, 8, 16, &generation);
    let pixels = PixelGeometry::from_observed(&result, Some(&observed), &generation)
        .expect("projection should succeed")
        .expect("observed witness should enable projection");

    assert_eq!(
        pixels.bounds(),
        PixelBounds {
            logical: LayoutRect { x: 0, y: 0, width: 5, height: 3 },
            device: PixelRect { x: 0, y: 0, width: 40, height: 48 },
        }
    );
    assert_eq!(
        pixels.placements()[0].rect().device(),
        PixelRect { x: 8, y: 16, width: 24, height: 16 }
    );
}

#[test]
fn nested_edges_share_the_parent_boundary() {
    let viewport = LayoutViewport { columns: 7, rows: 2 };
    let generation = generation(4, "pty-1", 0);
    let result = layout(
        viewport,
        vec![
            placement(1, LayoutRect { x: 1, y: 0, width: 5, height: 2 }),
            placement(2, LayoutRect { x: 3, y: 0, width: 2, height: 1 }),
        ],
    );
    let observed = witness(viewport, 7, 11, &generation);
    let pixels = map_layout_to_pixels(&result, Some(&observed), &generation)
        .expect("nested projection should succeed")
        .expect("nested witness should enable projection");
    let parent = pixels.placements()[0].rect().device();
    let child = pixels.placements()[1].rect().device();
    assert_eq!(parent.x() + 2 * 7, child.x());
    assert_eq!(child.x() + i32::try_from(child.width()).expect("test pixels fit"), 35);
}

#[test]
fn missing_or_stale_witness_disables_projection_without_partial_output() {
    let viewport = LayoutViewport { columns: 10, rows: 4 };
    let result =
        layout(viewport, vec![placement(1, LayoutRect { x: 0, y: 0, width: 10, height: 4 })]);
    let current = generation(4, "pty-1", 0);
    assert_eq!(
        PixelGeometry::from_observed(&result, None, &current).expect("missing witness is safe"),
        None
    );
    let stale = generation(3, "pty-1", 0);
    let stale_witness = witness(viewport, 8, 16, &stale);
    assert_eq!(
        PixelGeometry::from_observed(&result, Some(&stale_witness), &current)
            .expect("stale witness is safe"),
        None
    );
    let resize_current = generation(4, "pty-1", 1);
    let same_size_stale = witness(viewport, 8, 16, &current);
    assert_eq!(
        PixelGeometry::from_observed(&result, Some(&same_size_stale), &resize_current)
            .expect("same-size stale witness is safe"),
        None
    );
}

#[test]
fn declaration_only_and_mixed_generation_evidence_are_rejected() {
    let viewport = LayoutViewport { columns: 2, rows: 1 };
    let current = generation(4, "pty-1", 0);
    let dimensions = PixelDimensions::try_new(8, 16).expect("positive dimensions");
    let declared = PixelGeometryEvidence::new(
        dimensions,
        PixelGeometryConfidence::Declared,
        PixelGeometryEvidenceSource::Configuration,
        current.clone(),
    );
    let observed = PixelGeometryEvidence::observed(
        PixelDimensions::try_new(16, 16).expect("positive dimensions"),
        current.clone(),
    );
    assert_eq!(
        PixelGeometryWitness::try_new(viewport, current.clone(), declared, observed)
            .expect_err("declaration-only evidence must not enable output")
            .kind(),
        PixelGeometryErrorKind::InvalidWitness
    );
    let stale = generation(4, "pty-1", 1);
    let cell = PixelGeometryEvidence::observed(dimensions, current);
    let window = PixelGeometryEvidence::observed(
        PixelDimensions::try_new(16, 16).expect("positive dimensions"),
        stale,
    );
    assert_eq!(
        PixelGeometryWitness::try_new(viewport, generation(4, "pty-1", 0), cell, window)
            .expect_err("mixed generations must not enable output")
            .kind(),
        PixelGeometryErrorKind::InvalidWitness
    );
}

#[test]
fn zero_dimensions_are_rejected_before_witness_construction() {
    assert_eq!(
        PixelDimensions::try_new(0, 16).expect_err("zero dimensions must be rejected").kind(),
        crate::EngineErrorKind::InvalidInput
    );
}

#[test]
fn zero_viewports_are_rejected_before_projection() {
    let result = layout(LayoutViewport { columns: 0, rows: 1 }, vec![]);
    let generation = generation(4, "pty-1", 0);
    assert_eq!(
        map_layout_to_pixels(&result, None, &generation)
            .expect_err("invalid viewport must be rejected")
            .kind(),
        PixelGeometryErrorKind::InvalidLayout
    );
}

#[test]
fn projected_wide_glyph_box_covers_both_cells() {
    let viewport = LayoutViewport { columns: 4, rows: 1 };
    let generation = generation(4, "pty-1", 0);
    let result =
        layout(viewport, vec![placement(1, LayoutRect { x: 1, y: 0, width: 2, height: 1 })]);
    let observed = witness(viewport, 9, 18, &generation);
    let pixels = map_layout_to_pixels(&result, Some(&observed), &generation)
        .expect("wide projection should succeed")
        .expect("wide witness should enable projection");
    assert_eq!(
        pixels.placements()[0].rect().device(),
        PixelRect { x: 9, y: 0, width: 18, height: 18 }
    );
}

#[test]
fn percentage_layout_edges_are_mapped_after_cell_quantization() {
    let mut first = LayoutNode::new(2);
    first.width = LayoutLength::percent(5_000);
    first.height = LayoutLength::fixed(1);
    let mut second = LayoutNode::new(3);
    second.width = LayoutLength::percent(5_000);
    second.height = LayoutLength::fixed(1);
    let viewport = LayoutViewport { columns: 5, rows: 1 };
    let result = solve(viewport, vec![first, second]);
    let generation = generation(4, "pty-1", 0);
    let observed = witness(viewport, 8, 16, &generation);
    let pixels = map_layout_to_pixels(&result, Some(&observed), &generation)
        .expect("percentage projection should succeed")
        .expect("percentage witness should enable projection");
    assert_eq!(pixels.placements()[2].rect().logical().x, 3);
    assert_eq!(pixels.placements()[2].rect().device().x(), 24);
    assert_eq!(pixels.placements()[2].rect().device().width(), 16);
}

#[test]
fn nested_layout_projection_keeps_fractional_solver_edges_stable() {
    let mut child = LayoutNode::new(3);
    child.width = LayoutLength::percent(5_000);
    child.height = LayoutLength::fixed(1);
    let mut parent = LayoutNode::new(2);
    parent.width = LayoutLength::percent(5_000);
    parent.height = LayoutLength::fixed(2);
    parent.direction = LayoutAxis::Column;
    parent.push_child(child);
    let viewport = LayoutViewport { columns: 5, rows: 2 };
    let result = solve(viewport, vec![parent]);
    let generation = generation(4, "pty-1", 0);
    let observed = witness(viewport, 7, 13, &generation);
    let pixels = map_layout_to_pixels(&result, Some(&observed), &generation)
        .expect("nested projection should succeed")
        .expect("nested witness should enable projection");
    let parent = pixels.placements().iter().find(|placement| placement.id() == 2);
    let child = pixels.placements().iter().find(|placement| placement.id() == 3);
    assert_eq!(parent.map(|placement| placement.rect().device().width()), Some(21));
    assert_eq!(child.map(|placement| placement.rect().device().width()), Some(7));
}

#[test]
fn resize_requires_a_fresh_window_and_cell_observation() {
    let initial_viewport = LayoutViewport { columns: 4, rows: 2 };
    let result = solve(initial_viewport, Vec::new());
    let initial_generation = generation(4, "pty-1", 0);
    let initial_witness = witness(initial_viewport, 8, 16, &initial_generation);
    let initial = map_layout_to_pixels(&result, Some(&initial_witness), &initial_generation)
        .expect("initial projection should succeed")
        .expect("initial witness should enable projection");
    assert_eq!(initial.device_bounds(), PixelRect { x: 0, y: 0, width: 32, height: 32 });

    let resized_viewport = LayoutViewport { columns: 6, rows: 2 };
    let resized = solve(resized_viewport, Vec::new());
    assert_eq!(
        map_layout_to_pixels(&resized, Some(&initial_witness), &initial_generation)
            .expect("stale resize witness is safe"),
        None
    );
    let current_generation = generation(5, "pty-1", 1);
    let current_witness = witness(resized_viewport, 9, 16, &current_generation);
    let current = map_layout_to_pixels(&resized, Some(&current_witness), &current_generation)
        .expect("current resize projection should succeed")
        .expect("current resize witness should enable projection");
    assert_eq!(current.device_bounds().width(), 54);
}

#[test]
fn edge_projection_preserves_width_for_all_admitted_cell_edges() {
    for columns in 1..=32 {
        let cell_width = 3;
        let viewport = LayoutViewport { columns, rows: 1 };
        let result = layout(
            viewport,
            vec![placement(columns.into(), LayoutRect { x: 0, y: 0, width: columns, height: 1 })],
        );
        let generation = generation(4, "pty-1", 0);
        let observed = witness(viewport, cell_width, 5, &generation);
        let pixels = map_layout_to_pixels(&result, Some(&observed), &generation)
            .expect("admitted dimensions should project")
            .expect("matching witness should enable projection");
        assert_eq!(pixels.placements()[0].rect().device().width(), columns * cell_width);
    }
}

#[test]
fn oversized_device_edges_fail_closed_without_partial_projection() {
    let viewport = LayoutViewport { columns: 2, rows: 1 };
    let result =
        layout(viewport, vec![placement(1, LayoutRect { x: 1, y: 0, width: 1, height: 1 })]);
    let generation = generation(4, "pty-1", 0);
    let observed = witness(viewport, 2_000_000_000, 1, &generation);
    let error = map_layout_to_pixels(&result, Some(&observed), &generation)
        .expect_err("device edge must be checked before output");
    assert_eq!(error.kind(), PixelGeometryErrorKind::ArithmeticOverflow);
}

#[test]
fn same_viewport_old_layout_is_rejected_at_composition_boundary() {
    let viewport = LayoutViewport { columns: 4, rows: 1 };
    let generation = generation(4, "pty-1", 0);
    let observed = witness(viewport, 8, 16, &generation);
    let old = layout(viewport, vec![placement(1, LayoutRect { x: 0, y: 0, width: 1, height: 1 })]);
    let current =
        layout(viewport, vec![placement(1, LayoutRect { x: 0, y: 0, width: 2, height: 1 })]);
    let pixels = map_layout_to_pixels(&old, Some(&observed), &generation)
        .expect("old layout projection should succeed")
        .expect("current witness should enable projection");
    assert!(!pixels.matches_layout(&current));
    assert_eq!(
        pixels.require_layout(&current).expect_err("composition must reject old layout").kind(),
        PixelGeometryErrorKind::InvalidLayout
    );
}
