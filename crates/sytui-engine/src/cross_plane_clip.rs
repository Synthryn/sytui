//! Shared visibility for the cell and graphics lowering paths.
//!
//! A [`PaintClipChain`] already owns clip admission and nested intersection.
//! This module keeps the result of applying that chain to one paint bounds and
//! exposes the same visible rectangle to every lowerer. Empty visibility is
//! represented by `None`; callers can therefore check visibility before
//! allocating a resource or a placement. Rounded chains additionally expose a
//! bounded exact mask for raster lowering while retaining the rectangular
//! result for shared logical geometry.

use std::{
    fmt,
    sync::atomic::{AtomicU64, Ordering},
};

use sytui_protocol::ClipRect;

use crate::{
    CellSpan, InteractionRect, LayoutPlacement, LayoutRect, LayoutResult, PaintClipChain,
    PaintClipShape, PaintError, PaintErrorKind, PaintIR, PaintNode, PaintPoint, PaintRect,
    PaintTransform, PaintTraversalEvent,
};

/// The largest rectangular clip chain accepted by this cross-plane adapter.
pub const MAX_CROSS_PLANE_CLIPS: usize = crate::MAX_PAINT_CLIPS;
/// The largest mask allocation admitted by one rounded cross-plane clip.
///
/// Masks use one byte per pixel so their coverage remains directly usable by
/// the RGBA raster path without a second expansion allocation.
pub const MAX_CROSS_PLANE_MASK_PIXELS: usize = crate::MAX_RGBA_SURFACE_PIXELS;
/// The largest resident byte allocation admitted by one rounded clip mask.
pub const MAX_CROSS_PLANE_MASK_BYTES: usize = MAX_CROSS_PLANE_MASK_PIXELS;
/// The largest clip depth admitted while building a rounded mask.
pub const MAX_CROSS_PLANE_MASK_DEPTH: usize = crate::MAX_PAINT_CLIP_DEPTH;
/// The largest pixel/rounded-entry work budget for one mask build.
pub const MAX_CROSS_PLANE_MASK_WORK_PIXELS: usize = 4 * 1024 * 1024;
/// The bounded number of old/new regions retained by one damage result.
pub const MAX_CROSS_PLANE_DAMAGE_REGIONS: usize = 2;
/// The maximum number of paint nodes admitted to one damage comparison.
pub const MAX_CROSS_PLANE_DAMAGE_NODES: usize = crate::MAX_PAINT_NODES;

static NEXT_CROSS_PLANE_SHAPE_GENERATION: AtomicU64 = AtomicU64::new(1);

/// Classification for cross-plane clip admission failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CrossPlaneClipErrorKind {
    /// A supplied rectangle or chain is malformed.
    InvalidInput,
    /// A rectangle is outside the bounded paint coordinate domain.
    InvalidGeometry,
    /// The chain contains a clip shape unsupported by this lowerer.
    UnsupportedShape,
    /// The chain contains a shear or rotation that is not rectangular.
    UnsupportedTransform,
    /// A clip or conversion bound was exceeded.
    LimitExceeded,
    /// Checked rectangle arithmetic overflowed.
    ArithmeticOverflow,
}

/// Error returned while resolving cross-plane visibility.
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

fn next_shape_generation() -> Result<u64, CrossPlaneClipError> {
    NEXT_CROSS_PLANE_SHAPE_GENERATION
        .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |current| current.checked_add(1))
        .map_err(|_| {
            CrossPlaneClipError::new(
                CrossPlaneClipErrorKind::LimitExceeded,
                "cross-plane clip shape generation is exhausted",
            )
        })
}

/// A bounded binary coverage mask for a rounded cross-plane clip.
///
/// The mask is allocated only for the smallest outer intersection that can
/// contain output. Coordinates exposed by [`Self::pixel`] are local to
/// [`Self::bounds`]; [`Self::pixel_at`] is the absolute-coordinate spelling.
/// A value of `u8::MAX` means that the pixel is retained and zero means that
/// it is clipped. Rounded clips currently have binary coverage by design.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CrossPlaneClipMask {
    bounds: PaintRect,
    pixels: Box<[u8]>,
    depth: usize,
    shape_generation: u64,
}

impl CrossPlaneClipMask {
    /// Admit a bounded binary mask supplied by a generation-bound wire
    /// boundary.
    ///
    /// # Errors
    ///
    /// Returns an error when the data length, coverage values, or geometry
    /// exceeds the same bounds used by native mask construction.
    pub fn from_binary_data(
        bounds: PaintRect,
        depth: usize,
        shape_generation: u64,
        data: &[u8],
    ) -> Result<Self, CrossPlaneClipError> {
        let mut mask = Self::new(bounds, depth, shape_generation)?;
        if data.len() != mask.pixels.len() {
            return Err(CrossPlaneClipError::invalid(
                "cross-plane rounded clip mask data length does not match its bounds",
            ));
        }
        if data.iter().any(|coverage| *coverage != 0 && *coverage != u8::MAX) {
            return Err(CrossPlaneClipError::invalid(
                "cross-plane rounded clip mask coverage must be binary",
            ));
        }
        mask.pixels.copy_from_slice(data);
        Ok(mask)
    }

    fn new(
        bounds: PaintRect,
        depth: usize,
        shape_generation: u64,
    ) -> Result<Self, CrossPlaneClipError> {
        let pixels = mask_pixel_count(bounds)?;
        let mut data = Vec::new();
        data.try_reserve_exact(pixels).map_err(|_| {
            CrossPlaneClipError::new(
                CrossPlaneClipErrorKind::LimitExceeded,
                format!("cross-plane rounded clip mask allocation exceeds {MAX_CROSS_PLANE_MASK_BYTES} bytes"),
            )
        })?;
        data.resize(pixels, u8::MAX);
        Ok(Self { bounds, pixels: data.into_boxed_slice(), depth, shape_generation })
    }

    /// Return the absolute bounds covered by this mask.
    #[must_use]
    pub const fn bounds(&self) -> PaintRect {
        self.bounds
    }

    /// Return the mask width in pixels.
    #[must_use]
    pub const fn width(&self) -> u32 {
        self.bounds.width
    }

    /// Return the mask height in pixels.
    #[must_use]
    pub const fn height(&self) -> u32 {
        self.bounds.height
    }

    /// Return the number of clip entries used by this mask.
    #[must_use]
    pub const fn depth(&self) -> usize {
        self.depth
    }

    /// Return the admitted rounded-shape generation used to build this mask.
    #[must_use]
    pub const fn shape_generation(&self) -> u64 {
        self.shape_generation
    }

    /// Return the number of mask pixels.
    #[must_use]
    pub fn pixels(&self) -> usize {
        self.pixels.len()
    }

    /// Return the resident mask bytes.
    #[must_use]
    pub fn byte_len(&self) -> usize {
        self.pixels.len()
    }

    /// Return whether every pixel is clipped by the rounded shape.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.pixels.iter().all(|coverage| *coverage == 0)
    }

    /// Return the binary mask bytes in row-major order.
    #[must_use]
    pub fn data(&self) -> &[u8] {
        &self.pixels
    }

    /// Return one local mask pixel, or `None` outside the mask.
    #[must_use]
    pub fn pixel(&self, x: u32, y: u32) -> Option<u8> {
        if x >= self.width() || y >= self.height() {
            return None;
        }
        let width = usize::try_from(self.width()).ok()?;
        let index =
            usize::try_from(y).ok()?.checked_mul(width)?.checked_add(usize::try_from(x).ok()?)?;
        self.pixels.get(index).copied()
    }

    /// Return one absolute-coordinate mask pixel, or `None` outside the mask.
    #[must_use]
    pub fn pixel_at(&self, x: i32, y: i32) -> Option<u8> {
        let x = u32::try_from(i64::from(x).checked_sub(i64::from(self.bounds.x))?).ok()?;
        let y = u32::try_from(i64::from(y).checked_sub(i64::from(self.bounds.y))?).ok()?;
        self.pixel(x, y)
    }

    /// Return whether one local pixel is retained by the mask.
    #[must_use]
    pub fn contains(&self, x: u32, y: u32) -> bool {
        self.pixel(x, y).is_some_and(|coverage| coverage != 0)
    }

    /// Return whether one absolute pixel is retained by the mask.
    #[must_use]
    pub fn contains_at(&self, x: i32, y: i32) -> bool {
        self.pixel_at(x, y).is_some_and(|coverage| coverage != 0)
    }

    /// Return whether a complete grapheme span remains inside this mask.
    #[must_use]
    pub fn contains_cell_span_at(&self, span: &CellSpan, origin: (i32, i32)) -> bool {
        let Some(column) =
            i32::try_from(span.column()).ok().and_then(|column| column.checked_add(origin.0))
        else {
            return false;
        };
        let Some(row) = i32::try_from(span.row()).ok().and_then(|row| row.checked_add(origin.1))
        else {
            return false;
        };
        (0..span.width()).all(|offset| {
            i32::try_from(offset)
                .ok()
                .and_then(|offset| column.checked_add(offset))
                .is_some_and(|x| self.contains_at(x, row))
        })
    }

    /// Return a stable fingerprint for mask-aware damage and caches.
    #[must_use]
    pub fn geometry_hash(&self) -> u64 {
        let mut hash = 14_695_981_039_346_656_037_u64;
        fingerprint_rect(&mut hash, self.bounds);
        hash ^= u64::try_from(self.depth).unwrap_or(u64::MAX);
        hash = hash.wrapping_mul(1_099_511_628_211);
        hash ^= self.shape_generation;
        hash = hash.wrapping_mul(1_099_511_628_211);
        for coverage in self.pixels.iter().copied() {
            hash ^= u64::from(coverage);
            hash = hash.wrapping_mul(1_099_511_628_211);
        }
        hash
    }

    /// Apply this mask to an isolated raster surface in absolute coordinates.
    ///
    /// Pixels outside the mask's retained coverage become transparent black;
    /// retained pixels keep their RGB channels while their alpha is scaled by
    /// binary coverage. The target may be larger than the mask, but no pixels
    /// outside the mask bounds are touched.
    ///
    /// # Errors
    ///
    /// Returns an error when target geometry cannot be intersected safely.
    pub fn apply_to(&self, surface: &mut crate::RgbaSurface) -> Result<(), CrossPlaneClipError> {
        let target =
            crate::cross_plane_clip::intersect_paint_rects(self.bounds, surface.absolute_bounds())?;
        let Some(target) = target else { return Ok(()) };
        let width = usize::try_from(self.width()).map_err(|_| {
            CrossPlaneClipError::overflow("cross-plane mask width cannot be indexed")
        })?;
        let left =
            usize::try_from(i64::from(target.x).checked_sub(i64::from(self.bounds.x)).ok_or_else(
                || CrossPlaneClipError::overflow("cross-plane mask horizontal offset overflowed"),
            )?)
            .map_err(|_| {
                CrossPlaneClipError::overflow("cross-plane mask horizontal offset overflowed")
            })?;
        let top =
            usize::try_from(i64::from(target.y).checked_sub(i64::from(self.bounds.y)).ok_or_else(
                || CrossPlaneClipError::overflow("cross-plane mask vertical offset overflowed"),
            )?)
            .map_err(|_| {
                CrossPlaneClipError::overflow("cross-plane mask vertical offset overflowed")
            })?;
        let surface_origin = surface.origin();
        for y in 0..target.height {
            let mask_y = top
                .checked_add(usize::try_from(y).map_err(|_| {
                    CrossPlaneClipError::overflow("cross-plane mask vertical index overflowed")
                })?)
                .ok_or_else(|| {
                    CrossPlaneClipError::overflow("cross-plane mask vertical index overflowed")
                })?;
            let surface_y = u32::try_from(
                i64::from(target.y)
                    .checked_add(i64::from(y))
                    .and_then(|value| value.checked_sub(i64::from(surface_origin.1)))
                    .ok_or_else(|| {
                        CrossPlaneClipError::overflow(
                            "cross-plane surface vertical index overflowed",
                        )
                    })?,
            )
            .map_err(|_| {
                CrossPlaneClipError::overflow("cross-plane surface vertical index overflowed")
            })?;
            for x in 0..target.width {
                let mask_x = left
                    .checked_add(usize::try_from(x).map_err(|_| {
                        CrossPlaneClipError::overflow(
                            "cross-plane mask horizontal index overflowed",
                        )
                    })?)
                    .ok_or_else(|| {
                        CrossPlaneClipError::overflow(
                            "cross-plane mask horizontal index overflowed",
                        )
                    })?;
                let mask_index = mask_y
                    .checked_mul(width)
                    .and_then(|value| value.checked_add(mask_x))
                    .ok_or_else(|| {
                        CrossPlaneClipError::overflow("cross-plane mask index overflowed")
                    })?;
                let coverage = self.pixels.get(mask_index).copied().ok_or_else(|| {
                    CrossPlaneClipError::invalid("cross-plane mask data is inconsistent")
                })?;
                let surface_x = u32::try_from(
                    i64::from(target.x)
                        .checked_add(i64::from(x))
                        .and_then(|value| value.checked_sub(i64::from(surface_origin.0)))
                        .ok_or_else(|| {
                            CrossPlaneClipError::overflow(
                                "cross-plane surface horizontal index overflowed",
                            )
                        })?,
                )
                .map_err(|_| {
                    CrossPlaneClipError::overflow("cross-plane surface horizontal index overflowed")
                })?;
                let destination = surface.pixel_mut(surface_x, surface_y).ok_or_else(|| {
                    CrossPlaneClipError::invalid("cross-plane mask target is outside its surface")
                })?;
                if coverage == 0 {
                    destination.fill(0);
                }
            }
        }
        Ok(())
    }

    /// Alias for [`Self::apply_to`].
    ///
    /// # Errors
    ///
    /// Returns an error when target geometry or mask indexing is inconsistent.
    pub fn apply(&self, surface: &mut crate::RgbaSurface) -> Result<(), CrossPlaneClipError> {
        self.apply_to(surface)
    }
}

