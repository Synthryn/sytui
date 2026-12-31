//! Order of the footer's writes around the answers tmux owes about the last one.
//!
//! Nothing is drawn on the footer before they are in. A frame waits a moment and then runs without
//! being written. Prints and changes of the height wait until the answers come or are given up; the
//! frames behind them run meanwhile, as the host reads no further input, and so no answer, while a
//! key waits for its frame.

use std::collections::VecDeque;

use sytui_terminal::{InputEvent, InputReplyKind};

use super::super::types::{NativeTerminalControl, PendingWork};
use super::cursor_wait::CursorGate;
use crate::terminal::NativeTerminal;

pub(super) fn gate_on_footer_size(
    work: &VecDeque<PendingWork>,
    terminal: &NativeTerminal,
) -> CursorGate {
    let held = match work.front() {
        Some(PendingWork::Commit(_)) => terminal.footer_holds_frame(),
        Some(PendingWork::TerminalControl {
            command: NativeTerminalControl::SplitFooter { .. },
            ..
        }) => terminal.footer_holds_operation(),
        _ => false,
    };
    if !held {
        return CursorGate::Run;
    }
    let frames_wait = terminal.footer_holds_frame();
    for (index, queued) in work.iter().enumerate() {
        match queued {
            PendingWork::Resize { .. } => return CursorGate::Prefer(index),
            PendingWork::Input(input) if is_size_answer(&input.record.event) => {
                return CursorGate::Prefer(index);
            }
            PendingWork::Commit(_) if !frames_wait => return CursorGate::Prefer(index),
            // Everything before it has its turn first, and a lent terminal answers nothing.
            PendingWork::TerminalControl {
                command: NativeTerminalControl::Suspend { .. }, ..
            } => return CursorGate::Run,
            _ => {}
        }
    }
    CursorGate::Wait
}

fn is_size_answer(event: &InputEvent) -> bool {
    matches!(
        event,
        InputEvent::Reply { kind: InputReplyKind::Csi, command, .. } if command == "t"
    )
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicBool;

    use sytui_terminal::ProbeGeneration;

    use super::super::super::types::SplitFooterOp;
    use super::super::cursor_wait::tests::{commit, reply};
    use super::*;
    use crate::terminal::{SplitFooterSettings, split_footer::tests::answer};

    /// A session in tmux whose footer has just become taller, with the answers still to come.
    fn asked() -> NativeTerminal {
        let mut terminal = NativeTerminal::new_injected(40, 12, 64 * 1024).expect("terminal");
        terminal.enable_split_footer(SplitFooterSettings { rows: 3, ..Default::default() });
        answer(&mut terminal, "tmux 3.8a");
        let cancel = AtomicBool::new(false);
        terminal.write_above(&["item".to_owned()], &cancel).expect("print");
        assert!(!terminal.footer_holds_operation(), "a footer at rest asks nothing");
        terminal.set_footer_rows(8, &cancel).expect("taller");
        terminal
    }

    fn print() -> PendingWork {
        PendingWork::TerminalControl {
            command: NativeTerminalControl::SplitFooter {
                generation: ProbeGeneration::new(1, "direct").expect("generation"),
                operation: SplitFooterOp::SetRows(9),
            },
            completion: std::sync::mpsc::sync_channel(1).0,
            resident_bytes: 0,
        }
    }

    fn gate(terminal: &NativeTerminal, work: impl IntoIterator<Item = PendingWork>) -> CursorGate {
        gate_on_footer_size(&work.into_iter().collect(), terminal)
    }

    #[test]
    fn an_answer_overtakes_what_waits_for_it() {
        let terminal = asked();
        let answer = || reply(InputReplyKind::Csi, "t");
        assert!(matches!(gate(&terminal, [commit()]), CursorGate::Wait));
        assert!(matches!(gate(&terminal, [print(), commit()]), CursorGate::Wait));
        for waiting in [commit(), print()] {
            assert!(matches!(gate(&terminal, [waiting, answer()]), CursorGate::Prefer(1)));
        }
    }

    #[test]
    fn a_frame_never_waits_behind_a_print_for_an_answer_the_host_does_not_read() {
        let mut terminal = asked();
        terminal.pass_time_for_test(20);
        assert!(matches!(gate(&terminal, [commit()]), CursorGate::Run));
        assert!(matches!(gate(&terminal, [print()]), CursorGate::Wait));
        assert!(matches!(gate(&terminal, [print(), commit()]), CursorGate::Prefer(1)));
        // A tmux that never answers is not waited for a second time.
        terminal.pass_time_for_test(2_000);
        assert!(matches!(gate(&terminal, [print()]), CursorGate::Run));
        terminal.set_footer_rows(9, &AtomicBool::new(false)).expect("taller");
        assert!(matches!(gate(&terminal, [print()]), CursorGate::Run));
    }
}
