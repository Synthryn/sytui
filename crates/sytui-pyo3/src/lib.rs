//! Private Python adapter for the synchronous SyTUI runtime.
//!
//! Python owns only an opaque session object and bounded byte/metadata values.
//! Scene semantics stay in `sytui-engine` and `sytui-protocol`.

mod callbacks;
mod observables;

use std::sync::Arc;

use pyo3::{
    create_exception,
    exceptions::{PyAttributeError, PyRuntimeError, PyTypeError},
    prelude::*,
    pyclass::{PyTraverseError, PyVisit},
    types::{
        PyAnyMethods, PyByteArray, PyByteArrayMethods, PyBytes, PyBytesMethods, PyDict,
        PyMemoryView,
    },
    wrap_pyfunction,
};
use sytui_engine::{
    DomainHandle, Runtime, RuntimeCommitReceipt, RuntimeError, RuntimeEvent, RuntimeSessionOptions,
    SessionHandle,
};

use callbacks::SharedCallbackState;
pub use callbacks::{
    CallbackEvent, CallbackHandle, CallbackRegistry, CallbackReservation, DispatchReport,
};

create_exception!(sytui, SytuiError, PyRuntimeError, "A SyTUI native runtime error.");

#[pyfunction]
fn sytui_error_code(error: &Bound<'_, PyAny>) -> PyResult<String> {
    match error.getattr("_sytui_error_code") {
        Ok(code) => code.extract(),
        Err(attribute_error) if attribute_error.is_instance_of::<PyAttributeError>(error.py()) => {
            Ok("runtime.unknown".to_owned())
        }
        Err(attribute_error) => Err(attribute_error),
    }
}

pub(crate) fn sytui_error(code: &str, message: impl Into<String>) -> PyErr {
    let message = message.into();
    Python::attach(|py| {
        let error = SytuiError::new_err(message);
        match error.value(py).setattr("_sytui_error_code", code) {
            Ok(()) => error,
            Err(attribute_error) => attribute_error,
        }
    })
}

const MAX_BATCH_BYTES: usize = sytui_engine::MAX_RUNTIME_OUTPUT_BYTES;

pub(crate) enum BatchBytes<'py> {
    Borrowed(&'py [u8]),
    Owned(Vec<u8>),
    Python(Bound<'py, PyBytes>),
}

impl AsRef<[u8]> for BatchBytes<'_> {
    fn as_ref(&self) -> &[u8] {
        match self {
            Self::Borrowed(bytes) => bytes,
            Self::Owned(bytes) => bytes,
            Self::Python(bytes) => bytes.as_bytes(),
        }
    }
}

fn oversized_bytes(actual: usize, maximum: usize, label: &str) -> PyErr {
    sytui_error(
        "runtime.protocol",
        format!("runtime.protocol: {label} exceeds {maximum}-byte limit (got {actual})"),
    )
}

pub(crate) fn extract_bounded_bytes<'py>(
    object: &'py Bound<'py, PyAny>,
    maximum: usize,
    label: &str,
) -> PyResult<BatchBytes<'py>> {
    if let Ok(bytes) = object.cast::<PyBytes>() {
        let value = bytes.as_bytes();
        return if value.len() > maximum {
            Err(oversized_bytes(value.len(), maximum, label))
        } else {
            Ok(BatchBytes::Borrowed(value))
        };
    }

    if let Ok(bytearray) = object.cast::<PyByteArray>() {
        let length = bytearray.len();
        return if length > maximum {
            Err(oversized_bytes(length, maximum, label))
        } else {
            Ok(BatchBytes::Owned(bytearray.to_vec()))
        };
    }

    if let Ok(view) = PyMemoryView::from(object) {
        let length: usize = view.getattr("nbytes")?.extract()?;
        if length > maximum {
            return Err(oversized_bytes(length, maximum, label));
        }
        let bytes = view.call_method0("tobytes")?.cast_into::<PyBytes>()?;
        return Ok(BatchBytes::Python(bytes));
    }

    // Do this only after the buffer protocol has been rejected. A hostile
    // sequence can report a huge length; checking it before Vec allocation
    // prevents an abort in PyO3's generic sequence extractor.
    let reported = object.len()?;
    if reported > maximum {
        return Err(oversized_bytes(reported, maximum, label));
    }
    Err(PyTypeError::new_err(format!("{label} must be bytes or a buffer")))
}

