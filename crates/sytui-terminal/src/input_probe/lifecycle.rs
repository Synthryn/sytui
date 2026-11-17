use std::collections::VecDeque;

use super::ids::{
    DEFAULT_INPUT_PROBE_DEADLINE_MS, InputModeControl, InputProbeKind, MAX_INPUT_PROBE_EVENTS,
    MAX_RESTORATION_QUERIES,
};
use super::model::{
    ActiveInputProbe, InputModePriorState, InputModeRestoration, InputProbe, InputProbeError,
    InputProbeEvent, PendingRestoration,
};
use super::parsing::event_token;
use crate::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    InputCapabilities, ProbeCoordinationError, ProbeEvent, ProbeEventSink, ProbeGeneration,
    ProbeMatcher, ProbeObservationKind, ProbeRequest, ProbeSpec, ProbeStart, ProbeSubmission,
    ProbeToken,
};

impl InputProbe {
    /// Return the generation that owns current evidence.
    #[must_use]
    pub const fn generation(&self) -> &ProbeGeneration {
        &self.state.generation
    }

    /// Return whether one mode has an active shared-dispatcher token.
    #[must_use]
    pub fn is_active(&self, kind: InputProbeKind) -> bool {
        self.state.active[kind.index()].is_some()
    }

    /// Return the active token for one mode, when admitted.
    #[must_use]
    pub fn token(&self, kind: InputProbeKind) -> Option<ProbeToken> {
        self.state.active[kind.index()].as_ref().map(|active| active.token)
    }

    /// Acknowledge the bytes accepted by the terminal output owner for one
    /// activation. A complete write is required before an input observation
    /// can settle the probe; a partial write marks the mode as changed so the
    /// dispatcher can cancel it and restore the known prior state.
    pub fn acknowledge_write(&mut self, token: ProbeToken, accepted_bytes: usize) -> bool {
        let Some(kind) = self.kind_for_token(token) else { return false };
        let expected_bytes = kind.enable_query().len();
        if accepted_bytes > expected_bytes {
            return false;
        }
        let changed = accepted_bytes > 0 && self.prior_state(kind) == InputModePriorState::Disabled;
        let Some(active) = self.state.active[kind.index()].as_mut() else { return false };
        if active.write_acknowledged {
            return accepted_bytes == expected_bytes;
        }
        active.write_acknowledged = true;
        active.changed = changed;
        if changed {
            self.acquire_kind_controls(kind);
        }
        accepted_bytes == expected_bytes
    }

    /// Return whether at least one selected mode has not settled.
    #[must_use]
    pub fn has_pending_queries(&self) -> bool {
        !self.state.pending.is_empty()
    }

    /// Return activation submissions that have not yet been admitted.
    ///
    /// # Errors
    ///
    /// Returns a coordination error when constructing the fixed matcher
    /// exceeds a shared bound.
    pub fn submissions(&self) -> Result<Vec<ProbeSubmission>, InputProbeError> {
        let mut submissions = Vec::new();
        let mut mouse_selected = false;
        for kind in self.state.pending.iter().copied() {
            if self.token(kind).is_some() || !self.can_start(kind) {
                continue;
            }
            if kind.is_mouse() {
                if mouse_selected {
                    continue;
                }
                mouse_selected = true;
            }
            submissions.push(self.submission(kind)?);
        }
        Ok(submissions)
    }

    /// Start all available selected modes through a shared dispatcher.
    ///
    /// A full coordinator is a normal partial-admission result; callers can
    /// call this again after another shared probe settles. The output owner
    /// must acknowledge each returned query through
    /// [`crate::ProbeDispatcher::acknowledge_write`] before reports are accepted.
    ///
    /// # Errors
    ///
    /// Returns an input-probe error when the shared dispatcher rejects an
    /// admission or the fixed mode specification is invalid.
    pub fn start(
        &mut self,
        dispatcher: &mut crate::ProbeDispatcher,
        at_ms: u64,
    ) -> Result<Vec<ProbeStart>, InputProbeError> {
        let submissions = self.submissions()?;
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [self];
        let mut starts = Vec::new();
        for submission in submissions {
            match dispatcher.start_owned(submission, at_ms, 0, &mut sinks) {
                Ok(start) => starts.push(start),
                Err(ProbeCoordinationError::Limits(crate::ProbeLimitError::Outstanding)) => break,
                Err(error) => return Err(InputProbeError::from(error)),
            }
        }
        Ok(starts)
    }

