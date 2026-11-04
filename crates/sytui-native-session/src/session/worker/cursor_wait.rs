//! Bounded wait for an in-flight cursor challenge before a commit that would
//! otherwise be refused for want of cursor proof.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use super::super::coordinator::cursor_admission_waits_for_proof;
use super::super::types::{CommitContext, PendingWork, SessionState};
use crate::terminal::NativeTerminal;
use sytui_terminal::{InputEvent, InputReplyKind, TerminalInputEvent};

const CURSOR_WAIT_SLICE: Duration = Duration::from_millis(10);

/// Let an in-flight cursor challenge settle before `context` is committed.
///
/// The reply is already queued behind this commit when the host reads stdin
/// after writing the first frame, so the wait peeks at queued cursor reports
/// without consuming them; the ordinary input pass still observes them. The
/// wait ends when the probe settles, its coordinator deadline passes, the
/// session is disposed, or the commit is cancelled.
pub(super) fn settle_pending_cursor_probe(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    terminal: &mut NativeTerminal,
    context: &CommitContext,
    cancel: &AtomicBool,
) {
    let mut observed: Vec<u64> = Vec::new();
    while terminal.cursor_probe_in_flight()
        && cursor_admission_waits_for_proof(terminal, context)
        && !cancel.load(Ordering::Acquire)
    {
        let queued: Vec<(u64, TerminalInputEvent)> = {
            let Ok(guard) = state.lock() else { return };
            if guard.disposed {
                return;
            }
            guard
                .work
                .iter()
                .filter_map(|work| match work {
                    PendingWork::Input(pending)
                        if is_cursor_report(&pending.record)
                            && !observed.contains(&pending.sequence) =>
                    {
                        Some((pending.sequence, pending.record.clone()))
                    }
                    _ => None,
                })
                .collect()
        };
        for (sequence, record) in &queued {
            observed.push(*sequence);
            if terminal.observe_probe_record(record).is_err() {
                terminal.disable_graphics_probes();
                return;
            }
        }
        if terminal.poll_probe_deadlines().is_err() {
            terminal.disable_graphics_probes();
            return;
        }
        if terminal.cursor_probe_in_flight() {
            let Ok(guard) = state.lock() else { return };
            let _ = signal.wait_timeout(guard, CURSOR_WAIT_SLICE);
        }
    }
}

fn is_cursor_report(record: &TerminalInputEvent) -> bool {
    matches!(
        &record.event,
        InputEvent::Reply { kind: InputReplyKind::Csi, command, .. } if command == "R"
    )
}
