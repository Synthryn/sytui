use std::fmt;

/// Error returned while deriving cell-relevant geometry from admitted paint.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct CellLoweringError {
    message: String,
}

impl CellLoweringError {
    pub(super) fn invalid(message: impl Into<String>) -> Self {
        Self { message: message.into() }
    }

    /// Return the actionable failure message.
    pub(crate) fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for CellLoweringError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for CellLoweringError {}
