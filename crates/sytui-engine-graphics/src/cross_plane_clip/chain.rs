use super::error::next_shape_generation;
use super::geometry::{
    clip_chain_fingerprint, paint_rect_from_interaction, paint_rect_from_layout,
    validate_cross_plane_geometry,
};
use super::mask_build::{build_rounded_mask, rounded_corner_conflict};
use super::{
    CrossPlaneClipError, CrossPlaneClipErrorKind, CrossPlaneClipMask, CrossPlaneClipResult,
    CrossPlaneClipVisibility, CrossPlaneLogicalVisibility, CrossPlaneVisibilityBinding,
    InteractionRect, LayoutPlacement, LayoutRect, LayoutResult, MAX_CROSS_PLANE_CLIPS,
    PaintClipChain, PaintClipShape, PaintRect, intersect_layout_rects,
    resolve_rect_visibility_with_metadata,
};

/// An immutable clip chain used by all output planes.
///
/// Rectangular entries stay on the allocation-free fast path. Rounded entries
/// retain their conservative outer rectangle for shared layout, hit, and
/// damage geometry; callers that need exact pixels request the bounded mask
/// with [`Self::mask_for`].
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CrossPlaneClipChain {
    chain: PaintClipChain,
    shape_generation: u64,
}

impl CrossPlaneClipChain {
    /// Construct an unbounded chain. An unbounded chain leaves its source
    /// bounds unchanged.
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
    /// Entries are nested in iterator order. An empty iterator produces an
    /// unbounded chain.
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
    /// This crate-visible extension is used by lowering contexts that combine
    /// rounded scopes before resolving one exact output token.
    ///
    /// # Errors
    ///
    /// Returns [`CrossPlaneClipError`] when the input or the current state is rejected.
    pub fn with_paint_clip(&self, clip: crate::PaintClip) -> Result<Self, CrossPlaneClipError> {
        Self::from_paint_chain(self.chain.with_clip(clip)?)
    }

    /// Append a root rectangular entry and return a new immutable chain.
    ///
    /// # Errors
    ///
    /// Returns an error when `rect` or the resulting chain is invalid.
    pub fn with_root_rect(&self, rect: PaintRect) -> Result<Self, CrossPlaneClipError> {
        Self::from_paint_chain(self.chain.with_root_clip(crate::PaintClip::rect(rect))?)
    }

