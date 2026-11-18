//! Engine error type, handle arena, invalidation flags, perf spans and bounded-budget helpers.
#![deny(missing_docs)]

mod error;
mod graphics_content_hash;
mod handles;
mod invalidation;
pub mod perf_spans;
mod rich_style_budget;
mod saturating;

pub use error::{EngineError, EngineErrorKind};
pub use graphics_content_hash::{GRAPHICS_RESOURCE_DIGEST_BYTES, GraphicsResourceContentHash};
pub use handles::HandleArena;
pub use invalidation::{
    DirtyFlags, DirtyKind, DirtyState, EngineRevision, InvalidationRevision, InvalidationState,
    MAX_INVALIDATION_REVISION, NodeInvalidation,
};
pub use rich_style_budget::{BTREE_NODE_ALLOCATION_FLOOR, RichStyleBudget};
pub use saturating::SaturatingFrom;

// Sibling seam, not re-exported by `sytui-engine`.
pub use rich_style_budget::{
    RichStyleMeasure, RichStyleScope, release_rich, reserve_rich, reserve_rich_vector, vector_bytes,
};

/// Result type returned by engine operations.
pub type EngineResult<T> = Result<T, EngineError>;
pub use perf_spans::{Span, Stage};
