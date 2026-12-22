//! Validation of pixel geometry witnesses and projected placements.

use std::fmt;

use super::model::{
    PixelGeometry, PixelGeometryConfidence, PixelGeometryError, PixelGeometryErrorKind,
    PixelGeometryEvidence, PixelGeometryEvidenceSource, PixelGeometryGeneration,
    PixelGeometryWitness,
};
use crate::{LayoutResult, LayoutViewport, PixelDimensions};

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
        let expected_width = u64::from(viewport.columns)
            .checked_mul(u64::from(cell.dimensions.width()))
            .ok_or_else(|| {
                PixelGeometryError::overflow("pixel geometry viewport width overflowed")
            })?;
        let expected_height =
            u64::from(viewport.rows).checked_mul(u64::from(cell.dimensions.height())).ok_or_else(
                || PixelGeometryError::overflow("pixel geometry viewport height overflowed"),
            )?;
        if expected_width != u64::from(window.dimensions.width())
            || expected_height != u64::from(window.dimensions.height())
        {
            return Err(PixelGeometryError::invalid_witness(
                "pixel geometry window dimensions disagree with the cell viewport",
            ));
        }
        Ok(Self { viewport, generation, cell, window })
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

impl PixelGeometryError {
    pub(super) fn invalid_witness(message: impl Into<String>) -> Self {
        Self { kind: PixelGeometryErrorKind::InvalidWitness, message: message.into() }
    }

    /// Create an invalid-layout error.
    pub fn invalid(message: impl Into<String>) -> Self {
        Self { kind: PixelGeometryErrorKind::InvalidLayout, message: message.into() }
    }

    pub(super) fn overflow(message: impl Into<String>) -> Self {
        Self { kind: PixelGeometryErrorKind::ArithmeticOverflow, message: message.into() }
    }

    /// Create a limit-exceeded error.
    pub fn limit(message: impl Into<String>) -> Self {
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
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for PixelGeometryError {}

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
}
