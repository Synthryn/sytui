use super::{
    Admission, BatchAdmission, CallbackEntry, CallbackRegistry, CallbackRegistryError,
    CallbackToken, InFlightCallback, QueuedCallback, SemanticEvent, route,
};

impl CallbackRegistry {
    pub(crate) fn admit(&self, event: SemanticEvent) -> Result<Admission, CallbackRegistryError> {
        let mut state = self.state.borrow_mut();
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
    /// The caller's iterator may itself read or change this registry, so no
    /// borrow is held while it runs and the staged batch is rechecked before
    /// it is committed.
    pub(crate) fn admit_batch(
        &self,
        events: impl IntoIterator<Item = SemanticEvent>,
    ) -> Result<BatchAdmission, CallbackRegistryError> {
        let mut ignored = 0_usize;
        let mut queued = Vec::new();
        for event in events {
            let state = self.state.borrow();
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
        if state.entries.contains_key(&token) {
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

    pub(crate) fn max_per_dispatch(&self) -> usize {
        self.state.borrow().limits.max_per_dispatch
    }
}