fn extract_batch<'py>(object: &'py Bound<'py, PyAny>) -> PyResult<BatchBytes<'py>> {
    extract_bounded_bytes(object, MAX_BATCH_BYTES, "mutation batch")
}

#[expect(
    clippy::needless_pass_by_value,
    reason = "Result mapping owns the native error before Python conversion."
)]
fn runtime_error(error: RuntimeError) -> PyErr {
    sytui_error(error.code(), format!("{}: {}", error.code(), error))
}

fn closed_error() -> PyErr {
    sytui_error("runtime.invalid_state", "runtime.invalid_state: session is already closed")
}

/// Receipt returned after one complete mutation batch is accepted.
#[pyclass(frozen, module = "sytui")]
pub struct CommitReceipt {
    #[pyo3(get)]
    accepted: bool,
    #[pyo3(get)]
    transaction: u64,
    #[pyo3(get)]
    queued: usize,
    #[pyo3(get)]
    woke: bool,
}

impl From<RuntimeCommitReceipt> for CommitReceipt {
    fn from(receipt: RuntimeCommitReceipt) -> Self {
        Self {
            accepted: receipt.accepted,
            transaction: receipt.transaction.get(),
            queued: receipt.queued,
            woke: receipt.woke,
        }
    }
}

/// Bounded metadata for one completed mutation batch.
#[pyclass(frozen, module = "sytui")]
pub struct CommitEvent {
    #[pyo3(get)]
    transaction: u64,
    #[pyo3(get)]
    node_count: usize,
    #[pyo3(get)]
    revision: u64,
    #[pyo3(get)]
    columns: u16,
    #[pyo3(get)]
    rows: u16,
    #[pyo3(get)]
    output_bytes: usize,
    #[pyo3(get)]
    noop: bool,
}

impl From<RuntimeEvent> for CommitEvent {
    fn from(event: RuntimeEvent) -> Self {
        let frame = event.frame();
        Self {
            transaction: event.transaction().get(),
            node_count: event.node_count(),
            revision: frame.revision(),
            columns: frame.columns(),
            rows: frame.rows(),
            output_bytes: frame.output_bytes(),
            noop: frame.is_noop(),
        }
    }
}

/// Opaque synchronous native session.
///
/// The retained runtime is released when `close` is called or when Python
/// drops the object during interpreter shutdown.
#[pyclass(module = "sytui")]
pub struct Session {
    runtime: Option<Runtime>,
    domain: Option<DomainHandle>,
    session: Option<SessionHandle>,
    callbacks: SharedCallbackState,
}

impl Session {
    fn create(columns: u16, rows: u16) -> Result<Self, RuntimeError> {
        if columns == 0 || rows == 0 {
            return Err(RuntimeError::InvalidInput("session dimensions must be non-zero"));
        }
        let mut runtime = Runtime::try_new()?;
        let domain = runtime.create_domain()?;
        let options = RuntimeSessionOptions::new(columns).with_rows(rows);
        let session = runtime.create_session_with_options(domain, options)?;
        Ok(Self {
            runtime: Some(runtime),
            domain: Some(domain),
            session: Some(session),
            callbacks: CallbackRegistry::new_for_session(),
        })
    }

    fn active(&mut self) -> PyResult<(&mut Runtime, SessionHandle)> {
        let session = self.session.ok_or_else(closed_error)?;
        let runtime = self.runtime.as_mut().ok_or_else(closed_error)?;
        Ok((runtime, session))
    }

    fn close_inner(&mut self) -> Result<(), RuntimeError> {
        CallbackRegistry::close_state(&self.callbacks);
        self.close_runtime()
    }

    fn close_inner_with_python(&mut self, py: Python<'_>) -> Result<(), RuntimeError> {
        CallbackRegistry::close_state_with_python(&self.callbacks, py);
        self.close_runtime()
    }

