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

/// Maximum number of callbacks retained by a registry by default.
pub const MAX_CALLBACKS: usize = 4_096;
/// Maximum number of admitted but not yet invoked events.
pub const MAX_PENDING_CALLBACKS: usize = 4_096;
/// Maximum number of callbacks invoked by one default dispatch turn.
pub const DEFAULT_MAX_DISPATCH: usize = 32;

/// A callback invoked by the frontend owner for one semantic event.
pub type EventCallback = Box<dyn FnMut(&SemanticEvent) + 'static>;

/// Limits applied before callback or event state is admitted.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CallbackLimits {
    max_callbacks: usize,
    max_pending: usize,
    max_per_dispatch: usize,
}

impl CallbackLimits {
    /// Construct callback limits.
    #[must_use]
    pub const fn new(max_callbacks: usize, max_pending: usize, max_per_dispatch: usize) -> Self {
        Self { max_callbacks, max_pending, max_per_dispatch }
    }

    /// Return the callback registration bound.
    #[must_use]
    pub const fn max_callbacks(self) -> usize {
        self.max_callbacks
    }

    /// Return the pending-event bound.
    #[must_use]
    pub const fn max_pending(self) -> usize {
        self.max_pending
    }

    /// Return the per-turn callback bound.
    #[must_use]
    pub const fn max_per_dispatch(self) -> usize {
        self.max_per_dispatch
    }

    fn validate(self) -> Result<Self, CallbackRegistryError> {
        if self.max_callbacks == 0 || self.max_callbacks > MAX_CALLBACKS {
            return Err(CallbackRegistryError::InvalidLimit {
                name: "max_callbacks",
                value: self.max_callbacks,
                maximum: MAX_CALLBACKS,
            });
        }
        if self.max_pending == 0 || self.max_pending > MAX_PENDING_CALLBACKS {
            return Err(CallbackRegistryError::InvalidLimit {
                name: "max_pending",
                value: self.max_pending,
                maximum: MAX_PENDING_CALLBACKS,
            });
        }
        if self.max_per_dispatch == 0 || self.max_per_dispatch > MAX_PENDING_CALLBACKS {
            return Err(CallbackRegistryError::InvalidLimit {
                name: "max_per_dispatch",
                value: self.max_per_dispatch,
                maximum: MAX_PENDING_CALLBACKS,
            });
        }
        if self.max_per_dispatch > self.max_pending {
            return Err(CallbackRegistryError::InvalidLimit {
                name: "max_per_dispatch",
                value: self.max_per_dispatch,
                maximum: self.max_pending,
            });
        }
        Ok(self)
    }
}

impl Default for CallbackLimits {
    fn default() -> Self {
        Self::new(MAX_CALLBACKS, MAX_PENDING_CALLBACKS, DEFAULT_MAX_DISPATCH)
    }
}

/// A callback key accepted by [`CallbackRegistry::register`].
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CallbackRegistration {
    /// Allocate a token without a retained-node target.
    Automatic,
    /// Register against an existing protocol callback token.
    Token(CallbackToken),
    /// Register a token and its generation-checked retained-node target.
    Binding(CallbackBinding),
    /// Allocate a token and route pointer/focus events for this retained node
    /// to it.
    Target(HostHandle),
}

impl From<()> for CallbackRegistration {
    fn from((): ()) -> Self {
        Self::Automatic
    }
}

impl From<CallbackToken> for CallbackRegistration {
    fn from(token: CallbackToken) -> Self {
        Self::Token(token)
    }
}

impl From<CallbackBinding> for CallbackRegistration {
    fn from(binding: CallbackBinding) -> Self {
        Self::Binding(binding)
    }
}

impl From<ViewId> for CallbackRegistration {
    fn from(view: ViewId) -> Self {
        Self::Target(view.handle())
    }
}

impl From<HostHandle> for CallbackRegistration {
    fn from(target: HostHandle) -> Self {
        Self::Target(target)
    }
}

