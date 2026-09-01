//! Checked projection of cell layout geometry into terminal pixels.
//!
//! Layout remains the source of truth. This module only projects its already
//! quantized cell edges through current, observed terminal metrics; it does
//! not solve layout or compose a frame.

use std::fmt;

use crate::layout::{LayoutPlacement, LayoutRect, LayoutResult, LayoutViewport};

/// The largest placement list accepted by one pixel projection.
pub const MAX_PIXEL_GEOMETRY_PLACEMENTS: usize = crate::MAX_LAYOUT_NODES;

/// Observed dimensions used to project one cell into device pixels.
///
/// Values should come from the current terminal observation, rather than a
/// terminal declaration. The window dimensions are checked against the
/// layout viewport before any placement is emitted.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PixelGeometryMetrics {
    /// Observed cell width in device pixels.
    pub cell_width: u32,
    /// Observed cell height in device pixels.
    pub cell_height: u32,
    /// Observed terminal window width in device pixels.
    pub window_width: u32,
    /// Observed terminal window height in device pixels.
    pub window_height: u32,
}

impl PixelGeometryMetrics {
    /// Construct metrics from one current terminal observation.
    #[must_use]
    pub const fn new(
        cell_width: u32,
        cell_height: u32,
        window_width: u32,
        window_height: u32,
    ) -> Self {
        Self { cell_width, cell_height, window_width, window_height }
    }

    /// Return whether every observed dimension is positive.
    #[must_use]
    pub const fn is_valid(self) -> bool {
        self.cell_width > 0
            && self.cell_height > 0
            && self.window_width > 0
            && self.window_height > 0
    }

    /// Return whether the observation belongs to `viewport`.
    #[must_use]
    pub fn matches_viewport(self, viewport: LayoutViewport) -> bool {
        if !self.is_valid() || !viewport_is_valid(viewport) {
            return false;
        }
        let Some(width) = u64::from(viewport.columns).checked_mul(u64::from(self.cell_width))
        else {
            return false;
        };
        let Some(height) = u64::from(viewport.rows).checked_mul(u64::from(self.cell_height)) else {
            return false;
        };
        width == u64::from(self.window_width) && height == u64::from(self.window_height)
    }
}

/// A device-pixel rectangle. Coordinates may be negative when a cell layout
/// placement is translated by scrolling before its clipped rectangle is
/// applied.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct PixelRect {
    /// Horizontal origin in device pixels.
    pub x: i32,
    /// Vertical origin in device pixels.
    pub y: i32,
    /// Width in device pixels.
    pub width: u32,
    /// Height in device pixels.
    pub height: u32,
}

/// The same box represented in authoritative logical cells and device pixels.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PixelBounds {
    /// The layout box supplied by the native cell solver.
    pub logical: LayoutRect,
    /// The checked projection of the logical box into device pixels.
    pub device: PixelRect,
}

/// One layout placement with both logical and device geometry.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PixelPlacement {
    /// Stable placement identity.
    pub id: u64,
    /// Generation paired with the placement identity.
    pub generation: u64,
    /// Owning placement identity, when present.
    pub owner_id: Option<u64>,
    /// Border-box geometry.
    pub rect: PixelBounds,
    /// Content-box geometry.
    pub content_rect: PixelBounds,
    /// Visible clipped geometry, when the placement intersects the viewport.
    pub clipped_rect: Option<PixelBounds>,
    /// Full scrollable content extent in cells.
    pub scroll_extent: crate::LayoutSize,
    /// Effective scroll offset in cells.
    pub scroll_offset: crate::LayoutScroll,
    /// Whether the placement contains at least one visible cell.
    pub visible: bool,
    /// Whether this placement came from the explicit overlay list.
    pub is_overlay: bool,
    /// Overlay paint ordering value.
    pub z_index: i32,
    /// Stable traversal order.
    pub source_order: usize,
}

