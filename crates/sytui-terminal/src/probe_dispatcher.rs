//! Shared ownership for session-level asynchronous terminal probes.
//!
//! One dispatcher owns the coordinator and is the only component that drains
//! probe records. Adapters receive starts and lifecycle events through
//! [`ProbeEventSink`] and therefore cannot consume another adapter's replies.

use std::collections::VecDeque;

use crate::{
    AsyncProbeCoordinator, InputEvent, ProbeCoordinationError, ProbeEvent, ProbeGeneration,
    ProbeLimitError, ProbeLimits, ProbeMode, ProbeSpec, ProbeStart, TerminalInputEvent,
    TerminalSize,
};

/// A bounded query submission supplied by a passive probe adapter.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProbeSubmission {
    /// Correlation and resource specification for the query.
    pub spec: ProbeSpec,
    /// Bytes written to the terminal after admission.
    pub query: Vec<u8>,
}

/// Parser observation that can settle a temporary input-mode probe.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ProbeObservationKind {
    /// Enhanced-keyboard capability reply observed by the keyboard adapter.
    EnhancedKeyboard,
    /// Focus-in or focus-out report.
    Focus,
    /// Bracketed-paste report.
    BracketedPaste,
    /// Cell-coordinate button or wheel report.
    MouseCell,
    /// Cell-coordinate motion report.
    MouseMotion,
    /// Pixel-coordinate mouse report.
    MousePixel,
}

/// Compatibility spelling for callers naming the observation as input.
pub type ProbeInputKind = ProbeObservationKind;

/// Bounded ownership metadata retained for an active input probe.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProbeOwnershipSnapshot {
    /// Correlated probe token.
    pub token: crate::ProbeToken,
    /// Probe name admitted by the coordinator.
    pub name: String,
    /// Generation that owns the probe.
    pub generation: ProbeGeneration,
    /// Input record kind that can settle the probe.
    pub kind: ProbeObservationKind,
    /// Maximum activation bytes that may be acknowledged.
    pub query_bytes: usize,
    /// Whether the complete activation write was acknowledged.
    pub write_acknowledged: bool,
}

impl ProbeSubmission {
    /// Construct one bounded query submission.
    #[must_use]
    pub fn new(spec: ProbeSpec, query: impl Into<Vec<u8>>) -> Self {
        Self { spec, query: query.into() }
    }
}

/// Adapter notified by the session probe dispatcher.
///
/// Every callback is passive: the adapter may update its own token/evidence
/// state, but it never receives the coordinator or drains global records.
pub trait ProbeEventSink {
    /// Observe a start admitted for any adapter-owned probe.
    fn probe_started(&mut self, _start: &ProbeStart) {}

    /// Claim a start for this adapter and, optionally, one input observation.
    ///
    /// A claim is bounded metadata; the adapter never returns a token or
    /// another allocation. The shared dispatcher records the token owner and
    /// validates the claimed kind against the fixed start contract.
    fn probe_claim(&mut self, _start: &ProbeStart) -> Option<ProbeObservationKind> {
        None
    }

    /// Observe one lifecycle event from the shared coordinator.
    fn probe_event(&mut self, event: &ProbeEvent);

    /// Observe one parser record by borrow without consuming application
    /// input. The dispatcher invokes this exactly once per sink per record.
    fn probe_input(&mut self, _record: &TerminalInputEvent) {}

    /// Observe the acknowledged write outcome for an owned probe start.
    fn probe_write_acknowledged(&mut self, _token: crate::ProbeToken, _accepted_bytes: usize) {}

    /// Observe a new session/route generation before cancellation events for
    /// the previous generation are fanned out.
    fn probe_generation_changed(&mut self, _generation: &ProbeGeneration) {}

    /// Observe a terminal viewport resize record.
    fn probe_resized(&mut self, _size: TerminalSize) {}
}

/// Compatibility spelling for callers that name adapters rather than sinks.
pub use ProbeEventSink as ProbeAdapter;

/// The single session owner of asynchronous probe coordination.
#[derive(Debug)]
pub struct ProbeDispatcher {
    coordinator: AsyncProbeCoordinator,
    owners: Vec<ProbeOwnership>,
    retired_owners: VecDeque<ProbeOwnership>,
}

const MAX_RETIRED_OWNERS: usize = 64;

