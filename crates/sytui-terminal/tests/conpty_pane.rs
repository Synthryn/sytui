//! Real programs on a Windows pseudo console. Most of them are Node.js scripts, so `node` must be
//! on the PATH, as it is wherever SyTUI is built.
#![cfg(windows)]
#![expect(
    clippy::expect_used,
    clippy::panic,
    reason = "The console fixtures use immediate-failure setup assertions."
)]

use std::io::ErrorKind;
use std::path::PathBuf;
use std::process::Command;
use std::thread;
use std::time::Duration;

use sytui_terminal::{
    ChildPty, ChildPtyError, ChildPtyOptions, ChildPtySpawner, ChildPtyState, ChildScreenView,
    ConptyChildPtySpawner, TerminalSize,
};

/// 20 s in 10 ms parks; the child tasks run on their own threads, so parking only paces the loop.
const TICKS: usize = 2_000;
const TICK: Duration = Duration::from_millis(10);
/// How often the system is asked for a process; each time starts a program.
const PROCESS_CHECKS: usize = 40;

fn program(name: &str, arguments: &[&str]) -> ChildPtyOptions {
    let mut options = ChildPtyOptions::new(name, TerminalSize::new(100, 12));
    options.command.args = arguments.iter().map(|argument| String::from(*argument)).collect();
    options
}

fn start(options: ChildPtyOptions) -> ChildPty {
    ChildPty::spawn(options).expect("spawn")
}

fn node(script: &str) -> ChildPty {
    start(program("node", &["-e", script]))
}

/// The rows of the history and the screen, oldest first.
fn rows(child: &ChildPty) -> Vec<String> {
    let live = ChildScreenView::of(child.model(), 0);
    let oldest = ChildScreenView::of(child.model(), usize::MAX);
    // One view shows a screenful, so a history longer than that would leave a gap.
    assert!(live.history_rows <= live.rows, "the history fits in one view");
    let history = oldest.lines.iter().take(live.history_rows);
    history
        .chain(live.lines.iter())
        .map(|line| line.iter().map(|run| run.text.as_str()).collect::<String>())
        .map(|row| row.trim_end().to_owned())
        .collect()
}

fn screen_text(child: &ChildPty) -> String {
    let view = ChildScreenView::of(child.model(), 0);
    let row = |line: &Vec<_>| -> String {
        line.iter().map(|run: &sytui_terminal::ChildScreenRun| run.text.as_str()).collect()
    };
    view.lines.iter().map(row).collect::<Vec<_>>().join("\n")
}

fn poll_until(child: &mut ChildPty, what: &str, ready: impl Fn(&ChildPty) -> bool) {
    for _ in 0..TICKS {
        child.poll().expect("poll");
        if child.pending_input_bytes() > 0 {
            match child.drain_input() {
                Ok(_) | Err(ChildPtyError::Write(ErrorKind::WouldBlock)) => {}
                Err(error) => panic!("input failed: {error}"),
            }
        }
        if ready(child) {
            return;
        }
        thread::park_timeout(TICK);
    }
    panic!("timed out waiting for {what}; the screen shows:\n{}", screen_text(child));
}

fn wait_for_text(child: &mut ChildPty, needle: &str) {
    poll_until(child, needle, |child| screen_text(child).contains(needle));
}

fn wait_for_exit(child: &mut ChildPty) -> Option<i32> {
    poll_until(child, "the exit", |child| !child.snapshot().cleanup_pending);
    child.snapshot().exit.expect("an exit").code
}

/// Closes the pane and waits until its threads are gone.
fn close(mut child: ChildPty) {
    child.close().expect("close");
    assert!(!child.snapshot().reader_active, "the reader stops at once");
    poll_until(&mut child, "the threads", |child| !child.snapshot().cleanup_pending);
    assert_eq!(child.snapshot().state, ChildPtyState::Closed);
}

/// The number the child printed as `NAME=<number>.`.
fn number(child: &ChildPty, name: &str) -> u32 {
    let text = screen_text(child);
    let digits = text.split(&format!("{name}=")).nth(1).and_then(|rest| rest.split_once('.'));
    digits.expect("a number").0.parse().expect("digits")
}

fn is_running(pid: u32) -> bool {
    let filter = format!("PID eq {pid}");
    let output = Command::new("tasklist")
        .args(["/nh", "/fo", "csv", "/fi", &filter])
        .output()
        .expect("tasklist runs");
    String::from_utf8_lossy(&output.stdout).contains(&format!("\"{pid}\""))
}

