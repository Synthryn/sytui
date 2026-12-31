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
    /// `FORCE_COLOR=3`: the user says 24-bit colour arrives, also under GNU screen.
    ForcedTrueColor,
    Other,
}

#[cfg(any(unix, windows))]
pub(crate) fn color_host() -> ColorHost {
    let present = |name| std::env::var_os(name).is_some_and(|value| !value.is_empty());
    if std::env::var_os("FORCE_COLOR").is_some_and(|value| value == "3") {
        ColorHost::ForcedTrueColor
    } else if present("STY") {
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

/// Whether the declared locale lets the terminal show Unicode. It is declared by `LC_ALL`,
/// `LC_CTYPE` or `LANG`, in that order; one that names another character set does not.
#[cfg(any(unix, windows))]
pub(crate) fn locale_shows_unicode() -> bool {
    std::env::var_os("LC_ALL")
        .filter(|locale| !locale.is_empty())
        .or_else(|| std::env::var_os("LC_CTYPE").filter(|locale| !locale.is_empty()))
        .or_else(|| std::env::var_os("LANG"))
        .is_some_and(|locale| names_unicode(&locale.to_string_lossy()))
}

#[cfg(any(unix, windows))]
fn names_unicode(locale: &str) -> bool {
    let name = locale.split('@').next().unwrap_or_default();
    match name.split_once('.') {
        Some((_, charset)) => {
            charset.eq_ignore_ascii_case("utf-8") || charset.eq_ignore_ascii_case("utf8")
        }
        None => !matches!(name, "" | "C" | "POSIX"),
    }
}

#[cfg(all(test, any(unix, windows)))]
mod tests {
    #[test]
    fn only_a_locale_that_names_another_character_set_loses_unicode() {
        for locale in ["en_US.UTF-8", "C.utf8", "de_DE", "de_DE.UTF-8@euro"] {
            assert!(super::names_unicode(locale), "{locale}");
        }
        for locale in ["de_DE.ISO-8859-1", "ja_JP.eucJP", "C", "POSIX", ""] {
            assert!(!super::names_unicode(locale), "{locale}");
        }
    }
}