    /// Alias for [`Self::start`].
    ///
    /// # Errors
    ///
    /// Returns the same error as [`Self::start`].
    pub fn start_pending(
        &mut self,
        dispatcher: &mut crate::ProbeDispatcher,
        at_ms: u64,
    ) -> Result<Vec<ProbeStart>, InputProbeError> {
        self.start(dispatcher, at_ms)
    }

    /// Poll and dispatch records through the shared dispatcher.
    ///
    /// # Errors
    ///
    /// Returns an input-probe error when the shared dispatcher rejects the
    /// timestamp, generation, or lifecycle operation.
    pub fn poll(
        &mut self,
        dispatcher: &mut crate::ProbeDispatcher,
        records: impl IntoIterator<Item = crate::TerminalInputEvent>,
        at_ms: u64,
    ) -> Result<Vec<InputProbeEvent>, InputProbeError> {
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [self];
        dispatcher.poll(records, at_ms, &mut sinks).map_err(InputProbeError::from)?;
        Ok(self.drain_events())
    }

    /// Return and remove queued lifecycle/evidence events.
    #[must_use]
    pub fn drain_events(&mut self) -> Vec<InputProbeEvent> {
        self.state.events.drain(..).collect()
    }

    /// Return reset bytes for the current terminal route.
    ///
    /// Reset bytes queued under an earlier generation are never returned here;
    /// they stay pending until [`Self::drain_stale_restorations`] hands them
    /// off with their generation witness.
    #[must_use]
    pub fn drain_restoration_queries(&mut self) -> Vec<Vec<u8>> {
        let generation = self.state.generation.clone();
        let (current, stale): (VecDeque<_>, VecDeque<_>) =
            self.state.restorations.drain(..).partition(|item| item.generation == generation);
        self.state.restorations = stale;
        let queries = current.iter().map(|item| item.query.clone()).collect();
        self.state.in_flight_restorations.extend(current);
        queries
    }

    /// Remove and return reset bytes that belong to an earlier route
    /// generation.
    ///
    /// The caller owns the decision to send each one to its original route
    /// (identified by the generation) or to drop it because that route is gone.
    /// Until drained, a stale reset keeps blocking new mouse probes.
    #[must_use]
    pub fn drain_stale_restorations(&mut self) -> Vec<InputModeRestoration> {
        let generation = self.state.generation.clone();
        let (current, stale): (VecDeque<_>, VecDeque<_>) =
            self.state.restorations.drain(..).partition(|item| item.generation == generation);
        self.state.restorations = current;
        stale
            .into_iter()
            .map(|item| InputModeRestoration {
                generation: item.generation,
                kind: item.kind,
                query: item.query,
            })
            .collect()
    }

    /// Return reset bytes waiting for the terminal output owner without
    /// removing them from the queue.
    #[must_use]
    pub fn restoration_queries(&self) -> Vec<Vec<u8>> {
        self.state
            .restorations
            .iter()
            .chain(self.state.in_flight_restorations.iter())
            .map(|item| item.query.clone())
            .collect()
    }

    /// Alias for [`Self::drain_restoration_queries`].
    #[must_use]
    pub fn drain_restorations(&mut self) -> Vec<Vec<u8>> {
        self.drain_restoration_queries()
    }

    /// Alias for [`Self::drain_restoration_queries`].
    #[must_use]
    pub fn drain_cleanup_queries(&mut self) -> Vec<Vec<u8>> {
        self.drain_restoration_queries()
    }

    /// Alias for [`Self::drain_restoration_queries`].
    #[must_use]
    pub fn drain_restore(&mut self) -> Vec<Vec<u8>> {
        self.drain_restoration_queries()
    }

    /// Return whether reset work is waiting.
    #[must_use]
    pub fn has_restoration_queries(&self) -> bool {
        !self.state.restorations.is_empty() || !self.state.in_flight_restorations.is_empty()
    }

    /// Acknowledge one reset write after the output owner accepts all bytes.
    ///
    /// A short or failed write remains in flight so the caller can retry it;
    /// mutually exclusive mouse probes stay blocked until this succeeds.
    #[must_use]
    pub fn acknowledge_restoration(&mut self, query: &[u8], accepted_bytes: usize) -> bool {
        if accepted_bytes != query.len() {
            return false;
        }
        if let Some(index) =
            self.state.in_flight_restorations.iter().position(|pending| pending.query == query)
        {
            let _ = self.state.in_flight_restorations.remove(index);
            return true;
        }
        let generation = &self.state.generation;
        let Some(index) = self
            .state
            .restorations
            .iter()
            .position(|pending| pending.query == query && &pending.generation == generation)
        else {
            return false;
        };
        let _ = self.state.restorations.remove(index);
        true
    }

