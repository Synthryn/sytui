use super::{
    AsyncioScheduler, CallbackEvent, CallbackRegistry, CallbackState, CallbackWork, DispatchReport,
    EventTarget, MAX_EVENT_BYTES, SharedCallbackState, asyncio_schedule_error,
    begin_asyncio_dispatch, cancel_asyncio_handle, cancel_asyncio_handle_on_loop, clear_state,
    clear_state_with_python, close_awaitable, ensure_open, ensure_owner, event_error, lock_state,
    resequence_event, running_asyncio_loop, validate_asyncio_loop,
};
use crate::{extract_bounded_bytes, sytui_error};
use pyo3::{prelude::*, types::PyAnyMethods, types::PyCFunction};
use std::{sync::Arc, thread};
use sytui_protocol::{EventBatch, SemanticEvent};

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

impl CallbackRegistry {
    fn next_asyncio_generation(state: &mut CallbackState) -> u64 {
        state.next_asyncio_generation = state.next_asyncio_generation.wrapping_add(1);
        if state.next_asyncio_generation == 0 {
            state.next_asyncio_generation = 1;
        }
        state.next_asyncio_generation
    }

    pub(super) fn schedule_asyncio_inner(
        &self,
        py: Python<'_>,
        maximum: Option<usize>,
    ) -> PyResult<bool> {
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

    pub(super) fn enable_asyncio_inner(
        &self,
        py: Python<'_>,
        loop_object: Option<&Bound<'_, PyAny>>,
    ) -> PyResult<()> {
        let current_loop = running_asyncio_loop(py)?;
        let event_loop = match loop_object {
            Some(event_loop) if !event_loop.is(current_loop.bind(py)) => {
                return Err(sytui_error(
                    "runtime.asyncio",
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

    pub(super) fn disable_asyncio_inner(&self, py: Python<'_>) -> PyResult<bool> {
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

    pub(super) fn enqueue_object(&self, object: &Bound<'_, PyAny>) -> PyResult<DispatchReport> {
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

    pub(super) fn dispatch_inner(
        &self,
        py: Python<'_>,
        maximum: Option<usize>,
    ) -> PyResult<DispatchReport> {
        let limit = {
            let mut state = lock_state(&self.state)?;
            ensure_owner(&state)?;
            ensure_open(&state)?;
            if state.dispatching {
                return Err(sytui_error(
                    "callback.dispatch.active",
                    "callback dispatch is already active",
                ));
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

    pub(super) fn dispatch_events_inner(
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

    pub(crate) fn dispatch_from_session(
        &self,
        py: Python<'_>,
        maximum: Option<usize>,
    ) -> PyResult<DispatchReport> {
        self.dispatch_inner(py, maximum)
    }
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
