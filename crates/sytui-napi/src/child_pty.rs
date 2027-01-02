//! Node-API handle for one embedded child process on its own PTY.
//!
//! The child's bytes go through the Rust VT parser into a cell model and never reach the parent
//! terminal; the host reads only the drawable projection of that model.

use std::time::{Duration, Instant};

use napi::bindgen_prelude::Buffer;
use napi_derive::napi;
use sytui_native_session::terminal::{
    ChildPty, ChildPtyError, ChildPtyOptions, ChildPtyState, ChildScreenView, TerminalSize,
};

/// What to run and how big its terminal is.
#[napi(object)]
#[derive(Debug)]
pub struct NativeChildPtyOptions {
    /// Executable path or name; it is never passed through a shell.
    pub executable: String,
    /// Direct arguments.
    pub args: Vec<String>,
    /// Working directory; the parent's when absent.
    pub cwd: Option<String>,
    /// Cells wide.
    pub columns: u32,
    /// Cells high.
    pub rows: u32,
}

/// Lifecycle after one poll.
#[napi(object)]
#[derive(Debug)]
pub struct NativeChildPtyStatus {
    /// `running`, `exited`, `failed` or `closed`.
    pub state: String,
    /// Whether the screen changed since the previous poll.
    pub changed: bool,
    /// Exit code, when the child exited by itself.
    pub exit_code: Option<i32>,
    /// Terminating signal, when a signal ended the child.
    pub signal: Option<i32>,
    /// Failure text for a `failed` child.
    pub error: Option<String>,
    /// The newest window title the child set since the previous poll.
    pub title: Option<String>,
    /// The newest text the child asked to put on the clipboard since the previous poll.
    pub clipboard: Option<String>,
    /// The child asked to copy a text over the limit since the previous poll.
    pub clipboard_refused: bool,
    /// How often the child rang the bell since the previous poll.
    pub bells: u32,
}

/// A resolved style of the child screen.
#[expect(clippy::struct_excessive_bools, reason = "each flag is an independent SGR attribute")]
#[napi(object)]
#[derive(Debug)]
pub struct NativeChildStyle {
    /// `default`, an ANSI colour name or `#rrggbb`.
    pub foreground: String,
    /// `default`, an ANSI colour name or `#rrggbb`.
    pub background: String,
    /// Bold weight.
    pub bold: bool,
    /// Faint intensity.
    pub dim: bool,
    /// Italic slant.
    pub italic: bool,
    /// Single underline on the cell.
    pub underline: bool,
    /// Line through the text.
    pub strikethrough: bool,
    /// Swapped colours.
    pub inverse: bool,
}

/// Adjacent cells of one row that share a style.
#[napi(object)]
#[derive(Debug)]
pub struct NativeChildRun {
    /// Display text.
    pub text: String,
    /// Index into the screen's styles.
    pub style: u32,
}

/// The drawable child screen and the input modes the child asked for.
#[expect(clippy::struct_excessive_bools, reason = "each flag is an independent terminal mode")]
#[napi(object)]
#[derive(Debug)]
pub struct NativeChildScreen {
    /// Cells wide.
    pub columns: u32,
    /// Cells high.
    pub rows: u32,
    /// Rows of history above the live screen.
    pub history_rows: u32,
    /// Rows that went into the history so far, with those it has dropped since.
    pub scrolled_off: i64,
    /// How many rows of the history the view is scrolled back by.
    pub scrolled_rows: u32,
    /// Cursor row, when the cursor is visible.
    pub cursor_row: Option<u32>,
    /// Cursor column, when the cursor is visible.
    pub cursor_column: Option<u32>,
    /// Whether the alternate screen is showing.
    pub alternate: bool,
    /// Application cursor keys.
    pub application_cursor: bool,
    /// Pastes arrive wrapped in `ESC [200~` ... `ESC [201~` (mode 2004).
    pub bracketed_paste: bool,
    /// Pointer reporting: 0 off, 1000, 1002 or 1003.
    pub mouse: u32,
    /// SGR pointer encoding.
    pub mouse_sgr: bool,
    /// Styles the runs refer to.
    pub styles: Vec<NativeChildStyle>,
    /// One list of runs per row.
    pub lines: Vec<Vec<NativeChildRun>>,
}

/// How long a finished child whose output is still open keeps reporting `running`. A background
/// process can hold the terminal open for ever.
const EXIT_DRAIN_LIMIT: Duration = Duration::from_millis(250);

