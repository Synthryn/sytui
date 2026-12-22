//! Kitty image residency over immutable application resources. The ledger owns no image bytes,
//! so one resource can be resident in several formats without copying its payload.

mod admission;
mod ids;
mod lifecycle;
mod model;
#[cfg(test)]
mod tests;
mod validation;

pub use ids::{
    DEFAULT_TERMINAL_IMAGE_ID, MAX_TERMINAL_IMAGE_ID, MAX_TERMINAL_IMAGE_RESIDENCIES,
    TerminalImageResidencyKey,
};
pub use model::{
    TerminalImageResidency, TerminalImageResidencyLedger, TerminalImageResidencyState,
};
pub use validation::{
    TerminalImageResidencyError, TerminalImageResidencyErrorKind, TerminalImageResidencyLimit,
    TerminalImageResidencyLimits,
};