/// Errors raised by callback registration or owner-thread dispatch.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CallbackRegistryError {
    /// The registry no longer admits work.
    Closed,
    /// A dispatch turn attempted to start while another turn is active.
    Reentrant,
    /// A requested token is already registered or staged.
    DuplicateToken(CallbackToken),
    /// A token no longer identifies a live callback.
    StaleToken(CallbackToken),
    /// A target belongs to a different session than the registry.
    ForeignSession { expected: SessionId, actual: SessionId },
    /// A callback was registered for a different generation-checked target.
    ForeignTarget { expected: HostHandle, actual: Option<HostHandle> },
    /// A callback panicked while the owner was invoking it.
    CallbackPanicked,
    /// A second callback attempted to claim one exact retained target.
    TargetAlreadyRegistered(HostHandle),
    /// The callback registry bound was reached.
    CallbackLimitExceeded { maximum: usize },
    /// The pending event bound was reached.
    PendingLimitExceeded { maximum: usize },
    /// The callback-token space is exhausted.
    TokenExhausted,
    /// The internal registration-generation space is exhausted.
    RegistrationExhausted,
    /// A requested limit is outside the supported bound.
    InvalidLimit { name: &'static str, value: usize, maximum: usize },
    /// The caller supplied an invalid authoring value.
    InvalidInput(&'static str),
}

impl CallbackRegistryError {
    /// Return a stable category for the error.
    #[must_use]
    pub const fn code(self) -> &'static str {
        match self {
            Self::Closed => "frontend.callback.closed",
            Self::Reentrant => "frontend.callback.reentrant",
            Self::DuplicateToken(_) => "frontend.callback.duplicate_token",
            Self::StaleToken(_) => "frontend.callback.stale_token",
            Self::ForeignSession { .. } => "frontend.callback.foreign_session",
            Self::ForeignTarget { .. } => "frontend.callback.foreign_target",
            Self::CallbackPanicked => "frontend.callback.panicked",
            Self::TargetAlreadyRegistered(_) => "frontend.callback.duplicate_target",
            Self::CallbackLimitExceeded { .. } => "frontend.callback.limit",
            Self::PendingLimitExceeded { .. } => "frontend.callback.pending_limit",
            Self::TokenExhausted => "frontend.callback.token_exhausted",
            Self::RegistrationExhausted => "frontend.callback.registration_exhausted",
            Self::InvalidLimit { .. } => "frontend.callback.invalid_limit",
            Self::InvalidInput(_) => "frontend.callback.invalid_input",
        }
    }
}

impl fmt::Display for CallbackRegistryError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Closed => formatter.write_str("callback registry is closed"),
            Self::Reentrant => formatter.write_str("callback dispatch is already active"),
            Self::DuplicateToken(token) => {
                write!(formatter, "callback token {} is already registered", token.get())
            }
            Self::StaleToken(token) => {
                write!(formatter, "callback token {} is stale or unknown", token.get())
            }
            Self::ForeignSession { expected, actual } => write!(
                formatter,
                "callback target belongs to session {}, expected session {}",
                actual.get(),
                expected.get()
            ),
            Self::ForeignTarget { expected, actual } => write!(
                formatter,
                "callback target {expected} does not match event target {actual:?}"
            ),
            Self::CallbackPanicked => formatter.write_str("semantic callback panicked"),
            Self::TargetAlreadyRegistered(target) => {
                write!(formatter, "callback target {target} is already registered")
            }
            Self::CallbackLimitExceeded { maximum } => {
                write!(formatter, "callback registry limit {maximum} was exceeded")
            }
            Self::PendingLimitExceeded { maximum } => {
                write!(formatter, "pending callback limit {maximum} was exceeded")
            }
            Self::TokenExhausted => formatter.write_str("callback token space is exhausted"),
            Self::RegistrationExhausted => {
                formatter.write_str("callback registration space is exhausted")
            }
            Self::InvalidLimit { name, value, maximum } => {
                write!(formatter, "{name} value {value} must be between 1 and {maximum}")
            }
            Self::InvalidInput(message) => formatter.write_str(message),
        }
    }
}

impl std::error::Error for CallbackRegistryError {}

