//! Shared rectangular visibility for the cell and graphics lowering paths.
//!
//! A [`PaintClipChain`] already owns clip admission and nested intersection.
//! This module keeps the result of applying that chain to one paint bounds and
//! exposes the same visible rectangle to every lowerer.  Empty visibility is
//! represented by `None`; callers can therefore check visibility before
//! allocating a resource or a placement.

use std::fmt;

use sytui_protocol::ClipRect;

use crate::{
    CellSpan, InteractionRect, LayoutPlacement, LayoutRect, LayoutResult, PaintClipChain,
    PaintClipKind, PaintError, PaintErrorKind, PaintRect,
};

/// The largest rectangular clip chain accepted by this cross-plane adapter.
pub const MAX_CROSS_PLANE_CLIPS: usize = crate::MAX_PAINT_CLIPS;
/// The bounded number of old/new regions retained by one damage result.
pub const MAX_CROSS_PLANE_DAMAGE_REGIONS: usize = 2;

/// Classification for cross-plane clip admission failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CrossPlaneClipErrorKind {
    /// A supplied rectangle or chain is malformed.
    InvalidInput,
    /// A rectangle is outside the bounded paint coordinate domain.
    InvalidGeometry,
    /// The chain contains a clip shape deferred to the rounded-clip lowerer.
    UnsupportedShape,
    /// The chain contains a shear or rotation that is not rectangular.
    UnsupportedTransform,
    /// A clip or conversion bound was exceeded.
    LimitExceeded,
    /// Checked rectangle arithmetic overflowed.
    ArithmeticOverflow,
}

/// Error returned while resolving cross-plane rectangular visibility.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CrossPlaneClipError {
    kind: CrossPlaneClipErrorKind,
    message: String,
}

impl CrossPlaneClipError {
    fn new(kind: CrossPlaneClipErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    fn from_paint(error: &PaintError) -> Self {
        let kind = match error.kind() {
            PaintErrorKind::InvalidInput | PaintErrorKind::InvalidResource => {
                CrossPlaneClipErrorKind::InvalidInput
            }
            PaintErrorKind::InvalidGeometry => CrossPlaneClipErrorKind::InvalidGeometry,
            PaintErrorKind::LimitExceeded => CrossPlaneClipErrorKind::LimitExceeded,
            PaintErrorKind::ArithmeticOverflow => CrossPlaneClipErrorKind::ArithmeticOverflow,
        };
        Self::new(kind, error.message())
    }

    fn invalid(message: impl Into<String>) -> Self {
        Self::new(CrossPlaneClipErrorKind::InvalidInput, message)
    }

    fn geometry(message: impl Into<String>) -> Self {
        Self::new(CrossPlaneClipErrorKind::InvalidGeometry, message)
    }

    fn unsupported(message: impl Into<String>) -> Self {
        Self::new(CrossPlaneClipErrorKind::UnsupportedShape, message)
    }

    fn unsupported_transform(message: impl Into<String>) -> Self {
        Self::new(CrossPlaneClipErrorKind::UnsupportedTransform, message)
    }

    fn overflow(message: impl Into<String>) -> Self {
        Self::new(CrossPlaneClipErrorKind::ArithmeticOverflow, message)
    }

    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(&self) -> CrossPlaneClipErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for CrossPlaneClipError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for CrossPlaneClipError {}

impl From<PaintError> for CrossPlaneClipError {
    fn from(error: PaintError) -> Self {
        Self::from_paint(&error)
    }
}

/// An immutable rectangular clip chain used by all output planes.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CrossPlaneClipChain {
    chain: PaintClipChain,
}

impl CrossPlaneClipChain {
    /// Construct an unbounded chain. An unbounded chain leaves its source
    /// bounds unchanged.
    #[must_use]
    pub fn new() -> Self {
        Self { chain: PaintClipChain::new() }
    }

    /// Construct a chain from an existing `PaintIR` chain.
    ///
    /// Rounded entries are rejected here; their pixel-mask and promotion
    /// policy belongs to the later rounded-clip lowerer.
    ///
    /// # Errors
    ///
    /// Returns an error when the chain is invalid or contains a non-rectangular
    /// entry.
    pub fn from_paint_chain(chain: PaintClipChain) -> Result<Self, CrossPlaneClipError> {
        chain.validate()?;
        reject_non_rectangular(&chain)?;
        if chain.len() > MAX_CROSS_PLANE_CLIPS {
            return Err(CrossPlaneClipError::new(
                CrossPlaneClipErrorKind::LimitExceeded,
                format!("cross-plane clip chain exceeds maximum {MAX_CROSS_PLANE_CLIPS} entries"),
            ));
        }
        Ok(Self { chain })
    }

