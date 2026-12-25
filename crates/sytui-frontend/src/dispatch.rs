//! Semantic-event routing. Callbacks run only inside an owner-thread dispatch turn.

use std::{
    fmt,
    panic::{AssertUnwindSafe, catch_unwind},
};

use sytui_protocol::{CallbackToken, EventKind, EventSequence, HostHandle, SemanticEvent};

use crate::callbacks::{Admission, BatchAdmission, CallbackHandle, CallbackRegistry};
use crate::{CallbackBinding, CallbackLimits, CallbackRegistryError};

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
    },
}

impl DispatchOutcome {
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
    // Inlined, the optimizer reads the target before the variant that says whether there is one.
    // The result is right, but memcheck reports a branch on uninitialised memory.
    #[inline(never)]
    #[must_use]
    pub const fn target(self) -> Option<HostHandle> {
        match self {
            Self::Ignored { .. } => None,
            Self::Queued { target, .. } | Self::Dispatched { target, .. } => target,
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
    /// Events whose callback was not live when they reached the queue.
    pub stale: usize,
    /// Callbacks invoked by this operation.
    pub dispatched: usize,
    /// Pending events after this operation.
    pub pending: usize,
}

/// Owner-thread dispatcher over a callback registry.
#[derive(Clone, Default)]
pub struct SemanticDispatcher {
    callbacks: CallbackRegistry,
}

impl fmt::Debug for SemanticDispatcher {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SemanticDispatcher").field("callbacks", &self.callbacks).finish()
    }
}

impl SemanticDispatcher {
    /// Construct a dispatcher with the default callback bounds.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Construct a dispatcher with explicit callback bounds.
    ///
    /// # Errors
    ///
    /// Returns [`CallbackRegistryError::InvalidLimit`] for an unsupported bound.
    pub fn with_limits(limits: CallbackLimits) -> Result<Self, CallbackRegistryError> {
        Ok(Self { callbacks: CallbackRegistry::with_limits(limits)? })
    }

    /// Borrow the callback registry for registration and lifecycle operations.
    #[must_use]
    pub const fn callbacks(&self) -> &CallbackRegistry {
        &self.callbacks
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
    ) -> Result<CallbackHandle, CallbackRegistryError>
    where
        F: FnMut(&SemanticEvent) + 'static,
    {
        self.callbacks.register_with_token(token, callback)
    }

    /// Register a callback using a retained facade binding.
    ///
    /// # Errors
    ///
    /// Returns a callback registration error for a duplicate token or target.
    pub fn register_binding<F>(
        &self,
        binding: CallbackBinding,
        callback: F,
    ) -> Result<CallbackHandle, CallbackRegistryError>
    where
        F: FnMut(&SemanticEvent) + 'static,
    {
        self.callbacks.register_binding(binding, callback)
    }

    /// Admit one event without invoking application code.
    ///
    /// # Errors
    ///
    /// Returns a stale-token, foreign-target, or pending-bound error.
    pub fn enqueue(&self, event: SemanticEvent) -> Result<DispatchOutcome, CallbackRegistryError> {
        let kind = event.kind();
        let sequence = event.sequence();
        match self.callbacks.admit(event)? {
            Admission::Ignored => Ok(DispatchOutcome::Ignored { kind, sequence }),
            Admission::Queued { token, registration, target } => {
                Ok(DispatchOutcome::Queued { kind, sequence, token, registration, target })
            }
        }
    }

    /// Admit a batch without invoking application callbacks.
    ///
    /// # Errors
    ///
    /// Returns a stale-token, foreign-target, or pending-bound error. Admission is atomic.
    pub fn enqueue_events(
        &self,
        events: impl IntoIterator<Item = SemanticEvent>,
    ) -> Result<DispatchReport, CallbackRegistryError> {
        let BatchAdmission { accepted, ignored } = self.callbacks.admit_batch(events)?;
        let mut report = DispatchReport { accepted, ignored, ..DispatchReport::default() };
        report.pending = self.callbacks.pending();
        Ok(report)
    }

    /// Invoke at most the configured callback budget.
    ///
    /// # Errors
    ///
    /// Returns [`CallbackRegistryError::Reentrant`] when called from an active callback
    /// or [`CallbackRegistryError::CallbackPanicked`] after a callback panic is caught.
    pub fn dispatch(&self) -> Result<DispatchReport, CallbackRegistryError> {
        self.dispatch_with_limit(self.callbacks.max_per_dispatch())
    }

    /// Invoke at most `maximum` callbacks in admitted event order.
    ///
    /// # Errors
    ///
    /// Returns an invalid-limit, reentrant-dispatch, or caught callback-panic error.
    pub fn dispatch_with_limit(
        &self,
        maximum: usize,
    ) -> Result<DispatchReport, CallbackRegistryError> {
        if maximum == 0 || maximum > self.callbacks.max_pending() {
            return Err(CallbackRegistryError::InvalidLimit {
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
            let callback_result = catch_unwind(AssertUnwindSafe(|| (entry.callback)(&work.event)));
            self.callbacks.restore_callback(work.token, entry);
            if callback_result.is_err() {
                return Err(CallbackRegistryError::CallbackPanicked);
            }
            report.dispatched += 1;
        }
        report.pending = self.callbacks.pending();
        Ok(report)
    }

    /// Admit and immediately dispatch one event when no earlier event is
    /// pending. Existing queue order is preserved when work is already
    /// waiting; in that case this returns [`DispatchOutcome::Queued`].
    ///
    /// # Errors
    ///
    /// Returns a stale-token, foreign-target, pending-bound, reentrant, or
    /// caught callback-panic error.
    pub fn dispatch_event(
        &self,
        event: SemanticEvent,
    ) -> Result<DispatchOutcome, CallbackRegistryError> {
        if self.callbacks.is_dispatching() {
            return Err(CallbackRegistryError::Reentrant);
        }
        let kind = event.kind();
        let sequence = event.sequence();
        let pending_before = self.callbacks.pending();
        let outcome = self.enqueue(event)?;
        if !matches!(outcome, DispatchOutcome::Queued { .. }) || pending_before != 0 {
            return Ok(outcome);
        }
        let report = self.dispatch_with_limit(1)?;
        if report.dispatched == 1 {
            let token = outcome.token().ok_or(CallbackRegistryError::InvalidInput(
                "queued callback event did not carry a token",
            ))?;
            let registration =
                outcome.registration().ok_or(CallbackRegistryError::InvalidInput(
                    "queued callback event did not carry a registration",
                ))?;
            return Ok(DispatchOutcome::Dispatched {
                kind,
                sequence,
                token,
                registration,
                target: outcome.target(),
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
    ) -> Result<DispatchReport, CallbackRegistryError> {
        let admitted = self.enqueue_events(events)?;
        let mut report = self.dispatch()?;
        report.accepted = report.accepted.saturating_add(admitted.accepted);
        report.ignored = report.ignored.saturating_add(admitted.ignored);
        report.pending = self.callbacks.pending();
        Ok(report)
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
