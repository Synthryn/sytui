//! A terminal that stops reading for as long as the app allows takes a write not at all or in
//! part. What it refused is asked again and stands there once; what was cut is not repeated.

use std::sync::Arc;
use std::sync::atomic::Ordering;

use sytui_terminal::KittyFrameEnvelope;

use super::*;
use crate::terminal::{CommittedFrameError, OutputDelayHook};

impl Inline {
    /// A complete frame of three rows, sent as the worker sends it.
    fn send(&mut self) -> Result<(), CommittedFrameError> {
        self.send_frame(&format!(
            "\x1b[2J\x1b[H{FOOTER}one\x1b[2;1H{FOOTER}two\x1b[3;1H{FOOTER}three"
        ))
    }

    pub(super) fn send_frame(&mut self, frame: &str) -> Result<(), CommittedFrameError> {
        let cancel = AtomicBool::new(false);
        self.terminal
            .write_footer_frame(|terminal| {
                let bytes = terminal.frame_cells(frame.as_bytes()).expect("split footer");
                terminal
                    .write_envelope(&KittyFrameEnvelope::new(bytes), None, usize::MAX, &cancel)
                    .map_err(CommittedFrameError::Output)
            })
            .map(|_| ())
    }

    /// The terminal takes `bytes` of the next write and then no more; none for `None`.
    pub(super) fn stall_after(&self, bytes: Option<usize>) {
        let NativeTerminalBackend::Injected { io, .. } = &self.terminal.backend else {
            panic!("an injected terminal");
        };
        if let Some(bytes) = bytes {
            io.queue_write_result(Ok(bytes));
        }
        io.queue_write_result(Err(TerminalIoError::WouldBlock));
    }

    /// The terminal reads again.
    pub(super) fn accept(&self) {
        let NativeTerminalBackend::Injected { io, .. } = &self.terminal.backend else {
            panic!("an injected terminal");
        };
        io.forget_write_results();
    }
}

#[test]
fn a_refused_print_is_there_once_when_it_is_asked_again() {
    each(|inline| {
        inline.write(3);
        let lines: Vec<String> = (0..6).map(|_| inline.line("item")).collect();
        let cancel = AtomicBool::new(false);
        inline.stall_after(None);
        let error = inline.terminal.write_above(&lines, &cancel).expect_err("refused");
        assert!(!error.is_output_fenced(), "it can be asked again");
        inline.terminal.write_above(&lines, &cancel).expect("taken");
        inline.drain();
        inline.paint(3, None);
        inline.check();
        inline.assert_one_footer();
    });
}

#[test]
fn a_print_cut_short_ends_the_session() {
    let mut inline = Inline::new(false, 0, Emulated::Ghostty);
    inline.write(3);
    inline.stall_after(Some(120));
    let lines = vec!["item".to_owned(); 20];
    let error = inline.terminal.write_above(&lines, &AtomicBool::new(false)).expect_err("cut");
    assert!(error.is_output_fenced(), "{error:?}");
}

#[test]
fn a_refused_footer_height_takes_no_line() {
    each(|inline| {
        inline.write(12);
        inline.stall_after(None);
        inline.terminal.set_footer_rows(8, &AtomicBool::new(false)).expect_err("refused");
        inline.paint(8, None);
        inline.check();
        inline.size(8);
    });
}

#[test]
fn a_frame_the_terminal_did_not_take_in_full_costs_no_line() {
    for taken in [None, Some(1), Some(20), Some(40)] {
        each(|inline| {
            inline.write(12);
            inline.resize(30, ROWS - 3);
            inline.stall_after(taken);
            inline.send().expect_err("not taken");
            inline.drain();
            inline.send().expect("the frame after it");
            inline.write(2);
            assert_eq!(names(&inline.screen), inline.written, "{:#?}", inline.screen.text());
        });
    }
}

#[test]
fn a_cleared_scrollback_and_its_new_rows_are_taken_together() {
    let mut inline = Inline::new(false, 0, Emulated::Ghostty);
    inline.write(20);
    let lines = inline.written[10..].to_vec();
    let cancel = AtomicBool::new(false);
    inline.stall_after(None);
    inline.terminal.replace_scrollback(&lines, &cancel).expect_err("refused");
    inline.drain();
    inline.check();
    inline.terminal.replace_scrollback(&lines, &cancel).expect("taken");
    inline.drain();
    inline.paint(3, None);
    inline.written = lines;
    inline.placements.clear();
    inline.check();
    inline.assert_one_footer();
}

/// Refused after the clear went out, the rows would be missing with nothing said.
#[test]
fn a_clear_without_its_rows_is_not_taken_for_a_refusal() {
    let cancel = AtomicBool::new(false);
    let mut inline = Inline::new(false, 0, Emulated::Ghostty);
    inline.terminal.clear_scrollback(&cancel).expect("clear");
    let clear = inline.terminal.take_output(usize::MAX).expect("output").len();
    inline.stall_after(Some(clear));
    let lines = vec!["item".to_owned(); 3];
    let error = inline.terminal.replace_scrollback(&lines, &cancel).expect_err("cut");
    assert!(error.is_output_fenced(), "{error:?}");
}

