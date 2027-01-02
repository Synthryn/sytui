//! The only module of this crate that reads the process environment.
//!
//! The host hands the renderer choice and the log setting over as [`SessionSettings`]: the
//! TypeScript side owns `SYTUI_RENDERER` and `SYTUI_LOG` and merges them with the app's
//! configuration, so this crate never reads either variable. What remains here are the terminal
//! standards and the user-facing `SYTUI_GRAPHICS` and `SYTUI_IMAGE_COLOR_SPACE` variables.
#![expect(
    clippy::disallowed_methods,
    reason = "This module is the crate's single environment boundary; the terminal owner snapshots route markers once at construction."
)]

use std::ffi::OsString;

pub use crate::terminal::SplitFooterSettings;

/// The renderer the user chose, as configuration from the host.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Renderer {
    /// Use the best route the terminal proves.
    #[default]
    Auto,
    /// Force the cell renderer.
    Cell,
    /// Opt in to Kitty graphics behind a multiplexer.
    Kitty,
}

impl Renderer {
    /// `cell` and `kitty` select a renderer; anything else leaves the choice to the terminal.
    #[must_use]
    pub fn from_setting(setting: Option<&str>) -> Self {
        match setting {
            Some("cell") => Self::Cell,
            Some("kitty") => Self::Kitty,
            _ => Self::Auto,
        }
    }
}

/// What the host lets pixels do where Kitty graphics show them.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct PixelSettings {
    /// Draw every glyph with the terminal's own font: boxes, borders and images stay pixels, all
    /// text stays cells.
    pub terminal_text: bool,
    /// Solve layout in fractions of a device pixel where pixels draw the text, not in cells.
    pub pixel_layout: bool,
}

/// Settings the host passes when it creates a session.
#[derive(Debug, Clone, Default)]
pub struct SessionSettings {
    /// Renderer the user chose.
    pub renderer: Renderer,
    /// `<level>[,file=<path>]`; unset or `off` disables diagnostics.
    pub log: Option<String>,
    /// Set when the terminal is a split footer on the main screen.
    pub split_footer: Option<SplitFooterSettings>,
    /// What pixels may draw where Kitty graphics show pixel surfaces.
    pub pixels: PixelSettings,
    /// A headless session lays frames out for pictures it never draws.
    pub preview_picture_layout: bool,
}

/// A variable is set to a non-empty value.
pub(crate) fn is_present(name: &str) -> bool {
    std::env::var_os(name).is_some_and(|value| !value.is_empty())
}

/// The locale of the user's text, by the first of `LC_ALL`, `LC_CTYPE` and `LANG` that is set.
pub(crate) fn locale() -> Option<String> {
    ["LC_ALL", "LC_CTYPE", "LANG"]
        .into_iter()
        .find_map(|name| std::env::var(name).ok().filter(|value| !value.is_empty()))
}

/// `SYTUI_GRAPHICS=kitty`: the user declares that the terminal behind tmux shows Kitty graphics.
pub(crate) fn graphics_kitty_opt_in() -> bool {
    std::env::var_os("SYTUI_GRAPHICS").is_some_and(|value| value == "kitty")
}

/// `SYTUI_FILE_LINKS=1`: links may name local files.
pub(crate) fn file_links_opt_in() -> bool {
    std::env::var_os("SYTUI_FILE_LINKS").is_some_and(|value| value == "1")
}

/// `SYTUI_HIDDEN_TEXT=1`: the words of pictures of text are put into the cells under them.
pub(crate) fn hidden_text_opt_in() -> bool {
    std::env::var_os("SYTUI_HIDDEN_TEXT").is_some_and(|value| value == "1")
}

/// Whether the tmux server around this process carries images to the terminals attached to it, or
/// what stands in the way; `None` when it does not say.
pub(crate) fn tmux_graphics() -> Option<Result<(), &'static str>> {
    let pane = std::env::var("TMUX_PANE").ok();
    sytui_terminal::tmux_graphics(&std::env::var("TMUX").ok()?, pane.as_deref())
}

/// What the tmux server around this process threw away for each terminal that shows this pane.
pub(crate) fn tmux_discards() -> Option<Vec<sytui_terminal::TmuxClientDiscards>> {
    let pane = std::env::var("TMUX_PANE").ok();
    sytui_terminal::tmux_discards(&std::env::var("TMUX").ok()?, pane.as_deref())
}

/// `SYTUI_IMAGE_COLOR_SPACE`: `srgb` or `display-p3`.
pub(crate) fn image_color_space_setting() -> Option<String> {
    std::env::var("SYTUI_IMAGE_COLOR_SPACE").ok()
}

/// How long restoring the terminal at exit waits with zero bytes drained; every drained byte renews
/// the wait. `SYTUI_WRITE_RETRY_MS` shortens it but never lengthens it: the host thread waits for
/// the restore, so a longer window would hold the exit and every signal with it.
pub(crate) fn write_retry_deadline_ms() -> u64 {
    static VALUE: std::sync::OnceLock<u64> = std::sync::OnceLock::new();
    *VALUE.get_or_init(|| {
        write_retry_setting()
            .unwrap_or(DEFAULT_WRITE_RETRY_DEADLINE_MS)
            .min(DEFAULT_WRITE_RETRY_DEADLINE_MS)
    })
}