/// A resolved visibility rectangle plus its optional rounded coverage mask.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CrossPlaneClipVisibility {
    visibility: CrossPlaneClipResult,
    mask: Option<CrossPlaneClipMask>,
}

impl CrossPlaneClipVisibility {
    /// Return the canonical rectangular visibility.
    #[must_use]
    pub const fn visibility(&self) -> CrossPlaneClipResult {
        self.visibility
    }

    /// Return the canonical rectangular visibility.
    #[must_use]
    pub const fn result(&self) -> CrossPlaneClipResult {
        self.visibility()
    }

    /// Return the optional exact rounded mask.
    #[must_use]
    pub const fn mask(&self) -> Option<&CrossPlaneClipMask> {
        self.mask.as_ref()
    }

    /// Return whether this visibility requires a rounded mask.
    #[must_use]
    pub const fn requires_mask(&self) -> bool {
        self.mask.is_some()
    }

    /// Return whether no exact visible pixels remain.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.visibility.visible.is_none()
            || self.mask.as_ref().is_some_and(CrossPlaneClipMask::is_empty)
    }

    /// Return the canonical outer visible bounds.
    #[must_use]
    pub const fn visible_bounds(&self) -> Option<PaintRect> {
        self.visibility.visible_bounds()
    }

    /// Return the canonical visible bounds using the rectangle spelling.
    #[must_use]
    pub const fn visible_rect(&self) -> Option<PaintRect> {
        self.visible_bounds()
    }

    /// Return whether at least one exact pixel remains visible.
    #[must_use]
    pub fn is_visible(&self) -> bool {
        !self.is_empty()
    }

    /// Return whether the source is visible without any effective clipping.
    #[must_use]
    pub fn is_fully_visible(&self) -> bool {
        !self.requires_mask() && self.visibility.is_fully_visible()
    }

    /// Return the source bounds before clipping.
    #[must_use]
    pub const fn source_bounds(&self) -> PaintRect {
        self.visibility.source_bounds()
    }

    /// Return the effective outer clip bounds.
    #[must_use]
    pub const fn clip_bounds(&self) -> Option<PaintRect> {
        self.visibility.clip_bounds()
    }

    /// Return the visible logical cell bounds when exact output remains.
    #[must_use]
    pub fn cell_bounds(&self) -> Option<LayoutRect> {
        if self.is_empty() {
            None
        } else {
            self.visible_bounds().map(|rect| LayoutRect {
                x: rect.x,
                y: rect.y,
                width: rect.width,
                height: rect.height,
            })
        }
    }

    /// Return the exact visibility as interaction-cell bounds when non-empty.
    #[must_use]
    pub fn hit_bounds(&self) -> Option<InteractionRect> {
        if self.is_empty() {
            None
        } else {
            self.visible_bounds().map(|rect| {
                InteractionRect::new(i64::from(rect.x), i64::from(rect.y), rect.width, rect.height)
            })
        }
    }

    /// Return the exact non-empty visibility as a lower-layer rectangle.
    #[must_use]
    pub fn wire_visible(&self) -> Option<ClipRect> {
        if self.is_empty() {
            None
        } else {
            self.visible_bounds().map(|rect| ClipRect::new(rect.x, rect.y, rect.width, rect.height))
        }
    }

    /// Return the outer bounds used for bounded raster allocation.
    #[must_use]
    pub fn raster_bounds(&self) -> Option<PaintRect> {
        if self.is_empty() { None } else { self.visibility.visible }
    }

    /// Return the source-space crop for this exact visibility token.
    ///
    /// The crop uses the exact token's outer bounds; the mask is applied after
    /// rasterization so rounded corner pixels remain available to the raster
    /// lowerer.
    ///
    /// # Errors
    ///
    /// Returns an error when source geometry or checked crop arithmetic is
    /// invalid.
    pub fn source_crop(&self, source: PaintRect) -> Result<Option<PaintRect>, CrossPlaneClipError> {
        if self.is_empty() {
            return Ok(None);
        }
        let mut visibility = self.visibility;
        visibility.requires_mask = false;
        visibility.source_crop(source)
    }

    /// Return the typed logical visibility used by cell and hit lowerers.
    #[must_use]
    pub fn logical_visibility(&self) -> CrossPlaneLogicalVisibility {
        let logical = self.visibility.logical_visibility();
        if self.mask.as_ref().is_some_and(CrossPlaneClipMask::is_empty) {
            CrossPlaneLogicalVisibility::from_resolved_bound_with_shape(
                logical.source,
                logical.clip,
                None,
                logical.unbounded,
                logical.binding,
                logical.shape_hash,
                logical.shape_generation,
                logical.requires_mask,
            )
        } else {
            logical
        }
    }

    /// Return the shape-aware visibility fingerprint.
    #[must_use]
    pub const fn shape_hash(&self) -> u64 {
        self.visibility.shape_hash()
    }

    /// Return the admitted rounded-shape generation used for damage equality.
    #[must_use]
    pub const fn shape_generation(&self) -> u64 {
        self.visibility.shape_generation()
    }

    /// Return a stable geometry fingerprint for this visibility.
    #[must_use]
    pub fn geometry_hash(&self) -> u64 {
        self.visibility.geometry_hash()
    }

    /// Return a stable geometry fingerprint using the generic spelling.
    #[must_use]
    pub fn fingerprint(&self) -> u64 {
        self.geometry_hash()
    }

    /// Return damage between this and another rounded visibility resolution.
    ///
    /// # Errors
    ///
    /// Returns an error when the old/new outer bounds cannot be unioned safely.
    pub fn damage_to(&self, next: &Self) -> Result<CrossPlaneDamage, CrossPlaneClipError> {
        self.visibility.damage_to(next.visibility)
    }

    /// Return whether one absolute pixel is retained by the exact visibility.
    #[must_use]
    pub fn contains_at(&self, x: i32, y: i32) -> bool {
        self.mask.as_ref().map_or_else(
            || {
                self.visibility.visible_bounds().is_some_and(|bounds| {
                    x >= bounds.x
                        && y >= bounds.y
                        && x < bounds
                            .x
                            .saturating_add(i32::try_from(bounds.width).unwrap_or(i32::MAX))
                        && y < bounds
                            .y
                            .saturating_add(i32::try_from(bounds.height).unwrap_or(i32::MAX))
                })
            },
            |mask| mask.contains_at(x, y),
        )
    }

    /// Return whether a complete grapheme span remains inside the exact mask.
    #[must_use]
    pub fn contains_cell_span_at(&self, span: &CellSpan, origin: (i32, i32)) -> bool {
        self.mask.as_ref().map_or_else(
            || {
                cell_span_fits(
                    self.visibility.visible,
                    span.row(),
                    span.column(),
                    span.width(),
                    origin,
                )
            },
            |mask| mask.contains_cell_span_at(span, origin),
        )
    }

    /// Consume the resolution into its rectangular result and optional mask.
    #[must_use]
    pub fn into_parts(self) -> (CrossPlaneClipResult, Option<CrossPlaneClipMask>) {
        (self.visibility, self.mask)
    }
}

/// Alias emphasizing that rounded clipping is the only mask-producing path.
pub type RoundedClipMask = CrossPlaneClipMask;
/// Alias for callers that use the resolved rounded-visibility spelling.
pub type RoundedClipVisibility = CrossPlaneClipVisibility;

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
            .any(|clip| matches!(clip.shape(), PaintClipShape::RoundedRect { radius, .. } if radius != 0))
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
    pub(crate) fn with_paint_clip(
        &self,
        clip: crate::PaintClip,
    ) -> Result<Self, CrossPlaneClipError> {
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
            matches!(clip.shape(), PaintClipShape::RoundedRect { radius, .. } if radius != 0)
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
                matches!(clip.shape(), PaintClipShape::RoundedRect { radius, .. } if radius != 0)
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

/// One source rectangle and its resolved outer cross-plane visibility.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CrossPlaneClipResult {
    source: PaintRect,
    clip: Option<PaintRect>,
    visible: Option<PaintRect>,
    unbounded: bool,
    shape_hash: u64,
    shape_generation: u64,
    requires_mask: bool,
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
            shape_hash: self.shape_hash,
            shape_generation: self.shape_generation,
            requires_mask: self.requires_mask,
            binding: None,
        }
    }

    /// Return the visible rectangle as a lower-layer wire value.
    #[must_use]
    pub fn wire_visible(self) -> Option<ClipRect> {
        self.is_rectangular()
            .then_some(self.visible)
            .flatten()
            .map(|rect| ClipRect::new(rect.x, rect.y, rect.width, rect.height))
    }

    /// Return whether at least one source point remains visible.
    #[must_use]
    pub const fn is_visible(self) -> bool {
        self.visible.is_some() && !self.requires_mask
    }

    /// Return whether no source point remains visible.
    #[must_use]
    pub const fn is_empty(self) -> bool {
        !self.is_visible()
    }

    /// Return whether the source is visible without clipping.
    #[must_use]
    pub fn is_fully_visible(self) -> bool {
        match self.visible {
            Some(_) if self.requires_mask => false,
            Some(visible) => visible == self.source,
            None => false,
        }
    }

    /// Return whether the chain imposed no clipping restriction.
    #[must_use]
    pub const fn is_unbounded(self) -> bool {
        self.unbounded
    }

    /// Return the shape-aware fingerprint used by rounded damage handling.
    #[must_use]
    pub const fn shape_hash(self) -> u64 {
        self.shape_hash
    }

    /// Return the admitted rounded-shape generation used for damage equality.
    #[must_use]
    pub const fn shape_generation(self) -> u64 {
        self.shape_generation
    }

    /// Return whether exact rounded coverage is required for this result.
    #[must_use]
    pub const fn requires_mask(self) -> bool {
        self.requires_mask
    }

    /// Return whether the result is a rectangular fast-path visibility.
    #[must_use]
    pub const fn is_rectangular(self) -> bool {
        !self.requires_mask
    }

    /// Return the visible bounds used for rectangular raster allocation.
    ///
    /// Rounded results return `None`; use [`CrossPlaneClipChain::resolve_with_mask`]
    /// for an exact raster token.
    #[must_use]
    pub const fn raster_bounds(self) -> Option<PaintRect> {
        if self.requires_mask { None } else { self.visible }
    }

    /// Return the visible bounds used for a rectangular terminal placement.
    /// Rounded results return `None` until an exact token is supplied.
    #[must_use]
    pub const fn placement_bounds(self) -> Option<PaintRect> {
        if self.requires_mask { None } else { self.visible }
    }

    /// Return the visible bounds used for a rectangular resource allocation.
    /// Rounded results return `None` until an exact token is supplied.
    #[must_use]
    pub const fn resource_bounds(self) -> Option<PaintRect> {
        if self.requires_mask { None } else { self.visible }
    }

    /// Return the visible bounds in layout/cell coordinates for rectangular
    /// output. Rounded results return `None` until an exact token is supplied.
    #[must_use]
    pub const fn cell_bounds(self) -> Option<LayoutRect> {
        if self.requires_mask {
            return None;
        }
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
        if self.requires_mask { None } else { self.logical_visibility().hit_bounds() }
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
        if self.requires_mask {
            return Ok(None);
        }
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
        if self.requires_mask {
            return None;
        }
        let visible = self.visible?;
        intersect_edges(edges_layout(rect)?, edges_paint(visible)?).and_then(layout_from_edges)
    }

    /// Intersect an interaction rectangle with the canonical visibility.
    ///
    /// `None` means that the rectangle is empty, malformed, or fully clipped.
    #[must_use]
    pub fn clip_interaction_rect(self, rect: InteractionRect) -> Option<InteractionRect> {
        if self.requires_mask {
            return None;
        }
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
        if self.requires_mask {
            return false;
        }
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
        if self.requires_mask {
            return Ok(None);
        }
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
        hash ^= self.shape_hash;
        hash = hash.wrapping_mul(1_099_511_628_211);
        hash ^= u64::from(self.requires_mask);
        hash = hash.wrapping_mul(1_099_511_628_211);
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

/// One resolved outer visibility in logical cell coordinates.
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
    shape_hash: u64,
    shape_generation: u64,
    requires_mask: bool,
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
        Self::from_resolved_bound_with_shape(source, clip, visible, unbounded, binding, 0, 0, false)
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "The internal visibility token fields are kept explicit at this construction boundary."
    )]
    pub(crate) const fn from_resolved_bound_with_shape(
        source: LayoutRect,
        clip: Option<LayoutRect>,
        visible: Option<LayoutRect>,
        unbounded: bool,
        binding: Option<CrossPlaneVisibilityBinding>,
        shape_hash: u64,
        shape_generation: u64,
        requires_mask: bool,
    ) -> Self {
        Self {
            source,
            clip,
            visible,
            unbounded,
            shape_hash,
            shape_generation,
            requires_mask,
            binding,
        }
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
        self.visible.is_some() && !self.requires_mask
    }

    /// Return whether no logical cell remains visible.
    #[must_use]
    pub const fn is_empty(self) -> bool {
        !self.is_visible()
    }

    /// Return the shape-aware fingerprint used by rounded damage handling.
    #[must_use]
    pub const fn shape_hash(self) -> u64 {
        self.shape_hash
    }

    /// Return the admitted rounded-shape generation used for damage equality.
    #[must_use]
    pub const fn shape_generation(self) -> u64 {
        self.shape_generation
    }

    /// Return whether exact rounded coverage is required for this visibility.
    #[must_use]
    pub const fn requires_mask(self) -> bool {
        self.requires_mask
    }

    /// Return whether this visibility can use the rectangular fast path.
    #[must_use]
    pub const fn is_rectangular(self) -> bool {
        !self.requires_mask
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
        !self.requires_mask && self.visible == Some(self.source)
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
        if self.requires_mask { None } else { self.visible }
    }

    /// Return the visible logical bounds used by placement geometry.
    #[must_use]
    pub const fn placement_bounds(self) -> Option<LayoutRect> {
        if self.requires_mask { None } else { self.visible }
    }

    /// Return the visible logical bounds before device-pixel projection.
    #[must_use]
    pub const fn raster_bounds(self) -> Option<LayoutRect> {
        if self.requires_mask { None } else { self.visible }
    }

    /// Return the visible logical bounds used for resource planning.
    #[must_use]
    pub const fn resource_bounds(self) -> Option<LayoutRect> {
        if self.requires_mask { None } else { self.visible }
    }

    /// Return the visible logical bounds used by hit testing.
    #[must_use]
    pub fn hit_bounds(self) -> Option<InteractionRect> {
        if self.requires_mask {
            return None;
        }
        self.visible.map(|rect| {
            InteractionRect::new(i64::from(rect.x), i64::from(rect.y), rect.width, rect.height)
        })
    }

    /// Return the visible logical bounds as a renderer-neutral rectangle.
    #[must_use]
    pub const fn raster_logical_bounds(self) -> Option<PaintRect> {
        if self.requires_mask {
            return None;
        }
        match self.visible {
            Some(rect) => Some(PaintRect::new(rect.x, rect.y, rect.width, rect.height)),
            None => None,
        }
    }

    /// Return the visible logical bounds as the lower-layer wire rectangle.
    #[must_use]
    pub fn wire_visible(self) -> Option<ClipRect> {
        self.is_rectangular()
            .then_some(self.visible)
            .flatten()
            .map(|rect| ClipRect::new(rect.x, rect.y, rect.width, rect.height))
    }

    /// Return whether a complete grapheme span fits inside the logical clip.
    #[must_use]
    pub fn contains_cell_span(self, span: &CellSpan) -> bool {
        self.contains_cell_span_at(span, (0, 0))
    }

    /// Return whether a complete grapheme span fits after a frame translation.
    #[must_use]
    pub fn contains_cell_span_at(self, span: &CellSpan, origin: (i32, i32)) -> bool {
        if self.requires_mask {
            return false;
        }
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
        if self.requires_mask {
            return false;
        }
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
        hash ^= self.shape_hash;
        hash = hash.wrapping_mul(1_099_511_628_211);
        hash ^= u64::from(self.requires_mask);
        hash = hash.wrapping_mul(1_099_511_628_211);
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
    changed: bool,
}

