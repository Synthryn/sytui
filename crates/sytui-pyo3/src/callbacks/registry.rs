use super::{
    CallbackEntry, CallbackHandle, CallbackRegistry, CallbackReservation, CallbackState,
    CallbackTargetTuple, DEFAULT_MAX_PER_DISPATCH, DispatchReport, EventTarget, MAX_CALLBACKS,
    MAX_PENDING_CALLBACKS, SharedCallbackState, StagedCallbackEntry, bounded_limit,
    clear_state_with_python, ensure_open, ensure_owner, ensure_sync_callback, lock_state,
    traverse_state,
};
use crate::sytui_error;
use pyo3::{
    exceptions::{PyTypeError, PyValueError},
    prelude::*,
    pyclass::{PyTraverseError, PyVisit},
    types::PyAnyMethods,
};
use std::sync::Arc;
use sytui_protocol::SemanticEvent;

impl CallbackRegistry {
    pub(crate) fn new_for_session() -> SharedCallbackState {
        CallbackState::new(MAX_CALLBACKS, MAX_PENDING_CALLBACKS, DEFAULT_MAX_PER_DISPATCH)
    }

    pub(crate) fn from_state(state: SharedCallbackState) -> Self {
        Self { state, owned: false }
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
        let state = self.state.upgrade().ok_or_else(|| {
            sytui_error("callback.registry.closed", "callback registry is already closed")
        })?;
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
        return Err(sytui_error(
            "callback.replacement.not_staged",
            "callback replacement is no longer staged",
        ));
    };
    if !Arc::ptr_eq(&staged.registration, registration) {
        state.staged.insert(token, staged);
        return Err(sytui_error(
            "callback.replacement.stale_handle",
            "callback replacement handle is stale",
        ));
    }
    let Some(old_registration) =
        state.entries.get(&staged.replaces_token).map(|entry| Arc::clone(&entry.registration))
    else {
        state.staged.insert(token, staged);
        return Err(sytui_error(
            "callback.replacement.target_missing",
            "callback replacement target is no longer registered",
        ));
    };
    if !Arc::ptr_eq(&old_registration, &staged.replaces_registration) {
        state.staged.insert(token, staged);
        return Err(sytui_error(
            "callback.replacement.stale_target",
            "callback replacement target is stale",
        ));
    }
    if state.entries.contains_key(&token) {
        state.staged.insert(token, staged);
        return Err(sytui_error(
            "callback.token.duplicate",
            "callback token is already registered",
        ));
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

#[cfg(test)]
#[path = "registry/tests.rs"]
mod tests;
