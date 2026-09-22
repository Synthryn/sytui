use super::{AsyncioScheduler, CallbackState, SharedCallbackState};
use crate::sytui_error;
use pyo3::{
    exceptions::{PyTypeError, PyValueError},
    prelude::*,
    pyclass::{PyTraverseError, PyVisit},
    types::{PyAnyMethods, PyCFunction},
};
use std::{collections::BTreeMap, sync::MutexGuard, thread};
use sytui_protocol::ProtocolError;

pub(super) fn lock_state(state: &SharedCallbackState) -> PyResult<MutexGuard<'_, CallbackState>> {
    state.lock().map_err(|_| {
        sytui_error("callback.registry.lock_poisoned", "callback registry lock is poisoned")
    })
}

pub(super) fn cancel_asyncio_handle(py: Python<'_>, handle: &Py<PyAny>) {
    let _ = handle.bind(py).call_method0("cancel");
}

pub(super) fn cancel_asyncio_handle_on_loop(
    py: Python<'_>,
    event_loop: &Py<PyAny>,
    handle: Py<PyAny>,
) {
    let callback =
        PyCFunction::new_closure(py, None, None, move |args, _kwargs| -> PyResult<Py<PyAny>> {
            let py = args.py();
            let _ = handle.bind(py).call_method0("cancel");
            Ok(py.None())
        });
    let Ok(callback) = callback else { return };
    let _ = event_loop.bind(py).call_method1("call_soon_threadsafe", (callback,));
}

pub(super) fn clear_state_with_python(state: &SharedCallbackState, py: Python<'_>) {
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

pub(super) fn ensure_owner(state: &CallbackState) -> PyResult<()> {
    if state.owner == thread::current().id() {
        Ok(())
    } else {
        Err(sytui_error(
            "callback.thread_mismatch",
            "callback dispatch must run on the registry's owning Python thread",
        ))
    }
}

pub(super) fn ensure_open(state: &CallbackState) -> PyResult<()> {
    if state.closed {
        Err(sytui_error("callback.registry.closed", "callback registry is closed"))
    } else {
        Ok(())
    }
}

pub(super) fn bounded_limit(value: usize, maximum: usize, name: &str) -> PyResult<usize> {
    if value == 0 || value > maximum {
        return Err(PyValueError::new_err(format!(
            "{name} must be a positive integer no greater than {maximum}"
        )));
    }
    Ok(value)
}

pub(super) fn running_asyncio_loop(py: Python<'_>) -> PyResult<Py<PyAny>> {
    let asyncio = py.import("asyncio")?;
    let loop_object = asyncio.getattr("get_running_loop")?.call0().map_err(|_| {
        sytui_error(
            "runtime.asyncio",
            "runtime.asyncio: no running event loop; pass a running loop",
        )
    })?;
    Ok(loop_object.unbind())
}

pub(super) fn validate_asyncio_loop(py: Python<'_>, event_loop: &Py<PyAny>) -> PyResult<()> {
    let event_loop = event_loop.bind(py);
    let is_closed = event_loop
        .call_method0("is_closed")
        .and_then(|value| value.extract::<bool>())
        .map_err(|_| sytui_error("runtime.asyncio", "runtime.asyncio: incompatible event loop"))?;
    if is_closed {
        return Err(sytui_error("runtime.asyncio", "runtime.asyncio: event loop is closed"));
    }
    let is_running = event_loop
        .call_method0("is_running")
        .and_then(|value| value.extract::<bool>())
        .map_err(|_| sytui_error("runtime.asyncio", "runtime.asyncio: incompatible event loop"))?;
    if !is_running {
        return Err(sytui_error("runtime.asyncio", "runtime.asyncio: event loop is not running"));
    }
    Ok(())
}

pub(super) fn begin_asyncio_dispatch(state: &SharedCallbackState, generation: u64) -> bool {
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

pub(super) fn asyncio_schedule_error(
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
    sytui_error("runtime.asyncio", format!("{message}: {error}"))
}

pub(super) fn ensure_sync_callback(callback: &Bound<'_, PyAny>) -> PyResult<()> {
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

pub(super) fn close_awaitable(py: Python<'_>, result: &Bound<'_, PyAny>) -> PyResult<bool> {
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

pub(super) fn event_error(error: ProtocolError) -> PyErr {
    sytui_error("event.protocol", format!("event.protocol: {error}"))
}