impl CrossPlaneDamage {
    /// Return an unchanged damage result.
    #[must_use]
    pub const fn empty() -> Self {
        Self {
            previous: None,
            current: None,
            bounds: None,
            regions: [PaintRect::new(0, 0, 0, 0); MAX_CROSS_PLANE_DAMAGE_REGIONS],
            region_count: 0,
            changed: false,
        }
    }

    /// Compute damage between two resolved visibility results.
    ///
    /// # Errors
    ///
    /// Returns an error when the union cannot be represented safely.
    pub fn between(
        previous: CrossPlaneClipResult,
        current: CrossPlaneClipResult,
    ) -> Result<Self, CrossPlaneClipError> {
        let bounds = damage_from_visible(previous.visible, current.visible)?.or_else(|| {
            if previous.shape_generation == current.shape_generation {
                None
            } else {
                previous.visible.or(current.visible)
            }
        });
        Ok(Self::new_with_changed(
            previous.visible,
            current.visible,
            bounds,
            previous.visible != current.visible
                || previous.shape_generation != current.shape_generation,
        ))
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
        let shape_changed = previous.shape_generation != current.shape_generation;
        let previous =
            previous.visible.map(|rect| PaintRect::new(rect.x, rect.y, rect.width, rect.height));
        let current =
            current.visible.map(|rect| PaintRect::new(rect.x, rect.y, rect.width, rect.height));
        let changed = previous != current || shape_changed;
        let bounds = damage_from_visible(previous, current)?
            .or_else(|| if shape_changed { previous.or(current) } else { None });
        Ok(Self::new_with_changed(previous, current, bounds, changed))
    }

    fn new(
        previous: Option<PaintRect>,
        current: Option<PaintRect>,
        bounds: Option<PaintRect>,
    ) -> Self {
        Self::new_with_changed(previous, current, bounds, previous != current)
    }

    fn new_with_changed(
        previous: Option<PaintRect>,
        current: Option<PaintRect>,
        bounds: Option<PaintRect>,
        changed: bool,
    ) -> Self {
        let mut regions = [PaintRect::default(); MAX_CROSS_PLANE_DAMAGE_REGIONS];
        let mut region_count = 0_u8;
        if changed {
            if let Some(previous) = previous {
                regions[usize::from(region_count)] = previous;
                region_count = region_count.saturating_add(1);
            }
            if let Some(current) = current {
                regions[usize::from(region_count)] = current;
                region_count = region_count.saturating_add(1);
            }
        }
        Self { previous, current, bounds, regions, region_count, changed }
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
    pub const fn is_noop(self) -> bool {
        !self.changed
    }

    /// Return whether old pixels must be cleared because visibility shrank or
    /// moved away.
    #[must_use]
    pub fn clears_stale_pixels(self) -> bool {
        self.previous.is_some() && self.changed
    }
}

fn merge_cross_plane_damage(
    left: CrossPlaneDamage,
    right: CrossPlaneDamage,
) -> Result<CrossPlaneDamage, CrossPlaneClipError> {
    let previous = union_optional_damage(left.previous, right.previous)?;
    let current = union_optional_damage(left.current, right.current)?;
    let changed = left.changed || right.changed;
    let bounds = damage_from_visible(previous, current)?
        .or_else(|| if changed { previous.or(current) } else { None });
    Ok(CrossPlaneDamage::new_with_changed(previous, current, bounds, changed))
}

fn union_optional_damage(
    left: Option<PaintRect>,
    right: Option<PaintRect>,
) -> Result<Option<PaintRect>, CrossPlaneClipError> {
    match (left, right) {
        (Some(left), Some(right)) => union_paint(left, right).map(Some),
        (Some(rect), None) | (None, Some(rect)) => Ok(Some(rect)),
        (None, None) => Ok(None),
    }
}

impl Default for CrossPlaneDamage {
    fn default() -> Self {
        Self::empty()
    }
}

/// The output plane affected by a retained paint change.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CrossPlaneDamageKind {
    /// Native cell or text output.
    Cell,
    /// Raster content or an immutable raster resource.
    Raster,
    /// Pixels outside the source bounds produced by an effect such as a
    /// shadow, clip, transform, or opacity group.
    EffectOutset,
    /// A placement changed while its immutable resource stayed unchanged.
    Placement,
    /// Pixels that must be cleared because old output disappeared.
    Cleanup,
}

/// Damage for the retained cell, raster, effect, placement, and cleanup
/// planes.
///
/// Each category is independently bounded to the old and new regions. The
/// aggregate `all` result is the conservative set a renderer can repaint when
/// it does not need to distinguish the output plane.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CrossPlaneDamagePlan {
    all: CrossPlaneDamage,
    cell: CrossPlaneDamage,
    raster: CrossPlaneDamage,
    effect_outset: CrossPlaneDamage,
    placement: CrossPlaneDamage,
    cleanup: CrossPlaneDamage,
    resources_changed: bool,
    explicit_viewport: Option<PaintRect>,
}

impl CrossPlaneDamagePlan {
    /// Return an unchanged plan.
    #[must_use]
    pub const fn empty() -> Self {
        Self {
            all: CrossPlaneDamage::empty(),
            cell: CrossPlaneDamage::empty(),
            raster: CrossPlaneDamage::empty(),
            effect_outset: CrossPlaneDamage::empty(),
            placement: CrossPlaneDamage::empty(),
            cleanup: CrossPlaneDamage::empty(),
            resources_changed: false,
            explicit_viewport: None,
        }
    }

    /// Construct the categorized damage for one custom raster placement.
    ///
    /// Custom raster admission has two independent pieces of state: an
    /// immutable resource identity and its placement. Keeping both categories
    /// means a replacement can clear the old pixels even when a renderer only
    /// consumes one aggregate damage list.
    ///
    /// # Errors
    ///
    /// Returns an error when the old/new region union cannot be represented in
    /// the bounded paint rectangle type.
    pub fn custom_surface(
        previous: Option<PaintRect>,
        current: Option<PaintRect>,
        resources_changed: bool,
    ) -> Result<Self, CrossPlaneClipError> {
        Self::custom_surface_with_placement(previous, current, previous, current, resources_changed)
    }

    /// Construct custom-surface damage with separate content and placement
    /// rectangles.
    ///
    /// Content damage is categorized as raster work while placement damage is
    /// categorized independently. The aggregate retains the union of both so
    /// one bounded renderer-facing list cannot lose an old placement.
    ///
    /// # Errors
    ///
    /// Returns an error when an old/new region union cannot be represented in
    /// the bounded paint rectangle type.
    pub fn custom_surface_with_placement(
        previous_damage: Option<PaintRect>,
        current_damage: Option<PaintRect>,
        previous_placement: Option<PaintRect>,
        current_placement: Option<PaintRect>,
        resources_changed: bool,
    ) -> Result<Self, CrossPlaneClipError> {
        let mut accumulators = DamageAccumulators::default();
        if resources_changed {
            accumulators.pair(previous_damage, current_damage, CrossPlaneDamageKind::Raster);
        } else {
            accumulators.all.pair(previous_damage, current_damage);
        }
        accumulators.pair(previous_placement, current_placement, CrossPlaneDamageKind::Placement);
        if previous_placement.is_some() {
            accumulators.pair(previous_placement, None, CrossPlaneDamageKind::Cleanup);
        }
        accumulators.finish(resources_changed)
    }

    /// Merge categorized damage without discarding an earlier plan.
    ///
    /// Category regions are unioned independently while the aggregate keeps a
    /// conservative old/new result. This is used when a custom surface is
    /// admitted into a frame that already carries scene damage.
    ///
    /// # Errors
    ///
    /// Returns an error when one of the category unions overflows.
    pub fn merge(self, other: Self) -> Result<Self, CrossPlaneClipError> {
        let explicit_viewport = match (self.explicit_viewport, other.explicit_viewport) {
            (Some(left), Some(right)) => Some(union_paint(left, right)?),
            (Some(viewport), None) | (None, Some(viewport)) => Some(viewport),
            (None, None) => None,
        };
        Ok(Self {
            all: merge_cross_plane_damage(self.all, other.all)?,
            cell: merge_cross_plane_damage(self.cell, other.cell)?,
            raster: merge_cross_plane_damage(self.raster, other.raster)?,
            effect_outset: merge_cross_plane_damage(self.effect_outset, other.effect_outset)?,
            placement: merge_cross_plane_damage(self.placement, other.placement)?,
            cleanup: merge_cross_plane_damage(self.cleanup, other.cleanup)?,
            resources_changed: self.resources_changed || other.resources_changed,
            explicit_viewport,
        })
    }

    /// Construct an explicit full-viewport invalidation.
    ///
    /// A viewport repaint is never inferred by [`CrossPlaneDamagePlanner`].
    /// Callers use this constructor only when a protocol, renderer, or
    /// terminal rule explicitly invalidates the current viewport.
    ///
    /// # Errors
    ///
    /// Returns an error when `viewport` is empty or outside the paint domain.
    pub fn full_viewport(viewport: PaintRect) -> Result<Self, CrossPlaneClipError> {
        validate_damage_rect(viewport)?;
        let damage = CrossPlaneDamage::new_with_changed(None, Some(viewport), Some(viewport), true);
        Ok(Self {
            all: damage,
            cell: damage,
            raster: damage,
            effect_outset: damage,
            placement: damage,
            cleanup: damage,
            resources_changed: false,
            explicit_viewport: Some(viewport),
        })
    }

    /// Return the aggregate damage across every output plane.
    #[must_use]
    pub const fn all(self) -> CrossPlaneDamage {
        self.all
    }

    /// Return the aggregate damage across every output plane.
    #[must_use]
    pub const fn damage(self) -> CrossPlaneDamage {
        self.all()
    }

    /// Return native cell/text damage.
    #[must_use]
    pub const fn cell(self) -> CrossPlaneDamage {
        self.cell
    }

    /// Return raster content damage.
    #[must_use]
    pub const fn raster(self) -> CrossPlaneDamage {
        self.raster
    }

