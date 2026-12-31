use super::super::output::PendingOutput;
use super::*;
use crate::{ChildVtModel, ChildVtParser};

const LARGEST: TerminalSize = TerminalSize::new(512, 256);

fn silent_pane(size: TerminalSize) -> ChildPty {
    let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
    ChildPty::spawn_with(ChildPtyOptions::new("fake", size), &WouldBlockSpawner { process })
        .expect("fake PTY spawn")
}

#[test]
fn a_poll_without_time_stops_after_one_costly_operation() {
    for (setup, costly) in [
        ("", "\x1b[T"),
        ("", "\x1b[S"),
        ("", "\x1b[2J"),
        ("", "\x1b[J"),
        ("", "\x1b[L"),
        ("", "\x1b[M"),
        ("\x1b[H", "\x1bM"),
        ("", "\x1b#8"),
        ("\x1b[1;128r\x1b[128H", "\n"),
        ("\x1b[1;128r\x1b[128H", "\x1bD"),
        ("\x1b[4hx", "\x1b[512b"),
    ] {
        let mut child = silent_pane(LARGEST);
        take_in(&mut child, setup.as_bytes());
        // One event of the reader is at most this long.
        let count = 16 * 1024 / costly.len();
        child.output = Some(PendingOutput::new(costly.repeat(count).into_bytes()));
        for poll in 0..3 {
            let progress = child.poll_while(|| false).expect("poll");
            assert_eq!(progress.operations, 1, "poll {poll} of {costly:?} after {setup:?}");
        }
        assert!(child.output.is_some(), "the rest waits");
        child.cancel().expect("cancel PTY");
        assert!(child.output.is_none(), "a closed pane keeps no output");
    }
}

#[test]
fn a_poll_without_time_stops_within_a_few_cheap_operations() {
    for cheap in ["\r", "x\x1b[31m", "\x1b[K", "\x1b[9;9H", "line\r\n"] {
        let mut child = silent_pane(LARGEST);
        child.output = Some(PendingOutput::new(cheap.repeat(2_000).into_bytes()));
        let progress = child.poll_while(|| false).expect("poll");
        assert!((1..=32).contains(&progress.operations), "{cheap:?}: {}", progress.operations);
        child.cancel().expect("cancel PTY");
    }
}

#[test]
fn a_poll_stops_when_its_time_is_over_and_the_next_one_goes_on() {
    let mut child = silent_pane(TerminalSize::new(10, 200));
    take_in(&mut child, b"top\r");
    child.output = Some(PendingOutput::new(b"\x1b[T".repeat(150)));
    let mut asked = 0;
    let progress = child.poll_while(|| {
        asked += 1;
        asked < 100
    });
    assert_eq!(progress.expect("poll").operations, 100);
    assert_eq!(child.model().text_at(100, 0), Some("t"));
    assert_eq!(child.poll_while(|| true).expect("poll").operations, 50);
    assert_eq!(child.model().text_at(150, 0), Some("t"));
    assert!(child.output.is_none());
    child.cancel().expect("cancel PTY");
}

#[test]
fn output_taken_in_pieces_shows_the_same_and_comes_before_the_exit() {
    // Pieces are cut at 1,024 bytes, here inside sequences, wide characters and joined ones.
    let output =
        "e\u{301}界\u{1f469}\u{200d}\u{1f680}\x1b[31mred\x1b[0m\x1b[6n line\r\n".repeat(400);
    let spawn = || {
        let process = FakeProcess::new(ChildPtyExit { code: Some(0), signal: None });
        let spawner = FakeSpawner::new(output.clone().into_bytes(), process);
        let options = ChildPtyOptions::new("fake", TerminalSize::new(40, 12));
        ChildPty::spawn_with(options, &spawner).expect("fake PTY spawn")
    };
    let mut child = spawn();
    while child.poll_while(|| false).expect("poll").state == ChildPtyState::Running {
        thread::yield_now();
    }
    assert_eq!(child.snapshot().state, ChildPtyState::Exited);
    assert_eq!(child.snapshot().output_bytes, output.len());

    let mut whole = ChildVtModel::new(40, 12).expect("model");
    let mut parser = ChildVtParser::new();
    for line in output.split_inclusive('\n') {
        whole.apply_feed(parser.feed(line.as_bytes())).expect("line");
    }
    let (shown, expected) = (child.model().frame(), whole.frame());
    for row in 0..12 {
        for column in 0..40 {
            assert_eq!(shown.text_at(row, column), expected.text_at(row, column), "{row}:{column}");
        }
    }
    assert_eq!(shown.scrollback().len(), expected.scrollback().len());
}
