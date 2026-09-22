//! Bounded Kitty image residency over immutable application resources.
//!
//! The ledger owns no image bytes.  It retains only generation-safe resource
//! keys and terminal-owned image identifiers, so one application resource can
//! have independent Kitty RGB, RGBA, and PNG residencies without copying its
//! payload.

mod admission;
mod ids;
mod lifecycle;
mod model;
#[cfg(test)]
include!("terminal_residency/tests.rs");
mod validation;

pub use ids::{
    DEFAULT_TERMINAL_IMAGE_ID, MAX_TERMINAL_IMAGE_ID, MAX_TERMINAL_IMAGE_RESIDENCIES,
    MAX_TERMINAL_RESIDENCIES, TerminalImageFormat, TerminalImageId, TerminalImageResidencyKey,
};
pub use model::{
    GraphicsResidencyLedger, TerminalImageResidency, TerminalImageResidencyLedger,
    TerminalImageResidencyLedgerStats, TerminalImageResidencyState,
};
pub use validation::{
    TerminalImageResidencyError, TerminalImageResidencyErrorKind, TerminalImageResidencyLimit,
    TerminalImageResidencyLimits,
};

#[cfg(test)]
use crate::{GraphicsEncoding, GraphicsResourceId, GraphicsResourceKey, KittyFormat};