impl From<ValueError> for CallbackRegistryError {
    fn from(_: ValueError) -> Self {
        Self::InvalidInput("callback token must be a non-zero protocol identifier")
    }
}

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
    pub fn remove(&self, token: CallbackToken) -> bool {
        let mut state = self.state.borrow_mut();
        remove_token(&mut state, token, None)
    }

    /// Compatibility alias for [`Self::remove`].
    pub fn unregister(&self, token: CallbackToken) -> bool {
        self.remove(token)
    }

    /// Compatibility alias for [`Self::remove`].
    pub fn unregister_callback(&self, token: CallbackToken) -> bool {
        self.remove(token)
    }

    /// Compatibility alias for [`Self::remove`].
    pub fn cancel(&self, token: CallbackToken) -> bool {
        self.remove(token)
    }

    /// Close the registry and drop callbacks and pending events.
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

    pub(crate) fn admit(&self, event: SemanticEvent) -> Result<Admission, CallbackRegistryError> {
        let mut state = self.state.borrow_mut();
        ensure_open(&state)?;
        let Some((token, registration, target)) = route(&state, &event)? else {
            return Ok(Admission::Ignored);
        };
        if state.queue.len() >= state.limits.max_pending {
            return Err(CallbackRegistryError::PendingLimitExceeded {
                maximum: state.limits.max_pending,
            });
        }
        state.queue.push_back(QueuedCallback { event, token, registration });
        Ok(Admission::Queued { token, registration, target })
    }

    /// Admit a batch atomically.
    ///
    /// The caller's iterator may itself read this registry (for example
    /// through `callbacks().pending()`), so no registry borrow is held while
    /// the iterator runs. Each event is routed under a brief borrow, and the
    /// whole staged batch is revalidated (open state, capacity, registration
    /// identity) under one final borrow before it is committed.
    pub(crate) fn admit_batch(
        &self,
        events: impl IntoIterator<Item = SemanticEvent>,
    ) -> Result<BatchAdmission, CallbackRegistryError> {
        ensure_open(&self.state.borrow())?;
        let mut ignored = 0_usize;
        let mut queued = Vec::new();
        for event in events {
            let state = self.state.borrow();
            ensure_open(&state)?;
            let available = state.limits.max_pending.saturating_sub(state.queue.len());
            let Some((token, registration, _)) = route(&state, &event)? else {
                ignored = ignored.saturating_add(1);
                continue;
            };
            if queued.len() >= available {
                return Err(CallbackRegistryError::PendingLimitExceeded {
                    maximum: state.limits.max_pending,
                });
            }
            queued.push(QueuedCallback { event, token, registration });
        }
        let mut state = self.state.borrow_mut();
        ensure_open(&state)?;
        let available = state.limits.max_pending.saturating_sub(state.queue.len());
        if queued.len() > available {
            return Err(CallbackRegistryError::PendingLimitExceeded {
                maximum: state.limits.max_pending,
            });
        }
        let mut committed = Vec::with_capacity(queued.len());
        for item in queued {
            match route(&state, &item.event)? {
                Some((token, registration, _))
                    if token == item.token && registration == item.registration =>
                {
                    committed.push(item);
                }
                _ => ignored = ignored.saturating_add(1),
            }
        }
        let accepted = committed.len();
        state.queue.extend(committed);
        Ok(BatchAdmission { accepted, ignored })
    }

    pub(crate) fn begin_dispatch(&self) -> Result<usize, CallbackRegistryError> {
        let mut state = self.state.borrow_mut();
        ensure_open(&state)?;
        if state.dispatching {
            return Err(CallbackRegistryError::Reentrant);
        }
        state.dispatching = true;
        Ok(state.limits.max_per_dispatch)
    }

    pub(crate) fn end_dispatch(&self) {
        self.state.borrow_mut().dispatching = false;
    }

    pub(crate) fn is_dispatching(&self) -> bool {
        self.state.borrow().dispatching
    }

    pub(crate) fn pop(&self) -> Option<QueuedCallback> {
        self.state.borrow_mut().queue.pop_front()
    }

    pub(crate) fn take_callback(
        &self,
        token: CallbackToken,
        registration: u64,
    ) -> Option<CallbackEntry> {
        let mut state = self.state.borrow_mut();
        let matches =
            state.entries.get(&token).is_some_and(|entry| entry.registration == registration);
        if !matches {
            return None;
        }
        let entry = state.entries.remove(&token);
        if let Some(entry) = entry.as_ref() {
            state.in_flight.insert(token, InFlightCallback { registration, target: entry.target });
        }
        entry
    }

    pub(crate) fn restore_callback(&self, token: CallbackToken, entry: CallbackEntry) {
        let mut state = self.state.borrow_mut();
        state.in_flight.remove(&token);
        if state.closed || state.entries.contains_key(&token) {
            return;
        }
        if state.cancelled.remove(&(token, entry.registration)) {
            return;
        }
        state.entries.insert(token, entry);
    }

    pub(crate) fn max_pending(&self) -> usize {
        self.state.borrow().limits.max_pending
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

/// A staged callback replacement. Dropping it cancels the replacement.
pub struct CallbackReservation {
    token: CallbackToken,
    registration: u64,
    replaces_token: CallbackToken,
    state: Weak<RefCell<CallbackState>>,
}

impl fmt::Debug for CallbackReservation {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("CallbackReservation")
            .field("token", &self.token)
            .field("replaces_token", &self.replaces_token)
            .finish_non_exhaustive()
    }
}

