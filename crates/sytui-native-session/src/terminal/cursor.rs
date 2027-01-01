//! Physical cursor-addressing proof, independent of Kitty graphics.
//!
//! A direct or SSH terminal route that answers the generation-scoped
//! `CSI 6n` / `CUP` challenge may receive positioned incremental output. The
//! proof belongs to the route generation that earned it: a route rebind
//! discards it and a resize keeps it.

use std::time::Duration;

use sytui_terminal::{
    CursorPositionProbe, InputEvent, InputReplyKind, ProbeEvent, ProbeGeneration,
    TerminalInputEvent,
};

use super::{NativeTerminal, NativeTerminalBackend};
use crate::{BindingError, BindingResult};

impl NativeTerminal {
    fn cursor_probe_route_allowed(&self) -> bool {
        self.runs_probe_chain()
            && self.vt_controls_allowed
            && (self.graphics_route.allows_graphics_probe()
                || self.graphics_route == super::NativeGraphicsRoute::CellOverride)
    }

    /// Probe the route under `generation` unless it already holds proof.
    ///
    /// Proof is bound to the route generation, not the session generation, so a
    /// resize keeps it (cursor addressing does not change with the viewport) and
    /// only a terminal that has not proved itself is asked again. A route that no
    /// longer permits probing loses its proof.
    pub(super) fn arm_cursor_probe(&mut self, generation: &ProbeGeneration) {
        if !self.cursor_probe_route_allowed() {
            self.clear_cursor_probe();
            return;
        }
        if self.has_current_cursor_proof() {
            return;
        }
        self.cursor_probe =
            CursorPositionProbe::with_generation(self.session_size(), generation.clone()).ok();
    }

    pub(super) fn clear_cursor_probe(&mut self) {
        self.cursor_probe = None;
        if self.cursor_proof.take().is_some() {
            self.positioned_output_committed = None;
        }
        self.probe_due_ms = None;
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
        // One question is out at a time, and a refused one is not asked again.
        if self.sync_probe.as_ref().is_some_and(sytui_terminal::SynchronizedOutputProbe::is_active)
        {
            return Ok(true);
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
        self.write_probe_query_with_da1(&start)?;
        Ok(true)
    }

    /// Whether `record` is what the cursor probe waits for. The footer asks for the cursor as well.
    pub(super) fn answers_cursor_probe(&self, record: &TerminalInputEvent) -> bool {
        let InputEvent::Reply { kind: InputReplyKind::Csi, command, payload } = &record.event
        else {
            return false;
        };
        command == "R"
            && self
                .cursor_probe
                .as_ref()
                .is_some_and(|probe| probe.is_active() && probe.challenge().accepts(payload))
    }

    pub(super) fn apply_cursor_probe_event(&mut self, event: &ProbeEvent) {
        let Some(probe) = self.cursor_probe.as_mut() else { return };
        if !probe.apply_event(event) {
            return;
        }
        if probe.is_proven() {
            self.cursor_proof = Some(probe.generation().clone());
        }
    }

    /// Time until the in-flight startup probe (cursor, geometry or Kitty) expires.
    /// Terminal input is the only other wake-up, and a terminal that never answers
    /// sends none, so the worker waits on this deadline to let the probe chain move on.
    pub(crate) fn next_probe_deadline(&self) -> Option<Duration> {
        let due = self.probe_due_ms?;
        let due = due.max(self.reply_grace_until_ms);
        Some(Duration::from_millis(due.saturating_sub(self.runtime_kitty_clock.now_ms())))
    }

    /// Whether the overdue probe's answer may already have arrived and not been read, because the
    /// host was too busy to read it. It is matched before the deadline is judged.
    fn probe_answer_may_wait(&mut self) -> bool {
        let now = self.runtime_kitty_clock.now_ms();
        self.probe_due_ms.is_some_and(|due| now >= due) && self.reply_may_be_unread()
    }

    /// Whether the terminal was asked for its cursor position and gave no usable answer.
    pub(crate) fn cursor_probe_unanswered(&self) -> bool {
        self.cursor_probe
            .as_ref()
            .is_some_and(|probe| !probe.is_active() && !probe.is_pending() && !probe.is_proven())
    }

    /// Expire an overdue startup probe so the next probe can start.
    pub(crate) fn poll_overdue_probe_deadline(&mut self) {
        let overdue = self.probe_due_ms.is_some_and(|due| self.runtime_kitty_clock.now_ms() >= due);
        if !overdue || self.probe_answer_may_wait() {
            return;
        }
        // The next admitted probe re-arms the deadline; never leave an expired one behind.
        self.probe_due_ms = None;
        if let Err(error) = self.poll_probe_deadlines() {
            self.disable_graphics_probes_after(&error);
        }
    }

    /// Expire probe deadlines without an input record.
    pub(crate) fn poll_probe_deadlines(&mut self) -> BindingResult<()> {
        if self.probe_answer_may_wait() {
            return Ok(());
        }
        let at_ms = self.probe_now_ms();
        let events = match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => {
                session.poll_async_probes(Vec::new(), at_ms)
            }
            #[cfg(test)]
            NativeTerminalBackend::Injected { session, .. } if self.test_probe_session => {
                session.poll_async_probes(Vec::new(), at_ms)
            }
            NativeTerminalBackend::Injected { .. } => return Ok(()),
        }
        .map_err(|error| {
            BindingError::invalid_state(format!("native graphics probe polling failed: {error}"))
        })?;
        for event in &events {
            self.apply_probe_event(event);
        }
        self.update_trusted_graphics();
        self.start_next_graphics_probe()
    }

    /// Whether a cursor challenge is unsettled: awaiting its reply, or armed
    /// (route rebind, resize) and about to be written.
    pub(crate) fn cursor_probe_in_flight(&self) -> bool {
        self.cursor_probe.as_ref().is_some_and(|probe| probe.is_active() || probe.is_pending())
    }

    pub(super) fn has_current_cursor_proof(&self) -> bool {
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
