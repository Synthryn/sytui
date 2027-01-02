mod authoring;
mod basic;
mod cell_translate;
mod class_residency;
mod deep_tree;
mod deferred_uploads;
mod document_bench;
mod focus_reveal;
mod focus_reveal_turns;
mod frame_inspection;
mod hit_paint_order;
mod inline_footer;
mod input;
mod input_caret;
mod input_stream_corpus;
mod media_payload;
mod oversized_text;
mod picture_limit;
mod pictures_ahead;
mod presentation_baseline;
mod queue;
mod recovery_output;
mod recovery_state;
mod rendering;
mod rich_residency;
mod scroll_commit;
mod style_inspection;
pub(super) mod support;

mod prelude {
    pub(super) use std::{
        collections::BTreeSet,
        panic::{AssertUnwindSafe, catch_unwind},
        sync::{
            Arc, Barrier, Mutex,
            atomic::{AtomicBool, AtomicU64, Ordering},
        },
    };

    pub(super) use crate::{BindingError, BindingErrorKind, NativeSession};
    pub(super) use napi::{Error as NapiError, Status};
    pub(super) use sytui_engine::{
        CustomSurfaceCellInput, CustomSurfaceLimits, CustomSurfacePoint, CustomSurfaceRect,
        CustomSurfaceRenderInput, DEFAULT_UNICODE_PROFILE, Engine, LayoutPlacement, LayoutRect,
        LayoutResult, LayoutScroll, LayoutSize, LayoutViewport,
    };
    pub(super) use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, EventBatch, HostHandle, MAX_PENDING_COMMITS,
        MAX_TEXT_BYTES, Mutation, MutationBatch, NodeGeneration, NodeId, PropertyValue,
        SemanticEvent, SessionId, TransactionId,
    };
}
