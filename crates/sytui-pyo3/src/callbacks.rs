//! Python-owned callback registration and semantic event dispatch.

use std::{
    collections::{BTreeMap, VecDeque},
    sync::{Arc, Mutex, MutexGuard, Weak},
    thread::{self, ThreadId},
};

use pyo3::{
    exceptions::{PyKeyError, PyTypeError, PyValueError},
    prelude::*,
    types::{PyAnyMethods, PyDict, PyDictMethods},
};
use sytui_protocol::{
    CommandOutcome, DiagnosticSeverity, EventBatch, EventSequence, HostHandle, KeyPhase,
    LifecycleOutcome, Modifiers, PointerButton, PointerPhase, ProtocolError, SemanticEvent,
};

use crate::{SytuiError, extract_bounded_bytes};

const MAX_CALLBACKS: usize = 4_096;
const MAX_PENDING_CALLBACKS: usize = 4_096;
const DEFAULT_MAX_PER_DISPATCH: usize = 32;
const MAX_EVENT_BYTES: usize = sytui_protocol::MAX_EVENT_BYTES as usize;

type CallbackTargetTuple = (u64, u64, u64);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct EventTarget {
    session: u64,
    node: u64,
    generation: u64,
}

impl EventTarget {
    fn from_tuple(target: CallbackTargetTuple) -> PyResult<Self> {
        if target.0 == 0 || target.1 == 0 || target.2 == 0 {
            return Err(PyValueError::new_err("callback target values must be positive integers"));
        }
        Ok(Self { session: target.0, node: target.1, generation: target.2 })
    }

