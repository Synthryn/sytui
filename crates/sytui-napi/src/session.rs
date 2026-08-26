//! Lifecycle and wake coordination for one native session.

use std::collections::VecDeque;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicU64, Ordering},
};

use napi::{
    Status,
    bindgen_prelude::Function,
    threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode},
};
use napi_derive::napi;
use sytui_engine::Engine;
use sytui_protocol::{MAX_PENDING_COMMITS, Mutation, MutationBatch};

use crate::{BindingError, BindingResult, CommitAck, NativeEvent};

const DEFAULT_EVENT_LIMIT: usize = MAX_PENDING_COMMITS as usize;

pub(super) enum WakeHandlerInner {
    Native(ThreadsafeFunction<(), (), (), Status>),
    #[cfg(test)]
    Test(Arc<AtomicU64>),
}

pub(super) type WakeHandler = Arc<WakeHandlerInner>;

#[cfg(test)]
pub(super) struct WakeDispatchHook {
    pub(super) armed: AtomicBool,
    pub(super) entered: Arc<std::sync::Barrier>,
    pub(super) release: Arc<std::sync::Barrier>,
}

#[cfg(test)]
impl WakeDispatchHook {
    fn wait_if_armed(&self) {
        if self.armed.swap(false, Ordering::AcqRel) {
            self.entered.wait();
            self.release.wait();
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct SemanticEvent {
    pub(super) transaction: u64,
    pub(super) node_count: usize,
}

#[derive(Debug)]
pub(super) struct SessionState {
    disposed: bool,
    pub(super) engine: Engine,
    pending: VecDeque<MutationBatch>,
    event_limit: usize,
}

impl Default for SessionState {
    fn default() -> Self {
        Self::with_event_limit(DEFAULT_EVENT_LIMIT)
    }
}

impl SessionState {
    fn with_event_limit(event_limit: usize) -> Self {
        Self {
            disposed: false,
            engine: Engine::new(),
            pending: VecDeque::new(),
            event_limit: event_limit.max(1),
        }
    }
}

impl SessionState {
    fn dispose(&mut self) -> BindingResult<()> {
        if self.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }

        self.disposed = true;
        self.pending = VecDeque::new();
        self.engine = Engine::new();
        Ok(())
    }
}

/// Opaque native session handle exposed to Node-API.
///
/// The state is intentionally private. JavaScript receives only the handle's
/// methods and cannot inspect or retain native implementation state.
#[napi]
pub struct NativeSession {
    pub(super) state: Arc<Mutex<SessionState>>,
    wake_count: Arc<AtomicU64>,
    pub(super) wake_handler: Arc<Mutex<Option<WakeHandler>>>,
    wake_dispatch: Arc<Mutex<()>>,
    wake_cleanup_complete: Arc<AtomicBool>,
    #[cfg(test)]
    wake_dispatch_hook: Option<Arc<WakeDispatchHook>>,
}

impl NativeSession {
    pub(super) fn new_handle() -> Self {
        Self::with_event_limit(DEFAULT_EVENT_LIMIT)
    }

    pub(super) fn with_event_limit(event_limit: usize) -> Self {
        Self {
            state: Arc::new(Mutex::new(SessionState::with_event_limit(event_limit))),
            wake_count: Arc::new(AtomicU64::new(0)),
            wake_handler: Arc::new(Mutex::new(None)),
            wake_dispatch: Arc::new(Mutex::new(())),
            wake_cleanup_complete: Arc::new(AtomicBool::new(false)),
            #[cfg(test)]
            wake_dispatch_hook: None,
        }
    }

    #[cfg(test)]
    pub(super) fn with_event_limit_and_wake_hook(
        event_limit: usize,
        wake_dispatch_hook: Arc<WakeDispatchHook>,
    ) -> Self {
        let mut session = Self::with_event_limit(event_limit);
        session.wake_dispatch_hook = Some(wake_dispatch_hook);
        session
    }

    fn dispatch_wake_locked(&self) -> BindingResult<()> {
        #[cfg(test)]
        if let Some(wake_dispatch_hook) = self.wake_dispatch_hook.as_ref() {
            wake_dispatch_hook.wait_if_armed();
        }
        let wake_handler = {
            let handler = self
                .wake_handler
                .lock()
                .map_err(|_| BindingError::internal("native session wake lock is poisoned"))?;
            handler.as_ref().cloned()
        };
        if let Some(wake_handler) = wake_handler {
            match wake_handler.as_ref() {
                WakeHandlerInner::Native(wake_handler) => {
                    let _ = wake_handler.call(Ok(()), ThreadsafeFunctionCallMode::NonBlocking);
                }
                #[cfg(test)]
                WakeHandlerInner::Test(wake_count) => {
                    wake_count.fetch_add(1, Ordering::AcqRel);
                }
            }
        }
        Ok(())
    }

    pub(super) fn dispose_handle(&self) -> BindingResult<()> {
        let _dispatch = self
            .wake_dispatch
            .lock()
            .map_err(|_| BindingError::internal("native session wake dispatch lock is poisoned"))?;
        {
            let mut state = self
                .state
                .lock()
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
            if state.disposed {
                if self.wake_cleanup_complete.load(Ordering::Acquire) {
                    return Err(BindingError::invalid_state("native session is already disposed"));
                }
            } else {
                state.dispose()?;
            }
        }
        let mut handler_slot = self
            .wake_handler
            .lock()
            .map_err(|_| BindingError::internal("native session wake lock is poisoned"))?;
        if let Some(wake_handler) = handler_slot.take() {
            match abort_wake_handler(wake_handler) {
                Ok(()) => {}
                Err(WakeHandlerAbortError::StillReferenced { error, handler }) => {
                    *handler_slot = Some(handler);
                    return Err(error);
                }
                Err(WakeHandlerAbortError::Failed(error)) => return Err(error),
            }
        }
        self.wake_count.store(0, Ordering::Release);
        self.wake_cleanup_complete.store(true, Ordering::Release);
        Ok(())
    }

    pub(super) fn is_disposed_handle(&self) -> BindingResult<bool> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        Ok(state.disposed && self.wake_cleanup_complete.load(Ordering::Acquire))
    }

    pub(super) fn commit_handle(&self, bytes: &[u8]) -> BindingResult<CommitAck> {
        let batch = MutationBatch::decode(bytes).map_err(|error| {
            BindingError::invalid_input(format!("invalid mutation batch: {error}"))
        })?;
        let transaction = batch
            .operations()
            .iter()
            .find_map(|operation| match operation {
                Mutation::Commit { transaction } => Some(transaction.get()),
                _ => None,
            })
            .ok_or_else(|| BindingError::invalid_input("mutation batch has no commit"))?;

        let _dispatch = self
            .wake_dispatch
            .lock()
            .map_err(|_| BindingError::internal("native session wake dispatch lock is poisoned"))?;
        let (queued, should_wake) = {
            let mut state = self
                .state
                .lock()
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
            if state.disposed {
                return Err(BindingError::invalid_state("native session is already disposed"));
            }
            if state.pending.len() >= state.event_limit {
                return Err(BindingError::invalid_state("native session event queue is full"));
            }
            let was_empty = state.pending.is_empty();
            state.pending.push_back(batch);
            (state.pending.len(), was_empty)
        };
        if should_wake {
            self.wake_count.fetch_add(1, Ordering::AcqRel);
            self.dispatch_wake_locked()?;
        }

        Ok(CommitAck {
            accepted: true,
            transaction: transaction.to_string(),
            queued: u32::try_from(queued).unwrap_or(u32::MAX),
            woke: should_wake,
        })
    }

    pub(super) fn drain_events_handle(&self, maximum: u32) -> BindingResult<Vec<NativeEvent>> {
        let maximum = usize::try_from(maximum)
            .map_err(|_| BindingError::invalid_input("event drain count is out of range"))?;
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        let count = maximum.min(state.pending.len());

        if maximum > 1 {
            let selected = state.pending.iter().take(count).cloned().collect::<Vec<_>>();
            let mut candidate = state.engine.clone();
            let mut events = Vec::with_capacity(count);
            for batch in &selected {
                let transaction = batch
                    .operations()
                    .iter()
                    .find_map(|operation| match operation {
                        Mutation::Commit { transaction } => Some(transaction.get()),
                        _ => None,
                    })
                    .ok_or_else(|| {
                        BindingError::internal("admitted mutation batch has no commit")
                    })?;
                candidate.apply_batch(batch).map_err(|error| {
                    BindingError::invalid_input(format!(
                        "mutation batch rejected during execution: {error}"
                    ))
                })?;
                let node_count = candidate.node_count();
                events.push(NativeEvent::from(SemanticEvent { transaction, node_count }));
            }
            state.engine = candidate;
            state.pending.drain(..count);
            return Ok(events);
        }

        let mut events = Vec::with_capacity(count);
        for _ in 0..count {
            let batch = state
                .pending
                .pop_front()
                .ok_or_else(|| BindingError::internal("native session pending queue changed"))?;
            let transaction = batch
                .operations()
                .iter()
                .find_map(|operation| match operation {
                    Mutation::Commit { transaction } => Some(transaction.get()),
                    _ => None,
                })
                .ok_or_else(|| BindingError::internal("admitted mutation batch has no commit"))?;
            state.engine.apply_batch(&batch).map_err(|error| {
                BindingError::invalid_input(format!(
                    "mutation batch rejected during execution: {error}"
                ))
            })?;
            let node_count = state.engine.node_count();
            events.push(NativeEvent::from(SemanticEvent { transaction, node_count }));
        }
        Ok(events)
    }

    pub(super) fn wake_count_handle(&self) -> u64 {
        self.wake_count.load(Ordering::Acquire)
    }

    pub(super) fn pending_events_handle(&self) -> BindingResult<usize> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        Ok(state.pending.len())
    }

