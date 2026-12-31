//! The question behind frames of a tall footer, which holds nothing back.

use std::time::Duration;

use super::*;

const QUESTION: &[u8] = b"\x1b[18t";
const TALL: u16 = 10;

/// A chat whose reply takes most of the screen, with all answers in.
fn chat() -> Inline {
    let mut inline = Inline::new(false, 30, Emulated::Tmux);
    inline.write(6);
    inline.set_rows(TALL);
    inline.paint(TALL, None);
    inline.paint(TALL, None);
    inline.terminal.pass_time_for_test(100);
    inline
}

/// A terminal far away takes long to answer, and an answer can get lost.
#[test]
fn frames_and_prints_go_on_while_a_probe_is_out() {
    let mut inline = chat();
    let mut probes = 0;
    for frame in 0..150 {
        let bytes = inline.frame(TALL, None);
        assert!(!bytes.is_empty(), "frame {frame} is held back");
        probes += usize::from(bytes.ends_with(QUESTION));
        inline.screen.apply(&bytes);
        let line = inline.line("item");
        inline.terminal.write_above(&[line], &AtomicBool::new(false)).expect("write above");
        assert!(!inline.terminal.footer_holds_operation(), "frame {frame}");
        let output = inline.terminal.take_output(usize::MAX).expect("output");
        inline.screen.apply(&output);
        inline.screen.answers.clear();
        inline.terminal.pass_time_for_test(20);
    }
    // Three seconds: the second one goes out when the answer to the first counts as lost.
    assert_eq!(probes, 2);
    assert_eq!(names(&inline.screen), inline.written);
}

/// The next write after a probe has found another size asks, and the frames wait for the resize.
#[test]
fn a_probe_finds_a_pane_that_got_shorter_before_the_app_hears_of_it() {
    for rows in [8, 6, 3] {
        let mut inline = chat();
        inline.screen.resize(COLUMNS, rows);
        inline.paint(TALL, None);
        assert!(inline.frame(TALL, None).is_empty(), "{rows} rows");
        inline.write(2);
        inline.resize(COLUMNS, rows);
        inline.paint(rows.min(TALL), None);
        inline.resize(COLUMNS, 20);
        inline.paint(TALL, None);
        assert_eq!(names(&inline.screen), inline.written, "{rows} rows");
    }
}

/// A tmux that has stopped answering would otherwise hold the shell up for a second at each exit.
#[test]
fn a_closing_app_waits_less_for_a_tmux_that_is_silent_already() {
    let most = Duration::from_secs(1);
    let mut inline = chat();
    assert_eq!(inline.terminal.footer_answer_wait(most), Some(most));
    let probed = inline.frame(TALL, None);
    assert!(probed.ends_with(QUESTION));
    inline.terminal.pass_time_for_test(600);
    let left = Some(Duration::from_millis(400));
    assert_eq!(inline.terminal.footer_answer_wait(most), left);
    inline.terminal.end_footer_answers();
    assert_eq!(inline.terminal.footer_answer_wait(most), left);
    // The answer comes after all: the terminal is only slow.
    inline.read(&probed);
    assert_eq!(inline.terminal.footer_answer_wait(most), Some(most));
}

#[test]
fn a_closing_app_does_not_take_a_tmux_that_never_answered_for_a_slow_one() {
    let mut inline = Inline::new(false, 3, Emulated::Tmux);
    inline.terminal =
        footer_of(COLUMNS, ROWS, SplitFooterSettings { rows: 3, ..Default::default() });
    answer(&mut inline.terminal, "tmux 3.8a");
    inline.tells = Tells::Nothing;
    inline.write(1);
    inline.terminal.end_footer_answers();
    assert_eq!(inline.terminal.footer_answer_wait(Duration::from_secs(1)), None);
}

/// A terminal other than tmux is asked nothing about the footer, and may have got slow all the same.
#[test]
fn a_closing_app_gives_a_terminal_it_never_asked_the_full_wait() {
    let most = Duration::from_secs(1);
    let mut inline = Inline::new(false, 3, Emulated::Kitty);
    inline.write(1);
    assert_eq!(inline.terminal.footer_answer_wait(most), Some(most));
    inline.terminal.end_footer_answers();
    assert_eq!(inline.terminal.footer_answer_wait(most), Some(most));
}
