//! The only module of this crate that reads the process environment: the terminal standards
//! (`TERM`, `COLORTERM`, `NO_COLOR`, `LC_ALL`, `LC_CTYPE`, `LANG`) the capability probe starts from.
#![expect(
    clippy::disallowed_methods,
    reason = "The terminal capability boundary is the sole owner of ambient process environment evidence."
)]

pub(crate) fn term() -> Option<String> {
    std::env::var("TERM").ok()
}

pub(crate) fn color_terminal() -> Option<String> {
    std::env::var("COLORTERM").ok()
}

/// `NO_COLOR` is set to a non-empty value.
pub(crate) fn no_color() -> bool {
    std::env::var_os("NO_COLOR").is_some_and(|value| !value.is_empty())
}

/// A locale is declared by `LC_ALL`, `LC_CTYPE` or `LANG`, in that order of precedence.
pub(crate) fn locale_declared() -> bool {
    std::env::var_os("LC_ALL")
        .or_else(|| std::env::var_os("LC_CTYPE"))
        .or_else(|| std::env::var_os("LANG"))
        .is_some_and(|locale| !locale.is_empty())
}
