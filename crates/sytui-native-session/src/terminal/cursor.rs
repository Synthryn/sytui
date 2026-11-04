//! Physical cursor-addressing proof, independent of Kitty graphics.
//!
//! A direct or SSH terminal route that answers the generation-scoped
//! `CSI 6n` / `CUP` challenge may receive positioned incremental output. The
//! proof belongs to the route generation that earned it: a route rebind
//! discards it, a resize re-attests it, and a re-attestation that times out
//! revokes it.

use sytui_terminal::{CursorPositionProbe, ProbeEvent, ProbeGeneration};

use super::{NativeTerminal, NativeTerminalBackend};
use crate::{BindingError, BindingResult};

impl NativeTerminal {
    fn cursor_probe_route_allowed(&self) -> bool {
        matches!(self.backend, NativeTerminalBackend::Physical { .. })
            && self.vt_controls_allowed
            && self.graphics_route.allows_graphics_probe()
    }

    /// Replace the probe for `generation`. A proof earned on this route
    /// survives until the new probe settles; a route that no longer permits
    /// probing loses it.
    pub(super) fn arm_cursor_probe(&mut self, generation: &ProbeGeneration) {
        if !self.cursor_probe_route_allowed() {
            self.clear_cursor_probe();
            return;
        }
        self.cursor_probe =
            CursorPositionProbe::with_generation(self.session_size(), generation.clone()).ok();
        if self.cursor_probe.is_none() {
            self.cursor_proof = None;
        }
    }

    pub(super) fn clear_cursor_probe(&mut self) {
        self.cursor_probe = None;
        self.cursor_proof = None;
    }

    /// Admit and write the pending probe query. Returns whether a cursor probe
    /// is still in flight, in which case later probes wait their turn.
    pub(super) fn start_cursor_probe(&mut self, at_ms: u64) -> BindingResult<bool> {
        let Some(probe) = self.cursor_probe.as_ref() else { return Ok(false) };
        if probe.is_active() {
            return Ok(true);
        }
        if !probe.is_pending() {
            return Ok(false);
        }
        let Ok(submission) = probe.submission() else {
            self.clear_cursor_probe();
            return Ok(false);
        };
        // A refused admission only forgoes the cursor proof.
        let Ok(start) = self.start_probe_submission(submission, at_ms) else {
            self.cursor_probe = None;
            self.cursor_proof = None;
            return Ok(false);
        };
        if let Some(probe) = self.cursor_probe.as_mut() {
            probe.track_start(&start);
        }
        self.write_probe_query(&start)?;
        Ok(true)
    }

    pub(super) fn apply_cursor_probe_event(&mut self, event: &ProbeEvent) {
        let Some(probe) = self.cursor_probe.as_mut() else { return };
        if !probe.apply_event(event) {
            return;
        }
        if probe.is_proven() {
            self.cursor_proof = Some(probe.generation().clone());
        } else if matches!(event, ProbeEvent::TimedOut { .. } | ProbeEvent::Completed { .. }) {
            self.cursor_proof = None;
        }
    }

    /// Whether a cursor challenge is written and still awaiting its reply.
    pub(crate) fn cursor_probe_in_flight(&self) -> bool {
        self.cursor_probe.as_ref().is_some_and(CursorPositionProbe::is_active)
    }

    /// Expire probe deadlines without an input record, so an unanswered
    /// challenge settles as unproven.
    pub(crate) fn poll_probe_deadlines(&mut self) -> BindingResult<()> {
        let at_ms = self.runtime_kitty_clock.now_ms();
        let NativeTerminalBackend::Physical { session, .. } = &mut self.backend else {
            return Ok(());
        };
        let events = session.poll_async_probes(Vec::new(), at_ms).map_err(|error| {
            BindingError::invalid_state(format!("native graphics probe polling failed: {error}"))
        })?;
        for event in &events {
            self.apply_probe_event(event);
        }
        self.update_trusted_graphics();
        self.start_next_graphics_probe()
    }

    fn has_current_cursor_proof(&self) -> bool {
        self.cursor_proof
            .as_ref()
            .is_some_and(|proof| proof.route() == self.probe_generation().route())
    }

    /// Whether this physical route has current proof of absolute cursor
    /// addressing, from the cursor challenge or from Kitty graphics evidence.
    pub(crate) fn has_current_physical_cursor_proof(&self) -> bool {
        matches!(self.backend, NativeTerminalBackend::Physical { .. })
            && self.vt_controls_allowed
            && (self.has_current_cursor_proof() || self.trusted_graphics_evidence().is_some())
    }
}
