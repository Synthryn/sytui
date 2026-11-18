//! Clip visibility of pixel placements against their owning layout placements.

use sytui_protocol::ClipRect;

use super::conversion::project_bounds;
use super::model::{
    PixelBounds, PixelClipVisibility, PixelGeometry, PixelGeometryError, PixelGeometryGeneration,
    PixelRect,
};
use crate::cross_plane_clip::CrossPlaneLogicalVisibility;
use crate::{LayoutPlacement, LayoutRect, LayoutResult};

impl PixelClipVisibility {
    /// Return the bound layout placement identity.
    #[must_use]
    pub const fn placement_id(&self) -> u64 {
        self.placement_id
    }

    /// Return the bound placement generation.
    #[must_use]
    pub const fn placement_generation(&self) -> u64 {
        self.placement_generation
    }

    /// Return the bound placement traversal identity.
    #[must_use]
    pub const fn placement_source_order(&self) -> usize {
        self.placement_source_order
    }

    /// Return the source layout geometry hash used by this projection.
    #[must_use]
    pub const fn layout_geometry_hash(&self) -> u64 {
        self.layout_geometry_hash
    }

    /// Return the observed terminal generation used by this projection.
    #[must_use]
    pub const fn generation(&self) -> &PixelGeometryGeneration {
        &self.generation
    }

    /// Return the typed logical visibility.
    #[must_use]
    pub const fn logical(&self) -> CrossPlaneLogicalVisibility {
        self.logical
    }

    /// Return the visible logical/device bounds, if any.
    #[must_use]
    pub const fn visible(&self) -> Option<PixelBounds> {
        self.visible
    }

    /// Return the visible logical bounds, if any.
    #[must_use]
    pub const fn logical_bounds(&self) -> Option<LayoutRect> {
        match self.visible {
            Some(bounds) => Some(bounds.logical()),
            None => None,
        }
    }

    /// Return the visible device-pixel bounds, if any.
    #[must_use]
    pub const fn device_bounds(&self) -> Option<PixelRect> {
        match self.visible {
            Some(bounds) => Some(bounds.device()),
            None => None,
        }
    }

    /// Return visible device bounds as a terminal-independent wire rectangle.
    #[must_use]
    pub fn wire_visible(&self) -> Option<ClipRect> {
        self.device_bounds().map(|rect| ClipRect::new(rect.x, rect.y, rect.width, rect.height))
    }

    /// Return whether the projection has no visible output.
    #[must_use]
    pub const fn is_empty(&self) -> bool {
        self.visible.is_none()
    }

    /// Require this projection to match the current layout placement and
    /// terminal generation before it is reused.
    ///
    /// # Errors
    ///
    /// Returns an error when any identity or generation differs.
    pub fn require_current(
        &self,
        layout: &LayoutResult,
        placement: &LayoutPlacement,
        current_generation: &PixelGeometryGeneration,
    ) -> Result<(), PixelGeometryError> {
        if self.layout_geometry_hash != layout.geometry_hash() {
            return Err(PixelGeometryError::invalid(
                "cross-plane pixel visibility belongs to another layout",
            ));
        }
        if self.placement_id != placement.id
            || self.placement_generation != placement.generation
            || self.placement_source_order != placement.source_order
        {
            return Err(PixelGeometryError::invalid(
                "cross-plane pixel visibility belongs to another placement",
            ));
        }
        if &self.generation != current_generation {
            return Err(PixelGeometryError::invalid_witness(
                "cross-plane pixel visibility belongs to another terminal generation",
            ));
        }
        Ok(())
    }
}

impl PixelGeometry {
    /// Project one retained logical visibility through a current layout
    /// placement and observed terminal witness.
    ///
    /// The layout hash, placement identity/generation, and terminal witness
    /// generation are checked before any device rectangle is produced.
    ///
    /// # Errors
    ///
    /// Returns an error when the layout, placement, visibility, or observed
    /// generation is stale or inconsistent.
    pub fn project_cross_plane_visibility(
        &self,
        layout: &LayoutResult,
        placement: &LayoutPlacement,
        visibility: CrossPlaneLogicalVisibility,
        current_generation: &PixelGeometryGeneration,
    ) -> Result<PixelClipVisibility, PixelGeometryError> {
        self.require_layout(layout)?;
        visibility
            .require_binding_with_hash(layout, placement, self.source_geometry_hash)
            .map_err(|error| PixelGeometryError::invalid(error.message()))?;
        if visibility.requires_mask() {
            return Err(PixelGeometryError::invalid(
                "rounded cross-plane visibility requires an exact raster token",
            ));
        }
        if self.witness.generation() != current_generation {
            return Err(PixelGeometryError::invalid_witness(
                "cross-plane visibility uses a stale terminal geometry witness",
            ));
        }
        let Some(layout_placement) = layout.placements.get(placement.source_order) else {
            return Err(PixelGeometryError::invalid(
                "cross-plane visibility placement is not part of the current layout",
            ));
        };
        if layout_placement != placement {
            return Err(PixelGeometryError::invalid(
                "cross-plane visibility placement geometry does not match the current layout",
            ));
        }
        let source = visibility.source_bounds();
        if source != placement.rect
            && source != placement.content_rect
            && placement.clipped_rect != Some(source)
        {
            return Err(PixelGeometryError::invalid(
                "cross-plane visibility source is not owned by the current placement",
            ));
        }
        let Some(projected_placement) = self.placements.get(placement.source_order) else {
            return Err(PixelGeometryError::invalid(
                "cross-plane visibility placement is not part of the current pixel projection",
            ));
        };
        if projected_placement.rect.logical() != placement.rect {
            return Err(PixelGeometryError::invalid(
                "cross-plane visibility placement projection is stale",
            ));
        }
        let visible = if placement.visible {
            placement
                .clipped_rect
                .and_then(|clip| {
                    visibility.visible_bounds().and_then(|rect| {
                        crate::cross_plane_clip::intersect_layout_rects(rect, clip)
                    })
                })
                .map(|rect| project_bounds(rect, &self.witness))
                .transpose()?
        } else {
            None
        };
        Ok(PixelClipVisibility {
            placement_id: placement.id,
            placement_generation: placement.generation,
            placement_source_order: placement.source_order,
            layout_geometry_hash: self.source_geometry_hash,
            generation: self.witness.generation.clone(),
            logical: visibility,
            visible,
        })
    }
}
