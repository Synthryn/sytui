//! Owner-thread callback registration for semantic events.
//!
//! The registry deliberately stores callbacks in the frontend crate rather
//! than in the retained engine.  A caller can therefore feed it already
//! decoded [`sytui_protocol::SemanticEvent`] values without giving the engine
//! an application callback, a thread, or an async runtime.

use std::{
    cell::RefCell,
    collections::{BTreeMap, BTreeSet, HashMap, VecDeque},
    fmt,
    marker::PhantomData,
    rc::{Rc, Weak},
};

use sytui_protocol::{CallbackToken, HostHandle, SemanticEvent, SessionId, ValueError};

use crate::{CallbackBinding, ViewId};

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

struct StagedCallback {
    callback: EventCallback,
    target: Option<HostHandle>,
    registration: u64,
    replaces_token: CallbackToken,
    replaces_registration: u64,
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
    staged: BTreeMap<CallbackToken, StagedCallback>,
    targets: HashMap<HostHandle, CallbackToken>,
    queue: VecDeque<QueuedCallback>,
    cancelled: BTreeSet<(CallbackToken, u64)>,
    in_flight: BTreeMap<CallbackToken, InFlightCallback>,
    owner_session: Option<SessionId>,
    limits: CallbackLimits,
    next_token: u64,
    next_registration: u64,
    dispatching: bool,
    closed: bool,
}

impl CallbackState {
    fn new(limits: CallbackLimits, owner_session: Option<SessionId>) -> Self {
        Self {
            entries: BTreeMap::new(),
            staged: BTreeMap::new(),
            targets: HashMap::new(),
            queue: VecDeque::new(),
            cancelled: BTreeSet::new(),
            in_flight: BTreeMap::new(),
            owner_session,
            limits,
            next_token: 1,
            next_registration: 1,
            dispatching: false,
            closed: false,
        }
    }
}

/// Owner-thread callback registry for typed semantic events.
pub struct CallbackRegistry {
    state: Rc<RefCell<CallbackState>>,
    _owner_thread: PhantomData<Rc<()>>,
}

impl fmt::Debug for CallbackRegistry {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let state = self.state.borrow();
        formatter
            .debug_struct("CallbackRegistry")
            .field("callbacks", &state.entries.len())
            .field("pending", &state.queue.len())
            .field("closed", &state.closed)
            .field("limits", &state.limits)
            .finish()
    }
}

impl Clone for CallbackRegistry {
    fn clone(&self) -> Self {
        Self { state: Rc::clone(&self.state), _owner_thread: PhantomData }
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
        Self {
            state: Rc::new(RefCell::new(CallbackState::new(CallbackLimits::default(), None))),
            _owner_thread: PhantomData,
        }
    }

    /// Construct a registry that rejects targets from another session.
    /// The default bounds are always valid; use
    /// [`Self::with_session_and_limits`] when limits are caller supplied.
    #[must_use]
    pub fn for_session(session: SessionId) -> Self {
        Self {
            state: Rc::new(RefCell::new(CallbackState::new(
                CallbackLimits::default(),
                Some(session),
            ))),
            _owner_thread: PhantomData,
        }
    }

    /// Construct a registry with explicit bounds.
    ///
    /// # Errors
    ///
    /// Returns [`CallbackRegistryError::InvalidLimit`] when any bound is zero
    /// or exceeds the fixed registry ceiling.
    pub fn with_limits(limits: CallbackLimits) -> Result<Self, CallbackRegistryError> {
        Self::with_optional_session(limits, None)
    }

    /// Compatibility alias for [`Self::with_limits`].
    ///
    /// # Errors
    ///
    /// Returns [`CallbackRegistryError::InvalidLimit`] for an unsupported bound.
    pub fn new_with_limits(limits: CallbackLimits) -> Result<Self, CallbackRegistryError> {
        Self::with_limits(limits)
    }

    /// Compatibility alias for [`Self::for_session`].
    #[must_use]
    pub fn with_session(session: SessionId) -> Self {
        Self::for_session(session)
    }

    /// Construct a session-bound registry with explicit bounds.
    ///
    /// # Errors
    ///
    /// Returns [`CallbackRegistryError::InvalidLimit`] for an unsupported bound.
    pub fn with_session_and_limits(
        session: SessionId,
        limits: CallbackLimits,
    ) -> Result<Self, CallbackRegistryError> {
        Self::with_optional_session(limits, Some(session))
    }

    /// Compatibility alias for [`Self::with_session_and_limits`].
    ///
    /// # Errors
    ///
    /// Returns [`CallbackRegistryError::InvalidLimit`] for an unsupported bound.
    pub fn for_session_with_limits(
        session: SessionId,
        limits: CallbackLimits,
    ) -> Result<Self, CallbackRegistryError> {
        Self::with_session_and_limits(session, limits)
    }