    /// Construct a chain from a borrowed `PaintIR` chain.
    ///
    /// # Errors
    ///
    /// Returns an error when the chain is invalid or contains a non-rectangular
    /// entry.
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
        resolve_rect_visibility(source, clip, self.is_effectively_empty())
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
        let clip = (!self.is_unbounded()).then_some(self.effective_bounds()).flatten();
        resolve_logical_visibility(
            source,
            clip.map(|rect| LayoutRect {
                x: rect.x,
                y: rect.y,
                width: rect.width,
                height: rect.height,
            }),
            self.is_effectively_empty(),
        )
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
    pub(crate) fn resolve_placements(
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
        Ok(CrossPlaneLogicalVisibility::from_resolved_bound(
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

/// One source rectangle and its resolved cross-plane visibility.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CrossPlaneClipResult {
    source: PaintRect,
    clip: Option<PaintRect>,
    visible: Option<PaintRect>,
    unbounded: bool,
}

impl CrossPlaneClipResult {
    /// Return the un-clipped source bounds.
    #[must_use]
    pub const fn source_bounds(self) -> PaintRect {
        self.source
    }

    /// Return the un-clipped source bounds.
    #[must_use]
    pub const fn bounds(self) -> PaintRect {
        self.source_bounds()
    }

    /// Return the effective chain clip, if it has a non-empty intersection.
    #[must_use]
    pub const fn clip_bounds(self) -> Option<PaintRect> {
        self.clip
    }

    /// Return the one canonical visible rectangle.
    #[must_use]
    pub const fn visible_bounds(self) -> Option<PaintRect> {
        self.visible
    }

    /// Return the canonical visible rectangle using the common rect spelling.
    #[must_use]
    pub const fn visible_rect(self) -> Option<PaintRect> {
        self.visible_bounds()
    }

    /// Return this result as typed logical cell visibility.
    #[must_use]
    pub const fn logical_visibility(self) -> CrossPlaneLogicalVisibility {
        CrossPlaneLogicalVisibility {
            source: LayoutRect {
                x: self.source.x,
                y: self.source.y,
                width: self.source.width,
                height: self.source.height,
            },
            clip: match self.clip {
                Some(rect) => Some(LayoutRect {
                    x: rect.x,
                    y: rect.y,
                    width: rect.width,
                    height: rect.height,
                }),
                None => None,
            },
            visible: match self.visible {
                Some(rect) => Some(LayoutRect {
                    x: rect.x,
                    y: rect.y,
                    width: rect.width,
                    height: rect.height,
                }),
                None => None,
            },
            unbounded: self.unbounded,
            binding: None,
        }
    }

    /// Return the visible rectangle as a lower-layer wire value.
    #[must_use]
    pub fn wire_visible(self) -> Option<ClipRect> {
        self.visible.map(|rect| ClipRect::new(rect.x, rect.y, rect.width, rect.height))
    }

    /// Return whether at least one source point remains visible.
    #[must_use]
    pub const fn is_visible(self) -> bool {
        self.visible.is_some()
    }

    /// Return whether no source point remains visible.
    #[must_use]
    pub const fn is_empty(self) -> bool {
        self.visible.is_none()
    }

    /// Return whether the source is visible without clipping.
    #[must_use]
    pub fn is_fully_visible(self) -> bool {
        match self.visible {
            Some(visible) => visible == self.source,
            None => false,
        }
    }

    /// Return whether the chain imposed no clipping restriction.
    #[must_use]
    pub const fn is_unbounded(self) -> bool {
        self.unbounded
    }

    /// Return the visible bounds used for raster allocation.
    #[must_use]
    pub const fn raster_bounds(self) -> Option<PaintRect> {
        self.visible
    }

    /// Return the visible bounds used for a terminal placement.
    #[must_use]
    pub const fn placement_bounds(self) -> Option<PaintRect> {
        self.visible
    }

    /// Return the visible bounds used for an immutable resource allocation.
    #[must_use]
    pub const fn resource_bounds(self) -> Option<PaintRect> {
        self.visible
    }

    /// Return the visible bounds in layout/cell coordinates.
    #[must_use]
    pub const fn cell_bounds(self) -> Option<LayoutRect> {
        match self.visible {
            Some(rect) => {
                Some(LayoutRect { x: rect.x, y: rect.y, width: rect.width, height: rect.height })
            }
            None => None,
        }
    }

    /// Return the visible bounds in interaction coordinates.
    #[must_use]
    pub fn hit_bounds(self) -> Option<InteractionRect> {
        self.logical_visibility().hit_bounds()
    }

    /// Intersect another `PaintIR` rectangle with the same canonical visibility.
    ///
    /// # Errors
    ///
    /// Returns an error when `rect` is malformed.
    pub fn clip_paint_rect(
        self,
        rect: PaintRect,
    ) -> Result<Option<PaintRect>, CrossPlaneClipError> {
        if rect.width == 0 || rect.height == 0 {
            return Ok(None);
        }
        rect.validate().map_err(|error| CrossPlaneClipError::from_paint(&error))?;
        intersect_paint(rect, self.visible)
    }

    /// Intersect a layout rectangle with the canonical visibility.
    ///
    /// `None` means that the rectangle is empty, malformed, or fully clipped.
    #[must_use]
    pub fn clip_layout_rect(self, rect: LayoutRect) -> Option<LayoutRect> {
        let visible = self.visible?;
        intersect_edges(edges_layout(rect)?, edges_paint(visible)?).and_then(layout_from_edges)
    }

    /// Intersect an interaction rectangle with the canonical visibility.
    ///
    /// `None` means that the rectangle is empty, malformed, or fully clipped.
    #[must_use]
    pub fn clip_interaction_rect(self, rect: InteractionRect) -> Option<InteractionRect> {
        let visible = self.visible?;
        intersect_edges(edges_interaction(rect).ok()??, edges_paint(visible)?)
            .and_then(interaction_from_edges)
    }

    /// Return whether a complete grapheme span fits inside the visible cell
    /// rectangle. A span is admitted atomically; no continuation cell is ever
    /// left partially visible.
    #[must_use]
    pub fn contains_cell_span(self, span: &CellSpan) -> bool {
        self.contains_cell_span_at(span, (0, 0))
    }

    /// Return whether a complete grapheme span fits inside the visible cell
    /// rectangle after translating its frame by `(x, y)` cells.
    #[must_use]
    pub fn contains_cell_span_at(self, span: &CellSpan, origin: (i32, i32)) -> bool {
        cell_span_fits(self.visible, span.row(), span.column(), span.width(), origin)
    }

    /// Return the source-space crop corresponding to the visible destination.
    ///
    /// Leading source edges use floor and trailing edges use ceil so a
    /// partially visible destination still retains every touched source pixel.
    /// `None` means no resource pixels or placement work is needed.
    ///
    /// # Errors
    ///
    /// Returns an error when `source` is malformed or checked mapping arithmetic
    /// overflows.
    pub fn source_crop(self, source: PaintRect) -> Result<Option<PaintRect>, CrossPlaneClipError> {
        let Some(visible) = self.visible else { return Ok(None) };
        if source.width == 0 || source.height == 0 {
            return Ok(None);
        }
        source.validate().map_err(|error| CrossPlaneClipError::from_paint(&error))?;
        let destination = edges_paint(self.source)
            .ok_or_else(|| CrossPlaneClipError::geometry("cross-plane destination is empty"))?;
        let visible = edges_paint(visible)
            .ok_or_else(|| CrossPlaneClipError::geometry("cross-plane visibility is empty"))?;
        let source_edges = edges_paint(source)
            .ok_or_else(|| CrossPlaneClipError::geometry("cross-plane source crop is empty"))?;
        let destination_width = destination.2 - destination.0;
        let destination_height = destination.3 - destination.1;
        let source_left = source_edges
            .0
            .checked_add(scaled_floor(visible.0 - destination.0, destination_width, source.width)?)
            .ok_or_else(|| {
                CrossPlaneClipError::overflow("cross-plane source crop left overflowed")
            })?;
        let source_top = source_edges
            .1
            .checked_add(scaled_floor(
                visible.1 - destination.1,
                destination_height,
                source.height,
            )?)
            .ok_or_else(|| {
                CrossPlaneClipError::overflow("cross-plane source crop top overflowed")
            })?;
        let source_right = source_edges
            .0
            .checked_add(scaled_ceil(visible.2 - destination.0, destination_width, source.width)?)
            .ok_or_else(|| {
                CrossPlaneClipError::overflow("cross-plane source crop right overflowed")
            })?;
        let source_bottom = source_edges
            .1
            .checked_add(scaled_ceil(visible.3 - destination.1, destination_height, source.height)?)
            .ok_or_else(|| {
                CrossPlaneClipError::overflow("cross-plane source crop bottom overflowed")
            })?;
        let left = source_left.max(source_edges.0);
        let top = source_top.max(source_edges.1);
        let right = source_right.min(source_edges.2);
        let bottom = source_bottom.min(source_edges.3);
        if left >= right || top >= bottom {
            return Ok(None);
        }
        let result = paint_from_edges(left, top, right, bottom, "cross-plane source crop")?;
        Ok(Some(result))
    }

    /// Return a stable geometry fingerprint for deterministic cache keys.
    #[must_use]
    pub fn geometry_hash(self) -> u64 {
        let mut hash = 14_695_981_039_346_656_037_u64;
        fingerprint_rect(&mut hash, self.source);
        fingerprint_option_rect(&mut hash, self.clip);
        fingerprint_option_rect(&mut hash, self.visible);
        hash ^= u64::from(self.unbounded);
        hash.wrapping_mul(1_099_511_628_211)
    }

    /// Return a stable geometry fingerprint using the generic spelling.
    #[must_use]
    pub fn fingerprint(self) -> u64 {
        self.geometry_hash()
    }

    /// Compute damage needed to move from this visibility to `next`.
    ///
    /// The old and new visible bounds are unioned. Consequently a narrowed or
    /// removed clip includes the pixels that must be cleared from the old
    /// intersection.
    ///
    /// # Errors
    ///
    /// Returns an error when the old/new damage union cannot be represented
    /// safely.
    pub fn damage_to(self, next: Self) -> Result<CrossPlaneDamage, CrossPlaneClipError> {
        CrossPlaneDamage::between(self, next)
    }
}

/// One resolved rectangular visibility in logical cell coordinates.
///
/// Device-pixel bounds are intentionally not stored here. A current
/// [`PixelGeometryWitness`](crate::PixelGeometryWitness) and layout identity
/// must be supplied to the pixel adapter before a device rectangle is made.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct CrossPlaneVisibilityBinding {
    layout_geometry_hash: u64,
    placement_id: u64,
    placement_generation: u64,
    placement_source_order: usize,
}

impl CrossPlaneVisibilityBinding {
    pub(crate) const fn new(
        layout_geometry_hash: u64,
        placement_id: u64,
        placement_generation: u64,
        placement_source_order: usize,
    ) -> Self {
        Self { layout_geometry_hash, placement_id, placement_generation, placement_source_order }
    }

    /// Return the layout geometry identity.
    #[must_use]
    pub const fn layout_geometry_hash(self) -> u64 {
        self.layout_geometry_hash
    }

    /// Return the placement identity.
    #[must_use]
    pub const fn placement_id(self) -> u64 {
        self.placement_id
    }

    /// Return the placement generation.
    #[must_use]
    pub const fn placement_generation(self) -> u64 {
        self.placement_generation
    }

    /// Return the placement traversal order.
    #[must_use]
    pub const fn placement_source_order(self) -> usize {
        self.placement_source_order
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CrossPlaneLogicalVisibility {
    source: LayoutRect,
    clip: Option<LayoutRect>,
    visible: Option<LayoutRect>,
    unbounded: bool,
    binding: Option<CrossPlaneVisibilityBinding>,
}

impl CrossPlaneLogicalVisibility {
    pub(crate) const fn from_resolved_bound(
        source: LayoutRect,
        clip: Option<LayoutRect>,
        visible: Option<LayoutRect>,
        unbounded: bool,
        binding: Option<CrossPlaneVisibilityBinding>,
    ) -> Self {
        Self { source, clip, visible, unbounded, binding }
    }

    /// Return the un-clipped logical source bounds.
    #[must_use]
    pub const fn source_bounds(self) -> LayoutRect {
        self.source
    }

    /// Return the effective logical clip, when one is present.
    #[must_use]
    pub const fn clip_bounds(self) -> Option<LayoutRect> {
        self.clip
    }

    /// Return the canonical logical visible rectangle.
    #[must_use]
    pub const fn visible_bounds(self) -> Option<LayoutRect> {
        self.visible
    }

    /// Return the canonical logical visible rectangle.
    #[must_use]
    pub const fn visible_rect(self) -> Option<LayoutRect> {
        self.visible_bounds()
    }

    /// Return whether any logical cell remains visible.
    #[must_use]
    pub const fn is_visible(self) -> bool {
        self.visible.is_some()
    }

    /// Return whether no logical cell remains visible.
    #[must_use]
    pub const fn is_empty(self) -> bool {
        self.visible.is_none()
    }

    pub(crate) fn is_valid(self) -> bool {
        let valid = |rect: LayoutRect| {
            if rect.width == 0 || rect.height == 0 {
                return false;
            }
            PaintRect::new(rect.x, rect.y, rect.width, rect.height).validate().is_ok()
        };
        valid(self.source) && self.clip.is_none_or(valid) && self.visible.is_none_or(valid)
    }

    /// Return whether the source is visible without clipping.
    #[must_use]
    pub fn is_fully_visible(self) -> bool {
        self.visible == Some(self.source)
    }

    /// Return whether the clip chain is unbounded.
    #[must_use]
    pub const fn is_unbounded(self) -> bool {
        self.unbounded
    }

    /// Return the layout/placement identity captured at resolution time.
    #[must_use]
    pub const fn binding(self) -> Option<CrossPlaneVisibilityBinding> {
        self.binding
    }

    /// Return whether this visibility is bound to an admitted placement.
    #[must_use]
    pub const fn is_bound(self) -> bool {
        self.binding.is_some()
    }

    /// Require this visibility to belong to the supplied layout placement.
    ///
    /// # Errors
    ///
    /// Returns an error when the visibility was resolved without a binding or
    /// belongs to another layout/placement identity.
    pub fn require_binding(
        self,
        layout: &LayoutResult,
        placement: &LayoutPlacement,
    ) -> Result<(), CrossPlaneClipError> {
        if self.binding.is_none() {
            return Err(CrossPlaneClipError::invalid(
                "cross-plane logical visibility is not bound to a placement",
            ));
        }
        self.require_binding_with_hash(layout, placement, layout.geometry_hash())
    }

    pub(crate) fn require_binding_with_hash(
        self,
        layout: &LayoutResult,
        placement: &LayoutPlacement,
        layout_geometry_hash: u64,
    ) -> Result<(), CrossPlaneClipError> {
        let Some(binding) = self.binding else {
            return Err(CrossPlaneClipError::invalid(
                "cross-plane logical visibility is not bound to a placement",
            ));
        };
        if binding.layout_geometry_hash != layout_geometry_hash
            || binding.placement_id != placement.id
            || binding.placement_generation != placement.generation
            || binding.placement_source_order != placement.source_order
        {
            return Err(CrossPlaneClipError::invalid(
                "cross-plane logical visibility belongs to another layout placement",
            ));
        }
        if layout.placements.get(placement.source_order) != Some(placement) {
            return Err(CrossPlaneClipError::invalid(
                "cross-plane logical visibility placement is not in the current layout",
            ));
        }
        Ok(())
    }

    /// Return the visible logical bounds used by cell lowering.
    #[must_use]
    pub const fn cell_bounds(self) -> Option<LayoutRect> {
        self.visible
    }

    /// Return the visible logical bounds used by placement geometry.
    #[must_use]
    pub const fn placement_bounds(self) -> Option<LayoutRect> {
        self.visible
    }

    /// Return the visible logical bounds before device-pixel projection.
    #[must_use]
    pub const fn raster_bounds(self) -> Option<LayoutRect> {
        self.visible
    }

    /// Return the visible logical bounds used for resource planning.
    #[must_use]
    pub const fn resource_bounds(self) -> Option<LayoutRect> {
        self.visible
    }

    /// Return the visible logical bounds used by hit testing.
    #[must_use]
    pub fn hit_bounds(self) -> Option<InteractionRect> {
        self.visible.map(|rect| {
            InteractionRect::new(i64::from(rect.x), i64::from(rect.y), rect.width, rect.height)
        })
    }

    /// Return the visible logical bounds as a renderer-neutral rectangle.
    #[must_use]
    pub const fn raster_logical_bounds(self) -> Option<PaintRect> {
        match self.visible {
            Some(rect) => Some(PaintRect::new(rect.x, rect.y, rect.width, rect.height)),
            None => None,
        }
    }

    /// Return the visible logical bounds as the lower-layer wire rectangle.
    #[must_use]
    pub fn wire_visible(self) -> Option<ClipRect> {
        self.visible.map(|rect| ClipRect::new(rect.x, rect.y, rect.width, rect.height))
    }

    /// Return whether a complete grapheme span fits inside the logical clip.
    #[must_use]
    pub fn contains_cell_span(self, span: &CellSpan) -> bool {
        self.contains_cell_span_at(span, (0, 0))
    }

    /// Return whether a complete grapheme span fits after a frame translation.
    #[must_use]
    pub fn contains_cell_span_at(self, span: &CellSpan, origin: (i32, i32)) -> bool {
        cell_span_fits(
            self.visible.map(|rect| PaintRect::new(rect.x, rect.y, rect.width, rect.height)),
            span.row(),
            span.column(),
            span.width(),
            origin,
        )
    }

    /// Return whether a cell span at frame-relative coordinates fits inside
    /// the visible rectangle.
    #[must_use]
    pub fn contains_cell_at(
        self,
        row: usize,
        column: usize,
        width: usize,
        origin: (i32, i32),
    ) -> bool {
        cell_span_fits(
            self.visible.map(|rect| PaintRect::new(rect.x, rect.y, rect.width, rect.height)),
            row,
            column,
            width,
            origin,
        )
    }

    /// Compute logical damage needed to move to `next`.
    ///
    /// # Errors
    ///
    /// Returns an error when the old/new region union cannot be represented.
    pub fn damage_to(self, next: Self) -> Result<CrossPlaneDamage, CrossPlaneClipError> {
        CrossPlaneDamage::between_logical(self, next)
    }

    /// Return a stable logical geometry fingerprint.
    #[must_use]
    pub fn geometry_hash(self) -> u64 {
        let mut hash = 14_695_981_039_346_656_037_u64;
        fingerprint_layout_rect(&mut hash, self.source);
        fingerprint_option_layout_rect(&mut hash, self.clip);
        fingerprint_option_layout_rect(&mut hash, self.visible);
        if let Some(binding) = self.binding {
            hash ^= binding.layout_geometry_hash;
            hash = hash.wrapping_mul(1_099_511_628_211);
            hash ^= binding.placement_id;
            hash = hash.wrapping_mul(1_099_511_628_211);
            hash ^= binding.placement_generation;
            hash = hash.wrapping_mul(1_099_511_628_211);
            hash ^= u64::try_from(binding.placement_source_order).unwrap_or(u64::MAX);
            hash = hash.wrapping_mul(1_099_511_628_211);
        }
        hash ^= u64::from(self.unbounded);
        hash.wrapping_mul(1_099_511_628_211)
    }
}

/// Damage resulting from replacing one resolved visible rectangle with another.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CrossPlaneDamage {
    previous: Option<PaintRect>,
    current: Option<PaintRect>,
    bounds: Option<PaintRect>,
    regions: [PaintRect; MAX_CROSS_PLANE_DAMAGE_REGIONS],
    region_count: u8,
}

impl CrossPlaneDamage {
    /// Compute damage between two resolved visibility results.
    ///
    /// # Errors
    ///
    /// Returns an error when the union cannot be represented safely.
    pub fn between(
        previous: CrossPlaneClipResult,
        current: CrossPlaneClipResult,
    ) -> Result<Self, CrossPlaneClipError> {
        let bounds = damage_from_visible(previous.visible, current.visible)?;
        Ok(Self::new(previous.visible, current.visible, bounds))
    }

    /// Compute damage between two typed logical visibility results.
    ///
    /// # Errors
    ///
    /// Returns an error when the logical region union cannot be represented in
    /// the renderer-neutral rectangle type.
    pub fn between_logical(
        previous: CrossPlaneLogicalVisibility,
        current: CrossPlaneLogicalVisibility,
    ) -> Result<Self, CrossPlaneClipError> {
        let previous =
            previous.visible.map(|rect| PaintRect::new(rect.x, rect.y, rect.width, rect.height));
        let current =
            current.visible.map(|rect| PaintRect::new(rect.x, rect.y, rect.width, rect.height));
        let bounds = damage_from_visible(previous, current)?;
        Ok(Self::new(previous, current, bounds))
    }

    fn new(
        previous: Option<PaintRect>,
        current: Option<PaintRect>,
        bounds: Option<PaintRect>,
    ) -> Self {
        let mut regions = [PaintRect::default(); MAX_CROSS_PLANE_DAMAGE_REGIONS];
        let mut region_count = 0_u8;
        if previous != current {
            if let Some(previous) = previous {
                regions[usize::from(region_count)] = previous;
                region_count = region_count.saturating_add(1);
            }
            if let Some(current) = current {
                regions[usize::from(region_count)] = current;
                region_count = region_count.saturating_add(1);
            }
        }
        Self { previous, current, bounds, regions, region_count }
    }

    /// Return the previous visible bounds.
    #[must_use]
    pub const fn previous(self) -> Option<PaintRect> {
        self.previous
    }

    /// Return the current visible bounds.
    #[must_use]
    pub const fn current(self) -> Option<PaintRect> {
        self.current
    }

    /// Return the union that must be repainted or cleared.
    #[must_use]
    pub const fn bounds(self) -> Option<PaintRect> {
        self.bounds
    }

    /// Return the bounded old/new repaint regions in deterministic order.
    #[must_use]
    pub fn regions(&self) -> &[PaintRect] {
        &self.regions[..usize::from(self.region_count)]
    }

    /// Return the bounded old/new regions as terminal-neutral wire values.
    pub fn wire_regions(&self) -> impl Iterator<Item = ClipRect> + '_ {
        self.regions()
            .iter()
            .copied()
            .map(|rect| ClipRect::new(rect.x, rect.y, rect.width, rect.height))
    }

    /// Return the number of bounded old/new repaint regions.
    #[must_use]
    pub const fn region_count(self) -> usize {
        self.region_count as usize
    }

    /// Return whether the replacement produces no damage.
    #[must_use]
    pub const fn is_empty(self) -> bool {
        self.bounds.is_none()
    }

    /// Return whether the replacement is a no-op.
    #[must_use]
    pub fn is_noop(self) -> bool {
        self.previous == self.current
    }

    /// Return whether old pixels must be cleared because visibility shrank or
    /// moved away.
    #[must_use]
    pub fn clears_stale_pixels(self) -> bool {
        self.previous.is_some() && self.previous != self.current
    }
}

/// Resolve one `PaintIR` chain and source bounds.
///
/// This free-function spelling keeps the canonical pass convenient for
/// lowerers that do not need to retain a chain wrapper.
///
/// # Errors
///
/// Returns an error when the chain contains unsupported geometry or `source`
/// is outside the bounded `PaintIR` coordinate domain.
pub fn resolve_cross_plane_clip(
    chain: &PaintClipChain,
    source: PaintRect,
) -> Result<CrossPlaneClipResult, CrossPlaneClipError> {
    reject_non_rectangular(chain)?;
    let clip = (!chain.is_unbounded()).then_some(chain.effective_bounds()).flatten();
    resolve_rect_visibility(source, clip, chain.is_effectively_empty())
}

/// Alias for [`resolve_cross_plane_clip`].
///
/// # Errors
///
/// Returns an error when the chain contains unsupported geometry or `source`
/// is outside the bounded `PaintIR` coordinate domain.
pub fn resolve_clip_chain(
    chain: &PaintClipChain,
    source: PaintRect,
) -> Result<CrossPlaneClipResult, CrossPlaneClipError> {
    resolve_cross_plane_clip(chain, source)
}

/// Compute the repaint/clear union for old and new visible bounds.
///
/// Equal bounds return `None`, while a removed or narrowed visible rectangle
/// retains the complete old bounds so no stale pixels survive.
///
/// # Errors
///
/// Returns an error when a non-empty bound is malformed or the union cannot be
/// represented in the bounded `PaintIR` coordinate domain.
pub fn damage_bounds(
    previous: Option<PaintRect>,
    current: Option<PaintRect>,
) -> Result<Option<PaintRect>, CrossPlaneClipError> {
    Ok(damage_regions(previous, current)?.bounds())
}

/// Compute bounded old/new regions for a visibility replacement.
///
/// The returned region set contains at most the previous and current visible
/// rectangles. Keeping them separate avoids turning a far move into one huge
/// repaint rectangle; [`CrossPlaneDamage::bounds`] remains available as a
/// conservative union for callers that explicitly need it.
///
/// # Errors
///
/// Returns an error when a non-empty bound is malformed or the union cannot be
/// represented in the bounded `PaintIR` coordinate domain.
pub fn damage_regions(
    previous: Option<PaintRect>,
    current: Option<PaintRect>,
) -> Result<CrossPlaneDamage, CrossPlaneClipError> {
    for rect in [previous, current].into_iter().flatten() {
        if rect.width == 0 || rect.height == 0 {
            return Err(CrossPlaneClipError::geometry(
                "cross-plane damage rectangle must be non-empty",
            ));
        }
        rect.validate().map_err(|error| CrossPlaneClipError::from_paint(&error))?;
    }
    let bounds = damage_from_visible(previous, current)?;
    Ok(CrossPlaneDamage::new(previous, current, bounds))
}

/// Alias for [`damage_bounds`].
///
/// # Errors
///
/// Returns an error when a non-empty bound is malformed or the union cannot be
/// represented in the bounded `PaintIR` coordinate domain.
pub fn cross_plane_damage(
    previous: Option<PaintRect>,
    current: Option<PaintRect>,
) -> Result<Option<PaintRect>, CrossPlaneClipError> {
    damage_bounds(previous, current)
}

pub(crate) fn intersect_paint_rects(
    left: PaintRect,
    right: PaintRect,
) -> Result<Option<PaintRect>, CrossPlaneClipError> {
    intersect_paint(left, Some(right))
}

pub(crate) fn resolve_rect_visibility(
    source: PaintRect,
    clip: Option<PaintRect>,
    empty_clip: bool,
) -> Result<CrossPlaneClipResult, CrossPlaneClipError> {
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
    Ok(CrossPlaneClipResult { source, clip, visible, unbounded: clip.is_none() && !empty_clip })
}

pub(crate) fn resolve_logical_visibility(
    source: LayoutRect,
    clip: Option<LayoutRect>,
    empty_clip: bool,
) -> Result<CrossPlaneLogicalVisibility, CrossPlaneClipError> {
    let source = source_to_paint(source)?;
    let clip = clip.map(source_to_paint).transpose()?;
    resolve_rect_visibility(source, clip, empty_clip).map(CrossPlaneClipResult::logical_visibility)
}

pub(crate) fn intersect_layout_rects(left: LayoutRect, right: LayoutRect) -> Option<LayoutRect> {
    intersect_edges(edges_layout(left)?, edges_layout(right)?).and_then(layout_from_edges)
}

pub(crate) fn intersect_interaction_rects(
    left: InteractionRect,
    right: InteractionRect,
) -> crate::EngineResult<InteractionRect> {
    let left_edges = edges_interaction(left)?;
    let right_edges = edges_interaction(right)?;
    let Some(left_edges) = left_edges else {
        return Ok(InteractionRect::new(
            left.column.max(right.column),
            left.row.max(right.row),
            0,
            0,
        ));
    };
    let Some(right_edges) = right_edges else {
        return Ok(InteractionRect::new(
            left.column.max(right.column),
            left.row.max(right.row),
            0,
            0,
        ));
    };
    let Some((column, row, right_column, bottom_row)) = intersect_edges(left_edges, right_edges)
    else {
        return Ok(InteractionRect::new(
            left.column.max(right.column),
            left.row.max(right.row),
            0,
            0,
        ));
    };
    Ok(InteractionRect::new(
        column,
        row,
        u32::try_from(right_column - column).unwrap_or(u32::MAX),
        u32::try_from(bottom_row - row).unwrap_or(u32::MAX),
    ))
}

pub(crate) fn cell_span_fits(
    visible: Option<PaintRect>,
    row: usize,
    column: usize,
    width: usize,
    origin: (i32, i32),
) -> bool {
    let Some(visible) = visible else { return false };
    if width == 0 {
        return false;
    }
    let Ok(column) = i64::try_from(column) else { return false };
    let Ok(row) = i64::try_from(row) else { return false };
    let Ok(width) = i64::try_from(width) else { return false };
    let Some(column) = column.checked_add(i64::from(origin.0)) else { return false };
    let Some(row) = row.checked_add(i64::from(origin.1)) else { return false };
    let Some(right) = column.checked_add(width) else { return false };
    let Some(bottom) = row.checked_add(1) else { return false };
    let Some((left, top, clip_right, clip_bottom)) = edges_paint(visible) else { return false };
    column >= left && right <= clip_right && row >= top && bottom <= clip_bottom
}

fn reject_non_rectangular(chain: &PaintClipChain) -> Result<(), CrossPlaneClipError> {
    for clip in chain.clips() {
        if clip.kind() == PaintClipKind::RoundedRect {
            return Err(CrossPlaneClipError::unsupported(
                "rounded clips require the rounded cross-plane lowerer",
            ));
        }
        let transform = clip.transform();
        if transform.m12 != 0 || transform.m21 != 0 {
            return Err(CrossPlaneClipError::unsupported_transform(
                "cross-plane rectangular clips require translation or axis-aligned scale",
            ));
        }
    }
    Ok(())
}

type Edges = (i64, i64, i64, i64);

fn edges_paint(rect: PaintRect) -> Option<Edges> {
    if rect.width == 0 || rect.height == 0 {
        return None;
    }
    Some((
        i64::from(rect.x),
        i64::from(rect.y),
        i64::from(rect.x).checked_add(i64::from(rect.width))?,
        i64::from(rect.y).checked_add(i64::from(rect.height))?,
    ))
}

fn edges_layout(rect: LayoutRect) -> Option<Edges> {
    if rect.width == 0 || rect.height == 0 {
        return None;
    }
    Some((
        i64::from(rect.x),
        i64::from(rect.y),
        i64::from(rect.x).checked_add(i64::from(rect.width))?,
        i64::from(rect.y).checked_add(i64::from(rect.height))?,
    ))
}

fn edges_interaction(rect: InteractionRect) -> crate::EngineResult<Option<Edges>> {
    if rect.width == 0 || rect.height == 0 {
        return Ok(None);
    }
    Ok(Some((
        rect.column,
        rect.row,
        rect.column
            .checked_add(i64::from(rect.width))
            .ok_or_else(|| crate::EngineError::invalid_input("hit rectangle edge overflows"))?,
        rect.row
            .checked_add(i64::from(rect.height))
            .ok_or_else(|| crate::EngineError::invalid_input("hit rectangle edge overflows"))?,
    )))
}

fn intersect_edges(left: Edges, right: Edges) -> Option<Edges> {
    let output =
        (left.0.max(right.0), left.1.max(right.1), left.2.min(right.2), left.3.min(right.3));
    (output.0 < output.2 && output.1 < output.3).then_some(output)
}

fn paint_from_edges(
    left: i64,
    top: i64,
    right: i64,
    bottom: i64,
    label: &str,
) -> Result<PaintRect, CrossPlaneClipError> {
    if right <= left || bottom <= top {
        return Err(CrossPlaneClipError::geometry(format!("{label} is empty")));
    }
    let rect = PaintRect::new(
        i32::try_from(left)
            .map_err(|_| CrossPlaneClipError::overflow(format!("{label} x overflowed")))?,
        i32::try_from(top)
            .map_err(|_| CrossPlaneClipError::overflow(format!("{label} y overflowed")))?,
        u32::try_from(right - left)
            .map_err(|_| CrossPlaneClipError::overflow(format!("{label} width overflowed")))?,
        u32::try_from(bottom - top)
            .map_err(|_| CrossPlaneClipError::overflow(format!("{label} height overflowed")))?,
    );
    rect.validate().map_err(|error| CrossPlaneClipError::from_paint(&error))?;
    Ok(rect)
}

fn layout_from_edges(edges: Edges) -> Option<LayoutRect> {
    Some(LayoutRect {
        x: i32::try_from(edges.0).ok()?,
        y: i32::try_from(edges.1).ok()?,
        width: u32::try_from(edges.2.checked_sub(edges.0)?).ok()?,
        height: u32::try_from(edges.3.checked_sub(edges.1)?).ok()?,
    })
}

fn interaction_from_edges(edges: Edges) -> Option<InteractionRect> {
    Some(InteractionRect::new(
        edges.0,
        edges.1,
        u32::try_from(edges.2.checked_sub(edges.0)?).ok()?,
        u32::try_from(edges.3.checked_sub(edges.1)?).ok()?,
    ))
}

fn paint_rect_from_layout(rect: LayoutRect) -> Result<PaintRect, CrossPlaneClipError> {
    if rect.width == 0 || rect.height == 0 {
        return Ok(PaintRect::new(rect.x, rect.y, rect.width, rect.height));
    }
    let _ = edges_layout(rect)
        .ok_or_else(|| CrossPlaneClipError::overflow("layout rectangle edge overflowed"))?;
    let result = PaintRect::new(rect.x, rect.y, rect.width, rect.height);
    result.validate().map_err(|error| CrossPlaneClipError::from_paint(&error))?;
    Ok(result)
}

fn source_to_paint(rect: LayoutRect) -> Result<PaintRect, CrossPlaneClipError> {
    paint_rect_from_layout(rect)
}

fn paint_rect_from_interaction(rect: InteractionRect) -> Result<PaintRect, CrossPlaneClipError> {
    if rect.width == 0 || rect.height == 0 {
        let x = i32::try_from(rect.column)
            .map_err(|_| CrossPlaneClipError::overflow("interaction rectangle x overflowed"))?;
        let y = i32::try_from(rect.row)
            .map_err(|_| CrossPlaneClipError::overflow("interaction rectangle y overflowed"))?;
        return Ok(PaintRect::new(x, y, rect.width, rect.height));
    }
    let edges = edges_interaction(rect)
        .map_err(|_| CrossPlaneClipError::overflow("interaction rectangle edge overflowed"))?
        .ok_or_else(|| CrossPlaneClipError::overflow("interaction rectangle edge overflowed"))?;
    paint_from_edges(edges.0, edges.1, edges.2, edges.3, "interaction rectangle")
}

fn intersect_paint(
    left: PaintRect,
    right: Option<PaintRect>,
) -> Result<Option<PaintRect>, CrossPlaneClipError> {
    if left.width == 0 || left.height == 0 {
        return Ok(None);
    }
    let Some(right) = right else { return Ok(None) };
    if right.width == 0 || right.height == 0 {
        return Ok(None);
    }
    let left = ClipRect::new(left.x, left.y, left.width, left.height);
    let right = ClipRect::new(right.x, right.y, right.width, right.height);
    let Some(intersection) = left.intersect(right) else { return Ok(None) };
    paint_from_edges(
        i64::from(intersection.x),
        i64::from(intersection.y),
        i64::from(intersection.x) + i64::from(intersection.width),
        i64::from(intersection.y) + i64::from(intersection.height),
        "cross-plane visibility",
    )
    .map(Some)
}

fn union_paint(left: PaintRect, right: PaintRect) -> Result<PaintRect, CrossPlaneClipError> {
    let left = ClipRect::new(left.x, left.y, left.width, left.height);
    let right = ClipRect::new(right.x, right.y, right.width, right.height);
    let union = left.union(right).map_err(|_| {
        CrossPlaneClipError::overflow("cross-plane damage union is not representable")
    })?;
    paint_from_edges(
        i64::from(union.x),
        i64::from(union.y),
        i64::from(union.x) + i64::from(union.width),
        i64::from(union.y) + i64::from(union.height),
        "cross-plane damage",
    )
}

fn damage_from_visible(
    previous: Option<PaintRect>,
    current: Option<PaintRect>,
) -> Result<Option<PaintRect>, CrossPlaneClipError> {
    if previous == current {
        return Ok(None);
    }
    match (previous, current) {
        (None, None) => Ok(None),
        (Some(previous), None) => Ok(Some(previous)),
        (None, Some(current)) => Ok(Some(current)),
        (Some(previous), Some(current)) => union_paint(previous, current).map(Some),
    }
}

fn scaled_floor(offset: i64, extent: i64, source_extent: u32) -> Result<i64, CrossPlaneClipError> {
    if extent <= 0 || offset < 0 {
        return Err(CrossPlaneClipError::invalid("cross-plane source crop interval is invalid"));
    }
    let numerator = i128::from(offset)
        .checked_mul(i128::from(source_extent))
        .ok_or_else(|| CrossPlaneClipError::overflow("cross-plane source crop scale overflowed"))?;
    i64::try_from(numerator / i128::from(extent))
        .map_err(|_| CrossPlaneClipError::overflow("cross-plane source crop scale overflowed"))
}

fn scaled_ceil(offset: i64, extent: i64, source_extent: u32) -> Result<i64, CrossPlaneClipError> {
    if extent <= 0 || offset < 0 {
        return Err(CrossPlaneClipError::invalid("cross-plane source crop interval is invalid"));
    }
    let numerator = i128::from(offset)
        .checked_mul(i128::from(source_extent))
        .ok_or_else(|| CrossPlaneClipError::overflow("cross-plane source crop scale overflowed"))?;
    let extent = i128::from(extent);
    let quotient = numerator / extent;
    let remainder = numerator % extent;
    let rounded = if remainder == 0 { quotient } else { quotient + 1 };
    i64::try_from(rounded)
        .map_err(|_| CrossPlaneClipError::overflow("cross-plane source crop scale overflowed"))
}

fn fingerprint_rect(hash: &mut u64, rect: PaintRect) {
    for value in [
        u64::from_ne_bytes(i64::from(rect.x).to_ne_bytes()),
        u64::from_ne_bytes(i64::from(rect.y).to_ne_bytes()),
        u64::from(rect.width),
        u64::from(rect.height),
    ] {
        *hash ^= value;
        *hash = hash.wrapping_mul(1_099_511_628_211);
    }
}

fn fingerprint_layout_rect(hash: &mut u64, rect: LayoutRect) {
    fingerprint_rect(hash, PaintRect::new(rect.x, rect.y, rect.width, rect.height));
}

fn fingerprint_option_rect(hash: &mut u64, rect: Option<PaintRect>) {
    if let Some(rect) = rect {
        *hash ^= 1;
        *hash = hash.wrapping_mul(1_099_511_628_211);
        fingerprint_rect(hash, rect);
    } else {
        *hash = hash.wrapping_mul(1_099_511_628_211);
    }
}

fn fingerprint_option_layout_rect(hash: &mut u64, rect: Option<LayoutRect>) {
    fingerprint_option_rect(
        hash,
        rect.map(|rect| PaintRect::new(rect.x, rect.y, rect.width, rect.height)),
    );
}

/// Alias emphasizing that the clip result is the shared visible geometry.
pub type CrossPlaneVisibility = CrossPlaneClipResult;
/// Alias for callers that use the resolved-result spelling.
pub type ResolvedCrossPlaneClip = CrossPlaneClipResult;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        CellRole, LayoutScroll, LayoutSize, PaintClip, PaintClipChain, PaintClipShape,
        PaintTransform, TextRun, TextRunBuffer, TextStyle, UnicodeProfile, default_unicode_profile,
    };