/// Default no-progress window at exit: long enough to ride out a loaded host or a slow remote
/// link, short enough that quitting with a stopped terminal stays prompt.
const DEFAULT_WRITE_RETRY_DEADLINE_MS: u64 = 1_500;

/// How long an ordinary write (frame, probe, setup or control) waits for a terminal that takes no
/// byte. A stopped terminal pauses the picture and never ends the run: the write goes on where it
/// stopped, and disposal ends it. `SYTUI_WRITE_RETRY_MS` puts a deadline back for a host that
/// wants one.
pub(crate) fn frame_write_deadline_ms() -> u64 {
    static VALUE: std::sync::OnceLock<u64> = std::sync::OnceLock::new();
    *VALUE.get_or_init(|| write_retry_setting().unwrap_or(NO_DEADLINE_MS))
}

/// A year: past any run, and still an instant the monotonic clock can hold.
const NO_DEADLINE_MS: u64 = 365 * 24 * 60 * 60 * 1_000;

fn write_retry_setting() -> Option<u64> {
    std::env::var("SYTUI_WRITE_RETRY_MS").ok()?.trim().parse().ok()
}

pub(crate) fn terminal_program() -> Option<String> {
    std::env::var("TERM_PROGRAM").ok()
}

pub(crate) fn term() -> Option<String> {
    // A Windows console sets no `TERM`, and it takes the sequences.
    #[cfg(windows)]
    if std::env::var_os("TERM").is_none_or(|term| term.is_empty()) {
        return Some("xterm-256color".to_owned());
    }
    std::env::var("TERM").ok()
}

/// Whether the environment names a terminal that draws Kitty graphics, as the host reads it.
pub(crate) fn names_picture_terminal() -> bool {
    let version = std::env::var("TERM_PROGRAM_VERSION").ok();
    picture_terminal(
        terminal_program().as_deref(),
        version.as_deref(),
        term().as_deref(),
        is_present,
    )
}

fn picture_terminal(
    program: Option<&str>,
    program_version: Option<&str>,
    term: Option<&str>,
    present: impl FnMut(&str) -> bool,
) -> bool {
    match program.map(str::to_ascii_lowercase).as_deref() {
        Some("ghostty" | "wezterm") => true,
        Some("rex") => program_version.is_some_and(sytui_terminal::rex_draws_pictures),
        // These name themselves over markers inherited from the terminal that started them.
        Some("apple_terminal" | "iterm.app" | "rio" | "vscode" | "warpterminal" | "zed") => false,
        _ => {
            ["KITTY_WINDOW_ID", "GHOSTTY_RESOURCES_DIR", "WEZTERM_PANE", "WEZTERM_EXECUTABLE"]
                .into_iter()
                .any(present)
                || matches!(term, Some("xterm-kitty" | "xterm-ghostty" | "wezterm"))
        }
    }
}

pub(crate) fn state_home() -> Option<OsString> {
    std::env::var_os("XDG_STATE_HOME")
}

pub(crate) fn local_app_data() -> Option<OsString> {
    std::env::var_os("LOCALAPPDATA")
}

pub(crate) fn home() -> Option<OsString> {
    std::env::var_os("HOME")
}

/// A variable the test processes use to tell a spawned child from the parent run.
#[cfg(test)]
pub(crate) fn test_variable(name: &str) -> Option<OsString> {
    std::env::var_os(name)
}

/// Whether input records carry their arrival time. In-process tests inject the probe clock, so
/// only a test child that measures real time stamps them.
pub(crate) fn input_arrival_stamped() -> bool {
    #[cfg(test)]
    return test_variable("SYTUI_TEST_REAL_CLOCK").is_some();
    #[cfg(not(test))]
    true
}

#[cfg(test)]
mod tests {
    use super::picture_terminal;

    #[test]
    fn only_a_named_picture_terminal_is_taken_for_one() {
        let none = |_: &str| false;
        let kitty_marker = |name: &str| name == "KITTY_WINDOW_ID";
        let xterm = Some("xterm-256color");
        assert!(!picture_terminal(None, None, xterm, none));
        assert!(picture_terminal(None, None, Some("xterm-kitty"), none));
        assert!(picture_terminal(Some("WezTerm"), None, xterm, none));
        assert!(picture_terminal(Some("tmux"), Some("3.7"), Some("screen"), kitty_marker));
        assert!(!picture_terminal(Some("vscode"), None, xterm, kitty_marker));
        assert!(picture_terminal(Some("rex"), Some("1.0.1"), xterm, none));
        assert!(!picture_terminal(Some("rex"), Some("1.0.0"), xterm, kitty_marker));
        assert!(!picture_terminal(Some("rex"), None, xterm, none));
    }
}
