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

    /// Return probes settled by an accepted non-reply input record.
    ///
    /// The dispatcher calls this for every parser record before completing the
    /// returned tokens through the shared coordinator. A vector keeps several
    /// independent mouse capabilities observable from one report without
    /// exposing coordinator ownership to adapters. Implementors that prefer a
    /// more descriptive callback can override [`Self::probe_observed`] or
    /// [`Self::probe_record`] instead.
    fn probe_input(&mut self, record: &TerminalInputEvent) -> Vec<crate::ProbeToken> {
        self.probe_observed(record)
    }

    /// Return probes cancelled by a parser/input error or end-of-stream.
    ///
    /// The dispatcher turns the returned tokens into normal cancellation
    /// events, which gives adapters one restoration path for malformed input
    /// and EOF as well as explicit cancellation.
    fn probe_input_error(&mut self, _record: &TerminalInputEvent) -> Vec<crate::ProbeToken> {
        Vec::new()
    }

    /// Compatibility spelling for the input-observation callback.
    fn probe_observed(&mut self, record: &TerminalInputEvent) -> Vec<crate::ProbeToken> {
        self.probe_record(record)
    }

    /// Compatibility spelling for adapters that call parser values records.
    fn probe_record(&mut self, _record: &TerminalInputEvent) -> Vec<crate::ProbeToken> {
        Vec::new()
    }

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
        Ok(Self { coordinator: AsyncProbeCoordinator::new(limits)? })
    }

    /// Construct a dispatcher around an existing coordinator.
    #[must_use]
    pub const fn with_coordinator(coordinator: AsyncProbeCoordinator) -> Self {
        Self { coordinator }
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

    /// Poll deadlines and consume records once, fanning every event to sinks.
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
        let initial = self.coordinator.poll(at_ms)?;
        let mut events = Self::take(initial, sinks);
        for record in records {
            if let InputEvent::Resize(size) = record.event {
                let generation = self.rotated_generation(&record)?;
                events.extend(self.reconnect(generation, at_ms, sinks)?);
                for sink in sinks.iter_mut() {
                    sink.probe_resized(size);
                }
                continue;
            }
            let mut observed_tokens = Vec::new();
            let mut failed_tokens = Vec::new();
            for sink in sinks.iter_mut() {
                observed_tokens.extend(sink.probe_input(&record));
                failed_tokens.extend(sink.probe_input_error(&record));
            }
            let received = self.coordinator.receive(record, at_ms)?;
            events.extend(Self::take(received, sinks));
            let mut unique_tokens = Vec::with_capacity(observed_tokens.len());
            for token in observed_tokens {
                if unique_tokens.contains(&token) {
                    continue;
                }
                unique_tokens.push(token);
            }
            for token in unique_tokens {
                let observed = match self.coordinator.complete_observation(token, at_ms) {
                    Ok(event) => event,
                    Err(ProbeCoordinationError::UnknownProbe) => continue,
                    Err(error) => return Err(error),
                };
                for sink in sinks.iter_mut() {
                    sink.probe_event(&observed);
                }
                events.push(observed);
            }
            let mut unique_failed_tokens = Vec::with_capacity(failed_tokens.len());
            for token in failed_tokens {
                if unique_failed_tokens.contains(&token) {
                    continue;
                }
                unique_failed_tokens.push(token);
            }
            for token in unique_failed_tokens {
                let cancelled = match self.coordinator.cancel(token) {
                    Ok(event) => event,
                    Err(ProbeCoordinationError::UnknownProbe) => continue,
                    Err(error) => return Err(error),
                };
                for sink in sinks.iter_mut() {
                    sink.probe_event(&cancelled);
                }
                events.push(cancelled);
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
        let events = self.coordinator.reconnect(generation, at_ms)?;
        let generation = self.coordinator.generation();
        for sink in sinks.iter_mut() {
            sink.probe_generation_changed(generation);
        }
        Ok(Self::take(events, sinks))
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
        for sink in sinks.iter_mut() {
            sink.probe_event(&event);
        }
        Ok(event)
    }

    /// Close once and fan out all closed events.
    pub fn close(&mut self, sinks: &mut [&mut dyn ProbeEventSink]) -> Vec<ProbeEvent> {
        let events = self.coordinator.close_with_events();
        Self::take(events, sinks)
    }

    fn take(events: Vec<ProbeEvent>, sinks: &mut [&mut dyn ProbeEventSink]) -> Vec<ProbeEvent> {
        for event in &events {
            for sink in sinks.iter_mut() {
                sink.probe_event(event);
            }
        }
        events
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
