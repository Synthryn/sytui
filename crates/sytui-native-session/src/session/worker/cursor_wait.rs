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
use sytui_terminal::{InputEvent, InputReplyKind, Key, TerminalSignal};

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
    if !terminal.cursor_probe_in_flight()
        || !cursor_admission_waits_for_proof(terminal, &pending.context)
    {
        return CursorGate::Run;
    }
    work.iter()
        .position(|queued| match queued {
            PendingWork::Resize { .. } | PendingWork::HostRouteBinding { .. } => true,
            PendingWork::Input(input) => matches!(
                &input.record.event,
                InputEvent::Reply { kind, command, .. }
                    if *kind == InputReplyKind::Csi && command == "R"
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
    use sytui_terminal::TerminalInputEvent;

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

    #[test]
    fn first_commit_runs_while_the_startup_probes_are_in_flight() {
        let terminal = NativeTerminal::new_probing_for_test();
        assert!(terminal.cursor_probe_in_flight());
        let work = VecDeque::from([commit()]);
        assert!(matches!(gate_commit_on_cursor_proof(&work, &terminal), CursorGate::Run));
    }

    #[test]
    fn shutdown_releases_the_commit_without_reordering_input() {
        let terminal = NativeTerminal::new_probing_for_test();
        for signal in [TerminalSignal::Interrupt, TerminalSignal::Terminate] {
            let work = VecDeque::from([commit(), input(InputEvent::Signal(signal))]);
            assert!(matches!(gate_commit_on_cursor_proof(&work, &terminal), CursorGate::Run));
        }
    }
}
