use super::{
    CallbackRegistryError, CallbackState, CallbackToken, HostHandle, RefCell, SemanticEvent, Weak,
    fmt,
};

/// Opaque registration identity. Dropping a live handle removes that exact
/// registration and cannot remove a newer callback reusing the same token.
pub struct CallbackHandle {
    pub(super) token: CallbackToken,
    pub(super) registration: u64,
    pub(super) state: Weak<RefCell<CallbackState>>,
}

impl fmt::Debug for CallbackHandle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CallbackHandle").field("token", &self.token).finish_non_exhaustive()
    }
}

impl CallbackHandle {
    /// Return the opaque identity of this exact registration.
    #[must_use]
    pub const fn registration(&self) -> u64 {
        self.registration
    }

    /// Return whether this exact registration is still active.
    #[must_use]
    pub fn is_active(&self) -> bool {
        self.state.upgrade().is_some_and(|state| {
            state.try_borrow().is_ok_and(|state| {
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

    /// Remove this exact registration and queued work for it.
    #[must_use]
    pub fn remove(&self) -> bool {
        let Some(state) = self.state.upgrade() else { return false };
        let mut state = state.borrow_mut();
        remove_token(&mut state, self.token, Some(self.registration))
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

pub(super) fn resident_callback_count(state: &CallbackState) -> usize {
    state.entries.len().saturating_add(state.in_flight.len())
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
    if let Some(entry) = state.entries.get(&token)
        && expected_registration.is_some_and(|expected| expected != entry.registration)
    {
        return false;
    }
    let Some(entry) = state.entries.remove(&token) else {
        let Some(in_flight) = state.in_flight.get(&token).copied() else {
            return false;
        };
        if expected_registration.is_some_and(|expected| expected != in_flight.registration) {
            return false;
        }
        remove_target_if_owned(state, token, in_flight.target);
        remove_queued(state, token);
        state.cancelled.insert((token, in_flight.registration));
        return true;
    };
    remove_target_if_owned(state, token, entry.target);
    remove_queued(state, token);
    true
}

fn remove_target_if_owned(
    state: &mut CallbackState,
    token: CallbackToken,
    target: Option<HostHandle>,
) {
    if let Some(target) = target
        && state.targets.get(&target) == Some(&token)
    {
        state.targets.remove(&target);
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
        // Untokened keys, resize, diagnostic, lifecycle and future event kinds carry no callback.
        _ => (None, None),
    };
    let Some(token) = token else { return Ok(None) };
    let Some(entry) = state.entries.get(&token) else {
        return Err(CallbackRegistryError::StaleToken(token));
    };
    if let Some(expected) = entry.target
        && target != Some(expected)
    {
        return Err(CallbackRegistryError::ForeignTarget { expected, actual: target });
    }
    Ok(Some((token, entry.registration, entry.target)))
}
