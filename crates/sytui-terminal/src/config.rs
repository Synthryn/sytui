//! The only module of this crate that reads the process environment.
#![expect(
    clippy::disallowed_methods,
    reason = "The terminal capability boundary is the sole owner of ambient process environment evidence."
)]

/// A Windows console sets no `TERM`. Every build with a ConPTY takes these sequences and 24-bit
/// colour; a shell that sets `TERM` itself keeps its own answer.
#[cfg(windows)]
const WINDOWS_CONSOLE_TERM: &str = "xterm-256color";

#[cfg(windows)]
fn console_sets_no_term() -> bool {
    std::env::var_os("TERM").is_none_or(|term| term.is_empty())
}

#[cfg(any(unix, windows))]
pub(crate) fn term() -> Option<String> {
    #[cfg(windows)]
    if console_sets_no_term() {
        return Some(WINDOWS_CONSOLE_TERM.to_owned());
    }
    std::env::var("TERM").ok()
}

#[cfg(any(unix, windows))]
pub(crate) fn color_terminal() -> Option<String> {
    #[cfg(windows)]
    if console_sets_no_term() && std::env::var_os("COLORTERM").is_none_or(|value| value.is_empty())
    {
        return Some("truecolor".to_owned());
    }
    std::env::var("COLORTERM").ok()
}

/// The program between this process and the screen, where it decides the colour depth.
#[cfg(any(unix, windows))]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ColorHost {
    /// GNU screen passes on the outer terminal's `COLORTERM` but not its colours.
    GnuScreen,
    /// Windows Terminal announces itself with `WT_SESSION`, also to programs inside WSL.
    WindowsTerminal,
    Other,
}

#[cfg(any(unix, windows))]
pub(crate) fn color_host() -> ColorHost {
    let present = |name| std::env::var_os(name).is_some_and(|value| !value.is_empty());
    if present("STY") {
        ColorHost::GnuScreen
    } else if present("WT_SESSION") {
        ColorHost::WindowsTerminal
    } else {
        ColorHost::Other
    }
}

/// `SYTUI_SHIFT_CLICK=1`: the app takes Shift+click from the terminal.
pub(crate) fn shift_click_reported() -> bool {
    std::env::var_os("SYTUI_SHIFT_CLICK").is_some_and(|value| value == "1")
}

/// A locale is declared by `LC_ALL`, `LC_CTYPE` or `LANG`, in that order of precedence.
#[cfg(any(unix, windows))]
pub(crate) fn locale_declared() -> bool {
    std::env::var_os("LC_ALL")
        .or_else(|| std::env::var_os("LC_CTYPE"))
        .or_else(|| std::env::var_os("LANG"))
        .is_some_and(|locale| !locale.is_empty())
}