fn assert_gone(pid: u32) {
    for _ in 0..PROCESS_CHECKS {
        if !is_running(pid) {
            return;
        }
        thread::park_timeout(TICK);
    }
    panic!("process {pid} outlived its pane");
}

#[test]
fn a_program_prints_and_ends() {
    let mut child = start(program("cmd", &["/d", "/c", "echo hello from cmd"]));
    assert_eq!(wait_for_exit(&mut child), Some(0));
    assert_eq!(child.snapshot().state, ChildPtyState::Exited);
    assert!(screen_text(&child).starts_with("hello from cmd"), "{}", screen_text(&child));
}

#[test]
fn the_exit_code_is_the_programs_own() {
    // 259 is also what Windows answers for a program that still runs.
    for code in [7, 259, -1] {
        let mut child = node(&format!("process.exit({code})"));
        assert_eq!(wait_for_exit(&mut child), Some(code));
    }
}

#[test]
fn everything_printed_before_the_exit_is_shown() {
    let mut child = node("for (let i = 0; i < 20; i++) console.log('row ' + i + '.')");
    assert_eq!(wait_for_exit(&mut child), Some(0));
    let expected: Vec<String> = (0..20).map(|row| format!("row {row}.")).collect();
    let mut shown = rows(&child);
    shown.retain(|row| !row.is_empty());
    assert_eq!(shown, expected);
}

#[test]
fn a_program_that_does_not_exist_is_reported() {
    for name in ["sytui-no-such-program", r".\sytui-no-such-program.exe", r"C:\no\such\program"] {
        let error = ChildPty::spawn(program(name, &[])).map(|_| ()).expect_err("no such program");
        assert_eq!(error, ChildPtyError::Spawn(ErrorKind::NotFound), "{name}");
    }
}

#[test]
fn the_spawner_itself_refuses_an_argument_windows_would_cut() {
    let options = program("cmd", &["/d", "/c", "echo one\0two"]);
    let refused = ConptyChildPtySpawner.spawn(&options.command, options.size).map(|_| ());
    assert_eq!(refused, Err(ChildPtyError::InvalidCommand));
}

