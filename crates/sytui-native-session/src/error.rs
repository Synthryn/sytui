//! Typed errors for the private Node-API boundary.

#[cfg(feature = "napi")]
use napi::{Error as NapiError, Status};
use sytui_protocol::CellSurfaceErrorKind;

/// Result returned by binding-internal operations before Node-API conversion.
pub type BindingResult<T> = Result<T, BindingError>;

/// Stable categories used when converting native failures to Node-API errors.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BindingErrorKind {
    /// The caller supplied an invalid argument or batch.
    InvalidInput,
    /// The operation is not valid for the handle's lifecycle state.
    InvalidState,
    /// A terminal control named a generation the terminal has since left; asking again is safe.
    StaleGeneration,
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
            | Self::NodeLimitExceeded { .. } => Status::InvalidArg,
            Self::Unsupported | Self::Internal => Status::GenericFailure,
        }
    }
}

/// Typed error produced by the private binding boundary.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BindingError {
    kind: BindingErrorKind,
    cell_surface_kind: Option<CellSurfaceErrorKind>,
    output_fenced: bool,
    message: String,
}

impl BindingError {
    /// Creates a typed binding error.
    pub fn new(kind: BindingErrorKind, message: impl Into<String>) -> Self {
        Self { kind, cell_surface_kind: None, output_fenced: false, message: message.into() }
    }

    /// Creates an invalid custom-surface error with its protocol category.
    pub fn cell_surface(kind: CellSurfaceErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind: BindingErrorKind::InvalidInput,
            cell_surface_kind: Some(kind),
            output_fenced: false,
            message: message.into(),
        }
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