#[derive(Clone, Debug, Eq, PartialEq)]
struct ProbeOwnership {
    token: crate::ProbeToken,
    sink_id: usize,
    name: String,
    generation: ProbeGeneration,
    kind: ProbeObservationKind,
    query_bytes: usize,
    write_acknowledged: bool,
}

/// Compatibility spelling that makes session ownership explicit.
pub type SessionProbeDispatcher = ProbeDispatcher;

impl ProbeDispatcher {
    /// Construct a dispatcher with a fresh bounded coordinator.
    ///
    /// # Errors
    ///
    /// Returns the coordinator policy error when `limits` is invalid.
    pub fn new(limits: ProbeLimits) -> Result<Self, ProbeCoordinationError> {
        Ok(Self {
            coordinator: AsyncProbeCoordinator::new(limits)?,
            owners: Vec::new(),
            retired_owners: VecDeque::new(),
        })
    }

    /// Construct a dispatcher around an existing coordinator.
    #[must_use]
    pub const fn with_coordinator(coordinator: AsyncProbeCoordinator) -> Self {
        Self { coordinator, owners: Vec::new(), retired_owners: VecDeque::new() }
    }

    /// Return the coordinator's bounded policy.
    #[must_use]
    pub const fn limits(&self) -> ProbeLimits {
        self.coordinator.limits()
    }

    /// Return the current session/route generation.
    #[must_use]
    pub fn generation(&self) -> &ProbeGeneration {
        self.coordinator.generation()
    }

    /// Return the active probe count.
    #[must_use]
    pub fn outstanding(&self) -> usize {
        self.coordinator.outstanding()
    }

    /// Return whether no probe is active.
    #[must_use]
    pub fn is_idle(&self) -> bool {
        self.coordinator.is_idle()
    }

    /// Return whether no new probe can be admitted.
    #[must_use]
    pub const fn is_closed(&self) -> bool {
        self.coordinator.is_closed()
    }

    /// Return the current conservative or enhanced output mode.
    #[must_use]
    pub const fn mode(&self) -> ProbeMode {
        self.coordinator.mode()
    }

    /// Mark validated probe evidence eligible for optional output.
    pub fn mark_enhanced(&mut self) {
        self.coordinator.mark_enhanced();
    }

    /// Force conservative output after stale or failed probe work.
    pub fn use_cell_mode(&mut self) {
        self.coordinator.use_cell_mode();
    }

    /// Return whether one token has an input-observation owner.
    #[must_use]
    pub fn owns(&self, token: crate::ProbeToken) -> bool {
        self.owners.iter().any(|owner| owner.token == token)
    }

    /// Return the observation kind owned by one token, when registered.
    #[must_use]
    pub fn observation_kind(&self, token: crate::ProbeToken) -> Option<ProbeObservationKind> {
        self.owner(token).map(|owner| owner.kind)
    }

    /// Return bounded ownership metadata for one active input probe.
    #[must_use]
    pub fn ownership(&self, token: crate::ProbeToken) -> Option<ProbeOwnershipSnapshot> {
        self.owner(token).map(|owner| ProbeOwnershipSnapshot {
            token: owner.token,
            name: owner.name.clone(),
            generation: owner.generation.clone(),
            kind: owner.kind,
            query_bytes: owner.query_bytes,
            write_acknowledged: owner.write_acknowledged,
        })
    }

    /// Acknowledge bytes accepted for an owned probe activation.
    ///
    /// Only the registered sink receives the acknowledgement. A short write
    /// is cancelled through the same owner route so adapters can restore a
    /// partially changed mode; a zero-byte write leaves no mode to restore.
    ///
    /// # Errors
    ///
    /// Returns an error when `token` is not registered or the acknowledged
    /// byte count exceeds the admitted query size. An over-limit acknowledgement
    /// cancels the token before returning.
    pub fn acknowledge_write(
        &mut self,
        token: crate::ProbeToken,
        accepted_bytes: usize,
        sinks: &mut [&mut dyn ProbeEventSink],
    ) -> Result<Vec<ProbeEvent>, ProbeCoordinationError> {
        let Some(owner) = self.owner(token).cloned() else {
            return Err(ProbeCoordinationError::UnknownProbe);
        };
        if accepted_bytes > owner.query_bytes {
            if let Ok(cancelled) = self.coordinator.cancel(token) {
                let _ = self.take(vec![cancelled], sinks);
            }
            return Err(ProbeCoordinationError::InvalidWriteAcknowledgement);
        }
        let Some(index) = sink_index(sinks, owner.sink_id) else {
            if let Ok(cancelled) = self.coordinator.cancel(token) {
                let _ = self.take(vec![cancelled], sinks);
            }
            return Err(ProbeCoordinationError::InvalidOwnership);
        };
        sinks[index].probe_write_acknowledged(token, accepted_bytes);
        if accepted_bytes == owner.query_bytes {
            if let Some(owner) = self.owners.iter_mut().find(|item| item.token == token) {
                owner.write_acknowledged = true;
            }
            return Ok(Vec::new());
        }
        let cancelled = match self.coordinator.cancel(token) {
            Ok(event) => event,
            Err(ProbeCoordinationError::UnknownProbe) => return Ok(Vec::new()),
            Err(error) => return Err(error),
        };
        Ok(self.take(vec![cancelled], sinks))
    }

