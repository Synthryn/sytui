//! Route-preserved terminal capabilities and screen ownership.
//!
//! A capability is usable only when the route preserves it. Names, process
//! metadata and environment declarations never grant a capability; callers
//! provide explicit evidence. Native sessions choose the route itself.

mod lowering;
mod model;
mod selection;

#[cfg(test)]
mod tests;

pub use model::*;
