//! Immutable clip chain shared by every output plane.

use super::error::next_shape_generation;
use super::geometry::{
    clip_chain_fingerprint, intersect_paint, paint_rect_from_layout, validate_cross_plane_geometry,
};
use super::mask_build::{build_rounded_mask, rounded_corner_conflict};
use super::{
    CrossPlaneClipError, CrossPlaneClipErrorKind, CrossPlaneClipMask, CrossPlaneClipResult,
    CrossPlaneClipVisibility, CrossPlaneLogicalVisibility, CrossPlaneVisibilityBinding,
    LayoutPlacement, LayoutRect, LayoutResult, MAX_CROSS_PLANE_CLIPS, PaintClipChain,
    PaintClipShape, PaintRect, intersect_layout_rects,
};

/// An immutable clip chain used by all output planes.
///
/// Rounded entries keep their outer rectangle for layout, hit and damage
/// geometry; [`Self::mask_for`] gives the exact pixels.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CrossPlaneClipChain {
    chain: PaintClipChain,
    shape_generation: u64,
}

impl CrossPlaneClipChain {
    /// Construct an unbounded chain.
    #[must_use]
    pub fn new() -> Self {
        Self { chain: PaintClipChain::new(), shape_generation: 0 }
    }

    /// Construct a chain from an existing `PaintIR` chain.
    ///
    /// # Errors
    ///
    /// Returns an error when the chain is invalid or contains a transform that
    /// cannot preserve axis-aligned visibility.
    pub fn from_paint_chain(chain: PaintClipChain) -> Result<Self, CrossPlaneClipError> {
        chain.validate()?;
        validate_cross_plane_geometry(&chain)?;
        if chain.len() > MAX_CROSS_PLANE_CLIPS {
            return Err(CrossPlaneClipError::new(
                CrossPlaneClipErrorKind::LimitExceeded,
                format!("cross-plane clip chain exceeds maximum {MAX_CROSS_PLANE_CLIPS} entries"),
            ));
        }
        let shape_generation = chain
            .clips()
            .iter()
            .any(|clip| matches!(clip.shape(), PaintClipShape::RoundedRect { radii, .. } if !radii.is_zero()))
            .then(next_shape_generation)
            .transpose()?
            .unwrap_or(0);
        Ok(Self { chain, shape_generation })
    }

    /// Construct a chain from a borrowed `PaintIR` chain.
    ///
    /// # Errors
    ///
    /// Returns an error when the chain is invalid or contains a transform that
    /// cannot preserve axis-aligned visibility.
    pub fn from_chain(chain: &PaintClipChain) -> Result<Self, CrossPlaneClipError> {
        Self::from_paint_chain(chain.clone())
    }

    /// Construct a linear chain from rectangular entries.
    ///
    /// Entries are nested in iterator order.
    ///
    /// # Errors
    ///
    /// Returns an error when a rectangle or the chain exceeds `PaintIR` bounds.
    pub fn from_rects<I>(rects: I) -> Result<Self, CrossPlaneClipError>
    where
        I: IntoIterator<Item = PaintRect>,
    {
        let mut builder = PaintClipChain::builder();
        for rect in rects {
            builder.push(crate::PaintClip::rect(rect))?;
        }
        Self::from_paint_chain(builder.finish()?)
    }

    /// Construct a one-entry rectangular chain.
    ///
    /// # Errors
    ///
    /// Returns an error when `rect` is invalid.
    pub fn from_rect(rect: PaintRect) -> Result<Self, CrossPlaneClipError> {
        Self::from_rects([rect])
    }

    /// Append a nested rectangular entry and return a new immutable chain.
    ///
    /// # Errors
    ///
    /// Returns an error when `rect` or the resulting chain is invalid.
    pub fn with_rect(&self, rect: PaintRect) -> Result<Self, CrossPlaneClipError> {
        Self::from_paint_chain(self.chain.with_clip(crate::PaintClip::rect(rect))?)
    }

    /// Append an admitted clip shape and return a new immutable chain.
    ///
    /// # Errors
    ///
    /// Returns an error when the extended chain is invalid or cannot stay axis-aligned.
    pub fn with_paint_clip(&self, clip: crate::PaintClip) -> Result<Self, CrossPlaneClipError> {
        Self::from_paint_chain(self.chain.with_clip(clip)?)
    }

