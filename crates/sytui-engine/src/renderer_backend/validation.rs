//! Validation and protocol-owned encoding for renderer plans.

use std::fmt;

use super::{
    MAX_RENDERER_FALLBACKS, MAX_RENDERER_NODE_RESULTS, MAX_RENDERER_PLACEMENT_COMMANDS,
    MAX_RENDERER_RESOURCE_REQUESTS, RendererBackendKind, RendererBackendPlan,
    RendererResourceClass,
};
use crate::{
    GraphicsBudget, GraphicsBudgetError, GraphicsFramePlanError, GraphicsFramePlanErrorKind,
    PaintNodeKind,
};

const RENDERER_ENCODED_FRAME_OVERHEAD: usize = 256;
const RENDERER_ENCODED_NODE_OVERHEAD: usize = 64;
const RENDERER_ENCODED_RESOURCE_OVERHEAD: usize = 128;
const RENDERER_ENCODED_PLACEMENT_OVERHEAD: usize = 128;

impl RendererBackendPlan {
    /// Validate the plan without mutating its source scene.
    ///
    /// # Errors
    ///
    /// Returns an error when collection bounds or immutable identities are
    /// inconsistent.
    pub fn validate(&self) -> Result<(), RendererBackendError> {
        self.budget.validate().map_err(RendererBackendError::budget)?;
        self.cell.validate()?;
        if self.selected_backend().requires_capability() && self.geometry.is_none() {
            return Err(RendererBackendError::stale(
                "optional renderer plan is missing its geometry identity",
            ));
        }
        if let Some(error) = &self.cell_only_fallback {
            if error.kind() != GraphicsFramePlanErrorKind::LimitExceeded
                || self.selected_backend() != RendererBackendKind::Cell
                || self.placement_commands.iter().any(|command| command.is_place())
                || self
                    .resource_requests
                    .iter()
                    .any(|request| request.class() == RendererResourceClass::Graphics)
            {
                return Err(RendererBackendError::invalid(
                    "cell-only renderer fallback contains graphics output",
                ));
            }
        }
        if self.resource_requests.len() > MAX_RENDERER_RESOURCE_REQUESTS
            || self.placement_commands.len() > MAX_RENDERER_PLACEMENT_COMMANDS
            || self.node_results.len() > MAX_RENDERER_NODE_RESULTS
            || self.fallbacks.len() > MAX_RENDERER_FALLBACKS
        {
            return Err(RendererBackendError::limit(
                "renderer backend plan exceeds a bounded collection limit",
            ));
        }
        for (index, request) in self.resource_requests.iter().enumerate() {
            if self.resource_requests[..index].iter().any(|current| current == request) {
                return Err(RendererBackendError::invalid(
                    "renderer resource requests must be unique",
                ));
            }
        }
        for (index, node) in self.node_results.iter().enumerate() {
            if self.node_results[..index]
                .iter()
                .any(|current| current.source_order == node.source_order)
            {
                return Err(RendererBackendError::invalid(
                    "renderer node source orders must be unique",
                ));
            }
        }
        for command in &self.placement_commands {
            if command.id() == 0 {
                return Err(RendererBackendError::invalid(
                    "renderer placement ids must be non-zero",
                ));
            }
            if command.is_place()
                && !self.resource_requests.iter().any(|request| {
                    request.resource() == command.resource()
                        && request.class() == RendererResourceClass::Graphics
                })
            {
                return Err(RendererBackendError::stale(
                    "renderer placement has no graphics resource request",
                ));
            }
        }
        let graphics_resources = self
            .resource_requests
            .iter()
            .filter(|request| request.class() == RendererResourceClass::Graphics)
            .count();
        self.budget.check_resources(graphics_resources).map_err(RendererBackendError::budget)?;
        self.budget
            .check_placements(self.placement_commands.len())
            .map_err(RendererBackendError::budget)?;
        Ok(())
    }

    /// Return a conservative upper bound for one protocol encoding.
    ///
    /// The estimate includes worst-case base64 expansion for every requested
    /// RGBA resource plus bounded command metadata. It intentionally errs high
    /// so a protocol adapter cannot begin an encoding that the admitted budget
    /// cannot retain.
    ///
    /// # Errors
    ///
    /// Returns an error when checked size arithmetic overflows.
    pub fn conservative_encoded_size(&self) -> Result<usize, RendererBackendError> {
        conservative_encoded_size(self)
    }