/// One child process and its screen. Dropping or closing it ends the child and all it started.
///
/// Its `&mut self` methods are sound only because napi registers every receiver borrow at run time
/// and none of them calls back into JavaScript. Keep both true.
#[napi]
#[expect(
    missing_debug_implementations,
    reason = "a field holds a trait object or foreign handle without Debug"
)]
pub struct NativeChildPty {
    /// Absent once closed.
    inner: Option<ChildPty>,
    exit_seen: Option<Instant>,
}

#[expect(
    clippy::disallowed_methods,
    reason = "The drain limit bounds real time that a real child's output may take."
)]
fn exit_drain_over(exit_seen: &mut Option<Instant>) -> bool {
    exit_seen.get_or_insert_with(Instant::now).elapsed() >= EXIT_DRAIN_LIMIT
}

fn dimension(value: u32) -> napi::Result<u16> {
    u16::try_from(value).map_err(fail)
}

fn size(columns: u32, rows: u32) -> napi::Result<TerminalSize> {
    Ok(TerminalSize::new(dimension(columns)?, dimension(rows)?))
}

fn fail(error: impl std::fmt::Display) -> napi::Error {
    napi::Error::from_reason(error.to_string())
}

/// A write the PTY could not take yet stays queued in the owner and drains on a later poll.
fn queued(result: Result<usize, ChildPtyError>) -> napi::Result<()> {
    match result {
        Ok(_) | Err(ChildPtyError::Write(std::io::ErrorKind::WouldBlock)) => Ok(()),
        Err(error) => Err(fail(error)),
    }
}

/// Replies to the child's own questions are best effort. A child can ask and go before it reads the
/// answer; its exit is reported by a later poll, so a reply that cannot arrive is no pane failure.
fn replied(result: Result<usize, ChildPtyError>) -> napi::Result<()> {
    match result {
        Err(
            ChildPtyError::Closed
            | ChildPtyError::InputPoisoned
            | ChildPtyError::InputBackpressure { .. }
            | ChildPtyError::Write(_),
        ) => Ok(()),
        result => queued(result),
    }
}

fn index(value: usize) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}

#[napi]
#[expect(
    clippy::missing_errors_doc,
    reason = "Node-API adapter methods expose generated napi::Result errors."
)]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Node-API methods own generated Buffer arguments at the host boundary."
)]
impl NativeChildPty {
    /// Starts `options.executable` on a new PTY.
    #[napi(constructor, catch_unwind)]
    pub fn new(options: NativeChildPtyOptions) -> napi::Result<Self> {
        let mut spawn =
            ChildPtyOptions::new(options.executable, size(options.columns, options.rows)?);
        spawn.command.args = options.args;
        spawn.command.cwd = options.cwd.map(Into::into);
        Ok(Self { inner: Some(ChildPty::spawn(spawn).map_err(fail)?), exit_seen: None })
    }

    /// Consumes the child's pending output without blocking. `light_scheme` is the colour scheme
    /// the child is told when it asks; dark when absent.
    #[napi(catch_unwind)]
    pub fn poll(&mut self, light_scheme: Option<bool>) -> napi::Result<NativeChildPtyStatus> {
        let Some(inner) = self.inner.as_mut() else {
            return Ok(NativeChildPtyStatus {
                state: String::from("closed"),
                changed: false,
                exit_code: None,
                signal: None,
                error: None,
                title: None,
                clipboard: None,
                clipboard_refused: false,
                bells: 0,
            });
        };
        inner.set_light_scheme(light_scheme.unwrap_or(false));
        let progress = inner.poll().map_err(fail)?;
        let snapshot = inner.snapshot();
        let finished = matches!(
            snapshot.state,
            ChildPtyState::Exited | ChildPtyState::Failed | ChildPtyState::Closed
        );
        // The exit code can arrive before the last output, so the exit is reported once that is read.
        let exited = snapshot.exit.is_some() && (finished || exit_drain_over(&mut self.exit_seen));
        // A non-zero exit is reported as a failure by the owner; the host sees an exit and its code.
        let state = match snapshot.state {
            _ if exited => "exited",
            _ if snapshot.exit.is_some() => "running",
            ChildPtyState::Failed => "failed",
            ChildPtyState::Exited => "exited",
            ChildPtyState::Closed => "closed",
            _ => "running",
        };
        if snapshot.input_pending_bytes > 0 {
            replied(inner.drain_input())?;
        }
        let notices = inner.take_notices();
        Ok(NativeChildPtyStatus {
            state: state.to_owned(),
            changed: progress.output_bytes > 0 || progress.operations > 0,
            exit_code: snapshot.exit.and_then(|exit| exit.code),
            signal: snapshot.exit.and_then(|exit| exit.signal),
            error: snapshot
                .error
                .filter(|_| snapshot.exit.is_none())
                .map(|error| error.to_string()),
            title: notices.title,
            clipboard: notices.clipboard,
            clipboard_refused: notices.clipboard_refused,
            bells: notices.bells,
        })
    }