    fn tuple(self) -> CallbackTargetTuple {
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

/// One immutable semantic event passed to a Python callback.
///
/// The object exposes attributes for normal Python use and a small mapping
/// interface for hosts that share event handling code with the Node adapter.
#[pyclass(frozen, module = "sytui", name = "Event")]
pub struct CallbackEvent {
    #[pyo3(get)]
    kind: String,
    #[pyo3(get)]
    sequence: u64,
    #[pyo3(get)]
    target: Option<CallbackTargetTuple>,
    #[pyo3(get)]
    token: Option<u64>,
    #[pyo3(get)]
    key: Option<String>,
    #[pyo3(get)]
    text: Option<String>,
    #[pyo3(get)]
    modifiers: Vec<String>,
    #[pyo3(get)]
    modifier_bits: u16,
    #[pyo3(get)]
    phase: Option<String>,
    #[pyo3(get)]
    pointer: Option<u64>,
    #[pyo3(get)]
    button: Option<String>,
    #[pyo3(get)]
    column: Option<i32>,
    #[pyo3(get)]
    row: Option<i32>,
    #[pyo3(get)]
    columns: Option<u16>,
    #[pyo3(get)]
    rows: Option<u16>,
    #[pyo3(get)]
    delta_column: Option<i32>,
    #[pyo3(get)]
    delta_row: Option<i32>,
    #[pyo3(get)]
    focused: Option<bool>,
    #[pyo3(get)]
    command: Option<String>,
    #[pyo3(get)]
    outcome: Option<String>,
    #[pyo3(get)]
    severity: Option<String>,
    #[pyo3(get)]
    code: Option<String>,
    #[pyo3(get)]
    detail: Option<String>,
    #[pyo3(get)]
    session: Option<u64>,
}

impl CallbackEvent {
    fn base(kind: &str, sequence: EventSequence, target: Option<HostHandle>) -> Self {
        Self {
            kind: String::from(kind),
            sequence: sequence.get(),
            target: target.map(EventTarget::from).map(EventTarget::tuple),
            token: None,
            key: None,
            text: None,
            modifiers: Vec::new(),
            modifier_bits: 0,
            phase: None,
            pointer: None,
            button: None,
            column: None,
            row: None,
            columns: None,
            rows: None,
            delta_column: None,
            delta_row: None,
            focused: None,
            command: None,
            outcome: None,
            severity: None,
            code: None,
            detail: None,
            session: None,
        }
    }

    fn from_semantic(event: SemanticEvent) -> Self {
        match event {
            SemanticEvent::Key { sequence, target, token, key, text, modifiers, phase } => {
                let mut view = Self::base("key", sequence, target);
                view.token = token.map(sytui_protocol::CallbackToken::get);
                view.key = Some(key.into_string());
                view.text = text.map(sytui_protocol::BoundedText::into_string);
                view.modifiers = modifier_names(modifiers);
                view.modifier_bits = modifiers.bits();
                view.phase = Some(key_phase(phase));
                view
            }
            SemanticEvent::Pointer {
                sequence,
                target,
                pointer,
                phase,
                button,
                column,
                row,
                delta_column,
                delta_row,
                modifiers,
            } => {
                let mut view = Self::base("pointer", sequence, target);
                view.pointer = Some(pointer.get());
                view.phase = Some(pointer_phase(phase));
                view.button = Some(pointer_button(button));
                view.column = Some(column);
                view.row = Some(row);
                view.delta_column = Some(delta_column);
                view.delta_row = Some(delta_row);
                view.modifiers = modifier_names(modifiers);
                view.modifier_bits = modifiers.bits();
                view
            }
            SemanticEvent::Resize { sequence, columns, rows } => {
                let mut view = Self::base("resize", sequence, None);
                view.columns = Some(columns);
                view.rows = Some(rows);
                view
            }
            SemanticEvent::Focus { sequence, target, focused } => {
                let mut view = Self::base("focus", sequence, target);
                view.focused = Some(focused);
                view
            }
            SemanticEvent::Command { sequence, target, token, command, outcome } => {
                let mut view = Self::base("command", sequence, target);
                view.token = Some(token.get());
                view.command = Some(command.into_string());
                view.outcome = Some(command_outcome(outcome));
                view
            }
            SemanticEvent::Diagnostic { sequence, target, severity, code, detail } => {
                let mut view = Self::base("diagnostic", sequence, target);
                view.severity = Some(diagnostic_severity(severity));
                view.code = Some(code.into_string());
                view.detail = Some(detail.into_string());
                view
            }
            SemanticEvent::Lifecycle { sequence, session, outcome, detail } => {
                let mut view = Self::base("lifecycle", sequence, None);
                view.session = Some(session.get());
                view.outcome = Some(lifecycle_outcome(outcome));
                view.detail = detail.map(sytui_protocol::BoundedText::into_string);
                view
            }
        }
    }

    fn to_dict<'py>(&self, py: Python<'py>) -> PyResult<Bound<'py, PyDict>> {
        let dict = PyDict::new(py);
        dict.set_item("kind", &self.kind)?;
        dict.set_item("sequence", self.sequence)?;
        dict.set_item("target", self.target)?;
        dict.set_item("token", self.token)?;
        dict.set_item("key", &self.key)?;
        dict.set_item("text", &self.text)?;
        dict.set_item("modifiers", &self.modifiers)?;
        dict.set_item("modifier_bits", self.modifier_bits)?;
        dict.set_item("modifierBits", self.modifier_bits)?;
        dict.set_item("phase", &self.phase)?;
        dict.set_item("pointer", self.pointer)?;
        dict.set_item("button", &self.button)?;
        dict.set_item("column", self.column)?;
        dict.set_item("row", self.row)?;
        dict.set_item("columns", self.columns)?;
        dict.set_item("rows", self.rows)?;
        dict.set_item("delta_column", self.delta_column)?;
        dict.set_item("delta_row", self.delta_row)?;
        dict.set_item("deltaColumn", self.delta_column)?;
        dict.set_item("deltaRow", self.delta_row)?;
        dict.set_item("focused", self.focused)?;
        dict.set_item("command", &self.command)?;
        dict.set_item("outcome", &self.outcome)?;
        dict.set_item("severity", &self.severity)?;
        dict.set_item("code", &self.code)?;
        dict.set_item("detail", &self.detail)?;
        dict.set_item("session", self.session)?;
        Ok(dict)
    }
}