    /// Alias for [`Self::acknowledge_write`].
    ///
    /// # Errors
    ///
    /// Returns the same ownership or bounds error as [`Self::acknowledge_write`].
    pub fn acknowledge_probe_write(
        &mut self,
        token: crate::ProbeToken,
        accepted_bytes: usize,
        sinks: &mut [&mut dyn ProbeEventSink],
    ) -> Result<Vec<ProbeEvent>, ProbeCoordinationError> {
        self.acknowledge_write(token, accepted_bytes, sinks)
    }

    /// Admit one query and notify passive sinks of its token.
    ///
    /// # Errors
    ///
    /// Returns an error when bounded admission or correlation fails.
    pub fn start(
        &mut self,
        submission: ProbeSubmission,
        at_ms: u64,
        sinks: &mut [&mut dyn ProbeEventSink],
    ) -> Result<ProbeStart, ProbeCoordinationError> {
        let start = self.coordinator.start(submission.spec, &submission.query, at_ms)?;
        let mut owner = None;
        for sink in sinks.iter_mut() {
            let Some(kind) = sink.probe_claim(&start) else { continue };
            if input_observation_kind_from_name(&start.name) != Some(kind) {
                continue;
            }
            if owner.is_some() {
                let _ = self.coordinator.cancel(start.token);
                return Err(ProbeCoordinationError::InvalidOwnership);
            }
            owner = Some(ProbeOwnership {
                token: start.token,
                sink_id: sink_identity(&**sink),
                name: start.name.clone(),
                generation: start.generation.clone(),
                kind,
                query_bytes: start.query.len(),
                write_acknowledged: false,
            });
        }
        if let Some(owner) = owner {
            if let Some(index) = sink_index(sinks, owner.sink_id) {
                sinks[index].probe_started(&start);
            }
            self.owners.push(owner);
        } else {
            for sink in sinks.iter_mut() {
                sink.probe_started(&start);
            }
        }
        Ok(start)
    }

    /// Admit an observation probe for an explicitly selected sink.
    ///
    /// This ownership path avoids claim races when several adapters share a
    /// dispatcher. The owner must be present in `sinks`, and its fixed input
    /// kind is derived from the submitted probe name.
    ///
    /// # Errors
    ///
    /// Returns an error when bounded admission fails or `owner_index` does
    /// not identify the matching input sink.
    pub fn start_owned(
        &mut self,
        submission: ProbeSubmission,
        at_ms: u64,
        owner_index: usize,
        sinks: &mut [&mut dyn ProbeEventSink],
    ) -> Result<ProbeStart, ProbeCoordinationError> {
        let start = self.coordinator.start(submission.spec, &submission.query, at_ms)?;
        let Some(kind) = input_observation_kind_from_name(&start.name) else {
            let _ = self.coordinator.cancel(start.token);
            return Err(ProbeCoordinationError::InvalidOwnership);
        };
        let Some(sink) = sinks.get(owner_index) else {
            let _ = self.coordinator.cancel(start.token);
            return Err(ProbeCoordinationError::InvalidOwnership);
        };
        let sink_id = sink_identity(&**sink);
        if sinks[owner_index].probe_claim(&start) != Some(kind) {
            let _ = self.coordinator.cancel(start.token);
            return Err(ProbeCoordinationError::InvalidOwnership);
        }
        sinks[owner_index].probe_started(&start);
        self.owners.push(ProbeOwnership {
            token: start.token,
            sink_id,
            name: start.name.clone(),
            generation: start.generation.clone(),
            kind,
            query_bytes: start.query.len(),
            write_acknowledged: false,
        });
        Ok(start)
    }

