//! Route-preserved terminal capabilities and screen ownership. Names, process metadata and
//! environment declarations never grant a capability; callers provide explicit evidence.

mod lowering;
mod model;
mod selection;

#[cfg(test)]
mod tests;

pub use model::*;