/// Colours and moves make many times their length of short rows, most of all where the footer
/// leaves them little room.
#[test]
fn a_megabyte_of_short_rows_is_printed() {
    for footer_rows in [3, 22, 24] {
        let mut terminal =
            NativeTerminal::new_injected(100, 24, 4 * 1024 * 1024).expect("terminal");
        let NativeTerminalBackend::Injected { io, .. } = &terminal.backend else {
            panic!("an injected terminal");
        };
        io.read_on();
        let settings = SplitFooterSettings { rows: footer_rows, ..Default::default() };
        terminal.enable_split_footer(settings);
        terminal
            .split_footer_frame(b"\x1b[2J\x1b[H\x1b[48;2;128;128;128m\x1b[0mstatus")
            .expect("split footer");
        let rows = vec!["7".repeat(6); 1024 * 1024 / 8];
        terminal.write_above(&rows, &AtomicBool::new(false)).expect("printed");
        let output = terminal.take_output(usize::MAX).expect("output");
        assert!(output.len() > 4 * 1024 * 1024, "{} bytes", output.len());
        let printed = output.windows(8).filter(|bytes| bytes == b"777777\r\n").count();
        assert_eq!(printed, rows.len());
    }
}

/// A window opened from a shell in tmux has its `TMUX` and is not in it.
#[test]
fn a_terminal_started_from_tmux_is_known_by_its_own_name() {
    for terminal in [Emulated::Xterm, Emulated::XtermJs] {
        let mut inline = Inline::new(false, 0, terminal);
        inline.terminal.behind_tmux = true;
        inline.gaps = true;
        inline.write(12);
        inline.paint(3, None);
        inline.resize(30, ROWS);
        inline.paint(3, None);
        inline.check();
    }
}

/// The screen after an app was closed while the terminal took `write`, and `taken` bytes of it, if any.
fn closed_during(
    clear_on_exit: bool,
    taken: &[usize],
    write: fn(&mut Inline, &AtomicBool) -> bool,
) -> Vec<String> {
    let mut inline = Inline::new(false, 5, Emulated::Ghostty);
    inline.terminal.split_footer.as_mut().expect("footer").settings.clear_on_exit = clear_on_exit;
    inline.write(4);
    inline.paint(3, None);
    let NativeTerminalBackend::Injected { io, .. } = &inline.terminal.backend else {
        panic!("an injected terminal");
    };
    for &taken in taken {
        io.queue_write_result(Ok(taken));
    }
    let hook = OutputDelayHook::new();
    inline.terminal.set_output_delay_hook(Arc::clone(&hook));
    let cancel = AtomicBool::new(false);
    let written = std::thread::scope(|scope| {
        let worker = scope.spawn(|| write(&mut inline, &cancel));
        hook.entered.wait();
        cancel.store(true, Ordering::Release);
        hook.release.wait();
        worker.join().expect("worker")
    });
    assert!(!written, "cut");
    inline.terminal.write_split_footer_exit(false, &AtomicBool::new(false)).expect("exit");
    inline.drain();
    inline.screen.apply(b"$ prompt\r\n");
    inline.screen.text()
}

#[test]
fn closing_during_a_write_leaves_the_prompt_outside_the_footer() {
    let print = |inline: &mut Inline, cancel: &AtomicBool| {
        inline.terminal.write_above(&vec!["cut".to_owned(); 3], cancel).is_ok()
    };
    let frame = |inline: &mut Inline, cancel: &AtomicBool| {
        let bytes = format!("\x1b[2J\x1b[H{FOOTER}one\x1b[2;1H{FOOTER}two\x1b[3;1H{FOOTER}three");
        inline
            .terminal
            .write_footer_frame(|terminal| {
                let bytes = terminal.frame_cells(bytes.as_bytes()).expect("split footer");
                let envelope = KittyFrameEnvelope::new(bytes);
                let written = terminal.write_envelope(&envelope, None, usize::MAX, cancel);
                written.map_err(CommittedFrameError::Output)
            })
            .is_ok()
    };
    for write in [print, frame] {
        for taken in [&[][..], &[40]] {
            let cleared = closed_during(true, taken, write);
            assert!(!cleared.iter().any(|line| line.contains(FOOTER)), "{cleared:#?}");
            assert!(cleared.iter().any(|line| line == "$ prompt"), "{cleared:#?}");
            let kept = closed_during(false, taken, write);
            let prompt = kept.iter().position(|line| line == "$ prompt").expect("prompt");
            assert!(!kept[prompt..].iter().any(|line| line.contains(FOOTER)), "{kept:#?}");
        }
    }
}
