//! Python-owned callback registration and semantic event dispatch.

const MAX_CALLBACKS: usize = 4_096;
const MAX_PENDING_CALLBACKS: usize = 4_096;
const DEFAULT_MAX_PER_DISPATCH: usize = 32;
const MAX_EVENT_BYTES: usize = sytui_protocol::MAX_EVENT_BYTES as usize;

type CallbackTargetTuple = (u64, u64, u64);

mod conversion;
mod dispatch;
mod model;
mod registry;
mod validation;

use conversion::resequence_event;
use model::{AsyncioScheduler, CallbackEntry, CallbackWork, EventTarget, StagedCallbackEntry};
pub use model::{
    CallbackEvent, CallbackHandle, CallbackRegistry, CallbackReservation, DispatchReport,
};
pub(crate) use model::{CallbackState, SharedCallbackState};
use validation::{
    asyncio_schedule_error, begin_asyncio_dispatch, bounded_limit, cancel_asyncio_handle,
    cancel_asyncio_handle_on_loop, clear_state_with_python, close_awaitable, ensure_open,
    ensure_owner, ensure_sync_callback, event_error, lock_state, running_asyncio_loop,
    validate_asyncio_loop,
};
pub(crate) use validation::{clear_state, traverse_state};