    /// Admit several independent queries in caller order.
    ///
    /// # Errors
    ///
    /// Returns an error at the first rejected submission. Successful starts
    /// remain admitted and are returned only when all submissions succeed.
    pub fn start_many(
        &mut self,
        submissions: impl IntoIterator<Item = ProbeSubmission>,
        at_ms: u64,
        sinks: &mut [&mut dyn ProbeEventSink],
    ) -> Result<Vec<ProbeStart>, ProbeCoordinationError> {
        submissions.into_iter().map(|submission| self.start(submission, at_ms, sinks)).collect()
    }

    /// Admit every submission that fits the global capacity.
    ///
    /// A full outstanding-probe pool is a normal partial-admission result for
    /// adapters sharing one dispatcher; the remaining submissions are left to
    /// the caller for a later start.
    ///
    /// # Errors
    ///
    /// Returns non-capacity admission errors immediately.
    pub fn start_available(
        &mut self,
        submissions: impl IntoIterator<Item = ProbeSubmission>,
        at_ms: u64,
        sinks: &mut [&mut dyn ProbeEventSink],
    ) -> Result<Vec<ProbeStart>, ProbeCoordinationError> {
        let mut starts = Vec::new();
        for submission in submissions {
            match self.start(submission, at_ms, sinks) {
                Ok(start) => starts.push(start),
                Err(ProbeCoordinationError::Limits(ProbeLimitError::Outstanding)) => break,
                Err(error) => return Err(error),
            }
        }
        Ok(starts)
    }

    /// Poll deadlines and consume records once, borrowing each input record to
    /// sinks before correlating owned observations.
    ///
    /// Resize records rotate the generation even when the parser preserved the
    /// same session number. This fences replies admitted before the resize and
    /// lets adapters safely start the same matcher again.
    ///
    /// # Errors
    ///
    /// Returns an error when timestamp, generation, or bounded coordination
    /// fails.
    pub fn poll(
        &mut self,
        records: impl IntoIterator<Item = TerminalInputEvent>,
        at_ms: u64,
        sinks: &mut [&mut dyn ProbeEventSink],
    ) -> Result<Vec<ProbeEvent>, ProbeCoordinationError> {
        let initial = match self.coordinator.poll(at_ms) {
            Ok(events) => events,
            Err(error) => {
                let _ = self.cancel_owned(sinks);
                return Err(error);
            }
        };
        let mut events = self.take(initial, sinks);
        for record in records {
            if let InputEvent::Resize(size) = record.event {
                let generation = self.rotated_generation(&record)?;
                events.extend(self.reconnect(generation, at_ms, sinks)?);
                for sink in sinks.iter_mut() {
                    sink.probe_resized(size);
                }
                continue;
            }
            for sink in sinks.iter_mut() {
                sink.probe_input(&record);
            }
            let observation = input_observation_kind(&record);
            let mut matching_tokens = Vec::new();
            for owner in &self.owners {
                if owner.generation.session() != record.session_generation
                    || owner.generation.route() != record.route_generation
                    || (observation != Some(owner.kind)
                        && !matches!(record.event, InputEvent::Error(_) | InputEvent::Eof))
                {
                    continue;
                }
                if matches!(record.event, InputEvent::Error(_) | InputEvent::Eof)
                    || (observation == Some(owner.kind)
                        && !observation_within_limits(&record, self.limits()))
                {
                    matching_tokens.push((owner.token, false));
                } else if owner.write_acknowledged && observation == Some(owner.kind) {
                    matching_tokens.push((owner.token, true));
                }
            }
            let received = match self.coordinator.receive(record, at_ms) {
                Ok(events) => events,
                Err(error) => {
                    let _ = self.cancel_owned(sinks);
                    return Err(error);
                }
            };
            events.extend(self.take(received, sinks));
            for (token, complete) in matching_tokens {
                let lifecycle = if complete {
                    self.coordinator.complete_observation(token, at_ms)
                } else {
                    self.coordinator.cancel(token)
                };
                let lifecycle = match lifecycle {
                    Ok(event) => event,
                    Err(ProbeCoordinationError::UnknownProbe) => continue,
                    Err(error) => {
                        let _ = self.cancel_owned(sinks);
                        return Err(error);
                    }
                };
                events.extend(self.take(vec![lifecycle], sinks));
            }
        }
        Ok(events)
    }

