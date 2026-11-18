use super::{
    CallbackRegistry, CallbackRegistryError, CallbackState, CallbackToken, HostHandle, PhantomData,
    RefCell, SemanticEvent, SessionId, Weak, fmt,
};

/// A staged callback replacement. Dropping it cancels the replacement.
pub struct CallbackReservation {
    pub(super) token: CallbackToken,
    pub(super) registration: u64,
    pub(super) replaces_token: CallbackToken,
    pub(super) state: Weak<RefCell<CallbackState>>,
}

impl fmt::Debug for CallbackReservation {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CallbackReservation")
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
    #[must_use]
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
    #[must_use]
    pub fn dispose(&self) -> bool {
        self.cancel()
    }
}

impl Drop for CallbackReservation {
    fn drop(&mut self) {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure"
        )]
        let _ = self.cancel();
    }
}

/// Opaque registration identity. Dropping a live handle removes that exact
/// registration and cannot remove a newer callback reusing the same token.
pub struct CallbackHandle {
    pub(super) token: CallbackToken,
    pub(super) registration: u64,
    pub(super) target: Option<HostHandle>,
    pub(super) state: Weak<RefCell<CallbackState>>,
}

impl fmt::Debug for CallbackHandle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CallbackHandle")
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
    #[must_use]
    pub fn remove(&self) -> bool {
        let Some(state) = self.state.upgrade() else { return false };
        let mut state = state.borrow_mut();
        remove_token(&mut state, self.token, Some(self.registration))
    }

    /// Alias for [`Self::remove`].
    #[must_use]
    pub fn cancel(&self) -> bool {
        self.remove()
    }

    /// Alias for [`Self::remove`].
    #[must_use]
    pub fn dispose(&self) -> bool {
        self.remove()
    }

    /// Alias for [`Self::remove`].
    #[must_use]
    pub fn close(&self) -> bool {
        self.remove()
    }
}

impl Drop for CallbackHandle {
    fn drop(&mut self) {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure"
        )]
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

pub(super) fn ensure_open(state: &CallbackState) -> Result<(), CallbackRegistryError> {
    if state.closed { Err(CallbackRegistryError::Closed) } else { Ok(()) }
}

pub(super) fn resident_callback_count(state: &CallbackState) -> usize {
    state.entries.len().saturating_add(state.staged.len()).saturating_add(state.in_flight.len())
}

pub(super) fn validate_session(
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

pub(super) fn allocate_token(
    state: &mut CallbackState,
) -> Result<CallbackToken, CallbackRegistryError> {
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

pub(super) fn next_registration(state: &mut CallbackState) -> Result<u64, CallbackRegistryError> {
    let registration = state.next_registration;
    state.next_registration = state
        .next_registration
        .checked_add(1)
        .ok_or(CallbackRegistryError::RegistrationExhausted)?;
    Ok(registration)
}

pub(super) fn remove_queued(state: &mut CallbackState, token: CallbackToken) {
    state.queue.retain(|work| work.token != token);
}

pub(super) fn remove_token(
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

pub(super) fn route(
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
        // Future event kinds carry no callback until routed here explicitly.
        _ => (None, None),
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
