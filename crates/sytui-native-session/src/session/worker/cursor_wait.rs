//! Commit ordering around an unsettled cursor challenge.
//!
//! A route bind or a resize to another size re-arms the challenge under a new
//! generation, and a reply to a superseded challenge is dropped. A commit that
//! would be refused for want of cursor proof therefore waits until every queued
//! re-arm and cursor report has run, then until the last challenge settles or
//! expires. A resize to the size the probes were armed with re-arms nothing,
//! so the replies already on their way still count.
//!
//! Suspend and resume block the caller that delivers those replies, so neither
//! waits behind a held commit: suspend releases it in order (a released terminal
//! takes no frame), and resume overtakes it to take the terminal back first.

use std::collections::VecDeque;
use std::time::Duration;

use super::super::coordinator::cursor_admission_waits_for_proof;
use super::super::types::{NativeTerminalControl, PendingWork};
use crate::terminal::NativeTerminal;
use sytui_terminal::{InputEvent, InputReplyKind, Key, TerminalSignal};

pub(super) const CURSOR_WAIT_SLICE: Duration = Duration::from_millis(10);

pub(super) enum CursorGate {
    Run,
    /// Run the queued work at this index ahead of the gated commit.
    Prefer(usize),
    Wait,
}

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
        PendingWork::TerminalControl {
            command: NativeTerminalControl::Suspend { suspended: true, .. },
            ..
        } => true,
        _ => false,
    }) {
        return CursorGate::Run;
    }
    if let Some(resume) = work.iter().position(|queued| {
        matches!(
            queued,
            PendingWork::TerminalControl {
                command: NativeTerminalControl::Suspend { suspended: false, .. },
                ..
            }
        )
    }) {
        return CursorGate::Prefer(resume);
    }
    // The host reads no further input while anything it has read waits for its turn, so behind a
    // key or a report no further graphics answer arrives: the first frame waits only for what is
    // already queued to advance the probes. Without this, what is typed at the start holds the
    // last answer until its deadline, and the screen stays on cells.
    let advances = |queued: &PendingWork| match queued {
        PendingWork::Resize { .. } | PendingWork::HostRouteBinding { .. } => true,
        PendingWork::Input(input) => matches!(input.record.event, InputEvent::Reply { .. }),
        PendingWork::Commit(_) | PendingWork::TerminalControl { .. } => false,
    };
    let wait_for_graphics = wait_for_graphics
        && (work.iter().any(advances)
            || !work.iter().any(|queued| matches!(queued, PendingWork::Input(_))));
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
pub(super) mod tests {
    use super::*;
    use crate::session::types::{CommitContext, PendingCommit, PendingInput, ViewportSnapshot};
    use sytui_protocol::{
        CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch, NodeGeneration, NodeId,
        SessionId, TransactionId,
    };
    use sytui_terminal::{ProbeGeneration, TerminalInputEvent};

    pub(in super::super) fn commit() -> PendingWork {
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

    pub(in super::super) fn input(event: InputEvent) -> PendingWork {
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
            off_view: false,
            handed_on: false,
            admission_id: 0,
            transaction: 0,
            context: std::sync::Arc::new(CommitContext::default()),
            context_bytes: 0,
            resident_bytes: 0,
        })
    }

    pub(in super::super) fn reply(kind: InputReplyKind, command: &str) -> PendingWork {
        input(InputEvent::Reply { kind, command: command.to_owned(), payload: String::new() })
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

        // Typed while the terminal is still answering: the host reads no more until it is
        // painted, so the held answers cannot arrive and the frame must not wait for them.
        work.push_back(input(InputEvent::Text("x".to_owned())));
        assert!(matches!(gate_commit_on_cursor_proof(&work, &terminal, true), CursorGate::Run));

        // An answer already queued behind it still runs first.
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
    fn suspend_and_resume_never_wait_for_a_reply_their_blocked_caller_would_deliver() {
        let terminal = NativeTerminal::new_probing_for_test();
        let control = |suspended| PendingWork::TerminalControl {
            command: NativeTerminalControl::Suspend {
                generation: ProbeGeneration::new(1, "direct").expect("generation"),
                suspended,
            },
            completion: std::sync::mpsc::sync_channel(1).0,
            resident_bytes: 0,
        };
        let suspend = VecDeque::from([commit(), control(true)]);
        assert!(matches!(gate_commit_on_cursor_proof(&suspend, &terminal, true), CursorGate::Run));
        let resume = VecDeque::from([commit(), control(false)]);
        assert!(matches!(
            gate_commit_on_cursor_proof(&resume, &terminal, true),
            CursorGate::Prefer(1)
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