    fn rect(x: i32, y: i32, width: u32, height: u32) -> PaintRect {
        PaintRect::new(x, y, width, height)
    }

    fn text_span() -> CellSpan {
        let run = TextRun::new("界", TextStyle::new(1)).expect("bounded text");
        let profile: UnicodeProfile = default_unicode_profile();
        let buffer = TextRunBuffer::new(&[run], profile).expect("text buffer");
        let frame = buffer.layout(4, crate::TextLayoutOptions::default()).expect("text frame");
        assert!(matches!(frame.cells()[0].role(), CellRole::Head));
        frame.spans()[0].clone()
    }

    #[test]
    fn nested_visibility_is_shared_by_all_planes() {
        let chain = CrossPlaneClipChain::from_rects([rect(0, 0, 10, 10), rect(2, 1, 6, 5)])
            .expect("rectangular chain");
        let result = chain.resolve(rect(1, 0, 10, 8)).expect("resolved visibility");
        let expected = rect(2, 1, 6, 5);
        assert_eq!(result.visible_bounds(), Some(expected));
        assert_eq!(result.raster_bounds(), Some(expected));
        assert_eq!(result.placement_bounds(), Some(expected));
        assert_eq!(result.resource_bounds(), Some(expected));
        assert_eq!(result.cell_bounds(), Some(LayoutRect { x: 2, y: 1, width: 6, height: 5 }));
        assert_eq!(result.hit_bounds(), Some(InteractionRect::new(2, 1, 6, 5)));
    }