    pub(super) fn replace_wake_handler(
        &self,
        wake_handler: Option<WakeHandler>,
    ) -> BindingResult<()> {
        let _dispatch = self
            .wake_dispatch
            .lock()
            .map_err(|_| BindingError::internal("native session wake dispatch lock is poisoned"))?;
        let should_rearm = {
            let state = self
                .state
                .lock()
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
            if state.disposed && wake_handler.is_some() {
                return Err(BindingError::invalid_state(
                    "cannot install a wake handler on a disposed native session",
                ));
            }
            let mut handler = self
                .wake_handler
                .lock()
                .map_err(|_| BindingError::internal("native session wake lock is poisoned"))?;
            if let Some(previous) = handler.take() {
                match abort_wake_handler(previous) {
                    Ok(()) => {}
                    Err(WakeHandlerAbortError::StillReferenced { error, handler: previous }) => {
                        *handler = Some(previous);
                        return Err(error);
                    }
                    Err(WakeHandlerAbortError::Failed(error)) => return Err(error),
                }
            }
            *handler = wake_handler;
            !state.pending.is_empty() && handler.is_some()
        };
        if should_rearm {
            self.dispatch_wake_locked()?;
        }
        Ok(())
    }

    pub(super) fn set_wake_handler_handle(
        &self,
        function: Option<Function<'_, (), ()>>,
    ) -> napi::Result<()> {
        let wake_handler: Option<WakeHandler> = function
            .map(|function| {
                function
                    .build_threadsafe_function::<()>()
                    .callee_handled::<true>()
                    .build_callback(|_| Ok(()))
            })
            .transpose()?
            .map(|wake_handler| Arc::new(WakeHandlerInner::Native(wake_handler)));
        self.replace_wake_handler(wake_handler).map_err(Into::into)
    }

    #[cfg(test)]
    pub(super) fn replace_test_wake_handler(
        &self,
        wake_count: Arc<AtomicU64>,
    ) -> BindingResult<()> {
        self.replace_wake_handler(Some(Arc::new(WakeHandlerInner::Test(wake_count))))
    }
}

enum WakeHandlerAbortError {
    StillReferenced { error: BindingError, handler: WakeHandler },
    Failed(BindingError),
}

#[expect(
    deprecated,
    reason = "The pinned Node-API crate exposes abort through this deprecated compatibility method."
)]
fn abort_wake_handler(wake_handler: WakeHandler) -> Result<(), WakeHandlerAbortError> {
    let inner = Arc::try_unwrap(wake_handler).map_err(|handler| {
        WakeHandlerAbortError::StillReferenced {
            error: BindingError::internal("native session wake handler is still in use"),
            handler,
        }
    })?;
    match inner {
        WakeHandlerInner::Native(wake_handler) => wake_handler.abort().map_err(|error| {
            WakeHandlerAbortError::Failed(BindingError::internal(format!(
                "failed to abort native wake handler: {error}"
            )))
        }),
        #[cfg(test)]
        WakeHandlerInner::Test(_) => Ok(()),
    }
}
