//! Shared ownership for session-level asynchronous terminal probes.
//!
//! One dispatcher owns the coordinator and is the only component that drains
//! probe records. Adapters receive starts and lifecycle events through
//! [`ProbeEventSink`] and therefore cannot consume another adapter's replies.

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

    /// Observe one lifecycle event from the shared coordinator.
    fn probe_event(&mut self, event: &ProbeEvent);

    /// Observe one parser record by borrow without consuming application
    /// input. The dispatcher invokes this exactly once per sink per record.
    fn probe_input(&mut self, _record: &TerminalInputEvent) {}

    /// Observe a new session/route generation before cancellation events for
    /// the previous generation are fanned out.
    fn probe_generation_changed(&mut self, _generation: &ProbeGeneration) {}

    /// Observe a terminal viewport resize record.
    fn probe_resized(&mut self, _size: TerminalSize) {}
}

/// The single session owner of asynchronous probe coordination.
#[derive(Debug, Default)]
pub struct ProbeDispatcher {
    coordinator: AsyncProbeCoordinator,
}

impl ProbeDispatcher {
    /// Construct a dispatcher with a fresh bounded coordinator.
    ///
    /// # Errors
    ///
    /// Returns the coordinator policy error when `limits` is invalid.
    pub fn new(limits: ProbeLimits) -> Result<Self, ProbeCoordinationError> {
        Ok(Self { coordinator: AsyncProbeCoordinator::new(limits)? })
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

    /// Return the current conservative or enhanced output mode.
    #[must_use]
    pub const fn mode(&self) -> ProbeMode {
        self.coordinator.mode()
    }

    /// Mark validated probe evidence eligible for optional output.
    pub fn mark_enhanced(&mut self) {
        self.coordinator.mark_enhanced();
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
        for sink in sinks.iter_mut() {
            sink.probe_started(&start);
        }
        Ok(start)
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
    /// sinks before correlating it.
    ///
    /// Resize records carry the parser's pre-resize session/route stamp. A
    /// matching record rotates the generation even when the parser preserved
    /// the same session number; stale records are rejected before sinks are
    /// changed. This fences replies admitted before the resize and lets
    /// adapters safely start the same matcher again.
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
        let mut events = fan_out(self.coordinator.poll(at_ms)?, sinks);
        for record in records {
            if let InputEvent::Resize(size) = record.event {
                if !size.is_valid() {
                    return Err(ProbeCoordinationError::InvalidSize(size));
                }
                let generation = self
                    .coordinator
                    .generation()
                    .next_after_resize(record.session_generation, &record.route_generation)?;
                events.extend(self.reconnect(generation, at_ms, sinks)?);
                for sink in sinks.iter_mut() {
                    sink.probe_resized(size);
                }
                continue;
            }
            for sink in sinks.iter_mut() {
                sink.probe_input(&record);
            }
            events.extend(fan_out(self.coordinator.receive(record, at_ms)?, sinks));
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
        if !size.is_valid() {
            return Err(ProbeCoordinationError::InvalidSize(size));
        }
        let generation = self.coordinator.generation().next_resize()?;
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
        let events = self.coordinator.reconnect(generation, at_ms)?;
        let generation = self.coordinator.generation();
        for sink in sinks.iter_mut() {
            sink.probe_generation_changed(generation);
        }
        Ok(fan_out(events, sinks))
    }
}

/// Duplicate and late replies belong to no live probe, so sinks never see them.
fn fan_out(events: Vec<ProbeEvent>, sinks: &mut [&mut dyn ProbeEventSink]) -> Vec<ProbeEvent> {
    for event in &events {
        if matches!(event, ProbeEvent::Duplicate { .. } | ProbeEvent::Late { .. }) {
            continue;
        }
        for sink in sinks.iter_mut() {
            sink.probe_event(event);
        }
    }
    events
}

#[cfg(test)]
mod tests;