    /// The child's drawable screen, scrolled back by at most `scrolled_rows` of history.
    #[napi(catch_unwind)]
    pub fn screen(&self, scrolled_rows: Option<u32>) -> napi::Result<NativeChildScreen> {
        let inner = self.inner.as_ref().ok_or_else(|| fail(ChildPtyError::Closed))?;
        let scrolled = usize::try_from(scrolled_rows.unwrap_or(0)).unwrap_or(usize::MAX);
        let view = ChildScreenView::of(inner.model(), scrolled);
        Ok(NativeChildScreen {
            columns: index(view.columns),
            rows: index(view.rows),
            history_rows: index(view.history_rows),
            scrolled_off: i64::try_from(view.scrolled_off).unwrap_or(i64::MAX),
            scrolled_rows: index(view.scrolled_rows),
            cursor_row: view.cursor.map(|(row, _)| index(row)),
            cursor_column: view.cursor.map(|(_, column)| index(column)),
            alternate: view.alternate,
            application_cursor: view.modes.application_cursor,
            bracketed_paste: view.modes.bracketed_paste,
            mouse: u32::from(view.modes.mouse),
            mouse_sgr: view.modes.mouse_sgr,
            styles: view
                .styles
                .into_iter()
                .map(|style| NativeChildStyle {
                    foreground: style.foreground,
                    background: style.background,
                    bold: style.bold,
                    dim: style.dim,
                    italic: style.italic,
                    underline: style.underline,
                    strikethrough: style.strikethrough,
                    inverse: style.inverse,
                })
                .collect(),
            lines: view
                .lines
                .into_iter()
                .map(|line| {
                    line.into_iter()
                        .map(|run| NativeChildRun { text: run.text, style: index(run.style) })
                        .collect()
                })
                .collect(),
        })
    }

    /// Sets the colour scheme the child is told when it asks.
    #[napi(catch_unwind)]
    pub fn set_light_scheme(&mut self, light: bool) {
        if let Some(inner) = self.inner.as_mut() {
            inner.set_light_scheme(light);
        }
    }

    /// Writes already-encoded input bytes to the child.
    #[napi(catch_unwind)]
    pub fn write(&mut self, bytes: Buffer) -> napi::Result<()> {
        let inner = self.inner.as_mut().ok_or_else(|| fail(ChildPtyError::Closed))?;
        queued(inner.write_input(&bytes))
    }

    /// Resizes the PTY and the screen model together. A child that has ended keeps its last screen.
    #[napi(catch_unwind)]
    pub fn resize(&mut self, columns: u32, rows: u32) -> napi::Result<()> {
        let size = size(columns, rows)?;
        let Some(inner) = self.inner.as_mut() else { return Ok(()) };
        match inner.resize(size) {
            Ok(_) | Err(ChildPtyError::Closed) => Ok(()),
            Err(error) => Err(fail(error)),
        }
    }

    /// Ends the child and everything it started (a hangup or, on Windows, a close event; a kill after
    /// a grace period) and releases the PTY.
    #[napi(catch_unwind)]
    pub fn close(&mut self) {
        if let Some(inner) = self.inner.take() {
            inner.close_in_background();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{ChildPtyError, replied};
    use std::io::ErrorKind;

    #[test]
    fn a_reply_the_child_can_no_longer_read_does_not_fail_the_pane() {
        for error in [
            ChildPtyError::Closed,
            ChildPtyError::InputPoisoned,
            ChildPtyError::Write(ErrorKind::BrokenPipe),
            ChildPtyError::Write(ErrorKind::WouldBlock),
        ] {
            replied(Err(error)).expect("the reply is dropped");
        }
        assert!(replied(Err(ChildPtyError::InputLimit { actual: 2, maximum: 1 })).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn resizing_a_child_that_has_ended_keeps_its_last_screen() {
        use super::{NativeChildPty, NativeChildPtyOptions};

        let mut child = NativeChildPty::new(NativeChildPtyOptions {
            executable: String::from("/bin/sh"),
            args: vec![String::from("-c"), String::from("echo bye")],
            cwd: None,
            columns: 20,
            rows: 2,
        })
        .expect("the shell starts");
        while child.poll(None).expect("polling a live or ended child").state == "running" {
            std::thread::yield_now();
        }

        child.resize(30, 4).expect("the child has only ended");

        let screen = child.screen(None).expect("the last screen stays readable");
        assert_eq!((screen.columns, screen.rows), (20, 2));
        assert_eq!(screen.lines[0][0].text.trim_end(), "bye");
    }
}
