//! Bounded application-owned graphics resources.
//!
//! The ledger owns immutable image bytes and application identities. It does
//! not contain terminal image IDs, placements, or transfer state; those are
//! session-specific backend concerns.

mod admission;
mod ids;
mod lifecycle;
mod model;
#[cfg(test)]
mod tests;
mod validation;

pub use admission::{GraphicsResourceInput, GraphicsResourceLimits};
pub use ids::{GraphicsContentHash, GraphicsResourceGeneration, GraphicsResourceKey};
pub use model::{
    GRAPHICS_CONTENT_HASH_BYTES, GraphicsResourceArithmetic, GraphicsResourceError,
    GraphicsResourceErrorKind, GraphicsResourceLedger, GraphicsResourceLedgerStats,
    GraphicsResourceLimit, GraphicsResourceMetadata, MAX_GRAPHICS_RESOURCE_BYTES,
    MAX_GRAPHICS_RESOURCE_COUNT, MAX_GRAPHICS_RESOURCE_DIMENSION,
    MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES, MAX_GRAPHICS_RESOURCE_PIXELS,
};
