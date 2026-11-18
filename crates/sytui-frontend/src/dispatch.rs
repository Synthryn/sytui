//! Typed semantic-event routing for the frontend owner.
//!
//! [`SemanticDispatcher`] admits events in caller order and invokes matching
//! callbacks only from an explicit owner-thread dispatch turn. The retained
//! engine never receives this registry and never executes application code.

use std::{
    fmt,
    panic::{AssertUnwindSafe, catch_unwind},
};

use sytui_protocol::{
    CallbackToken, CommandOutcome, EventKind, EventSequence, HostHandle, SemanticEvent,
};

use crate::callbacks::{Admission, BatchAdmission, CallbackHandle, CallbackRegistry};
use crate::{CallbackBinding, CallbackLimits, CallbackRegistryError};

/// Errors returned by [`SemanticDispatcher`].
pub type DispatchError = CallbackRegistryError;

/// Result of routing one typed semantic event.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum DispatchOutcome {
    /// The event has no callback route (for example resize or an unbound key).
    Ignored {
        /// The event kind.
        kind: EventKind,
        /// The event's sequence number.
        sequence: EventSequence,
    },
    /// The event was admitted and is waiting for an owner dispatch turn.
    Queued {
        /// The event kind.
        kind: EventKind,
        /// The event's sequence number.
        sequence: EventSequence,
        /// The callback the event is queued for.
        token: CallbackToken,
        /// The registration generation that admitted the event.
        registration: u64,
        /// The event's target, if it has one.
        target: Option<HostHandle>,
    },
    /// The owner invoked the callback for the event.
    Dispatched {
        /// The event kind.
        kind: EventKind,
        /// The event's sequence number.
        sequence: EventSequence,
        /// The callback that ran.
        token: CallbackToken,
        /// The registration generation that admitted the event.
        registration: u64,
        /// The event's target, if it has one.
        target: Option<HostHandle>,
        /// The command outcome the callback returned, if any.
        command: Option<CommandOutcome>,
    },
}

impl DispatchOutcome {
    /// Return the event kind represented by this outcome.
    #[must_use]
    pub const fn kind(self) -> EventKind {
        match self {
            Self::Ignored { kind, .. }
            | Self::Queued { kind, .. }
            | Self::Dispatched { kind, .. } => kind,
        }
    }

    /// Return the source event sequence.
    #[must_use]
    pub const fn sequence(self) -> EventSequence {
        match self {
            Self::Ignored { sequence, .. }
            | Self::Queued { sequence, .. }
            | Self::Dispatched { sequence, .. } => sequence,
        }
    }

    /// Return the callback token when this event had one.
    #[must_use]
    pub const fn token(self) -> Option<CallbackToken> {
        match self {
            Self::Ignored { .. } => None,
            Self::Queued { token, .. } | Self::Dispatched { token, .. } => Some(token),
        }
    }

    /// Return the exact callback registration used by this route.
    #[must_use]
    pub const fn registration(self) -> Option<u64> {
        match self {
            Self::Ignored { .. } => None,
            Self::Queued { registration, .. } | Self::Dispatched { registration, .. } => {
                Some(registration)
            }
        }
    }

    /// Return the generation-checked target owned by the registration.
    #[must_use]
    pub const fn target(self) -> Option<HostHandle> {
        match self {
            Self::Ignored { .. } => None,
            Self::Queued { target, .. } | Self::Dispatched { target, .. } => target,
        }
    }

    /// Return the command routing result, when this was a command event.
    #[must_use]
    pub const fn command_outcome(self) -> Option<CommandOutcome> {
        match self {
            Self::Dispatched { command, .. } => command,
            Self::Ignored { .. } | Self::Queued { .. } => None,
        }
    }

    /// Return whether the owner callback was invoked.
    #[must_use]
    pub const fn is_dispatched(self) -> bool {
        matches!(self, Self::Dispatched { .. })
    }
}

/// Counters returned by one bounded owner dispatch turn.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct DispatchReport {
    /// Events accepted into the pending callback queue by this operation.
    pub accepted: usize,
    /// Events with no callback route.
    pub ignored: usize,
    /// Events whose callback was no longer live when they reached the queue.
    pub stale: usize,
    /// Callbacks invoked by this operation.
    pub dispatched: usize,
    /// Pending events after this operation.
    pub pending: usize,
    /// Command events invoked with [`CommandOutcome::Accepted`].
    pub commands_accepted: usize,
    /// Command events invoked with [`CommandOutcome::Rejected`].
    pub commands_rejected: usize,
    /// Command events invoked with [`CommandOutcome::Cancelled`].
    pub commands_cancelled: usize,
}