    /// Return the number of admitted entries.
    #[must_use]
    pub fn len(&self) -> usize {
        self.chain.len()
    }

    /// Return whether no entries were admitted.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.chain.is_empty()
    }

    /// Return whether this chain imposes no clipping restriction.
    #[must_use]
    pub const fn is_unbounded(&self) -> bool {
        self.chain.is_unbounded()
    }

    /// Return whether the admitted chain has an empty intersection.
    #[must_use]
    pub const fn is_effectively_empty(&self) -> bool {
        self.chain.is_effectively_empty()
    }

    /// Return the effective rectangular clip, or `None` for an unbounded or
    /// effectively empty chain.
    #[must_use]
    pub const fn effective_bounds(&self) -> Option<PaintRect> {
        self.chain.effective_bounds()
    }

    /// Return whether this chain contains a rounded clip with non-zero radius.
    #[must_use]
    pub fn has_rounded_clips(&self) -> bool {
        self.chain.clips().iter().any(|clip| {
            matches!(clip.shape(), PaintClipShape::RoundedRect { radii, .. } if !radii.is_zero())
        })
    }

    /// Return the admitted shape generation used by exact rounded damage.
    #[must_use]
    pub const fn shape_generation(&self) -> u64 {
        self.shape_generation
    }

    /// Resolve one source bounds rectangle before resource or placement work.
    ///
    /// # Errors
    ///
    /// Returns an error when a non-empty source rectangle is outside the
    /// bounded `PaintIR` coordinate domain.
    pub fn resolve(&self, source: PaintRect) -> Result<CrossPlaneClipResult, CrossPlaneClipError> {
        let clip = (!self.is_unbounded()).then_some(self.effective_bounds()).flatten();
        let empty_clip = self.is_effectively_empty();
        let source_is_empty = source.width == 0 || source.height == 0;
        if !source_is_empty {
            source.validate().map_err(|error| CrossPlaneClipError::from_paint(&error))?;
        }
        let visible = if source_is_empty || empty_clip {
            None
        } else {
            match clip {
                Some(clip) => intersect_paint(source, Some(clip))?,
                None => Some(source),
            }
        };
        let requires_mask = self.requires_mask_for(visible)?;
        Ok(CrossPlaneClipResult {
            source,
            clip,
            visible,
            unbounded: clip.is_none() && !empty_clip,
            shape_hash: if requires_mask { clip_chain_fingerprint(&self.chain) } else { 0 },
            shape_generation: if requires_mask { self.shape_generation } else { 0 },
            requires_mask,
        })
    }

    /// Resolve one source rectangle and build an exact rounded mask when the
    /// chain contains a non-zero-radius rounded entry.
    ///
    /// # Errors
    ///
    /// Returns an error when source geometry, mask bounds, transform support,
    /// or the bounded mask allocation is invalid.
    pub fn resolve_with_mask(
        &self,
        source: PaintRect,
    ) -> Result<CrossPlaneClipVisibility, CrossPlaneClipError> {
        let visibility = self.resolve(source)?;
        let mask = self.mask_for_resolved(visibility)?;
        Ok(CrossPlaneClipVisibility { visibility, mask })
    }

    /// Build an exact rounded mask for one source rectangle.
    ///
    /// `None` means the source is empty, fully clipped, or needs no mask.
    ///
    /// # Errors
    ///
    /// Returns an error when source geometry, transform support, or bounded
    /// mask allocation is invalid.
    pub fn mask_for(
        &self,
        source: PaintRect,
    ) -> Result<Option<CrossPlaneClipMask>, CrossPlaneClipError> {
        let visibility = self.resolve(source)?;
        self.mask_for_resolved(visibility)
    }

    fn mask_for_resolved(
        &self,
        visibility: CrossPlaneClipResult,
    ) -> Result<Option<CrossPlaneClipMask>, CrossPlaneClipError> {
        if !visibility.requires_mask() {
            return Ok(None);
        }
        let Some(bounds) = visibility.visible_bounds() else { return Ok(None) };
        build_rounded_mask(&self.chain, bounds, self.shape_generation)
    }

    fn requires_mask_for(&self, visible: Option<PaintRect>) -> Result<bool, CrossPlaneClipError> {
        if !self.has_rounded_clips() {
            return Ok(false);
        }
        rounded_corner_conflict(&self.chain, visible)
    }

    /// Resolve one layout rectangle into typed logical visibility.
    ///
    /// Unlike [`Self::resolve`], the result cannot be mistaken for device pixels.
    ///
    /// # Errors
    ///
    /// Returns an error when the layout rectangle cannot be represented in the
    /// `PaintIR` coordinate domain.
    pub fn resolve_logical(
        &self,
        source: LayoutRect,
    ) -> Result<CrossPlaneLogicalVisibility, CrossPlaneClipError> {
        Ok(self.resolve(paint_rect_from_layout(source)?)?.logical_visibility())
    }

    /// Resolve one admitted layout placement, including its layout clip.
    ///
    /// # Errors
    ///
    /// Returns an error when the placement geometry cannot be represented in
    /// the `PaintIR` coordinate domain.
    pub fn resolve_placement(
        &self,
        layout: &LayoutResult,
        placement: &LayoutPlacement,
    ) -> Result<CrossPlaneLogicalVisibility, CrossPlaneClipError> {
        let Some(candidate) = layout.placements.get(placement.source_order) else {
            return Err(CrossPlaneClipError::invalid(
                "cross-plane visibility placement is not in the current layout",
            ));
        };
        if candidate != placement {
            return Err(CrossPlaneClipError::invalid(
                "cross-plane visibility placement is not in the current layout",
            ));
        }
        self.resolve_placement_with_hash(layout.geometry_hash(), placement)
    }

    /// Resolve the placements of one layout that are in view, in the order of
    /// [`in_view`](sytui_engine_layout::LayoutPlacements::in_view), using one geometry snapshot.
    ///
    /// Checks `source_order` once, so no entry rescans the layout or rehashes it.
    ///
    /// # Errors
    ///
    /// Returns an error when a placement is out of order or its geometry is invalid.
    pub fn resolve_in_view(
        &self,
        layout: &LayoutResult,
    ) -> Result<Vec<Option<CrossPlaneLogicalVisibility>>, CrossPlaneClipError> {
        let mut layout_geometry_hash = None;
        let in_view = layout.placements.in_view();
        let mut visibilities = Vec::with_capacity(in_view.len());
        for index in in_view {
            let placement = &layout.placements[*index];
            if placement.source_order != *index {
                return Err(CrossPlaneClipError::invalid(
                    "cross-plane layout placement source order is not its index",
                ));
            }
            // A placement without a visible cell reports no visibility.
            if !placement.visible {
                visibilities.push(None);
                continue;
            }
            let hash = *layout_geometry_hash.get_or_insert_with(|| layout.geometry_hash());
            let visibility = self.resolve_placement_with_hash(hash, placement)?;
            visibilities.push(visibility.is_visible().then_some(visibility));
        }
        Ok(visibilities)
    }

    fn resolve_placement_with_hash(
        &self,
        layout_geometry_hash: u64,
        placement: &LayoutPlacement,
    ) -> Result<CrossPlaneLogicalVisibility, CrossPlaneClipError> {
        let visibility = self.resolve_logical(placement.content_rect)?;
        let visible = if placement.visible {
            match placement.clipped_rect {
                Some(clipped) => visibility
                    .visible_bounds()
                    .and_then(|visible| intersect_layout_rects(visible, clipped)),
                None => visibility.visible_bounds(),
            }
        } else {
            None
        };
        let visible_paint =
            visible.map(|rect| PaintRect::new(rect.x, rect.y, rect.width, rect.height));
        let requires_mask = self.requires_mask_for(visible_paint)?;
        Ok(CrossPlaneLogicalVisibility::from_resolved_bound_with_shape(
            visibility.source_bounds(),
            visibility.clip_bounds(),
            visible,
            visibility.is_unbounded(),
            Some(CrossPlaneVisibilityBinding::new(
                layout_geometry_hash,
                placement.id,
                placement.generation,
                placement.source_order,
            )),
            if requires_mask { clip_chain_fingerprint(&self.chain) } else { 0 },
            if requires_mask { self.shape_generation } else { 0 },
            requires_mask,
        ))
    }
}

impl Default for CrossPlaneClipChain {
    fn default() -> Self {
        Self::new()
    }
}
