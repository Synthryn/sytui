//! Private Node-API entry surface for the SyTUI native session.
//!
//! This crate owns only the JavaScript-facing handle and error conversion. The
//! engine and terminal state remain behind that handle; protocol bytes are not
//! exposed here.

use std::sync::{Arc, Mutex};

use napi::{Error as NapiError, Status};
use napi_derive::napi;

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

#[derive(Debug, Default)]
struct SessionState {
    disposed: bool,
}

impl SessionState {
    fn dispose(&mut self) -> BindingResult<()> {
        if self.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }

        self.disposed = true;
        Ok(())
    }
}

/// Opaque native session handle exposed to Node-API.
///
/// The state is intentionally private. JavaScript receives only the handle's
/// methods and cannot inspect or retain native implementation state.
#[napi]
pub struct NativeSession {
    state: Arc<Mutex<SessionState>>,
}

impl NativeSession {
    fn new_handle() -> Self {
        Self { state: Arc::new(Mutex::new(SessionState::default())) }
    }

    fn dispose_handle(&self) -> BindingResult<()> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        state.dispose()
    }

    fn is_disposed_handle(&self) -> BindingResult<bool> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        Ok(state.disposed)
    }
}

impl Default for NativeSession {
    fn default() -> Self {
        Self::new_handle()
    }
}

#[napi]
impl NativeSession {
    /// Creates an empty native session handle.
    #[napi(constructor)]
    pub fn new() -> Self {
        Self::new_handle()
    }

    /// Releases the native session exactly once.
    #[napi]
    pub fn dispose(&self) -> napi::Result<()> {
        self.dispose_handle().map_err(Into::into)
    }

    /// Reports whether this handle has completed disposal.
    #[napi]
    pub fn is_disposed(&self) -> napi::Result<bool> {
        self.is_disposed_handle().map_err(Into::into)
    }
}

/// Creates an opaque native session handle without exposing native state.
#[napi]
pub fn create() -> NativeSession {
    NativeSession::new_handle()
}

#[cfg(test)]
mod tests {
    use super::{BindingError, BindingErrorKind, NativeSession};
    use napi::{Error as NapiError, Status};

    #[test]
    fn creates_an_opaque_handle_in_the_active_state() {
        let session = NativeSession::new();

        assert!(!session.is_disposed_handle().expect("state lock"));
    }

    #[test]
    fn exported_create_and_dispose_surface_round_trips_the_handle() {
        let session = super::create();

        assert!(!session.is_disposed().expect("new handle state is readable"));
        session.dispose().expect("first disposal succeeds");
        assert!(session.is_disposed().expect("disposed handle state is readable"));
    }

    #[test]
    fn disposal_is_explicit_and_repeated_disposal_is_typed() {
        let session = NativeSession::new();

        session.dispose_handle().expect("first dispose succeeds");
        assert!(session.is_disposed_handle().expect("state lock"));

        let error = session.dispose_handle().expect_err("second dispose is rejected");
        assert_eq!(error.kind(), BindingErrorKind::InvalidState);
        assert_eq!(error.message(), "native session is already disposed");
    }

    #[test]
    fn maps_typed_errors_to_stable_node_api_status_and_reason() {
        let error: NapiError = BindingError::invalid_input("malformed call").into();

        assert_eq!(error.status, Status::InvalidArg);
        assert_eq!(error.reason, "SYTUI_NAPI_INVALID_INPUT: malformed call");
    }

    #[test]
    fn handle_state_can_be_shared_without_exposing_native_values() {
        fn assert_send_sync<T: Send + Sync>() {}

        assert_send_sync::<NativeSession>();
    }
}
