//! Bounded mouse and resize record decoding.

use core::fmt;

use sytui_protocol::Modifiers;

use crate::TerminalSize;

/// Mouse button identified by a terminal report.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum MouseButton {
    /// Primary button/contact.
    Primary,
    /// Auxiliary middle button.
    Middle,
    /// Secondary button.
    Secondary,
    /// A motion or release report without a button owner.
    None,
}

/// Mouse action represented by one report.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum MouseAction {
    /// Button/contact pressed.
    Press,
    /// Button/contact released.
    Release,
    /// Motion with no button transition.
    Motion,
    /// Wheel movement encoded in the button field.
    Wheel { delta: i8 },
}

/// One bounded mouse report in zero-based cell coordinates.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct MouseEvent {
    /// Button or contact owner.
    pub button: MouseButton,
    /// Semantic action.
    pub action: MouseAction,
    /// Zero-based column.
    pub column: u16,
    /// Zero-based row.
    pub row: u16,
    /// Whether the report carries the terminal motion bit.
    pub motion: bool,
    /// Modifier bits carried by an SGR/X10 report.
    pub modifiers: Modifiers,
}

/// Errors returned by bounded mouse/resize decoders.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RecordParseError {
    /// No bytes were supplied.
    Empty,
    /// The record exceeded the bounded parser input.
    TooLong,
    /// The sequence is not a supported mouse or resize record.
    Unsupported,
    /// A numeric field was malformed or outside the terminal coordinate bound.
    InvalidValue,
}

impl fmt::Display for RecordParseError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::Empty => "terminal record is empty",
            Self::TooLong => "terminal record exceeds the bounded input size",
            Self::Unsupported => "terminal record sequence is unsupported",
            Self::InvalidValue => "terminal record contains an invalid value",
        })
    }
}

impl std::error::Error for RecordParseError {}

/// Decode an SGR (1006) or legacy X10 mouse record.
///
/// # Errors
///
/// Returns an error when `bytes` is empty, too long, or malformed.
pub fn parse_mouse(bytes: &[u8]) -> Result<MouseEvent, RecordParseError> {
    if bytes.is_empty() {
        return Err(RecordParseError::Empty);
    }
    if bytes.len() > 64 {
        return Err(RecordParseError::TooLong);
    }
    if bytes.starts_with(b"\x1b[<") {
        return parse_sgr_mouse(bytes);
    }
    if bytes.starts_with(b"\x1b[M") {
        return parse_x10_mouse(bytes);
    }
    Err(RecordParseError::Unsupported)
}

/// Decode the standard terminal resize response `CSI 8 ; rows ; columns t`.
///
/// # Errors
///
/// Returns an error when `bytes` is empty, too long, or malformed.
pub fn parse_resize(bytes: &[u8]) -> Result<TerminalSize, RecordParseError> {
    if bytes.is_empty() {
        return Err(RecordParseError::Empty);
    }
    if bytes.len() > 32 {
        return Err(RecordParseError::TooLong);
    }
    let body = bytes
        .strip_prefix(b"\x1b[8;")
        .and_then(|value| value.strip_suffix(b"t"))
        .ok_or(RecordParseError::Unsupported)?;
    let mut fields = body.split(|byte| *byte == b';');
    let rows = parse_u16(fields.next().ok_or(RecordParseError::InvalidValue)?)?;
    let columns = parse_u16(fields.next().ok_or(RecordParseError::InvalidValue)?)?;
    if fields.next().is_some() || columns == 0 || rows == 0 {
        return Err(RecordParseError::InvalidValue);
    }
    Ok(TerminalSize::new(columns, rows))
}

fn parse_sgr_mouse(bytes: &[u8]) -> Result<MouseEvent, RecordParseError> {
    let release = bytes.last().copied().ok_or(RecordParseError::Empty)?;
    if !matches!(release, b'M' | b'm') {
        return Err(RecordParseError::Unsupported);
    }
    let body = bytes
        .strip_prefix(b"\x1b[<")
        .and_then(|value| value.get(..value.len().saturating_sub(1)))
        .ok_or(RecordParseError::Unsupported)?;
    let mut fields = body.split(|byte| *byte == b';');
    let code = parse_u16(fields.next().ok_or(RecordParseError::InvalidValue)?)?;
    let column = parse_u16(fields.next().ok_or(RecordParseError::InvalidValue)?)?;
    let row = parse_u16(fields.next().ok_or(RecordParseError::InvalidValue)?)?;
    if fields.next().is_some() || column == 0 || row == 0 {
        return Err(RecordParseError::InvalidValue);
    }
    let column = column - 1;
    let row = row - 1;
    let motion = code & 32 != 0;
    let wheel = code & 64 != 0;
    let button_code = code & 3;
    let button = match button_code {
        0 => MouseButton::Primary,
        1 => MouseButton::Middle,
        2 => MouseButton::Secondary,
        _ => MouseButton::None,
    };
    let action = if wheel {
        MouseAction::Wheel { delta: if code & 1 == 0 { 1 } else { -1 } }
    } else if release == b'm' || button_code == 3 {
        MouseAction::Release
    } else if motion {
        MouseAction::Motion
    } else {
        MouseAction::Press
    };
    Ok(MouseEvent { button, action, column, row, motion, modifiers: mouse_modifiers(code) })
}

fn parse_x10_mouse(bytes: &[u8]) -> Result<MouseEvent, RecordParseError> {
    if bytes.len() != 6 {
        return Err(RecordParseError::InvalidValue);
    }
    let code = bytes[3].checked_sub(32).ok_or(RecordParseError::InvalidValue)?;
    let column = bytes[4].checked_sub(33).ok_or(RecordParseError::InvalidValue)?;
    let row = bytes[5].checked_sub(33).ok_or(RecordParseError::InvalidValue)?;
    let motion = code & 32 != 0;
    let button_code = code & 3;
    let button = match button_code {
        0 => MouseButton::Primary,
        1 => MouseButton::Middle,
        2 => MouseButton::Secondary,
        _ => MouseButton::None,
    };
    let action = if button_code == 3 {
        MouseAction::Release
    } else if motion {
        MouseAction::Motion
    } else {
        MouseAction::Press
    };
    Ok(MouseEvent {
        button,
        action,
        column: u16::from(column),
        row: u16::from(row),
        motion,
        modifiers: mouse_modifiers(u16::from(code)),
    })
}

fn mouse_modifiers(code: u16) -> Modifiers {
    let mut bits = 0;
    if code & 4 != 0 {
        bits |= Modifiers::SHIFT;
    }
    if code & 8 != 0 {
        bits |= Modifiers::ALT;
    }
    if code & 16 != 0 {
        bits |= Modifiers::CONTROL;
    }
    Modifiers::new(bits).unwrap_or_else(|_| Modifiers::empty())
}

fn parse_u16(bytes: &[u8]) -> Result<u16, RecordParseError> {
    if bytes.is_empty() || bytes.iter().any(|byte| !byte.is_ascii_digit()) {
        return Err(RecordParseError::InvalidValue);
    }
    let mut value = 0u16;
    for byte in bytes {
        value = value
            .checked_mul(10)
            .and_then(|value| value.checked_add(u16::from(byte - b'0')))
            .ok_or(RecordParseError::InvalidValue)?;
    }
    Ok(value)
}