    /// Preflight the conservative encoded-size bound against this plan's
    /// admitted graphics budget.
    ///
    /// # Errors
    ///
    /// Returns a structured encoding error before an adapter allocates or
    /// frames bytes when the conservative bound exceeds the budget.
    pub fn preflight_encoded_size(&self) -> Result<usize, RendererEncodingError> {
        self.validate().map_err(RendererEncodingError::from)?;
        let estimate = self
            .conservative_encoded_size()
            .map_err(|error| RendererEncodingError::invalid_plan(error.to_string()))?;
        self.budget.check_encoded_bytes(estimate).map_err(RendererEncodingError::budget)?;
        Ok(estimate)
    }

    /// Verify actual adapter output against the selected backend and budget.
    ///
    /// # Errors
    ///
    /// Returns an error when the adapter returned bytes for another backend or
    /// exceeded this plan's admitted encoded-byte limit.
    pub fn verify_encoded_frame(
        &self,
        frame: &RendererEncodedFrame,
    ) -> Result<(), RendererEncodingError> {
        if frame.backend() != self.selected_backend() {
            return Err(RendererEncodingError::output_mismatch(
                self.selected_backend(),
                frame.backend(),
            ));
        }
        self.budget.check_encoded_bytes(frame.len()).map_err(RendererEncodingError::budget)
    }

    /// Encode this plan through a protocol-owned byte encoder.
    ///
    /// The engine defines only this neutral handoff. Concrete terminal escape
    /// sequences and terminal ids remain owned by the adapter.
    ///
    /// # Errors
    ///
    /// Returns the encoder's validation or protocol-boundary error.
    pub fn encode<E: RendererByteEncoder>(
        &self,
        encoder: &E,
    ) -> Result<RendererEncodedFrame, RendererEncodingError> {
        self.validate().map_err(RendererEncodingError::from)?;
        let upper_bound = encoder.conservative_encoded_size(self)?;
        self.budget.check_encoded_bytes(upper_bound).map_err(RendererEncodingError::budget)?;
        let frame = encoder.encode(self)?;
        self.verify_encoded_frame(&frame)?;
        Ok(frame)
    }
}

/// Classification for immutable backend planning failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RendererBackendErrorKind {
    /// Input paint or plan data is malformed.
    InvalidInput,
    /// A bounded collection cannot retain the requested output.
    LimitExceeded,
    /// An input identity or generation is stale.
    StaleInput,
    /// Existing cell lowering rejected the canonical paint.
    CellLowering,
}

/// Error returned before a backend plan can be published.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RendererBackendError {
    kind: RendererBackendErrorKind,
    message: String,
    budget: Option<crate::GraphicsBudgetLimit>,
    budget_error: Option<GraphicsBudgetError>,
}

impl RendererBackendError {
    pub(super) fn invalid(message: impl Into<String>) -> Self {
        Self {
            kind: RendererBackendErrorKind::InvalidInput,
            message: message.into(),
            budget: None,
            budget_error: None,
        }
    }

    pub(super) fn limit(message: impl Into<String>) -> Self {
        Self {
            kind: RendererBackendErrorKind::LimitExceeded,
            message: message.into(),
            budget: None,
            budget_error: None,
        }
    }

    pub(super) fn stale(message: impl Into<String>) -> Self {
        Self {
            kind: RendererBackendErrorKind::StaleInput,
            message: message.into(),
            budget: None,
            budget_error: None,
        }
    }

    pub(super) fn cell_lowering(message: impl Into<String>) -> Self {
        Self {
            kind: RendererBackendErrorKind::CellLowering,
            message: message.into(),
            budget: None,
            budget_error: None,
        }
    }

    fn budget(error: GraphicsBudgetError) -> Self {
        Self {
            kind: RendererBackendErrorKind::LimitExceeded,
            message: error.to_string(),
            budget: error.limit(),
            budget_error: Some(error),
        }
    }

    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(&self) -> RendererBackendErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }

    /// Return the exact graphics budget that rejected the value, if any.
    #[must_use]
    pub const fn budget_limit(&self) -> Option<crate::GraphicsBudgetLimit> {
        self.budget
    }

    /// Return the original structured graphics budget failure, if any.
    #[must_use]
    pub const fn budget_error(&self) -> Option<GraphicsBudgetError> {
        self.budget_error
    }
}