#[test]
fn arguments_arrive_as_given() {
    let arguments = ["", "two words", r"C:\dir\", r"C:\my dir\", r#"say "hi""#, "100%PATH%", "ü"];
    let script = "console.log(JSON.stringify(process.argv.slice(1)))";
    let mut child = start(program("node", &[&["-e", script, "--"], &arguments[..]].concat()));
    let expected = r#"["","two words","C:\\dir\\","C:\\my dir\\","say \"hi\"","100%PATH%","ü"]"#;
    wait_for_text(&mut child, expected);
    assert_eq!(wait_for_exit(&mut child), Some(0));
}

/// A folder of its own, removed on drop.
struct Folder(PathBuf);

impl Drop for Folder {
    fn drop(&mut self) {
        std::fs::remove_dir_all(&self.0).expect("remove folder");
    }
}

#[test]
fn a_batch_file_runs_and_its_arguments_cannot_become_commands() {
    let folder = Folder(std::env::temp_dir().join(format!("sytui pane {}", std::process::id())));
    std::fs::create_dir_all(&folder.0).expect("create folder");
    std::fs::write(folder.0.join("show.cmd"), "@echo [%1] [%2]\r\n@exit /b 3\r\n").expect("write");
    // Named by a path, without its extension.
    let path = folder.0.join("show");
    let name = path.to_str().expect("path");

    let mut child = start(program(name, &["a b&echo INJECTED", "x"]));
    wait_for_text(&mut child, r#"["a b&echo INJECTED"] [x]"#);
    assert_eq!(wait_for_exit(&mut child), Some(3));
    assert!(!rows(&child).iter().any(|row| row.starts_with("INJECTED")));

    let refused = ChildPty::spawn(program(name, &["\"&echo INJECTED"])).map(|_| ());
    assert_eq!(refused, Err(ChildPtyError::UnsafeBatchArgument { index: 1 }));
}

#[test]
fn a_child_sees_its_own_terminal_and_folder() {
    let folder = std::env::temp_dir();
    let mut options = program(
        "node",
        &[
            "-e",
            "console.log(process.env.TERM, process.stdin.isTTY, process.stdout.isTTY); \
           console.log('CWD=' + require('fs').realpathSync.native('.') + '.')",
        ],
    );
    options.command.cwd = Some(folder.clone());
    let mut child = start(options);
    wait_for_text(&mut child, "xterm-256color true true");
    assert_eq!(wait_for_exit(&mut child), Some(0));
    let real = std::fs::canonicalize(folder).expect("folder");
    let real = real.to_str().expect("path").trim_start_matches(r"\\?\").to_owned();
    assert!(screen_text(&child).contains(&format!("CWD={real}.")), "{}", screen_text(&child));
}

#[test]
fn a_long_paste_into_a_busy_child_arrives_whole() {
    let mut child = node(
        "process.stdin.setRawMode(true); console.log('READY'); \
         Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500); \
         let got = ''; process.stdin.on('data', (part) => { got += part; \
           if (got.length < 20000) return; \
           console.log('GOT=' + got.length + ' ' + (got === 'abcdefghij'.repeat(2000))); \
           process.exit(0); });",
    );
    wait_for_text(&mut child, "READY");
    match child.write_input("abcdefghij".repeat(2_000).as_bytes()) {
        Ok(_) | Err(ChildPtyError::Write(ErrorKind::WouldBlock)) => {}
        Err(error) => panic!("the paste was refused: {error}"),
    }
    wait_for_text(&mut child, "GOT=20000 true");
    assert_eq!(wait_for_exit(&mut child), Some(0));
}

/// The child asks the console again and again, so a failure shows what the console itself reports.
#[test]
fn a_new_size_reaches_the_console() {
    let mut child = start(program(
        "powershell",
        &[
            "-NoLogo",
            "-NoProfile",
            "-Command",
            "for ($asked = 1; ; $asked++) { \
               [Console]::Write('{0}SIZE={1}x{2} BUFFER={3}x{4} ASKED={5}.', [char]13, \
                 [Console]::WindowWidth, [Console]::WindowHeight, \
                 [Console]::BufferWidth, [Console]::BufferHeight, $asked); \
               Start-Sleep -Milliseconds 100 }",
        ],
    ));
    wait_for_text(&mut child, "SIZE=100x12 BUFFER=100x12 ");
    for (columns, high) in [(70, 9), (120, 20)] {
        child.resize(TerminalSize::new(columns, high)).expect("resize");
        wait_for_text(&mut child, &format!("SIZE={columns}x{high} BUFFER={columns}x{high} "));
    }
    close(child);
}

/// In a pseudo console Node hears of a new size only while it reads its input in raw mode, as a
/// full-screen program does.
#[test]
fn a_new_size_reaches_a_full_screen_program() {
    let mut child = node(
        "const show = () => console.log('SIZE=' + process.stdout.columns + 'x' + \
           process.stdout.rows + '.'); \
         process.stdout.on('resize', show); process.stdin.setRawMode(true); \
         process.stdin.resume(); show();",
    );
    wait_for_text(&mut child, "SIZE=100x12.");
    for (columns, high) in [(70, 9), (120, 20)] {
        child.resize(TerminalSize::new(columns, high)).expect("resize");
        wait_for_text(&mut child, &format!("SIZE={columns}x{high}."));
    }
    close(child);
}

#[test]
fn a_new_size_shows_no_line_twice() {
    let mut child = node(
        "for (let i = 1; i <= 18; i++) console.log('line ' + i + '.'); \
         process.stdout.write('END'); setInterval(() => {}, 1000);",
    );
    wait_for_text(&mut child, "END");
    let mut expected: Vec<String> = (1..=18).map(|line| format!("line {line}.")).collect();
    expected.push(String::from("END"));
    for (columns, high) in [(100, 10), (60, 10), (60, 14), (90, 11)] {
        child.resize(TerminalSize::new(columns, high)).expect("resize");
        // Time for the redraw of a console that sends one; what comes later is not looked at.
        for _ in 0..50 {
            child.poll().expect("poll");
            thread::park_timeout(TICK);
        }
        let mut shown = rows(&child);
        shown.retain(|row| !row.is_empty());
        assert_eq!(shown, expected, "{columns}x{high}");
    }
    close(child);
}

/// Lines longer than the pane wrap at every width, whether the console sends them again or not.
#[test]
fn a_new_size_keeps_the_text_of_long_lines() {
    let mut child = node(
        "for (let i = 1; i <= 4; i++) console.log(`<${i}` + String(i).repeat(130) + '>'); \
         process.stdout.write('END'); setInterval(() => {}, 1000);",
    );
    wait_for_text(&mut child, "END");
    let mut expected: String =
        (1..=4).map(|line| format!("<{line}{}>", line.to_string().repeat(130))).collect();
    expected.push_str("END");
    for columns in [100, 60, 140, 90] {
        child.resize(TerminalSize::new(columns, 12)).expect("resize");
        for _ in 0..50 {
            child.poll().expect("poll");
            thread::park_timeout(TICK);
        }
        let shown = rows(&child);
        assert_eq!(shown.concat(), expected, "{columns} columns: {shown:#?}");
    }
    close(child);
}

#[test]
fn a_question_is_answered_once() {
    let mut child = node(
        "process.stdin.setRawMode(true); let got = ''; \
         process.stdin.on('data', (part) => { got += part; }); process.stdout.write('\\x1b[6n'); \
         setTimeout(() => { console.log('ANSWERS=' + got.split('R').length + '.'); \
           process.exit(0); }, 1000);",
    );
    wait_for_text(&mut child, "ANSWERS=");
    // One answer splits the text in two.
    assert_eq!(number(&child, "ANSWERS"), 2);
    assert_eq!(wait_for_exit(&mut child), Some(0));
}

#[test]
fn ctrl_c_reaches_the_child_and_not_this_process() {
    let mut child = node(
        "process.on('SIGINT', () => { console.log('INTERRUPTED'); process.exit(5); }); \
         console.log('READY'); setInterval(() => {}, 1000);",
    );
    wait_for_text(&mut child, "READY");
    child.write_input(b"\x03").expect("input");
    // A test process that got it too would have ended before this.
    assert_eq!(wait_for_exit(&mut child), Some(5));
    assert!(screen_text(&child).contains("INTERRUPTED"));
}

/// Starts two processes, one of them detached from the console, and prints all three numbers.
const FAMILY: &str = "const { spawn } = require('child_process'); \
    const idle = ['-e', 'setInterval(() => {}, 1000)']; \
    const one = spawn(process.execPath, idle, { stdio: 'ignore' }); \
    const two = spawn(process.execPath, idle, { stdio: 'ignore', detached: true }); \
    console.log('ONE=' + one.pid + '. TWO=' + two.pid + '. SELF=' + process.pid + '.');";

#[test]
fn closing_a_pane_ends_what_its_child_started() {
    // The second child ignores the close event, so it has to be killed.
    for extra in ["", " process.on('SIGHUP', () => {}); setInterval(() => {}, 1000);"] {
        let mut child = node(&format!("{FAMILY}{extra}"));
        wait_for_text(&mut child, "SELF=");
        let pids = ["ONE", "TWO", "SELF"].map(|name| number(&child, name));
        assert!(pids.iter().all(|pid| is_running(*pid)), "all three run before the close");
        close(child);
        pids.into_iter().for_each(assert_gone);
    }
}

#[test]
fn a_child_that_ends_takes_what_it_started_with_it() {
    let mut child = node(&format!("{FAMILY} process.exit(0);"));
    assert_eq!(wait_for_exit(&mut child), Some(0));
    let pids = ["ONE", "TWO"].map(|name| number(&child, name));
    pids.into_iter().for_each(assert_gone);
}

#[test]
fn a_silent_pane_closes() {
    let mut child = node("console.log('PID=' + process.pid + '.'); setInterval(() => {}, 1000);");
    wait_for_text(&mut child, "PID=");
    let pid = number(&child, "PID");
    // The reader has nothing to read for a while, as in a pane that waits for a key.
    thread::park_timeout(Duration::from_millis(300));
    close(child);
    assert_gone(pid);
}

#[test]
fn a_pane_with_unread_output_closes() {
    let mut child =
        node("console.log('PID=' + process.pid + '.'); for (;;) console.log('x'.repeat(90));");
    poll_until(&mut child, "PID=", |child| {
        rows(child).iter().any(|row| row.starts_with("PID=")) || child.snapshot().output_bytes > 0
    });
    // Nobody reads from here on, so the pipe fills while the child keeps writing.
    thread::park_timeout(Duration::from_millis(300));
    close(child);
}