    fn close_runtime(&mut self) -> Result<(), RuntimeError> {
        let Some(runtime) = self.runtime.as_mut() else { return Ok(()) };
        if let Some(session) = self.session {
            runtime.close_session(session)?;
            self.session = None;
        }
        if let Some(domain) = self.domain {
            runtime.close_domain(domain)?;
            self.domain = None;
        }
        self.runtime = None;
        Ok(())
    }

    fn submit_object<'py>(&mut self, object: &'py Bound<'py, PyAny>) -> PyResult<CommitReceipt> {
        let bytes = extract_batch(object)?;
        let (runtime, session) = self.active()?;
        runtime.submit_bytes(session, bytes.as_ref()).map(Into::into).map_err(runtime_error)
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.close_inner();
    }
}

#[pymethods]
impl Session {
    /// Create a headless native session with a bounded terminal viewport.
    #[new]
    #[pyo3(signature = (columns=80, rows=24))]
    fn new(columns: u16, rows: u16) -> PyResult<Self> {
        Self::create(columns, rows).map_err(runtime_error)
    }

    /// Close the session and release its retained scene and pending output.
    fn close(&mut self, py: Python<'_>) -> PyResult<()> {
        self.close_inner_with_python(py).map_err(runtime_error)
    }

    /// Return whether this session has been closed.
    #[getter]
    fn closed(&self) -> bool {
        self.session.is_none()
    }

    /// Return the protocol identity needed when encoding this session's batch.
    fn session_id(&mut self) -> PyResult<u64> {
        let (_, session) = self.active()?;
        Ok(session.session_id().get())
    }

    /// Submit one complete encoded semantic mutation batch.
    fn submit(&mut self, bytes: &Bound<'_, PyAny>) -> PyResult<CommitReceipt> {
        self.submit_object(bytes)
    }

    /// Alias for `submit` for hosts that name the operation explicitly.
    fn submit_batch(&mut self, bytes: &Bound<'_, PyAny>) -> PyResult<CommitReceipt> {
        self.submit_object(bytes)
    }

    /// Return the Python-owned callback registry associated with this session.
    #[getter]
    fn callbacks(&self) -> CallbackRegistry {
        CallbackRegistry::from_state(Arc::clone(&self.callbacks))
    }

    fn callback_registry(&self) -> CallbackRegistry {
        CallbackRegistry::from_state(Arc::clone(&self.callbacks))
    }

    /// Return the latest retained scene, focus, input, and semantic snapshots
    /// produced by Rust after a committed batch.
    fn snapshot(&self, py: Python<'_>) -> PyResult<Option<Py<PyDict>>> {
        if self.session.is_none() {
            return Err(closed_error());
        }
        let session = self.session.ok_or_else(closed_error)?;
        let runtime = self.runtime.as_ref().ok_or_else(closed_error)?;
        let Some(transaction) = runtime
            .last_transaction(session)
            .map_err(runtime_error)?
            .map(|transaction| transaction.get())
        else {
            return Ok(None);
        };
        let engine = runtime.engine(session).map_err(runtime_error)?;
        let events = self.callbacks().last_events_from_session()?;
        let (focus_seen, focused_target) = self.callbacks().focus_from_session()?;
        let snapshot =
            observables::from_engine(engine, transaction, &events, focus_seen, focused_target);
        Ok(Some(snapshot.to_py(py)?.unbind()))
    }

