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
mod shared_list;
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
pub use shared_list::{SHARED_BLOCK, SharedList, SharedListBuilder};
pub use visits::{StageVisits, VisitStage, count_visits, take_visits, uncounted};

/// Result type returned by engine operations.
pub type EngineResult<T> = Result<T, EngineError>;
