use super::ProbeRequest;

/// Name used by the shared dispatcher for the keyboard capability query.
pub const KEYBOARD_PROBE_NAME: &str = "input.keyboard";
/// Compatibility spelling for the enhanced keyboard probe name.
pub const ENHANCED_KEYBOARD_PROBE_NAME: &str = KEYBOARD_PROBE_NAME;
/// Query the terminal's current Kitty keyboard enhancement flags.
pub const KITTY_KEYBOARD_QUERY: &[u8] = b"\x1b[?u";
/// Compatibility spelling for the enhanced keyboard query.
pub const ENHANCED_KEYBOARD_QUERY: &[u8] = KITTY_KEYBOARD_QUERY;
/// Compatibility spelling for the fixed keyboard probe query.
pub const KITTY_KEYBOARD_PROBE_QUERY: &[u8] = KITTY_KEYBOARD_QUERY;
/// Restore the keyboard mode pushed by [`encode_keyboard_flags`].
pub const KITTY_KEYBOARD_POP: &[u8] = b"\x1b[<u";
/// Cancel a partially written Kitty control sequence without touching the
/// mode stack owned by the caller.
pub const KITTY_KEYBOARD_CANCEL: &[u8] = b"\x18";
/// Enable every Kitty keyboard enhancement understood by this boundary.
pub const KITTY_KEYBOARD_ENABLE: &[u8] = b"\x1b[>31u";
/// Push a known-reset Kitty keyboard mode.
pub const KITTY_KEYBOARD_DISABLE: &[u8] = b"\x1b[>0u";
/// Reset the active Kitty keyboard mode by popping the saved mode.
pub const KITTY_KEYBOARD_RESET: &[u8] = KITTY_KEYBOARD_POP;
/// Compatibility spelling for keyboard-mode restoration.
pub const KITTY_KEYBOARD_RESTORE: &[u8] = KITTY_KEYBOARD_POP;
/// Maximum bytes in the bounded keyboard capability query.
pub const MAX_KEYBOARD_PROBE_QUERY_BYTES: usize = 16;
/// Maximum bytes in a keyboard capability reply payload.
pub const MAX_KEYBOARD_PROBE_REPLY_BYTES: usize = 16;
/// Default deadline for a keyboard capability query.
pub const DEFAULT_KEYBOARD_PROBE_DEADLINE_MS: u64 = 250;
/// Compatibility spelling for the keyboard probe deadline.
pub const DEFAULT_ENHANCED_KEYBOARD_PROBE_DEADLINE_MS: u64 = DEFAULT_KEYBOARD_PROBE_DEADLINE_MS;
/// Resource request for the fixed keyboard capability query.
pub const KEYBOARD_PROBE_REQUEST: ProbeRequest = ProbeRequest {
    query_bytes: KITTY_KEYBOARD_QUERY.len(),
    deadline_ms: DEFAULT_KEYBOARD_PROBE_DEADLINE_MS,
    max_retries: 0,
    image_query_bytes: 0,
};
/// Compatibility spelling for the keyboard probe resource request.
pub const KITTY_KEYBOARD_PROBE_REQUEST: ProbeRequest = KEYBOARD_PROBE_REQUEST;

/// Maximum queued keyboard-mode pops retained for output retry.
pub const MAX_KEYBOARD_RESTORATION_QUERIES: usize = 64;
pub(super) const KEYBOARD_PROBE_MATCHER_PREFIX: &str = "__sytui_keyboard_probe__";