#[pymethods]
impl CallbackEvent {
    /// Return a plain dictionary snapshot of this event.
    fn as_dict(&self, py: Python<'_>) -> PyResult<Py<PyDict>> {
        Ok(self.to_dict(py)?.unbind())
    }

    fn __getitem__(&self, key: &str, py: Python<'_>) -> PyResult<Py<PyAny>> {
        self.to_dict(py)?
            .get_item(key)?
            .map(Bound::unbind)
            .ok_or_else(|| PyKeyError::new_err(key.to_owned()))
    }

    fn get(&self, key: &str, default: Option<Py<PyAny>>, py: Python<'_>) -> PyResult<Py<PyAny>> {
        match self.to_dict(py)?.get_item(key)? {
            Some(value) => Ok(value.unbind()),
            None => Ok(default.unwrap_or_else(|| py.None())),
        }
    }

    #[expect(
        clippy::unused_self,
        reason = "The Python mapping protocol requires a bound event receiver."
    )]
    fn keys(&self) -> Vec<&'static str> {
        vec![
            "kind",
            "sequence",
            "target",
            "token",
            "key",
            "text",
            "modifiers",
            "modifier_bits",
            "phase",
            "pointer",
            "button",
            "column",
            "row",
            "columns",
            "rows",
            "delta_column",
            "delta_row",
            "focused",
            "command",
            "outcome",
            "severity",
            "code",
            "detail",
            "session",
        ]
    }
}

fn modifier_names(modifiers: Modifiers) -> Vec<String> {
    let mut names = Vec::new();
    for (bit, name) in [
        (Modifiers::SHIFT, "shift"),
        (Modifiers::ALT, "alt"),
        (Modifiers::CONTROL, "control"),
        (Modifiers::META, "meta"),
    ] {
        if modifiers.contains(bit) {
            names.push(String::from(name));
        }
    }
    names
}

fn key_phase(phase: KeyPhase) -> String {
    String::from(match phase {
        KeyPhase::Press => "press",
        KeyPhase::Repeat => "repeat",
        KeyPhase::Release => "release",
    })
}

fn pointer_phase(phase: PointerPhase) -> String {
    String::from(match phase {
        PointerPhase::Cancel => "cancel",
        PointerPhase::Move => "move",
        PointerPhase::Press => "press",
        PointerPhase::Release => "release",
        PointerPhase::Wheel => "wheel",
    })
}

fn pointer_button(button: PointerButton) -> String {
    String::from(match button {
        PointerButton::None => "none",
        PointerButton::Primary => "primary",
        PointerButton::Middle => "middle",
        PointerButton::Secondary => "secondary",
    })
}

fn command_outcome(outcome: CommandOutcome) -> String {
    String::from(match outcome {
        CommandOutcome::Accepted => "accepted",
        CommandOutcome::Rejected => "rejected",
        CommandOutcome::Cancelled => "cancelled",
    })
}

fn diagnostic_severity(severity: DiagnosticSeverity) -> String {
    String::from(match severity {
        DiagnosticSeverity::Info => "info",
        DiagnosticSeverity::Warning => "warning",
        DiagnosticSeverity::Error => "error",
    })
}

fn lifecycle_outcome(outcome: LifecycleOutcome) -> String {
    String::from(match outcome {
        LifecycleOutcome::OpenStarted => "open-started",
        LifecycleOutcome::OpenCompleted => "open-completed",
        LifecycleOutcome::CloseStarted => "close-started",
        LifecycleOutcome::CloseCompleted => "close-completed",
        LifecycleOutcome::Desynchronized => "desynchronized",
        LifecycleOutcome::Disposed => "disposed",
    })
}

struct CallbackEntry {
    callback: Py<PyAny>,
    target: Option<EventTarget>,
}

struct CallbackWork {
    token: u64,
    target: Option<EventTarget>,
    event: SemanticEvent,
}

pub(crate) struct CallbackState {
    owner: ThreadId,
    entries: BTreeMap<u64, CallbackEntry>,
    queue: VecDeque<CallbackWork>,
    next_token: u64,
    max_callbacks: usize,
    max_pending: usize,
    max_per_dispatch: usize,
    closed: bool,
    last_error: Option<String>,
}

