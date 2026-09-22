use super::CallbackTargetTuple;
use crate::sytui_error;
use pyo3::{exceptions::PyValueError, prelude::*};
use std::{
    collections::{BTreeMap, VecDeque},
    sync::{Arc, Mutex, Weak},
    thread::{self, ThreadId},
};
use sytui_protocol::{EventSequence, HostHandle, SemanticEvent};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct EventTarget {
    session: u64,
    node: u64,
    generation: u64,
}

impl EventTarget {
    pub(super) fn from_tuple(target: CallbackTargetTuple) -> PyResult<Self> {
        if target.0 == 0 || target.1 == 0 || target.2 == 0 {
            return Err(PyValueError::new_err("callback target values must be positive integers"));
        }
        Ok(Self { session: target.0, node: target.1, generation: target.2 })
    }

    pub(super) fn tuple(self) -> CallbackTargetTuple {
        (self.session, self.node, self.generation)
    }
}

impl From<HostHandle> for EventTarget {
    fn from(handle: HostHandle) -> Self {
        Self {
            session: handle.session().get(),
            node: handle.node().get(),
            generation: handle.generation().get(),
        }
    }
}

#[pyclass(frozen, module = "sytui", name = "Event")]
pub struct CallbackEvent {
    #[pyo3(get)]
    pub(super) kind: String,
    #[pyo3(get)]
    pub(super) sequence: u64,
    #[pyo3(get)]
    pub(super) target: Option<CallbackTargetTuple>,
    #[pyo3(get)]
    pub(super) token: Option<u64>,
    #[pyo3(get)]
    pub(super) key: Option<String>,
    #[pyo3(get)]
    pub(super) text: Option<String>,
    #[pyo3(get)]
    pub(super) modifiers: Vec<String>,
    #[pyo3(get)]
    pub(super) modifier_bits: u16,
    #[pyo3(get)]
    pub(super) phase: Option<String>,
    #[pyo3(get)]
    pub(super) pointer: Option<u64>,
    #[pyo3(get)]
    pub(super) button: Option<String>,
    #[pyo3(get)]
    pub(super) column: Option<i32>,
    #[pyo3(get)]
    pub(super) row: Option<i32>,
    #[pyo3(get)]
    pub(super) columns: Option<u16>,
    #[pyo3(get)]
    pub(super) rows: Option<u16>,
    #[pyo3(get)]
    pub(super) delta_column: Option<i32>,
    #[pyo3(get)]
    pub(super) delta_row: Option<i32>,
    #[pyo3(get)]
    pub(super) focused: Option<bool>,
    #[pyo3(get)]
    pub(super) command: Option<String>,
    #[pyo3(get)]
    pub(super) outcome: Option<String>,
    #[pyo3(get)]
    pub(super) severity: Option<String>,
    #[pyo3(get)]
    pub(super) code: Option<String>,
    #[pyo3(get)]
    pub(super) detail: Option<String>,
    #[pyo3(get)]
    pub(super) session: Option<u64>,
}

pub(super) struct CallbackEntry {
    pub(super) callback: Py<PyAny>,
    pub(super) target: Option<EventTarget>,
    pub(super) registration: Arc<()>,
}

pub(super) struct StagedCallbackEntry {
    pub(super) callback: Py<PyAny>,
    pub(super) target: Option<EventTarget>,
    pub(super) registration: Arc<()>,
    pub(super) replaces_token: u64,
    pub(super) replaces_registration: Arc<()>,
}

pub(super) struct CallbackWork {
    pub(super) token: u64,
    pub(super) target: Option<EventTarget>,
    pub(super) registration: Arc<()>,
    pub(super) event: SemanticEvent,
}

pub(super) struct AsyncioScheduler {
    pub(super) event_loop: Py<PyAny>,
    pub(super) scheduled: Option<Py<PyAny>>,
    pub(super) scheduling: bool,
    pub(super) generation: u64,
}

pub(crate) struct CallbackState {
    pub(super) owner: ThreadId,
    pub(super) entries: BTreeMap<u64, CallbackEntry>,
    pub(super) staged: BTreeMap<u64, StagedCallbackEntry>,
    pub(super) queue: VecDeque<CallbackWork>,
    pub(super) next_token: u64,
    pub(super) next_sequence: u64,
    pub(super) max_callbacks: usize,
    pub(super) max_pending: usize,
    pub(super) max_per_dispatch: usize,
    pub(super) closed: bool,
    pub(super) dispatching: bool,
    pub(super) last_error: Option<String>,
    pub(super) last_events: Vec<SemanticEvent>,
    pub(super) focus_seen: bool,
    pub(super) focused_target: Option<EventTarget>,
    pub(super) asyncio: Option<AsyncioScheduler>,
    pub(super) next_asyncio_generation: u64,
}