    /// Alias for [`Self::acknowledge_restoration`].
    #[must_use]
    pub fn acknowledge_restore(&mut self, query: &[u8], accepted_bytes: usize) -> bool {
        self.acknowledge_restoration(query, accepted_bytes)
    }

    /// Reset the adapter for a new generation without owning the dispatcher.
    ///
    /// Any active temporary controls are queued for restoration before the
    /// generation-scoped evidence and pending subset are replaced.
    pub fn set_generation(&mut self, generation: &ProbeGeneration) {
        if self.state.generation == *generation {
            return;
        }
        self.state.events.clear();
        self.release_all_controls();
        self.state.generation = generation.clone();
        self.state.capabilities = InputCapabilities::classic_for_session(generation.session());
        let enabled = self
            .state
            .selected
            .iter()
            .copied()
            .filter(|kind| self.prior_state(*kind) == InputModePriorState::Enabled)
            .collect::<Vec<_>>();
        for kind in enabled {
            self.mark_supported_with(
                kind,
                CapabilityEvidenceSource::Configuration,
                CapabilityConfidence::Confirmed,
            );
        }
        self.state.pending = self.state.selected.iter().copied().collect();
        self.state.active = std::array::from_fn(|_| None);
        self.state.attempts = [0; 5];
        self.state.control_refs = [0; 6];
    }

