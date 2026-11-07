//! Commit ordering around an unsettled cursor challenge.
//!
//! A route bind or resize re-arms the challenge under a new generation, and a
//! reply to a superseded challenge is dropped. A commit that would be refused
//! for want of cursor proof therefore waits until every queued re-arm and
//! cursor report has run, then until the last challenge settles or expires.

use std::collections::VecDeque;
use std::time::Duration;

use super::super::coordinator::cursor_admission_waits_for_proof;
use super::super::types::PendingWork;
use crate::terminal::NativeTerminal;
use sytui_terminal::{InputEvent, InputReplyKind};

pub(super) const CURSOR_WAIT_SLICE: Duration = Duration::from_millis(10);

pub(super) enum CursorGate {
    /// Run the front of the queue.
    Run,
    /// Run the queued work at this index ahead of the gated commit.
    Prefer(usize),
    /// Nothing can advance the challenge; wait for a reply or its deadline.
    Wait,
}

/// Decide whether the commit at the front of `work` must yield to work that
/// advances the cursor challenge (route bind, resize, cursor report).
pub(super) fn gate_commit_on_cursor_proof(
    work: &VecDeque<PendingWork>,
    terminal: &NativeTerminal,
    wait_for_graphics: bool,
) -> CursorGate {
    let Some(PendingWork::Commit(pending)) = work.front() else { return CursorGate::Run };
    if !wait_for_graphics
        && (!terminal.cursor_probe_in_flight()
            || !cursor_admission_waits_for_proof(terminal, &pending.context))
    {
        return CursorGate::Run;
    }
    work.iter()
        .position(|queued| match queued {
            PendingWork::Resize { .. } | PendingWork::HostRouteBinding { .. } => true,
            PendingWork::Input(input) => matches!(
                &input.record.event,
                InputEvent::Reply { kind, command, .. }
                    if wait_for_graphics || (*kind == InputReplyKind::Csi && command == "R")
            ),
            PendingWork::Commit(_) | PendingWork::TerminalControl { .. } => false,
        })
        .map_or(CursorGate::Wait, CursorGate::Prefer)
}
