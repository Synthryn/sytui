//! What Windows consoles sent on 2026-12-23, given to a pane: the one in Windows (10.0.26100),
//! which redraws the screen itself, and version 1.23, which passes the child's bytes on.

use super::*;

const WINDOWS_START: &str = "\x1b[?9001h\x1b[?1004h\x1b[?25l\x1b[2J\x1b[m\x1b[HREADY\
    \x1b]0;C:\\nvm4w\\nodejs\\node.exe\x07\x1b[?25h";
const NEWER_START: &str = "\x1b[1t\x1b[c\x1b[?1004h\x1b[?9001hREADY";

fn pane(size: TerminalSize) -> (ChildPty, Arc<Mutex<Vec<u8>>>) {
    let typed = Arc::new(Mutex::new(Vec::new()));
    let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
    let writer = RecordingWriter::new(Arc::clone(&typed), usize::MAX);
    let child =
        ChildPty::spawn_with(ChildPtyOptions::new("fake", size), &InputSpawner { writer, process });
    (child.expect("PTY spawn"), typed)
}

fn show(child: &mut ChildPty, output: &str) {
    let feed = child.parser.feed(output.as_bytes());
    child.apply_feed_answering(&feed).expect("console output");
}

/// Every row that has text, from the oldest of the history to the last of the screen.
fn rows(child: &ChildPty) -> Vec<String> {
    let view = crate::ChildScreenView::of(child.model(), usize::MAX);
    let live = crate::ChildScreenView::of(child.model(), 0);
    let text = |line: &Vec<crate::ChildScreenRun>| {
        line.iter().map(|run| run.text.as_str()).collect::<String>().trim_end().to_owned()
    };
    let mut rows: Vec<String> = view.lines.iter().take(view.history_rows).map(text).collect();
    rows.extend(live.lines.iter().map(text));
    rows.retain(|row| !row.is_empty());
    rows
}

/// The redraw the console in Windows sends after a new size.
fn redraw(size: TerminalSize, lines: &[String]) -> String {
    let screen: Vec<String> = (0..usize::from(size.rows))
        .map(|row| format!("{}\x1b[K", lines.get(row).map_or("", String::as_str)))
        .collect();
    let (rows, columns) = (size.rows, size.columns);
    let last = lines.len();
    format!("\x1b[?25l\x1b[8;{rows};{columns}t\x1b[H{}\x1b[{last};1H\x1b[?25h", screen.join("\r\n"))
}

#[test]
fn the_start_of_a_console_leaves_only_the_childs_text() {
    for start in [WINDOWS_START, NEWER_START] {
        let (mut child, _) = pane(TerminalSize::new(40, 10));
        show(&mut child, start);
        assert_eq!(rows(&child), ["READY"]);
        child.cancel().expect("cancel PTY");
    }
}

#[test]
fn a_question_that_reaches_the_pane_is_answered_once() {
    let (mut child, typed) = pane(TerminalSize::new(40, 10));
    // The newer console asks this itself and takes the answer; the older one asks nothing.
    show(&mut child, NEWER_START);
    assert_eq!(typed.lock().expect("typed").as_slice(), b"\x1b[?62;22c");
    child.cancel().expect("cancel PTY");

    let (mut child, typed) = pane(TerminalSize::new(40, 10));
    show(&mut child, WINDOWS_START);
    assert!(typed.lock().expect("typed").is_empty());
    child.cancel().expect("cancel PTY");
}

#[test]
fn a_redraw_after_a_new_size_shows_no_line_twice() {
    let (mut child, _) = pane(TerminalSize::new(40, 10));
    let lines: Vec<String> = (1..=25).map(|line| format!("line {line}")).collect();
    show(&mut child, &lines.join("\r\n"));
    // The console keeps the rows around its cursor, which is on the last line.
    for (columns, rows_high, kept) in [(40, 6, 6), (30, 6, 6), (30, 12, 6), (50, 8, 6)] {
        let size = TerminalSize::new(columns, rows_high);
        child.resize(size).expect("resize");
        show(&mut child, &redraw(size, &lines[lines.len() - kept..]));
        assert_eq!(rows(&child), lines, "{columns}x{rows_high}");
    }
    child.cancel().expect("cancel PTY");
}
