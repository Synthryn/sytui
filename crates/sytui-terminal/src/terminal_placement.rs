//! Kitty placement identities. A placement holds a copyable image-residency token, so several
//! placements share one image without sharing identity or lifecycle.

mod admission;
mod ledger;
mod lifecycle;
mod model;
mod validation;

#[cfg(test)]
mod tests;

pub use ledger::TerminalPlacementLedger;
pub use model::{
    DEFAULT_TERMINAL_PLACEMENT_ID, MAX_TERMINAL_PLACEMENT_ID, MAX_TERMINAL_PLACEMENTS,
    TerminalPlacement, TerminalPlacementError, TerminalPlacementErrorKind,
    TerminalPlacementGeometry, TerminalPlacementLimit, TerminalPlacementLimits,
    TerminalPlacementSpec, TerminalPlacementUpdate,
};