    #[test]
    fn empty_visibility_skips_resource_and_placement_work() {
        let chain = CrossPlaneClipChain::from_paint_chain(
            PaintClipChain::from_clip(PaintClip::empty()).expect("empty clip"),
        )
        .expect("rectangular empty chain");
        let result = chain.resolve(rect(0, 0, 4, 2)).expect("resolved visibility");
        assert!(result.is_empty());
        assert_eq!(result.resource_bounds(), None);
        assert_eq!(result.placement_bounds(), None);
        assert_eq!(result.cell_bounds(), None);
    }

    #[test]
    fn partial_visibility_admits_only_complete_graphemes() {
        let chain = CrossPlaneClipChain::from_rect(rect(1, 0, 3, 1)).expect("clip");
        let result = chain.resolve(rect(0, 0, 4, 1)).expect("resolved visibility");
        let span = text_span();
        assert!(!result.contains_cell_span(&span));
        assert!(!result.contains_cell_span_at(&span, (0, 0)));
        assert!(result.contains_cell_span_at(&span, (1, 0)));
    }

    #[test]
    fn source_crop_and_damage_cover_partial_and_stale_regions() {
        let chain = CrossPlaneClipChain::from_rect(rect(4, 2, 6, 4)).expect("clip");
        let previous = chain.resolve(rect(0, 0, 16, 8)).expect("previous");
        let current = chain.resolve(rect(6, 3, 8, 4)).expect("current");
        assert_eq!(previous.source_crop(rect(0, 0, 8, 4)).expect("crop"), Some(rect(2, 1, 3, 2)));
        let damage = previous.damage_to(current).expect("damage");
        assert_eq!(damage.previous(), Some(rect(4, 2, 6, 4)));
        assert_eq!(damage.current(), Some(rect(6, 3, 4, 3)));
        assert_eq!(damage.bounds(), Some(rect(4, 2, 6, 4)));
        assert_eq!(damage.regions(), &[rect(4, 2, 6, 4), rect(6, 3, 4, 3)]);
        assert_eq!(damage.region_count(), 2);
        assert!(damage.clears_stale_pixels());
    }

