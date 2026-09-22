//! Ordered terminal routes and their conservative effective capabilities.
//!
//! A route is the complete path between the application and the terminal. A
//! capability is usable only when every hop in that path preserves it. Names,
//! process metadata, and environment declarations identify a hop but never
//! grant a capability; callers must provide explicit capability evidence.

mod lowering;
mod model;
mod selection;
mod validation;

#[cfg(test)]
mod tests;

pub use model::*;