/// One complete pixel projection for an admitted cell layout.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PixelGeometry {
    /// Viewport represented by the layout solve.
    pub viewport: LayoutViewport,
    /// Logical viewport and its device-pixel bounds.
    pub bounds: PixelBounds,
    /// Current observed metrics used for this projection.
    pub metrics: PixelGeometryMetrics,
    /// Placements in the same preorder/source order as the layout result.
    pub placements: Vec<PixelPlacement>,
}

/// Classification for projection failures that cannot safely produce output.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PixelGeometryErrorKind {
    /// The layout viewport or a logical edge is malformed.
    InvalidLayout,
    /// A projected edge or extent cannot be represented in the device model.
    ArithmeticOverflow,
    /// The layout produced more placements than the projection bound allows.
    LimitExceeded,
}

/// Error returned when checked pixel projection cannot complete.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PixelGeometryError {
    kind: PixelGeometryErrorKind,
    message: String,
}

impl PixelGeometryError {
    fn invalid(message: impl Into<String>) -> Self {
        Self { kind: PixelGeometryErrorKind::InvalidLayout, message: message.into() }
    }

    fn overflow(message: impl Into<String>) -> Self {
        Self { kind: PixelGeometryErrorKind::ArithmeticOverflow, message: message.into() }
    }

    fn limit(message: impl Into<String>) -> Self {
        Self { kind: PixelGeometryErrorKind::LimitExceeded, message: message.into() }
    }

    /// Return the projection failure classification.
    #[must_use]
    pub const fn kind(&self) -> PixelGeometryErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for PixelGeometryError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for PixelGeometryError {}

impl PixelGeometry {
    /// Project an existing layout using current observed metrics.
    ///
    /// `None` means composited pixel output is disabled. It is returned for
    /// missing metrics, invalid dimensions, or metrics from another viewport;
    /// no partial projection is returned in those cases.
    ///
    /// # Errors
    ///
    /// Returns an error when the layout exceeds the projection bound or a
    /// logical edge cannot be represented in device pixels.
    pub fn from_observed(
        layout: &LayoutResult,
        metrics: Option<PixelGeometryMetrics>,
    ) -> Result<Option<Self>, PixelGeometryError> {
        if !viewport_is_valid(layout.viewport) {
            return Err(PixelGeometryError::invalid(
                "pixel geometry requires a positive layout viewport",
            ));
        }
        let Some(metrics) = metrics else { return Ok(None) };
        if !metrics.matches_viewport(layout.viewport) {
            return Ok(None);
        }
        if layout.placements.len() > MAX_PIXEL_GEOMETRY_PLACEMENTS {
            return Err(PixelGeometryError::limit(format!(
                "pixel geometry placement count {} exceeds maximum {}",
                layout.placements.len(),
                MAX_PIXEL_GEOMETRY_PLACEMENTS
            )));
        }
        let logical =
            LayoutRect { x: 0, y: 0, width: layout.viewport.columns, height: layout.viewport.rows };
        let bounds = PixelBounds { logical, device: project_rect(logical, metrics)? };
        let placements = layout
            .placements
            .iter()
            .map(|placement| project_placement(placement, metrics))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Some(Self { viewport: layout.viewport, bounds, metrics, placements }))
    }

    /// Return the device-pixel bounds of the current viewport.
    #[must_use]
    pub const fn device_bounds(&self) -> PixelRect {
        self.bounds.device
    }
}

/// Project an existing layout into device pixels when current observed
/// metrics are available and consistent with its viewport.
///
/// # Errors
///
/// Returns an error when the layout exceeds the projection bound or a logical
/// edge cannot be represented in device pixels.
pub fn map_layout_to_pixels(
    layout: &LayoutResult,
    metrics: Option<PixelGeometryMetrics>,
) -> Result<Option<PixelGeometry>, PixelGeometryError> {
    PixelGeometry::from_observed(layout, metrics)
}