    /// Return effect-outset damage.
    #[must_use]
    pub const fn effect_outset(self) -> CrossPlaneDamage {
        self.effect_outset
    }

    /// Return effect-outset damage using the shorter effect spelling.
    #[must_use]
    pub const fn effect(self) -> CrossPlaneDamage {
        self.effect_outset()
    }

    /// Return placement damage.
    #[must_use]
    pub const fn placement(self) -> CrossPlaneDamage {
        self.placement
    }

    /// Return cleanup damage for stale old pixels.
    #[must_use]
    pub const fn cleanup(self) -> CrossPlaneDamage {
        self.cleanup
    }

    /// Return a category by its stable kind.
    #[must_use]
    pub const fn category(self, kind: CrossPlaneDamageKind) -> CrossPlaneDamage {
        match kind {
            CrossPlaneDamageKind::Cell => self.cell,
            CrossPlaneDamageKind::Raster => self.raster,
            CrossPlaneDamageKind::EffectOutset => self.effect_outset,
            CrossPlaneDamageKind::Placement => self.placement,
            CrossPlaneDamageKind::Cleanup => self.cleanup,
        }
    }

    /// Return bounded aggregate repaint regions in deterministic order.
    #[must_use]
    pub fn regions(&self) -> &[PaintRect] {
        self.all.regions()
    }

    /// Return bounded aggregate regions as terminal-neutral values.
    pub fn wire_regions(&self) -> impl Iterator<Item = ClipRect> + '_ {
        self.all.wire_regions()
    }

    /// Return whether this plan requests an explicit viewport invalidation.
    #[must_use]
    pub const fn is_full_viewport(self) -> bool {
        self.explicit_viewport.is_some()
    }

    /// Return the explicitly invalidated viewport, if any.
    #[must_use]
    pub const fn viewport(self) -> Option<PaintRect> {
        self.explicit_viewport
    }

    /// Return whether any output plane changed.
    #[must_use]
    pub const fn is_noop(self) -> bool {
        self.all.is_noop()
    }

    /// Return whether no repaint or cleanup region is required.
    #[must_use]
    pub const fn is_empty(self) -> bool {
        self.all.is_empty()
    }

    /// Return whether an immutable resource identity or generation changed.
    #[must_use]
    pub const fn resources_changed(self) -> bool {
        self.resources_changed
    }

    /// Return whether the change can reuse the immutable raster resource.
    #[must_use]
    pub const fn immutable_bitmap_unchanged(self) -> bool {
        !self.resources_changed
    }

    /// Return whether raster resource contents must be regenerated.
    #[must_use]
    pub const fn bitmap_dirty(self) -> bool {
        self.resources_changed || !self.raster.is_noop()
    }
}

impl Default for CrossPlaneDamagePlan {
    fn default() -> Self {
        Self::empty()
    }
}

/// Bounded planner for old/new `PaintIR` snapshots.
///
/// The planner compares canonical preorder nodes, preserving immutable
/// resources when only placement geometry moved. No full-viewport fallback is
/// inferred; use [`CrossPlaneDamagePlan::full_viewport`] for an explicit
/// invalidation rule.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct CrossPlaneDamagePlanner {
    viewport: Option<PaintRect>,
    explicit_viewport: bool,
}

impl CrossPlaneDamagePlanner {
    /// Construct a planner without an implicit viewport invalidation.
    #[must_use]
    pub const fn new() -> Self {
        Self { viewport: None, explicit_viewport: false }
    }

    /// Bind the planner to a viewport for explicit invalidation.
    ///
    /// The viewport is metadata until [`Self::invalidate_viewport`] is used;
    /// ordinary scene changes remain localized.
    ///
    /// # Errors
    ///
    /// Returns an error when `viewport` is empty or outside the paint domain.
    pub fn with_viewport(mut self, viewport: PaintRect) -> Result<Self, CrossPlaneClipError> {
        validate_damage_rect(viewport)?;
        self.viewport = Some(viewport);
        Ok(self)
    }

    /// Request a full viewport result on the next [`Self::plan`] call.
    ///
    /// # Errors
    ///
    /// Returns an error when no valid viewport was supplied.
    pub fn invalidate_viewport(mut self) -> Result<Self, CrossPlaneClipError> {
        if self.viewport.is_none() {
            return Err(CrossPlaneClipError::invalid(
                "cross-plane full invalidation requires a viewport",
            ));
        }
        self.explicit_viewport = true;
        Ok(self)
    }

    /// Compute bounded damage from old and new paint snapshots.
    ///
    /// `None` represents a missing scene and therefore clears the old scene
    /// without forcing a viewport repaint.
    ///
    /// # Errors
    ///
    /// Returns an error when either snapshot violates its paint invariants or
    /// an effect/outset union cannot be represented safely.
    pub fn plan(
        self,
        previous: Option<&PaintIR>,
        current: Option<&PaintIR>,
    ) -> Result<CrossPlaneDamagePlan, CrossPlaneClipError> {
        if self.explicit_viewport {
            return CrossPlaneDamagePlan::full_viewport(self.viewport.ok_or_else(|| {
                CrossPlaneClipError::invalid("cross-plane full invalidation requires a viewport")
            })?);
        }
        let previous = collect_damage_nodes(previous)?;
        let current = collect_damage_nodes(current)?;
        let resources_changed = raster_resource_set(&previous) != raster_resource_set(&current);
        let mut accumulators = DamageAccumulators::default();

        // Source order is a traversal detail, not resource identity. Match
        // unchanged visual nodes before falling back to traversal order so
        // sibling reordering changes placement damage without regenerating
        // bitmaps.
        let mut matched_new = vec![false; current.len()];
        for old in &previous {
            let direct = current
                .iter()
                .enumerate()
                .find(|(index, new)| !matched_new[*index] && new.source_order == old.source_order);
            let direct_visual =
                direct.filter(|(_, new)| same_visual_appearance(old.node, new.node));
            let visual = current.iter().enumerate().find(|(index, new)| {
                !matched_new[*index] && same_reorder_identity(old.node, new.node)
            });
            let Some((index, new)) = direct_visual.or(visual).or(direct) else {
                add_removed_damage(old, &mut accumulators);
                continue;
            };
            matched_new[index] = true;
            compare_damage_nodes(old, new, &mut accumulators);
        }
        for (index, new) in current.iter().enumerate() {
            if !matched_new[index] {
                add_added_damage(new, &mut accumulators);
            }
        }

        accumulators.finish(resources_changed)
    }

    /// Compute damage using the default localized policy.
    ///
    /// # Errors
    ///
    /// Returns an error when either snapshot is malformed or geometry
    /// arithmetic overflows.
    pub fn between(
        previous: Option<&PaintIR>,
        current: Option<&PaintIR>,
    ) -> Result<CrossPlaneDamagePlan, CrossPlaneClipError> {
        Self::new().plan(previous, current)
    }
}

/// Compute localized cross-plane damage between old and new `PaintIR`.
///
/// # Errors
///
/// Returns an error when either snapshot is malformed or damage arithmetic
/// overflows.
pub fn plan_cross_plane_damage(
    previous: Option<&PaintIR>,
    current: Option<&PaintIR>,
) -> Result<CrossPlaneDamagePlan, CrossPlaneClipError> {
    CrossPlaneDamagePlanner::between(previous, current)
}

#[derive(Clone, Copy)]
struct DamageNode<'a> {
    source_order: usize,
    node: &'a PaintNode,
    bounds: Option<PaintRect>,
    effect_bounds: Option<PaintRect>,
    damage_bounds: Option<PaintRect>,
    resource: Option<crate::PaintResourceRef>,
    cell: bool,
    raster: bool,
    effect: bool,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
struct CustomDamageContext {
    transform: PaintTransform,
    clip: Option<PaintRect>,
    empty: bool,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
struct CustomDamageSnapshot {
    bounds: Option<PaintRect>,
    effect_bounds: Option<PaintRect>,
    damage_bounds: Option<PaintRect>,
}

#[derive(Default)]
struct DamageAccumulators {
    all: DamageAccumulator,
    cell: DamageAccumulator,
    raster: DamageAccumulator,
    effect_outset: DamageAccumulator,
    placement: DamageAccumulator,
    cleanup: DamageAccumulator,
}

impl DamageAccumulators {
    fn finish(self, resources_changed: bool) -> Result<CrossPlaneDamagePlan, CrossPlaneClipError> {
        let all = self.all.finish()?;
        Ok(CrossPlaneDamagePlan {
            all,
            cell: self.cell.finish()?,
            raster: self.raster.finish()?,
            effect_outset: self.effect_outset.finish()?,
            placement: self.placement.finish()?,
            cleanup: self.cleanup.finish()?,
            resources_changed,
            explicit_viewport: None,
        })
    }

    fn pair(
        &mut self,
        previous: Option<PaintRect>,
        current: Option<PaintRect>,
        kind: CrossPlaneDamageKind,
    ) {
        self.all.pair(previous, current);
        match kind {
            CrossPlaneDamageKind::Cell => self.cell.pair(previous, current),
            CrossPlaneDamageKind::Raster => self.raster.pair(previous, current),
            CrossPlaneDamageKind::EffectOutset => self.effect_outset.pair(previous, current),
            CrossPlaneDamageKind::Placement => self.placement.pair(previous, current),
            CrossPlaneDamageKind::Cleanup => self.cleanup.pair(previous, current),
        }
    }
}

#[derive(Default)]
struct DamageAccumulator {
    previous: Vec<PaintRect>,
    current: Vec<PaintRect>,
    changed: bool,
}

impl DamageAccumulator {
    fn pair(&mut self, previous: Option<PaintRect>, current: Option<PaintRect>) {
        if previous.is_none() && current.is_none() {
            return;
        }
        self.changed = true;
        if let Some(previous) = previous {
            self.previous.push(previous);
        }
        if let Some(current) = current {
            self.current.push(current);
        }
    }

    fn finish(self) -> Result<CrossPlaneDamage, CrossPlaneClipError> {
        let previous = union_damage_rects(&self.previous)?;
        let current = union_damage_rects(&self.current)?;
        let bounds = damage_from_visible(previous, current)?
            .or_else(|| if self.changed { previous.or(current) } else { None });
        Ok(CrossPlaneDamage::new_with_changed(previous, current, bounds, self.changed))
    }
}

fn collect_damage_nodes(
    paint: Option<&PaintIR>,
) -> Result<Vec<DamageNode<'_>>, CrossPlaneClipError> {
    let Some(paint) = paint else { return Ok(Vec::new()) };
    paint.validate().map_err(|error| CrossPlaneClipError::from_paint(&error))?;
    let custom_damage = collect_custom_damage(paint)?;
    let mut nodes = Vec::new();
    for event in paint.events() {
        let PaintTraversalEvent::Enter { node, source_order, .. } = event else { continue };
        let (bounds, effect_bounds, damage_bounds) =
            if let Some(snapshot) = custom_damage.get(source_order).copied().flatten() {
                (snapshot.bounds, snapshot.effect_bounds, snapshot.damage_bounds)
            } else {
                let bounds = non_empty_damage_rect(node.bounds())?;
                let effect_bounds = node
                    .effective_bounds()
                    .map_err(|error| CrossPlaneClipError::from_paint(&error))?
                    .map(non_empty_damage_rect)
                    .transpose()?
                    .flatten();
                (bounds, effect_bounds, effect_bounds)
            };
        let output = effect_bounds;
        nodes.push(DamageNode {
            source_order,
            node,
            bounds,
            effect_bounds: output,
            damage_bounds,
            resource: node_resource(node),
            cell: node_has_cell_output(node) && output.is_some(),
            raster: node_has_raster_output(node) && output.is_some(),
            effect: node_has_damage_effect(node),
        });
    }
    if nodes.len() > MAX_CROSS_PLANE_DAMAGE_NODES {
        return Err(CrossPlaneClipError::new(
            CrossPlaneClipErrorKind::LimitExceeded,
            format!("cross-plane damage node count exceeds maximum {MAX_CROSS_PLANE_DAMAGE_NODES}"),
        ));
    }
    Ok(nodes)
}

fn collect_custom_damage(
    paint: &PaintIR,
) -> Result<Vec<Option<CustomDamageSnapshot>>, CrossPlaneClipError> {
    let mut snapshots = vec![None; paint.node_count()];
    let mut source_order = 0_usize;
    let context =
        CustomDamageContext { transform: PaintTransform::identity(), ..Default::default() };
    for node in paint.nodes() {
        collect_custom_damage_node(node, context, &mut source_order, &mut snapshots)?;
    }
    if source_order != paint.node_count() {
        return Err(CrossPlaneClipError::invalid(
            "custom paint damage traversal did not cover every admitted node",
        ));
    }
    Ok(snapshots)
}

fn collect_custom_damage_node(
    node: &PaintNode,
    context: CustomDamageContext,
    source_order: &mut usize,
    snapshots: &mut [Option<CustomDamageSnapshot>],
) -> Result<(), CrossPlaneClipError> {
    let current = *source_order;
    *source_order = source_order.checked_add(1).ok_or_else(|| {
        CrossPlaneClipError::overflow("custom paint damage source order overflowed")
    })?;
    if current >= snapshots.len() {
        return Err(CrossPlaneClipError::invalid(
            "custom paint damage source order exceeds admitted node count",
        ));
    }
    if let PaintNode::Custom(custom) = node {
        let bounds = custom_damage_rect(custom.bounds(), context)?;
        let effect_bounds = custom
            .visible_bounds()
            .map(|visible| custom_damage_rect(visible, context))
            .transpose()?
            .flatten();
        let damage_bounds = if effect_bounds.is_some() {
            custom_damage_rect(custom.damage(), context)?
        } else {
            None
        };
        snapshots[current] = Some(CustomDamageSnapshot { bounds, effect_bounds, damage_bounds });
    }
    let child_context = custom_damage_child_context(node, context)?;
    for child in node.children() {
        collect_custom_damage_node(child, child_context, source_order, snapshots)?;
    }
    Ok(())
}

