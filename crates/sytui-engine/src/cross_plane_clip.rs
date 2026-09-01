//! Shared rectangular visibility for the cell and graphics lowering paths.
//!
//! A [`PaintClipChain`] already owns clip admission and nested intersection.
//! This module keeps the result of applying that chain to one paint bounds and
//! exposes the same visible rectangle to every lowerer.  Empty visibility is
//! represented by `None`; callers can therefore check visibility before
//! allocating a resource or a placement.

use std::fmt;

use crate::{
    CellSpan, InteractionRect, LayoutRect, PaintClipChain, PaintClipKind, PaintError,
    PaintErrorKind, PaintRect,
};

/// The largest rectangular clip chain accepted by this cross-plane adapter.
pub const MAX_CROSS_PLANE_CLIPS: usize = crate::MAX_PAINT_CLIPS;

/// Classification for cross-plane clip admission failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CrossPlaneClipErrorKind {
    /// A supplied rectangle or chain is malformed.
    InvalidInput,
    /// A rectangle is outside the bounded paint coordinate domain.
    InvalidGeometry,
    /// The chain contains a clip shape deferred to the rounded-clip lowerer.
    UnsupportedShape,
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
        let source_is_empty = source.width == 0 || source.height == 0;
        if !source_is_empty {
            source.validate().map_err(|error| CrossPlaneClipError::from_paint(&error))?;
        }
        let clip = (!self.is_unbounded()).then_some(self.effective_bounds()).flatten();
        let visible = if source_is_empty {
            None
        } else if self.is_unbounded() {
            Some(source)
        } else {
            intersect_paint(source, clip)?
        };
        Ok(CrossPlaneClipResult { source, clip, visible, unbounded: self.is_unbounded() })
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
        self.visible.map(|rect| {
            InteractionRect::new(i64::from(rect.x), i64::from(rect.y), rect.width, rect.height)
        })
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
        intersect_edges(edges_interaction(rect)?, edges_paint(visible)?)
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
        let Some(visible) = self.visible else { return false };
        if span.width() == 0 {
            return false;
        }
        let Ok(column) = i64::try_from(span.column()) else { return false };
        let Ok(row) = i64::try_from(span.row()) else { return false };
        let Ok(width) = i64::try_from(span.width()) else { return false };
        let Some(column) = column.checked_add(i64::from(origin.0)) else { return false };
        let Some(row) = row.checked_add(i64::from(origin.1)) else { return false };
        let Some(right) = column.checked_add(width) else { return false };
        let Some(bottom) = row.checked_add(1) else { return false };
        let Some((left, top, clip_right, clip_bottom)) = edges_paint(visible) else {
            return false;
        };
        column >= left && right <= clip_right && row >= top && bottom <= clip_bottom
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

/// Damage resulting from replacing one resolved visible rectangle with another.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CrossPlaneDamage {
    previous: Option<PaintRect>,
    current: Option<PaintRect>,
    bounds: Option<PaintRect>,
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
        Ok(Self { previous: previous.visible, current: current.visible, bounds })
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
    CrossPlaneClipChain::from_chain(chain)?.resolve(source)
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
    for rect in [previous, current].into_iter().flatten() {
        if rect.width == 0 || rect.height == 0 {
            return Err(CrossPlaneClipError::geometry(
                "cross-plane damage rectangle must be non-empty",
            ));
        }
        rect.validate().map_err(|error| CrossPlaneClipError::from_paint(&error))?;
    }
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

fn reject_non_rectangular(chain: &PaintClipChain) -> Result<(), CrossPlaneClipError> {
    for clip in chain.clips() {
        if clip.kind() == PaintClipKind::RoundedRect {
            return Err(CrossPlaneClipError::unsupported(
                "rounded clips require the rounded cross-plane lowerer",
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

fn edges_interaction(rect: InteractionRect) -> Option<Edges> {
    if rect.width == 0 || rect.height == 0 {
        return None;
    }
    Some((
        rect.column,
        rect.row,
        rect.column.checked_add(i64::from(rect.width))?,
        rect.row.checked_add(i64::from(rect.height))?,
    ))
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

fn paint_rect_from_interaction(rect: InteractionRect) -> Result<PaintRect, CrossPlaneClipError> {
    if rect.width == 0 || rect.height == 0 {
        let x = i32::try_from(rect.column)
            .map_err(|_| CrossPlaneClipError::overflow("interaction rectangle x overflowed"))?;
        let y = i32::try_from(rect.row)
            .map_err(|_| CrossPlaneClipError::overflow("interaction rectangle y overflowed"))?;
        return Ok(PaintRect::new(x, y, rect.width, rect.height));
    }
    let edges = edges_interaction(rect)
        .ok_or_else(|| CrossPlaneClipError::overflow("interaction rectangle edge overflowed"))?;
    paint_from_edges(edges.0, edges.1, edges.2, edges.3, "interaction rectangle")
}

fn intersect_paint(
    left: PaintRect,
    right: Option<PaintRect>,
) -> Result<Option<PaintRect>, CrossPlaneClipError> {
    let Some(right) = right else { return Ok(None) };
    let Some(edges) = intersect_edges(
        edges_paint(left)
            .ok_or_else(|| CrossPlaneClipError::geometry("cross-plane source is empty"))?,
        edges_paint(right)
            .ok_or_else(|| CrossPlaneClipError::geometry("cross-plane clip is empty"))?,
    ) else {
        return Ok(None);
    };
    paint_from_edges(edges.0, edges.1, edges.2, edges.3, "cross-plane visibility").map(Some)
}

fn union_paint(left: PaintRect, right: PaintRect) -> Result<PaintRect, CrossPlaneClipError> {
    let left = edges_paint(left)
        .ok_or_else(|| CrossPlaneClipError::geometry("cross-plane damage source is empty"))?;
    let right = edges_paint(right)
        .ok_or_else(|| CrossPlaneClipError::geometry("cross-plane damage source is empty"))?;
    paint_from_edges(
        left.0.min(right.0),
        left.1.min(right.1),
        left.2.max(right.2),
        left.3.max(right.3),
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

fn fingerprint_option_rect(hash: &mut u64, rect: Option<PaintRect>) {
    if let Some(rect) = rect {
        *hash ^= 1;
        *hash = hash.wrapping_mul(1_099_511_628_211);
        fingerprint_rect(hash, rect);
    } else {
        *hash = hash.wrapping_mul(1_099_511_628_211);
    }
}

/// Alias emphasizing that the clip result is the shared visible geometry.
pub type CrossPlaneVisibility = CrossPlaneClipResult;
/// Alias for callers that use the resolved-result spelling.
pub type ResolvedCrossPlaneClip = CrossPlaneClipResult;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        CellRole, PaintClip, PaintClipChain, PaintClipShape, TextRun, TextRunBuffer, TextStyle,
        UnicodeProfile, default_unicode_profile,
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
    fn unchanged_visibility_has_no_damage() {
        let visible = Some(rect(1, 1, 2, 2));
        assert_eq!(damage_bounds(visible, visible), Ok(None));
        assert_eq!(cross_plane_damage(None, None), Ok(None));
    }
}
