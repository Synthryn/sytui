//! Checked projection of cell layout geometry into terminal pixels.
//!
//! Layout remains the source of truth. This module only projects its already
//! quantized cell edges through a current, observed terminal witness; it does
//! not solve layout or compose a frame.

use std::fmt;

use sytui_protocol::ClipRect;

use crate::cross_plane_clip::CrossPlaneLogicalVisibility;
use crate::layout::{LayoutPlacement, LayoutRect, LayoutResult, LayoutViewport};

/// The largest placement list accepted by one pixel projection.
pub const MAX_PIXEL_GEOMETRY_PLACEMENTS: usize = crate::MAX_LAYOUT_NODES;

/// A generation identity attached to one terminal geometry observation.
///
/// The terminal probe rotates the session and route generation on reconnect;
/// the explicit resize generation also lets a host reject a same-sized report
/// captured before the latest resize.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PixelGeometryGeneration {
    session: u64,
    route: String,
    resize: u64,
}

impl PixelGeometryGeneration {
    /// Maximum route-generation bytes accepted by the witness.
    pub const MAX_ROUTE_BYTES: usize = 64;

    /// Construct a bounded generation identity.
    ///
    /// # Errors
    ///
    /// Returns [`PixelGeometryErrorKind::InvalidWitness`] when `route` is
    /// empty or exceeds the generation bound.
    pub fn new(
        session: u64,
        route: impl Into<String>,
        resize: u64,
    ) -> Result<Self, PixelGeometryError> {
        let route = route.into();
        if route.is_empty()
            || route.len() > Self::MAX_ROUTE_BYTES
            || route.bytes().any(|byte| byte.is_ascii_control())
        {
            return Err(PixelGeometryError::invalid_witness(
                "pixel geometry route generation is empty or too long",
            ));
        }
        Ok(Self { session, route, resize })
    }

    /// Return the session generation.
    #[must_use]
    pub const fn session(&self) -> u64 {
        self.session
    }

    /// Return the route generation.
    #[must_use]
    pub fn route(&self) -> &str {
        &self.route
    }

    /// Return the resize generation.
    #[must_use]
    pub const fn resize(&self) -> u64 {
        self.resize
    }
}

/// A checked pair of device-pixel dimensions.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PixelDimensions {
    width: u32,
    height: u32,
}

impl PixelDimensions {
    /// Construct positive dimensions from a terminal observation.
    ///
    /// # Errors
    ///
    /// Returns [`PixelGeometryErrorKind::InvalidWitness`] for a zero
    /// dimension.
    pub fn try_new(width: u32, height: u32) -> Result<Self, PixelGeometryError> {
        if width == 0 || height == 0 {
            return Err(PixelGeometryError::invalid_witness(
                "pixel geometry dimensions must be positive",
            ));
        }
        Ok(Self { width, height })
    }

    /// Return the width in pixels.
    #[must_use]
    pub const fn width(self) -> u32 {
        self.width
    }

    /// Return the height in pixels.
    #[must_use]
    pub const fn height(self) -> u32 {
        self.height
    }
}

/// Confidence attached to one terminal geometry evidence record.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PixelGeometryConfidence {
    /// No trustworthy geometry evidence exists.
    Unknown,
    /// Dimensions were only declared by configuration.
    Declared,
    /// Dimensions were observed from the current terminal.
    Observed,
    /// Evidence was malformed or contradictory.
    Contradictory,
}

/// Provenance attached to one terminal geometry evidence record.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PixelGeometryEvidenceSource {
    /// A bounded terminal probe reply.
    ProbeReply,
    /// A direct live terminal behavior observation.
    LiveBehavior,
    /// A generic trusted observation supplied by the terminal adapter.
    Observation,
    /// Configuration or terminal-name declaration, which cannot enable output.
    Configuration,
    /// No trustworthy source.
    Unknown,
}

/// One generation-scoped geometry evidence record.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PixelGeometryEvidence {
    dimensions: PixelDimensions,
    confidence: PixelGeometryConfidence,
    source: PixelGeometryEvidenceSource,
    generation: PixelGeometryGeneration,
}

impl PixelGeometryEvidence {
    /// Construct an evidence record after validating its dimensions.
    #[must_use]
    pub const fn new(
        dimensions: PixelDimensions,
        confidence: PixelGeometryConfidence,
        source: PixelGeometryEvidenceSource,
        generation: PixelGeometryGeneration,
    ) -> Self {
        Self { dimensions, confidence, source, generation }
    }