impl fmt::Display for RendererBackendError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for RendererBackendError {}

impl From<GraphicsBudgetError> for RendererBackendError {
    fn from(error: GraphicsBudgetError) -> Self {
        Self::budget(error)
    }
}

impl From<GraphicsFramePlanError> for RendererBackendError {
    fn from(error: GraphicsFramePlanError) -> Self {
        if let Some(budget) = error.budget_error() {
            return Self::budget(budget);
        }
        match error.kind() {
            GraphicsFramePlanErrorKind::InvalidInput
            | GraphicsFramePlanErrorKind::ArithmeticOverflow => Self::invalid(error.message()),
            GraphicsFramePlanErrorKind::LimitExceeded => Self::limit(error.message()),
            GraphicsFramePlanErrorKind::StaleIdentity => Self::stale(error.message()),
        }
    }
}

/// Byte encoding failure classification kept independent from planning.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RendererEncodingErrorKind {
    /// The supplied plan is inconsistent.
    InvalidPlan,
    /// The encoder cannot represent the selected backend.
    UnsupportedBackend,
    /// Encoded output exceeded the admitted graphics budget.
    BudgetExceeded,
    /// The encoder returned output for a different selected backend.
    OutputMismatch,
}

/// Error returned by a protocol-owned renderer byte encoder.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RendererEncodingError {
    kind: RendererEncodingErrorKind,
    message: String,
    budget: Option<crate::GraphicsBudgetLimit>,
    budget_error: Option<GraphicsBudgetError>,
}

impl RendererEncodingError {
    /// Construct an invalid-plan error for a protocol adapter.
    #[must_use]
    pub fn invalid_plan(message: impl Into<String>) -> Self {
        Self {
            kind: RendererEncodingErrorKind::InvalidPlan,
            message: message.into(),
            budget: None,
            budget_error: None,
        }
    }

    /// Construct an unsupported-backend error for a protocol adapter.
    #[must_use]
    pub fn unsupported_backend(backend: RendererBackendKind) -> Self {
        Self {
            kind: RendererEncodingErrorKind::UnsupportedBackend,
            message: format!("renderer backend {backend} is unsupported by this encoder"),
            budget: None,
            budget_error: None,
        }
    }

    /// Construct a budget error while retaining its exact limit category.
    #[must_use]
    pub fn budget(error: GraphicsBudgetError) -> Self {
        Self {
            kind: RendererEncodingErrorKind::BudgetExceeded,
            message: error.to_string(),
            budget: error.limit(),
            budget_error: Some(error),
        }
    }

    /// Construct an output/backend mismatch error.
    #[must_use]
    pub fn output_mismatch(expected: RendererBackendKind, actual: RendererBackendKind) -> Self {
        Self {
            kind: RendererEncodingErrorKind::OutputMismatch,
            message: format!(
                "renderer encoder returned {actual} output for selected {expected} backend"
            ),
            budget: None,
            budget_error: None,
        }
    }

    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(&self) -> RendererEncodingErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }

    /// Return the exact graphics budget that rejected the output, if any.
    #[must_use]
    pub const fn budget_limit(&self) -> Option<crate::GraphicsBudgetLimit> {
        self.budget
    }

    /// Return the original structured graphics budget failure, if any.
    #[must_use]
    pub const fn budget_error(&self) -> Option<GraphicsBudgetError> {
        self.budget_error
    }
}

impl fmt::Display for RendererEncodingError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for RendererEncodingError {}

impl From<RendererBackendError> for RendererEncodingError {
    fn from(error: RendererBackendError) -> Self {
        if let Some(budget) = error.budget_error() {
            return Self::budget(budget);
        }
        Self::invalid_plan(error.message())
    }
}

impl From<GraphicsFramePlanError> for RendererEncodingError {
    fn from(error: GraphicsFramePlanError) -> Self {
        if let Some(budget) = error.budget_error() {
            return Self::budget(budget);
        }
        Self::invalid_plan(error.message())
    }
}