pub(crate) type SharedCallbackState = Arc<Mutex<CallbackState>>;

impl CallbackState {
    fn new(
        max_callbacks: usize,
        max_pending: usize,
        max_per_dispatch: usize,
    ) -> SharedCallbackState {
        Arc::new(Mutex::new(Self {
            owner: thread::current().id(),
            entries: BTreeMap::new(),
            queue: VecDeque::new(),
            next_token: 1,
            max_callbacks,
            max_pending,
            max_per_dispatch,
            closed: false,
            last_error: None,
        }))
    }
}

fn lock_state(state: &SharedCallbackState) -> PyResult<MutexGuard<'_, CallbackState>> {
    state.lock().map_err(|_| SytuiError::new_err("callback registry lock is poisoned"))
}

fn ensure_owner(state: &CallbackState) -> PyResult<()> {
    if state.owner == thread::current().id() {
        Ok(())
    } else {
        Err(SytuiError::new_err(
            "callback dispatch must run on the registry's owning Python thread",
        ))
    }
}

fn ensure_open(state: &CallbackState) -> PyResult<()> {
    if state.closed { Err(SytuiError::new_err("callback registry is closed")) } else { Ok(()) }
}

fn bounded_limit(value: usize, maximum: usize, name: &str) -> PyResult<usize> {
    if value == 0 || value > maximum {
        return Err(PyValueError::new_err(format!(
            "{name} must be a positive integer no greater than {maximum}"
        )));
    }
    Ok(value)
}

/// Result of one bounded callback enqueue or dispatch operation.
#[pyclass(frozen, module = "sytui")]
pub struct DispatchReport {
    #[pyo3(get)]
    accepted: usize,
    #[pyo3(get)]
    queued: usize,
    #[pyo3(get)]
    dropped: usize,
    #[pyo3(get)]
    ignored: usize,
    #[pyo3(get)]
    dispatched: usize,
    #[pyo3(get)]
    errors: usize,
    #[pyo3(get)]
    pending: usize,
    #[pyo3(get)]
    last_error: Option<String>,
}