fn project_placement(
    placement: &LayoutPlacement,
    metrics: PixelGeometryMetrics,
) -> Result<PixelPlacement, PixelGeometryError> {
    Ok(PixelPlacement {
        id: placement.id,
        generation: placement.generation,
        owner_id: placement.owner_id,
        rect: project_bounds(placement.rect, metrics)?,
        content_rect: project_bounds(placement.content_rect, metrics)?,
        clipped_rect: placement
            .clipped_rect
            .map(|rect| project_bounds(rect, metrics))
            .transpose()?,
        scroll_extent: placement.scroll_extent,
        scroll_offset: placement.scroll_offset,
        visible: placement.visible,
        is_overlay: placement.is_overlay,
        z_index: placement.z_index,
        source_order: placement.source_order,
    })
}

fn project_bounds(
    logical: LayoutRect,
    metrics: PixelGeometryMetrics,
) -> Result<PixelBounds, PixelGeometryError> {
    Ok(PixelBounds { logical, device: project_rect(logical, metrics)? })
}

fn project_rect(
    logical: LayoutRect,
    metrics: PixelGeometryMetrics,
) -> Result<PixelRect, PixelGeometryError> {
    let right = i64::from(logical.x)
        .checked_add(i64::from(logical.width))
        .ok_or_else(|| PixelGeometryError::overflow("logical horizontal edge overflowed"))?;
    let bottom = i64::from(logical.y)
        .checked_add(i64::from(logical.height))
        .ok_or_else(|| PixelGeometryError::overflow("logical vertical edge overflowed"))?;
    let x = snap_edge(i64::from(logical.x), metrics.cell_width, "horizontal origin")?;
    let y = snap_edge(i64::from(logical.y), metrics.cell_height, "vertical origin")?;
    let right = snap_edge(right, metrics.cell_width, "horizontal edge")?;
    let bottom = snap_edge(bottom, metrics.cell_height, "vertical edge")?;
    let width = u32::try_from(
        i64::from(right)
            .checked_sub(i64::from(x))
            .ok_or_else(|| PixelGeometryError::overflow("projected width overflowed"))?,
    )
    .map_err(|_| PixelGeometryError::overflow("projected width exceeds device bounds"))?;
    let height = u32::try_from(
        i64::from(bottom)
            .checked_sub(i64::from(y))
            .ok_or_else(|| PixelGeometryError::overflow("projected height overflowed"))?,
    )
    .map_err(|_| PixelGeometryError::overflow("projected height exceeds device bounds"))?;
    Ok(PixelRect { x, y, width, height })
}

fn snap_edge(edge: i64, pixels_per_cell: u32, axis: &str) -> Result<i32, PixelGeometryError> {
    // Cell metrics are integral pixels. Multiplying each edge (rather than
    // rounding widths independently) makes nested edges share one pixel
    // boundary and leaves layout quantization authoritative.
    let scaled = i128::from(edge)
        .checked_mul(i128::from(pixels_per_cell))
        .ok_or_else(|| PixelGeometryError::overflow(format!("projected {axis} overflowed")))?;
    i32::try_from(scaled).map_err(|_| {
        PixelGeometryError::overflow(format!("projected {axis} exceeds device bounds"))
    })
}

