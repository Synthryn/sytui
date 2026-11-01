mod authoring;
mod basic;
mod input;
mod input_caret;
mod queue;
mod recovery_output;
mod recovery_state;
mod rendering;
mod rich_residency;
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

    pub(super) use crate::custom_paint::NativeCustomPaintMutation;
    pub(super) use crate::{BindingError, BindingErrorKind, NativeSession};
    pub(super) use napi::{Error as NapiError, Status};
    pub(super) use sytui_engine::{
        CustomSurfaceCellInput, CustomSurfaceLimits, CustomSurfacePoint, CustomSurfaceRect,
        CustomSurfaceRenderInput, DEFAULT_UNICODE_PROFILE, Engine, LayoutPlacement, LayoutRect,
        LayoutResult, LayoutScroll, LayoutSize, LayoutViewport,
    };
    pub(super) use sytui_protocol::{
        BoundedText, CURRENT_CUSTOM_PAINT_REVISION, CURRENT_PROTOCOL_REVISION, ClipRect,
        CustomPaintCellFallback, CustomPaintColor, CustomPaintFallback, CustomPaintNodeValue,
        CustomPaintPayload, CustomPaintSemanticRole, CustomPaintSemantics, EventBatch, HostHandle,
        MAX_PENDING_COMMITS, MAX_TEXT_BYTES, Mutation, MutationBatch, NodeGeneration, NodeId,
        PropertyValue, SemanticEvent, SessionId, TransactionId,
    };
}