impl DispatchReport {
    fn new(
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

    fn combine(left: Self, right: Self) -> Self {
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
    state: SharedCallbackState,
    owned: bool,
}

impl CallbackRegistry {
    pub(crate) fn new_for_session() -> SharedCallbackState {
        CallbackState::new(MAX_CALLBACKS, MAX_PENDING_CALLBACKS, DEFAULT_MAX_PER_DISPATCH)
    }

    pub(crate) fn from_state(state: SharedCallbackState) -> Self {
        Self { state, owned: false }
    }

    pub(crate) fn close_state(state: &SharedCallbackState) {
        if let Ok(mut state) = state.lock() {
            state.closed = true;
            state.queue.clear();
            state.entries.clear();
            state.last_error = None;
        }
    }

    fn register_inner(
        &self,
        callback: &Bound<'_, PyAny>,
        target: Option<CallbackTargetTuple>,
        requested_token: Option<u64>,
    ) -> PyResult<CallbackHandle> {
        if !callback.is_callable() {
            return Err(PyTypeError::new_err("callback handler must be callable"));
        }
        let target = target.map(EventTarget::from_tuple).transpose()?;
        let mut state = lock_state(&self.state)?;
        ensure_owner(&state)?;
        ensure_open(&state)?;
        let token = match requested_token {
            Some(token) => {
                if token == 0 {
                    return Err(PyValueError::new_err("callback token must be positive"));
                }
                token
            }
            None => allocate_token(&mut state)?,
        };
        if !state.entries.contains_key(&token) && state.entries.len() >= state.max_callbacks {
            return Err(PyValueError::new_err(format!(
                "callback registry limit {} was exceeded",
                state.max_callbacks
            )));
        }
        state.entries.insert(token, CallbackEntry { callback: callback.clone().unbind(), target });
        state.queue.retain(|work| work.token != token);
        Ok(CallbackHandle { token, state: Arc::downgrade(&self.state) })
    }

    fn enqueue_object(&self, object: &Bound<'_, PyAny>) -> PyResult<DispatchReport> {
        let bytes = extract_bounded_bytes(object, MAX_EVENT_BYTES, "event batch")?;
        let batch = EventBatch::decode(bytes.as_ref()).map_err(event_error)?;
        let mut state = lock_state(&self.state)?;
        ensure_open(&state)?;
        let mut accepted = 0;
        let mut dropped = 0;
        let mut ignored = 0;
        for event in batch.events() {
            let Some((token, target)) = callback_info(event) else {
                ignored += 1;
                continue;
            };
            let Some(entry) = state.entries.get(&token) else {
                ignored += 1;
                continue;
            };
            if !matches_target(entry.target, target) {
                ignored += 1;
                continue;
            }
            if state.queue.len() >= state.max_pending {
                dropped += 1;
                continue;
            }
            state.queue.push_back(CallbackWork { token, target, event: event.clone() });
            accepted += 1;
        }
        Ok(DispatchReport::new(&state, accepted, dropped, ignored, 0, 0))
    }

    fn dispatch_inner(&self, py: Python<'_>, maximum: Option<usize>) -> PyResult<DispatchReport> {
        let limit = {
            let state = lock_state(&self.state)?;
            ensure_owner(&state)?;
            ensure_open(&state)?;
            maximum.unwrap_or(state.max_per_dispatch).min(state.max_per_dispatch)
        };
        let mut ignored = 0;
        let mut dispatched = 0;
        let mut errors = 0;
        while dispatched < limit {
            let work = {
                let mut state = lock_state(&self.state)?;
                let Some(work) = state.queue.pop_front() else { break };
                let Some(entry) = state.entries.get(&work.token) else {
                    ignored += 1;
                    continue;
                };
                if !matches_target(entry.target, work.target) {
                    ignored += 1;
                    continue;
                }
                (entry.callback.clone_ref(py), work.event)
            };
            let event = match Py::new(py, CallbackEvent::from_semantic(work.1)) {
                Ok(event) => event,
                Err(error) => {
                    errors += 1;
                    remember_error(&self.state, error.to_string());
                    continue;
                }
            };
            dispatched += 1;
            if let Err(error) = work.0.call1(py, (event,)) {
                errors += 1;
                remember_error(&self.state, error.to_string());
            }
        }
        let state = lock_state(&self.state)?;
        Ok(DispatchReport::new(&state, 0, 0, ignored, dispatched, errors))
    }

    fn dispatch_events_inner(
        &self,
        bytes: &Bound<'_, PyAny>,
        maximum: Option<usize>,
        py: Python<'_>,
    ) -> PyResult<DispatchReport> {
        let state = lock_state(&self.state)?;
        ensure_owner(&state)?;
        drop(state);
        let admitted = self.enqueue_object(bytes)?;
        let dispatched = self.dispatch_inner(py, maximum)?;
        Ok(DispatchReport::combine(admitted, dispatched))
    }

    pub(crate) fn register_from_session(
        &self,
        callback: &Bound<'_, PyAny>,
        target: Option<CallbackTargetTuple>,
    ) -> PyResult<CallbackHandle> {
        self.register_inner(callback, target, None)
    }

    pub(crate) fn register_with_token_from_session(
        &self,
        token: u64,
        callback: &Bound<'_, PyAny>,
        target: Option<CallbackTargetTuple>,
    ) -> PyResult<CallbackHandle> {
        self.register_inner(callback, target, Some(token))
    }

    pub(crate) fn unregister_from_session(&self, token: u64) -> bool {
        unregister_token(&self.state, token)
    }

    pub(crate) fn dispatch_from_session(
        &self,
        py: Python<'_>,
        maximum: Option<usize>,
    ) -> PyResult<DispatchReport> {
        self.dispatch_inner(py, maximum)
    }

    pub(crate) fn dispatch_events_from_session(
        &self,
        bytes: &Bound<'_, PyAny>,
        maximum: Option<usize>,
        py: Python<'_>,
    ) -> PyResult<DispatchReport> {
        let state = lock_state(&self.state)?;
        ensure_owner(&state)?;
        drop(state);
        let admitted = self.enqueue_object(bytes)?;
        let dispatched = self.dispatch_inner(py, maximum)?;
        Ok(DispatchReport::combine(admitted, dispatched))
    }
}

impl Drop for CallbackRegistry {
    fn drop(&mut self) {
        if self.owned {
            Self::close_state(&self.state);
        }
    }
}

#[pymethods]
impl CallbackRegistry {
    #[new]
    #[pyo3(signature = (max_callbacks=MAX_CALLBACKS, max_pending=MAX_PENDING_CALLBACKS, max_per_dispatch=DEFAULT_MAX_PER_DISPATCH))]
    fn new(max_callbacks: usize, max_pending: usize, max_per_dispatch: usize) -> PyResult<Self> {
        let max_callbacks = bounded_limit(max_callbacks, MAX_CALLBACKS, "max_callbacks")?;
        let max_pending = bounded_limit(max_pending, MAX_PENDING_CALLBACKS, "max_pending")?;
        let max_per_dispatch =
            bounded_limit(max_per_dispatch, MAX_PENDING_CALLBACKS, "max_per_dispatch")?;
        Ok(Self {
            state: CallbackState::new(max_callbacks, max_pending, max_per_dispatch),
            owned: true,
        })
    }

    /// Register a callback and return its opaque token handle.
    #[pyo3(signature = (callback, target=None))]
    fn register(
        &self,
        callback: &Bound<'_, PyAny>,
        target: Option<CallbackTargetTuple>,
    ) -> PyResult<CallbackHandle> {
        self.register_inner(callback, target, None)
    }

    /// Register a callback using a token already embedded in a mutation tree.
    #[pyo3(signature = (token, callback, target=None))]
    fn register_with_token(
        &self,
        token: u64,
        callback: &Bound<'_, PyAny>,
        target: Option<CallbackTargetTuple>,
    ) -> PyResult<CallbackHandle> {
        self.register_inner(callback, target, Some(token))
    }

    #[pyo3(signature = (token, callback, target=None))]
    fn register_token(
        &self,
        token: u64,
        callback: &Bound<'_, PyAny>,
        target: Option<CallbackTargetTuple>,
    ) -> PyResult<CallbackHandle> {
        self.register_inner(callback, target, Some(token))
    }

    #[pyo3(signature = (callback, target=None))]
    fn register_callback(
        &self,
        callback: &Bound<'_, PyAny>,
        target: Option<CallbackTargetTuple>,
    ) -> PyResult<CallbackHandle> {
        self.register_inner(callback, target, None)
    }

    /// Remove a callback and all queued events for its token.
    fn unregister(&self, token: u64) -> bool {
        unregister_token(&self.state, token)
    }

    fn unregister_callback(&self, token: u64) -> bool {
        unregister_token(&self.state, token)
    }

    fn cancel(&self, token: u64) -> bool {
        unregister_token(&self.state, token)
    }

    /// Admit one complete semantic event batch without invoking Python.
    fn enqueue(&self, bytes: &Bound<'_, PyAny>) -> PyResult<DispatchReport> {
        self.enqueue_object(bytes)
    }

    fn enqueue_events(&self, bytes: &Bound<'_, PyAny>) -> PyResult<DispatchReport> {
        self.enqueue_object(bytes)
    }

    /// Invoke at most the configured number of callbacks on the owning thread.
    #[pyo3(signature = (maximum=None))]
    fn dispatch(&self, maximum: Option<usize>, py: Python<'_>) -> PyResult<DispatchReport> {
        self.dispatch_inner(py, maximum)
    }

    #[pyo3(signature = (maximum=None))]
    fn drain(&self, maximum: Option<usize>, py: Python<'_>) -> PyResult<DispatchReport> {
        self.dispatch_inner(py, maximum)
    }

    /// Admit and dispatch one event batch without retaining Python call frames.
    #[pyo3(signature = (bytes, maximum=None))]
    fn dispatch_events(
        &self,
        bytes: &Bound<'_, PyAny>,
        maximum: Option<usize>,
        py: Python<'_>,
    ) -> PyResult<DispatchReport> {
        self.dispatch_events_inner(bytes, maximum, py)
    }

    #[pyo3(signature = (bytes, maximum=None))]
    fn dispatch_batch(
        &self,
        bytes: &Bound<'_, PyAny>,
        maximum: Option<usize>,
        py: Python<'_>,
    ) -> PyResult<DispatchReport> {
        self.dispatch_events_inner(bytes, maximum, py)
    }

    fn close(&self) {
        Self::close_state(&self.state);
    }

    #[getter]
    fn closed(&self) -> PyResult<bool> {
        Ok(lock_state(&self.state)?.closed)
    }

    #[getter]
    fn size(&self) -> PyResult<usize> {
        Ok(lock_state(&self.state)?.entries.len())
    }

    #[getter]
    fn pending(&self) -> PyResult<usize> {
        Ok(lock_state(&self.state)?.queue.len())
    }

    #[getter]
    fn max_callbacks(&self) -> PyResult<usize> {
        Ok(lock_state(&self.state)?.max_callbacks)
    }

    #[getter]
    fn max_pending(&self) -> PyResult<usize> {
        Ok(lock_state(&self.state)?.max_pending)
    }

    #[getter]
    fn max_per_dispatch(&self) -> PyResult<usize> {
        Ok(lock_state(&self.state)?.max_per_dispatch)
    }

    #[getter]
    fn last_error(&self) -> PyResult<Option<String>> {
        Ok(lock_state(&self.state)?.last_error.clone())
    }

    fn clear_error(&self) -> PyResult<()> {
        lock_state(&self.state)?.last_error = None;
        Ok(())
    }
}

/// Opaque registration handle. Dropping it unregisters its callback.
#[pyclass(frozen, module = "sytui")]
pub struct CallbackHandle {
    token: u64,
    state: Weak<Mutex<CallbackState>>,
}

impl CallbackHandle {
    fn dispose_inner(&self) -> bool {
        self.state.upgrade().is_some_and(|state| unregister_token(&state, self.token))
    }

    pub(crate) fn is_disposed(&self) -> bool {
        self.state.upgrade().is_none_or(|state| {
            state
                .lock()
                .map_or(true, |state| state.closed || !state.entries.contains_key(&self.token))
        })
    }
}

impl Drop for CallbackHandle {
    fn drop(&mut self) {
        let _ = self.dispose_inner();
    }
}

#[pymethods]
impl CallbackHandle {
    #[getter]
    fn token(&self) -> u64 {
        self.token
    }

    #[getter]
    fn disposed(&self) -> bool {
        self.is_disposed()
    }

    fn dispose(&self) -> bool {
        self.dispose_inner()
    }

    fn cancel(&self) -> bool {
        self.dispose_inner()
    }

    fn close(&self) -> bool {
        self.dispose_inner()
    }
}

fn allocate_token(state: &mut CallbackState) -> PyResult<u64> {
    let start = state.next_token;
    let mut token = start;
    loop {
        if token != 0 && !state.entries.contains_key(&token) {
            state.next_token = token.checked_add(1).unwrap_or(1);
            return Ok(token);
        }
        token = token.checked_add(1).unwrap_or(1);
        if token == start {
            return Err(PyValueError::new_err("callback token space is exhausted"));
        }
    }
}

fn unregister_token(state: &SharedCallbackState, token: u64) -> bool {
    let Ok(mut state) = state.lock() else { return false };
    if state.entries.remove(&token).is_none() {
        return false;
    }
    state.queue.retain(|work| work.token != token);
    true
}

fn callback_info(event: &SemanticEvent) -> Option<(u64, Option<EventTarget>)> {
    match event {
        SemanticEvent::Key { token: Some(token), target, .. }
        | SemanticEvent::Command { token, target, .. } => {
            Some(((*token).get(), target.map(EventTarget::from)))
        }
        _ => None,
    }
}

fn matches_target(registered: Option<EventTarget>, event: Option<EventTarget>) -> bool {
    registered.is_none_or(|registered| Some(registered) == event)
}

fn remember_error(state: &SharedCallbackState, error: String) {
    if let Ok(mut state) = state.lock() {
        state.last_error = Some(error);
    }
}

fn event_error(error: ProtocolError) -> PyErr {
    SytuiError::new_err(format!("event.protocol: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use pyo3::types::PyBytes;
    use sytui_protocol::{BoundedText, CURRENT_PROTOCOL_REVISION, EventBatch};

    fn event_batch(events: Vec<SemanticEvent>) -> Vec<u8> {
        EventBatch::new(CURRENT_PROTOCOL_REVISION, events)
            .expect("event batch")
            .encode()
            .expect("encode")
    }

    fn key(sequence: u64, token: u64) -> SemanticEvent {
        SemanticEvent::Key {
            sequence: EventSequence::new(sequence).expect("sequence"),
            target: None,
            token: Some(sytui_protocol::CallbackToken::new(token).expect("token")),
            key: BoundedText::try_from_str("Enter", sytui_protocol::MAX_TEXT_BYTES).expect("key"),
            text: None,
            modifiers: Modifiers::empty(),
            phase: KeyPhase::Press,
        }
    }

    #[test]
    fn ordered_dispatch_is_bounded_and_dropped_handles_stop_late_events() {
        Python::initialize();
        Python::attach(|py| {
            let registry = CallbackRegistry::new(4, 4, 1).expect("registry");
            py.run(c"calls = []", None, None).expect("locals");
            let calls = py.eval(c"calls", None, None).expect("calls");
            let callback = py
                .eval(c"lambda event: calls.append(event.sequence)", None, None)
                .expect("callback");
            let handle = registry.register(&callback, None).expect("register");
            let bytes = event_batch(vec![key(1, handle.token()), key(2, handle.token())]);
            let report = registry.enqueue(&PyBytes::new(py, &bytes).into_any()).expect("enqueue");
            assert_eq!(report.accepted, 2);
            assert_eq!(registry.dispatch(None, py).expect("dispatch").dispatched, 1);
            assert_eq!(calls.extract::<Vec<u64>>().expect("calls"), vec![1]);
            assert_eq!(registry.pending().expect("pending"), 1);
            assert!(handle.cancel());
            assert_eq!(registry.pending().expect("pending"), 0);
            assert_eq!(registry.dispatch(None, py).expect("dispatch").dispatched, 0);
        });
    }

    #[test]
    fn callback_exceptions_are_isolated_and_close_releases_entries() {
        Python::initialize();
        Python::attach(|py| {
            let registry = CallbackRegistry::new(4, 4, 4).expect("registry");
            let failing = py
                .eval(c"lambda event: (_ for _ in ()).throw(ValueError('boom'))", None, None)
                .expect("callback");
            let handle = registry.register(&failing, None).expect("register");
            let bytes = event_batch(vec![key(1, handle.token())]);
            registry.enqueue(&PyBytes::new(py, &bytes).into_any()).expect("enqueue");
            let report = registry.dispatch(None, py).expect("dispatch");
            assert_eq!(report.errors, 1);
            assert!(registry.last_error().expect("error").is_some());
            registry.close();
            assert!(handle.disposed());
            assert_eq!(registry.size().expect("size"), 0);
            assert_eq!(registry.pending().expect("pending"), 0);
        });
    }

    #[test]
    fn event_view_supports_attributes_and_mapping_access() {
        Python::initialize();
        Python::attach(|py| {
            let event = CallbackEvent::from_semantic(key(3, 9));
            assert_eq!(event.kind, "key");
            assert_eq!(event.sequence, 3);
            let value = event.__getitem__("key", py).expect("key");
            assert_eq!(value.extract::<String>(py).expect("text"), "Enter");
        });
    }
}