    #[test]
    fn moving_and_resized_results_are_deterministic() {
        let chain = CrossPlaneClipChain::from_rect(rect(0, 0, 8, 8)).expect("clip");
        let a = chain.resolve(rect(1, 1, 4, 4)).expect("first");
        let b = chain.resolve(rect(1, 1, 4, 4)).expect("repeat");
        let resized = chain.resolve(rect(1, 1, 5, 4)).expect("resize");
        assert_eq!(a, b);
        assert_eq!(a.geometry_hash(), b.geometry_hash());
        assert_ne!(a, resized);
        assert_ne!(a.geometry_hash(), resized.geometry_hash());
    }

    #[test]
    fn coincident_and_unbounded_clips_keep_the_source_visible() {
        let source = LayoutRect { x: 2, y: 3, width: 4, height: 2 };
        let unbounded =
            CrossPlaneClipChain::new().resolve_logical(source).expect("unbounded visibility");
        let coincident = CrossPlaneClipChain::from_rect(PaintRect::new(2, 3, 4, 2))
            .expect("coincident clip")
            .resolve_logical(source)
            .expect("coincident visibility");
        assert!(unbounded.is_unbounded());
        assert!(unbounded.is_fully_visible());
        assert_eq!(unbounded.visible_bounds(), Some(source));
        assert!(!coincident.is_unbounded());
        assert!(coincident.is_fully_visible());
        assert_eq!(coincident.visible_bounds(), Some(source));
    }