pub(crate) type SharedCallbackState = Arc<Mutex<CallbackState>>;

impl CallbackState {
    pub(super) fn new(
        max_callbacks: usize,
        max_pending: usize,
        max_per_dispatch: usize,
    ) -> SharedCallbackState {
        Arc::new(Mutex::new(Self {
            owner: thread::current().id(),
            entries: BTreeMap::new(),
            staged: BTreeMap::new(),
            queue: VecDeque::new(),
            next_token: 1,
            next_sequence: 1,
            max_callbacks,
            max_pending,
            max_per_dispatch,
            closed: false,
            dispatching: false,
            last_error: None,
            last_events: Vec::new(),
            focus_seen: false,
            focused_target: None,
            asyncio: None,
            next_asyncio_generation: 0,
        }))
    }

    pub(super) fn reserve_sequence(&mut self) -> PyResult<EventSequence> {
        let sequence = EventSequence::new(self.next_sequence).map_err(|_| {
            sytui_error("event.sequence_exhausted", "event sequence space is exhausted")
        })?;
        self.next_sequence = self.next_sequence.checked_add(1).ok_or_else(|| {
            sytui_error("event.sequence_exhausted", "event sequence space is exhausted")
        })?;
        Ok(sequence)
    }

    pub(super) fn observe_sequence(&mut self, sequence: EventSequence) {
        if sequence.get() >= self.next_sequence {
            self.next_sequence = sequence.get().saturating_add(1);
        }
    }
}

/// Result of one bounded callback enqueue or dispatch operation.
#[pyclass(frozen, module = "sytui")]
pub struct DispatchReport {
    #[pyo3(get)]
    pub(super) accepted: usize,
    #[pyo3(get)]
    pub(super) queued: usize,
    #[pyo3(get)]
    pub(super) dropped: usize,
    #[pyo3(get)]
    pub(super) ignored: usize,
    #[pyo3(get)]
    pub(super) dispatched: usize,
    #[pyo3(get)]
    pub(super) errors: usize,
    #[pyo3(get)]
    pub(super) pending: usize,
    #[pyo3(get)]
    pub(super) last_error: Option<String>,
}

impl DispatchReport {
    pub(super) fn new(
        state: &CallbackState,
        accepted: usize,
        dropped: usize,
        ignored: usize,
        dispatched: usize,
        errors: usize,
    ) -> Self {
        Self {
            accepted,
            queued: state.queue.len(),
            dropped,
            ignored,
            dispatched,
            errors,
            pending: state.queue.len(),
            last_error: state.last_error.clone(),
        }
    }

    pub(super) fn combine(left: Self, right: Self) -> Self {
        Self {
            accepted: left.accepted.saturating_add(right.accepted),
            queued: right.queued,
            dropped: left.dropped.saturating_add(right.dropped),
            ignored: left.ignored.saturating_add(right.ignored),
            dispatched: left.dispatched.saturating_add(right.dispatched),
            errors: left.errors.saturating_add(right.errors),
            pending: right.pending,
            last_error: right.last_error.or(left.last_error),
        }
    }
}

/// Python-owned callback registry for bounded semantic event batches.
///
/// Rust stores callback objects only as explicit PyO3-owned references in the
/// registry. It never invokes callbacks from a native worker thread;
/// `dispatch` must run on the thread that created the registry.
#[pyclass(module = "sytui")]
pub struct CallbackRegistry {
    pub(super) state: SharedCallbackState,
    pub(super) owned: bool,
}

/// Opaque registration handle. Dropping it unregisters its callback.
#[pyclass(frozen, module = "sytui")]
pub struct CallbackHandle {
    pub(super) token: u64,
    pub(super) state: Weak<Mutex<CallbackState>>,
    pub(super) registration: Arc<()>,
}

/// A callback replacement staged without increasing the public registry size.
#[pyclass(frozen, module = "sytui")]
pub struct CallbackReservation {
    pub(super) token: u64,
    pub(super) state: Weak<Mutex<CallbackState>>,
    pub(super) registration: Arc<()>,
}
