//! Typed errors for the private Node-API boundary.

use napi::{Error as NapiError, Status};

/// Result returned by binding-internal operations before Node-API conversion.
pub type BindingResult<T> = Result<T, BindingError>;

/// Stable categories used when converting native failures to Node-API errors.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BindingErrorKind {
    /// The caller supplied an invalid argument or batch.
    InvalidInput,
    /// The operation is not valid for the handle's lifecycle state.
    InvalidState,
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
            Self::Unsupported => "SYTUI_NAPI_UNSUPPORTED",
            Self::Internal => "SYTUI_NAPI_INTERNAL",
        }
    }

    const fn status(self) -> Status {
        match self {
            Self::InvalidInput | Self::InvalidState => Status::InvalidArg,
            Self::Unsupported | Self::Internal => Status::GenericFailure,
        }
    }
}

/// Typed error produced by the private binding boundary.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BindingError {
    kind: BindingErrorKind,
    message: String,
}

impl BindingError {
    /// Creates a typed binding error.
    pub fn new(kind: BindingErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    /// Creates an invalid-input error.
    pub fn invalid_input(message: impl Into<String>) -> Self {
        Self::new(BindingErrorKind::InvalidInput, message)
    }

    /// Creates an invalid-state error.
    pub fn invalid_state(message: impl Into<String>) -> Self {
        Self::new(BindingErrorKind::InvalidState, message)
    }

    /// Creates an unsupported-operation error.
    pub fn unsupported(message: impl Into<String>) -> Self {
        Self::new(BindingErrorKind::Unsupported, message)
    }

    /// Creates an internal error.
    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(BindingErrorKind::Internal, message)
    }

    /// Returns the typed category of this error.
    pub const fn kind(&self) -> BindingErrorKind {
        self.kind
    }

    /// Returns the diagnostic detail before Node-API conversion.
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl From<BindingError> for NapiError {
    fn from(error: BindingError) -> Self {
        let reason = format!("{}: {}", error.kind.code(), error.message);
        Self::new(error.kind.status(), reason)
    }
}
