//! A child PTY never leaves a descendant behind: on close, and when the child exits by itself.
#![cfg(unix)]
#![expect(
    clippy::expect_used,
    clippy::panic,
    reason = "The PTY fixtures use immediate-failure setup assertions."
)]

use std::thread;
use std::time::Duration;

use rustix::process::{Pid, test_kill_process};
use sytui_terminal::{ChildPty, ChildPtyOptions, ChildPtyState, ChildScreenView, TerminalSize};

/// 10 s in 10 ms parks; the child tasks run on their own threads, so parking only paces the loop.
const TICKS: usize = 1_000;
const TICK: Duration = Duration::from_millis(10);

fn wait_until(what: &str, mut ready: impl FnMut() -> bool) {
    for _ in 0..TICKS {
        if ready() {
            return;
        }
        thread::park_timeout(TICK);
    }
    panic!("timed out waiting for {what}");
}

fn shell(script: &str) -> ChildPty {
    let mut options = ChildPtyOptions::new("sh", TerminalSize::new(60, 6));
    options.command = options.command.arg("-c").arg(script);
    ChildPty::spawn(options).expect("spawn shell")
}

fn screen_text(child: &ChildPty) -> String {
    let view = ChildScreenView::of(child.model(), 0);
    view.lines
        .iter()
        .map(|line| line.iter().map(|run| run.text.as_str()).collect::<String>())
        .collect::<Vec<_>>()
        .join("\n")
}

fn wait_for_text(child: &mut ChildPty, needle: &str) {
    for _ in 0..TICKS {
        child.poll().expect("poll");
        if screen_text(child).contains(needle) {
            return;
        }
        thread::park_timeout(TICK);
    }
    panic!("timed out waiting for {needle:?}; the screen shows {:?}", screen_text(child));
}

/// The pid the script printed as `GC=<pid>`, followed by a space or the end of the line.
fn grandchild(child: &mut ChildPty) -> Pid {
    wait_for_text(child, "GC=");
    let mut pid = None;
    wait_until("the grandchild pid", || {
        child.poll().expect("poll");
        let text = screen_text(child);
        let rest = text.split("GC=").nth(1).unwrap_or_default();
        let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
        let complete = !digits.is_empty() && rest.len() > digits.len();
        if complete {
            pid = Pid::from_raw(digits.parse().expect("pid"));
        }
        complete
    });
    pid.expect("nonzero pid")
}

fn assert_gone(pid: Pid) {
    wait_until("the grandchild to die", || test_kill_process(pid).is_err());
}

#[test]
fn close_ends_a_forked_grandchild() {
    let mut child = shell("sleep 300 & echo GC=$! ; wait");
    let pid = grandchild(&mut child);
    assert!(test_kill_process(pid).is_ok(), "grandchild runs before close");
    child.close().expect("close");
    assert_eq!(child.snapshot().state, ChildPtyState::Closed);
    assert_gone(pid);
}

#[test]
fn close_escalates_to_kill_for_a_child_that_ignores_hangup() {
    let mut child = shell("trap '' HUP; (trap '' HUP; exec sleep 300) & echo GC=$! ; wait");
    let pid = grandchild(&mut child);
    child.close().expect("close");
    assert_gone(pid);
}

#[test]
fn a_child_that_exits_takes_its_background_job_with_it() {
    let mut child = shell("(trap '' HUP; exec sleep 300) & echo GC=$!");
    let pid = grandchild(&mut child);
    wait_until("the shell to exit", || {
        child.poll().expect("poll");
        child.snapshot().state != ChildPtyState::Running
    });
    assert_gone(pid);
}

#[test]
fn resize_reaches_the_child_terminal() {
    let mut child = shell("echo SIZE=$(stty size); read line; echo SIZE=$(stty size); sleep 5");
    wait_for_text(&mut child, "SIZE=6 60");
    child.resize(TerminalSize::new(40, 9)).expect("resize");
    child.write_input(b"\n").expect("input");
    wait_for_text(&mut child, "SIZE=9 40");
    child.close().expect("close");
}

#[test]
fn input_reaches_the_child() {
    let mut child = shell("read line; echo GOT=$line; sleep 5");
    child.write_input(b"abc\r").expect("input");
    wait_for_text(&mut child, "GOT=abc");
    child.close().expect("close");
}

#[test]
fn close_finishes_while_the_child_has_unread_output() {
    let mut child =
        shell("echo GC=$$; while :; do echo xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx; done");
    wait_for_text(&mut child, "xxxx");
    // Nobody reads from here on: the tty output queue fills while the loop keeps writing.
    thread::park_timeout(Duration::from_millis(300));
    child.close().expect("close");
    assert_eq!(child.snapshot().state, ChildPtyState::Closed);
    assert!(!child.snapshot().child_active);
}

#[test]
fn the_child_sees_an_xterm_terminal_and_gets_its_questions_answered() {
    let mut child = shell(
        "echo TERM=$TERM COLORTERM=$COLORTERM; stty raw -echo; printf 'hi\\033[6n'; \
         r=$(dd bs=1 count=6 2>/dev/null); stty sane; printf 'REPLY=%s' \"${r#?}\"; sleep 5",
    );
    wait_for_text(&mut child, "TERM=xterm-256color COLORTERM=truecolor");
    wait_for_text(&mut child, "REPLY=[2;3R");
    child.close().expect("close");
}

#[test]
fn a_child_sees_the_terminal_on_its_standard_streams_only() {
    let mut child = shell(
        "for fd in 0 1 2 3 4 5 6 7 8 9; do if [ -t $fd ]; then printf 'T%s ' $fd; fi; done; \
         echo END; sleep 5",
    );
    wait_for_text(&mut child, "END");
    let text = screen_text(&child);
    child.close().expect("close");
    assert!(text.contains("T0 T1 T2 END"), "stray terminal descriptor in the child: {text:?}");
}