    #[test]
    fn rounded_entries_are_deferred_to_the_next_lowerer() {
        let chain = PaintClipChain::from_clip(PaintClip::new(PaintClipShape::rounded_rect(
            rect(0, 0, 4, 4),
            1,
        )))
        .expect("rounded clip");
        let error = CrossPlaneClipChain::from_paint_chain(chain)
            .expect_err("rounded clipping is outside rectangular pass");
        assert_eq!(error.kind(), CrossPlaneClipErrorKind::UnsupportedShape);
    }

    #[test]
    fn shear_and_rotation_are_deferred_instead_of_using_conservative_bounds() {
        for transform in
            [PaintTransform::new(1, 1, 0, 1, 0, 0), PaintTransform::new(0, 1, -1, 0, 0, 0)]
        {
            let chain = PaintClipChain::from_clip(
                PaintClip::rect(rect(0, 0, 4, 4)).with_transform(transform),
            )
            .expect("paint clip admission");
            let error = CrossPlaneClipChain::from_paint_chain(chain)
                .expect_err("non-axis-aligned transform must not be approximated");
            assert_eq!(error.kind(), CrossPlaneClipErrorKind::UnsupportedTransform);
        }
    }

    #[test]
    fn unchanged_visibility_has_no_damage() {
        let visible = Some(rect(1, 1, 2, 2));
        assert_eq!(damage_bounds(visible, visible), Ok(None));
        assert_eq!(cross_plane_damage(None, None), Ok(None));
    }

