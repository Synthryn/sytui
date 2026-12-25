//! Synchronized-output proof for a physical route.
//!
//! A terminal that answers the DEC mode 2026 query applies a frame, its image
//! commands and its cells, as one update instead of drawing after any part of
//! it. The marks do not depend on pictures: every route that carries the query
//! to a terminal is asked, also one that stays on cells. The answer, yes or no,
//! belongs to the route generation that earned it: a resize keeps it and a
//! route rebind asks again.

use sytui_terminal::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    ProbeEvent, ProbeGeneration, ProbeSubmission, SYNCHRONIZED_OUTPUT_PROBE_NAME,
    SynchronizedOutputCapability, SynchronizedOutputProbe,
};

use super::{NativeGraphicsRoute, NativeTerminal, NativeTerminalBackend};
use crate::BindingResult;

impl NativeTerminal {
    /// Ask the route under `generation` unless it already answered. Mosh drops the query.
    pub(super) fn arm_sync_probe(&mut self, generation: &ProbeGeneration) {
        let allowed = self.runs_probe_chain()
            && self.vt_controls_allowed
            && self.graphics_route != NativeGraphicsRoute::Mosh;
        if !allowed {
            self.clear_sync_probe();
            return;
        }
        if self.current_sync_answer().is_some() {
            return;
        }
        self.sync_probe = Some(SynchronizedOutputProbe::with_generation(generation.clone()));
    }

    pub(super) fn clear_sync_probe(&mut self) {
        self.sync_probe = None;
        self.sync_late = None;
        self.sync_answer = None;
    }

    /// Forget the questions, not the answer: the terminal's replies to them are gone.
    pub(super) fn drop_open_sync_probe(&mut self) {
        self.sync_probe = None;
        self.sync_late = None;
    }

    /// A DA1 answer came first: the terminal does not know the question. A late yes still counts.
    pub(super) fn note_sync_unanswered(&mut self, event: &ProbeEvent) {
        if let ProbeEvent::Cancelled { name, generation, .. } = event
            && name == SYNCHRONIZED_OUTPUT_PROBE_NAME
        {
            self.sync_answer = Some((generation.clone(), false));
        }
    }

    /// Admit and write the pending query. Returns whether it is in flight, in
    /// which case later probes wait their turn.
    pub(super) fn start_sync_probe(&mut self, at_ms: u64) -> BindingResult<bool> {
        let Some(probe) = self.sync_probe.as_ref() else { return Ok(false) };
        if probe.is_active() {
            return Ok(true);
        }
        // A refused admission only forgoes synchronized output.
        let started = SynchronizedOutputProbe::specification()
            .ok()
            .map(|spec| ProbeSubmission::new(spec, SynchronizedOutputProbe::query()))
            .and_then(|submission| self.start_probe_submission(submission, at_ms).ok());
        let Some(start) = started else {
            self.sync_probe = None;
            return Ok(false);
        };
        if let Some(probe) = self.sync_probe.as_mut() {
            probe.track_start(&start);
        }
        // A terminal without the mode stays silent; the trailing DA1 settles the wait.
        self.write_probe_query_with_da1(&start)?;
        Ok(true)
    }

    pub(super) fn apply_sync_probe_event(&mut self, event: &ProbeEvent) {
        if let Some(probe) = self.sync_late.as_mut()
            && probe.apply_event(event.clone())
        {
            if let Some(probe) = self.sync_late.take() {
                self.note_sync_answer(&probe);
            }
            return;
        }
        let Some(probe) = self.sync_probe.as_mut() else { return };
        if !probe.apply_event(event.clone()) || probe.is_active() {
            return;
        }
        let Some(probe) = self.sync_probe.take() else { return };
        // A reply that misses the deadline can still arrive; keep listening for it.
        if probe.awaits_late_reply() {
            self.sync_late = Some(probe);
        } else {
            self.note_sync_answer(&probe);
        }
    }

    fn note_sync_answer(&mut self, probe: &SynchronizedOutputProbe) {
        let generation = probe.generation().clone();
        // Only a reply is an answer: a question a resize cancelled says nothing.
        match probe.evidence().state {
            CapabilityEvidence::Supported => self.prove_synchronized_output(generation),
            CapabilityEvidence::Unsupported => self.sync_answer = Some((generation, false)),
            CapabilityEvidence::Unknown => {}
        }
    }

    pub(super) fn prove_synchronized_output(&mut self, generation: ProbeGeneration) {
        self.sync_answer = Some((generation, true));
        match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => {
                session.confirm_synchronized_output();
            }
            NativeTerminalBackend::Injected { session, .. } => {
                session.confirm_synchronized_output();
            }
        }
    }

    /// Whether the terminal on this route has mode 2026, once it has said.
    fn current_sync_answer(&self) -> Option<bool> {
        let (generation, supported) = self.sync_answer.as_ref()?;
        (generation.route() == self.probe_generation().route()).then_some(*supported)
    }

    /// The evidence a graphics frame needs to be written as one update, when
    /// this route has answered the query.
    pub(crate) fn synchronized_output_capability(&self) -> Option<SynchronizedOutputCapability> {
        if self.current_sync_answer() != Some(true) {
            return None;
        }
        let record = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Observed,
            self.probe_generation().session(),
            0,
        );
        Some(SynchronizedOutputCapability {
            probe_evidence: record,
            route_evidence: record,
            effective_evidence: record,
        })
    }
}