    /// Consume one terminal record and fan out its resulting events.
    ///
    /// # Errors
    ///
    /// Returns an error when timestamp, generation, or bounded coordination
    /// fails.
    pub fn receive(
        &mut self,
        record: TerminalInputEvent,
        at_ms: u64,
        sinks: &mut [&mut dyn ProbeEventSink],
    ) -> Result<Vec<ProbeEvent>, ProbeCoordinationError> {
        self.poll([record], at_ms, sinks)
    }

    /// Dispatch one parser observation through the shared coordinator.
    ///
    /// This is an explicit alias for [`Self::receive`] for adapters whose
    /// completion signal is a focus, paste, or mouse record rather than a
    /// terminal reply.
    ///
    /// # Errors
    ///
    /// Returns an error when timestamp or generation coordination cannot
    /// advance.
    pub fn observe(
        &mut self,
        record: TerminalInputEvent,
        at_ms: u64,
        sinks: &mut [&mut dyn ProbeEventSink],
    ) -> Result<Vec<ProbeEvent>, ProbeCoordinationError> {
        self.receive(record, at_ms, sinks)
    }

    /// Rotate the probe generation for a known viewport resize.
    ///
    /// This is the programmatic counterpart to the resize-record handling in
    /// [`Self::poll`].
    ///
    /// # Errors
    ///
    /// Returns an error when the next generation or timestamp cannot be
    /// admitted.
    pub fn resize(
        &mut self,
        size: TerminalSize,
        at_ms: u64,
        sinks: &mut [&mut dyn ProbeEventSink],
    ) -> Result<Vec<ProbeEvent>, ProbeCoordinationError> {
        let current = self.coordinator.generation();
        let session =
            current.session().checked_add(1).ok_or(ProbeCoordinationError::InvalidGeneration)?;
        let generation = ProbeGeneration::new(session, current.route().to_owned())?;
        let events = self.reconnect(generation, at_ms, sinks)?;
        for sink in sinks.iter_mut() {
            sink.probe_resized(size);
        }
        Ok(events)
    }

    /// Reconnect once and fan out cancellation events to passive sinks.
    ///
    /// # Errors
    ///
    /// Returns an error when the generation or timestamp cannot be admitted.
    pub fn reconnect(
        &mut self,
        generation: ProbeGeneration,
        at_ms: u64,
        sinks: &mut [&mut dyn ProbeEventSink],
    ) -> Result<Vec<ProbeEvent>, ProbeCoordinationError> {
        let events = match self.coordinator.reconnect(generation, at_ms) {
            Ok(events) => events,
            Err(error) => {
                let _ = self.cancel_owned(sinks);
                return Err(error);
            }
        };
        let generation = self.coordinator.generation();
        for sink in sinks.iter_mut() {
            sink.probe_generation_changed(generation);
        }
        Ok(self.take(events, sinks))
    }

    /// Cancel one active probe and fan out its cancellation event.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeCoordinationError::UnknownProbe`] when the token is not
    /// active.
    pub fn cancel(
        &mut self,
        token: crate::ProbeToken,
        sinks: &mut [&mut dyn ProbeEventSink],
    ) -> Result<ProbeEvent, ProbeCoordinationError> {
        let event = self.coordinator.cancel(token)?;
        let _ = self.take(vec![event.clone()], sinks);
        Ok(event)
    }

    /// Close once and fan out all closed events.
    pub fn close(&mut self, sinks: &mut [&mut dyn ProbeEventSink]) -> Vec<ProbeEvent> {
        let events = self.coordinator.close_with_events();
        self.take(events, sinks)
    }

    fn take(
        &mut self,
        events: Vec<ProbeEvent>,
        sinks: &mut [&mut dyn ProbeEventSink],
    ) -> Vec<ProbeEvent> {
        for event in &events {
            let token = event_token(event);
            if let Some(owner) =
                self.owner(token).cloned().or_else(|| self.retired_owner(token).cloned())
            {
                if let Some(index) = sink_index(sinks, owner.sink_id) {
                    sinks[index].probe_event(event);
                }
            } else if matches!(event, ProbeEvent::Duplicate { .. } | ProbeEvent::Late { .. }) {
                continue;
            } else {
                for sink in sinks.iter_mut() {
                    sink.probe_event(event);
                }
            }
            if is_terminal_event(event) {
                if let Some(owner) = self.remove_owner(token) {
                    self.retire_owner(owner);
                }
            }
        }
        events
    }

