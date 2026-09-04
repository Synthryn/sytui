//! Private Python adapter for the synchronous SyTUI runtime.
//!
//! Python owns only an opaque session object and bounded byte/metadata values.
//! Scene semantics stay in `sytui-engine` and `sytui-protocol`.

use pyo3::{create_exception, exceptions::PyRuntimeError, prelude::*, wrap_pyfunction};
use sytui_engine::{
    DomainHandle, Runtime, RuntimeCommitReceipt, RuntimeError, RuntimeEvent, RuntimeSessionOptions,
    SessionHandle,
};

create_exception!(sytui, SytuiError, PyRuntimeError, "A SyTUI native runtime error.");

#[expect(
    clippy::needless_pass_by_value,
    reason = "Result mapping owns the native error before Python conversion."
)]
fn runtime_error(error: RuntimeError) -> PyErr {
    SytuiError::new_err(format!("{}: {}", error.code(), error))
}

fn closed_error() -> PyErr {
    SytuiError::new_err("runtime.invalid_state: session is already closed")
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
        Ok(Self { runtime: Some(runtime), domain: Some(domain), session: Some(session) })
    }

    fn active(&mut self) -> PyResult<(&mut Runtime, SessionHandle)> {
        let session = self.session.ok_or_else(closed_error)?;
        let runtime = self.runtime.as_mut().ok_or_else(closed_error)?;
        Ok((runtime, session))
    }

    fn close_inner(&mut self) -> Result<(), RuntimeError> {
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

    fn submit_bytes(&mut self, bytes: &[u8]) -> PyResult<CommitReceipt> {
        let (runtime, session) = self.active()?;
        runtime.submit_bytes(session, bytes).map(Into::into).map_err(runtime_error)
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
    fn close(&mut self) -> PyResult<()> {
        self.close_inner().map_err(runtime_error)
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
    #[expect(
        clippy::needless_pass_by_value,
        reason = "PyO3 owns the extracted mutation buffer at the Python boundary."
    )]
    fn submit(&mut self, bytes: Vec<u8>) -> PyResult<CommitReceipt> {
        self.submit_bytes(&bytes)
    }

    /// Alias for `submit` for hosts that name the operation explicitly.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "PyO3 owns the extracted mutation buffer at the Python boundary."
    )]
    fn submit_batch(&mut self, bytes: Vec<u8>) -> PyResult<CommitReceipt> {
        self.submit_bytes(&bytes)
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
    m.add_class::<CommitReceipt>()?;
    m.add_class::<CommitEvent>()?;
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
        let mut session = Session::create(80, 24).expect("session");
        let session_handle = session.session.expect("handle");
        let receipt = session.submit_bytes(&scene_batch(session_handle)).expect("submit");
        assert!(receipt.accepted);
        assert_eq!(receipt.transaction, 1);
        assert_eq!(session.pending_events().expect("events"), 1);
        assert!(session.pending_output().expect("output") > 0);
        session.close().expect("close");
        assert!(session.closed());
        assert!(session.submit_bytes(&[]).is_err());
    }

    #[test]
    fn malformed_batch_is_reported_without_panicking() {
        let mut session = Session::create(80, 24).expect("session");
        assert!(session.submit_bytes(b"not a batch").is_err());
        assert!(!session.closed());
    }
}
