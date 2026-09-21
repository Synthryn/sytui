//! Backend-neutral input consumed by the Kitty frame envelope.
//!
//! The engine owns the renderer-neutral frame artifact. This adapter owns the
//! final Kitty ids and commands, and only runs when a current geometry and
//! Kitty-media proof are supplied.

include!("frame_plan_model.rs");
include!("frame_plan_validation.rs");

#[cfg(test)]
#[path = "frame_plan_tests.rs"]
mod tests;
