//! Commit ordering around an unsettled cursor challenge.
//!
//! A route bind or a resize to another size re-arms the challenge under a new
//! generation, and a reply to a superseded challenge is dropped. A commit that
//! would be refused for want of cursor proof therefore waits until every queued
//! re-arm and cursor report has run, then until the last challenge settles or
//! expires. A resize to the size the probes were armed with re-arms nothing,
//! so the replies already on their way still count.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use super::super::coordinator::cursor_admission_waits_for_proof;
use super::super::types::PendingWork;
use crate::terminal::NativeTerminal;
use sytui_terminal::{InputEvent, InputReplyKind, Key, TerminalSignal};

pub(super) const CURSOR_WAIT_SLICE: Duration = Duration::from_millis(10);

/// Longest the first layout waits for the startup probes to settle on a local terminal.
const FIRST_COMMIT_GRAPHICS_HOLD: Duration = Duration::from_millis(100);

/// Whether the first commit still waits for startup graphics proof. The hold is
/// anchored at the first query and, once `now` passes it, stays released. A remote
/// route never holds: the first frame paints on cells and graphics follow the proof.
pub(super) fn first_commit_waits_for_graphics(
    terminal: &NativeTerminal,
    deadline: &mut Option<Instant>,
    now: Instant,
) -> bool {
    terminal.graphics_hold_allowed()
        && terminal.graphics_probe_in_flight()
        && now < *deadline.get_or_insert_with(|| now + FIRST_COMMIT_GRAPHICS_HOLD)
}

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
    // Shutdown must not wait for a terminal that never answers startup probes.
    // Release the commit in order so its input admission can settle normally.
    if work.iter().any(|queued| match queued {
        PendingWork::Input(input) => match &input.record.event {
            InputEvent::Signal(TerminalSignal::Interrupt | TerminalSignal::Terminate) => true,
            InputEvent::Key(key) => {
                key.key == Key::Control('c')
                    || (key.key == Key::Character('c')
                        && key.modifiers.bits() & sytui_protocol::Modifiers::CONTROL != 0)
            }
            _ => false,
        },
        _ => false,
    }) {
        return CursorGate::Run;
    }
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::types::{CommitContext, PendingCommit, PendingInput, ViewportSnapshot};
    use sytui_protocol::{
        CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch, NodeGeneration, NodeId,
        SessionId, TransactionId,
    };
    use sytui_terminal::{ProbeGeneration, TerminalInputEvent};

    fn commit() -> PendingWork {
        let root = HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(1).expect("node"),
            NodeGeneration::new(1).expect("generation"),
        );
        PendingWork::Commit(PendingCommit {
            batch: MutationBatch::new(
                CURRENT_PROTOCOL_REVISION,
                vec![
                    Mutation::CreateRoot { handle: root },
                    Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
                ],
            )
            .expect("batch"),
            context: CommitContext::default(),
            viewport: ViewportSnapshot { columns: 80, rows: 24 },
            transaction: 1,
            recovery_for: None,
            resident_bytes: 0,
            rich_resident_bytes: 0,
        })
    }

    fn input(event: InputEvent) -> PendingWork {
        PendingWork::Input(PendingInput {
            protocol_event: None,
            record: TerminalInputEvent {
                session_generation: 1,
                route_generation: "direct".to_owned(),
                event,
            },
            arrived_at_ms: None,
            input_offset: None,
            sequence: 0,
            target: None,
            hit_test: None,
            admission_id: 0,
            transaction: 0,
            context: std::sync::Arc::new(CommitContext::default()),
            context_bytes: 0,
            resident_bytes: 0,
        })
    }

    fn reply(kind: InputReplyKind, command: &str) -> PendingWork {
        input(InputEvent::Reply { kind, command: command.to_owned(), payload: String::new() })
    }

    #[expect(
        clippy::disallowed_methods,
        reason = "The deadline test anchors to a real monotonic instant."
    )]
    #[test]
    fn first_commit_hold_releases_at_its_deadline_and_stays_released() {
        let terminal = NativeTerminal::new_probing_for_test();
        assert!(terminal.graphics_probe_in_flight());
        let start = Instant::now();
        let mut deadline = None;
        assert!(first_commit_waits_for_graphics(&terminal, &mut deadline, start));
        assert_eq!(deadline, Some(start + FIRST_COMMIT_GRAPHICS_HOLD));
        let before =
            start + FIRST_COMMIT_GRAPHICS_HOLD.checked_sub(Duration::from_millis(1)).unwrap();
        assert!(first_commit_waits_for_graphics(&terminal, &mut deadline, before));
        let at = start + FIRST_COMMIT_GRAPHICS_HOLD;
        assert!(!first_commit_waits_for_graphics(&terminal, &mut deadline, at));
        // The anchor never moves, so a probe that re-arms later cannot re-hold the layout.
        assert!(!first_commit_waits_for_graphics(&terminal, &mut deadline, at + CURSOR_WAIT_SLICE));
        assert_eq!(deadline, Some(start + FIRST_COMMIT_GRAPHICS_HOLD));
    }

    #[expect(
        clippy::disallowed_methods,
        reason = "The deadline test anchors to a real monotonic instant."
    )]
    #[test]
    fn first_commit_hold_releases_when_probes_settle_and_never_holds_without_probes() {
        let mut probing = NativeTerminal::new_probing_for_test();
        let now = Instant::now();
        assert!(first_commit_waits_for_graphics(&probing, &mut None, now));
        probing.disable_graphics_probes();
        assert!(!first_commit_waits_for_graphics(&probing, &mut None, now));

        let injected = NativeTerminal::new_injected(80, 24, 1_024).expect("terminal");
        assert!(!first_commit_waits_for_graphics(&injected, &mut None, now));
    }

    #[test]
    fn held_commit_runs_the_work_that_advances_probes_and_otherwise_waits() {
        let terminal = NativeTerminal::new_probing_for_test();
        let generation = ProbeGeneration::new(1, "direct").expect("generation");
        let bind = || PendingWork::HostRouteBinding {
            witness: None,
            generation: generation.clone(),
            resident_bytes: 0,
        };

        let mut work = VecDeque::from([commit()]);
        assert!(matches!(gate_commit_on_cursor_proof(&work, &terminal, true), CursorGate::Wait));

        work.push_back(input(InputEvent::Text("x".to_owned())));
        assert!(matches!(gate_commit_on_cursor_proof(&work, &terminal, true), CursorGate::Wait));

        work.push_back(reply(InputReplyKind::Apc, "Gi=31"));
        assert!(matches!(
            gate_commit_on_cursor_proof(&work, &terminal, true),
            CursorGate::Prefer(2)
        ));
        // Without the graphics hold only a cursor report may overtake the commit.
        assert!(matches!(gate_commit_on_cursor_proof(&work, &terminal, false), CursorGate::Run));

        work.push_back(bind());
        assert!(matches!(
            gate_commit_on_cursor_proof(&work, &terminal, true),
            CursorGate::Prefer(2)
        ));
        work.remove(2);
        assert!(matches!(
            gate_commit_on_cursor_proof(&work, &terminal, true),
            CursorGate::Prefer(2)
        ));
    }

    #[test]
    fn shutdown_releases_the_held_commit_without_reordering_input() {
        let terminal = NativeTerminal::new_probing_for_test();
        for signal in [TerminalSignal::Interrupt, TerminalSignal::Terminate] {
            let work = VecDeque::from([commit(), input(InputEvent::Signal(signal))]);
            assert!(matches!(gate_commit_on_cursor_proof(&work, &terminal, true), CursorGate::Run));
        }
    }
}