fn custom_damage_rect(
    rect: PaintRect,
    context: CustomDamageContext,
) -> Result<Option<PaintRect>, CrossPlaneClipError> {
    if context.empty {
        return Ok(None);
    }
    let transformed = transform_paint_rect(rect, context.transform)?;
    let Some(transformed) = transformed else { return Ok(None) };
    match context.clip {
        Some(clip) => intersect_paint(transformed, Some(clip)),
        None => Ok(Some(transformed)),
    }
}

fn custom_damage_child_context(
    node: &PaintNode,
    context: CustomDamageContext,
) -> Result<CustomDamageContext, CrossPlaneClipError> {
    let mut child = context;
    match node {
        PaintNode::Clip(clip) => {
            child = child.with_clip(clip.rect)?;
        }
        PaintNode::ClipChain(clip) => {
            if clip.chain.is_effectively_empty() {
                child.empty = true;
            } else if let Some(bounds) = clip.chain.effective_bounds() {
                child = child.with_clip(bounds)?;
            }
        }
        PaintNode::Transform(transform) => {
            child.transform = compose_damage_transforms(context.transform, transform.transform)?;
        }
        PaintNode::Custom(_)
        | PaintNode::OpacityGroup(_)
        | PaintNode::NativeTextAnchor(_)
        | PaintNode::CellSurface(_)
        | PaintNode::Rect(_)
        | PaintNode::RoundedRect(_)
        | PaintNode::Gradient(_)
        | PaintNode::Shadow(_)
        | PaintNode::Image(_) => {}
    }
    Ok(child)
}

impl CustomDamageContext {
    fn with_clip(mut self, clip: PaintRect) -> Result<Self, CrossPlaneClipError> {
        let clip = transform_paint_rect(clip, self.transform)?;
        self.clip = match clip {
            Some(clip) => match self.clip {
                Some(previous) => intersect_paint(previous, Some(clip))?,
                None => Some(clip),
            },
            None => None,
        };
        if self.clip.is_none() {
            self.empty = true;
        }
        Ok(self)
    }
}

fn compose_damage_transforms(
    parent: PaintTransform,
    child: PaintTransform,
) -> Result<PaintTransform, CrossPlaneClipError> {
    let multiply = |left: i32, right: i32| {
        i64::from(left).checked_mul(i64::from(right)).ok_or_else(|| {
            CrossPlaneClipError::overflow("custom paint transform multiplication overflowed")
        })
    };
    let add = |values: [Result<i64, CrossPlaneClipError>; 3]| {
        values.into_iter().try_fold(0_i64, |sum, value| {
            sum.checked_add(value?).ok_or_else(|| {
                CrossPlaneClipError::overflow("custom paint transform addition overflowed")
            })
        })
    };
    let result = PaintTransform::new(
        i32::try_from(add([
            multiply(parent.m11, child.m11),
            multiply(parent.m21, child.m12),
            Ok(0),
        ])?)
        .map_err(|_| CrossPlaneClipError::overflow("custom paint transform m11 overflowed"))?,
        i32::try_from(add([
            multiply(parent.m12, child.m11),
            multiply(parent.m22, child.m12),
            Ok(0),
        ])?)
        .map_err(|_| CrossPlaneClipError::overflow("custom paint transform m12 overflowed"))?,
        i32::try_from(add([
            multiply(parent.m11, child.m21),
            multiply(parent.m21, child.m22),
            Ok(0),
        ])?)
        .map_err(|_| CrossPlaneClipError::overflow("custom paint transform m21 overflowed"))?,
        i32::try_from(add([
            multiply(parent.m12, child.m21),
            multiply(parent.m22, child.m22),
            Ok(0),
        ])?)
        .map_err(|_| CrossPlaneClipError::overflow("custom paint transform m22 overflowed"))?,
        i32::try_from(add([
            multiply(parent.m11, child.tx),
            multiply(parent.m21, child.ty),
            Ok(i64::from(parent.tx)),
        ])?)
        .map_err(|_| CrossPlaneClipError::overflow("custom paint transform tx overflowed"))?,
        i32::try_from(add([
            multiply(parent.m12, child.tx),
            multiply(parent.m22, child.ty),
            Ok(i64::from(parent.ty)),
        ])?)
        .map_err(|_| CrossPlaneClipError::overflow("custom paint transform ty overflowed"))?,
    );
    Ok(result)
}

fn cell_damage_bounds(node: &DamageNode<'_>) -> Option<PaintRect> {
    match node.node {
        PaintNode::Custom(_) => node.damage_bounds,
        _ => node.bounds,
    }
}

fn visual_damage_bounds(node: &DamageNode<'_>) -> Option<PaintRect> {
    match node.node {
        PaintNode::Custom(_) => node.damage_bounds,
        _ => node.effect_bounds,
    }
}

fn compare_damage_nodes(
    previous: &DamageNode<'_>,
    current: &DamageNode<'_>,
    accumulators: &mut DamageAccumulators,
) {
    if previous.node == current.node
        && previous.source_order == current.source_order
        && previous.node.stacking() == current.node.stacking()
    {
        return;
    }

    let geometry_changed = previous.bounds != current.bounds
        || previous.effect_bounds != current.effect_bounds
        || previous.damage_bounds != current.damage_bounds;
    let effect_changed = visual_effect_changed(previous.node, current.node);
    let placement_changed = previous.source_order != current.source_order
        || previous.node.stacking() != current.node.stacking();
    if same_visual_appearance(previous.node, current.node) {
        if !geometry_changed && !effect_changed && !placement_changed {
            // A metadata difference that does not affect geometry is still a
            // paint change and is handled conservatively below.
            return;
        }
        if previous.cell || current.cell {
            accumulators.pair(
                cell_damage_bounds(previous),
                cell_damage_bounds(current),
                CrossPlaneDamageKind::Cell,
            );
        }
        if previous.effect || current.effect || effect_changed {
            accumulators.pair(
                visual_damage_bounds(previous),
                visual_damage_bounds(current),
                CrossPlaneDamageKind::EffectOutset,
            );
        }
        if geometry_changed || effect_changed || placement_changed {
            accumulators.pair(
                visual_damage_bounds(previous),
                visual_damage_bounds(current),
                CrossPlaneDamageKind::Placement,
            );
            if visual_damage_bounds(previous).is_some() {
                accumulators.pair(
                    visual_damage_bounds(previous),
                    None,
                    CrossPlaneDamageKind::Cleanup,
                );
            }
        }
        return;
    }

    if previous.cell || current.cell {
        accumulators.pair(
            cell_damage_bounds(previous),
            cell_damage_bounds(current),
            CrossPlaneDamageKind::Cell,
        );
    }
    if previous.raster || current.raster {
        accumulators.pair(
            visual_damage_bounds(previous),
            visual_damage_bounds(current),
            CrossPlaneDamageKind::Raster,
        );
    }
    if previous.effect || current.effect || geometry_changed {
        accumulators.pair(
            visual_damage_bounds(previous),
            visual_damage_bounds(current),
            CrossPlaneDamageKind::EffectOutset,
        );
    }
    if geometry_changed
        || previous.resource != current.resource
        || previous.raster
        || current.raster
    {
        accumulators.pair(
            visual_damage_bounds(previous),
            visual_damage_bounds(current),
            CrossPlaneDamageKind::Placement,
        );
    }
    if visual_damage_bounds(previous).is_some() {
        accumulators.pair(visual_damage_bounds(previous), None, CrossPlaneDamageKind::Cleanup);
    }
}

fn add_removed_damage(node: &DamageNode<'_>, accumulators: &mut DamageAccumulators) {
    if node.cell {
        accumulators.pair(cell_damage_bounds(node), None, CrossPlaneDamageKind::Cell);
    }
    if node.raster {
        accumulators.pair(visual_damage_bounds(node), None, CrossPlaneDamageKind::Raster);
    }
    if node.effect {
        accumulators.pair(visual_damage_bounds(node), None, CrossPlaneDamageKind::EffectOutset);
    }
    accumulators.pair(visual_damage_bounds(node), None, CrossPlaneDamageKind::Placement);
    accumulators.pair(visual_damage_bounds(node), None, CrossPlaneDamageKind::Cleanup);
}

fn add_added_damage(node: &DamageNode<'_>, accumulators: &mut DamageAccumulators) {
    if node.cell {
        accumulators.pair(None, cell_damage_bounds(node), CrossPlaneDamageKind::Cell);
    }
    if node.raster {
        accumulators.pair(None, visual_damage_bounds(node), CrossPlaneDamageKind::Raster);
    }
    if node.effect {
        accumulators.pair(None, visual_damage_bounds(node), CrossPlaneDamageKind::EffectOutset);
    }
    accumulators.pair(None, visual_damage_bounds(node), CrossPlaneDamageKind::Placement);
}

fn same_visual_appearance(previous: &PaintNode, current: &PaintNode) -> bool {
    match (previous, current) {
        (PaintNode::Custom(previous), PaintNode::Custom(current)) => previous == current,
        (PaintNode::NativeTextAnchor(previous), PaintNode::NativeTextAnchor(current)) => {
            previous.resource == current.resource
                && previous.baseline == current.baseline
                && previous.policy == current.policy
                && previous.source == current.source
                && previous.promotion == current.promotion
        }
        (PaintNode::CellSurface(previous), PaintNode::CellSurface(current)) => {
            previous.resource == current.resource
        }
        (PaintNode::Rect(previous), PaintNode::Rect(current)) => previous.fill == current.fill,
        (PaintNode::RoundedRect(previous), PaintNode::RoundedRect(current)) => {
            previous.radius == current.radius && previous.fill == current.fill
        }
        (PaintNode::Gradient(previous), PaintNode::Gradient(current)) => {
            relative_point(previous.bounds, previous.start)
                == relative_point(current.bounds, current.start)
                && relative_point(previous.bounds, previous.end)
                    == relative_point(current.bounds, current.end)
                && previous.stops == current.stops
        }
        (PaintNode::Shadow(previous), PaintNode::Shadow(current)) => {
            previous.offset == current.offset
                && previous.blur_radius == current.blur_radius
                && previous.spread == current.spread
                && previous.color == current.color
        }
        (PaintNode::Image(previous), PaintNode::Image(current)) => {
            previous.resource == current.resource && previous.opacity == current.opacity
        }
        (PaintNode::Clip(previous), PaintNode::Clip(current)) => {
            same_visual_children(&previous.children, &current.children)
        }
        (PaintNode::ClipChain(previous), PaintNode::ClipChain(current)) => {
            same_visual_children(&previous.children, &current.children)
        }
        (PaintNode::Transform(previous), PaintNode::Transform(current)) => {
            same_transform_shape(previous.transform, current.transform)
                && same_visual_children(&previous.children, &current.children)
        }
        (PaintNode::OpacityGroup(previous), PaintNode::OpacityGroup(current)) => {
            previous.opacity == current.opacity
                && same_visual_children(&previous.children, &current.children)
        }
        _ => false,
    }
}

fn same_visual_children(previous: &[PaintNode], current: &[PaintNode]) -> bool {
    previous.len() == current.len()
        && previous
            .iter()
            .zip(current)
            .all(|(previous, current)| same_visual_appearance(previous, current))
}

fn same_reorder_identity(previous: &PaintNode, current: &PaintNode) -> bool {
    same_visual_appearance(previous, current)
        && node_resource(previous)
            .zip(node_resource(current))
            .is_some_and(|(left, right)| left == right)
}

fn visual_effect_changed(previous: &PaintNode, current: &PaintNode) -> bool {
    match (previous, current) {
        (PaintNode::Custom(previous), PaintNode::Custom(current)) => {
            previous.clip() != current.clip() || previous.damage() != current.damage()
        }
        (PaintNode::Clip(previous), PaintNode::Clip(current)) => previous.rect != current.rect,
        (PaintNode::ClipChain(previous), PaintNode::ClipChain(current)) => {
            previous.chain != current.chain
        }
        (PaintNode::Transform(previous), PaintNode::Transform(current)) => {
            previous.transform != current.transform
        }
        (PaintNode::Image(previous), PaintNode::Image(current)) => {
            previous.source != current.source
        }
        _ => false,
    }
}

fn same_transform_shape(previous: PaintTransform, current: PaintTransform) -> bool {
    previous.m11 == current.m11
        && previous.m12 == current.m12
        && previous.m21 == current.m21
        && previous.m22 == current.m22
}

fn relative_point(bounds: PaintRect, point: PaintPoint) -> (i64, i64) {
    (i64::from(point.x) - i64::from(bounds.x), i64::from(point.y) - i64::from(bounds.y))
}

