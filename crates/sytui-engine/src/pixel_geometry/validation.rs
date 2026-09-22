use std::fmt;

use super::model::{
    MAX_NATIVE_TEXT_ALIGNMENT_EDGES, NATIVE_TEXT_ALIGNMENT_TOLERANCE_PIXELS, PixelAlignmentCapture,
    PixelAlignmentEvidence, PixelCaptureEdge, PixelCaptureProvenance, PixelDimensions,
    PixelEdgeBox, PixelEdgeSide, PixelEdgeTarget, PixelGeometry, PixelGeometryConfidence,
    PixelGeometryError, PixelGeometryErrorKind, PixelGeometryEvidence, PixelGeometryEvidenceSource,
    PixelGeometryGeneration, PixelGeometryIdentity, PixelGeometryWitness,
};
use crate::layout::{LayoutResult, LayoutViewport};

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

    pub(super) fn matches_current(
        &self,
        viewport: LayoutViewport,
        generation: &PixelGeometryGeneration,
    ) -> bool {
        self.viewport == viewport && &self.generation == generation
    }
}

impl PixelCaptureProvenance {
    const fn enables(self) -> bool {
        matches!(self, Self::ReferenceTerminal)
    }
}

impl PixelAlignmentCapture {
    /// Admit a reference-terminal capture with bounded measured edges.
    ///
    /// The caller must provide a capture identifier from the physical capture
    /// adapter. A missing identifier or empty capture cannot produce evidence.
    ///
    /// # Errors
    ///
    /// Returns [`PixelGeometryErrorKind::InvalidAlignment`] for an invalid
    /// capture identifier or edge set.
    pub fn from_reference(
        identity: PixelGeometryIdentity,
        capture_id: u64,
        edges: impl IntoIterator<Item = PixelCaptureEdge>,
    ) -> Result<Self, PixelGeometryError> {
        if capture_id == 0 {
            return Err(PixelGeometryError::alignment(
                "pixel alignment capture identifier must be non-zero",
            ));
        }
        let edges = collect_capture_edges(edges)?;
        Ok(Self {
            identity,
            capture_id,
            provenance: PixelCaptureProvenance::ReferenceTerminal,
            edges,
        })
    }

    /// Return the canonical geometry identity paired with this capture.
    #[must_use]
    pub const fn identity(&self) -> &PixelGeometryIdentity {
        &self.identity
    }

    /// Return the external capture identity.
    #[must_use]
    pub const fn capture_id(&self) -> u64 {
        self.capture_id
    }

    /// Return the capture provenance.
    #[must_use]
    pub const fn provenance(&self) -> PixelCaptureProvenance {
        self.provenance
    }

    /// Return measured capture edges in capture order.
    #[must_use]
    pub fn edges(&self) -> &[PixelCaptureEdge] {
        &self.edges
    }

    #[cfg(test)]
    pub(super) fn synthetic(
        identity: PixelGeometryIdentity,
        capture_id: u64,
        edges: impl IntoIterator<Item = PixelCaptureEdge>,
    ) -> Result<Self, PixelGeometryError> {
        if capture_id == 0 {
            return Err(PixelGeometryError::alignment(
                "pixel alignment capture identifier must be non-zero",
            ));
        }
        let edges = collect_capture_edges(edges)?;
        Ok(Self { identity, capture_id, provenance: PixelCaptureProvenance::Synthetic, edges })
    }
}

impl PixelAlignmentEvidence {
    /// Return the canonical geometry identity that was measured.
    #[must_use]
    pub const fn identity(&self) -> &PixelGeometryIdentity {
        &self.identity
    }

    /// Return the external capture identity.
    #[must_use]
    pub const fn capture_id(&self) -> u64 {
        self.capture_id
    }

    /// Return the capture provenance.
    #[must_use]
    pub const fn provenance(&self) -> PixelCaptureProvenance {
        self.provenance
    }

    /// Return the largest observed edge error in device pixels.
    #[must_use]
    pub const fn max_error_pixels(&self) -> u32 {
        self.max_error_pixels
    }

    /// Return the number of measured edges retained by this witness.
    #[must_use]
    pub const fn edge_count(&self) -> usize {
        self.edge_count
    }

    /// Return whether every measured edge satisfies the one-pixel tolerance.
    #[must_use]
    pub const fn within_tolerance(&self) -> bool {
        self.max_error_pixels <= NATIVE_TEXT_ALIGNMENT_TOLERANCE_PIXELS
    }

    /// Return whether this witness belongs to the current projected geometry.
    #[must_use]
    pub fn matches_geometry(&self, geometry: &PixelGeometry) -> bool {
        self.identity == geometry.identity()
    }
}

impl PixelGeometryError {
    pub(super) fn invalid_witness(message: impl Into<String>) -> Self {
        Self { kind: PixelGeometryErrorKind::InvalidWitness, message: message.into() }
    }

    pub(super) fn invalid(message: impl Into<String>) -> Self {
        Self { kind: PixelGeometryErrorKind::InvalidLayout, message: message.into() }
    }

    pub(super) fn overflow(message: impl Into<String>) -> Self {
        Self { kind: PixelGeometryErrorKind::ArithmeticOverflow, message: message.into() }
    }

    pub(super) fn limit(message: impl Into<String>) -> Self {
        Self { kind: PixelGeometryErrorKind::LimitExceeded, message: message.into() }
    }

