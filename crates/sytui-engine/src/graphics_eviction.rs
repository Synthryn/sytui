//! Deterministic residency for renderer-neutral graphics resources.
//!
//! The engine owns this policy, not terminal identifiers. A reconciliation
//! returns terminal-placement deletion intents separately from
//! application-resource reclamation so a backend can order those operations.

mod model;
mod planning;
mod policy;
mod validation;

#[cfg(test)]
use crate::{GraphicsBudget, GraphicsFramePlacement, GraphicsFramePlan, PaintResourceRef};

#[cfg(test)]
#[path = "graphics_eviction/tests.rs"]
mod tests;

#[expect(
    deprecated,
    reason = "re-export the deprecated cleanup-generation compatibility alias"
)]
pub use model::{
    GRAPHICS_RESOURCE_DIGEST_BYTES, GraphicsCleanupToken, GraphicsEvictionError,
    GraphicsEvictionErrorKind, GraphicsEvictionManager, GraphicsEvictionResult,
    GraphicsEvictionStats, GraphicsResidencyResource, GraphicsResourceContentHash,
    GraphicsResourceReclaim, GraphicsTerminalPlacementDeletion, MAX_GRAPHICS_CLEANUP_GENERATION,
};
pub use policy::{
    DEFAULT_GRAPHICS_EVICTION_GRACE_FRAMES, GraphicsEvictionPolicy,
    MAX_GRAPHICS_EVICTION_GRACE_FRAMES,
};