fn viewport_is_valid(viewport: LayoutViewport) -> bool {
    viewport.columns > 0 && viewport.rows > 0
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{LayoutAdapter, LayoutAxis, LayoutLength, LayoutNode, LayoutRequest};

    fn layout(viewport: LayoutViewport, placements: Vec<LayoutPlacement>) -> LayoutResult {
        LayoutResult { viewport, placements, active_conditions: Vec::new() }
    }

    fn placement(id: u64, rect: LayoutRect) -> LayoutPlacement {
        LayoutPlacement {
            id,
            generation: 1,
            owner_id: None,
            rect,
            content_rect: rect,
            clipped_rect: Some(rect),
            scroll_extent: crate::LayoutSize { width: rect.width, height: rect.height },
            scroll_offset: crate::LayoutScroll::default(),
            visible: rect.width > 0 && rect.height > 0,
            is_overlay: false,
            z_index: 0,
            source_order: 0,
        }
    }

    fn solve(viewport: LayoutViewport, children: Vec<LayoutNode>) -> LayoutResult {
        let mut root = LayoutNode::new(1);
        root.direction = LayoutAxis::Row;
        root.width = LayoutLength::fixed(viewport.columns);
        root.height = LayoutLength::fixed(viewport.rows);
        root.children = children;
        LayoutAdapter::new()
            .solve(&LayoutRequest::new(viewport, root))
            .expect("pixel geometry fixture should solve")
    }

    #[test]
    fn maps_layout_edges_to_exact_device_boundaries() {
        let result = layout(
            LayoutViewport { columns: 5, rows: 3 },
            vec![placement(1, LayoutRect { x: 1, y: 1, width: 3, height: 1 })],
        );
        let pixels =
            PixelGeometry::from_observed(&result, Some(PixelGeometryMetrics::new(8, 16, 40, 48)))
                .expect("projection should succeed")
                .expect("observed metrics should enable projection");

        assert_eq!(
            pixels.bounds,
            PixelBounds {
                logical: LayoutRect { x: 0, y: 0, width: 5, height: 3 },
                device: PixelRect { x: 0, y: 0, width: 40, height: 48 },
            }
        );
        assert_eq!(
            pixels.placements[0].rect.device,
            PixelRect { x: 8, y: 16, width: 24, height: 16 }
        );
    }

    #[test]
    fn nested_edges_share_the_parent_boundary() {
        let result = layout(
            LayoutViewport { columns: 7, rows: 2 },
            vec![
                placement(1, LayoutRect { x: 1, y: 0, width: 5, height: 2 }),
                placement(2, LayoutRect { x: 3, y: 0, width: 2, height: 1 }),
            ],
        );
        let pixels = map_layout_to_pixels(&result, Some(PixelGeometryMetrics::new(7, 11, 49, 22)))
            .expect("nested projection should succeed")
            .expect("nested metrics should enable projection");
        let parent = pixels.placements[0].rect.device;
        let child = pixels.placements[1].rect.device;
        assert_eq!(parent.x + 2 * 7, child.x);
        assert_eq!(child.x + i32::try_from(child.width).expect("test pixels fit"), 35);
    }

    #[test]
    fn missing_or_stale_metrics_disable_projection_without_partial_output() {
        let result = layout(
            LayoutViewport { columns: 10, rows: 4 },
            vec![placement(1, LayoutRect { x: 0, y: 0, width: 10, height: 4 })],
        );
        assert_eq!(
            PixelGeometry::from_observed(&result, None).expect("missing metrics are safe"),
            None
        );
        assert_eq!(
            PixelGeometry::from_observed(&result, Some(PixelGeometryMetrics::new(8, 16, 79, 64)),)
                .expect("stale metrics are safe"),
            None
        );
    }

    #[test]
    fn zero_metrics_and_zero_viewports_are_disabled_or_rejected() {
        let result = layout(LayoutViewport { columns: 2, rows: 1 }, vec![]);
        assert_eq!(
            PixelGeometry::from_observed(&result, Some(PixelGeometryMetrics::new(0, 16, 0, 16)),)
                .expect("invalid metrics are safe"),
            None
        );
        let result = layout(LayoutViewport { columns: 0, rows: 1 }, vec![]);
        assert_eq!(
            PixelGeometry::from_observed(&result, Some(PixelGeometryMetrics::new(8, 16, 0, 16)),)
                .expect_err("invalid viewport must be rejected")
                .kind(),
            PixelGeometryErrorKind::InvalidLayout
        );
    }

    #[test]
    fn projected_wide_glyph_box_covers_both_cells() {
        let result = layout(
            LayoutViewport { columns: 4, rows: 1 },
            vec![placement(1, LayoutRect { x: 1, y: 0, width: 2, height: 1 })],
        );
        let pixels = map_layout_to_pixels(&result, Some(PixelGeometryMetrics::new(9, 18, 36, 18)))
            .expect("wide projection should succeed")
            .expect("wide metrics should enable projection");
        assert_eq!(
            pixels.placements[0].rect.device,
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
        let result = solve(LayoutViewport { columns: 5, rows: 1 }, vec![first, second]);
        let pixels = map_layout_to_pixels(&result, Some(PixelGeometryMetrics::new(8, 16, 40, 16)))
            .expect("percentage projection should succeed")
            .expect("percentage metrics should enable projection");
        assert_eq!(pixels.placements[2].rect.logical.x, 2);
        assert_eq!(pixels.placements[2].rect.device.x, 16);
        assert_eq!(pixels.placements[2].rect.device.width, 24);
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
        parent.children.push(child);
        let result = solve(LayoutViewport { columns: 5, rows: 2 }, vec![parent]);
        let pixels = map_layout_to_pixels(&result, Some(PixelGeometryMetrics::new(7, 13, 35, 26)))
            .expect("nested projection should succeed")
            .expect("nested metrics should enable projection");
        let parent = pixels.placements.iter().find(|placement| placement.id == 2);
        let child = pixels.placements.iter().find(|placement| placement.id == 3);
        assert_eq!(parent.map(|placement| placement.rect.device.width), Some(14));
        assert_eq!(child.map(|placement| placement.rect.device.width), Some(7));
    }

    #[test]
    fn resize_requires_a_fresh_window_and_cell_observation() {
        let result = solve(LayoutViewport { columns: 4, rows: 2 }, Vec::new());
        let initial = map_layout_to_pixels(&result, Some(PixelGeometryMetrics::new(8, 16, 32, 32)))
            .expect("initial projection should succeed")
            .expect("initial metrics should enable projection");
        assert_eq!(initial.device_bounds(), PixelRect { x: 0, y: 0, width: 32, height: 32 });

        let resized = solve(LayoutViewport { columns: 6, rows: 2 }, Vec::new());
        assert_eq!(
            map_layout_to_pixels(&resized, Some(PixelGeometryMetrics::new(8, 16, 32, 32)),)
                .expect("stale resize metrics are safe"),
            None
        );
        let current =
            map_layout_to_pixels(&resized, Some(PixelGeometryMetrics::new(9, 16, 54, 32)))
                .expect("current resize projection should succeed")
                .expect("current resize metrics should enable projection");
        assert_eq!(current.device_bounds().width, 54);
    }

    #[test]
    fn edge_projection_preserves_width_for_all_admitted_cell_edges() {
        for columns in 1..=32 {
            let cell_width = 3;
            let result = layout(
                LayoutViewport { columns, rows: 1 },
                vec![placement(
                    columns.into(),
                    LayoutRect { x: 0, y: 0, width: columns, height: 1 },
                )],
            );
            let metrics = PixelGeometryMetrics::new(cell_width, 5, columns * cell_width, 5);
            let pixels = map_layout_to_pixels(&result, Some(metrics))
                .expect("admitted dimensions should project")
                .expect("matching dimensions should enable projection");
            assert_eq!(pixels.placements[0].rect.device.width, columns * cell_width);
        }
    }

    #[test]
    fn oversized_device_edges_fail_closed_without_partial_projection() {
        let result = layout(
            LayoutViewport { columns: 2, rows: 1 },
            vec![placement(1, LayoutRect { x: 1, y: 0, width: 1, height: 1 })],
        );
        let error = map_layout_to_pixels(
            &result,
            Some(PixelGeometryMetrics::new(2_000_000_000, 1, 4_000_000_000, 1)),
        )
        .expect_err("device edge must be checked before output");
        assert_eq!(error.kind(), PixelGeometryErrorKind::ArithmeticOverflow);
    }
}
