//! Framework-neutral retained UI engine entry surface.

/// Result type returned by engine operations.
pub type EngineResult<T> = Result<T, EngineError>;

/// Classification for an engine operation failure.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum EngineErrorKind {
    /// The requested operation contains invalid input.
    InvalidInput,
    /// The operation is not valid for the current engine state.
    InvalidState,
    /// The requested operation is not available.
    Unsupported,
    /// The operation failed for an otherwise unspecified internal reason.
    Internal,
}

/// Structured error returned by the engine boundary.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EngineError {
    kind: EngineErrorKind,
    message: String,
}

impl EngineError {
    /// Creates an error with the supplied classification and message.
    pub fn new(kind: EngineErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    /// Creates an invalid-input error.
    pub fn invalid_input(message: impl Into<String>) -> Self {
        Self::new(EngineErrorKind::InvalidInput, message)
    }

    /// Creates an invalid-state error.
    pub fn invalid_state(message: impl Into<String>) -> Self {
        Self::new(EngineErrorKind::InvalidState, message)
    }

    /// Creates an unsupported-operation error.
    pub fn unsupported(message: impl Into<String>) -> Self {
        Self::new(EngineErrorKind::Unsupported, message)
    }

    /// Creates an internal error.
    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(EngineErrorKind::Internal, message)
    }

    /// Returns the classification of this error.
    pub const fn kind(&self) -> EngineErrorKind {
        self.kind
    }

    /// Returns the human-readable error message.
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl std::fmt::Display for EngineError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for EngineError {}

/// Opaque retained engine state.
#[derive(Debug, Default)]
pub struct Engine {
    state: EngineState,
}

impl Engine {
    /// Creates an empty engine.
    pub const fn new() -> Self {
        Self { state: EngineState }
    }

    /// Returns whether the engine has no retained state.
    pub const fn is_empty(&self) -> bool {
        let _ = &self.state;
        true
    }
}

#[derive(Debug, Default)]
struct EngineState;

#[cfg(test)]
mod tests {
    use super::{Engine, EngineError, EngineErrorKind, EngineResult};

    #[test]
    fn construction_starts_with_opaque_state() {
        let engine = Engine::new();
        let default_engine = Engine::default();

        assert!(engine.is_empty());
        assert!(default_engine.is_empty());

        let _ = (engine, default_engine);
    }

    #[test]
    fn errors_preserve_classification_and_message() {
        let error = EngineError::invalid_input("invalid mutation");

        assert_eq!(error.kind(), EngineErrorKind::InvalidInput);
        assert_eq!(error.message(), "invalid mutation");
        assert_eq!(error.to_string(), "invalid mutation");

        let result: EngineResult<()> = Err(error);
        match result {
            Err(error) => assert_eq!(error.kind(), EngineErrorKind::InvalidInput),
            Ok(()) => panic!("the fixture intentionally returns an error"),
        }
    }

    #[test]
    fn engine_state_is_thread_safe_without_session_ownership() {
        fn assert_send_sync<T: Send + Sync>() {}

        assert_send_sync::<Engine>();
    }
}