fn node_resource(node: &PaintNode) -> Option<crate::PaintResourceRef> {
    match node {
        PaintNode::NativeTextAnchor(node) => Some(node.resource),
        PaintNode::CellSurface(node) => Some(node.resource),
        PaintNode::Image(node) => Some(node.resource),
        PaintNode::Rect(_)
        | PaintNode::RoundedRect(_)
        | PaintNode::Gradient(_)
        | PaintNode::Shadow(_)
        | PaintNode::Custom(_) => None,
        PaintNode::Clip(node) => node.children.iter().find_map(node_resource),
        PaintNode::ClipChain(node) => node.children.iter().find_map(node_resource),
        PaintNode::Transform(node) => node.children.iter().find_map(node_resource),
        PaintNode::OpacityGroup(node) => node.children.iter().find_map(node_resource),
    }
}

fn node_has_cell_output(node: &PaintNode) -> bool {
    match node {
        PaintNode::Custom(node) => node.fallback().is_some_and(crate::CustomPaintFallback::is_cell),
        PaintNode::NativeTextAnchor(node) => !node.is_promoted(),
        PaintNode::CellSurface(_) => true,
        PaintNode::Clip(node) => node.children.iter().any(node_has_cell_output),
        PaintNode::ClipChain(node) => node.children.iter().any(node_has_cell_output),
        PaintNode::Transform(node) => node.children.iter().any(node_has_cell_output),
        PaintNode::OpacityGroup(node) => node.children.iter().any(node_has_cell_output),
        PaintNode::Rect(_)
        | PaintNode::RoundedRect(_)
        | PaintNode::Gradient(_)
        | PaintNode::Shadow(_)
        | PaintNode::Image(_) => false,
    }
}

fn node_has_raster_output(node: &PaintNode) -> bool {
    match node {
        PaintNode::Custom(node) => node.fallback().is_some_and(|fallback| !fallback.is_cell()),
        PaintNode::NativeTextAnchor(node) => node.is_promoted(),
        PaintNode::CellSurface(_) => false,
        PaintNode::Rect(_)
        | PaintNode::RoundedRect(_)
        | PaintNode::Gradient(_)
        | PaintNode::Shadow(_)
        | PaintNode::Image(_) => true,
        PaintNode::Clip(node) => node.children.iter().any(node_has_raster_output),
        PaintNode::ClipChain(node) => node.children.iter().any(node_has_raster_output),
        PaintNode::Transform(node) => node.children.iter().any(node_has_raster_output),
        PaintNode::OpacityGroup(node) => node.children.iter().any(node_has_raster_output),
    }
}

fn node_has_damage_effect(node: &PaintNode) -> bool {
    match node {
        PaintNode::Clip(_)
        | PaintNode::ClipChain(_)
        | PaintNode::Shadow(_)
        | PaintNode::RoundedRect(_)
        | PaintNode::Custom(_) => true,
        PaintNode::Transform(node) => {
            node.transform != PaintTransform::identity()
                || node.children.iter().any(node_has_damage_effect)
        }
        PaintNode::OpacityGroup(node) => {
            node.opacity != u8::MAX || node.children.iter().any(node_has_damage_effect)
        }
        PaintNode::NativeTextAnchor(_)
        | PaintNode::CellSurface(_)
        | PaintNode::Rect(_)
        | PaintNode::Gradient(_)
        | PaintNode::Image(_) => false,
    }
}