    /// Attach callback drains to a running asyncio event loop.
    #[pyo3(signature = (r#loop=None))]
    fn enable_asyncio(&self, r#loop: Option<&Bound<'_, PyAny>>, py: Python<'_>) -> PyResult<()> {
        if self.session.is_none() {
            return Err(closed_error());
        }
        self.callbacks().enable_asyncio_from_session(r#loop, py)
    }

    /// Stop callback drains previously attached to asyncio.
    fn disable_asyncio(&self, py: Python<'_>) -> PyResult<bool> {
        if self.session.is_none() {
            return Err(closed_error());
        }
        self.callbacks().disable_asyncio_from_session(py)
    }

    #[getter]
    fn asyncio_enabled(&self) -> PyResult<bool> {
        self.callbacks().asyncio_enabled_from_session()
    }

    #[pyo3(signature = (maximum=None))]
    fn schedule_asyncio(&self, maximum: Option<usize>, py: Python<'_>) -> PyResult<bool> {
        if self.session.is_none() {
            return Err(closed_error());
        }
        self.callbacks().schedule_asyncio_from_session(maximum, py)
    }

    /// Register a callback for a semantic key or command event.
    #[pyo3(signature = (callback, target=None))]
    fn register_callback(
        &self,
        callback: &Bound<'_, PyAny>,
        target: Option<(u64, u64, u64)>,
    ) -> PyResult<CallbackHandle> {
        if self.session.is_none() {
            return Err(closed_error());
        }
        self.callbacks().register_from_session(callback, target)
    }

    #[pyo3(signature = (token, callback, target=None))]
    fn register_callback_with_token(
        &self,
        token: u64,
        callback: &Bound<'_, PyAny>,
        target: Option<(u64, u64, u64)>,
    ) -> PyResult<CallbackHandle> {
        if self.session.is_none() {
            return Err(closed_error());
        }
        self.callbacks().register_with_token_from_session(token, callback, target)
    }

    /// Remove a callback and any events waiting for it.
    fn unregister_callback(&self, token: u64) -> bool {
        self.callbacks().unregister_from_session(token)
    }

    /// Admit and dispatch one bounded semantic event batch on this thread.
    /// Event sequences are assigned by the Rust session in dispatch order.
    #[pyo3(signature = (bytes, maximum=None))]
    fn dispatch_events(
        &self,
        bytes: &Bound<'_, PyAny>,
        maximum: Option<usize>,
        py: Python<'_>,
    ) -> PyResult<DispatchReport> {
        if self.session.is_none() {
            return Err(closed_error());
        }
        self.callbacks().dispatch_events_with_sequence_from_session(bytes, maximum, py)
    }

    /// Dispatch events previously admitted to the callback queue.
    #[pyo3(signature = (maximum=None))]
    fn dispatch_callbacks(
        &self,
        maximum: Option<usize>,
        py: Python<'_>,
    ) -> PyResult<DispatchReport> {
        if self.session.is_none() {
            return Err(closed_error());
        }
        self.callbacks().dispatch_from_session(py, maximum)
    }

    #[pyo3(signature = (maximum=None))]
    fn drain_callback_events(
        &self,
        maximum: Option<usize>,
        py: Python<'_>,
    ) -> PyResult<DispatchReport> {
        self.dispatch_callbacks(maximum, py)
    }

    /// Drain completed commit metadata in submission order.
    #[pyo3(signature = (maximum=None))]
    fn drain_events(&mut self, maximum: Option<usize>) -> PyResult<Vec<CommitEvent>> {
        let (runtime, session) = self.active()?;
        runtime
            .drain_events(session, maximum.unwrap_or(usize::MAX))
            .map(|events| events.into_iter().map(Into::into).collect())
            .map_err(runtime_error)
    }

    /// Drain at most `maximum` pending output bytes as Python `bytes`.
    #[pyo3(signature = (maximum=None))]
    fn drain_output(&mut self, maximum: Option<usize>) -> PyResult<Vec<u8>> {
        let (runtime, session) = self.active()?;
        runtime.drain_output(session, maximum.unwrap_or(usize::MAX)).map_err(runtime_error)
    }

    /// Return the number of completed commit events waiting to be drained.
    fn pending_events(&mut self) -> PyResult<usize> {
        let (runtime, session) = self.active()?;
        runtime.pending_events(session).map_err(runtime_error)
    }

    /// Return the number of output bytes waiting to be drained.
    fn pending_output(&mut self) -> PyResult<usize> {
        let (runtime, session) = self.active()?;
        runtime.pending_output(session).map_err(runtime_error)
    }

    fn __traverse__(&self, visit: PyVisit<'_>) -> Result<(), PyTraverseError> {
        callbacks::traverse_state(&self.callbacks, visit)
    }

    fn __clear__(&mut self, py: Python<'_>) {
        let _ = self.close_inner_with_python(py);
    }
}

/// Create a headless native session.
#[pyfunction]
#[pyo3(signature = (columns=80, rows=24))]
fn create_session(columns: u16, rows: u16) -> PyResult<Session> {
    Session::create(columns, rows).map_err(runtime_error)
}

/// Python module entry point.
#[pymodule]
fn sytui(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add("SytuiError", m.py().get_type::<SytuiError>())?;
    let getter = wrap_pyfunction!(sytui_error_code, m)?;
    let code_property = m.py().import("builtins")?.getattr("property")?.call1((getter,))?;
    m.getattr("SytuiError")?.setattr("code", code_property)?;
    m.add_class::<CommitReceipt>()?;
    m.add_class::<CommitEvent>()?;
    m.add_class::<CallbackEvent>()?;
    m.add("SemanticEvent", m.py().get_type::<CallbackEvent>())?;
    m.add_class::<DispatchReport>()?;
    m.add_class::<CallbackHandle>()?;
    m.add_class::<CallbackReservation>()?;
    m.add_class::<CallbackRegistry>()?;
    m.add_class::<Session>()?;
    m.add_function(wrap_pyfunction!(create_session, m)?)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch,
        NodeGeneration, NodeId, TransactionId,
    };

