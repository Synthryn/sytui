//! Python-owned callback registration and semantic event dispatch.

use std::{
    collections::{BTreeMap, VecDeque},
    sync::{Arc, Mutex, MutexGuard, Weak},
    thread::{self, ThreadId},
};

use pyo3::{
    exceptions::{PyKeyError, PyTypeError, PyValueError},
    prelude::*,
    pyclass::{PyTraverseError, PyVisit},
    types::{PyAnyMethods, PyCFunction, PyDict, PyDictMethods},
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
        (Modifiers::SUPER, "super"),
        (Modifiers::HYPER, "hyper"),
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
    registration: Arc<()>,
}

struct StagedCallbackEntry {
    callback: Py<PyAny>,
    target: Option<EventTarget>,
    registration: Arc<()>,
    replaces_token: u64,
    replaces_registration: Arc<()>,
}

struct CallbackWork {
    token: u64,
    target: Option<EventTarget>,
    registration: Arc<()>,
    event: SemanticEvent,
}

struct AsyncioScheduler {
    event_loop: Py<PyAny>,
    scheduled: Option<Py<PyAny>>,
    scheduling: bool,
    generation: u64,
}

struct DispatchGuard {
    state: SharedCallbackState,
}

impl Drop for DispatchGuard {
    fn drop(&mut self) {
        if let Ok(mut state) = self.state.lock() {
            state.dispatching = false;
        }
    }
}

pub(crate) struct CallbackState {
    owner: ThreadId,
    entries: BTreeMap<u64, CallbackEntry>,
    staged: BTreeMap<u64, StagedCallbackEntry>,
    queue: VecDeque<CallbackWork>,
    next_token: u64,
    next_sequence: u64,
    max_callbacks: usize,
    max_pending: usize,
    max_per_dispatch: usize,
    closed: bool,
    dispatching: bool,
    last_error: Option<String>,
    last_events: Vec<SemanticEvent>,
    focus_seen: bool,
    focused_target: Option<EventTarget>,
    asyncio: Option<AsyncioScheduler>,
    next_asyncio_generation: u64,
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

    fn reserve_sequence(&mut self) -> PyResult<EventSequence> {
        let sequence = EventSequence::new(self.next_sequence)
            .map_err(|_| SytuiError::new_err("event sequence space is exhausted"))?;
        self.next_sequence = self
            .next_sequence
            .checked_add(1)
            .ok_or_else(|| SytuiError::new_err("event sequence space is exhausted"))?;
        Ok(sequence)
    }

    fn observe_sequence(&mut self, sequence: EventSequence) {
        if sequence.get() >= self.next_sequence {
            self.next_sequence = sequence.get().saturating_add(1);
        }
    }
}

fn lock_state(state: &SharedCallbackState) -> PyResult<MutexGuard<'_, CallbackState>> {
    state.lock().map_err(|_| SytuiError::new_err("callback registry lock is poisoned"))
}

fn cancel_asyncio_handle(py: Python<'_>, handle: &Py<PyAny>) {
    let _ = handle.bind(py).call_method0("cancel");
}

fn cancel_asyncio_handle_on_loop(py: Python<'_>, event_loop: &Py<PyAny>, handle: Py<PyAny>) {
    let callback =
        PyCFunction::new_closure(py, None, None, move |args, _kwargs| -> PyResult<Py<PyAny>> {
            let py = args.py();
            let _ = handle.bind(py).call_method0("cancel");
            Ok(py.None())
        });
    let Ok(callback) = callback else { return };
    let _ = event_loop.bind(py).call_method1("call_soon_threadsafe", (callback,));
}

fn clear_state_with_python(state: &SharedCallbackState, py: Python<'_>) {
    let (entries, staged, cancellation) = if let Ok(mut state) = state.lock() {
        state.closed = true;
        state.queue.clear();
        state.dispatching = false;
        state.last_error = None;
        state.last_events.clear();
        state.focus_seen = false;
        state.focused_target = None;
        let cancellation = state.asyncio.take().and_then(|scheduler| {
            let AsyncioScheduler { event_loop, scheduled, .. } = scheduler;
            scheduled.map(|handle| (event_loop, handle, state.owner == thread::current().id()))
        });
        (std::mem::take(&mut state.entries), std::mem::take(&mut state.staged), cancellation)
    } else {
        (BTreeMap::new(), BTreeMap::new(), None)
    };
    if let Some((event_loop, handle, owner)) = cancellation {
        if owner {
            cancel_asyncio_handle(py, &handle);
        } else {
            cancel_asyncio_handle_on_loop(py, &event_loop, handle);
        }
    }
    drop(entries);
    drop(staged);
}

#[expect(
    clippy::needless_pass_by_value,
    reason = "PyO3's __traverse__ protocol passes PyVisit by value."
)]
pub(crate) fn traverse_state(
    state: &SharedCallbackState,
    visit: PyVisit<'_>,
) -> Result<(), PyTraverseError> {
    let Ok(state) = state.lock() else { return Ok(()) };
    for entry in state.entries.values() {
        visit.call(&entry.callback)?;
    }
    for entry in state.staged.values() {
        visit.call(&entry.callback)?;
    }
    if let Some(scheduler) = &state.asyncio {
        visit.call(&scheduler.event_loop)?;
        if let Some(handle) = &scheduler.scheduled {
            visit.call(handle)?;
        }
    }
    Ok(())
}