impl CallbackReservation {
    /// Return the replacement token.
    #[must_use]
    pub const fn token(&self) -> CallbackToken {
        self.token
    }

    /// Return the token being replaced.
    #[must_use]
    pub const fn replaces_token(&self) -> CallbackToken {
        self.replaces_token
    }

    /// Return whether this reservation is still staged.
    #[must_use]
    pub fn is_active(&self) -> bool {
        self.state.upgrade().is_some_and(|state| {
            state.try_borrow().ok().is_some_and(|state| {
                state
                    .staged
                    .get(&self.token)
                    .is_some_and(|entry| entry.registration == self.registration)
            })
        })
    }

    /// Commit the replacement atomically.
    ///
    /// # Errors
    ///
    /// Returns a stale-token error when either staged or replaced registration changed.
    pub fn commit(&self) -> Result<CallbackHandle, CallbackRegistryError> {
        let state = self.state.upgrade().ok_or(CallbackRegistryError::Closed)?;
        CallbackRegistry { state, _owner_thread: PhantomData }
            .commit_staged(self.token, self.registration)
    }

    /// Cancel this replacement if it remains staged.
    pub fn cancel(&self) -> bool {
        let Some(state) = self.state.upgrade() else { return false };
        let mut state = state.borrow_mut();
        let matches = state
            .staged
            .get(&self.token)
            .is_some_and(|entry| entry.registration == self.registration);
        if matches {
            state.staged.remove(&self.token);
        }
        matches
    }

    /// Alias for [`Self::cancel`].
    pub fn dispose(&self) -> bool {
        self.cancel()
    }
}

impl Drop for CallbackReservation {
    fn drop(&mut self) {
        let _ = self.cancel();
    }
}

/// Opaque registration identity. Dropping a live handle removes that exact
/// registration and cannot remove a newer callback reusing the same token.
pub struct CallbackHandle {
    token: CallbackToken,
    registration: u64,
    target: Option<HostHandle>,
    state: Weak<RefCell<CallbackState>>,
}

impl fmt::Debug for CallbackHandle {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("CallbackHandle")
            .field("token", &self.token)
            .field("target", &self.target)
            .finish_non_exhaustive()
    }
}

impl CallbackHandle {
    /// Return the token used by this registration.
    #[must_use]
    pub const fn token(&self) -> CallbackToken {
        self.token
    }

    /// Return the opaque identity of this exact registration.
    #[must_use]
    pub const fn registration(&self) -> u64 {
        self.registration
    }

    /// Return the optional retained target used by this registration.
    #[must_use]
    pub const fn target(&self) -> Option<HostHandle> {
        self.target
    }

    /// Return whether this exact registration is still active.
    #[must_use]
    pub fn is_active(&self) -> bool {
        self.state.upgrade().is_some_and(|state| {
            state.try_borrow().ok().is_some_and(|state| {
                state
                    .entries
                    .get(&self.token)
                    .is_some_and(|entry| entry.registration == self.registration)
                    || state
                        .in_flight
                        .get(&self.token)
                        .is_some_and(|entry| entry.registration == self.registration)
            })
        })
    }

    /// Compatibility alias for [`Self::is_active`].
    #[must_use]
    pub fn disposed(&self) -> bool {
        !self.is_active()
    }

    /// Remove this exact registration and queued work for it.
    pub fn remove(&self) -> bool {
        let Some(state) = self.state.upgrade() else { return false };
        let mut state = state.borrow_mut();
        remove_token(&mut state, self.token, Some(self.registration))
    }

    /// Alias for [`Self::remove`].
    pub fn cancel(&self) -> bool {
        self.remove()
    }

    /// Alias for [`Self::remove`].
    pub fn dispose(&self) -> bool {
        self.remove()
    }

    /// Alias for [`Self::remove`].
    pub fn close(&self) -> bool {
        self.remove()
    }
}

impl Drop for CallbackHandle {
    fn drop(&mut self) {
        let _ = self.remove();
    }
}

