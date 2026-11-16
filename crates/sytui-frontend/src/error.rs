use super::*;

/// Errors returned by the authoring facade.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum UiError {
    /// The attached runtime session is stale or no longer open.
    Runtime(RuntimeError),
    /// A protocol value or batch failed bounded validation.
    Protocol(ProtocolError),
    /// The retained engine rejected a handle or operation.
    Engine(EngineError),
    /// A view belongs to another runtime session.
    ForeignHandle { expected: SessionId, actual: SessionId },
    /// A view has not been accepted by the attached runtime, or its generation
    /// is no longer live.
    StaleHandle(ViewId),
    /// The transaction identifier space is exhausted.
    TransactionExhausted,
    /// The retained node identifier space is exhausted.
    NodeExhausted,
    /// A caller supplied an invalid authoring value.
    InvalidInput(&'static str),
}

impl UiError {
    /// Return `true` when this error is a stale or foreign handle rejection.
    #[must_use]
    pub const fn is_handle_error(&self) -> bool {
        matches!(self, Self::ForeignHandle { .. } | Self::StaleHandle(_))
    }
}

impl fmt::Display for UiError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Runtime(error) => error.fmt(formatter),
            Self::Protocol(error) => error.fmt(formatter),
            Self::Engine(error) => error.fmt(formatter),
            Self::ForeignHandle { expected, actual } => write!(
                formatter,
                "view belongs to session {}, expected session {}",
                actual.get(),
                expected.get()
            ),
            Self::StaleHandle(view) => {
                write!(formatter, "view handle {} is stale or unknown", view.handle)
            }
            Self::TransactionExhausted => {
                formatter.write_str("transaction identifier space is exhausted")
            }
            Self::NodeExhausted => {
                formatter.write_str("retained node identifier space is exhausted")
            }
            Self::InvalidInput(message) => formatter.write_str(message),
        }
    }
}

impl std::error::Error for UiError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Runtime(error) => Some(error),
            Self::Protocol(error) => Some(error),
            Self::Engine(error) => Some(error),
            Self::ForeignHandle { .. }
            | Self::StaleHandle(_)
            | Self::TransactionExhausted
            | Self::NodeExhausted
            | Self::InvalidInput(_) => None,
        }
    }
}

impl From<RuntimeError> for UiError {
    fn from(error: RuntimeError) -> Self {
        Self::Runtime(error)
    }
}

impl From<ProtocolError> for UiError {
    fn from(error: ProtocolError) -> Self {
        Self::Protocol(error)
    }
}

impl From<ValueError> for UiError {
    fn from(error: ValueError) -> Self {
        Self::Protocol(ProtocolError::from(error))
    }
}

impl From<EngineError> for UiError {
    fn from(error: EngineError) -> Self {
        Self::Engine(error)
    }
}