    fn with_optional_session(
        limits: CallbackLimits,
        owner_session: Option<SessionId>,
    ) -> Result<Self, CallbackRegistryError> {
        let limits = limits.validate()?;
        Ok(Self {
            state: Rc::new(RefCell::new(CallbackState::new(limits, owner_session))),
            _owner_thread: PhantomData,
        })
    }

    /// Return the configured callback limits.
    #[must_use]
    pub fn limits(&self) -> CallbackLimits {
        self.state.borrow().limits
    }

    /// Return the optional session enforced for callback targets.
    #[must_use]
    pub fn session(&self) -> Option<SessionId> {
        self.state.borrow().owner_session
    }

    /// Return the number of live callback registrations.
    #[must_use]
    pub fn len(&self) -> usize {
        let state = self.state.borrow();
        state.entries.len().saturating_add(state.in_flight.len())
    }

    /// Return whether no callbacks are registered.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Return the number of admitted events waiting for the owner.
    #[must_use]
    pub fn pending(&self) -> usize {
        self.state.borrow().queue.len()
    }

    /// Return whether the registry has been closed.
    #[must_use]
    pub fn is_closed(&self) -> bool {
        self.state.borrow().closed
    }

    /// Register a callback under an explicit token, binding, target, or an
    /// automatically allocated token (`()`).
    ///
    /// Callbacks are invoked synchronously by [`crate::SemanticDispatcher`]
    /// on the owner thread. They must not be `Send`; the registry never starts
    /// a worker or invokes application code from the engine.
    ///
    /// # Errors
    ///
    /// Returns a registry error for a duplicate token, foreign target, or bound.
    pub fn register<K, F>(
        &self,
        registration: K,
        callback: F,
    ) -> Result<CallbackHandle, CallbackRegistryError>
    where
        K: Into<CallbackRegistration>,
        F: FnMut(&SemanticEvent) + 'static,
    {
        let registration = registration.into();
        let (token, target) = match registration {
            CallbackRegistration::Automatic => (None, None),
            CallbackRegistration::Token(token) => (Some(token), None),
            CallbackRegistration::Binding(binding) => {
                (Some(binding.token()), Some(binding.view().handle()))
            }
            CallbackRegistration::Target(target) => (None, Some(target)),
        };
        self.register_inner(token, target, Box::new(callback))
    }

    /// Register a callback with an automatically allocated token.
    ///
    /// # Errors
    ///
    /// Returns a registry error when the callback bound or token space is exhausted.
    pub fn register_callback<F>(&self, callback: F) -> Result<CallbackHandle, CallbackRegistryError>
    where
        F: FnMut(&SemanticEvent) + 'static,
    {
        self.register((), callback)
    }