pub(crate) fn clear_state(state: &SharedCallbackState) {
    let (entries, staged) = if let Ok(mut state) = state.lock() {
        state.closed = true;
        state.queue.clear();
        state.dispatching = false;
        state.last_error = None;
        state.last_events.clear();
        state.focus_seen = false;
        state.focused_target = None;
        state.asyncio = None;
        (std::mem::take(&mut state.entries), std::mem::take(&mut state.staged))
    } else {
        (BTreeMap::new(), BTreeMap::new())
    };
    drop(entries);
    drop(staged);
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

fn running_asyncio_loop(py: Python<'_>) -> PyResult<Py<PyAny>> {
    let asyncio = py.import("asyncio")?;
    let loop_object = asyncio.getattr("get_running_loop")?.call0().map_err(|_| {
        SytuiError::new_err("runtime.asyncio: no running event loop; pass a running loop")
    })?;
    Ok(loop_object.unbind())
}

fn validate_asyncio_loop(py: Python<'_>, event_loop: &Py<PyAny>) -> PyResult<()> {
    let event_loop = event_loop.bind(py);
    let is_closed = event_loop
        .call_method0("is_closed")
        .and_then(|value| value.extract::<bool>())
        .map_err(|_| SytuiError::new_err("runtime.asyncio: incompatible event loop"))?;
    if is_closed {
        return Err(SytuiError::new_err("runtime.asyncio: event loop is closed"));
    }
    let is_running = event_loop
        .call_method0("is_running")
        .and_then(|value| value.extract::<bool>())
        .map_err(|_| SytuiError::new_err("runtime.asyncio: incompatible event loop"))?;
    if !is_running {
        return Err(SytuiError::new_err("runtime.asyncio: event loop is not running"));
    }
    Ok(())
}

fn begin_asyncio_dispatch(state: &SharedCallbackState, generation: u64) -> bool {
    let Ok(mut state) = state.lock() else { return false };
    if state.closed {
        return false;
    }
    let Some(scheduler) = state.asyncio.as_mut() else { return false };
    if scheduler.generation != generation {
        return false;
    }
    scheduler.scheduled = None;
    scheduler.scheduling = false;
    true
}

fn asyncio_schedule_error(
    state: &SharedCallbackState,
    py: Python<'_>,
    event_loop: &Py<PyAny>,
    generation: u64,
    error: &PyErr,
) -> PyErr {
    let is_closed = event_loop
        .bind(py)
        .call_method0("is_closed")
        .ok()
        .and_then(|value| value.extract::<bool>().ok())
        .unwrap_or(false);
    if let Ok(mut state) = state.lock() {
        if state.asyncio.as_ref().is_some_and(|scheduler| scheduler.generation == generation) {
            if let Some(scheduler) = state.asyncio.as_mut() {
                scheduler.scheduling = false;
            }
            if is_closed {
                state.asyncio = None;
            }
        }
    }
    let message = if is_closed {
        "runtime.asyncio: event loop is closed"
    } else {
        "runtime.asyncio: failed to schedule event drain"
    };
    SytuiError::new_err(format!("{message}: {error}"))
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

    fn next_asyncio_generation(state: &mut CallbackState) -> u64 {
        state.next_asyncio_generation = state.next_asyncio_generation.wrapping_add(1);
        if state.next_asyncio_generation == 0 {
            state.next_asyncio_generation = 1;
        }
        state.next_asyncio_generation
    }

    fn schedule_asyncio_inner(&self, py: Python<'_>, maximum: Option<usize>) -> PyResult<bool> {
        if maximum == Some(0) {
            return Ok(false);
        }
        let (event_loop, generation) = {
            let mut state = lock_state(&self.state)?;
            ensure_open(&state)?;
            let generation = Self::next_asyncio_generation(&mut state);
            if state.queue.is_empty() {
                return Ok(false);
            }
            let Some(scheduler) = state.asyncio.as_mut() else { return Ok(false) };
            if scheduler.scheduled.is_some() || scheduler.scheduling {
                return Ok(false);
            }
            scheduler.scheduling = true;
            scheduler.generation = generation;
            (scheduler.event_loop.clone_ref(py), generation)
        };

        let state = Arc::downgrade(&self.state);
        let callback = PyCFunction::new_closure(
            py,
            None,
            None,
            move |args, _kwargs| -> PyResult<Py<PyAny>> {
                let py = args.py();
                let Some(state) = state.upgrade() else { return Ok(py.None()) };
                if !begin_asyncio_dispatch(&state, generation) {
                    return Ok(py.None());
                }
                let registry = CallbackRegistry::from_state(Arc::clone(&state));
                match registry.dispatch_inner(py, maximum) {
                    Ok(_) => {
                        if let Err(error) = registry.schedule_asyncio_inner(py, maximum) {
                            remember_error(&state, error.to_string());
                        }
                    }
                    Err(error) => remember_error(&state, error.to_string()),
                }
                Ok(py.None())
            },
        )?;

        let handle = match event_loop.bind(py).call_method1("call_soon_threadsafe", (callback,)) {
            Ok(handle) => handle.unbind(),
            Err(error) => {
                return Err(asyncio_schedule_error(
                    &self.state,
                    py,
                    &event_loop,
                    generation,
                    &error,
                ));
            }
        };

        let installed = if let Ok(mut state) = self.state.lock() {
            if state.closed {
                false
            } else if let Some(scheduler) = state.asyncio.as_mut() {
                if scheduler.generation == generation && scheduler.scheduling {
                    scheduler.scheduling = false;
                    scheduler.scheduled = Some(handle.clone_ref(py));
                    true
                } else {
                    false
                }
            } else {
                false
            }
        } else {
            false
        };
        if !installed {
            let owner = match self.state.lock() {
                Ok(state) => state.owner,
                Err(_) => thread::current().id(),
            };
            if owner == thread::current().id() {
                cancel_asyncio_handle(py, &handle);
            } else {
                cancel_asyncio_handle_on_loop(py, &event_loop, handle);
            }
        }
        Ok(installed)
    }

    fn enable_asyncio_inner(
        &self,
        py: Python<'_>,
        loop_object: Option<&Bound<'_, PyAny>>,
    ) -> PyResult<()> {
        let current_loop = running_asyncio_loop(py)?;
        let event_loop = match loop_object {
            Some(event_loop) if !event_loop.is(current_loop.bind(py)) => {
                return Err(SytuiError::new_err(
                    "runtime.asyncio: supplied loop is not the current running loop",
                ));
            }
            Some(event_loop) => event_loop.clone().unbind(),
            None => current_loop,
        };
        validate_asyncio_loop(py, &event_loop)?;

        let old_handle = {
            let mut state = lock_state(&self.state)?;
            ensure_owner(&state)?;
            ensure_open(&state)?;
            let old_handle = state.asyncio.take().and_then(|scheduler| scheduler.scheduled);
            let generation = Self::next_asyncio_generation(&mut state);
            state.asyncio = Some(AsyncioScheduler {
                event_loop,
                scheduled: None,
                scheduling: false,
                generation,
            });
            old_handle
        };
        if let Some(handle) = old_handle {
            cancel_asyncio_handle(py, &handle);
        }
        let _ = self.schedule_asyncio_inner(py, None)?;
        Ok(())
    }

    fn disable_asyncio_inner(&self, py: Python<'_>) -> PyResult<bool> {
        let (was_enabled, handle) = {
            let mut state = lock_state(&self.state)?;
            ensure_owner(&state)?;
            ensure_open(&state)?;
            let scheduler = state.asyncio.take();
            (scheduler.is_some(), scheduler.and_then(|scheduler| scheduler.scheduled))
        };
        if let Some(handle) = handle {
            cancel_asyncio_handle(py, &handle);
        }
        Ok(was_enabled)
    }

    pub(crate) fn close_state(state: &SharedCallbackState) {
        clear_state(state);
    }

    pub(crate) fn close_state_with_python(state: &SharedCallbackState, py: Python<'_>) {
        clear_state_with_python(state, py);
    }

    pub(crate) fn enable_asyncio_from_session(
        &self,
        loop_object: Option<&Bound<'_, PyAny>>,
        py: Python<'_>,
    ) -> PyResult<()> {
        self.enable_asyncio_inner(py, loop_object)
    }

    pub(crate) fn disable_asyncio_from_session(&self, py: Python<'_>) -> PyResult<bool> {
        self.disable_asyncio_inner(py)
    }

    pub(crate) fn asyncio_enabled_from_session(&self) -> PyResult<bool> {
        Ok(lock_state(&self.state)?.asyncio.is_some())
    }

    pub(crate) fn schedule_asyncio_from_session(
        &self,
        maximum: Option<usize>,
        py: Python<'_>,
    ) -> PyResult<bool> {
        if maximum == Some(0) {
            return Ok(false);
        }
        if lock_state(&self.state)?.asyncio.is_none() {
            self.enable_asyncio_inner(py, None)?;
        }
        self.schedule_asyncio_inner(py, maximum)
    }

    fn stage_replacement_inner(
        &self,
        replaces_token: u64,
        token: u64,
        callback: &Bound<'_, PyAny>,
        target: Option<CallbackTargetTuple>,
    ) -> PyResult<CallbackReservation> {
        if !callback.is_callable() {
            return Err(PyTypeError::new_err("callback handler must be callable"));
        }
        ensure_sync_callback(callback)?;
        if replaces_token == 0 || token == 0 {
            return Err(PyValueError::new_err("callback token must be positive"));
        }
        if replaces_token == token {
            return Err(PyValueError::new_err("callback replacement token must differ"));
        }
        let target = target.map(EventTarget::from_tuple).transpose()?;
        let mut state = lock_state(&self.state)?;
        ensure_owner(&state)?;
        ensure_open(&state)?;
        let Some(old_registration) =
            state.entries.get(&replaces_token).map(|entry| Arc::clone(&entry.registration))
        else {
            return Err(PyValueError::new_err("callback replacement target is not registered"));
        };
        if state.entries.contains_key(&token) || state.staged.contains_key(&token) {
            return Err(PyValueError::new_err("callback token is already registered"));
        }
        if state.staged.values().any(|entry| entry.replaces_token == replaces_token) {
            return Err(PyValueError::new_err("callback replacement is already staged"));
        }
        let registration = Arc::new(());
        state.staged.insert(
            token,
            StagedCallbackEntry {
                callback: callback.clone().unbind(),
                target,
                registration: Arc::clone(&registration),
                replaces_token,
                replaces_registration: old_registration,
            },
        );
        Ok(CallbackReservation { token, state: Arc::downgrade(&self.state), registration })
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
        ensure_sync_callback(callback)?;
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
        if state.entries.contains_key(&token) || state.staged.contains_key(&token) {
            return Err(PyValueError::new_err("callback token is already registered"));
        }
        let registration = Arc::new(());
        state.entries.insert(
            token,
            CallbackEntry {
                callback: callback.clone().unbind(),
                target,
                registration: Arc::clone(&registration),
            },
        );
        drop(state);
        Ok(CallbackHandle { token, state: Arc::downgrade(&self.state), registration })
    }

    fn enqueue_object(&self, object: &Bound<'_, PyAny>) -> PyResult<DispatchReport> {
        let bytes = extract_bounded_bytes(object, MAX_EVENT_BYTES, "event batch")?;
        let batch = EventBatch::decode(bytes.as_ref()).map_err(event_error)?;
        self.enqueue_batch(&batch, object.py())
    }

    fn enqueue_batch(&self, batch: &EventBatch, py: Python<'_>) -> PyResult<DispatchReport> {
        let (report, accepted) = {
            let mut state = lock_state(&self.state)?;
            ensure_open(&state)?;
            state.last_events.clear();
            let mut accepted = 0;
            let mut dropped = 0;
            let mut ignored = 0;
            for event in batch.events() {
                state.observe_sequence(event.sequence());
                if let SemanticEvent::Focus { target, focused, .. } = event {
                    state.focus_seen = true;
                    state.focused_target =
                        if *focused { (*target).map(EventTarget::from) } else { None };
                }
                let callbacks = callback_info(&state, event);
                if callbacks.is_empty() {
                    ignored += 1;
                    continue;
                }
                for (token, target, registration) in callbacks {
                    let Some(entry) = state.entries.get(&token) else {
                        ignored += 1;
                        continue;
                    };
                    if !matches_target(entry.target, target)
                        || !Arc::ptr_eq(&entry.registration, &registration)
                    {
                        ignored += 1;
                        continue;
                    }
                    if state.queue.len() >= state.max_pending {
                        dropped += 1;
                        continue;
                    }
                    state.queue.push_back(CallbackWork {
                        token,
                        target,
                        registration,
                        event: event.clone(),
                    });
                    state.last_events.push(event.clone());
                    accepted += 1;
                }
            }
            let report = DispatchReport::new(&state, accepted, dropped, ignored, 0, 0);
            (report, accepted)
        };
        if accepted > 0 {
            if let Err(error) = self.schedule_asyncio_inner(py, None) {
                remember_error(&self.state, error.to_string());
            }
        }
        Ok(report)
    }

    fn dispatch_inner(&self, py: Python<'_>, maximum: Option<usize>) -> PyResult<DispatchReport> {
        let limit = {
            let mut state = lock_state(&self.state)?;
            ensure_owner(&state)?;
            ensure_open(&state)?;
            if state.dispatching {
                return Err(SytuiError::new_err("callback dispatch is already active"));
            }
            state.dispatching = true;
            maximum.unwrap_or(state.max_per_dispatch).min(state.max_per_dispatch)
        };
        let _dispatch_guard = DispatchGuard { state: Arc::clone(&self.state) };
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
                if !matches_target(entry.target, work.target)
                    || !Arc::ptr_eq(&entry.registration, &work.registration)
                {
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
            match work.0.call1(py, (event,)) {
                Ok(result) => match close_awaitable(py, result.bind(py)) {
                    Ok(true) => {
                        errors += 1;
                        remember_error(
                            &self.state,
                            String::from(
                                "callback returned an awaitable; async callbacks are unsupported",
                            ),
                        );
                    }
                    Ok(false) => {}
                    Err(error) => {
                        errors += 1;
                        remember_error(&self.state, error.to_string());
                    }
                },
                Err(error) => {
                    errors += 1;
                    remember_error(&self.state, error.to_string());
                }
            }
        }
        let state = lock_state(&self.state)?;
        Ok(DispatchReport::new(&state, 0, 0, ignored, dispatched, errors))
    }

    pub(crate) fn dispatch_events_with_sequence_from_session(
        &self,
        object: &Bound<'_, PyAny>,
        maximum: Option<usize>,
        py: Python<'_>,
    ) -> PyResult<DispatchReport> {
        let bytes = extract_bounded_bytes(object, MAX_EVENT_BYTES, "event batch")?;
        let batch = EventBatch::decode(bytes.as_ref()).map_err(event_error)?;
        let events = {
            let mut state = lock_state(&self.state)?;
            ensure_owner(&state)?;
            ensure_open(&state)?;
            batch
                .events()
                .iter()
                .map(|event| {
                    state.reserve_sequence().map(|sequence| resequence_event(event, sequence))
                })
                .collect::<PyResult<Vec<_>>>()?
        };
        let batch = EventBatch::new(batch.revision(), events).map_err(event_error)?;
        let admitted = self.enqueue_batch(&batch, py)?;
        let dispatched = self.dispatch_inner(py, maximum)?;
        Ok(DispatchReport::combine(admitted, dispatched))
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

    pub(crate) fn last_events_from_session(&self) -> PyResult<Vec<SemanticEvent>> {
        Ok(lock_state(&self.state)?.last_events.clone())
    }

    pub(crate) fn focus_from_session(&self) -> PyResult<(bool, Option<CallbackTargetTuple>)> {
        let state = lock_state(&self.state)?;
        Ok((state.focus_seen, state.focused_target.map(EventTarget::tuple)))
    }

    pub(crate) fn dispatch_from_session(
        &self,
        py: Python<'_>,
        maximum: Option<usize>,
    ) -> PyResult<DispatchReport> {
        self.dispatch_inner(py, maximum)
    }
}

fn resequence_event(event: &SemanticEvent, sequence: EventSequence) -> SemanticEvent {
    match event {
        SemanticEvent::Key { target, token, key, text, modifiers, phase, .. } => {
            SemanticEvent::Key {
                sequence,
                target: *target,
                token: *token,
                key: key.clone(),
                text: text.clone(),
                modifiers: *modifiers,
                phase: *phase,
            }
        }
        SemanticEvent::Pointer {
            target,
            pointer,
            phase,
            button,
            column,
            row,
            delta_column,
            delta_row,
            modifiers,
            ..
        } => SemanticEvent::Pointer {
            sequence,
            target: *target,
            pointer: *pointer,
            phase: *phase,
            button: *button,
            column: *column,
            row: *row,
            delta_column: *delta_column,
            delta_row: *delta_row,
            modifiers: *modifiers,
        },
        SemanticEvent::Resize { columns, rows, .. } => {
            SemanticEvent::Resize { sequence, columns: *columns, rows: *rows }
        }
        SemanticEvent::Focus { target, focused, .. } => {
            SemanticEvent::Focus { sequence, target: *target, focused: *focused }
        }
        SemanticEvent::Command { target, token, command, outcome, .. } => SemanticEvent::Command {
            sequence,
            target: *target,
            token: *token,
            command: command.clone(),
            outcome: *outcome,
        },
        SemanticEvent::Diagnostic { target, severity, code, detail, .. } => {
            SemanticEvent::Diagnostic {
                sequence,
                target: *target,
                severity: *severity,
                code: code.clone(),
                detail: detail.clone(),
            }
        }
        SemanticEvent::Lifecycle { session, outcome, detail, .. } => SemanticEvent::Lifecycle {
            sequence,
            session: *session,
            outcome: *outcome,
            detail: detail.clone(),
        },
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

    /// Stage a replacement without increasing the public callback count.
    #[pyo3(signature = (replaces_token, token, callback, target=None))]
    fn stage_replacement(
        &self,
        replaces_token: u64,
        token: u64,
        callback: &Bound<'_, PyAny>,
        target: Option<CallbackTargetTuple>,
    ) -> PyResult<CallbackReservation> {
        self.stage_replacement_inner(replaces_token, token, callback, target)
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

    /// Attach automatic bounded drains to a running asyncio event loop.
    ///
    /// When `loop` is omitted, it is resolved with
    /// `asyncio.get_running_loop()`. Native producers may then call `enqueue`
    /// from another thread; only the owning loop thread invokes callbacks.
    #[pyo3(signature = (r#loop=None))]
    fn enable_asyncio(&self, r#loop: Option<&Bound<'_, PyAny>>, py: Python<'_>) -> PyResult<()> {
        self.enable_asyncio_inner(py, r#loop)
    }

    /// Schedule one bounded drain on the attached asyncio loop.
    #[pyo3(signature = (maximum=None))]
    fn schedule_asyncio(&self, maximum: Option<usize>, py: Python<'_>) -> PyResult<bool> {
        if maximum == Some(0) {
            return Ok(false);
        }
        let configured = lock_state(&self.state)?.asyncio.is_some();
        if !configured {
            self.enable_asyncio_inner(py, None)?;
        }
        self.schedule_asyncio_inner(py, maximum)
    }

    /// Stop automatic asyncio drains and cancel a queued loop wake.
    fn disable_asyncio(&self, py: Python<'_>) -> PyResult<bool> {
        self.disable_asyncio_inner(py)
    }

    #[getter]
    fn asyncio_enabled(&self) -> PyResult<bool> {
        Ok(lock_state(&self.state)?.asyncio.is_some())
    }

    fn close(&self, py: Python<'_>) {
        Self::close_state_with_python(&self.state, py);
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

    fn __traverse__(&self, visit: PyVisit<'_>) -> Result<(), PyTraverseError> {
        traverse_state(&self.state, visit)
    }

    fn __clear__(&mut self, py: Python<'_>) {
        clear_state_with_python(&self.state, py);
    }
}

/// Opaque registration handle. Dropping it unregisters its callback.
#[pyclass(frozen, module = "sytui")]
pub struct CallbackHandle {
    token: u64,
    state: Weak<Mutex<CallbackState>>,
    registration: Arc<()>,
}

impl CallbackHandle {
    fn dispose_inner(&self) -> bool {
        self.state
            .upgrade()
            .is_some_and(|state| unregister_registration(&state, self.token, &self.registration))
    }

    pub(crate) fn is_disposed(&self) -> bool {
        self.state.upgrade().is_none_or(|state| {
            state.lock().map_or(true, |state| {
                state.closed
                    || state
                        .entries
                        .get(&self.token)
                        .is_none_or(|entry| !Arc::ptr_eq(&entry.registration, &self.registration))
            })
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

/// A callback replacement staged without increasing the public registry size.
#[pyclass(frozen, module = "sytui")]
pub struct CallbackReservation {
    token: u64,
    state: Weak<Mutex<CallbackState>>,
    registration: Arc<()>,
}

impl CallbackReservation {
    fn dispose_inner(&self) -> bool {
        self.state
            .upgrade()
            .is_some_and(|state| unregister_staged(&state, self.token, &self.registration))
    }

    fn is_disposed(&self) -> bool {
        self.state.upgrade().is_none_or(|state| {
            state.lock().map_or(true, |state| {
                state.closed
                    || state
                        .staged
                        .get(&self.token)
                        .is_none_or(|entry| !Arc::ptr_eq(&entry.registration, &self.registration))
            })
        })
    }

    fn commit_inner(&self) -> PyResult<CallbackHandle> {
        let state = self
            .state
            .upgrade()
            .ok_or_else(|| SytuiError::new_err("callback registry is already closed"))?;
        commit_staged(&state, self.token, &self.registration)
    }
}

impl Drop for CallbackReservation {
    fn drop(&mut self) {
        let _ = self.dispose_inner();
    }
}

#[pymethods]
impl CallbackReservation {
    #[getter]
    fn token(&self) -> u64 {
        self.token
    }

    #[getter]
    fn disposed(&self) -> bool {
        self.is_disposed()
    }

    fn commit(&self) -> PyResult<CallbackHandle> {
        self.commit_inner()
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
        if token != 0 && !state.entries.contains_key(&token) && !state.staged.contains_key(&token) {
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
    let removed = {
        let Ok(mut state) = state.lock() else { return false };
        let removed = state.entries.remove(&token);
        if removed.is_some() {
            state.queue.retain(|work| work.token != token);
        }
        removed
    };
    if removed.is_none() {
        return false;
    }
    drop(removed);
    true
}

fn unregister_registration(
    state: &SharedCallbackState,
    token: u64,
    registration: &Arc<()>,
) -> bool {
    let removed = {
        let Ok(mut state) = state.lock() else { return false };
        let matches = state
            .entries
            .get(&token)
            .is_some_and(|entry| Arc::ptr_eq(&entry.registration, registration));
        if !matches {
            return false;
        }
        let removed = state.entries.remove(&token);
        state.queue.retain(|work| work.token != token);
        removed
    };
    if removed.is_none() {
        return false;
    }
    drop(removed);
    true
}

fn unregister_staged(state: &SharedCallbackState, token: u64, registration: &Arc<()>) -> bool {
    let removed = {
        let Ok(mut state) = state.lock() else { return false };
        let matches = state
            .staged
            .get(&token)
            .is_some_and(|entry| Arc::ptr_eq(&entry.registration, registration));
        if !matches {
            return false;
        }
        state.staged.remove(&token)
    };
    removed.is_some()
}

fn commit_staged(
    state: &SharedCallbackState,
    token: u64,
    registration: &Arc<()>,
) -> PyResult<CallbackHandle> {
    let shared = Arc::clone(state);
    let mut state = lock_state(state)?;
    ensure_owner(&state)?;
    ensure_open(&state)?;
    let Some(staged) = state.staged.remove(&token) else {
        return Err(SytuiError::new_err("callback replacement is no longer staged"));
    };
    if !Arc::ptr_eq(&staged.registration, registration) {
        state.staged.insert(token, staged);
        return Err(SytuiError::new_err("callback replacement handle is stale"));
    }
    let Some(old_registration) =
        state.entries.get(&staged.replaces_token).map(|entry| Arc::clone(&entry.registration))
    else {
        state.staged.insert(token, staged);
        return Err(SytuiError::new_err("callback replacement target is no longer registered"));
    };
    if !Arc::ptr_eq(&old_registration, &staged.replaces_registration) {
        state.staged.insert(token, staged);
        return Err(SytuiError::new_err("callback replacement target is stale"));
    }
    if state.entries.contains_key(&token) {
        state.staged.insert(token, staged);
        return Err(SytuiError::new_err("callback token is already registered"));
    }
    let old_entry = state.entries.remove(&staged.replaces_token);
    state.queue.retain(|work| work.token != staged.replaces_token);
    let active_registration = Arc::clone(&staged.registration);
    state.entries.insert(
        token,
        CallbackEntry {
            callback: staged.callback,
            target: staged.target,
            registration: Arc::clone(&active_registration),
        },
    );
    let handle =
        CallbackHandle { token, state: Arc::downgrade(&shared), registration: active_registration };
    drop(state);
    drop(old_entry);
    Ok(handle)
}

fn callback_info(
    state: &CallbackState,
    event: &SemanticEvent,
) -> Vec<(u64, Option<EventTarget>, Arc<()>)> {
    match event {
        SemanticEvent::Key { token: Some(token), target, .. }
        | SemanticEvent::Command { token, target, .. } => {
            let token = token.get();
            state
                .entries
                .get(&token)
                .map(|entry| {
                    vec![(token, target.map(EventTarget::from), Arc::clone(&entry.registration))]
                })
                .unwrap_or_default()
        }
        SemanticEvent::Focus { target, .. } => {
            let target = target.map(EventTarget::from);
            state
                .entries
                .iter()
                .filter(|(_, entry)| matches_target(entry.target, target))
                .map(|(token, entry)| (*token, target, Arc::clone(&entry.registration)))
                .collect()
        }
        _ => Vec::new(),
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

fn ensure_sync_callback(callback: &Bound<'_, PyAny>) -> PyResult<()> {
    let py = callback.py();
    let inspect = py.import("inspect")?;
    let is_coroutine = inspect.getattr("iscoroutinefunction")?.call1((callback,))?.is_truthy()?;
    if is_coroutine {
        return Err(PyTypeError::new_err(
            "async callbacks are unsupported; register a synchronous callable",
        ));
    }
    Ok(())
}

fn close_awaitable(py: Python<'_>, result: &Bound<'_, PyAny>) -> PyResult<bool> {
    let inspect = py.import("inspect")?;
    if !inspect.getattr("isawaitable")?.call1((result,))?.is_truthy()? {
        return Ok(false);
    }
    result
        .getattr("close")
        .map_err(|_| PyTypeError::new_err("callback returned an awaitable without close()"))?
        .call0()?;
    Ok(true)
}

fn event_error(error: ProtocolError) -> PyErr {
    SytuiError::new_err(format!("event.protocol: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use pyo3::types::{PyBytes, PyDict};
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, EventBatch, HostHandle, NodeGeneration, NodeId,
        SessionId,
    };

    fn event_batch(events: Vec<SemanticEvent>) -> Vec<u8> {
        EventBatch::new(CURRENT_PROTOCOL_REVISION, events)
            .expect("event batch")
            .encode()
            .expect("encode")
    }

    fn key(sequence: u64, token: u64) -> SemanticEvent {
        key_with_target(sequence, token, None)
    }

    fn key_with_target(sequence: u64, token: u64, target: Option<HostHandle>) -> SemanticEvent {
        SemanticEvent::Key {
            sequence: EventSequence::new(sequence).expect("sequence"),
            target,
            token: Some(sytui_protocol::CallbackToken::new(token).expect("token")),
            key: BoundedText::try_from_str("Enter", sytui_protocol::MAX_TEXT_BYTES).expect("key"),
            text: None,
            modifiers: Modifiers::empty(),
            phase: KeyPhase::Press,
        }
    }

    fn focus(sequence: u64, target: Option<HostHandle>, focused: bool) -> SemanticEvent {
        SemanticEvent::Focus {
            sequence: EventSequence::new(sequence).expect("sequence"),
            target,
            focused,
        }
    }

    fn target(node: u64, generation: u64) -> HostHandle {
        HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(node).expect("node"),
            NodeGeneration::new(generation).expect("generation"),
        )
    }

    #[test]
    fn ordered_dispatch_is_bounded_and_dropped_handles_stop_late_events() {
        Python::initialize();
        Python::attach(|py| {
            let registry = CallbackRegistry::new(4, 4, 1).expect("registry");
            let locals = PyDict::new(py);
            py.run(c"calls = []", Some(&locals), None).expect("locals");
            let calls = py.eval(c"calls", Some(&locals), None).expect("calls");
            let callback = py
                .eval(c"lambda event: calls.append(event.sequence)", Some(&locals), None)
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
    fn retired_target_and_token_are_rejected_by_semantic_callback_dispatch() {
        Python::initialize();
        Python::attach(|py| {
            let registry = CallbackRegistry::new(4, 4, 4).expect("registry");
            let locals = PyDict::new(py);
            py.run(c"calls = []", Some(&locals), None).expect("locals");
            let calls = py.eval(c"calls", Some(&locals), None).expect("calls");
            let old_callback = py
                .eval(c"lambda event: calls.append(('old', event.sequence))", Some(&locals), None)
                .expect("old callback");
            let new_callback = py
                .eval(c"lambda event: calls.append(('new', event.sequence))", Some(&locals), None)
                .expect("new callback");
            let old_target = target(2, 1);
            let new_target = target(3, 1);
            let old_handle = registry
                .register_with_token(7, &old_callback, Some((1, 2, 1)))
                .expect("old callback");
            let queued = event_batch(vec![key_with_target(1, 7, Some(old_target))]);
            assert_eq!(
                registry.enqueue(&PyBytes::new(py, &queued).into_any()).expect("enqueue").accepted,
                1
            );
            assert!(old_handle.cancel());
            assert_eq!(registry.pending().expect("pending"), 0);
            assert_eq!(registry.dispatch(None, py).expect("dispatch").dispatched, 0);
            assert_eq!(
                calls.extract::<Vec<(String, u64)>>().expect("calls"),
                Vec::<(String, u64)>::new()
            );

            let new_handle = registry
                .register_with_token(7, &new_callback, Some((1, 3, 1)))
                .expect("replacement callback");
            let stale = event_batch(vec![key_with_target(2, 7, Some(old_target))]);
            let stale_report = registry
                .dispatch_events(&PyBytes::new(py, &stale).into_any(), None, py)
                .expect("stale dispatch");
            assert_eq!(stale_report.accepted, 0);
            assert_eq!(stale_report.dispatched, 0);
            assert_eq!(stale_report.ignored, 1);

            let fresh = event_batch(vec![key_with_target(3, 7, Some(new_target))]);
            let fresh_report = registry
                .dispatch_events(&PyBytes::new(py, &fresh).into_any(), None, py)
                .expect("fresh dispatch");
            assert_eq!(fresh_report.accepted, 1);
            assert_eq!(fresh_report.dispatched, 1);
            assert_eq!(
                calls.extract::<Vec<(String, u64)>>().expect("calls"),
                vec![(String::from("new"), 3)]
            );
            assert!(new_handle.cancel());
        });
    }

    #[test]
    fn focus_fans_out_to_untargeted_and_matching_target_callbacks() {
        Python::initialize();
        Python::attach(|py| {
            let registry = CallbackRegistry::new(8, 8, 8).expect("registry");
            let locals = PyDict::new(py);
            py.run(c"calls = []", Some(&locals), None).expect("calls");
            let calls = py.eval(c"calls", Some(&locals), None).expect("calls value");
            let untargeted = py
                .eval(c"lambda event: calls.append('untargeted')", Some(&locals), None)
                .expect("untargeted callback");
            let first_target = py
                .eval(c"lambda event: calls.append('first-target')", Some(&locals), None)
                .expect("first target callback");
            let second_target = py
                .eval(c"lambda event: calls.append('second-target')", Some(&locals), None)
                .expect("second target callback");
            let focus_target = target(2, 1);
            let untargeted_handle =
                registry.register_with_token(1, &untargeted, None).expect("untargeted");
            let first_handle = registry
                .register_with_token(2, &first_target, Some((1, 2, 1)))
                .expect("first target");
            let second_handle = registry
                .register_with_token(3, &second_target, Some((1, 2, 1)))
                .expect("second target");

            let matching = event_batch(vec![focus(1, Some(focus_target), true)]);
            let report = registry
                .dispatch_events(&PyBytes::new(py, &matching).into_any(), None, py)
                .expect("matching focus");
            assert_eq!(report.accepted, 3);
            assert_eq!(report.dispatched, 3);
            assert_eq!(
                calls.extract::<Vec<String>>().expect("calls"),
                vec!["untargeted", "first-target", "second-target"]
            );

            let other = event_batch(vec![focus(2, Some(target(3, 1)), true)]);
            let report = registry
                .dispatch_events(&PyBytes::new(py, &other).into_any(), None, py)
                .expect("other focus");
            assert_eq!(report.accepted, 1);
            assert_eq!(report.dispatched, 1);
            assert_eq!(
                calls.extract::<Vec<String>>().expect("calls"),
                vec!["untargeted", "first-target", "second-target", "untargeted"]
            );

            let cancelled = event_batch(vec![focus(3, Some(focus_target), true)]);
            assert_eq!(
                registry
                    .enqueue(&PyBytes::new(py, &cancelled).into_any())
                    .expect("cancelled focus enqueue")
                    .accepted,
                3
            );
            assert!(first_handle.cancel());
            let report = registry.dispatch(None, py).expect("cancelled focus dispatch");
            assert_eq!(report.dispatched, 2);
            assert_eq!(
                calls.extract::<Vec<String>>().expect("calls"),
                vec![
                    "untargeted",
                    "first-target",
                    "second-target",
                    "untargeted",
                    "untargeted",
                    "second-target",
                ]
            );
            assert!(untargeted_handle.cancel());
            assert!(second_handle.cancel());
        });
    }

    #[test]
    fn asyncio_wake_dispatches_in_order_on_the_running_loop() {
        Python::initialize();
        Python::attach(|py| {
            let registry = CallbackRegistry::new(4, 4, 1).expect("registry");
            let registry_object =
                Py::new(py, CallbackRegistry::from_state(Arc::clone(&registry.state)))
                    .expect("registry object");
            let locals = PyDict::new(py);
            locals.set_item("registry", &registry_object).expect("registry local");
            py.run(c"calls = []", Some(&locals), None).expect("calls");
            let callback = py
                .eval(c"lambda event: calls.append(event.sequence)", Some(&locals), None)
                .expect("callback");
            let handle = registry.register(&callback, None).expect("register");
            let bytes = event_batch(vec![key(1, handle.token()), key(2, handle.token())]);
            locals.set_item("events", PyBytes::new(py, &bytes)).expect("events");
            py.run(
                c"import asyncio\nasync def main():\n    registry.enable_asyncio()\n    registry.enqueue(events)\n    await asyncio.sleep(0)\n    await asyncio.sleep(0)\nasyncio.run(main())",
                Some(&locals),
                None,
            )
            .expect("asyncio dispatch");
            let calls = py
                .eval(c"calls", Some(&locals), None)
                .expect("calls value")
                .extract::<Vec<u64>>()
                .expect("calls");
            assert_eq!(calls, vec![1, 2]);
            assert!(registry.disable_asyncio(py).expect("disable"));
        });
    }

    #[test]
    fn asyncio_schedule_requires_a_running_loop() {
        Python::initialize();
        Python::attach(|py| {
            let registry = CallbackRegistry::new(4, 4, 1).expect("registry");
            let error = registry.schedule_asyncio(None, py).expect_err("missing loop");
            assert!(error.to_string().contains("no running event loop"));
            assert!(!registry.asyncio_enabled().expect("enabled"));
        });
    }

    #[test]
    fn asyncio_rejects_a_foreign_running_loop() {
        Python::initialize();
        Python::attach(|py| {
            let registry = CallbackRegistry::new(4, 4, 1).expect("registry");
            let registry_object =
                Py::new(py, CallbackRegistry::from_state(Arc::clone(&registry.state)))
                    .expect("registry object");
            let locals = PyDict::new(py);
            locals.set_item("registry", &registry_object).expect("registry local");
            py.run(
                c"import asyncio\nclass ForeignLoop:\n    def is_running(self): return True\n    def is_closed(self): return False\nasync def main():\n    try:\n        registry.enable_asyncio(ForeignLoop())\n    except Exception as error:\n        return str(error)\n    else:\n        return 'accepted'\nmessage = asyncio.run(main())",
                Some(&locals),
                None,
            )
            .expect("foreign loop check");
            let message = locals
                .get_item("message")
                .expect("message lookup")
                .expect("message value")
                .extract::<String>()
                .expect("message");
            assert!(message.contains("not the current running loop"));
            assert!(!registry.asyncio_enabled().expect("enabled"));
        });
    }

    #[test]
    fn asyncio_wake_from_another_thread_uses_the_owner_loop() {
        Python::initialize();
        let worker_slot = Arc::new(Mutex::new(None));
        Python::attach(|py| {
            let registry = CallbackRegistry::new(4, 4, 4).expect("registry");
            let registry_object =
                Py::new(py, CallbackRegistry::from_state(Arc::clone(&registry.state)))
                    .expect("registry object");
            let locals = PyDict::new(py);
            locals.set_item("registry", &registry_object).expect("registry local");
            py.run(
                c"import threading\nready = threading.Event()\ndone = threading.Event()\ncalls = []",
                Some(&locals),
                None,
            )
            .expect("threading setup");
            let callback = py
                .eval(c"lambda event: calls.append(event.sequence)", Some(&locals), None)
                .expect("callback");
            let handle = registry.register(&callback, None).expect("register");
            let bytes = event_batch(vec![key(3, handle.token())]);
            let ready =
                locals.get_item("ready").expect("ready lookup").expect("ready value").unbind();
            let done = locals.get_item("done").expect("done lookup").expect("done value").unbind();
            let worker_state = Arc::clone(&registry.state);
            let worker_bytes = PyBytes::new(py, &bytes).unbind();
            let worker = thread::spawn(move || {
                Python::attach(|py| {
                    ready.bind(py).call_method0("wait").expect("worker wait");
                    let worker_registry = CallbackRegistry::from_state(worker_state);
                    worker_registry
                        .enqueue_object(worker_bytes.bind(py).as_any())
                        .expect("worker enqueue");
                    done.bind(py).call_method0("set").expect("worker done");
                });
            });
            *worker_slot.lock().expect("worker slot") = Some(worker);
            locals.set_item("events", PyBytes::new(py, &bytes)).expect("events");
            py.run(
                c"import asyncio\nasync def main():\n    registry.enable_asyncio()\n    ready.set()\n    while not done.is_set():\n        await asyncio.sleep(0)\n    await asyncio.sleep(0)\nasyncio.run(main())",
                Some(&locals),
                None,
            )
            .expect("cross-thread dispatch");
            let calls = py
                .eval(c"calls", Some(&locals), None)
                .expect("calls value")
                .extract::<Vec<u64>>()
                .expect("calls");
            assert_eq!(calls, vec![3]);
        });
        worker_slot
            .lock()
            .expect("worker slot")
            .take()
            .expect("worker")
            .join()
            .expect("worker join");
    }

    #[test]
    fn asyncio_close_from_a_producer_thread_marshals_wake_cancellation() {
        Python::initialize();
        let worker_slot = Arc::new(Mutex::new(None));
        Python::attach(|py| {
            let registry = CallbackRegistry::new(4, 4, 4).expect("registry");
            let registry_object =
                Py::new(py, CallbackRegistry::from_state(Arc::clone(&registry.state)))
                    .expect("registry object");
            let locals = PyDict::new(py);
            locals.set_item("registry", &registry_object).expect("registry local");
            py.run(
                c"import threading\nready = threading.Event()\ndone = threading.Event()\ncalls = []",
                Some(&locals),
                None,
            )
            .expect("threading setup");
            let callback = py
                .eval(c"lambda event: calls.append(done.is_set())", Some(&locals), None)
                .expect("callback");
            let handle = registry.register(&callback, None).expect("register");
            let bytes = event_batch(vec![key(6, handle.token())]);
            let ready =
                locals.get_item("ready").expect("ready lookup").expect("ready value").unbind();
            let done = locals.get_item("done").expect("done lookup").expect("done value").unbind();
            let worker_registry = registry_object.clone_ref(py);
            let worker = thread::spawn(move || {
                Python::attach(|py| {
                    ready.bind(py).call_method0("wait").expect("worker wait");
                    worker_registry.bind(py).call_method0("close").expect("worker close");
                    done.bind(py).call_method0("set").expect("worker done");
                });
            });
            *worker_slot.lock().expect("worker slot") = Some(worker);
            locals.set_item("events", PyBytes::new(py, &bytes)).expect("events");
            py.run(
                c"import asyncio\nasync def main():\n    registry.enable_asyncio()\n    registry.enqueue(events)\n    ready.set()\n    while not done.is_set():\n        await asyncio.sleep(0)\n    await asyncio.sleep(0)\nasyncio.run(main())",
                Some(&locals),
                None,
            )
            .expect("producer close");
            let calls = py
                .eval(c"calls", Some(&locals), None)
                .expect("calls value")
                .extract::<Vec<bool>>()
                .expect("calls");
            assert!(calls.into_iter().all(|called_after_close| !called_after_close));
            assert!(registry.closed().expect("closed"));
        });
        worker_slot
            .lock()
            .expect("worker slot")
            .take()
            .expect("worker")
            .join()
            .expect("worker join");
    }

    #[test]
    fn asyncio_disable_cancels_a_queued_wake_but_sync_drain_still_works() {
        Python::initialize();
        Python::attach(|py| {
            let registry = CallbackRegistry::new(4, 4, 4).expect("registry");
            let registry_object =
                Py::new(py, CallbackRegistry::from_state(Arc::clone(&registry.state)))
                    .expect("registry object");
            let locals = PyDict::new(py);
            locals.set_item("registry", &registry_object).expect("registry local");
            py.run(c"calls = []", Some(&locals), None).expect("calls");
            let callback = py
                .eval(c"lambda event: calls.append(event.sequence)", Some(&locals), None)
                .expect("callback");
            let handle = registry.register(&callback, None).expect("register");
            let bytes = event_batch(vec![key(4, handle.token())]);
            locals.set_item("events", PyBytes::new(py, &bytes)).expect("events");
            py.run(
                c"import asyncio\nasync def main():\n    registry.enable_asyncio()\n    registry.enqueue(events)\n    registry.disable_asyncio()\n    await asyncio.sleep(0)\nasyncio.run(main())",
                Some(&locals),
                None,
            )
            .expect("cancel wake");
            let calls = py
                .eval(c"calls", Some(&locals), None)
                .expect("calls value")
                .extract::<Vec<u64>>()
                .expect("calls");
            assert!(calls.is_empty());
            assert_eq!(registry.dispatch(None, py).expect("sync drain").dispatched, 1);
            let calls = py
                .eval(c"calls", Some(&locals), None)
                .expect("calls value")
                .extract::<Vec<u64>>()
                .expect("calls");
            assert_eq!(calls, vec![4]);
        });
    }

    #[test]
    fn asyncio_loop_close_discards_the_wake_without_a_late_callback() {
        Python::initialize();
        Python::attach(|py| {
            let registry = CallbackRegistry::new(4, 4, 4).expect("registry");
            let registry_object =
                Py::new(py, CallbackRegistry::from_state(Arc::clone(&registry.state)))
                    .expect("registry object");
            let locals = PyDict::new(py);
            locals.set_item("registry", &registry_object).expect("registry local");
            py.run(c"calls = []", Some(&locals), None).expect("calls");
            let callback = py
                .eval(c"lambda event: calls.append(event.sequence)", Some(&locals), None)
                .expect("callback");
            let handle = registry.register(&callback, None).expect("register");
            let bytes = event_batch(vec![key(5, handle.token())]);
            locals.set_item("events", PyBytes::new(py, &bytes)).expect("events");
            py.run(
                c"import asyncio\nloop = asyncio.new_event_loop()\nasyncio.set_event_loop(loop)\nasync def arm():\n    registry.enable_asyncio()\n    registry.enqueue(events)\n    loop.stop()\nloop.create_task(arm())\nloop.run_forever()\nloop.close()",
                Some(&locals),
                None,
            )
            .expect("loop close");
            let calls = py
                .eval(c"calls", Some(&locals), None)
                .expect("calls value")
                .extract::<Vec<u64>>()
                .expect("calls");
            assert!(calls.is_empty());
            assert!(registry.disable_asyncio(py).expect("disable"));
            registry.close(py);
            assert_eq!(registry.pending().expect("closed pending"), 0);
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
            registry.close(py);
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

    #[test]
    fn callback_finalizers_reenter_after_registry_unlock_and_duplicate_tokens_fail() {
        Python::initialize();
        Python::attach(|py| {
            let registry = CallbackRegistry::new(4, 4, 4).expect("registry");
            let registry_object =
                Py::new(py, CallbackRegistry::from_state(Arc::clone(&registry.state)))
                    .expect("registry object");
            let locals = PyDict::new(py);
            locals.set_item("registry", &registry_object).expect("registry local");
            py.run(c"events = []\nclass Finalizer:\n    def __call__(self, event):\n        pass\n    def __del__(self):\n        events.append(registry.unregister(token))", Some(&locals), None)
                .expect("finalizer class");
            let callback = py.eval(c"Finalizer()", Some(&locals), None).expect("callback");
            let handle =
                registry.register_with_token(9, &callback, None).expect("explicit registration");
            assert!(registry.register_with_token(9, &callback, None).is_err());
            locals.set_item("token", handle.token()).expect("token local");
            drop(callback);
            assert!(registry.unregister(handle.token()));

            let callback = py.eval(c"Finalizer()", Some(&locals), None).expect("callback");
            let handle =
                registry.register_with_token(10, &callback, None).expect("second registration");
            locals.set_item("token", handle.token()).expect("token local");
            drop(callback);
            registry.close(py);

            let events = locals
                .get_item("events")
                .expect("events lookup")
                .expect("events value")
                .extract::<Vec<bool>>()
                .expect("events");
            assert_eq!(events, vec![false, false]);
        });
    }

    #[test]
    fn stale_handle_cannot_remove_a_re_registered_token() {
        Python::initialize();
        Python::attach(|py| {
            let registry = CallbackRegistry::new(4, 4, 4).expect("registry");
            let locals = PyDict::new(py);
            py.run(c"calls = []", Some(&locals), None).expect("calls");
            let old_callback = py
                .eval(c"lambda event: calls.append('old')", Some(&locals), None)
                .expect("old callback");
            let old =
                registry.register_with_token(9, &old_callback, None).expect("old registration");
            assert!(registry.unregister(old.token()));

            let new_callback = py
                .eval(c"lambda event: calls.append('new')", Some(&locals), None)
                .expect("new callback");
            let new =
                registry.register_with_token(9, &new_callback, None).expect("new registration");
            assert!(old.is_disposed());
            assert!(!new.is_disposed());
            assert!(!old.dispose());
            drop(old);
            assert_eq!(registry.size().expect("size"), 1);

            let bytes = event_batch(vec![key(1, new.token())]);
            registry.enqueue(&PyBytes::new(py, &bytes).into_any()).expect("enqueue");
            registry.dispatch(None, py).expect("dispatch");
            let calls = py
                .eval(c"calls", Some(&locals), None)
                .expect("calls value")
                .extract::<Vec<String>>()
                .expect("calls");
            assert_eq!(calls, vec!["new"]);
        });
    }

    #[test]
    fn staged_replacement_keeps_exact_capacity_and_supports_rollback() {
        Python::initialize();
        Python::attach(|py| {
            let registry = CallbackRegistry::new(1, 4, 4).expect("registry");
            let locals = PyDict::new(py);
            py.run(c"calls = []", Some(&locals), None).expect("calls");
            let old_callback = py
                .eval(c"lambda event: calls.append('old')", Some(&locals), None)
                .expect("old callback");
            let old = registry.register_with_token(1, &old_callback, None).expect("old");
            let new_callback = py
                .eval(c"lambda event: calls.append('new')", Some(&locals), None)
                .expect("new callback");
            let reservation = registry
                .stage_replacement_inner(1, 2, &new_callback, None)
                .expect("stage replacement");
            assert_eq!(registry.size().expect("size"), 1);
            assert!(!old.is_disposed());
            assert!(reservation.dispose_inner());
            assert!(!old.is_disposed());
            assert_eq!(registry.size().expect("size after rollback"), 1);

            let reservation = registry
                .stage_replacement_inner(1, 2, &new_callback, None)
                .expect("stage replacement retry");
            let new = reservation.commit_inner().expect("commit replacement");
            assert_eq!(registry.size().expect("size after commit"), 1);
            assert!(old.is_disposed());
            assert!(!old.dispose());
            assert!(!new.is_disposed());
            let bytes = event_batch(vec![key(1, old.token()), key(2, new.token())]);
            registry.enqueue(&PyBytes::new(py, &bytes).into_any()).expect("enqueue");
            registry.dispatch(None, py).expect("dispatch");
            let calls = locals
                .get_item("calls")
                .expect("calls lookup")
                .expect("calls value")
                .extract::<Vec<String>>()
                .expect("calls");
            assert_eq!(calls, vec!["new"]);
        });
    }

    #[test]
    fn nested_dispatch_is_rejected_without_resetting_the_outer_budget() {
        Python::initialize();
        Python::attach(|py| {
            let registry = CallbackRegistry::new(4, 4, 1).expect("registry");
            let registry_object =
                Py::new(py, CallbackRegistry::from_state(Arc::clone(&registry.state)))
                    .expect("registry object");
            let locals = PyDict::new(py);
            locals.set_item("registry", &registry_object).expect("registry local");
            py.run(c"calls = []\ndef callback(event):\n    try:\n        registry.dispatch()\n    except Exception as error:\n        calls.append(type(error).__name__)", Some(&locals), None)
                .expect("nested callback");
            let callback = py.eval(c"callback", Some(&locals), None).expect("callback");
            let handle = registry.register(&callback, None).expect("register");
            let bytes = event_batch(vec![key(1, handle.token()), key(2, handle.token())]);
            registry.enqueue(&PyBytes::new(py, &bytes).into_any()).expect("enqueue");
            let report = registry.dispatch(None, py).expect("dispatch");
            assert_eq!(report.dispatched, 1);
            assert_eq!(registry.pending().expect("pending"), 1);
            let calls = locals
                .get_item("calls")
                .expect("calls lookup")
                .expect("calls value")
                .extract::<Vec<String>>()
                .expect("calls");
            assert_eq!(calls, vec!["SytuiError"]);
        });
    }

    #[test]
    fn coroutine_callbacks_are_rejected_or_closed_without_asyncio() {
        Python::initialize();
        Python::attach(|py| {
            let registry = CallbackRegistry::new(4, 4, 4).expect("registry");
            let locals = PyDict::new(py);
            py.run(c"async def async_function(event):\n    return None\nclass AsyncCallable:\n    async def __call__(self, event):\n        return None\nclosed = []\nclass Awaitable:\n    def __await__(self):\n        yield None\n    def close(self):\n        closed.append(True)\nclass ReturnsAwaitable:\n    def __call__(self, event):\n        return Awaitable()", Some(&locals), None)
                .expect("async definitions");
            let async_function =
                py.eval(c"async_function", Some(&locals), None).expect("async function");
            assert!(registry.register(&async_function, None).is_err());

            let callback =
                py.eval(c"AsyncCallable()", Some(&locals), None).expect("async callable");
            let handle = registry.register(&callback, None).expect("async callable registration");
            let bytes = event_batch(vec![key(1, handle.token())]);
            registry.enqueue(&PyBytes::new(py, &bytes).into_any()).expect("enqueue");
            let report = registry.dispatch(None, py).expect("dispatch");
            assert_eq!(report.errors, 1);

            let callback =
                py.eval(c"ReturnsAwaitable()", Some(&locals), None).expect("awaitable callback");
            let handle = registry.register(&callback, None).expect("awaitable registration");
            let bytes = event_batch(vec![key(2, handle.token())]);
            registry.enqueue(&PyBytes::new(py, &bytes).into_any()).expect("enqueue");
            let report = registry.dispatch(None, py).expect("dispatch");
            assert_eq!(report.errors, 1);
            let closed = py
                .eval(c"closed", Some(&locals), None)
                .expect("closed value")
                .extract::<Vec<bool>>()
                .expect("closed");
            assert_eq!(closed, vec![true]);
        });
    }

    #[test]
    fn session_and_registry_callback_cycles_are_collectable() {
        Python::initialize();
        Python::attach(|py| {
            let session = Py::new(py, crate::Session::create(80, 24).expect("session"))
                .expect("session object");
            let locals = PyDict::new(py);
            locals.set_item("session", &session).expect("session local");
            py.run(c"import gc, weakref\ndef make_callback(owner):\n    def callback(event):\n        return owner\n    return callback\ncallback = make_callback(session)\ncallback_ref = weakref.ref(callback)\nhandle = session.register_callback(callback)\ndel callback", Some(&locals), None)
                .expect("session cycle");
            drop(session);
            py.run(c"del session\ndel handle\ngc.collect()\nsession_callback_collected = callback_ref() is None", Some(&locals), None)
                .expect("collect session cycle");
            assert!(
                locals
                    .get_item("session_callback_collected")
                    .expect("session cycle result")
                    .expect("session cycle value")
                    .extract::<bool>()
                    .expect("session cycle bool")
            );

            let registry = Py::new(py, CallbackRegistry::new(4, 4, 4).expect("registry"))
                .expect("registry object");
            locals.set_item("registry", &registry).expect("registry local");
            py.run(c"callback = make_callback(registry)\ncallback_ref = weakref.ref(callback)\nhandle = registry.register(callback)\ndel callback", Some(&locals), None)
                .expect("registry cycle");
            drop(registry);
            py.run(c"del registry\ndel handle\ngc.collect()\nregistry_callback_collected = callback_ref() is None", Some(&locals), None)
                .expect("collect registry cycle");
            assert!(
                locals
                    .get_item("registry_callback_collected")
                    .expect("registry cycle result")
                    .expect("registry cycle value")
                    .extract::<bool>()
                    .expect("registry cycle bool")
            );
        });
    }
}