fn raster_resource_set(
    nodes: &[DamageNode<'_>],
) -> std::collections::BTreeSet<crate::PaintResourceRef> {
    let mut resources = std::collections::BTreeSet::new();
    for node in nodes {
        collect_raster_resources(node.node, &mut resources);
    }
    resources
}

fn collect_raster_resources(
    node: &PaintNode,
    resources: &mut std::collections::BTreeSet<crate::PaintResourceRef>,
) {
    match node {
        PaintNode::NativeTextAnchor(node) if node.is_promoted() => {
            resources.insert(node.resource);
        }
        PaintNode::Image(node) => {
            resources.insert(node.resource);
        }
        PaintNode::Clip(node) => {
            for child in &node.children {
                collect_raster_resources(child, resources);
            }
        }
        PaintNode::ClipChain(node) => {
            for child in &node.children {
                collect_raster_resources(child, resources);
            }
        }
        PaintNode::Transform(node) => {
            for child in &node.children {
                collect_raster_resources(child, resources);
            }
        }
        PaintNode::OpacityGroup(node) => {
            for child in &node.children {
                collect_raster_resources(child, resources);
            }
        }
        PaintNode::NativeTextAnchor(_)
        | PaintNode::CellSurface(_)
        | PaintNode::Rect(_)
        | PaintNode::RoundedRect(_)
        | PaintNode::Gradient(_)
        | PaintNode::Shadow(_)
        | PaintNode::Custom(_) => {}
    }
}

fn non_empty_damage_rect(rect: PaintRect) -> Result<Option<PaintRect>, CrossPlaneClipError> {
    if rect.width == 0 || rect.height == 0 {
        return Ok(None);
    }
    rect.validate().map_err(|error| CrossPlaneClipError::from_paint(&error))?;
    Ok(Some(rect))
}

fn validate_damage_rect(rect: PaintRect) -> Result<(), CrossPlaneClipError> {
    non_empty_damage_rect(rect)?.ok_or_else(|| {
        CrossPlaneClipError::geometry("cross-plane damage rectangle must be non-empty")
    })?;
    Ok(())
}

fn union_damage_rects(rects: &[PaintRect]) -> Result<Option<PaintRect>, CrossPlaneClipError> {
    let mut output = None;
    for rect in rects.iter().copied() {
        validate_damage_rect(rect)?;
        output = Some(match output {
            Some(current) => union_paint(current, rect)?,
            None => rect,
        });
    }
    Ok(output)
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

/// Resolve one `PaintIR` chain and retain an exact rounded mask when needed.
///
/// # Errors
///
/// Returns an error when chain geometry, transform support, source geometry, or
/// bounded mask allocation is invalid.
pub fn resolve_cross_plane_clip_with_mask(
    chain: &PaintClipChain,
    source: PaintRect,
) -> Result<CrossPlaneClipVisibility, CrossPlaneClipError> {
    CrossPlaneClipChain::from_chain(chain)?.resolve_with_mask(source)
}

/// Alias for [`resolve_cross_plane_clip_with_mask`].
///
/// # Errors
///
/// Returns an error when chain geometry, transform support, source geometry, or
/// bounded mask allocation is invalid.
pub fn resolve_clip_chain_with_mask(
    chain: &PaintClipChain,
    source: PaintRect,
) -> Result<CrossPlaneClipVisibility, CrossPlaneClipError> {
    resolve_cross_plane_clip_with_mask(chain, source)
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

pub(crate) fn resolve_rect_visibility_with_metadata(
    source: PaintRect,
    clip: Option<PaintRect>,
    empty_clip: bool,
    shape_hash: u64,
    requires_mask: bool,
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
    Ok(CrossPlaneClipResult {
        source,
        clip,
        visible,
        unbounded: clip.is_none() && !empty_clip,
        shape_hash,
        shape_generation: 0,
        requires_mask,
    })
}

pub(crate) fn resolve_logical_visibility(
    source: LayoutRect,
    clip: Option<LayoutRect>,
    empty_clip: bool,
) -> Result<CrossPlaneLogicalVisibility, CrossPlaneClipError> {
    resolve_logical_visibility_with_metadata(source, clip, empty_clip, 0, false)
}

pub(crate) fn resolve_logical_visibility_with_metadata(
    source: LayoutRect,
    clip: Option<LayoutRect>,
    empty_clip: bool,
    shape_hash: u64,
    requires_mask: bool,
) -> Result<CrossPlaneLogicalVisibility, CrossPlaneClipError> {
    let source = source_to_paint(source)?;
    let clip = clip.map(source_to_paint).transpose()?;
    resolve_rect_visibility_with_metadata(source, clip, empty_clip, shape_hash, requires_mask)
        .map(CrossPlaneClipResult::logical_visibility)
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

fn mask_pixel_count(bounds: PaintRect) -> Result<usize, CrossPlaneClipError> {
    if bounds.width == 0 || bounds.height == 0 {
        return Err(CrossPlaneClipError::geometry(
            "cross-plane rounded clip mask bounds must be non-empty",
        ));
    }
    let width = usize::try_from(bounds.width)
        .map_err(|_| CrossPlaneClipError::overflow("cross-plane mask width overflowed"))?;
    let height = usize::try_from(bounds.height)
        .map_err(|_| CrossPlaneClipError::overflow("cross-plane mask height overflowed"))?;
    let pixels = width
        .checked_mul(height)
        .ok_or_else(|| CrossPlaneClipError::overflow("cross-plane mask pixel count overflowed"))?;
    if pixels > MAX_CROSS_PLANE_MASK_PIXELS || pixels > MAX_CROSS_PLANE_MASK_BYTES {
        return Err(CrossPlaneClipError::new(
            CrossPlaneClipErrorKind::LimitExceeded,
            format!(
                "cross-plane rounded clip mask has {pixels} pixels; maximum is {MAX_CROSS_PLANE_MASK_PIXELS}"
            ),
        ));
    }
    Ok(pixels)
}

fn build_rounded_mask(
    chain: &PaintClipChain,
    bounds: PaintRect,
    shape_generation: u64,
) -> Result<Option<CrossPlaneClipMask>, CrossPlaneClipError> {
    validate_cross_plane_geometry(chain)?;
    if chain.depth() > MAX_CROSS_PLANE_MASK_DEPTH {
        return Err(CrossPlaneClipError::new(
            CrossPlaneClipErrorKind::LimitExceeded,
            format!(
                "cross-plane rounded clip depth {} exceeds maximum {MAX_CROSS_PLANE_MASK_DEPTH}",
                chain.depth()
            ),
        ));
    }
    let pixels = mask_pixel_count(bounds)?;
    let width = usize::try_from(bounds.width)
        .map_err(|_| CrossPlaneClipError::overflow("cross-plane mask width overflowed"))?;
    let rounded_count = chain
        .clips()
        .iter()
        .filter(|clip| {
            matches!(clip.shape(), PaintClipShape::RoundedRect { radius, .. } if radius != 0)
        })
        .count();
    let work = pixels
        .checked_mul(rounded_count)
        .ok_or_else(|| CrossPlaneClipError::overflow("cross-plane mask work overflowed"))?;
    if work > MAX_CROSS_PLANE_MASK_WORK_PIXELS {
        return Err(CrossPlaneClipError::new(
            CrossPlaneClipErrorKind::LimitExceeded,
            format!(
                "cross-plane rounded clip mask work {work} exceeds maximum {MAX_CROSS_PLANE_MASK_WORK_PIXELS}"
            ),
        ));
    }
    let mut mask = CrossPlaneClipMask::new(bounds, chain.depth(), shape_generation)?;
    for clip in chain.clips().iter().copied() {
        let PaintClipShape::RoundedRect { bounds: clip_bounds, radius } = clip.shape() else {
            continue;
        };
        if radius == 0 {
            continue;
        }
        let Some(shape) = transformed_rounded_shape(clip_bounds, radius, clip.transform())? else {
            mask.pixels.fill(0);
            break;
        };
        for y in 0..bounds.height {
            let mask_y = usize::try_from(y)
                .map_err(|_| CrossPlaneClipError::overflow("cross-plane mask row overflowed"))?;
            let row = mask_y
                .checked_mul(width)
                .ok_or_else(|| CrossPlaneClipError::overflow("cross-plane mask row overflowed"))?;
            let absolute_y = i64::from(bounds.y)
                .checked_add(i64::from(y))
                .ok_or_else(|| CrossPlaneClipError::overflow("cross-plane mask y overflowed"))?;
            for x in 0..bounds.width {
                let index = row
                    .checked_add(usize::try_from(x).map_err(|_| {
                        CrossPlaneClipError::overflow("cross-plane mask column overflowed")
                    })?)
                    .ok_or_else(|| {
                        CrossPlaneClipError::overflow("cross-plane mask index overflowed")
                    })?;
                if mask.pixels[index] == 0 {
                    continue;
                }
                let absolute_x =
                    i64::from(bounds.x).checked_add(i64::from(x)).ok_or_else(|| {
                        CrossPlaneClipError::overflow("cross-plane mask x overflowed")
                    })?;
                if !crate::raster_solid::rounded_rect_contains_uniform_scaled(
                    shape.bounds,
                    shape.radius_x,
                    shape.radius_y,
                    absolute_x,
                    absolute_y,
                ) {
                    mask.pixels[index] = 0;
                }
            }
        }
    }
    Ok(Some(mask))
}

#[derive(Clone, Copy)]
struct TransformedRoundedShape {
    bounds: PaintRect,
    radius_x: u64,
    radius_y: u64,
}

fn rounded_corner_conflict(
    chain: &PaintClipChain,
    visible: Option<PaintRect>,
) -> Result<bool, CrossPlaneClipError> {
    let Some(visible) = visible else { return Ok(false) };
    let Some(visible_edges) = edges_paint(visible) else { return Ok(false) };
    for clip in chain.clips().iter().copied() {
        let PaintClipShape::RoundedRect { bounds, radius } = clip.shape() else { continue };
        if radius == 0 {
            continue;
        }
        let Some(shape) = transformed_rounded_shape(bounds, radius, clip.transform())? else {
            return Ok(false);
        };
        let Some(shape_edges) = edges_paint(shape.bounds) else { return Ok(false) };
        let radius_x = i64::try_from(shape.radius_x)
            .map_err(|_| CrossPlaneClipError::overflow("cross-plane rounded radius overflowed"))?;
        let radius_y = i64::try_from(shape.radius_y)
            .map_err(|_| CrossPlaneClipError::overflow("cross-plane rounded radius overflowed"))?;
        let x_interior = visible_edges.0 >= shape_edges.0 + radius_x
            && visible_edges.2 <= shape_edges.2 - radius_x;
        let y_interior = visible_edges.1 >= shape_edges.1 + radius_y
            && visible_edges.3 <= shape_edges.3 - radius_y;
        if !x_interior && !y_interior {
            return Ok(true);
        }
    }
    Ok(false)
}

fn transformed_rounded_shape(
    bounds: PaintRect,
    radius: u32,
    transform: crate::PaintTransform,
) -> Result<Option<TransformedRoundedShape>, CrossPlaneClipError> {
    let Some(bounds) = transform_paint_rect(bounds, transform)? else { return Ok(None) };
    let scale_x = u64::from(transform.m11.unsigned_abs());
    let scale_y = u64::from(transform.m22.unsigned_abs());
    if scale_x == 0 || scale_y == 0 {
        return Ok(None);
    }
    let radius_x = u64::from(radius)
        .checked_mul(scale_x)
        .ok_or_else(|| CrossPlaneClipError::overflow("cross-plane rounded radius overflowed"))?;
    let radius_y = u64::from(radius)
        .checked_mul(scale_y)
        .ok_or_else(|| CrossPlaneClipError::overflow("cross-plane rounded radius overflowed"))?;
    Ok(Some(TransformedRoundedShape { bounds, radius_x, radius_y }))
}

fn transform_paint_rect(
    bounds: PaintRect,
    transform: PaintTransform,
) -> Result<Option<PaintRect>, CrossPlaneClipError> {
    let right =
        i32::try_from(i64::from(bounds.x).checked_add(i64::from(bounds.width)).ok_or_else(
            || CrossPlaneClipError::overflow("cross-plane rounded bounds overflowed"),
        )?)
        .map_err(|_| CrossPlaneClipError::overflow("cross-plane rounded bounds overflowed"))?;
    let bottom =
        i32::try_from(i64::from(bounds.y).checked_add(i64::from(bounds.height)).ok_or_else(
            || CrossPlaneClipError::overflow("cross-plane rounded bounds overflowed"),
        )?)
        .map_err(|_| CrossPlaneClipError::overflow("cross-plane rounded bounds overflowed"))?;
    let mut corners = [
        transform.apply(PaintPoint::new(bounds.x, bounds.y)),
        transform.apply(PaintPoint::new(right, bounds.y)),
        transform.apply(PaintPoint::new(bounds.x, bottom)),
        transform.apply(PaintPoint::new(right, bottom)),
    ]
    .into_iter();
    let first = corners
        .next()
        .ok_or_else(|| CrossPlaneClipError::invalid("cross-plane rounded bounds are missing"))??;
    let mut min_x = i64::from(first.x);
    let mut min_y = i64::from(first.y);
    let mut max_x = min_x;
    let mut max_y = min_y;
    for corner in corners {
        let corner = corner?;
        min_x = min_x.min(i64::from(corner.x));
        min_y = min_y.min(i64::from(corner.y));
        max_x = max_x.max(i64::from(corner.x));
        max_y = max_y.max(i64::from(corner.y));
    }
    if max_x <= min_x || max_y <= min_y {
        return Ok(None);
    }
    paint_from_edges(min_x, min_y, max_x, max_y, "cross-plane rounded bounds").map(Some)
}

fn clip_chain_fingerprint(chain: &PaintClipChain) -> u64 {
    let mut hash = 14_695_981_039_346_656_037_u64;
    for clip in chain.clips().iter().copied() {
        hash ^= u64::from(clip.kind() as u8);
        hash = hash.wrapping_mul(1_099_511_628_211);
        if let Some(bounds) = clip.bounds() {
            fingerprint_rect(&mut hash, bounds);
        } else {
            hash = hash.wrapping_mul(1_099_511_628_211);
        }
        hash ^= u64::from(clip.shape().radius().unwrap_or(0));
        hash = hash.wrapping_mul(1_099_511_628_211);
        let transform = clip.transform();
        for value in
            [transform.m11, transform.m12, transform.m21, transform.m22, transform.tx, transform.ty]
        {
            hash ^= u64::from_ne_bytes(i64::from(value).to_ne_bytes());
            hash = hash.wrapping_mul(1_099_511_628_211);
        }
        hash ^= u64::try_from(clip.parent().unwrap_or(usize::MAX)).unwrap_or(u64::MAX);
        hash = hash.wrapping_mul(1_099_511_628_211);
        hash ^= u64::from(clip.space() as u8);
        hash = hash.wrapping_mul(1_099_511_628_211);
    }
    hash
}

fn validate_cross_plane_geometry(chain: &PaintClipChain) -> Result<(), CrossPlaneClipError> {
    for clip in chain.clips() {
        let transform = clip.transform();
        if transform.m12 != 0 || transform.m21 != 0 {
            return Err(CrossPlaneClipError::unsupported_transform(
                "cross-plane clips require translation or axis-aligned scale",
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
        CURRENT_CUSTOM_PAINT_REVISION, CellRole, CustomPaintCellFallback, CustomPaintFallback,
        CustomPaintGeometry, CustomPaintPayload, CustomPaintPayloadKind, CustomPaintRegistration,
        CustomPaintRegistry, CustomPaintSemanticRole, CustomPaintSemantics, LayoutScroll,
        LayoutSize, PaintClip, PaintClipChain, PaintClipShape, PaintColor, PaintNode,
        PaintResourceRef, PaintTransform, StackingMetadata, TextRun, TextRunBuffer, TextStyle,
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
    fn custom_damage_is_transformed_and_clipped_in_world_coordinates() {
        let mut registry = CustomPaintRegistry::new();
        let registration = CustomPaintRegistration::new(
            "damage",
            CURRENT_CUSTOM_PAINT_REVISION,
            CustomPaintPayloadKind::Solid,
            CustomPaintFallback::cell(CustomPaintCellFallback::solid(PaintColor::rgb(1, 2, 3))),
        )
        .expect("registration");
        registry.register(registration).expect("registration");
        let custom = registry
            .instantiate(
                "damage",
                CURRENT_CUSTOM_PAINT_REVISION,
                CustomPaintPayload::Solid { color: PaintColor::rgb(1, 2, 3) },
                CustomPaintGeometry::new(
                    rect(0, 0, 4, 2),
                    Some(rect(1, 0, 2, 2)),
                    rect(0, 0, 8, 4),
                ),
                CustomPaintSemantics::with_role(CustomPaintSemanticRole::Graphic, "damage")
                    .expect("semantics"),
            )
            .expect("custom node");
        let paint = PaintIR::from_nodes(vec![PaintNode::clip(
            rect(0, 0, 15, 10),
            vec![PaintNode::transform(
                rect(0, 0, 8, 4),
                PaintTransform::new(2, 0, 0, 2, 4, 3),
                vec![PaintNode::custom(custom)],
            )],
        )])
        .expect("paint");
        let snapshots = collect_custom_damage(&paint).expect("world damage");
        assert_eq!(
            snapshots[2],
            Some(CustomDamageSnapshot {
                bounds: Some(rect(4, 3, 8, 4)),
                effect_bounds: Some(rect(6, 3, 4, 4)),
                damage_bounds: Some(rect(4, 3, 11, 7)),
            })
        );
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
    fn rounded_entries_resolve_with_a_bounded_exact_mask() {
        let chain = PaintClipChain::from_clip(PaintClip::new(PaintClipShape::rounded_rect(
            rect(0, 0, 4, 4),
            2,
        )))
        .expect("rounded clip");
        let chain = CrossPlaneClipChain::from_paint_chain(chain).expect("rounded clip is admitted");
        let visibility = chain.resolve_with_mask(rect(0, 0, 4, 4)).expect("rounded visibility");
        assert_eq!(visibility.visible_bounds(), Some(rect(0, 0, 4, 4)));
        let mask = visibility.mask().expect("rounded clip allocates a mask");
        assert_eq!(mask.bounds(), rect(0, 0, 4, 4));
        assert!(!mask.contains(0, 0));
        assert!(mask.contains(1, 0));
        assert!(mask.contains(0, 1));
        assert!(mask.contains(1, 1));
    }

    #[test]
    fn rectangular_chains_keep_the_allocation_free_fast_path() {
        let chain = CrossPlaneClipChain::from_rect(rect(1, 1, 2, 2)).expect("rectangular clip");
        let resolved = chain.resolve_with_mask(rect(0, 0, 8, 8)).expect("visibility");

        assert!(resolved.visibility().is_rectangular());
        assert!(!resolved.requires_mask());
        assert!(resolved.mask().is_none());
        assert_eq!(resolved.visible_bounds(), Some(rect(1, 1, 2, 2)));
    }

    #[test]
    fn rounded_interior_uses_the_rectangular_fast_path_without_a_mask() {
        let chain = CrossPlaneClipChain::from_paint_chain(
            PaintClipChain::from_clip(PaintClip::rounded_rect(rect(0, 0, 8, 8), 2))
                .expect("rounded clip"),
        )
        .expect("cross-plane clip");
        let resolved = chain.resolve_with_mask(rect(2, 2, 4, 4)).expect("interior visibility");

        assert!(resolved.visibility().is_rectangular());
        assert!(!resolved.visibility().requires_mask());
        assert!(resolved.mask().is_none());
        assert_eq!(resolved.raster_bounds(), Some(rect(2, 2, 4, 4)));
        assert!(!resolved.is_empty());
    }

    #[test]
    fn nested_rectangle_and_rounded_clips_intersect_before_mask_allocation() {
        let chain = PaintClipChain::from_clips([
            PaintClip::rect(rect(0, 0, 3, 3)),
            PaintClip::rounded_rect(rect(0, 0, 4, 4), 2).with_parent(0),
        ])
        .expect("nested clips");
        let chain = CrossPlaneClipChain::from_paint_chain(chain).expect("cross-plane clips");
        let resolved = chain.resolve_with_mask(rect(0, 0, 8, 8)).expect("visibility");
        let mask = resolved.mask().expect("rounded mask");

        assert_eq!(resolved.visible_bounds(), Some(rect(0, 0, 3, 3)));
        assert_eq!(mask.bounds(), rect(0, 0, 3, 3));
        assert!(!mask.contains_at(0, 0));
        assert!(mask.contains_at(1, 0));
        assert!(mask.contains_at(0, 1));
        assert!(mask.contains_at(1, 1));
        assert!(mask.contains_at(2, 2));
        assert!(!mask.contains_at(0, 0));
    }

    #[test]
    fn rounded_mask_applies_to_an_absolute_raster_surface() {
        let chain = CrossPlaneClipChain::from_paint_chain(
            PaintClipChain::from_clip(PaintClip::rounded_rect(rect(2, 1, 4, 4), 2))
                .expect("rounded clip"),
        )
        .expect("cross-plane clip");
        let mask = chain.mask_for(rect(0, 0, 8, 8)).expect("mask").expect("rounded mask");
        assert!(!mask.is_empty());
        let resolved = chain.resolve_with_mask(rect(0, 0, 8, 8)).expect("visibility");
        assert!(!resolved.mask().expect("resolved mask").is_empty());
        assert!(!resolved.is_empty());
        assert!(resolved.raster_bounds().is_some());
        let mut surface = crate::RgbaSurface::from_cross_plane_clip_visibility(
            &resolved,
            crate::RgbaSurfaceLimits::default(),
        )
        .expect("surface")
        .expect("non-empty rounded surface");
        surface.fill([1, 2, 3, 255]);
        mask.apply_to(&mut surface).expect("mask applies");

        assert_eq!(surface.origin(), (2, 1));
        assert_eq!(surface.pixel(0, 0), Some([0, 0, 0, 0]));
        assert_eq!(surface.pixel(1, 0), Some([1, 2, 3, 255]));
    }

    #[test]
    fn rounded_mask_preserves_axis_aligned_transforms_without_approximating_shear() {
        let scaled = PaintClipChain::from_clip(
            PaintClip::rounded_rect(rect(1, 1, 4, 4), 2)
                .with_transform(PaintTransform::scale(2, 2)),
        )
        .expect("scaled rounded clip");
        let scaled = CrossPlaneClipChain::from_paint_chain(scaled).expect("cross-plane clip");
        let mask =
            scaled.mask_for(rect(0, 0, 12, 12)).expect("scaled mask").expect("scaled rounded mask");
        assert_eq!(mask.bounds(), rect(2, 2, 8, 8));
        assert!(!mask.contains_at(2, 2));
        assert!(mask.contains_at(4, 2));

        let shear = PaintClipChain::from_clip(
            PaintClip::rounded_rect(rect(0, 0, 4, 4), 1)
                .with_transform(PaintTransform::new(1, 1, 0, 1, 0, 0)),
        )
        .expect("sheared paint clip");
        let error = CrossPlaneClipChain::from_paint_chain(shear)
            .expect_err("shear cannot be represented by a rounded mask");
        assert_eq!(error.kind(), CrossPlaneClipErrorKind::UnsupportedTransform);
    }

    #[test]
    fn rounded_shape_changes_damage_even_when_outer_bounds_are_unchanged() {
        let first = CrossPlaneClipChain::from_paint_chain(
            PaintClipChain::from_clip(PaintClip::rounded_rect(rect(0, 0, 4, 4), 1))
                .expect("first clip"),
        )
        .expect("first cross-plane clip")
        .resolve(rect(0, 0, 4, 4))
        .expect("first visibility");
        let next = CrossPlaneClipChain::from_paint_chain(
            PaintClipChain::from_clip(PaintClip::rounded_rect(rect(0, 0, 4, 4), 2))
                .expect("next clip"),
        )
        .expect("next cross-plane clip")
        .resolve(rect(0, 0, 4, 4))
        .expect("next visibility");
        let damage = first.damage_to(next).expect("rounded shape damage");

        assert!(!damage.is_noop());
        assert!(damage.clears_stale_pixels());
        assert_eq!(damage.region_count(), 2);
        assert_eq!(damage.bounds(), Some(rect(0, 0, 4, 4)));
    }

    #[test]
    fn rounded_mask_skips_empty_output_and_rejects_oversized_allocation() {
        let clip = CrossPlaneClipChain::from_paint_chain(
            PaintClipChain::from_clip(PaintClip::rounded_rect(rect(0, 0, 4, 4), 2))
                .expect("rounded clip"),
        )
        .expect("cross-plane clip");
        assert!(clip.mask_for(rect(8, 8, 2, 2)).expect("disjoint mask").is_none());

        let partial = clip.resolve_with_mask(rect(0, 0, 1, 1)).expect("partial mask");
        assert!(partial.mask().expect("partial mask data").is_empty());
        assert!(partial.is_empty());
        assert_eq!(partial.raster_bounds(), None);
        assert!(partial.logical_visibility().is_empty());
        assert!(
            crate::RgbaSurface::from_cross_plane_clip_visibility(
                &partial,
                crate::RgbaSurfaceLimits::default(),
            )
            .expect("empty rounded surface")
            .is_none()
        );

        let oversized = CrossPlaneClipChain::from_paint_chain(
            PaintClipChain::from_clip(PaintClip::rounded_rect(
                PaintRect::new(0, 0, 32_768, 32_768),
                16_384,
            ))
            .expect("large rounded clip"),
        )
        .expect("large cross-plane clip")
        .mask_for(PaintRect::new(0, 0, 32_768, 32_768))
        .expect_err("mask pixels exceed the bounded allocation");
        assert_eq!(oversized.kind(), CrossPlaneClipErrorKind::LimitExceeded);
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
    fn damage_planner_keeps_unchanged_paint_empty() {
        let paint =
            PaintIR::from_nodes(vec![PaintNode::rect(rect(1, 2, 3, 4), PaintColor::rgb(1, 2, 3))])
                .expect("paint");
        let damage = plan_cross_plane_damage(Some(&paint), Some(&paint)).expect("damage");

        assert!(damage.is_noop());
        assert!(damage.regions().is_empty());
        assert!(!damage.resources_changed());
        assert!(damage.immutable_bitmap_unchanged());
    }

    #[test]
    fn damage_planner_treats_a_pure_move_as_placement_damage() {
        let previous = PaintIR::from_nodes(vec![PaintNode::image(
            PaintResourceRef::image(7, 1).expect("image resource"),
            rect(1, 2, 3, 4),
        )])
        .expect("previous paint");
        let current = PaintIR::from_nodes(vec![PaintNode::image(
            PaintResourceRef::image(7, 1).expect("image resource"),
            rect(8, 5, 3, 4),
        )])
        .expect("current paint");
        let damage = plan_cross_plane_damage(Some(&previous), Some(&current)).expect("damage");

        assert!(!damage.is_noop());
        assert!(damage.raster().is_noop());
        assert!(!damage.placement().is_noop());
        assert!(damage.immutable_bitmap_unchanged());
        assert!(!damage.bitmap_dirty());
        assert_eq!(damage.regions(), &[rect(1, 2, 3, 4), rect(8, 5, 3, 4)]);
    }

    #[test]
    fn damage_planner_does_not_mark_native_resources_as_bitmap_changes() {
        let native_previous = PaintResourceRef::native_text(12, 1).expect("native resource");
        let native_current = PaintResourceRef::native_text(12, 2).expect("native resource");
        let cell_previous = PaintResourceRef::cell_surface(13, 1).expect("cell resource");
        let cell_current = PaintResourceRef::cell_surface(13, 2).expect("cell resource");
        let previous = PaintIR::from_nodes(vec![
            PaintNode::native_text_anchor(native_previous, rect(0, 0, 3, 1)),
            PaintNode::cell_surface(cell_previous, rect(0, 1, 3, 1)),
        ])
        .expect("previous paint");
        let current = PaintIR::from_nodes(vec![
            PaintNode::native_text_anchor(native_current, rect(0, 0, 3, 1)),
            PaintNode::cell_surface(cell_current, rect(0, 1, 3, 1)),
        ])
        .expect("current paint");
        let damage = plan_cross_plane_damage(Some(&previous), Some(&current)).expect("damage");

        assert!(!damage.cell().is_noop());
        assert!(damage.raster().is_noop());
        assert!(!damage.resources_changed());
        assert!(!damage.bitmap_dirty());
    }

    #[test]
    fn damage_planner_keeps_stacking_only_changes_on_the_placement_plane() {
        let resource = PaintResourceRef::image(14, 1).expect("image resource");
        let previous = PaintIR::from_nodes(vec![
            PaintNode::image(resource, rect(2, 2, 4, 4))
                .with_stacking(StackingMetadata::new(1, 2, false)),
        ])
        .expect("previous paint");
        let current = PaintIR::from_nodes(vec![
            PaintNode::image(resource, rect(2, 2, 4, 4))
                .with_stacking(StackingMetadata::new(3, 7, false)),
        ])
        .expect("current paint");
        let damage = plan_cross_plane_damage(Some(&previous), Some(&current)).expect("damage");

        assert!(damage.raster().is_noop());
        assert!(!damage.placement().is_noop());
        assert!(damage.immutable_bitmap_unchanged());
        assert!(!damage.bitmap_dirty());
    }

    #[test]
    fn damage_planner_does_not_regenerate_bitmaps_when_source_order_reorders() {
        let resource = PaintResourceRef::image(15, 1).expect("image resource");
        let previous = PaintIR::from_nodes(vec![
            PaintNode::Image(crate::Image::new(resource, rect(0, 0, 2, 2)).with_opacity(u8::MAX)),
            PaintNode::Image(crate::Image::new(resource, rect(4, 0, 2, 2)).with_opacity(128)),
        ])
        .expect("previous paint");
        let current = PaintIR::from_nodes(vec![
            PaintNode::Image(crate::Image::new(resource, rect(4, 0, 2, 2)).with_opacity(128)),
            PaintNode::Image(crate::Image::new(resource, rect(0, 0, 2, 2)).with_opacity(u8::MAX)),
        ])
        .expect("current paint");
        let damage = plan_cross_plane_damage(Some(&previous), Some(&current)).expect("damage");

        assert!(damage.raster().is_noop());
        assert!(!damage.placement().is_noop());
        assert!(damage.immutable_bitmap_unchanged());
        assert!(!damage.bitmap_dirty());
    }

    #[test]
    fn damage_planner_includes_shadow_outset_and_old_cleanup() {
        let previous = PaintIR::from_nodes(vec![PaintNode::shadow(
            rect(4, 4, 2, 2),
            PaintPoint::new(1, -1),
            2,
            1,
            PaintColor::rgba(0, 0, 0, 180),
        )])
        .expect("previous paint");
        let current = PaintIR::from_nodes(vec![PaintNode::shadow(
            rect(4, 4, 2, 2),
            PaintPoint::new(2, -1),
            2,
            1,
            PaintColor::rgba(0, 0, 0, 180),
        )])
        .expect("current paint");
        let damage = plan_cross_plane_damage(Some(&previous), Some(&current)).expect("damage");

        assert_eq!(damage.effect_outset().previous(), Some(rect(2, 0, 8, 8)));
        assert_eq!(damage.effect_outset().current(), Some(rect(3, 0, 8, 8)));
        assert_eq!(damage.cleanup().previous(), Some(rect(2, 0, 8, 8)));
        assert!(damage.bitmap_dirty());
    }

    #[test]
    fn damage_planner_covers_clip_changes_and_removals() {
        let resource = PaintResourceRef::image(8, 1).expect("image resource");
        let previous_clip =
            PaintClipChain::from_clip(PaintClip::rect(rect(0, 0, 6, 6))).expect("previous clip");
        let current_clip =
            PaintClipChain::from_clip(PaintClip::rect(rect(2, 2, 3, 3))).expect("current clip");
        let previous = PaintIR::from_nodes(vec![PaintNode::clip_chain(
            previous_clip,
            vec![PaintNode::image(resource, rect(0, 0, 6, 6))],
        )])
        .expect("previous paint");
        let current = PaintIR::from_nodes(vec![PaintNode::clip_chain(
            current_clip,
            vec![PaintNode::image(resource, rect(0, 0, 6, 6))],
        )])
        .expect("current paint");
        let damage = plan_cross_plane_damage(Some(&previous), Some(&current)).expect("damage");

        assert!(!damage.effect_outset().is_noop());
        assert!(damage.cleanup().clears_stale_pixels());

        let removed = plan_cross_plane_damage(Some(&current), None).expect("removal damage");
        assert!(removed.cleanup().clears_stale_pixels());
        assert_eq!(removed.cleanup().previous(), Some(rect(0, 0, 6, 6)));
    }

    #[test]
    fn damage_planner_detects_clip_shape_changes_with_unchanged_outer_bounds() {
        let resource = PaintResourceRef::image(9, 1).expect("image resource");
        let first = PaintClipChain::from_clip(PaintClip::rounded_rect(rect(0, 0, 6, 6), 1))
            .expect("first clip");
        let second = PaintClipChain::from_clip(PaintClip::rounded_rect(rect(0, 0, 6, 6), 2))
            .expect("second clip");
        let previous = PaintIR::from_nodes(vec![PaintNode::clip_chain(
            first,
            vec![PaintNode::image(resource, rect(0, 0, 6, 6))],
        )])
        .expect("previous paint");
        let current = PaintIR::from_nodes(vec![PaintNode::clip_chain(
            second,
            vec![PaintNode::image(resource, rect(0, 0, 6, 6))],
        )])
        .expect("current paint");
        let damage = plan_cross_plane_damage(Some(&previous), Some(&current)).expect("damage");

        assert!(!damage.effect_outset().is_noop());
        assert!(damage.effect_outset().clears_stale_pixels());
        assert!(damage.raster().is_noop());
        assert!(damage.immutable_bitmap_unchanged());
    }

    #[test]
    fn damage_planner_reuses_raster_output_for_transform_translation() {
        let resource = PaintResourceRef::image(10, 1).expect("image resource");
        let previous = PaintIR::from_nodes(vec![PaintNode::transform(
            rect(0, 0, 4, 4),
            PaintTransform::translation(1, 1),
            vec![PaintNode::image(resource, rect(0, 0, 4, 4))],
        )])
        .expect("previous paint");
        let current = PaintIR::from_nodes(vec![PaintNode::transform(
            rect(4, 3, 4, 4),
            PaintTransform::translation(1, 1),
            vec![PaintNode::image(resource, rect(4, 3, 4, 4))],
        )])
        .expect("current paint");
        let damage = plan_cross_plane_damage(Some(&previous), Some(&current)).expect("damage");

        assert!(damage.raster().is_noop());
        assert!(!damage.placement().is_noop());
        assert!(!damage.effect_outset().is_noop());
    }

    #[test]
    fn damage_planner_treats_image_crop_changes_as_placement_updates() {
        let resource = PaintResourceRef::image(11, 1).expect("image resource");
        let previous = PaintIR::from_nodes(vec![PaintNode::Image(
            crate::Image::new(resource, rect(0, 0, 4, 4)).with_source(rect(0, 0, 2, 2)),
        )])
        .expect("previous paint");
        let current = PaintIR::from_nodes(vec![PaintNode::Image(
            crate::Image::new(resource, rect(0, 0, 4, 4)).with_source(rect(2, 2, 2, 2)),
        )])
        .expect("current paint");
        let damage = plan_cross_plane_damage(Some(&previous), Some(&current)).expect("damage");

        assert!(damage.raster().is_noop());
        assert!(!damage.placement().is_noop());
        assert!(damage.immutable_bitmap_unchanged());
    }

    #[test]
    fn damage_planner_only_uses_full_viewport_when_explicit() {
        let viewport = rect(0, 0, 12, 8);
        let paint =
            PaintIR::from_nodes(vec![PaintNode::rect(rect(2, 2, 1, 1), PaintColor::rgb(1, 2, 3))])
                .expect("paint");
        let localized =
            CrossPlaneDamagePlanner::new().plan(None, Some(&paint)).expect("localized damage");
        assert_eq!(localized.all().bounds(), Some(rect(2, 2, 1, 1)));
        assert!(!localized.is_full_viewport());

        let full = CrossPlaneDamagePlanner::new()
            .with_viewport(viewport)
            .expect("viewport")
            .invalidate_viewport()
            .expect("explicit invalidation")
            .plan(None, Some(&paint))
            .expect("full damage");
        assert!(full.is_full_viewport());
        assert_eq!(full.regions(), &[viewport]);
        assert_eq!(full.all().bounds(), Some(viewport));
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
                scroll_axes: crate::LayoutScrollAxes::default(),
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
