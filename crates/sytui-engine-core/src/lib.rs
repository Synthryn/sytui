//! Engine error type, handle arena, invalidation flags, perf spans and bounded-budget helpers.
#![deny(missing_docs)]

mod chunked_map;
mod error;
mod graphics_content_hash;
mod handles;
mod id_map;
mod invalidation;
pub mod perf_spans;
mod rich_style_budget;
mod saturating;
mod visits;

pub use chunked_map::{Chunk, ChunkedMap};
pub use error::{EngineError, EngineErrorKind};
pub use graphics_content_hash::{GRAPHICS_RESOURCE_DIGEST_BYTES, GraphicsResourceContentHash};
pub use handles::HandleArena;
pub use id_map::{IdHasher, IdMap, IdSet};
pub use invalidation::{
    DirtyFlags, DirtyKind, DirtyState, InvalidationRevision, MAX_INVALIDATION_REVISION,
};
pub use perf_spans::{Span, Stage};
pub use rich_style_budget::{
    BTREE_NODE_ALLOCATION_FLOOR, RichStyleBudget, RichStyleMeasure, RichStyleScope, release_rich,
    reserve_rich, reserve_rich_vector, vector_bytes,
};
pub use saturating::SaturatingFrom;
pub use visits::{StageVisits, VisitStage, count_visits, take_visits, uncounted};

/// Result type returned by engine operations.
pub type EngineResult<T> = Result<T, EngineError>;

/// Which deliberate fault this process has.
#[doc(hidden)]
#[must_use]
#[allow(clippy::disallowed_methods)]
pub fn has_fault(number: u32) -> bool {
    static FAULT: std::sync::OnceLock<u32> = std::sync::OnceLock::new();
    *FAULT.get_or_init(|| {
        std::env::var("SYTUI_FAULT").ok().and_then(|value| value.parse().ok()).unwrap_or(0)
    }) == number
}