    /// Construct observed evidence for the supplied generation.
    #[must_use]
    pub fn observed(dimensions: PixelDimensions, generation: PixelGeometryGeneration) -> Self {
        Self::new(
            dimensions,
            PixelGeometryConfidence::Observed,
            PixelGeometryEvidenceSource::ProbeReply,
            generation,
        )
    }

    /// Return the checked dimensions.
    #[must_use]
    pub const fn dimensions(&self) -> PixelDimensions {
        self.dimensions
    }

    /// Return the evidence confidence.
    #[must_use]
    pub const fn confidence(&self) -> PixelGeometryConfidence {
        self.confidence
    }

    /// Return the evidence provenance.
    #[must_use]
    pub const fn source(&self) -> PixelGeometryEvidenceSource {
        self.source
    }

    /// Return the owning terminal generation.
    #[must_use]
    pub fn generation(&self) -> &PixelGeometryGeneration {
        &self.generation
    }
}

/// A complete, observed, generation-scoped terminal geometry witness.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PixelGeometryWitness {
    viewport: LayoutViewport,
    generation: PixelGeometryGeneration,
    cell: PixelGeometryEvidence,
    window: PixelGeometryEvidence,
}

impl PixelGeometryWitness {
    /// Construct a witness from independently captured cell and window
    /// evidence.
    ///
    /// Both records must be observed, belong to the same generation, and
    /// agree exactly with `viewport`. This is the adapter boundary for the
    /// terminal capability pipeline; declarations cannot enable projection.
    ///
    /// # Errors
    ///
    /// Returns [`PixelGeometryErrorKind::InvalidWitness`] when either record
    /// is declaration-only, contradictory, mixed-generation, or inconsistent
    /// with the current cell viewport.
    pub fn try_new(
        viewport: LayoutViewport,
        generation: PixelGeometryGeneration,
        cell: PixelGeometryEvidence,
        window: PixelGeometryEvidence,
    ) -> Result<Self, PixelGeometryError> {
        if !viewport_is_valid(viewport) {
            return Err(PixelGeometryError::invalid_witness(
                "pixel geometry witness requires a positive viewport",
            ));
        }
        if cell.confidence != PixelGeometryConfidence::Observed
            || window.confidence != PixelGeometryConfidence::Observed
        {
            return Err(PixelGeometryError::invalid_witness(
                "pixel geometry witness requires observed cell and window evidence",
            ));
        }
        if !matches!(
            cell.source,
            PixelGeometryEvidenceSource::ProbeReply
                | PixelGeometryEvidenceSource::LiveBehavior
                | PixelGeometryEvidenceSource::Observation
        ) || !matches!(
            window.source,
            PixelGeometryEvidenceSource::ProbeReply
                | PixelGeometryEvidenceSource::LiveBehavior
                | PixelGeometryEvidenceSource::Observation
        ) {
            return Err(PixelGeometryError::invalid_witness(
                "pixel geometry witness requires observed terminal evidence",
            ));
        }
        if cell.generation != generation || window.generation != generation {
            return Err(PixelGeometryError::invalid_witness(
                "pixel geometry evidence belongs to another generation",
            ));
        }
        let expected_width =
            u64::from(viewport.columns).checked_mul(u64::from(cell.dimensions.width)).ok_or_else(
                || PixelGeometryError::overflow("pixel geometry viewport width overflowed"),
            )?;
        let expected_height =
            u64::from(viewport.rows).checked_mul(u64::from(cell.dimensions.height)).ok_or_else(
                || PixelGeometryError::overflow("pixel geometry viewport height overflowed"),
            )?;
        if expected_width != u64::from(window.dimensions.width)
            || expected_height != u64::from(window.dimensions.height)
        {
            return Err(PixelGeometryError::invalid_witness(
                "pixel geometry window dimensions disagree with the cell viewport",
            ));
        }
        Ok(Self { viewport, generation, cell, window })
    }

    /// Return the witness viewport.
    #[must_use]
    pub const fn viewport(&self) -> LayoutViewport {
        self.viewport
    }

    /// Return the witness generation.
    #[must_use]
    pub fn generation(&self) -> &PixelGeometryGeneration {
        &self.generation
    }

    /// Return the observed cell dimensions.
    #[must_use]
    pub const fn cell_dimensions(&self) -> PixelDimensions {
        self.cell.dimensions
    }

    /// Return the observed window dimensions.
    #[must_use]
    pub const fn window_pixels(&self) -> PixelDimensions {
        self.window.dimensions
    }

