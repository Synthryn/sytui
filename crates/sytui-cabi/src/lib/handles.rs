use std::{
    collections::{BTreeMap, HashMap},
    panic::{AssertUnwindSafe, catch_unwind},
    sync::{
        Arc, Condvar, Mutex,
        atomic::{AtomicU64, Ordering},
    },
};

#[cfg(test)]
use std::sync::Barrier;

use sytui_engine::{Engine, Runtime, SessionHandle, UnicodeProfile};
use sytui_frontend::{CallbackBinding, CallbackHandle, HostHandle, SemanticDispatcher, ViewId};
use sytui_protocol::{CallbackToken, EventSequence};

use crate::types::{EventSnapshot, InputSnapshot};
use crate::{
    Failure, SYTUI_STATUS_INTERNAL_ERROR, SYTUI_STATUS_INVALID_HANDLE, SYTUI_STATUS_PANIC,
    SYTUI_STATUS_RUNTIME_ERROR, map_runtime_error, validate_focus_target,
};

/// Opaque runtime owner. Allocate with [`sytui_runtime_create`](crate::sytui_runtime_create).
#[repr(C)]
pub struct SytuiRuntime {
    pub(crate) inner: Arc<Mutex<Runtime>>,
}

/// Opaque session owner. Allocate with
/// [`sytui_runtime_open_session`](crate::sytui_runtime_open_session).
#[repr(C)]
pub struct SytuiSession {
    pub(crate) runtime: Arc<Mutex<Runtime>>,
    pub(crate) handle: SessionHandle,
    pub(crate) close: CloseGate,
    pub(crate) cell_frame_profile: Mutex<Option<UnicodeProfile>>,
    pub(crate) focus: Mutex<Option<HostHandle>>,
    pub(crate) observations: Mutex<ObservationState>,
    pub(crate) dispatcher: Mutex<DispatcherState>,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct ObservationState {
    pub(crate) input: Option<InputSnapshot>,
    pub(crate) events: Vec<EventSnapshot>,
}

pub(crate) struct DispatcherState {
    pub(crate) dispatcher: SemanticDispatcher,
    pub(crate) registrations: BTreeMap<CallbackToken, CallbackHandle>,
    pub(crate) registration_targets: HashMap<CallbackToken, HostHandle>,
    pub(crate) next_sequence: u64,
    pub(crate) callback_invocations: Arc<AtomicU64>,
}

impl DispatcherState {
    pub(crate) fn new(session: sytui_protocol::SessionId) -> Self {
        Self {
            dispatcher: SemanticDispatcher::for_session(session),
            registrations: BTreeMap::new(),
            registration_targets: HashMap::new(),
            next_sequence: 1,
            callback_invocations: Arc::new(AtomicU64::new(0)),
        }
    }

    pub(crate) fn register_target(
        &mut self,
        target: HostHandle,
        token: CallbackToken,
    ) -> Result<(), Failure> {
        if self.registration_targets.get(&token) == Some(&target) {
            return Ok(());
        }
        if let Some(registration) = self.registrations.remove(&token) {
            registration.remove();
            self.registration_targets.remove(&token);
        }
        let invocations = Arc::clone(&self.callback_invocations);
        let handle = self
            .dispatcher
            .register_binding(CallbackBinding::new(ViewId::from_handle(target), token), move |_| {
                invocations.fetch_add(1, Ordering::Relaxed);
            })
            .map_err(|_| Failure::new(SYTUI_STATUS_RUNTIME_ERROR))?;
        self.registrations.insert(token, handle);
        self.registration_targets.insert(token, target);
        Ok(())
    }

