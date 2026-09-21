//! Bounded recovery for Kitty terminal-side graphics state.
//!
//! Application resources stay in [`GraphicsResourceLedger`] while this
//! coordinator replaces only session-owned image and placement identities.
//! A reset therefore fences old tokens, rebuilds visible dependencies in
//! stable order, and leaves hidden resources for an explicit lazy upload.

include!("model.rs");
include!("operations.rs");

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
