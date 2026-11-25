use super::model::{
    MAX_PIXEL_GEOMETRY_PLACEMENTS, PixelBounds, PixelGeometry, PixelGeometryError,
    PixelGeometryGeneration, PixelGeometryWitness, PixelPlacement, PixelRect,
};
use super::validation::viewport_is_valid;
use crate::PaintRect;
use crate::{LayoutPlacement, LayoutRect, LayoutResult};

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

    /// Project one logical paint rectangle through this geometry witness.
    ///
    /// Paint and graphics adapters retain logical cell geometry until this
    /// method is called. Both edges are snapped from the same witness so a
    /// raster placement cannot use a logical rectangle as if it were already
    /// device pixels.
    ///
    /// # Errors
    ///
    /// Returns an error when the logical rectangle or its projected device
    /// rectangle is outside the bounded paint domain.
    pub fn project_paint_rect(&self, logical: PaintRect) -> Result<PaintRect, PixelGeometryError> {
        logical.validate().map_err(|error| PixelGeometryError::invalid(error.to_string()))?;
        let projected = project_rect(
            LayoutRect { x: logical.x, y: logical.y, width: logical.width, height: logical.height },
            &self.witness,
        )?;
        let device = PaintRect::new(projected.x, projected.y, projected.width, projected.height);
        device.validate().map_err(|error| {
            PixelGeometryError::overflow(format!(
                "projected paint rectangle is outside the device domain: {error}"
            ))
        })?;
        Ok(device)
    }
}

/// Project an existing layout into device pixels when current observed
/// geometry is available and consistent with its viewport and generation.
///
/// # Errors
///
/// Returns an error when the layout exceeds the projection bound, or a logical
/// edge cannot be represented in device pixels.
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
    let bounds = PixelBounds { logical, device: project_rect(logical, witness)? };
    // An exact capacity: collecting through `Result` hides the length and grows by doubling.
    let mut placements = Vec::with_capacity(layout.placements.len());
    for placement in &layout.placements {
        placements.push(project_placement(placement, witness)?);
    }
    Ok(Some(PixelGeometry {
        viewport: layout.viewport,
        bounds,
        witness: witness.clone(),
        source_geometry_hash: layout.geometry_hash(),
        placements: std::sync::Arc::new(placements),
    }))
}

fn project_placement(
    placement: &LayoutPlacement,
    witness: &PixelGeometryWitness,
) -> Result<PixelPlacement, PixelGeometryError> {
    Ok(PixelPlacement {
        id: placement.id,
        generation: placement.generation,
        owner_id: placement.owner_id,
        rect: project_bounds(placement.rect, witness)?,
        content_rect: project_bounds(placement.content_rect, witness)?,
        clipped_rect: placement
            .clipped_rect
            .map(|rect| project_bounds(rect, witness))
            .transpose()?,
        inherited_clip: placement
            .inherited_clip
            .map(|rect| project_bounds(rect, witness))
            .transpose()?,
        scroll_extent: placement.scroll_extent,
        scroll_offset: placement.scroll_offset,
        visible: placement.visible,
        is_overlay: placement.is_overlay,
        z_index: placement.z_index,
        source_order: placement.source_order,
    })
}

pub(super) fn project_bounds(
    logical: LayoutRect,
    witness: &PixelGeometryWitness,
) -> Result<PixelBounds, PixelGeometryError> {
    Ok(PixelBounds { logical, device: project_rect(logical, witness)? })
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
fn project_rect(
    logical: LayoutRect,
    witness: &PixelGeometryWitness,
) -> Result<PixelRect, PixelGeometryError> {
    let right = i64::from(logical.x)
        .checked_add(i64::from(logical.width))
        .ok_or_else(|| PixelGeometryError::overflow("logical horizontal edge overflowed"))?;
    let bottom = i64::from(logical.y)
        .checked_add(i64::from(logical.height))
        .ok_or_else(|| PixelGeometryError::overflow("logical vertical edge overflowed"))?;
    let x = snap_edge(i64::from(logical.x), witness.cell.dimensions.width(), "horizontal origin")?;
    let y = snap_edge(i64::from(logical.y), witness.cell.dimensions.height(), "vertical origin")?;
    let right = snap_edge(right, witness.cell.dimensions.width(), "horizontal edge")?;
    let bottom = snap_edge(bottom, witness.cell.dimensions.height(), "vertical edge")?;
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

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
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
