//! Bounded Kitty placement identities over terminal image residencies.
//!
//! A placement is a terminal-session object, not an application resource.
//! The ledger stores a copyable image-residency token and the geometry needed
//! by a later Kitty lowering pass. Multiple placements can therefore share one
//! image without sharing placement identity or lifecycle.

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
    TerminalPlacementGeometry, TerminalPlacementLedgerStats, TerminalPlacementLimit,
    TerminalPlacementLimits, TerminalPlacementSpec, TerminalPlacementUpdate,
};