    fn matches_current(
        &self,
        viewport: LayoutViewport,
        generation: &PixelGeometryGeneration,
    ) -> bool {
        self.viewport == viewport && &self.generation == generation
    }
}

/// A device-pixel rectangle. Coordinates may be negative when a cell layout
/// placement is translated by scrolling before its clipped rectangle is
/// applied.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PixelRect {
    /// Horizontal origin in device pixels.
    x: i32,
    /// Vertical origin in device pixels.
    y: i32,
    /// Width in device pixels.
    width: u32,
    /// Height in device pixels.
    height: u32,
}

impl PixelRect {
    /// Return the horizontal origin in device pixels.
    #[must_use]
    pub const fn x(self) -> i32 {
        self.x
    }

    /// Return the vertical origin in device pixels.
    #[must_use]
    pub const fn y(self) -> i32 {
        self.y
    }

    /// Return the width in device pixels.
    #[must_use]
    pub const fn width(self) -> u32 {
        self.width
    }

    /// Return the height in device pixels.
    #[must_use]
    pub const fn height(self) -> u32 {
        self.height
    }
}

/// The same box represented in authoritative logical cells and device pixels.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PixelBounds {
    /// The layout box supplied by the native cell solver.
    logical: LayoutRect,
    /// The checked projection of the logical box into device pixels.
    device: PixelRect,
}

impl PixelBounds {
    /// Return the authoritative logical layout box.
    #[must_use]
    pub const fn logical(self) -> LayoutRect {
        self.logical
    }

    /// Return the checked device-pixel box.
    #[must_use]
    pub const fn device(self) -> PixelRect {
        self.device
    }
}

/// A generation-checked device projection of one logical cross-plane clip.
///
/// Logical visibility is retained separately from device pixels. The
/// projection is valid only for the layout placement and observed terminal
/// generation recorded here.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PixelClipVisibility {
    placement_id: u64,
    placement_generation: u64,
    placement_source_order: usize,
    layout_geometry_hash: u64,
    generation: PixelGeometryGeneration,
    logical: CrossPlaneLogicalVisibility,
    visible: Option<PixelBounds>,
}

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

/// One layout placement with both logical and device geometry.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PixelPlacement {
    /// Stable placement identity.
    id: u64,
    /// Generation paired with the placement identity.
    generation: u64,
    /// Owning placement identity, when present.
    owner_id: Option<u64>,
    /// Border-box geometry.
    rect: PixelBounds,
    /// Content-box geometry.
    content_rect: PixelBounds,
    /// Visible clipped geometry, when the placement intersects the viewport.
    clipped_rect: Option<PixelBounds>,
    /// Full scrollable content extent in cells.
    scroll_extent: crate::LayoutSize,
    /// Effective scroll offset in cells.
    scroll_offset: crate::LayoutScroll,
    /// Whether the placement contains at least one visible cell.
    visible: bool,
    /// Whether this placement came from the explicit overlay list.
    is_overlay: bool,
    /// Overlay paint ordering value.
    z_index: i32,
    /// Stable traversal order.
    source_order: usize,
}

impl PixelPlacement {
    /// Return the stable placement identity.
    #[must_use]
    pub const fn id(&self) -> u64 {
        self.id
    }

    /// Return the placement generation.
    #[must_use]
    pub const fn generation(&self) -> u64 {
        self.generation
    }

    /// Return the owning placement identity.
    #[must_use]
    pub const fn owner_id(&self) -> Option<u64> {
        self.owner_id
    }

    /// Return border-box geometry.
    #[must_use]
    pub const fn rect(&self) -> PixelBounds {
        self.rect
    }

    /// Return content-box geometry.
    #[must_use]
    pub const fn content_rect(&self) -> PixelBounds {
        self.content_rect
    }

    /// Return visible clipped geometry, if any.
    #[must_use]
    pub const fn clipped_rect(&self) -> Option<PixelBounds> {
        self.clipped_rect
    }

    /// Return the full scrollable content extent in cells.
    #[must_use]
    pub const fn scroll_extent(&self) -> crate::LayoutSize {
        self.scroll_extent
    }

    /// Return the effective scroll offset in cells.
    #[must_use]
    pub const fn scroll_offset(&self) -> crate::LayoutScroll {
        self.scroll_offset
    }

    /// Return whether the placement is visible.
    #[must_use]
    pub const fn visible(&self) -> bool {
        self.visible
    }