    pub(super) fn alignment(message: impl Into<String>) -> Self {
        Self { kind: PixelGeometryErrorKind::InvalidAlignment, message: message.into() }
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

fn collect_capture_edges(
    edges: impl IntoIterator<Item = PixelCaptureEdge>,
) -> Result<Vec<PixelCaptureEdge>, PixelGeometryError> {
    let mut retained = Vec::new();
    for edge in edges {
        if retained.len() >= MAX_NATIVE_TEXT_ALIGNMENT_EDGES {
            return Err(PixelGeometryError::alignment(
                "pixel alignment edge measurements exceed the bounded limit",
            ));
        }
        retained.push(edge);
    }
    if retained.is_empty() {
        return Err(PixelGeometryError::alignment("pixel alignment requires measured edges"));
    }
    Ok(retained)
}

pub(super) fn viewport_is_valid(viewport: LayoutViewport) -> bool {
    viewport.columns > 0 && viewport.rows > 0
}

impl PixelGeometry {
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

    /// Admit a reference-terminal capture for this projected geometry.
    ///
    /// The identity is derived from the authoritative layout projection, so a
    /// capture cannot be paired with a different layout or geometry witness.
    ///
    /// # Errors
    ///
    /// Returns [`PixelGeometryErrorKind::InvalidAlignment`] when the capture
    /// identifier or edge set is invalid.
    pub fn reference_capture(
        &self,
        capture_id: u64,
        edges: impl IntoIterator<Item = PixelCaptureEdge>,
    ) -> Result<PixelAlignmentCapture, PixelGeometryError> {
        PixelAlignmentCapture::from_reference(self.identity(), capture_id, edges)
    }

    /// Measure native-text/background edges from a correlated capture.
    ///
    /// The resulting witness is tied to both the terminal generation and the
    /// source layout hash, so a resize or reflow cannot reuse it silently.
    ///
    /// # Errors
    ///
    /// Returns [`PixelGeometryErrorKind::InvalidAlignment`] when no edge is
    /// supplied or the bounded measurement budget is exceeded.
    pub fn measure_alignment(
        &self,
        capture: &PixelAlignmentCapture,
    ) -> Result<PixelAlignmentEvidence, PixelGeometryError> {
        if capture.identity != self.identity() {
            return Err(PixelGeometryError::alignment(
                "pixel alignment capture does not match current geometry",
            ));
        }
        let mut edge_count = 0_usize;
        let mut max_error_pixels = 0_u32;
        for edge in &capture.edges {
            edge_count = edge_count.checked_add(1).ok_or_else(|| {
                PixelGeometryError::alignment("pixel alignment edge count overflowed")
            })?;
            if edge_count > MAX_NATIVE_TEXT_ALIGNMENT_EDGES {
                return Err(PixelGeometryError::alignment(
                    "pixel alignment edge measurements exceed the bounded limit",
                ));
            }
            let expected = self.capture_edge_coordinate(edge.target)?;
            let difference = i64::from(expected) - i64::from(edge.measured);
            let error = u32::try_from(difference.unsigned_abs()).unwrap_or(u32::MAX);
            max_error_pixels = max_error_pixels.max(error);
        }
        if edge_count == 0 {
            return Err(PixelGeometryError::alignment("pixel alignment requires measured edges"));
        }
        Ok(PixelAlignmentEvidence {
            identity: self.identity(),
            capture_id: capture.capture_id,
            provenance: capture.provenance,
            max_error_pixels,
            edge_count,
        })
    }

    /// Require measured native-text/background alignment before composition.
    ///
    /// # Errors
    ///
    /// Returns [`PixelGeometryErrorKind::InvalidAlignment`] when the witness
    /// is stale or an edge is outside the one-device-pixel tolerance.
    pub fn require_alignment(
        &self,
        alignment: &PixelAlignmentEvidence,
    ) -> Result<(), PixelGeometryError> {
        if alignment.matches_geometry(self)
            && alignment.within_tolerance()
            && alignment.provenance.enables()
        {
            Ok(())
        } else {
            Err(PixelGeometryError::alignment(
                "pixel alignment is stale or outside the one-device-pixel tolerance",
            ))
        }
    }

    fn capture_edge_coordinate(&self, target: PixelEdgeTarget) -> Result<i32, PixelGeometryError> {
        let (rect, side) = match target {
            PixelEdgeTarget::Viewport { side } => (self.bounds.device, side),
            PixelEdgeTarget::Placement { source_order, box_kind, side } => {
                let placement = self.placements.get(source_order).ok_or_else(|| {
                    PixelGeometryError::alignment(
                        "pixel alignment capture references an unknown placement",
                    )
                })?;
                let bounds = match box_kind {
                    PixelEdgeBox::Viewport => {
                        return Err(PixelGeometryError::alignment(
                            "pixel alignment placement cannot use viewport box kind",
                        ));
                    }
                    PixelEdgeBox::Border => placement.rect.device,
                    PixelEdgeBox::Content => placement.content_rect.device,
                    PixelEdgeBox::Clipped => {
                        placement
                            .clipped_rect
                            .ok_or_else(|| {
                                PixelGeometryError::alignment(
                                    "pixel alignment capture references a hidden placement",
                                )
                            })?
                            .device
                    }
                };
                (bounds, side)
            }
        };
        match side {
            PixelEdgeSide::Left => Ok(rect.x),
            PixelEdgeSide::Top => Ok(rect.y),
            PixelEdgeSide::Right => rect
                .x
                .checked_add(i32::try_from(rect.width).map_err(|_| {
                    PixelGeometryError::alignment("pixel alignment edge exceeds device bounds")
                })?)
                .ok_or_else(|| {
                    PixelGeometryError::alignment("pixel alignment edge exceeds device bounds")
                }),
            PixelEdgeSide::Bottom => rect
                .y
                .checked_add(i32::try_from(rect.height).map_err(|_| {
                    PixelGeometryError::alignment("pixel alignment edge exceeds device bounds")
                })?)
                .ok_or_else(|| {
                    PixelGeometryError::alignment("pixel alignment edge exceeds device bounds")
                }),
        }
    }
}