impl DispatchReport {
    /// Return whether this report did no work and has no pending events.
    #[must_use]
    pub const fn is_empty(self) -> bool {
        self.accepted == 0
            && self.ignored == 0
            && self.stale == 0
            && self.dispatched == 0
            && self.pending == 0
    }

    /// Return the number of callbacks still waiting after the turn.
    #[must_use]
    pub const fn queued(self) -> usize {
        self.pending
    }
}

/// Owner-thread dispatcher over a callback registry.
pub struct SemanticDispatcher {
    callbacks: CallbackRegistry,
}

impl fmt::Debug for SemanticDispatcher {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SemanticDispatcher").field("callbacks", &self.callbacks).finish()
    }
}

impl Clone for SemanticDispatcher {
    fn clone(&self) -> Self {
        Self { callbacks: self.callbacks.clone() }
    }
}

impl Default for SemanticDispatcher {
    fn default() -> Self {
        Self::new()
    }
}

impl SemanticDispatcher {
    /// Construct a dispatcher with the default callback bounds.
    #[must_use]
    pub fn new() -> Self {
        Self { callbacks: CallbackRegistry::new() }
    }

    /// Construct a dispatcher with explicit callback bounds.
    ///
    /// # Errors
    ///
    /// Returns [`DispatchError::InvalidLimit`] for an unsupported bound.
    pub fn with_limits(limits: CallbackLimits) -> Result<Self, DispatchError> {
        Ok(Self { callbacks: CallbackRegistry::with_limits(limits)? })
    }

    /// Construct a dispatcher that rejects targets from another session.
    #[must_use]
    pub fn for_session(session: sytui_protocol::SessionId) -> Self {
        Self { callbacks: CallbackRegistry::for_session(session) }
    }

    /// Construct a session-bound dispatcher with explicit bounds.
    ///
    /// # Errors
    ///
    /// Returns [`DispatchError::InvalidLimit`] for an unsupported bound.
    pub fn with_session_and_limits(
        session: sytui_protocol::SessionId,
        limits: CallbackLimits,
    ) -> Result<Self, DispatchError> {
        Ok(Self { callbacks: CallbackRegistry::with_session_and_limits(session, limits)? })
    }

    /// Borrow the callback registry for registration and lifecycle operations.
    #[must_use]
    pub const fn callbacks(&self) -> &CallbackRegistry {
        &self.callbacks
    }

    /// Register a callback through the owned registry.
    ///
    /// # Errors
    ///
    /// Returns a callback registration error for a duplicate token, foreign target, or bound.
    pub fn register<K, F>(
        &self,
        registration: K,
        callback: F,
    ) -> Result<CallbackHandle, DispatchError>
    where
        K: Into<crate::CallbackRegistration>,
        F: FnMut(&SemanticEvent) + 'static,
    {
        self.callbacks.register(registration, callback)
    }

    /// Register an automatically allocated callback token.
    ///
    /// # Errors
    ///
    /// Returns a callback registration error when the registry bound is reached.
    pub fn register_callback<F>(&self, callback: F) -> Result<CallbackHandle, DispatchError>
    where
        F: FnMut(&SemanticEvent) + 'static,
    {
        self.callbacks.register_callback(callback)
    }