    /// Alias for [`Self::set_generation`].
    #[expect(
        clippy::needless_pass_by_value,
        reason = "The reset alias accepts ownership for callers that replace a generation."
    )]
    pub fn reset(&mut self, generation: ProbeGeneration) {
        self.set_generation(&generation);
    }

    /// Queue restoration for every active mode and clear local probe tokens.
    ///
    /// This is useful when an output owner reports a write/error boundary
    /// before a dispatcher lifecycle event can be delivered.
    pub fn abort(&mut self) {
        self.release_all_controls();
        self.state.active = std::array::from_fn(|_| None);
        self.state.pending = self.state.selected.iter().copied().collect();
    }

    /// Cancel all active tokens through the shared dispatcher.
    ///
    /// Unlike [`Self::abort`], this method releases coordinator slots as well
    /// as local mode ownership and is the safe path for an output/drop error.
    ///
    /// # Errors
    ///
    /// Returns an input-probe error when one cancellation cannot be admitted.
    pub fn cancel_active(
        &mut self,
        dispatcher: &mut crate::ProbeDispatcher,
    ) -> Result<Vec<ProbeEvent>, InputProbeError> {
        let tokens = self
            .state
            .active
            .iter()
            .filter_map(|active| active.as_ref().map(|item| item.token))
            .collect::<Vec<_>>();
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [self];
        let mut events = Vec::with_capacity(tokens.len());
        for token in tokens {
            events.push(dispatcher.cancel(token, &mut sinks).map_err(InputProbeError::from)?);
        }
        Ok(events)
    }

    fn submission(&self, kind: InputProbeKind) -> Result<ProbeSubmission, InputProbeError> {
        let matcher = ProbeMatcher::new(
            crate::InputReplyKind::Csi,
            format!("__sytui_input_probe__{}:{}", kind.name(), self.state.attempts[kind.index()]),
        )?;
        let request = ProbeRequest {
            query_bytes: kind.enable_query().len(),
            deadline_ms: self.state.deadline_ms,
            max_retries: 0,
            image_query_bytes: 0,
        };
        let spec = ProbeSpec::new(kind.name(), request, matcher)?;
        Ok(ProbeSubmission::new(spec, kind.enable_query()))
    }

    fn can_start(&self, kind: InputProbeKind) -> bool {
        if self.prior_state(kind) != InputModePriorState::Disabled
            || self.restoration_pending_for(kind)
        {
            return false;
        }
        if !kind.is_mouse() {
            return true;
        }
        // A DEC control shared with another mouse mode (1000 by cell and pixel
        // reports, 1006 by cell and motion reports) may be held by an outer owner
        // even when that other mode was not selected; its reset would then
        // disable the owner's mode. Require known-reset evidence for every mode
        // that shares a control, selected or not.
        if InputProbeKind::ALL.iter().copied().any(|other| {
            other != kind
                && other.controls().iter().any(|control| kind.controls().contains(control))
                && self.prior_state(other) != InputModePriorState::Disabled
        }) {
            return false;
        }
        if self.state.selected.iter().copied().any(|other| {
            other.is_mouse() && self.prior_state(other) != InputModePriorState::Disabled
        }) {
            return false;
        }
        !self.state.selected.iter().copied().any(|other| other.is_mouse() && self.is_active(other))
    }

    fn restoration_pending_for(&self, kind: InputProbeKind) -> bool {
        self.state
            .restorations
            .iter()
            .chain(self.state.in_flight_restorations.iter())
            .any(|pending| pending.kind == kind || (kind.is_mouse() && pending.kind.is_mouse()))
    }

    fn apply_probe_event(&mut self, event: &ProbeEvent) {
        self.push_event(InputProbeEvent::Probe(event.clone()));
        let token = event_token(event);
        let Some(kind) = self.kind_for_token(token) else { return };
        match event {
            ProbeEvent::Completed { generation, .. }
                if generation == &self.state.generation
                    && self.state.active[kind.index()]
                        .as_ref()
                        .is_some_and(|active| active.write_acknowledged) =>
            {
                let changed =
                    self.state.active[kind.index()].as_ref().is_some_and(|active| active.changed);
                self.state.active[kind.index()] = None;
                self.mark_supported(kind);
                self.push_event(InputProbeEvent::Observed { kind });
                if changed {
                    self.release_kind_controls(kind);
                }
            }
            ProbeEvent::Completed { .. }
            | ProbeEvent::TimedOut { .. }
            | ProbeEvent::Cancelled { .. }
            | ProbeEvent::Closed { .. }
            | ProbeEvent::Rejected { .. }
            | ProbeEvent::StaleGeneration { .. } => self.fail_kind(kind),
            ProbeEvent::Duplicate { .. } | ProbeEvent::Late { .. } => {}
        }
    }

    fn fail_kind(&mut self, kind: InputProbeKind) {
        let changed = self.state.active[kind.index()].as_ref().is_some_and(|active| active.changed);
        self.state.active[kind.index()] = None;
        self.enqueue_pending(kind);
        if changed {
            self.release_kind_controls(kind);
        }
    }

    fn mark_supported(&mut self, kind: InputProbeKind) {
        self.mark_supported_with(
            kind,
            CapabilityEvidenceSource::LiveBehavior,
            CapabilityConfidence::Observed,
        );
    }

    pub(super) fn mark_supported_with(
        &mut self,
        kind: InputProbeKind,
        source: CapabilityEvidenceSource,
        confidence: CapabilityConfidence,
    ) {
        let record = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            source,
            confidence,
            self.state.generation.session(),
            0,
        );
        match kind {
            InputProbeKind::Focus => {
                #[expect(
                    clippy::let_underscore_must_use,
                    reason = "a rejected or redundant update leaves the owner state unchanged by contract"
                )]
                let _ = self.state.capabilities.set_focus(record);
            }
            InputProbeKind::BracketedPaste => {
                #[expect(
                    clippy::let_underscore_must_use,
                    reason = "a rejected or redundant update leaves the owner state unchanged by contract"
                )]
                let _ = self.state.capabilities.set_bracketed_paste(record);
            }
            InputProbeKind::MouseCell => {
                let mouse = self.state.capabilities.mouse;
                if let Ok(mouse) = mouse.with_evidence(crate::MouseProtocol::Cell, record) {
                    #[expect(
                        clippy::let_underscore_must_use,
                        reason = "a rejected or redundant update leaves the owner state unchanged by contract"
                    )]
                    let _ = self.state.capabilities.set_mouse(mouse);
                }
            }
            InputProbeKind::MouseMotion => {
                let mouse = self.state.capabilities.mouse;
                if let Ok(mouse) = mouse.with_motion_evidence(record) {
                    #[expect(
                        clippy::let_underscore_must_use,
                        reason = "a rejected or redundant update leaves the owner state unchanged by contract"
                    )]
                    let _ = self.state.capabilities.set_mouse(mouse);
                }
            }
            InputProbeKind::MousePixel => {
                let mouse = self.state.capabilities.mouse;
                if let Ok(mouse) = mouse.with_evidence(crate::MouseProtocol::Pixel, record) {
                    #[expect(
                        clippy::let_underscore_must_use,
                        reason = "a rejected or redundant update leaves the owner state unchanged by contract"
                    )]
                    let _ = self.state.capabilities.set_mouse(mouse);
                }
            }
        }
    }

    fn kind_for_token(&self, token: ProbeToken) -> Option<InputProbeKind> {
        self.state.selected.iter().copied().find(|kind| self.token(*kind) == Some(token))
    }

    fn acquire_kind_controls(&mut self, kind: InputProbeKind) {
        for control in kind.controls() {
            let index = control.index();
            self.state.control_refs[index] = self.state.control_refs[index].saturating_add(1);
        }
    }

    fn release_kind_controls(&mut self, kind: InputProbeKind) {
        let mut changed = false;
        for control in kind.controls() {
            let index = control.index();
            if self.state.control_refs[index] != 0 {
                self.state.control_refs[index] = 0;
                changed = true;
            }
        }
        if changed {
            let control = kind.controls().first().copied().unwrap_or(InputModeControl::Focus);
            self.queue_restoration(kind, control, kind.disable_query());
        }
    }

    fn release_all_controls(&mut self) {
        let active = self
            .state
            .selected
            .iter()
            .copied()
            .filter(|kind| {
                self.state.active[kind.index()].as_ref().is_some_and(|active| active.changed)
            })
            .collect::<Vec<_>>();
        for kind in active {
            self.release_kind_controls(kind);
        }
    }

    fn queue_restoration(&mut self, kind: InputProbeKind, control: InputModeControl, query: &[u8]) {
        if self
            .state
            .restorations
            .iter()
            .chain(self.state.in_flight_restorations.iter())
            .any(|queued| queued.control == control && queued.generation == self.state.generation)
            || self.state.restorations.len() >= MAX_RESTORATION_QUERIES
        {
            return;
        }
        let query = query.to_vec();
        self.state.restorations.push_back(PendingRestoration {
            generation: self.state.generation.clone(),
            kind,
            control,
            query: query.clone(),
        });
        self.push_event(InputProbeEvent::Restored { kind, query });
    }

    fn enqueue_pending(&mut self, kind: InputProbeKind) {
        if self.state.selected.contains(&kind) && !self.state.pending.contains(&kind) {
            self.state.pending.push_back(kind);
        }
    }

    fn push_event(&mut self, event: InputProbeEvent) {
        if self.state.events.len() < MAX_INPUT_PROBE_EVENTS {
            self.state.events.push_back(event);
        }
    }
}

