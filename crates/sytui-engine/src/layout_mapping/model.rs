use crate::layout::{LayoutAxis, LayoutLimits, LayoutSize, LayoutViewport};

/// The reserved identity used when several retained roots share one viewport.
pub(crate) const SYNTHETIC_LAYOUT_ROOT_ID: u64 = u64::MAX;

/// Classification for retained style mapping failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum LayoutMappingErrorKind {
    /// A style key or value is not part of the closed layout contract.
    InvalidInput,
    /// A mapped value exceeds the adapter's injected bounds.
    LimitExceeded,
    /// A retained node required by the root tree is absent.
    MissingNode,
}

/// Error returned while lowering retained values into layout input.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct LayoutMappingError {
    pub(super) kind: LayoutMappingErrorKind,
    pub(super) message: String,
}

impl LayoutMappingError {
    pub(super) fn invalid(message: impl Into<String>) -> Self {
        Self { kind: LayoutMappingErrorKind::InvalidInput, message: message.into() }
    }

    pub(super) fn limit(message: impl Into<String>) -> Self {
        Self { kind: LayoutMappingErrorKind::LimitExceeded, message: message.into() }
    }

    pub(super) fn missing(message: impl Into<String>) -> Self {
        Self { kind: LayoutMappingErrorKind::MissingNode, message: message.into() }
    }
}

impl std::fmt::Display for LayoutMappingError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for LayoutMappingError {}

/// Bounded retained-style lowering with the same limits as the layout adapter.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct LayoutMapper {
    pub(super) limits: LayoutLimits,
    pub(super) pixel_metrics: Option<crate::PixelDimensions>,
}

#[derive(Clone, Copy)]
pub(super) struct MeasuredIntrinsic {
    pub(super) size: LayoutSize,
    pub(super) baseline: Option<u32>,
}

#[derive(Clone, Copy, Debug)]
pub(super) struct MappingContext {
    pub(super) depth: usize,
    pub(super) parent_axis: LayoutAxis,
    pub(super) containing: Option<LayoutSize>,
    pub(super) container: Option<LayoutSize>,
    pub(super) viewport: LayoutViewport,
}

impl LayoutMapper {
    pub(crate) const fn new(limits: LayoutLimits) -> Self {
        Self { limits, pixel_metrics: None }
    }

    /// Resolve pixel-derived lengths against the measured cell geometry; without
    /// it the 8x16 fallback applies.
    #[must_use]
    #[expect(
        dead_code,
        reason = "wired by the native session when it carries measured cell geometry"
    )]
    pub(crate) const fn with_pixel_metrics(
        mut self,
        pixel_metrics: Option<crate::PixelDimensions>,
    ) -> Self {
        self.pixel_metrics = pixel_metrics;
        self
    }
}