    fn owner(&self, token: crate::ProbeToken) -> Option<&ProbeOwnership> {
        self.owners.iter().find(|owner| owner.token == token)
    }

    fn remove_owner(&mut self, token: crate::ProbeToken) -> Option<ProbeOwnership> {
        if let Some(index) = self.owners.iter().position(|owner| owner.token == token) {
            return Some(self.owners.swap_remove(index));
        }
        None
    }

    fn cancel_owned(&mut self, sinks: &mut [&mut dyn ProbeEventSink]) -> Vec<ProbeEvent> {
        let tokens = self.owners.iter().map(|owner| owner.token).collect::<Vec<_>>();
        let mut events = Vec::new();
        for token in tokens {
            if let Ok(event) = self.coordinator.cancel(token) {
                events.extend(self.take(vec![event], sinks));
            }
        }
        events
    }

    fn retired_owner(&self, token: crate::ProbeToken) -> Option<&ProbeOwnership> {
        self.retired_owners.iter().rev().find(|owner| owner.token == token)
    }

    fn retire_owner(&mut self, owner: ProbeOwnership) {
        if self.retired_owners.len() >= MAX_RETIRED_OWNERS {
            let _ = self.retired_owners.pop_front();
        }
        self.retired_owners.push_back(owner);
    }

    fn rotated_generation(
        &self,
        record: &TerminalInputEvent,
    ) -> Result<ProbeGeneration, ProbeCoordinationError> {
        let current = self.coordinator.generation();
        let session = if record.session_generation > current.session() {
            record.session_generation
        } else {
            current.session().checked_add(1).ok_or(ProbeCoordinationError::InvalidGeneration)?
        };
        ProbeGeneration::new(session, record.route_generation.clone())
    }
}

impl Default for ProbeDispatcher {
    fn default() -> Self {
        match Self::new(ProbeLimits::DEFAULT) {
            Ok(dispatcher) => dispatcher,
            Err(_) => Self::with_coordinator(AsyncProbeCoordinator::default()),
        }
    }
}

fn event_token(event: &ProbeEvent) -> crate::ProbeToken {
    match event {
        ProbeEvent::Completed { token, .. }
        | ProbeEvent::TimedOut { token, .. }
        | ProbeEvent::Cancelled { token, .. }
        | ProbeEvent::Closed { token, .. }
        | ProbeEvent::Rejected { token, .. }
        | ProbeEvent::StaleGeneration { token, .. }
        | ProbeEvent::Duplicate { token, .. }
        | ProbeEvent::Late { token, .. } => *token,
    }
}

fn is_terminal_event(event: &ProbeEvent) -> bool {
    matches!(
        event,
        ProbeEvent::Completed { .. }
            | ProbeEvent::TimedOut { .. }
            | ProbeEvent::Cancelled { .. }
            | ProbeEvent::Closed { .. }
            | ProbeEvent::Rejected { .. }
    )
}

fn input_observation_kind_from_name(name: &str) -> Option<ProbeObservationKind> {
    match name {
        "input.keyboard" => Some(ProbeObservationKind::EnhancedKeyboard),
        "input.focus" => Some(ProbeObservationKind::Focus),
        "input.bracketed-paste" => Some(ProbeObservationKind::BracketedPaste),
        "input.mouse.cell" => Some(ProbeObservationKind::MouseCell),
        "input.mouse.motion" => Some(ProbeObservationKind::MouseMotion),
        "input.mouse.pixel" => Some(ProbeObservationKind::MousePixel),
        _ => None,
    }
}

fn input_observation_kind(record: &TerminalInputEvent) -> Option<ProbeObservationKind> {
    match &record.event {
        InputEvent::Reply { kind: crate::InputReplyKind::Csi, command, .. } if command == "u" => {
            Some(ProbeObservationKind::EnhancedKeyboard)
        }
        InputEvent::Focus(_) => Some(ProbeObservationKind::Focus),
        InputEvent::Paste(_) => Some(ProbeObservationKind::BracketedPaste),
        InputEvent::Mouse(mouse)
            if mouse.encoding.is_pixel() && mouse.coordinate_unit.is_pixel() =>
        {
            Some(ProbeObservationKind::MousePixel)
        }
        InputEvent::Mouse(mouse)
            if mouse.encoding.is_cell()
                && mouse.coordinate_unit.is_cell()
                && (mouse.motion || matches!(mouse.action, crate::MouseAction::Motion)) =>
        {
            Some(ProbeObservationKind::MouseMotion)
        }
        InputEvent::Mouse(mouse) if mouse.encoding.is_cell() && mouse.coordinate_unit.is_cell() => {
            Some(ProbeObservationKind::MouseCell)
        }
        _ => None,
    }
}