impl ProbeEventSink for InputProbe {
    fn probe_started(&mut self, start: &ProbeStart) {
        let Some(kind) = self.state.selected.iter().copied().find(|kind| {
            start.name == kind.name()
                && start.query == kind.enable_query()
                && start.generation == self.state.generation
        }) else {
            return;
        };
        if self.state.active[kind.index()].is_some() || !self.can_start(kind) {
            return;
        }
        self.state.active[kind.index()] = Some(ActiveInputProbe {
            token: start.token,
            write_acknowledged: false,
            changed: false,
        });
        self.state.attempts[kind.index()] = self.state.attempts[kind.index()].saturating_add(1);
        if let Some(index) = self.state.pending.iter().position(|pending| *pending == kind) {
            let _ = self.state.pending.remove(index);
        }
    }

    fn probe_claim(&mut self, start: &ProbeStart) -> Option<ProbeObservationKind> {
        let kind = self.state.selected.iter().copied().find(|kind| {
            start.name == kind.name()
                && start.query == kind.enable_query()
                && start.generation == self.state.generation
                && self.prior_state(*kind) == InputModePriorState::Disabled
                && self.can_start(*kind)
        })?;
        Some(kind.observation_kind())
    }

    fn probe_input(&mut self, _record: &crate::TerminalInputEvent) {}

    fn probe_write_acknowledged(&mut self, token: ProbeToken, accepted_bytes: usize) {
        let _ = self.acknowledge_write(token, accepted_bytes);
    }

    fn probe_event(&mut self, event: &ProbeEvent) {
        self.apply_probe_event(event);
    }

    fn probe_generation_changed(&mut self, generation: &ProbeGeneration) {
        self.set_generation(generation);
    }
}

impl Default for InputProbe {
    fn default() -> Self {
        Self::with_generation_and_deadline(
            InputProbeKind::ALL,
            ProbeGeneration::default(),
            DEFAULT_INPUT_PROBE_DEADLINE_MS,
        )
    }
}