    /// Register a callback under a token already emitted by a mutation tree.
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
        self.register(token, callback)
    }

    /// Compatibility alias for [`Self::register_with_token`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::register_with_token`].
    pub fn register_token<F>(
        &self,
        token: CallbackToken,
        callback: F,
    ) -> Result<CallbackHandle, CallbackRegistryError>
    where
        F: FnMut(&SemanticEvent) + 'static,
    {
        self.register_with_token(token, callback)
    }

    /// Compatibility alias for [`Self::register_with_token`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::register_with_token`].
    pub fn register_callback_with_token<F>(
        &self,
        token: CallbackToken,
        callback: F,
    ) -> Result<CallbackHandle, CallbackRegistryError>
    where
        F: FnMut(&SemanticEvent) + 'static,
    {
        self.register_with_token(token, callback)
    }

    /// Register a callback using facade callback-binding metadata.
    ///
    /// # Errors
    ///
    /// Returns a registry error for a duplicate token, foreign session, or target.
    pub fn register_binding<F>(
        &self,
        binding: CallbackBinding,
        callback: F,
    ) -> Result<CallbackHandle, CallbackRegistryError>
    where
        F: FnMut(&SemanticEvent) + 'static,
    {
        self.register(binding, callback)
    }

    /// Register an automatically allocated callback for one retained target.
    ///
    /// # Errors
    ///
    /// Returns a registry error for a foreign or already registered target.
    pub fn register_for_target<F>(
        &self,
        target: impl Into<HostHandle>,
        callback: F,
    ) -> Result<CallbackHandle, CallbackRegistryError>
    where
        F: FnMut(&SemanticEvent) + 'static,
    {
        self.register(CallbackRegistration::Target(target.into()), callback)
    }

    /// Bind an existing callback token to a retained target.
    ///
    /// # Errors
    ///
    /// Returns a registry error for a stale token, foreign session, or duplicate target.
    pub fn bind_target(
        &self,
        token: CallbackToken,
        target: impl Into<HostHandle>,
    ) -> Result<(), CallbackRegistryError> {
        let target = target.into();
        let mut state = self.state.borrow_mut();
        ensure_open(&state)?;
        validate_session(state.owner_session, target.session())?;
        if let Some(previous) = state.targets.get(&target) {
            if *previous != token {
                return Err(CallbackRegistryError::TargetAlreadyRegistered(target));
            }
        }
        let old_target =
            state.entries.get(&token).ok_or(CallbackRegistryError::StaleToken(token))?.target;
        if let Some(old_target) = old_target {
            state.targets.remove(&old_target);
        }
        state.targets.insert(target, token);
        let entry =
            state.entries.get_mut(&token).ok_or(CallbackRegistryError::StaleToken(token))?;
        entry.target = Some(target);
        remove_queued(&mut state, token);
        Ok(())
    }

    /// Replace a callback while retaining its token and target.
    ///
    /// # Errors
    ///
    /// Returns a registry error when the token is stale or the registry is closed.
    pub fn replace<F>(
        &self,
        token: CallbackToken,
        callback: F,
    ) -> Result<CallbackHandle, CallbackRegistryError>
    where
        F: FnMut(&SemanticEvent) + 'static,
    {
        let mut state = self.state.borrow_mut();
        ensure_open(&state)?;
        let Some(old) = state.entries.remove(&token) else {
            return Err(CallbackRegistryError::StaleToken(token));
        };
        if let Some(target) = old.target {
            state.targets.remove(&target);
        }
        state.staged.retain(|_, replacement| replacement.replaces_token != token);
        remove_queued(&mut state, token);
        let registration = next_registration(&mut state)?;
        let target = old.target;
        if let Some(target) = target {
            state.targets.insert(target, token);
        }
        state
            .entries
            .insert(token, CallbackEntry { callback: Box::new(callback), target, registration });
        Ok(CallbackHandle { token, registration, target, state: Rc::downgrade(&self.state) })
    }

    /// Stage a token replacement. The old callback remains active until the
    /// returned reservation is committed.
    ///
    /// # Errors
    ///
    /// Returns a registry error for stale, duplicate, or equal replacement tokens.
    pub fn stage_replacement<F>(
        &self,
        replaces_token: CallbackToken,
        token: CallbackToken,
        callback: F,
    ) -> Result<CallbackReservation, CallbackRegistryError>
    where
        F: FnMut(&SemanticEvent) + 'static,
    {
        self.stage_replacement_for_target(replaces_token, token, None, callback)
    }

    /// Stage a replacement with a new callback target.
    ///
    /// # Errors
    ///
    /// Returns a registry error for stale, duplicate, or foreign replacement targets.
    pub fn stage_replacement_binding<F>(
        &self,
        replaces_token: CallbackToken,
        binding: CallbackBinding,
        callback: F,
    ) -> Result<CallbackReservation, CallbackRegistryError>
    where
        F: FnMut(&SemanticEvent) + 'static,
    {
        self.stage_replacement_for_target(
            replaces_token,
            binding.token(),
            Some(binding.view().handle()),
            callback,
        )
    }

    fn stage_replacement_for_target<F>(
        &self,
        replaces_token: CallbackToken,
        token: CallbackToken,
        target: Option<HostHandle>,
        callback: F,
    ) -> Result<CallbackReservation, CallbackRegistryError>
    where
        F: FnMut(&SemanticEvent) + 'static,
    {
        if replaces_token == token {
            return Err(CallbackRegistryError::InvalidInput(
                "callback replacement token must differ",
            ));
        }
        let mut state = self.state.borrow_mut();
        ensure_open(&state)?;
        let Some(replaces) = state.entries.get(&replaces_token) else {
            return Err(CallbackRegistryError::StaleToken(replaces_token));
        };
        let replaces_registration = replaces.registration;
        let target = target.or(replaces.target);
        if state.staged.values().any(|entry| entry.replaces_token == replaces_token) {
            return Err(CallbackRegistryError::InvalidInput(
                "callback replacement is already staged",
            ));
        }
        if state.entries.contains_key(&token)
            || state.staged.contains_key(&token)
            || state.in_flight.contains_key(&token)
        {
            return Err(CallbackRegistryError::DuplicateToken(token));
        }
        if resident_callback_count(&state) >= state.limits.max_callbacks {
            return Err(CallbackRegistryError::CallbackLimitExceeded {
                maximum: state.limits.max_callbacks,
            });
        }
        if let Some(target) = target {
            validate_session(state.owner_session, target.session())?;
            if let Some(owner) = state.targets.get(&target) {
                if *owner != replaces_token {
                    return Err(CallbackRegistryError::TargetAlreadyRegistered(target));
                }
            }
        }
        let registration = next_registration(&mut state)?;
        state.staged.insert(
            token,
            StagedCallback {
                callback: Box::new(callback),
                target,
                registration,
                replaces_token,
                replaces_registration,
            },
        );
        Ok(CallbackReservation {
            token,
            registration,
            replaces_token,
            state: Rc::downgrade(&self.state),
        })
    }

    /// Remove one callback and any queued event for its token.
    #[must_use]
    pub fn remove(&self, token: CallbackToken) -> bool {
        let mut state = self.state.borrow_mut();
        remove_token(&mut state, token, None)
    }

    /// Compatibility alias for [`Self::remove`].
    #[must_use]
    pub fn unregister(&self, token: CallbackToken) -> bool {
        self.remove(token)
    }

    /// Compatibility alias for [`Self::remove`].
    #[must_use]
    pub fn unregister_callback(&self, token: CallbackToken) -> bool {
        self.remove(token)
    }

    /// Compatibility alias for [`Self::remove`].
    #[must_use]
    pub fn cancel(&self, token: CallbackToken) -> bool {
        self.remove(token)
    }

    /// Close the registry and drop callbacks and pending events.
    #[must_use]
    pub fn close(&self) -> bool {
        let mut state = self.state.borrow_mut();
        if state.closed {
            return false;
        }
        state.closed = true;
        state.entries.clear();
        state.staged.clear();
        state.targets.clear();
        state.queue.clear();
        state.cancelled.clear();
        state.in_flight.clear();
        true
    }

    fn register_inner(
        &self,
        requested_token: Option<CallbackToken>,
        target: Option<HostHandle>,
        callback: EventCallback,
    ) -> Result<CallbackHandle, CallbackRegistryError> {
        let mut state = self.state.borrow_mut();
        ensure_open(&state)?;
        if let Some(token) = requested_token {
            if state.entries.contains_key(&token)
                || state.staged.contains_key(&token)
                || state.in_flight.contains_key(&token)
            {
                return Err(CallbackRegistryError::DuplicateToken(token));
            }
        }
        if let Some(target) = target {
            validate_session(state.owner_session, target.session())?;
            if state.targets.contains_key(&target) {
                return Err(CallbackRegistryError::TargetAlreadyRegistered(target));
            }
        }
        if resident_callback_count(&state) >= state.limits.max_callbacks {
            return Err(CallbackRegistryError::CallbackLimitExceeded {
                maximum: state.limits.max_callbacks,
            });
        }
        let token = match requested_token {
            Some(token) => token,
            None => allocate_token(&mut state)?,
        };
        let registration = next_registration(&mut state)?;
        if let Some(target) = target {
            state.targets.insert(target, token);
        }
        state.entries.insert(token, CallbackEntry { callback, target, registration });
        Ok(CallbackHandle { token, registration, target, state: Rc::downgrade(&self.state) })
    }

    fn commit_staged(
        &self,
        token: CallbackToken,
        registration: u64,
    ) -> Result<CallbackHandle, CallbackRegistryError> {
        let mut state = self.state.borrow_mut();
        ensure_open(&state)?;
        let Some(staged) = state.staged.remove(&token) else {
            return Err(CallbackRegistryError::StaleToken(token));
        };
        if staged.registration != registration {
            state.staged.insert(token, staged);
            return Err(CallbackRegistryError::StaleToken(token));
        }
        let replaces_token = staged.replaces_token;
        let Some(old) = state.entries.get(&staged.replaces_token) else {
            state.staged.insert(token, staged);
            return Err(CallbackRegistryError::StaleToken(replaces_token));
        };
        if old.registration != staged.replaces_registration {
            state.staged.insert(token, staged);
            return Err(CallbackRegistryError::StaleToken(replaces_token));
        }
        if let Some(target) = staged.target {
            if let Some(previous) = state.targets.get(&target) {
                if *previous != staged.replaces_token {
                    state.staged.insert(token, staged);
                    return Err(CallbackRegistryError::TargetAlreadyRegistered(target));
                }
            }
        }
        let old = state
            .entries
            .remove(&staged.replaces_token)
            .ok_or(CallbackRegistryError::StaleToken(staged.replaces_token))?;
        if let Some(old_target) = old.target {
            state.targets.remove(&old_target);
        }
        remove_queued(&mut state, staged.replaces_token);
        if let Some(target) = staged.target {
            state.targets.insert(target, token);
        }
        let target = staged.target;
        state
            .entries
            .insert(token, CallbackEntry { callback: staged.callback, target, registration });
        Ok(CallbackHandle { token, registration, target, state: Rc::downgrade(&self.state) })
    }
}