    /// Register a callback under an existing protocol token.
    ///
    /// # Errors
    ///
    /// Returns a callback registration error for a duplicate token or full registry.
    pub fn register_with_token<F>(
        &self,
        token: CallbackToken,
        callback: F,
    ) -> Result<CallbackHandle, DispatchError>
    where
        F: FnMut(&SemanticEvent) + 'static,
    {
        self.callbacks.register_with_token(token, callback)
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
    ) -> Result<CallbackHandle, DispatchError>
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
    ) -> Result<CallbackHandle, DispatchError>
    where
        F: FnMut(&SemanticEvent) + 'static,
    {
        self.register_with_token(token, callback)
    }

    /// Register a callback using a retained facade binding.
    ///
    /// # Errors
    ///
    /// Returns a callback registration error for a duplicate token or foreign target.
    pub fn register_binding<F>(
        &self,
        binding: CallbackBinding,
        callback: F,
    ) -> Result<CallbackHandle, DispatchError>
    where
        F: FnMut(&SemanticEvent) + 'static,
    {
        self.callbacks.register_binding(binding, callback)
    }

    /// Register an automatically allocated callback for one retained target.
    ///
    /// # Errors
    ///
    /// Returns a callback registration error for a foreign or duplicate target.
    pub fn register_for_target<F>(
        &self,
        target: impl Into<sytui_protocol::HostHandle>,
        callback: F,
    ) -> Result<CallbackHandle, DispatchError>
    where
        F: FnMut(&SemanticEvent) + 'static,
    {
        self.callbacks.register_for_target(target, callback)
    }

    /// Admit one event without invoking application code.
    ///
    /// # Errors
    ///
    /// Returns a stale-token, foreign-session, or pending-bound error.
    pub fn enqueue(&self, event: SemanticEvent) -> Result<DispatchOutcome, DispatchError> {
        let kind = event.kind();
        let sequence = event.sequence();
        match self.callbacks.admit(event)? {
            Admission::Ignored => Ok(DispatchOutcome::Ignored { kind, sequence }),
            Admission::Queued { token, registration, target } => {
                Ok(DispatchOutcome::Queued { kind, sequence, token, registration, target })
            }
        }
    }

    /// Alias for [`Self::enqueue`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::enqueue`].
    pub fn enqueue_event(&self, event: SemanticEvent) -> Result<DispatchOutcome, DispatchError> {
        self.enqueue(event)
    }

    /// Admit a batch without invoking application callbacks.
    ///
    /// # Errors
    ///
    /// Returns a stale-token, foreign-session, or pending-bound error. Admission is atomic.
    pub fn enqueue_events(
        &self,
        events: impl IntoIterator<Item = SemanticEvent>,
    ) -> Result<DispatchReport, DispatchError> {
        let BatchAdmission { accepted, ignored } = self.callbacks.admit_batch(events)?;
        let mut report = DispatchReport { accepted, ignored, ..DispatchReport::default() };
        report.pending = self.callbacks.pending();
        Ok(report)
    }

    /// Invoke at most the configured callback budget.
    ///
    /// # Errors
    ///
    /// Returns [`DispatchError::Reentrant`] when called from an active callback
    /// or [`DispatchError::CallbackPanicked`] after a callback panic is caught.
    pub fn dispatch(&self) -> Result<DispatchReport, DispatchError> {
        let maximum = self.callbacks.limits().max_per_dispatch();
        self.dispatch_with_limit(maximum)
    }

    /// Invoke at most `maximum` callbacks in admitted event order.
    ///
    /// # Errors
    ///
    /// Returns an invalid-limit, reentrant-dispatch, or caught callback-panic error.
    pub fn dispatch_with_limit(&self, maximum: usize) -> Result<DispatchReport, DispatchError> {
        if maximum == 0 || maximum > self.callbacks.max_pending() {
            return Err(DispatchError::InvalidLimit {
                name: "max_per_dispatch",
                value: maximum,
                maximum: self.callbacks.max_pending(),
            });
        }
        let configured = self.callbacks.begin_dispatch()?;
        let _guard = DispatchGuard { callbacks: &self.callbacks };
        let limit = maximum.min(configured);
        let mut report = DispatchReport::default();
        while report.dispatched < limit {
            let Some(work) = self.callbacks.pop() else { break };
            let Some(mut entry) = self.callbacks.take_callback(work.token, work.registration)
            else {
                report.stale += 1;
                continue;
            };
            let command = match &work.event {
                SemanticEvent::Command { outcome, .. } => Some(*outcome),
                _ => None,
            };
            let callback_result = catch_unwind(AssertUnwindSafe(|| (entry.callback)(&work.event)));
            self.callbacks.restore_callback(work.token, entry);
            if callback_result.is_err() {
                return Err(DispatchError::CallbackPanicked);
            }
            report.dispatched += 1;
            match command {
                Some(CommandOutcome::Accepted) => report.commands_accepted += 1,
                Some(CommandOutcome::Rejected) => report.commands_rejected += 1,
                Some(CommandOutcome::Cancelled) => report.commands_cancelled += 1,
                // Unknown future outcomes are dispatched but not counted.
                Some(_) | None => {}
            }
        }
        report.pending = self.callbacks.pending();
        Ok(report)
    }

    /// Compatibility alias for [`Self::dispatch_with_limit`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::dispatch_with_limit`].
    pub fn drain(&self, maximum: usize) -> Result<DispatchReport, DispatchError> {
        self.dispatch_with_limit(maximum)
    }

    /// Admit and immediately dispatch one event when no earlier event is
    /// pending. Existing queue order is preserved when work is already
    /// waiting; in that case this returns [`DispatchOutcome::Queued`].
    ///
    /// # Errors
    ///
    /// Returns a stale-token, foreign-session, pending-bound, reentrant, or
    /// caught callback-panic error.
    pub fn dispatch_event(&self, event: SemanticEvent) -> Result<DispatchOutcome, DispatchError> {
        if self.callbacks.is_dispatching() {
            return Err(DispatchError::Reentrant);
        }
        let kind = event.kind();
        let sequence = event.sequence();
        let command = match &event {
            SemanticEvent::Command { outcome, .. } => Some(*outcome),
            _ => None,
        };
        let pending_before = self.callbacks.pending();
        let outcome = self.enqueue(event)?;
        if !matches!(outcome, DispatchOutcome::Queued { .. }) || pending_before != 0 {
            return Ok(outcome);
        }
        let report = self.dispatch_with_limit(1)?;
        if report.dispatched == 1 {
            let token = outcome.token().ok_or(DispatchError::InvalidInput(
                "queued callback event did not carry a token",
            ))?;
            let registration = outcome.registration().ok_or(DispatchError::InvalidInput(
                "queued callback event did not carry a registration",
            ))?;
            return Ok(DispatchOutcome::Dispatched {
                kind,
                sequence,
                token,
                registration,
                target: outcome.target(),
                command,
            });
        }
        Ok(outcome)
    }

    /// Admit and dispatch a batch in deterministic event order.
    ///
    /// # Errors
    ///
    /// Returns any admission or dispatch error from the batch.
    pub fn dispatch_events(
        &self,
        events: impl IntoIterator<Item = SemanticEvent>,
    ) -> Result<DispatchReport, DispatchError> {
        let admitted = self.enqueue_events(events)?;
        let mut report = self.dispatch()?;
        report.accepted = report.accepted.saturating_add(admitted.accepted);
        report.ignored = report.ignored.saturating_add(admitted.ignored);
        report.pending = self.callbacks.pending();
        Ok(report)
    }

    /// Remove one callback and queued work for its token.
    #[must_use]
    pub fn remove(&self, token: CallbackToken) -> bool {
        self.callbacks.remove(token)
    }

    /// Close the dispatcher and its registry.
    #[must_use]
    pub fn close(&self) -> bool {
        self.callbacks.close()
    }
}

