//! Typed errors for the private Node-API boundary.

#[cfg(feature = "napi")]
use napi::{Error as NapiError, Status};
use std::{error::Error, fmt};
use sytui_protocol::CellSurfaceErrorKind;

/// Result returned by binding-internal operations before Node-API conversion.
pub type BindingResult<T> = Result<T, BindingError>;

/// Stable categories used when converting native failures to Node-API errors.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum BindingErrorKind {
    /// The caller supplied an invalid argument or batch.
    InvalidInput,
    /// The operation is not valid for the handle's lifecycle state.
    InvalidState,
    /// A terminal control named a generation the terminal has since left; asking again is safe.
    StaleGeneration,
    /// A terminal write failed and the full frame that repairs the screen is not out yet; the same
    /// request can be made again afterwards.
    OutputRecovering,
    /// Retained node capacity was exceeded.
    NodeLimitExceeded {
        /// Maximum retained nodes.
        limit: usize,
        /// Observed node count including the rejected node.
        count: usize,
    },
    /// The requested native capability is not available.
    Unsupported,
    /// The binding encountered an unexpected internal failure.
    Internal,
}

impl BindingErrorKind {
    const fn code(self) -> &'static str {
        match self {
            Self::InvalidInput => "SYTUI_NAPI_INVALID_INPUT",
            Self::InvalidState => "SYTUI_NAPI_INVALID_STATE",
            Self::StaleGeneration => "SYTUI_NAPI_STALE_GENERATION",
            Self::OutputRecovering => "SYTUI_NAPI_OUTPUT_RECOVERING",
            Self::NodeLimitExceeded { .. } => "SYTUI_NAPI_NODE_LIMIT_EXCEEDED",
            Self::Unsupported => "SYTUI_NAPI_UNSUPPORTED",
            Self::Internal => "SYTUI_NAPI_INTERNAL",
        }
    }

    #[cfg(feature = "napi")]
    const fn status(self) -> Status {
        match self {
            Self::InvalidInput
            | Self::InvalidState
            | Self::StaleGeneration
            | Self::OutputRecovering
            | Self::NodeLimitExceeded { .. } => Status::InvalidArg,
            Self::Unsupported | Self::Internal => Status::GenericFailure,
        }
    }
}

/// Rendered underlying failure kept for the [`std::error::Error::source`] chain.
#[derive(Clone, Debug)]
struct SourceDetail(String);

impl fmt::Display for SourceDetail {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl Error for SourceDetail {}

/// Typed error produced by the private binding boundary.
///
/// Equality compares the observable error (category, output markers, message); the
/// diagnostic source chain is not part of it.
#[derive(Clone, Debug)]
pub struct BindingError {
    kind: BindingErrorKind,
    cell_surface_kind: Option<CellSurfaceErrorKind>,
    output_fenced: bool,
    output_cut: bool,
    message: String,
    source: Option<SourceDetail>,
}

impl PartialEq for BindingError {
    fn eq(&self, other: &Self) -> bool {
        self.kind == other.kind
            && self.cell_surface_kind == other.cell_surface_kind
            && self.output_fenced == other.output_fenced
            && self.output_cut == other.output_cut
            && self.message == other.message
    }
}

impl Eq for BindingError {}

impl fmt::Display for BindingError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code(), self.message)
    }
}

impl Error for BindingError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        self.source.as_ref().map(|detail| detail as &(dyn Error + 'static))
    }
}

impl BindingError {
    /// Creates a typed binding error.
    pub fn new(kind: BindingErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            cell_surface_kind: None,
            output_fenced: false,
            output_cut: false,
            message: message.into(),
            source: None,
        }
    }

    /// Creates an invalid custom-surface error with its protocol category.
    pub fn cell_surface(kind: CellSurfaceErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind: BindingErrorKind::InvalidInput,
            cell_surface_kind: Some(kind),
            output_fenced: false,
            output_cut: false,
            message: message.into(),
            source: None,
        }
    }

    /// Records the failure that caused this error for the [`std::error::Error::source`] chain.
    #[must_use]
    pub fn with_source(mut self, cause: &impl Error) -> Self {
        self.source = Some(SourceDetail(cause.to_string()));
        self
    }

    /// Creates an invalid-input error.
    pub fn invalid_input(message: impl Into<String>) -> Self {
        Self::new(BindingErrorKind::InvalidInput, message)
    }

    /// Creates an invalid-state error.
    pub fn invalid_state(message: impl Into<String>) -> Self {
        Self::new(BindingErrorKind::InvalidState, message)
    }

    /// Creates the refusal of a terminal control whose generation the terminal has left.
    pub fn stale_generation(message: impl Into<String>) -> Self {
        Self::new(BindingErrorKind::StaleGeneration, message)
    }

    /// Creates the refusal of a request made before the screen was repaired after a failed write.
    pub fn output_recovering(message: impl Into<String>) -> Self {
        Self::new(BindingErrorKind::OutputRecovering, message)
    }

    /// Creates an unsupported-operation error.
    pub fn unsupported(message: impl Into<String>) -> Self {
        Self::new(BindingErrorKind::Unsupported, message)
    }

    /// Creates an internal error.
    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(BindingErrorKind::Internal, message)
    }

    /// Creates an invalid-state error carrying the terminal output-fence
    /// marker used by the native recovery seam.
    pub fn output_fenced(message: impl Into<String>) -> Self {
        Self { output_fenced: true, ..Self::invalid_state(message) }
    }

    /// Returns whether this error requires terminal output recovery.
    #[must_use]
    pub const fn is_output_fenced(&self) -> bool {
        self.output_fenced
    }

    /// Records whether the terminal took some of the bytes of the write that failed.
    #[must_use]
    pub(crate) fn with_output_cut(self, output_cut: bool) -> Self {
        Self { output_cut, ..self }
    }

    /// Whether the terminal took some of the bytes of the write that failed.
    #[must_use]
    pub(crate) const fn is_output_cut(&self) -> bool {
        self.output_cut
    }

    /// Returns the typed category of this error.
    #[must_use]
    pub const fn kind(&self) -> BindingErrorKind {
        self.kind
    }

    /// Returns the stable error code exposed by the binding.
    #[must_use]
    pub const fn code(&self) -> &'static str {
        match self.cell_surface_kind {
            Some(kind) => kind.code(),
            None => self.kind.code(),
        }
    }

    /// Returns the diagnostic detail before Node-API conversion.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

#[cfg(feature = "napi")]
impl From<BindingError> for NapiError {
    fn from(error: BindingError) -> Self {
        let reason = format!("{}: {}", error.code(), error.message);
        Self::new(error.kind.status(), reason)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_is_chained_but_not_compared() {
        let cause = "x".parse::<u32>().unwrap_err();
        let error = BindingError::invalid_input("bad").with_source(&cause);
        assert_eq!(error.source().map(ToString::to_string), Some(cause.to_string()));
        assert_eq!(error, BindingError::invalid_input("bad"));
    }
}
