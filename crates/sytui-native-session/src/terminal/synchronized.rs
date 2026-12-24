//! Synchronized-output proof for a physical route.
//!
//! A terminal that answers the DEC mode 2026 query applies a frame, its image
//! commands and its cells, as one update instead of drawing after any part of
//! it. The proof belongs to the route generation that earned it, like the
//! cursor proof: a resize keeps it and a route rebind discards it.

use sytui_terminal::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    ProbeEvent, ProbeGeneration, ProbeSubmission, SynchronizedOutputCapability,
    SynchronizedOutputProbe,
};

use super::{NativeTerminal, NativeTerminalBackend};
use crate::BindingResult;

impl NativeTerminal {
    /// Ask the route under `generation` unless it already holds proof.
    pub(super) fn arm_sync_probe(&mut self, generation: &ProbeGeneration) {
        let allowed = self.runs_probe_chain()
            && self.vt_controls_allowed
            && self.graphics_route.allows_graphics_probe();
        if !allowed {
            self.clear_sync_probe();
            return;
        }
        if self.has_current_sync_proof() {
            return;
        }
        self.sync_probe = Some(SynchronizedOutputProbe::with_generation(generation.clone()));
    }

    pub(super) fn clear_sync_probe(&mut self) {
        self.sync_probe = None;
        self.sync_late = None;
        self.sync_proof = None;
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
            let probe = self.sync_late.take();
            if let Some(probe) = probe.filter(|probe| probe.evidence().enables()) {
                self.prove_synchronized_output(probe.generation().clone());
            }
            return;
        }
        let Some(probe) = self.sync_probe.as_mut() else { return };
        if !probe.apply_event(event.clone()) || probe.is_active() {
            return;
        }
        let supported = probe.evidence().enables();
        let generation = probe.generation().clone();
        // A reply that misses the deadline can still arrive; keep listening for it.
        let late = probe.awaits_late_reply();
        let probe = self.sync_probe.take();
        if supported {
            self.prove_synchronized_output(generation);
        } else if late {
            self.sync_late = probe;
        }
    }

    pub(super) fn prove_synchronized_output(&mut self, generation: ProbeGeneration) {
        self.sync_proof = Some(generation);
        match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => {
                session.confirm_synchronized_output();
            }
            NativeTerminalBackend::Injected { session, .. } => {
                session.confirm_synchronized_output();
            }
        }
    }

    fn has_current_sync_proof(&self) -> bool {
        self.sync_proof
            .as_ref()
            .is_some_and(|proof| proof.route() == self.probe_generation().route())
    }

    /// The evidence a graphics frame needs to be written as one update, when
    /// this route has answered the query.
    pub(crate) fn synchronized_output_capability(&self) -> Option<SynchronizedOutputCapability> {
        if !self.has_current_sync_proof() {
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
