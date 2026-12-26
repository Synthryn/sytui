#![cfg(unix)]
#![expect(
    clippy::expect_used,
    reason = "The PTY environment fixture uses immediate-failure setup assertions."
)]

use std::{env, path::Path};

use sytui_terminal::{
    ChildPty, ChildPtyOptions, ChildPtyState, PhysicalTerminal, TerminalColorDepth, TerminalSize,
};

#[test]
#[ignore = "launched in an isolated child PTY by the outer probe tests"]
fn physical_terminal_probe_child_truecolor() {
    physical_terminal_probe_child_for(TerminalColorDepth::TrueColor);
}

fn physical_terminal_probe_child_for(expected: TerminalColorDepth) {
    let terminal = PhysicalTerminal::open().expect("physical PTY terminal");
    assert_eq!(terminal.observation().capabilities.color_depth, expected);
}

fn shell_quote(path: &Path) -> String {
    format!("'{}'", path.to_string_lossy().replace('\'', "'\\''"))
}

fn run_color_probe(expected: &str, no_color: Option<&str>) {
    let executable = shell_quote(&env::current_exe().expect("current test executable"));
    let no_color =
        no_color.map_or_else(|| String::from("-u NO_COLOR"), |value| format!("NO_COLOR={value}"));
    let script = format!(
        "exec env {no_color} TERM=xterm-256color COLORTERM=truecolor {executable} --ignored --exact physical_terminal_probe_child_{expected} --nocapture"
    );
    let mut options = ChildPtyOptions::new("sh", TerminalSize::new(80, 8));
    options.command.args = vec![String::from("-c"), script];
    let mut child = ChildPty::spawn(options).expect("probe child PTY");
    let result = child.wait();
    assert!(result.is_ok(), "probe child failed: {result:?}\n{}", child.model().text());
    let snapshot = result.expect("probe child completion");
    assert_eq!(snapshot.state, ChildPtyState::Exited);
    assert!(snapshot.exit.is_some_and(|exit| exit.success()));
}

/// `NO_COLOR` is a preference the application may outrank, not a limit of the terminal.
#[test]
fn no_color_does_not_change_the_reported_terminal_depth() {
    for no_color in [None, Some(""), Some("1")] {
        run_color_probe("truecolor", no_color);
    }
}