fn observation_within_limits(record: &TerminalInputEvent, limits: ProbeLimits) -> bool {
    let bytes = match &record.event {
        InputEvent::Paste(text) => text.len(),
        InputEvent::Reply { command, payload, .. } => command.len().saturating_add(payload.len()),
        InputEvent::Error(error) => error
            .expected
            .len()
            .saturating_add(error.received.len())
            .saturating_add(error.remedy.len()),
        _ => 0,
    };
    bytes <= limits.max_reply_bytes
}

fn sink_identity(sink: &dyn ProbeEventSink) -> usize {
    std::ptr::from_ref(sink).cast::<()>() as usize
}

fn sink_index(sinks: &[&mut dyn ProbeEventSink], identity: usize) -> Option<usize> {
    sinks.iter().position(|sink| sink_identity(&**sink) == identity)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        GeometryProbe, InputReplyKind, KittyGraphicsProbe, ProbeMatcher, ProbeRequest,
        SynchronizedOutputProbe,
    };

    #[derive(Default)]
    struct RecordingSink {
        starts: Vec<ProbeStart>,
        events: Vec<ProbeEvent>,
        generations: Vec<ProbeGeneration>,
        resizes: Vec<TerminalSize>,
    }

    impl ProbeEventSink for RecordingSink {
        fn probe_started(&mut self, start: &ProbeStart) {
            self.starts.push(start.clone());
        }

        fn probe_event(&mut self, event: &ProbeEvent) {
            self.events.push(event.clone());
        }

        fn probe_generation_changed(&mut self, generation: &ProbeGeneration) {
            self.generations.push(generation.clone());
        }

        fn probe_resized(&mut self, size: TerminalSize) {
            self.resizes.push(size);
        }
    }

    fn submission(name: &str, command: &str, query: &[u8]) -> ProbeSubmission {
        let matcher = ProbeMatcher::new(InputReplyKind::Csi, command).unwrap_or_else(|_| {
            ProbeMatcher::new(InputReplyKind::Csi, "fallback").unwrap_or_else(|_| unreachable!())
        });
        let spec = ProbeSpec::new(
            name,
            ProbeRequest {
                query_bytes: query.len(),
                deadline_ms: 10,
                max_retries: 0,
                image_query_bytes: 0,
            },
            matcher,
        )
        .unwrap_or_else(|_| unreachable!());
        ProbeSubmission::new(spec, query)
    }

    fn reply(command: &str, payload: &str) -> TerminalInputEvent {
        TerminalInputEvent {
            session_generation: 0,
            route_generation: String::from("0"),
            event: InputEvent::Reply {
                kind: InputReplyKind::Csi,
                command: command.to_owned(),
                payload: payload.to_owned(),
            },
        }
    }

    #[test]
    fn one_dispatcher_fans_out_global_capacity_and_out_of_order_replies() {
        let limits = ProbeLimits { max_outstanding_probes: 2, ..ProbeLimits::DEFAULT };
        let mut dispatcher = ProbeDispatcher::new(limits).expect("dispatcher");
        let mut first = RecordingSink::default();
        let mut second = RecordingSink::default();
        let starts = {
            let mut sinks: [&mut dyn ProbeEventSink; 2] = [&mut first, &mut second];
            dispatcher
                .start_many(
                    [submission("first", "c", b"first"), submission("second", "n", b"second")],
                    0,
                    &mut sinks,
                )
                .expect("starts")
        };
        assert_eq!(starts.len(), 2);
        assert_eq!(dispatcher.outstanding(), 2);
        assert_eq!(first.starts.len(), 2);
        assert_eq!(second.starts.len(), 2);
        let mut no_sinks: [&mut dyn ProbeEventSink; 0] = [];
        assert!(matches!(
            dispatcher.start(submission("third", "R", b"third"), 0, &mut no_sinks),
            Err(ProbeCoordinationError::Limits(ProbeLimitError::Outstanding))
        ));

        let events = {
            let mut sinks: [&mut dyn ProbeEventSink; 2] = [&mut first, &mut second];
            dispatcher
                .poll([reply("n", "second"), reply("c", "first")], 1, &mut sinks)
                .expect("replies")
        };
        assert!(matches!(
            events.as_slice(),
            [ProbeEvent::Completed { name: first_name, .. }, ProbeEvent::Completed { name: second_name, .. }]
                if first_name == "second" && second_name == "first"
        ));
        assert_eq!(dispatcher.outstanding(), 0);
        assert_eq!(first.events.len(), 2);
        assert_eq!(second.events.len(), 2);
    }

    #[test]
    fn reconnect_is_fanned_once_and_allows_same_matchers_in_new_generation() {
        let mut dispatcher = ProbeDispatcher::default();
        let mut sink = RecordingSink::default();
        let old = {
            let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut sink];
            dispatcher.start(submission("old", "c", b"old"), 0, &mut sinks).expect("old start")
        };
        let generation = ProbeGeneration::new(1, "route-2").expect("generation");
        let cancelled = {
            let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut sink];
            dispatcher.reconnect(generation.clone(), 1, &mut sinks).expect("reconnect")
        };
        assert!(matches!(
            cancelled.as_slice(),
            [ProbeEvent::Cancelled { token, .. }] if *token == old.token
        ));
        assert_eq!(sink.generations, vec![generation.clone()]);
        assert_eq!(sink.events.len(), 1);

        let late = {
            let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut sink];
            dispatcher
                .poll(
                    [TerminalInputEvent {
                        session_generation: 0,
                        route_generation: String::from("0"),
                        event: InputEvent::Reply {
                            kind: InputReplyKind::Csi,
                            command: String::from("c"),
                            payload: String::from("old"),
                        },
                    }],
                    2,
                    &mut sinks,
                )
                .expect("late")
        };
        assert!(matches!(late.as_slice(), [ProbeEvent::Late { token, .. }] if *token == old.token));

        let current = {
            let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut sink];
            dispatcher
                .start(submission("current", "c", b"new"), 2, &mut sinks)
                .expect("current start")
        };
        assert_eq!(current.generation, generation);
    }

    #[test]
    fn one_dispatcher_owns_geometry_sync_and_kitty_capacity_and_generation() {
        let limits = ProbeLimits { max_outstanding_probes: 4, ..ProbeLimits::DEFAULT };
        let mut dispatcher = ProbeDispatcher::new(limits).expect("dispatcher");
        let mut geometry = GeometryProbe::new(TerminalSize::new(80, 24), limits).expect("geometry");
        let mut synchronized = SynchronizedOutputProbe::default();
        let mut kitty = KittyGraphicsProbe::default();
        let kitty_request = kitty.start(dispatcher.generation().clone()).expect("kitty request");
        let geometry_submissions = geometry.submissions().expect("geometry submissions");

        {
            let mut sinks: [&mut dyn ProbeEventSink; 3] =
                [&mut geometry, &mut synchronized, &mut kitty];
            let geometry_starts = dispatcher
                .start_many(geometry_submissions, 0, &mut sinks)
                .expect("geometry starts");
            assert_eq!(geometry_starts.len(), 2);
            dispatcher
                .start(
                    ProbeSubmission::new(
                        SynchronizedOutputProbe::specification().expect("sync spec"),
                        SynchronizedOutputProbe::query(),
                    ),
                    0,
                    &mut sinks,
                )
                .expect("sync start");
            dispatcher
                .start(ProbeSubmission::new(kitty_request.spec, kitty_request.query), 0, &mut sinks)
                .expect("kitty start");
        }

        assert_eq!(dispatcher.outstanding(), 4);
        assert!(synchronized.is_active());
        assert!(matches!(
            dispatcher.start(submission("overflow", "R", b"overflow"), 0, &mut [],),
            Err(ProbeCoordinationError::Limits(ProbeLimitError::Outstanding))
        ));

        let next = ProbeGeneration::new(1, "route-2").expect("generation");
        {
            let mut sinks: [&mut dyn ProbeEventSink; 3] =
                [&mut geometry, &mut synchronized, &mut kitty];
            let cancelled = dispatcher.reconnect(next.clone(), 1, &mut sinks).expect("reconnect");
            assert_eq!(cancelled.len(), 4);
        }
        assert_eq!(dispatcher.outstanding(), 0);
        assert_eq!(geometry.generation(), &next);
        assert_eq!(synchronized.generation(), &next);
        assert_eq!(kitty.generation(), Some(&next));
        assert!(!kitty.status().is_supported());
    }
}
