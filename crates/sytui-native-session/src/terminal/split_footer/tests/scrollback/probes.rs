//! The question behind frames of a tall footer, which holds nothing back.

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