/// Encoded bytes returned by a protocol-owned adapter.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RendererEncodedFrame {
    backend: RendererBackendKind,
    bytes: Vec<u8>,
}

impl RendererEncodedFrame {
    /// Construct and validate an encoded frame from borrowed bytes.
    ///
    /// # Errors
    ///
    /// Returns a budget error when the output exceeds `budget` or the budget
    /// itself is invalid.
    pub fn try_new(
        backend: RendererBackendKind,
        bytes: impl AsRef<[u8]>,
        budget: GraphicsBudget,
    ) -> Result<Self, RendererEncodingError> {
        let bytes = bytes.as_ref();
        budget.validate().map_err(RendererEncodingError::budget)?;
        budget.check_encoded_bytes(bytes.len()).map_err(RendererEncodingError::budget)?;
        Ok(Self { backend, bytes: bytes.to_vec() })
    }

    /// Construct and validate an encoded frame while taking ownership of its
    /// already-produced bytes.
    ///
    /// # Errors
    ///
    /// Returns a budget error when the output exceeds `budget` or the budget
    /// itself is invalid.
    pub fn try_from_vec(
        backend: RendererBackendKind,
        bytes: Vec<u8>,
        budget: GraphicsBudget,
    ) -> Result<Self, RendererEncodingError> {
        budget.validate().map_err(RendererEncodingError::budget)?;
        budget.check_encoded_bytes(bytes.len()).map_err(RendererEncodingError::budget)?;
        Ok(Self { backend, bytes })
    }

    /// Compatibility spelling for [`Self::try_new`].
    ///
    /// # Errors
    ///
    /// Returns a budget error when the output exceeds `budget`.
    pub fn try_from_bytes(
        backend: RendererBackendKind,
        bytes: &[u8],
        budget: GraphicsBudget,
    ) -> Result<Self, RendererEncodingError> {
        Self::try_new(backend, bytes, budget)
    }

    /// Return the backend represented by these bytes.
    #[must_use]
    pub const fn backend(&self) -> RendererBackendKind {
        self.backend
    }

    /// Return immutable encoded bytes.
    #[must_use]
    pub fn as_bytes(&self) -> &[u8] {
        &self.bytes
    }

    /// Return encoded byte length.
    #[must_use]
    pub fn len(&self) -> usize {
        self.bytes.len()
    }

    /// Return whether no bytes were emitted.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }
}

/// Protocol-owned byte encoder boundary.
pub trait RendererByteEncoder {
    /// Return an encoder-owned conservative upper bound for this plan.
    ///
    /// The bound is checked against [`RendererBackendPlan::budget`] before
    /// [`Self::encode`] is called. A protocol adapter must include transfer,
    /// framing, and placement overhead in this value.
    ///
    /// # Errors
    ///
    /// Returns an error when the adapter cannot calculate a bounded estimate.
    fn conservative_encoded_size(
        &self,
        plan: &RendererBackendPlan,
    ) -> Result<usize, RendererEncodingError>;

    /// Encode one already validated neutral plan.
    ///
    /// # Errors
    ///
    /// Returns an error when the selected plan cannot be encoded by this
    /// protocol adapter.
    fn encode(
        &self,
        plan: &RendererBackendPlan,
    ) -> Result<RendererEncodedFrame, RendererEncodingError>;
}

/// Deterministic neutral encoder used by contract tests and inspectors.
///
/// This does not emit a terminal protocol. Its compact tagged bytes only
/// prove that planning and encoding are separate, repeatable stages.
#[derive(Clone, Copy, Debug, Default)]
pub struct DeterministicRendererEncoder;

impl RendererByteEncoder for DeterministicRendererEncoder {
    fn conservative_encoded_size(
        &self,
        plan: &RendererBackendPlan,
    ) -> Result<usize, RendererEncodingError> {
        plan.conservative_encoded_size()
            .map_err(|error| RendererEncodingError::invalid_plan(error.to_string()))
    }