pub(crate) enum Admission {
    Ignored,
    Queued { token: CallbackToken, registration: u64, target: Option<HostHandle> },
}

pub(crate) struct BatchAdmission {
    pub(crate) accepted: usize,
    pub(crate) ignored: usize,
}

fn ensure_open(state: &CallbackState) -> Result<(), CallbackRegistryError> {
    if state.closed { Err(CallbackRegistryError::Closed) } else { Ok(()) }
}

fn resident_callback_count(state: &CallbackState) -> usize {
    state.entries.len().saturating_add(state.staged.len()).saturating_add(state.in_flight.len())
}

fn validate_session(
    expected: Option<SessionId>,
    actual: SessionId,
) -> Result<(), CallbackRegistryError> {
    if let Some(expected) = expected {
        if expected != actual {
            return Err(CallbackRegistryError::ForeignSession { expected, actual });
        }
    }
    Ok(())
}

fn allocate_token(state: &mut CallbackState) -> Result<CallbackToken, CallbackRegistryError> {
    let start = state.next_token.max(1);
    let mut token = start;
    loop {
        if let Ok(value) = CallbackToken::new(token) {
            if !state.entries.contains_key(&value)
                && !state.staged.contains_key(&value)
                && !state.in_flight.contains_key(&value)
            {
                state.next_token = token.checked_add(1).unwrap_or(1);
                return Ok(value);
            }
        }
        token = token.checked_add(1).unwrap_or(1);
        if token == start {
            return Err(CallbackRegistryError::TokenExhausted);
        }
    }
}

fn next_registration(state: &mut CallbackState) -> Result<u64, CallbackRegistryError> {
    let registration = state.next_registration;
    state.next_registration = state
        .next_registration
        .checked_add(1)
        .ok_or(CallbackRegistryError::RegistrationExhausted)?;
    Ok(registration)
}

fn remove_queued(state: &mut CallbackState, token: CallbackToken) {
    state.queue.retain(|work| work.token != token);
}

fn remove_token(
    state: &mut CallbackState,
    token: CallbackToken,
    expected_registration: Option<u64>,
) -> bool {
    if let Some(entry) = state.entries.get(&token) {
        if expected_registration.is_some_and(|expected| expected != entry.registration) {
            return false;
        }
    }
    let Some(entry) = state.entries.remove(&token) else {
        let Some(in_flight) = state.in_flight.get(&token).copied() else {
            return false;
        };
        if expected_registration.is_some_and(|expected| expected != in_flight.registration) {
            return false;
        }
        remove_target_if_owned(state, token, in_flight.target);
        state.staged.retain(|_, replacement| replacement.replaces_token != token);
        remove_queued(state, token);
        state.cancelled.insert((token, in_flight.registration));
        return true;
    };
    remove_target_if_owned(state, token, entry.target);
    state.staged.retain(|_, replacement| replacement.replaces_token != token);
    remove_queued(state, token);
    true
}

fn remove_target_if_owned(
    state: &mut CallbackState,
    token: CallbackToken,
    target: Option<HostHandle>,
) {
    if let Some(target) = target {
        if state.targets.get(&target) == Some(&token) {
            state.targets.remove(&target);
        }
    }
}

fn route(
    state: &CallbackState,
    event: &SemanticEvent,
) -> Result<Option<(CallbackToken, u64, Option<HostHandle>)>, CallbackRegistryError> {
    let (token, target) = match event {
        SemanticEvent::Key { target, token: Some(token), .. }
        | SemanticEvent::Command { target, token, .. } => (Some(*token), *target),
        SemanticEvent::Pointer { target, .. } | SemanticEvent::Focus { target, .. } => {
            let Some(target) = *target else { return Ok(None) };
            (state.targets.get(&target).copied(), Some(target))
        }
        SemanticEvent::Key { token: None, .. }
        | SemanticEvent::Resize { .. }
        | SemanticEvent::Diagnostic { .. }
        | SemanticEvent::Lifecycle { .. } => (None, None),
    };
    let Some(token) = token else { return Ok(None) };
    if let Some(target) = target {
        validate_session(state.owner_session, target.session())?;
    }
    let Some(entry) = state.entries.get(&token) else {
        return Err(CallbackRegistryError::StaleToken(token));
    };
    if let Some(expected) = entry.target {
        if target != Some(expected) {
            return Err(CallbackRegistryError::ForeignTarget { expected, actual: target });
        }
    }
    Ok(Some((token, entry.registration, entry.target)))
}