/// Compatibility spelling for callers that name the event source first.
pub type EventDispatcher = SemanticDispatcher;
/// Explicit semantic-event spelling for public documentation.
pub type SemanticEventDispatcher = SemanticDispatcher;

impl CallbackRegistry {
    /// Admit one event without invoking its callback.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`SemanticDispatcher::enqueue`].
    pub fn enqueue(&self, event: SemanticEvent) -> Result<DispatchOutcome, DispatchError> {
        SemanticDispatcher { callbacks: self.clone() }.enqueue(event)
    }

    /// Admit a batch without invoking application code.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`SemanticDispatcher::enqueue_events`].
    pub fn enqueue_events(
        &self,
        events: impl IntoIterator<Item = SemanticEvent>,
    ) -> Result<DispatchReport, DispatchError> {
        SemanticDispatcher { callbacks: self.clone() }.enqueue_events(events)
    }

    /// Admit and dispatch one event on the owner thread.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`SemanticDispatcher::dispatch_event`].
    pub fn dispatch_event(&self, event: SemanticEvent) -> Result<DispatchOutcome, DispatchError> {
        SemanticDispatcher { callbacks: self.clone() }.dispatch_event(event)
    }

    /// Invoke at most the configured callback budget.
    ///
    /// # Errors
    ///
    /// Returns [`DispatchError::Reentrant`] when called from an active callback
    /// or [`DispatchError::CallbackPanicked`] after a callback panic is caught.
    pub fn dispatch(&self) -> Result<DispatchReport, DispatchError> {
        SemanticDispatcher { callbacks: self.clone() }.dispatch()
    }

    /// Invoke at most `maximum` callbacks.
    ///
    /// # Errors
    ///
    /// Returns an invalid-limit, reentrant-dispatch, or caught callback-panic error.
    pub fn dispatch_with_limit(&self, maximum: usize) -> Result<DispatchReport, DispatchError> {
        SemanticDispatcher { callbacks: self.clone() }.dispatch_with_limit(maximum)
    }

    /// Compatibility alias for [`Self::dispatch_with_limit`].
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::dispatch_with_limit`].
    pub fn drain(&self, maximum: usize) -> Result<DispatchReport, DispatchError> {
        self.dispatch_with_limit(maximum)
    }

    /// Admit and dispatch a batch in deterministic event order.
    ///
    /// # Errors
    ///
    /// Returns any admission or dispatch error from the batch.
    pub fn dispatch_events(
        &self,
        events: impl IntoIterator<Item = SemanticEvent>,
    ) -> Result<DispatchReport, DispatchError> {
        SemanticDispatcher { callbacks: self.clone() }.dispatch_events(events)
    }
}

struct DispatchGuard<'a> {
    callbacks: &'a CallbackRegistry,
}

impl Drop for DispatchGuard<'_> {
    fn drop(&mut self) {
        self.callbacks.end_dispatch();
    }
}

#[cfg(test)]
mod tests;
