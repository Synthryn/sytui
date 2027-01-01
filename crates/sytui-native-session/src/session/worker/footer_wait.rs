//! Order of the footer's writes around the answers the terminal owes about the last one.
//!
//! Nothing is drawn on the footer before they are in. A frame waits a moment and then runs without
//! being written. Prints and changes of the height wait until the answers come or are given up; the
//! frames and the input behind them run meanwhile, as the host reads no further input, and so no
//! answer, while a key waits for its frame or anything it has read waits for its turn.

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
    let mut behind_frame = false;
    for (index, queued) in work.iter().enumerate() {
        match queued {
            PendingWork::Resize { .. } => return CursorGate::Prefer(index),
            PendingWork::Input(input) if is_size_answer(&input.record.event) => {
                return CursorGate::Prefer(index);
            }
            // What was read after a frame was made is for that frame.
            PendingWork::Input(_) if !behind_frame => return CursorGate::Prefer(index),
            PendingWork::Commit(_) if !frames_wait => return CursorGate::Prefer(index),
            PendingWork::Commit(_) => behind_frame = true,
            // Everything before it has its turn first, and a lent terminal answers nothing.
            PendingWork::TerminalControl {
                command: NativeTerminalControl::Suspend { .. }, ..
            } => return CursorGate::Run,
            _ => {}
        }
    }
    CursorGate::Wait
}

/// Whether the terminal is asked for its size before the next work, which draws on the footer.
pub(super) fn asks_footer_size_first(
    work: &VecDeque<PendingWork>,
    terminal: &NativeTerminal,
) -> bool {
    terminal.wants_footer_size()
        && matches!(
            work.front(),
            Some(
                PendingWork::Commit(_)
                    | PendingWork::TerminalControl {
                        command: NativeTerminalControl::SplitFooter { .. },
                        ..
                    }
            )
        )
}

/// Whether `event` can be an answer about the size or the cursor's row. They keep their order.
fn is_size_answer(event: &InputEvent) -> bool {
    matches!(
        event,
        InputEvent::Reply { kind: InputReplyKind::Csi, command, .. } if command == "t" || command == "R"
    )
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicBool;

    use sytui_terminal::ProbeGeneration;

    use super::super::super::types::SplitFooterOp;
    use super::super::cursor_wait::tests::{commit, input, reply};
    use super::*;
    use crate::terminal::{SplitFooterSettings, split_footer::tests::answer};

    /// A session in tmux that has just printed a line, with the answers still to come.
    fn asked() -> NativeTerminal {
        let mut terminal = NativeTerminal::new_injected(40, 12, 64 * 1024).expect("terminal");
        terminal.enable_split_footer(SplitFooterSettings { rows: 3, ..Default::default() });
        answer(&mut terminal, "tmux 3.8a");
        terminal.write_above(&["item".to_owned()], &AtomicBool::new(false)).expect("print");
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
        assert!(matches!(gate(&terminal, [commit()]), CursorGate::Wait));
        assert!(matches!(gate(&terminal, [print(), commit()]), CursorGate::Wait));
        for command in ["t", "R"] {
            for waiting in [commit(), print()] {
                let answer = reply(InputReplyKind::Csi, command);
                assert!(matches!(gate(&terminal, [waiting, answer]), CursorGate::Prefer(1)));
            }
        }
    }

    /// Kitty can have another size again by the time the first write after a resize goes out.
    #[test]
    fn what_draws_first_after_a_resize_waits_for_the_size_of_a_kitty() {
        let cancel = AtomicBool::new(false);
        for next in [commit, print] {
            let mut terminal = NativeTerminal::new_injected(40, 12, 64 * 1024).expect("terminal");
            terminal.enable_split_footer(SplitFooterSettings { rows: 3, ..Default::default() });
            answer(&mut terminal, "kitty(0.51.1)");
            terminal.write_above(&["item".to_owned()], &cancel).expect("print");
            let asks = |terminal: &NativeTerminal, work: PendingWork| {
                asks_footer_size_first(&VecDeque::from([work]), terminal)
            };
            assert!(!asks(&terminal, next()), "nothing has changed");
            terminal.resize(30, 12).expect("resize");
            assert!(!asks(&terminal, reply(InputReplyKind::Csi, "t")), "it draws nothing");
            assert!(asks(&terminal, next()));
            terminal.ask_footer_size_first();
            assert!(!asks(&terminal, next()), "once is enough");
            assert!(matches!(gate(&terminal, [next()]), CursorGate::Wait));
            // One that does not answer is given up on, and not asked again.
            terminal.pass_time_for_test(2_000);
            assert!(matches!(gate(&terminal, [next()]), CursorGate::Run));
            terminal.resize(40, 12).expect("resize");
            assert!(!asks(&terminal, next()));
        }
    }

    /// Somebody types, or the terminal reports its colour scheme with a resize as Ghostty does.
    #[test]
    fn input_never_waits_behind_a_print_for_an_answer_the_host_does_not_read() {
        for bytes in ["a", "\x1b[A", "\x1b[<0;3;4M", "\x1b[200~text\x1b[201~", "\x1b[?997;2n"] {
            let mut terminal = asked();
            let read = || {
                let mut parser = sytui_terminal::InputParser::new();
                input(parser.feed(bytes.as_bytes(), 1).events.remove(0).event)
            };
            for work in [vec![print(), read()], vec![print(), read(), commit()]] {
                assert!(matches!(gate(&terminal, work), CursorGate::Prefer(1)), "{bytes:?}");
            }
            // It was read after that frame was made, and a frame waits only for a moment.
            let after_frame = || [print(), commit(), read()];
            assert!(matches!(gate(&terminal, after_frame()), CursorGate::Wait), "{bytes:?}");
            terminal.pass_time_for_test(20);
            assert!(matches!(gate(&terminal, after_frame()), CursorGate::Prefer(1)), "{bytes:?}");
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
