//! Owner-thread callback registry. It lives here, not in the engine, so the engine
//! never holds application code.

use std::{
    cell::RefCell,
    collections::{BTreeMap, BTreeSet, HashMap, VecDeque},
    fmt,
    rc::{Rc, Weak},
};

use sytui_protocol::{CallbackToken, HostHandle, SemanticEvent, ValueError};

use crate::CallbackBinding;

mod admission;
mod handles;
mod limits;
pub use handles::*;
pub use limits::*;

/// Maximum number of callbacks retained by a registry by default.
pub const MAX_CALLBACKS: usize = 4_096;
/// Maximum number of admitted but not yet invoked events.
pub const MAX_PENDING_CALLBACKS: usize = 4_096;
/// Maximum number of callbacks invoked by one default dispatch turn.
pub const DEFAULT_MAX_DISPATCH: usize = 32;

pub(crate) struct CallbackEntry {
    pub(crate) callback: EventCallback,
    pub(crate) target: Option<HostHandle>,
    pub(crate) registration: u64,
}

#[derive(Clone, Copy)]
struct InFlightCallback {
    registration: u64,
    target: Option<HostHandle>,
}

#[derive(Clone)]
pub(crate) struct QueuedCallback {
    pub(crate) event: SemanticEvent,
    pub(crate) token: CallbackToken,
    pub(crate) registration: u64,
}

struct CallbackState {
    entries: BTreeMap<CallbackToken, CallbackEntry>,
    targets: HashMap<HostHandle, CallbackToken>,
    queue: VecDeque<QueuedCallback>,
    cancelled: BTreeSet<(CallbackToken, u64)>,
    in_flight: BTreeMap<CallbackToken, InFlightCallback>,
    limits: CallbackLimits,
    next_registration: u64,
    dispatching: bool,
}

impl CallbackState {
    fn new(limits: CallbackLimits) -> Self {
        Self {
            entries: BTreeMap::new(),
            targets: HashMap::new(),
            queue: VecDeque::new(),
            cancelled: BTreeSet::new(),
            in_flight: BTreeMap::new(),
            limits,
            next_registration: 1,
            dispatching: false,
        }
    }
}

/// Owner-thread callback registry for typed semantic events.
#[derive(Clone)]
pub struct CallbackRegistry {
    state: Rc<RefCell<CallbackState>>,
}

impl fmt::Debug for CallbackRegistry {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let state = self.state.borrow();
        f.debug_struct("CallbackRegistry")
            .field("callbacks", &state.entries.len())
            .field("pending", &state.queue.len())
            .field("limits", &state.limits)
            .finish()
    }
}

impl Default for CallbackRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl CallbackRegistry {
    /// Construct a registry with the default callback bounds.
    #[must_use]
    pub fn new() -> Self {
        Self::from_limits(CallbackLimits::default())
    }

    /// Construct a registry with explicit bounds.
    ///
    /// # Errors
    ///
    /// Returns [`CallbackRegistryError::InvalidLimit`] when any bound is zero
    /// or exceeds the fixed registry ceiling.
    pub fn with_limits(limits: CallbackLimits) -> Result<Self, CallbackRegistryError> {
        limits.validate().map(Self::from_limits)
    }

    fn from_limits(limits: CallbackLimits) -> Self {
        Self { state: Rc::new(RefCell::new(CallbackState::new(limits))) }
    }

    /// Return the number of admitted events waiting for the owner.
    #[must_use]
    pub fn pending(&self) -> usize {
        self.state.borrow().queue.len()
    }

    /// Register a callback under a token already emitted by a mutation tree.
    ///
    /// Callbacks run synchronously on the owner thread, from a
    /// [`crate::SemanticDispatcher`] turn.
    ///
    /// # Errors
    ///
    /// Returns a registry error for a duplicate token or a full callback registry.
    pub fn register_with_token<F>(
        &self,
        token: CallbackToken,
        callback: F,
    ) -> Result<CallbackHandle, CallbackRegistryError>
    where
        F: FnMut(&SemanticEvent) + 'static,
    {
        self.register_inner(token, None, Box::new(callback))
    }

    /// Register a callback that also receives the pointer and focus events of
    /// the binding's retained node.
    ///
    /// # Errors
    ///
    /// Returns a registry error for a duplicate token or target, or a full registry.
    pub fn register_binding<F>(
        &self,
        binding: CallbackBinding,
        callback: F,
    ) -> Result<CallbackHandle, CallbackRegistryError>
    where
        F: FnMut(&SemanticEvent) + 'static,
    {
        self.register_inner(binding.token(), Some(binding.view().handle()), Box::new(callback))
    }

    /// Replace a callback while retaining its token and target.
    ///
    /// # Errors
    ///
    /// Returns a registry error when the token is stale.
    pub fn replace<F>(
        &self,
        token: CallbackToken,
        callback: F,
    ) -> Result<CallbackHandle, CallbackRegistryError>
    where
        F: FnMut(&SemanticEvent) + 'static,
    {
        let mut state = self.state.borrow_mut();
        let Some(old) = state.entries.remove(&token) else {
            return Err(CallbackRegistryError::StaleToken(token));
        };
        remove_queued(&mut state, token);
        let registration = next_registration(&mut state)?;
        state.entries.insert(
            token,
            CallbackEntry { callback: Box::new(callback), target: old.target, registration },
        );
        Ok(CallbackHandle { token, registration, state: Rc::downgrade(&self.state) })
    }

    /// Remove one callback and any queued event for its token.
    #[must_use]
    pub fn remove(&self, token: CallbackToken) -> bool {
        let mut state = self.state.borrow_mut();
        remove_token(&mut state, token, None)
    }

    fn register_inner(
        &self,
        token: CallbackToken,
        target: Option<HostHandle>,
        callback: EventCallback,
    ) -> Result<CallbackHandle, CallbackRegistryError> {
        let mut state = self.state.borrow_mut();
        if state.entries.contains_key(&token) || state.in_flight.contains_key(&token) {
            return Err(CallbackRegistryError::DuplicateToken(token));
        }
        if let Some(target) = target
            && state.targets.contains_key(&target)
        {
            return Err(CallbackRegistryError::TargetAlreadyRegistered(target));
        }
        if resident_callback_count(&state) >= state.limits.max_callbacks {
            return Err(CallbackRegistryError::CallbackLimitExceeded {
                maximum: state.limits.max_callbacks,
            });
        }
        let registration = next_registration(&mut state)?;
        if let Some(target) = target {
            state.targets.insert(target, token);
        }
        state.entries.insert(token, CallbackEntry { callback, target, registration });
        Ok(CallbackHandle { token, registration, state: Rc::downgrade(&self.state) })
    }
}