    fn scene_batch(session: SessionHandle) -> Vec<u8> {
        let root = HostHandle::new(
            session.session_id(),
            NodeId::new(1).expect("test node"),
            NodeGeneration::new(1).expect("test generation"),
        );
        let text = HostHandle::new(
            session.session_id(),
            NodeId::new(2).expect("test node"),
            NodeGeneration::new(1).expect("test generation"),
        );
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateText {
                    handle: text,
                    parent: root,
                    text: BoundedText::try_from_str("hello", sytui_protocol::MAX_TEXT_BYTES)
                        .expect("test text"),
                },
                Mutation::Append { parent: root, child: text },
                Mutation::Commit { transaction: TransactionId::new(1).expect("test transaction") },
            ],
        )
        .expect("test batch")
        .encode()
        .expect("test encoding")
    }

    #[test]
    fn session_accepts_scene_batch_and_releases_resources() {
        Python::initialize();
        Python::attach(|py| {
            let mut session = Session::create(80, 24).expect("session");
            let session_handle = session.session.expect("handle");
            let bytes = scene_batch(session_handle);
            let object = PyBytes::new(py, &bytes).into_any();
            let receipt = session.submit(&object).expect("submit");
            assert!(receipt.accepted);
            assert_eq!(receipt.transaction, 1);
            assert_eq!(session.pending_events().expect("events"), 1);
            assert!(session.pending_output().expect("output") > 0);
            let callback = py.eval(c"lambda event: None", None, None).expect("callback");
            let handle = session.register_callback(&callback, None).expect("callback registration");
            session.close(py).expect("close");
            assert!(session.closed());
            assert!(handle.is_disposed());
            let empty = PyBytes::new(py, b"").into_any();
            assert!(session.submit(&empty).is_err());
        });
    }

    #[test]
    fn malformed_batch_is_reported_without_panicking() {
        Python::initialize();
        Python::attach(|py| {
            let mut session = Session::create(80, 24).expect("session");
            let result = session.submit(&PyBytes::new(py, b"not a batch").into_any());
            assert!(result.is_err());
            assert!(!session.closed());
        });
    }

    #[test]
    fn python_sequence_length_is_checked_before_allocation() {
        Python::initialize();
        let result = Python::attach(|py| -> PyResult<()> {
            py.run(
                c"class HugeSequence:\n    def __len__(self): return 1 << 60\n    def __getitem__(self, index): return 0\n    def __iter__(self): raise AssertionError('iteration must not run')",
                None,
                None,
            )?;
            let object = py.eval(c"HugeSequence()", None, None)?;
            let mut session = Session::create(80, 24).map_err(runtime_error)?;
            let error = match session.submit(&object) {
                Ok(_) => return Err(PyRuntimeError::new_err("huge sequence was accepted")),
                Err(error) => error,
            };
            assert!(error.is_instance_of::<SytuiError>(py));
            assert!(error.to_string().contains("exceeds"));
            Ok(())
        });
        assert!(result.is_ok());
    }
}
