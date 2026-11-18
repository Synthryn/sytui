use super::{
    InputEvent, InputReplyKind, KITTY_KEYBOARD_DISABLE, KITTY_KEYBOARD_ENABLE,
    KITTY_KEYBOARD_QUERY, KITTY_KEYBOARD_RESET, KeyboardFlags, KeyboardProbeError,
    KeyboardProbeReply, KeyboardProtocol, KeyboardProtocolVersion, MAX_KEYBOARD_PROBE_REPLY_BYTES,
    TerminalInputEvent,
};

/// Encode an accepted Kitty enhancement flag set as a push sequence.
#[must_use]
pub fn encode_keyboard_flags(flags: KeyboardFlags) -> Vec<u8> {
    let bits = flags.supported().bits();
    let mut query = Vec::with_capacity(8);
    query.extend_from_slice(b"\x1b[>");
    query.extend_from_slice(bits.to_string().as_bytes());
    query.push(b'u');
    query
}

/// Return the exact all-enhancements activation sequence.
#[must_use]
pub const fn kitty_keyboard_enable() -> &'static [u8] {
    KITTY_KEYBOARD_ENABLE
}

/// Return the exact known-reset activation sequence.
#[must_use]
pub const fn kitty_keyboard_disable() -> &'static [u8] {
    KITTY_KEYBOARD_DISABLE
}

/// Return the exact stack-pop restoration sequence.
#[must_use]
pub const fn kitty_keyboard_reset() -> &'static [u8] {
    KITTY_KEYBOARD_RESET
}

/// Parse a keyboard capability query reply from a dispatched terminal record.
///
/// # Errors
///
/// Returns [`KeyboardProbeError::MalformedReply`] when the record is not a CSI
/// `u` reply with one bounded decimal flag field.
pub fn parse_keyboard_probe_reply(
    record: &TerminalInputEvent,
) -> Result<KeyboardProbeReply, KeyboardProbeError> {
    let InputEvent::Reply { kind, command, payload } = &record.event else {
        return Err(KeyboardProbeError::MalformedReply);
    };
    if *kind != InputReplyKind::Csi || command != "u" {
        return Err(KeyboardProbeError::MalformedReply);
    }
    parse_keyboard_probe_payload(payload)
}

/// Compatibility spelling for [`parse_keyboard_probe_reply`].
///
/// # Errors
///
/// Returns the same error as [`parse_keyboard_probe_reply`].
pub fn parse_kitty_keyboard_reply(
    record: &TerminalInputEvent,
) -> Result<KeyboardProbeReply, KeyboardProbeError> {
    parse_keyboard_probe_reply(record)
}

/// Compatibility spelling for [`parse_keyboard_probe_reply`].
///
/// # Errors
///
/// Returns the same error as [`parse_keyboard_probe_reply`].
pub fn parse_keyboard_reply(
    record: &TerminalInputEvent,
) -> Result<KeyboardProbeReply, KeyboardProbeError> {
    parse_keyboard_probe_reply(record)
}

/// Parse the bounded payload from an already-correlated reply event.
///
/// # Errors
///
/// Returns [`KeyboardProbeError::MalformedReply`] when the payload is empty or
/// non-decimal, [`KeyboardProbeError::ReplyTooLong`] when it exceeds the
/// bounded reply size, or [`KeyboardProbeError::InvalidFlags`] when it does
/// not fit the wire flag representation.
#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub fn parse_keyboard_probe_payload(
    payload: &str,
) -> Result<KeyboardProbeReply, KeyboardProbeError> {
    if payload.is_empty() {
        return Err(KeyboardProbeError::MalformedReply);
    }
    if payload.len() > MAX_KEYBOARD_PROBE_REPLY_BYTES {
        return Err(KeyboardProbeError::ReplyTooLong);
    }
    if !payload.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(KeyboardProbeError::MalformedReply);
    }
    let value = payload.parse::<u16>().map_err(|_| KeyboardProbeError::InvalidFlags)?;
    let reported_flags = KeyboardFlags::new(value);
    Ok(KeyboardProbeReply {
        protocol: KeyboardProtocol::Kitty,
        version: KeyboardProtocolVersion::KITTY,
        flags: reported_flags.supported(),
        reported_flags,
    })
}

/// Compatibility spelling for [`parse_keyboard_probe_payload`].
///
/// # Errors
///
/// Returns the same bounded parsing error as [`parse_keyboard_probe_payload`].
pub fn parse_keyboard_probe_reply_payload(
    payload: &str,
) -> Result<KeyboardProbeReply, KeyboardProbeError> {
    parse_keyboard_probe_payload(payload)
}

/// Compatibility spelling for [`parse_keyboard_probe_payload`].
///
/// # Errors
///
/// Returns the same bounded parsing error as [`parse_keyboard_probe_payload`].
pub fn parse_keyboard_reply_payload(
    payload: &str,
) -> Result<KeyboardProbeReply, KeyboardProbeError> {
    parse_keyboard_probe_payload(payload)
}

/// Return the fixed Kitty keyboard capability query.
#[must_use]
pub const fn keyboard_probe_query() -> &'static [u8] {
    KITTY_KEYBOARD_QUERY
}

/// Compatibility spelling for [`keyboard_probe_query`].
#[must_use]
pub const fn kitty_keyboard_query() -> &'static [u8] {
    KITTY_KEYBOARD_QUERY
}