    /// Return whether this placement came from the explicit overlay list.
    #[must_use]
    pub const fn is_overlay(&self) -> bool {
        self.is_overlay
    }

    /// Return the overlay z-index.
    #[must_use]
    pub const fn z_index(&self) -> i32 {
        self.z_index
    }

    /// Return the stable source order.
    #[must_use]
    pub const fn source_order(&self) -> usize {
        self.source_order
    }
}

/// One complete pixel projection for an admitted cell layout.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PixelGeometry {
    /// Viewport represented by the layout solve.
    viewport: LayoutViewport,
    /// Logical viewport and its device-pixel bounds.
    bounds: PixelBounds,
    /// Current observed terminal geometry witness.
    witness: PixelGeometryWitness,
    /// Geometry hash of the source layout solve.
    source_geometry_hash: u64,
    /// Placements in the same preorder/source order as the layout result.
    placements: Vec<PixelPlacement>,
}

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

    /// Return the source layout viewport.
    #[must_use]
    pub const fn viewport(&self) -> LayoutViewport {
        self.viewport
    }

    /// Return the logical and device bounds of the source viewport.
    #[must_use]
    pub const fn bounds(&self) -> PixelBounds {
        self.bounds
    }

    /// Return the device-pixel bounds of the current viewport.
    #[must_use]
    pub const fn device_bounds(&self) -> PixelRect {
        self.bounds.device
    }

    /// Return the generation-scoped observed geometry witness.
    #[must_use]
    pub const fn witness(&self) -> &PixelGeometryWitness {
        &self.witness
    }

    /// Return the source layout geometry hash.
    #[must_use]
    pub const fn source_geometry_hash(&self) -> u64 {
        self.source_geometry_hash
    }

    /// Return projected placements in source order.
    #[must_use]
    pub fn placements(&self) -> &[PixelPlacement] {
        &self.placements
    }

    /// Return whether this projection still belongs to `layout`.
    #[must_use]
    pub fn matches_layout(&self, layout: &LayoutResult) -> bool {
        self.viewport == layout.viewport && self.source_geometry_hash == layout.geometry_hash()
    }

    /// Require this projection to belong to `layout` before composition.
    ///
    /// # Errors
    ///
    /// Returns [`PixelGeometryErrorKind::InvalidLayout`] when a different
    /// layout result, including an older result with the same viewport, is
    /// supplied at the composition boundary.
    pub fn require_layout(&self, layout: &LayoutResult) -> Result<(), PixelGeometryError> {
        if self.matches_layout(layout) {
            Ok(())
        } else {
            Err(PixelGeometryError::invalid(
                "pixel geometry does not match the current layout result",
            ))
        }
    }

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
            .require_binding(layout, placement)
            .map_err(|error| PixelGeometryError::invalid(error.message()))?;
        if self.witness.generation() != current_generation {
            return Err(PixelGeometryError::invalid_witness(
                "cross-plane visibility uses a stale terminal geometry witness",
            ));
        }
        let Some(layout_placement) = layout.placements.iter().find(|candidate| {
            candidate.id == placement.id
                && candidate.generation == placement.generation
                && candidate.source_order == placement.source_order
        }) else {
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
        let Some(projected_placement) = self.placements.iter().find(|candidate| {
            candidate.id == placement.id
                && candidate.generation == placement.generation
                && candidate.source_order == placement.source_order
        }) else {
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

/// Classification for projection failures that cannot safely produce output.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PixelGeometryErrorKind {
    /// The terminal evidence is missing, declaration-only, mixed, or stale.
    InvalidWitness,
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
    fn invalid_witness(message: impl Into<String>) -> Self {
        Self { kind: PixelGeometryErrorKind::InvalidWitness, message: message.into() }
    }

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
    let placements = layout
        .placements
        .iter()
        .map(|placement| project_placement(placement, witness))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Some(PixelGeometry {
        viewport: layout.viewport,
        bounds,
        witness: witness.clone(),
        source_geometry_hash: layout.geometry_hash(),
        placements,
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
    witness: &PixelGeometryWitness,
) -> Result<PixelBounds, PixelGeometryError> {
    Ok(PixelBounds { logical, device: project_rect(logical, witness)? })
}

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
    let x = snap_edge(i64::from(logical.x), witness.cell.dimensions.width, "horizontal origin")?;
    let y = snap_edge(i64::from(logical.y), witness.cell.dimensions.height, "vertical origin")?;
    let right = snap_edge(right, witness.cell.dimensions.width, "horizontal edge")?;
    let bottom = snap_edge(bottom, witness.cell.dimensions.height, "vertical edge")?;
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
        root.children = children;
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
            PixelGeometryErrorKind::InvalidWitness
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
        assert_eq!(pixels.placements()[2].rect().logical().x, 2);
        assert_eq!(pixels.placements()[2].rect().device().x(), 16);
        assert_eq!(pixels.placements()[2].rect().device().width(), 24);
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
        let viewport = LayoutViewport { columns: 5, rows: 2 };
        let result = solve(viewport, vec![parent]);
        let generation = generation(4, "pty-1", 0);
        let observed = witness(viewport, 7, 13, &generation);
        let pixels = map_layout_to_pixels(&result, Some(&observed), &generation)
            .expect("nested projection should succeed")
            .expect("nested witness should enable projection");
        let parent = pixels.placements().iter().find(|placement| placement.id() == 2);
        let child = pixels.placements().iter().find(|placement| placement.id() == 3);
        assert_eq!(parent.map(|placement| placement.rect().device().width()), Some(14));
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
                vec![placement(
                    columns.into(),
                    LayoutRect { x: 0, y: 0, width: columns, height: 1 },
                )],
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
        let old =
            layout(viewport, vec![placement(1, LayoutRect { x: 0, y: 0, width: 1, height: 1 })]);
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

    #[test]
    fn cross_plane_visibility_projects_one_logical_clip_with_identity() {
        let viewport = LayoutViewport { columns: 5, rows: 3 };
        let generation = generation(4, "pty-1", 0);
        let target = placement(1, LayoutRect { x: 1, y: 1, width: 3, height: 1 });
        let result = layout(viewport, vec![target]);
        let observed = witness(viewport, 8, 16, &generation);
        let pixels = map_layout_to_pixels(&result, Some(&observed), &generation)
            .expect("projection should succeed")
            .expect("witness should enable projection");
        let chain = crate::CrossPlaneClipChain::from_rect(crate::PaintRect::new(2, 1, 1, 1))
            .expect("rectangular clip");
        let visibility = chain
            .resolve_placement(&result, &target)
            .expect("bound logical visibility should resolve");
        let projected = pixels
            .project_cross_plane_visibility(&result, &target, visibility, &generation)
            .expect("current identity should project");
        assert_eq!(projected.placement_id(), target.id);
        assert_eq!(projected.placement_generation(), target.generation);
        assert_eq!(
            projected.logical().visible_bounds(),
            Some(LayoutRect { x: 2, y: 1, width: 1, height: 1 })
        );
        assert_eq!(
            projected.device_bounds().map(|rect| (rect.x(), rect.y(), rect.width(), rect.height())),
            Some((16, 16, 8, 16))
        );
        let surface = crate::RgbaSurface::from_pixel_clip_visibility(
            &projected,
            crate::RgbaSurfaceLimits::default(),
        )
        .expect("visible device allocation")
        .expect("visible device bounds");
        assert_eq!((surface.width(), surface.height()), (8, 16));
        projected
            .require_current(&result, &target, &generation)
            .expect("retained projection remains current");
    }

    #[test]
    fn cross_plane_visibility_rejects_stale_witness_and_wrong_placement() {
        let viewport = LayoutViewport { columns: 5, rows: 3 };
        let initial_generation = generation(4, "pty-1", 0);
        let target = placement(1, LayoutRect { x: 1, y: 1, width: 3, height: 1 });
        let result = layout(viewport, vec![target]);
        let observed = witness(viewport, 8, 16, &initial_generation);
        let pixels = map_layout_to_pixels(&result, Some(&observed), &initial_generation)
            .expect("projection should succeed")
            .expect("witness should enable projection");
        let chain = crate::CrossPlaneClipChain::from_rect(crate::PaintRect::new(2, 1, 1, 1))
            .expect("rectangular clip");
        let visibility = chain.resolve_placement(&result, &target).expect("visibility");
        let stale = generation(4, "pty-1", 1);
        assert_eq!(
            pixels
                .project_cross_plane_visibility(&result, &target, visibility, &stale)
                .expect_err("stale witness must fail")
                .kind(),
            PixelGeometryErrorKind::InvalidWitness
        );
        let wrong = placement(2, target.rect);
        assert_eq!(
            pixels
                .project_cross_plane_visibility(&result, &wrong, visibility, &initial_generation)
                .expect_err("wrong placement must fail")
                .kind(),
            PixelGeometryErrorKind::InvalidLayout
        );
    }
}
