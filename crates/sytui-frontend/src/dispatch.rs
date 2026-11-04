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
pub enum DispatchOutcome {
    /// The event has no callback route (for example resize or an unbound key).
    Ignored { kind: EventKind, sequence: EventSequence },
    /// The event was admitted and is waiting for an owner dispatch turn.
    Queued {
        kind: EventKind,
        sequence: EventSequence,
        token: CallbackToken,
        registration: u64,
        target: Option<HostHandle>,
    },
    /// The owner invoked the callback for the event.
    Dispatched {
        kind: EventKind,
        sequence: EventSequence,
        token: CallbackToken,
        registration: u64,
        target: Option<HostHandle>,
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
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.debug_struct("SemanticDispatcher").field("callbacks", &self.callbacks).finish()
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
                None => {}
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
    pub fn remove(&self, token: CallbackToken) -> bool {
        self.callbacks.remove(token)
    }

    /// Close the dispatcher and its registry.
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
mod tests {
    use std::{cell::RefCell, rc::Rc};

    use sytui_protocol::{
        BoundedText, CallbackToken, CommandOutcome, EventSequence, HostHandle, KeyPhase, Modifiers,
        NodeGeneration, NodeId, PointerButton, PointerId, PointerPhase, SemanticEvent, SessionId,
    };

    use super::*;
    use crate::{CallbackLimits, CallbackRegistryError};

    fn text(value: &str) -> Result<BoundedText, CallbackRegistryError> {
        BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES)
            .map_err(|_| CallbackRegistryError::InvalidInput("test text is out of bounds"))
    }

    fn token(value: u64) -> Result<CallbackToken, CallbackRegistryError> {
        CallbackToken::new(value)
            .map_err(|_| CallbackRegistryError::InvalidInput("test token must be non-zero"))
    }

    fn sequence(value: u64) -> Result<EventSequence, CallbackRegistryError> {
        EventSequence::new(value)
            .map_err(|_| CallbackRegistryError::InvalidInput("test sequence must be non-zero"))
    }

    fn target(session: u64, node: u64) -> Result<HostHandle, CallbackRegistryError> {
        Ok(HostHandle::new(
            SessionId::new(session)
                .map_err(|_| CallbackRegistryError::InvalidInput("test session"))?,
            NodeId::new(node).map_err(|_| CallbackRegistryError::InvalidInput("test node"))?,
            NodeGeneration::new(1)
                .map_err(|_| CallbackRegistryError::InvalidInput("test generation"))?,
        ))
    }

    fn key(
        seq: u64,
        target: Option<HostHandle>,
        token: Option<CallbackToken>,
    ) -> Result<SemanticEvent, CallbackRegistryError> {
        Ok(SemanticEvent::Key {
            sequence: sequence(seq)?,
            target,
            token,
            key: text("Enter")?,
            text: None,
            modifiers: Modifiers::empty(),
            phase: KeyPhase::Press,
        })
    }

    fn pointer(seq: u64, target: HostHandle) -> Result<SemanticEvent, CallbackRegistryError> {
        Ok(SemanticEvent::Pointer {
            sequence: sequence(seq)?,
            target: Some(target),
            pointer: PointerId::new(2)
                .map_err(|_| CallbackRegistryError::InvalidInput("test pointer"))?,
            phase: PointerPhase::Release,
            button: PointerButton::Primary,
            column: 1,
            row: 1,
            delta_column: 0,
            delta_row: 0,
            modifiers: Modifiers::empty(),
        })
    }

    #[test]
    fn key_and_command_tokens_share_one_owner_callback() -> Result<(), CallbackRegistryError> {
        let dispatcher = SemanticDispatcher::new();
        let calls = Rc::new(RefCell::new(Vec::new()));
        let observed = Rc::clone(&calls);
        let callback_token = token(7)?;
        let handle = dispatcher.register_with_token(callback_token, move |event| {
            observed.borrow_mut().push(event.kind());
        })?;

        let key_receipt = dispatcher.dispatch_event(key(1, None, Some(callback_token))?)?;
        assert!(key_receipt.is_dispatched());
        assert_eq!(key_receipt.registration(), Some(handle.registration()));
        assert_eq!(key_receipt.target(), None);
        let command = SemanticEvent::Command {
            sequence: sequence(2)?,
            target: None,
            token: callback_token,
            command: text("button.activate")?,
            outcome: CommandOutcome::Accepted,
        };
        assert!(dispatcher.dispatch_event(command)?.is_dispatched());
        assert_eq!(&*calls.borrow(), &[EventKind::Key, EventKind::Command]);
        Ok(())
    }

    #[test]
    fn pointer_and_focus_target_bindings_route_in_order() -> Result<(), CallbackRegistryError> {
        let dispatcher = SemanticDispatcher::new();
        let calls = Rc::new(RefCell::new(Vec::new()));
        let observed = Rc::clone(&calls);
        let target = target(1, 4)?;
        let handle = dispatcher.register_for_target(target, move |event| {
            observed.borrow_mut().push(event.kind());
        })?;
        let callback_token = handle.token();
        let key = key(1, Some(target), Some(callback_token))?;
        let pointer = SemanticEvent::Pointer {
            sequence: sequence(2)?,
            target: Some(target),
            pointer: PointerId::new(2)
                .map_err(|_| CallbackRegistryError::InvalidInput("test pointer"))?,
            phase: PointerPhase::Release,
            button: PointerButton::Primary,
            column: 1,
            row: 1,
            delta_column: 0,
            delta_row: 0,
            modifiers: Modifiers::empty(),
        };
        let focus =
            SemanticEvent::Focus { sequence: sequence(3)?, target: Some(target), focused: true };
        let command = SemanticEvent::Command {
            sequence: sequence(4)?,
            target: Some(target),
            token: callback_token,
            command: text("button.activate")?,
            outcome: CommandOutcome::Accepted,
        };
        let report = dispatcher.dispatch_events([key, pointer, focus, command])?;
        assert_eq!(report.accepted, 4);
        assert_eq!(report.dispatched, 4);
        assert_eq!(
            &*calls.borrow(),
            &[EventKind::Key, EventKind::Pointer, EventKind::Focus, EventKind::Command]
        );
        Ok(())
    }

    #[test]
    fn replacement_invalidates_old_handle_and_removes_old_queue()
    -> Result<(), CallbackRegistryError> {
        let dispatcher = SemanticDispatcher::new();
        let calls = Rc::new(RefCell::new(Vec::new()));
        let old_calls = Rc::clone(&calls);
        let callback_token = token(8)?;
        let old_handle = dispatcher.register_with_token(callback_token, move |_| {
            old_calls.borrow_mut().push(1_u8);
        })?;
        dispatcher.enqueue(key(1, None, Some(callback_token))?)?;
        let new_calls = Rc::clone(&calls);
        let _new_handle = dispatcher.callbacks().replace(callback_token, move |_| {
            new_calls.borrow_mut().push(2_u8);
        })?;
        assert!(!old_handle.is_active());
        assert_eq!(dispatcher.callbacks().pending(), 0);
        assert_eq!(dispatcher.dispatch()?.dispatched, 0);
        assert!(dispatcher.dispatch_event(key(2, None, Some(callback_token))?)?.is_dispatched());
        assert_eq!(&*calls.borrow(), &[2]);
        Ok(())
    }

    #[test]
    fn staged_replacement_keeps_old_callback_until_commit() -> Result<(), CallbackRegistryError> {
        let dispatcher = SemanticDispatcher::new();
        let calls = Rc::new(RefCell::new(Vec::new()));
        let old_calls = Rc::clone(&calls);
        let old_token = token(12)?;
        let new_token = token(13)?;
        let old_handle = dispatcher.register_with_token(old_token, move |_| {
            old_calls.borrow_mut().push(1_u8);
        })?;
        let new_calls = Rc::clone(&calls);
        let reservation =
            dispatcher.callbacks().stage_replacement(old_token, new_token, move |_| {
                new_calls.borrow_mut().push(2_u8);
            })?;
        assert!(old_handle.is_active());
        assert!(reservation.is_active());
        assert!(dispatcher.dispatch_event(key(1, None, Some(old_token))?)?.is_dispatched());
        let new_handle = reservation.commit()?;
        assert!(!old_handle.is_active());
        assert!(!reservation.is_active());
        assert!(dispatcher.dispatch_event(key(2, None, Some(new_token))?)?.is_dispatched());
        assert_eq!(&*calls.borrow(), &[1, 2]);
        drop(new_handle);
        Ok(())
    }

    #[test]
    fn in_flight_registration_ownership_blocks_explicit_automatic_and_target_reentry()
    -> Result<(), CallbackRegistryError> {
        let dispatcher = SemanticDispatcher::with_limits(CallbackLimits::new(1, 4, 1))?;
        let target = target(1, 14)?;
        let nested = dispatcher.clone();
        let errors = Rc::new(RefCell::new(Vec::new()));
        let observed = Rc::clone(&errors);
        let callback_token = token(1)?;
        let handle = dispatcher.register_binding(
            crate::CallbackBinding::new(crate::ViewId::from_handle(target), callback_token),
            move |_| {
                let explicit = nested.register_with_token(callback_token, |_| {});
                observed.borrow_mut().push(explicit.expect_err("in-flight token must be owned"));
                let automatic = nested.register_callback(|_| {});
                observed
                    .borrow_mut()
                    .push(automatic.expect_err("callback bound must include in-flight"));
                let target = nested.register_for_target(target, |_| {});
                observed.borrow_mut().push(target.expect_err("target must remain owned in-flight"));
            },
        )?;
        assert!(
            dispatcher.dispatch_event(key(1, Some(target), Some(callback_token))?)?.is_dispatched()
        );
        assert!(handle.is_active());
        assert_eq!(
            &*errors.borrow(),
            &[
                CallbackRegistryError::DuplicateToken(callback_token),
                CallbackRegistryError::CallbackLimitExceeded { maximum: 1 },
                CallbackRegistryError::TargetAlreadyRegistered(target),
            ]
        );
        Ok(())
    }

    #[test]
    fn oversized_batch_is_atomic_without_unbounded_staging() -> Result<(), CallbackRegistryError> {
        let dispatcher = SemanticDispatcher::with_limits(CallbackLimits::new(4, 2, 2))?;
        let first = token(21)?;
        let second = token(22)?;
        let _first_handle = dispatcher.register_with_token(first, |_| {})?;
        let _second_handle = dispatcher.register_with_token(second, |_| {})?;
        let events =
            [key(1, None, Some(first))?, key(2, None, Some(second))?, key(3, None, Some(first))?];
        assert!(matches!(
            dispatcher.enqueue_events(events),
            Err(CallbackRegistryError::PendingLimitExceeded { maximum: 2 })
        ));
        assert_eq!(dispatcher.callbacks().pending(), 0);
        Ok(())
    }

    #[test]
    fn lazy_iterator_may_read_the_registry_while_events_are_admitted()
    -> Result<(), CallbackRegistryError> {
        let dispatcher = SemanticDispatcher::with_limits(CallbackLimits::new(4, 2, 2))?;
        let callback = token(31)?;
        let _handle = dispatcher.register_with_token(callback, |_| {})?;
        let registry = dispatcher.callbacks().clone();
        let mut remaining = 2_u64;
        let observed_pending = Rc::new(RefCell::new(Vec::new()));
        let lazy = std::iter::from_fn({
            let observed_pending = Rc::clone(&observed_pending);
            move || {
                observed_pending.borrow_mut().push(registry.pending());
                if remaining == 0 {
                    return None;
                }
                remaining -= 1;
                key(remaining + 1, None, Some(callback)).ok()
            }
        });

        let admitted = dispatcher.enqueue_events(lazy)?;
        assert_eq!(admitted.accepted, 2);
        assert_eq!(*observed_pending.borrow(), [0, 0, 0], "nothing is committed mid-iteration");
        assert_eq!(dispatcher.callbacks().pending(), 2);
        Ok(())
    }

    #[test]
    fn registration_removed_by_the_iterator_fails_the_batch_atomically()
    -> Result<(), CallbackRegistryError> {
        let dispatcher = SemanticDispatcher::with_limits(CallbackLimits::new(4, 4, 4))?;
        let callback = token(32)?;
        let _handle = dispatcher.register_with_token(callback, |_| {})?;
        let registry = dispatcher.callbacks().clone();
        let mut step = 0_u64;
        let lazy = std::iter::from_fn(move || {
            step += 1;
            match step {
                1 => key(1, None, Some(callback)).ok(),
                2 => {
                    assert!(registry.remove(callback));
                    None
                }
                _ => None,
            }
        });

        assert!(matches!(
            dispatcher.enqueue_events(lazy),
            Err(CallbackRegistryError::StaleToken(stale)) if stale == callback
        ));
        assert_eq!(dispatcher.callbacks().pending(), 0);
        Ok(())
    }

    #[test]
    fn staged_callback_closures_obey_callback_bound() -> Result<(), CallbackRegistryError> {
        let dispatcher = SemanticDispatcher::with_limits(CallbackLimits::new(1, 2, 1))?;
        let old_token = token(23)?;
        let new_token = token(24)?;
        let _handle = dispatcher.register_with_token(old_token, |_| {})?;
        assert!(matches!(
            dispatcher.callbacks().stage_replacement(old_token, new_token, |_| {}),
            Err(CallbackRegistryError::CallbackLimitExceeded { maximum: 1 })
        ));
        assert_eq!(dispatcher.callbacks().len(), 1);
        Ok(())
    }

    #[test]
    fn callback_panic_restores_registration_and_dispatch_guard() -> Result<(), CallbackRegistryError>
    {
        let dispatcher = SemanticDispatcher::new();
        let callback_token = token(25)?;
        let handle = dispatcher.register_with_token(callback_token, |_| {
            std::panic::panic_any("semantic callback panic");
        })?;
        dispatcher.enqueue(key(1, None, Some(callback_token))?)?;
        assert_eq!(dispatcher.dispatch(), Err(CallbackRegistryError::CallbackPanicked));
        assert_eq!(dispatcher.callbacks().pending(), 0);
        assert!(handle.is_active());
        assert!(handle.remove());
        let calls = Rc::new(RefCell::new(0_u8));
        let observed = Rc::clone(&calls);
        let _replacement = dispatcher.register_with_token(callback_token, move |_| {
            *observed.borrow_mut() += 1;
        })?;
        assert!(dispatcher.dispatch_event(key(2, None, Some(callback_token))?)?.is_dispatched());
        assert_eq!(*calls.borrow(), 1);
        Ok(())
    }

    #[test]
    fn in_flight_self_removal_clears_target_replacement_and_queued_work()
    -> Result<(), CallbackRegistryError> {
        let dispatcher = SemanticDispatcher::new();
        let registry = dispatcher.callbacks().clone();
        let target = target(1, 28)?;
        let callback_token = token(28)?;
        let replacement_token = token(29)?;
        let new_calls = Rc::new(RefCell::new(0_u8));
        let observed = Rc::clone(&new_calls);
        let new_handle = Rc::new(RefCell::new(None));
        let retained = Rc::clone(&new_handle);
        let old_handle = dispatcher.register_binding(
            crate::CallbackBinding::new(crate::ViewId::from_handle(target), callback_token),
            move |_| {
                assert!(registry.remove(callback_token));
                let observed = Rc::clone(&observed);
                let registered = registry.register_for_target(target, move |_| {
                    *observed.borrow_mut() += 1;
                });
                assert!(registered.is_ok(), "self-removing target can be registered again");
                *retained.borrow_mut() = registered.ok();
            },
        )?;
        let reservation = dispatcher.callbacks().stage_replacement_binding(
            callback_token,
            crate::CallbackBinding::new(crate::ViewId::from_handle(target), replacement_token),
            |_| {},
        )?;
        dispatcher
            .enqueue_events([key(1, Some(target), Some(callback_token))?, pointer(2, target)?])?;

        let report = dispatcher.dispatch()?;
        assert_eq!(report.dispatched, 1);
        assert_eq!(report.stale, 0);
        assert_eq!(report.pending, 0);
        assert!(!old_handle.is_active());
        assert!(!reservation.is_active());
        assert!(new_handle.borrow().is_some());
        assert!(matches!(
            dispatcher.enqueue(pointer(3, target)?),
            Ok(DispatchOutcome::Queued { .. })
        ));
        assert_eq!(dispatcher.dispatch()?.dispatched, 1);
        assert_eq!(*new_calls.borrow(), 1);
        Ok(())
    }

    #[test]
    fn in_flight_self_removal_before_panic_keeps_target_state_consistent()
    -> Result<(), CallbackRegistryError> {
        let dispatcher = SemanticDispatcher::new();
        let registry = dispatcher.callbacks().clone();
        let target = target(1, 30)?;
        let callback_token = token(30)?;
        let new_calls = Rc::new(RefCell::new(0_u8));
        let observed = Rc::clone(&new_calls);
        let new_handle = Rc::new(RefCell::new(None));
        let retained = Rc::clone(&new_handle);
        let old_handle = dispatcher.register_binding(
            crate::CallbackBinding::new(crate::ViewId::from_handle(target), callback_token),
            move |_| {
                assert!(registry.remove(callback_token));
                let observed = Rc::clone(&observed);
                let registered = registry.register_for_target(target, move |_| {
                    *observed.borrow_mut() += 1;
                });
                assert!(registered.is_ok(), "self-removing target can be registered again");
                *retained.borrow_mut() = registered.ok();
                std::panic::panic_any("self-removing callback panic");
            },
        )?;
        dispatcher
            .enqueue_events([key(1, Some(target), Some(callback_token))?, pointer(2, target)?])?;

        assert_eq!(dispatcher.dispatch(), Err(CallbackRegistryError::CallbackPanicked));
        assert_eq!(dispatcher.callbacks().pending(), 0);
        assert!(!old_handle.is_active());
        assert!(new_handle.borrow().is_some());
        assert_eq!(dispatcher.dispatch()?.dispatched, 0);
        assert!(matches!(
            dispatcher.enqueue(pointer(3, target)?),
            Ok(DispatchOutcome::Queued { .. })
        ));
        assert_eq!(dispatcher.dispatch()?.dispatched, 1);
        assert_eq!(*new_calls.borrow(), 1);
        Ok(())
    }

    #[test]
    fn staged_replacement_preserves_same_target_binding() -> Result<(), CallbackRegistryError> {
        let dispatcher = SemanticDispatcher::new();
        let target = target(1, 26)?;
        let calls = Rc::new(RefCell::new(Vec::new()));
        let old_calls = Rc::clone(&calls);
        let old_handle = dispatcher.register_for_target(target, move |_| {
            old_calls.borrow_mut().push(1_u8);
        })?;
        let new_token = token(27)?;
        let new_calls = Rc::clone(&calls);
        let replacement = dispatcher.callbacks().stage_replacement_binding(
            old_handle.token(),
            crate::CallbackBinding::new(crate::ViewId::from_handle(target), new_token),
            move |_| {
                new_calls.borrow_mut().push(2_u8);
            },
        )?;
        let _new_handle = replacement.commit()?;
        let pointer = SemanticEvent::Pointer {
            sequence: sequence(1)?,
            target: Some(target),
            pointer: PointerId::new(3)
                .map_err(|_| CallbackRegistryError::InvalidInput("test pointer"))?,
            phase: PointerPhase::Release,
            button: PointerButton::Primary,
            column: 1,
            row: 1,
            delta_column: 0,
            delta_row: 0,
            modifiers: Modifiers::empty(),
        };
        assert!(dispatcher.dispatch_event(pointer)?.is_dispatched());
        assert_eq!(&*calls.borrow(), &[2]);
        Ok(())
    }

    #[test]
    fn bounded_pending_events_and_reentrant_dispatch_are_rejected()
    -> Result<(), CallbackRegistryError> {
        let dispatcher = SemanticDispatcher::with_limits(CallbackLimits::new(4, 1, 1))?;
        let callback_token = token(9)?;
        let nested = dispatcher.clone();
        let _handle = dispatcher.register_with_token(callback_token, move |_| {
            assert_eq!(nested.dispatch(), Err(CallbackRegistryError::Reentrant));
        })?;
        dispatcher.enqueue(key(1, None, Some(callback_token))?)?;
        assert!(matches!(
            dispatcher.enqueue(key(2, None, Some(callback_token))?),
            Err(CallbackRegistryError::PendingLimitExceeded { maximum: 1 })
        ));
        assert_eq!(dispatcher.dispatch()?.dispatched, 1);
        Ok(())
    }

    #[test]
    fn per_dispatch_bound_cannot_exceed_pending_bound() {
        assert!(matches!(
            CallbackRegistry::with_limits(CallbackLimits::new(2, 1, 2)),
            Err(CallbackRegistryError::InvalidLimit {
                name: "max_per_dispatch",
                value: 2,
                maximum: 1,
            })
        ));
    }

    #[test]
    fn stale_and_foreign_token_targets_fail_before_callback_invocation()
    -> Result<(), CallbackRegistryError> {
        let session =
            SessionId::new(10).map_err(|_| CallbackRegistryError::InvalidInput("test session"))?;
        let dispatcher = SemanticDispatcher::for_session(session);
        let callback_token = token(10)?;
        let _handle = dispatcher.register_with_token(callback_token, |_| {})?;
        let foreign = target(11, 1)?;
        assert!(matches!(
            dispatcher.enqueue(key(1, Some(foreign), Some(callback_token))?),
            Err(CallbackRegistryError::ForeignSession { .. })
        ));
        let stale = token(11)?;
        assert!(matches!(
            dispatcher.enqueue(key(2, None, Some(stale))?),
            Err(CallbackRegistryError::StaleToken(_))
        ));
        Ok(())
    }
}
