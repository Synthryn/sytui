use super::model::{
    MAX_PIXEL_GEOMETRY_PLACEMENTS, PixelBounds, PixelGeometry, PixelGeometryError,
    PixelGeometryGeneration, PixelGeometryWitness, PixelPlacement, PixelRect,
};
use super::validation::viewport_is_valid;
use crate::{LayoutPlacement, LayoutRect, LayoutResult, LayoutUnits, VisitStage, count_visits};

impl PixelGeometry {
    /// Project an existing layout using a current observed geometry witness.
    ///
    /// `None` means composited pixel output is disabled because the witness is
    /// missing or belongs to another viewport or generation.
    ///
    /// # Errors
    ///
    /// Returns an error when the layout exceeds the projection bound or a
    /// logical edge cannot be represented in device pixels.
    pub fn from_observed(
        layout: &LayoutResult,
        witness: Option<&PixelGeometryWitness>,
        current_generation: &PixelGeometryGeneration,
    ) -> Result<Option<Self>, PixelGeometryError> {
        map_layout_to_pixels(layout, witness, current_generation)
    }

    /// This projection with what is in view of `layout`, which is the layout it was made from,
    /// perhaps told by where transforms draw the boxes.
    ///
    /// # Errors
    ///
    /// Returns an error when `layout` is another one or an edge of it has no device pixel.
    pub fn of_view(&self, layout: &LayoutResult) -> Result<Self, PixelGeometryError> {
        self.require_layout(layout)?;
        let generation = self.witness.generation.clone();
        map_layout_to_pixels(layout, Some(&self.witness), &generation)?
            .ok_or_else(|| PixelGeometryError::invalid("pixel geometry lost its viewport"))
    }

    /// The pixels nearest to two edges in `units` of a solve, across or `down` the window.
    ///
    /// # Errors
    ///
    /// Returns an error when an edge has no device pixel.
    pub fn device_edges(
        &self,
        units: LayoutUnits,
        down: bool,
        (start, end): (i32, i32),
    ) -> Result<(i32, i32), PixelGeometryError> {
        let cell = self.witness.cell.dimensions;
        let along = if down { (cell.height(), units.rows) } else { (cell.width(), units.columns) };
        let snap = |edge: i32| snap_edge(edge.into(), along, "clip edge");
        Ok((snap(start)?, snap(end)?))
    }
}

/// Project what is in view of an existing layout into device pixels when current observed
/// geometry is available and consistent with its viewport and generation.
///
/// # Errors
///
/// Returns an error when the layout exceeds the projection bound, or a logical
/// edge in view cannot be represented in device pixels.
pub fn map_layout_to_pixels(
    layout: &LayoutResult,
    witness: Option<&PixelGeometryWitness>,
    current_generation: &PixelGeometryGeneration,
) -> Result<Option<PixelGeometry>, PixelGeometryError> {
    if !viewport_is_valid(layout.viewport) {
        return Err(PixelGeometryError::invalid(
            "pixel geometry requires a positive layout viewport",
        ));
    }
    let Some(witness) = witness else { return Ok(None) };
    if !witness.matches_current(layout.viewport, current_generation) {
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
    let device = project_rect(logical, LayoutUnits::CELL, witness)?;
    let bounds = PixelBounds { logical, device };
    let units = layout.placements.units();
    let in_view = layout.placements.in_view().len();
    count_visits(VisitStage::Paint, in_view);
    // Exact capacity: collecting through `Result` hides the length and grows by doubling.
    let mut placements = Vec::with_capacity(in_view);
    for (index, placement) in layout.placements.shown() {
        let solved = layout.placements.exact_at(index).unwrap_or(placement);
        placements.push(project_placement(&placement, (&solved, units), witness)?);
    }
    Ok(Some(PixelGeometry {
        viewport: layout.viewport,
        bounds,
        witness: witness.clone(),
        source_geometry_hash: layout.geometry_hash(),
        placements: std::sync::Arc::new(placements),
    }))
}

/// `placement` with each of its boxes in cells and, from the `solved` one, in device pixels.
fn project_placement(
    placement: &LayoutPlacement,
    (solved, units): (&LayoutPlacement, LayoutUnits),
    witness: &PixelGeometryWitness,
) -> Result<PixelPlacement, PixelGeometryError> {
    let project = |logical, solved| -> Result<PixelBounds, PixelGeometryError> {
        Ok(PixelBounds { logical, device: project_rect(solved, units, witness)? })
    };
    Ok(PixelPlacement {
        id: placement.id,
        generation: placement.generation,
        owner_id: placement.owner_id,
        rect: project(placement.rect, solved.rect)?,
        content_rect: project(placement.content_rect, solved.content_rect)?,
        clipped_rect: placement
            .clipped_rect
            .zip(solved.clipped_rect)
            .map(|(cells, solved)| project(cells, solved))
            .transpose()?,
        inherited_clip: placement
            .inherited_clip
            .zip(solved.inherited_clip)
            .map(|(cells, solved)| project(cells, solved))
            .transpose()?,
        scroll_extent: placement.scroll_extent,
        scroll_offset: placement.scroll_offset,
        visible: placement.visible,
        is_overlay: placement.is_overlay,
        z_index: placement.z_index,
        source_order: placement.source_order,
    })
}

/// The device pixels of a box whose edges are in `units`.
fn project_rect(
    logical: LayoutRect,
    units: LayoutUnits,
    witness: &PixelGeometryWitness,
) -> Result<PixelRect, PixelGeometryError> {
    let across = (witness.cell.dimensions.width(), units.columns);
    let down = (witness.cell.dimensions.height(), units.rows);
    let right = i64::from(logical.x)
        .checked_add(i64::from(logical.width))
        .ok_or_else(|| PixelGeometryError::overflow("logical horizontal edge overflowed"))?;
    let bottom = i64::from(logical.y)
        .checked_add(i64::from(logical.height))
        .ok_or_else(|| PixelGeometryError::overflow("logical vertical edge overflowed"))?;
    let x = snap_edge(i64::from(logical.x), across, "horizontal origin")?;
    let y = snap_edge(i64::from(logical.y), down, "vertical origin")?;
    let right = snap_edge(right, across, "horizontal edge")?;
    let bottom = snap_edge(bottom, down, "vertical edge")?;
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

/// The pixel edge nearest to `edge`, halves going up, where a cell is `pixels` wide and holds
/// `units` of them.
fn snap_edge(
    edge: i64,
    (pixels, units): (u32, u32),
    axis: &str,
) -> Result<i32, PixelGeometryError> {
    // Scale edges, not widths, so nested boxes share one pixel boundary.
    let units = i128::from(units.max(1));
    let scaled = i128::from(edge)
        .checked_mul(2 * i128::from(pixels))
        .map(|scaled| (scaled + units).div_euclid(2 * units))
        .ok_or_else(|| PixelGeometryError::overflow(format!("projected {axis} overflowed")))?;
    i32::try_from(scaled).map_err(|_| {
        PixelGeometryError::overflow(format!("projected {axis} exceeds device bounds"))
    })
}