    #[test]
    fn far_moves_keep_old_and_new_damage_regions_separate() {
        let damage = damage_regions(Some(rect(0, 0, 1, 1)), Some(rect(100, 100, 1, 1)))
            .expect("far move damage");
        assert_eq!(damage.region_count(), 2);
        assert_eq!(damage.regions(), &[rect(0, 0, 1, 1), rect(100, 100, 1, 1)]);
        assert_eq!(damage.bounds(), Some(rect(0, 0, 101, 101)));
    }

    #[test]
    fn empty_interaction_intersection_remains_distinct_from_overflow() {
        let disjoint = intersect_interaction_rects(
            InteractionRect::new(0, 0, 4, 4),
            InteractionRect::new(8, 0, 1, 1),
        )
        .expect("disjoint rectangles produce an empty intersection");
        assert_eq!(disjoint, InteractionRect::new(8, 0, 0, 0));
        assert_eq!(
            intersect_interaction_rects(disjoint, InteractionRect::new(0, 0, 4, 4))
                .expect("empty intersections remain composable"),
            disjoint
        );

        assert!(
            intersect_interaction_rects(
                InteractionRect::new(0, 0, 1, 1),
                InteractionRect::new(i64::MAX, 0, 1, 1),
            )
            .is_err()
        );
    }