    fn encode(
        &self,
        plan: &RendererBackendPlan,
    ) -> Result<RendererEncodedFrame, RendererEncodingError> {
        plan.preflight_encoded_size()?;
        let mut bytes = Vec::new();
        bytes.extend_from_slice(b"sytui:");
        bytes.extend_from_slice(plan.selected_backend().as_str().as_bytes());
        bytes.extend_from_slice(b";nodes=");
        bytes.extend_from_slice(plan.node_results.len().to_string().as_bytes());
        bytes.extend_from_slice(b";resources=");
        bytes.extend_from_slice(plan.resource_requests.len().to_string().as_bytes());
        bytes.extend_from_slice(b";placements=");
        bytes.extend_from_slice(plan.placement_commands.len().to_string().as_bytes());
        for node in &plan.node_results {
            bytes.extend_from_slice(b";n:");
            bytes.extend_from_slice(node.source_order.to_string().as_bytes());
            bytes.push(b'=');
            bytes.extend_from_slice(paint_node_kind_code(node.kind).as_bytes());
        }
        RendererEncodedFrame::try_from_vec(plan.selected_backend(), bytes, plan.budget())
    }
}

fn conservative_encoded_size(plan: &RendererBackendPlan) -> Result<usize, RendererBackendError> {
    if plan.selected_backend() == RendererBackendKind::Cell {
        return Ok(0);
    }
    let nodes =
        plan.node_results.len().checked_mul(RENDERER_ENCODED_NODE_OVERHEAD).ok_or_else(|| {
            RendererBackendError::invalid("renderer encoded-size estimate overflowed")
        })?;
    let resources =
        plan.resource_requests.len().checked_mul(RENDERER_ENCODED_RESOURCE_OVERHEAD).ok_or_else(
            || RendererBackendError::invalid("renderer encoded-size estimate overflowed"),
        )?;
    let placements =
        plan.placement_commands.len().checked_mul(RENDERER_ENCODED_PLACEMENT_OVERHEAD).ok_or_else(
            || RendererBackendError::invalid("renderer encoded-size estimate overflowed"),
        )?;
    let mut total = RENDERER_ENCODED_FRAME_OVERHEAD
        .checked_add(nodes)
        .and_then(|value| value.checked_add(resources))
        .and_then(|value| value.checked_add(placements))
        .ok_or_else(|| {
            RendererBackendError::invalid("renderer encoded-size estimate overflowed")
        })?;
    for request in &plan.resource_requests {
        if request.class() != RendererResourceClass::Graphics {
            continue;
        }
        let (width, height) = request.dimensions().ok_or_else(|| {
            RendererBackendError::stale("graphics resource request is missing dimensions")
        })?;
        let pixels = usize::try_from(width)
            .ok()
            .and_then(|width| {
                usize::try_from(height).ok().and_then(|height| width.checked_mul(height))
            })
            .ok_or_else(|| {
                RendererBackendError::invalid("renderer encoded-size estimate overflowed")
            })?;
        let raw = pixels.checked_mul(crate::RGBA_BYTES_PER_PIXEL).ok_or_else(|| {
            RendererBackendError::invalid("renderer encoded-size estimate overflowed")
        })?;
        let rounded = raw.checked_add(2).ok_or_else(|| {
            RendererBackendError::invalid("renderer encoded-size estimate overflowed")
        })?;
        let encoded = (rounded / 3).checked_mul(4).ok_or_else(|| {
            RendererBackendError::invalid("renderer encoded-size estimate overflowed")
        })?;
        total = total.checked_add(encoded).ok_or_else(|| {
            RendererBackendError::invalid("renderer encoded-size estimate overflowed")
        })?;
    }
    Ok(total)
}

fn paint_node_kind_code(kind: PaintNodeKind) -> &'static str {
    match kind {
        PaintNodeKind::Custom => "custom",
        PaintNodeKind::NativeTextAnchor => "native_text",
        PaintNodeKind::CellSurface => "cell_surface",
        PaintNodeKind::Rect => "rect",
        PaintNodeKind::RoundedRect => "rounded_rect",
        PaintNodeKind::Gradient => "gradient",
        PaintNodeKind::Shadow => "shadow",
        PaintNodeKind::Image => "image",
        PaintNodeKind::Clip => "clip",
        PaintNodeKind::ClipChain => "clip_chain",
        PaintNodeKind::Transform => "transform",
        PaintNodeKind::OpacityGroup => "opacity_group",
    }
}
