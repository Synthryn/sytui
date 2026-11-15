//! Bounded Kitty graphics protocol (KGP) command values.
//!
//! This module owns only the control envelope. Payload bytes supplied to the
//! encoder are already wire-safe (for example, base64 encoded by a transfer
//! layer); chunking and rendering policy live above it.

include!("model.rs");
include!("model_field.rs");
include!("model_error.rs");
include!("encode.rs");

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