    pub(crate) fn next_sequence(&mut self) -> Result<EventSequence, Failure> {
        let sequence = EventSequence::new(self.next_sequence)
            .map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
        self.next_sequence = self
            .next_sequence
            .checked_add(1)
            .ok_or_else(|| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
        Ok(sequence)
    }

    pub(crate) fn transient_focus_registration(
        &self,
        target: HostHandle,
    ) -> Result<CallbackHandle, Failure> {
        self.dispatcher
            .register_for_target(target, |_| {})
            .map_err(|_| Failure::new(SYTUI_STATUS_RUNTIME_ERROR))
    }

    pub(crate) fn prune_targets(&mut self, engine: &Engine) {
        let stale = self
            .registration_targets
            .iter()
            .filter_map(|(token, target)| {
                let current_token =
                    engine.node(*target).ok().and_then(|node| node.callback_token());
                (validate_focus_target(engine, *target).is_err() || current_token != Some(*token))
                    .then_some(*token)
            })
            .collect::<Vec<_>>();
        for token in stale {
            if let Some(registration) = self.registrations.remove(&token) {
                registration.remove();
            }
            self.registration_targets.remove(&token);
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ClosePhase {
    Open,
    Closing(u64),
    Closed,
}

#[derive(Debug)]
pub(crate) struct CloseGate {
    state: Mutex<CloseState>,
    changed: Condvar,
    #[cfg(test)]
    pub(crate) waiter_hook: Mutex<Option<Arc<Barrier>>>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct CloseState {
    phase: ClosePhase,
    next_attempt: u64,
    last_outcome: Option<(u64, Result<(), Failure>)>,
    waiters: u32,
}

impl Default for CloseGate {
    fn default() -> Self {
        Self {
            state: Mutex::new(CloseState {
                phase: ClosePhase::Open,
                next_attempt: 0,
                last_outcome: None,
                waiters: 0,
            }),
            changed: Condvar::new(),
            #[cfg(test)]
            waiter_hook: Mutex::new(None),
        }
    }
}

/// Borrow a runtime handle through one synchronous ABI operation.
///
/// # Safety
/// If non-null, `pointer` must be a live runtime returned by this crate and
/// must not be released or mutably accessed for the returned reference's
/// lifetime.
pub(crate) unsafe fn runtime_ref<'a>(
    pointer: *mut SytuiRuntime,
) -> Result<&'a SytuiRuntime, Failure> {
    if pointer.is_null() {
        return Err(Failure::new(SYTUI_STATUS_INVALID_HANDLE));
    }
    // SAFETY: The caller guarantees that the runtime allocation remains live
    // and is not mutably accessed for the returned lifetime.
    Ok(unsafe { &*pointer })
}

/// Borrow a session handle through one synchronous ABI operation.
///
/// # Safety
/// If non-null, `pointer` must be a live session returned by this crate and
/// must not be released or mutably accessed for the returned reference's
/// lifetime.
pub(crate) unsafe fn session_ref<'a>(
    pointer: *mut SytuiSession,
) -> Result<&'a SytuiSession, Failure> {
    if pointer.is_null() {
        return Err(Failure::new(SYTUI_STATUS_INVALID_HANDLE));
    }
    // SAFETY: The caller guarantees that the session allocation remains live
    // and is not mutably accessed for the returned lifetime.
    Ok(unsafe { &*pointer })
}

pub(crate) fn lock_runtime(
    runtime: &Arc<Mutex<Runtime>>,
) -> Result<std::sync::MutexGuard<'_, Runtime>, Failure> {
    runtime.lock().map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))
}

pub(crate) fn lock_runtime_for_close(
    runtime: &Arc<Mutex<Runtime>>,
) -> std::sync::MutexGuard<'_, Runtime> {
    match runtime.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    }
}

fn lock_close_state(
    session: &SytuiSession,
) -> Result<std::sync::MutexGuard<'_, CloseState>, Failure> {
    session.close.state.lock().map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))
}

pub(crate) fn session_is_open(session: &SytuiSession) -> Result<(), Failure> {
    let state = lock_close_state(session)?;
    if matches!(state.phase, ClosePhase::Open) {
        Ok(())
    } else {
        Err(Failure::new(SYTUI_STATUS_INVALID_HANDLE))
    }
}

#[cfg(test)]
pub(crate) fn signal_close_waiter(session: &SytuiSession) {
    let hook = session.close.waiter_hook.lock().unwrap_or_else(|_| unreachable!()).take();
    if let Some(hook) = hook {
        hook.wait();
    }
}

pub(crate) fn close_session_with<F>(session: &SytuiSession, cleanup: F) -> Result<(), Failure>
where
    F: FnOnce() -> Result<(), Failure>,
{
    let mut waiting_for = None;
    let attempt = {
        let mut state = lock_close_state(session)?;
        loop {
            match state.phase {
                ClosePhase::Closed => return Ok(()),
                ClosePhase::Open => {
                    if state.waiters != 0 {
                        if let Some((completed, outcome)) = state.last_outcome {
                            if completed == state.next_attempt {
                                return outcome;
                            }
                        }
                    }
                    let attempt = state
                        .next_attempt
                        .checked_add(1)
                        .ok_or_else(|| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
                    state.next_attempt = attempt;
                    state.phase = ClosePhase::Closing(attempt);
                    break attempt;
                }
                ClosePhase::Closing(attempt) => {
                    if waiting_for.is_none() {
                        state.waiters = state
                            .waiters
                            .checked_add(1)
                            .ok_or_else(|| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
                        #[cfg(test)]
                        signal_close_waiter(session);
                        waiting_for = Some(attempt);
                    }
                    state = session
                        .close
                        .changed
                        .wait(state)
                        .map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
                    if let Some((completed, outcome)) = state.last_outcome {
                        if completed == attempt {
                            state.waiters = state.waiters.saturating_sub(1);
                            return outcome;
                        }
                    }
                }
            }
        }
    };

    let outcome = catch_unwind(AssertUnwindSafe(cleanup))
        .map_err(|_| Failure::new(SYTUI_STATUS_PANIC))
        .and_then(|result| result);

    let mut state = lock_close_state(session)?;
    state.last_outcome = Some((attempt, outcome));
    state.phase = if outcome.is_ok() { ClosePhase::Closed } else { ClosePhase::Open };
    session.close.changed.notify_all();
    outcome
}

pub(crate) fn close_session(session: &SytuiSession) -> Result<(), Failure> {
    close_session_with(session, || {
        let mut runtime = lock_runtime_for_close(&session.runtime);
        runtime.close_session(session.handle).map_err(|error| map_runtime_error(&error))?;
        runtime.close_domain(session.handle.domain()).map_err(|error| map_runtime_error(&error))
    })
}