    #[test]
    fn placement_batch_resolves_at_the_layout_limit_without_rescans() {
        let placements = (0..crate::MAX_LAYOUT_NODES)
            .map(|index| LayoutPlacement {
                id: u64::try_from(index).expect("placement ID") + 1,
                generation: 1,
                owner_id: None,
                rect: LayoutRect { x: 0, y: 0, width: 1, height: 1 },
                content_rect: LayoutRect { x: 0, y: 0, width: 1, height: 1 },
                clipped_rect: Some(LayoutRect { x: 0, y: 0, width: 1, height: 1 }),
                scroll_extent: LayoutSize { width: 1, height: 1 },
                scroll_offset: LayoutScroll::default(),
                visible: true,
                is_overlay: false,
                z_index: 0,
                source_order: index,
            })
            .collect();
        let layout = LayoutResult {
            viewport: crate::LayoutViewport { columns: 1, rows: 1 },
            placements,
            active_conditions: Vec::new(),
        };
        let visibilities = CrossPlaneClipChain::new()
            .resolve_placements(&layout)
            .expect("maximum placement batch should resolve");

        assert_eq!(visibilities.len(), crate::MAX_LAYOUT_NODES);
        for (index, visibility) in visibilities.iter().enumerate() {
            let visibility = visibility.expect("placement remains visible");
            assert_eq!(
                visibility.binding().expect("batch binding").placement_source_order(),
                index
            );
        }
    }
}
