//! The variables a child inherits: what names the outer terminal goes, what names its own comes.

/// Variables that name the terminal or multiplexer the host runs in, and `SYTUI_CONSOLE`, which lets
/// other programs read the host: a SyTUI app in the child must not open itself to them by that.
pub(super) const HOST_TERMINAL_VARIABLES: [&str; 36] = [
    "TERM_PROGRAM",
    "TERM_PROGRAM_VERSION",
    "LC_TERMINAL",
    "LC_TERMINAL_VERSION",
    "TERM_SESSION_ID",
    "KONSOLE_VERSION",
    "KITTY_LISTEN_ON",
    "KITTY_INSTALLATION_DIR",
    "KITTY_WINDOW_ID",
    "KITTY_PID",
    "KITTY_PUBLIC_KEY",
    "KITTY_SHELL_INTEGRATION",
    "WEZTERM_EXECUTABLE",
    "WEZTERM_PANE",
    "WEZTERM_UNIX_SOCKET",
    "WEZTERM_CONFIG_DIR",
    "WEZTERM_CONFIG_FILE",
    "GHOSTTY_RESOURCES_DIR",
    "GHOSTTY_BIN_DIR",
    "GHOSTTY_SHELL_FEATURES",
    "ITERM_SESSION_ID",
    "WT_SESSION",
    "WT_PROFILE_ID",
    "ALACRITTY_WINDOW_ID",
    "ALACRITTY_SOCKET",
    "VTE_VERSION",
    "TMUX",
    "TMUX_PANE",
    "STY",
    "ZELLIJ",
    "ZELLIJ_SESSION_NAME",
    "REX_BLOCK",
    "REX_SERVER",
    "REX_SESSION",
    "TERMINFO",
    "SYTUI_CONSOLE",
];

/// The terminal the child does see.
pub(super) const CHILD_TERMINAL_VARIABLES: [(&str, &str); 2] =
    [("TERM", "xterm-256color"), ("COLORTERM", "truecolor")];

/// The environment block `CreateProcessW` takes: `NAME=value` strings in UTF-16, each ended by a
/// NUL, sorted by name without regard to case, and one more NUL.
///
/// Names are unique without regard to case; the last value given for one wins.
#[cfg(any(windows, test))]
pub(super) fn environment_block(
    inherited: impl IntoIterator<Item = (Vec<u16>, Vec<u16>)>,
) -> Vec<u16> {
    let wide = |text: &str| text.encode_utf16().collect::<Vec<_>>();
    let mut variables = std::collections::BTreeMap::new();
    for (name, value) in inherited {
        variables.insert(uppercase(&name), (name, value));
    }
    for name in HOST_TERMINAL_VARIABLES {
        variables.remove(&wide(name));
    }
    for (name, value) in CHILD_TERMINAL_VARIABLES {
        variables.insert(wide(name), (wide(name), wide(value)));
    }
    let mut block = Vec::new();
    for (name, value) in variables.into_values() {
        block.extend(name);
        block.push(u16::from(b'='));
        block.extend(value);
        block.push(0);
    }
    block.push(0);
    block
}

/// Uppercase one UTF-16 unit at a time, as Windows compares names: `ß` stays itself.
#[cfg(any(windows, test))]
fn uppercase(name: &[u16]) -> Vec<u16> {
    let upper = |unit: u16| {
        let mut upper = char::from_u32(u32::from(unit))?.to_uppercase();
        let first = upper.next()?;
        if upper.next().is_some() { None } else { u16::try_from(u32::from(first)).ok() }
    };
    name.iter().map(|unit| upper(*unit).unwrap_or(*unit)).collect()
}