    /// Return the underlying immutable `PaintIR` chain.
    #[must_use]
    pub const fn paint_chain(&self) -> &PaintClipChain {
        &self.chain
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

    /// Return whether this chain requires exact rounded raster coverage.
    #[must_use]
    pub fn requires_mask(&self) -> bool {
        self.has_rounded_clips()
    }

    /// Return the number of non-zero-radius rounded entries.
    #[must_use]
    pub fn rounded_clip_count(&self) -> usize {
        self.chain
            .clips()
            .iter()
            .filter(|clip| {
                matches!(clip.shape(), PaintClipShape::RoundedRect { radii, .. } if !radii.is_zero())
            })
            .count()
    }

    /// Return the admitted shape generation used by exact rounded damage.
    #[must_use]
    pub const fn shape_generation(&self) -> u64 {
        self.shape_generation
    }

    /// Resolve one source bounds rectangle before resource or placement work.
    ///
    /// The returned rectangle is the sole visibility result for the cell,
    /// raster, placement, hit, and damage adapters.
    ///
    /// # Errors
    ///
    /// Returns an error when a non-empty source rectangle is outside the
    /// bounded `PaintIR` coordinate domain.
    pub fn resolve(&self, source: PaintRect) -> Result<CrossPlaneClipResult, CrossPlaneClipError> {
        let clip = (!self.is_unbounded()).then_some(self.effective_bounds()).flatten();
        let mut visibility = resolve_rect_visibility_with_metadata(
            source,
            clip,
            self.is_effectively_empty(),
            0,
            false,
        )?;
        let requires_mask = self.requires_mask_for(visibility.visible_bounds())?;
        visibility.requires_mask = requires_mask;
        visibility.shape_hash =
            requires_mask.then(|| clip_chain_fingerprint(&self.chain)).unwrap_or(0);
        visibility.shape_generation = if requires_mask { self.shape_generation } else { 0 };
        Ok(visibility)
    }

    /// Resolve one source rectangle and build an exact rounded mask when the
    /// chain contains a non-zero-radius rounded entry.
    ///
    /// Rectangular chains return a visibility result without allocating a
    /// mask. Rounded masks are allocated only for the resolved outer
    /// intersection, never for the full source rectangle or viewport.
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

    /// Alias for [`Self::resolve_with_mask`].
    ///
    /// # Errors
    ///
    /// Returns an error when source geometry, transform support, or bounded
    /// mask allocation is invalid.
    pub fn resolve_rounded(
        &self,
        source: PaintRect,
    ) -> Result<CrossPlaneClipVisibility, CrossPlaneClipError> {
        self.resolve_with_mask(source)
    }

    /// Build an exact rounded mask for one source rectangle.
    ///
    /// `None` means the source is empty, fully clipped, or the chain is
    /// rectangular-only. The rectangular result from [`Self::resolve`] remains
    /// the canonical allocation and placement bound in all cases.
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

    /// Alias for [`Self::mask_for`].
    ///
    /// # Errors
    ///
    /// Returns an error when source geometry, transform support, or bounded
    /// mask allocation is invalid.
    pub fn rounded_mask(
        &self,
        source: PaintRect,
    ) -> Result<Option<CrossPlaneClipMask>, CrossPlaneClipError> {
        self.mask_for(source)
    }

    /// Resolve one layout rectangle and build an exact rounded mask when
    /// needed.
    ///
    /// # Errors
    ///
    /// Returns an error when source geometry, transform support, or bounded
    /// mask allocation is invalid.
    pub fn resolve_layout_with_mask(
        &self,
        source: LayoutRect,
    ) -> Result<CrossPlaneClipVisibility, CrossPlaneClipError> {
        self.resolve_with_mask(paint_rect_from_layout(source)?)
    }

    /// Resolve one interaction rectangle and build an exact rounded mask when
    /// needed.
    ///
    /// # Errors
    ///
    /// Returns an error when source geometry, transform support, or bounded
    /// mask allocation is invalid.
    pub fn resolve_interaction_with_mask(
        &self,
        source: InteractionRect,
    ) -> Result<CrossPlaneClipVisibility, CrossPlaneClipError> {
        self.resolve_with_mask(paint_rect_from_interaction(source)?)
    }

    /// Alias for [`Self::mask_for`].
    ///
    /// # Errors
    ///
    /// Returns an error when source geometry, transform support, or bounded
    /// mask allocation is invalid.
    pub fn resolve_mask(
        &self,
        source: PaintRect,
    ) -> Result<Option<CrossPlaneClipMask>, CrossPlaneClipError> {
        self.mask_for(source)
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

    /// Resolve one layout rectangle using the same canonical intersection.
    ///
    /// # Errors
    ///
    /// Returns an error when the layout rectangle cannot be represented in the
    /// `PaintIR` coordinate domain.
    pub fn resolve_layout(
        &self,
        source: LayoutRect,
    ) -> Result<CrossPlaneClipResult, CrossPlaneClipError> {
        self.resolve(paint_rect_from_layout(source)?)
    }

    /// Resolve one layout rectangle into typed logical visibility.
    ///
    /// Unlike [`Self::resolve`], this result cannot be mistaken for device
    /// pixels and is the input expected by cell and pixel projection adapters.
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

    /// Resolve one interaction rectangle using the same canonical intersection.
    ///
    /// # Errors
    ///
    /// Returns an error when the interaction rectangle cannot be represented in
    /// the bounded `PaintIR` coordinate domain.
    pub fn resolve_interaction(
        &self,
        source: InteractionRect,
    ) -> Result<CrossPlaneClipResult, CrossPlaneClipError> {
        self.resolve(paint_rect_from_interaction(source)?)
    }

    /// Resolve one admitted layout placement, including its layout clip.
    ///
    /// The returned logical visibility is suitable for both cell output and
    /// generation-checked pixel projection.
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

    /// Resolve every placement in one layout using one geometry snapshot.
    ///
    /// Layout results assign `source_order` while appending placements.  The
    /// frame path can therefore validate that ordering once and resolve each
    /// entry without rescanning the layout or recomputing its hash.
    ///
    /// # Errors
    ///
    /// Returns [`CrossPlaneClipError`] when the input or the current state is rejected.
    pub fn resolve_placements(
        &self,
        layout: &LayoutResult,
    ) -> Result<Vec<Option<CrossPlaneLogicalVisibility>>, CrossPlaneClipError> {
        let layout_geometry_hash = layout.geometry_hash();
        let mut visibilities = Vec::with_capacity(layout.placements.len());
        for (index, placement) in layout.placements.iter().enumerate() {
            if placement.source_order != index {
                return Err(CrossPlaneClipError::invalid(
                    "cross-plane layout placement source order is not its index",
                ));
            }
            let visibility = self.resolve_placement_with_hash(layout_geometry_hash, placement)?;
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
            requires_mask.then(|| clip_chain_fingerprint(&self.chain)).unwrap_or(0),
            if requires_mask { self.shape_generation } else { 0 },
            requires_mask,
        ))
    }

    /// Resolve a source rectangle under this chain.
    ///
    /// This is an alias for [`Self::resolve`].
    ///
    /// # Errors
    ///
    /// Returns an error when `source` is malformed or outside the bounded
    /// `PaintIR` coordinate domain.
    pub fn resolve_rect(
        &self,
        source: PaintRect,
    ) -> Result<CrossPlaneClipResult, CrossPlaneClipError> {
        self.resolve(source)
    }
}

impl Default for CrossPlaneClipChain {
    fn default() -> Self {
        Self::new()
    }
}
