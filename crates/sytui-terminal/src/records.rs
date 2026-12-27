//! Bounded mouse and resize record decoding.

use core::fmt;

use sytui_protocol::Modifiers;

use crate::key::mouse_button;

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
    /// Wheel movement encoded in the button field: one step on one axis.
    Wheel {
        /// Vertical steps; positive is down.
        delta: i8,
        /// Horizontal steps; positive is right.
        delta_column: i8,
    },
    /// The pointer left the window. Only terminals that report pixels say so.
    Leave,
}

impl MouseAction {
    /// The wheel step of a button code: 64/65 are up/down, 66/67 left/right.
    pub(crate) fn wheel(code: u32) -> Self {
        let step = if code & 1 == 0 { -1 } else { 1 };
        if code & 2 == 0 {
            Self::Wheel { delta: step, delta_column: 0 }
        } else {
            Self::Wheel { delta: 0, delta_column: step }
        }
    }
}

/// Wire encoding used by one mouse report.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum MouseEncoding {
    /// Classic six-byte X10 report.
    X10,
    /// SGR report with cell coordinates (mode 1006).
    Sgr,
    /// SGR report with pixel coordinates (mode 1016).
    SgrPixels,
    /// The parser could not establish the wire encoding.
    #[default]
    Unknown,
}

impl MouseEncoding {
    /// Return whether this encoding carries pixel coordinates.
    #[must_use]
    pub const fn is_pixel(self) -> bool {
        matches!(self, Self::SgrPixels)
    }

    /// Return whether this encoding carries cell coordinates.
    #[must_use]
    pub const fn is_cell(self) -> bool {
        matches!(self, Self::X10 | Self::Sgr)
    }
}

/// Coordinate unit carried by a mouse report.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum MouseCoordinateUnit {
    /// Zero-based terminal cell coordinates.
    Cell,
    /// Pixel coordinates in the terminal window.
    Pixel,
    /// Coordinate units were not proven.
    #[default]
    Unknown,
}

impl MouseCoordinateUnit {
    /// Return whether this unit is pixel-based.
    #[must_use]
    pub const fn is_pixel(self) -> bool {
        matches!(self, Self::Pixel)
    }

    /// Return whether this unit is cell-based.
    #[must_use]
    pub const fn is_cell(self) -> bool {
        matches!(self, Self::Cell)
    }
}

/// One bounded mouse report with explicit coordinate provenance.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct MouseEvent {
    /// Button or contact owner.
    pub button: MouseButton,
    /// Semantic action.
    pub action: MouseAction,
    /// Zero-based horizontal coordinate in [`Self::coordinate_unit`].
    pub column: u16,
    /// Zero-based vertical coordinate in [`Self::coordinate_unit`].
    pub row: u16,
    /// Whether the report carries the terminal motion bit.
    pub motion: bool,
    /// Modifier bits carried by an SGR/X10 report.
    pub modifiers: Modifiers,
    /// Wire encoding that produced this report.
    pub encoding: MouseEncoding,
    /// Coordinate unit proven for this report.
    pub coordinate_unit: MouseCoordinateUnit,
    /// Position inside the reported cell from its left edge, in 256ths; zero when only the cell is known.
    pub offset_column: u8,
    /// Position inside the reported cell from its top edge, in 256ths; zero when only the cell is known.
    pub offset_row: u8,
}

/// Errors returned by bounded mouse/resize decoders.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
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
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Empty => "terminal record is empty",
            Self::TooLong => "terminal record exceeds the bounded input size",
            Self::Unsupported => "terminal record sequence is unsupported",
            Self::InvalidValue => "terminal record contains an invalid value",
        })
    }
}

impl std::error::Error for RecordParseError {}

/// Decode an SGR (1006) or classic X10 mouse record.
///
/// # Errors
///
/// Returns an error when `bytes` is empty, too long, or malformed.
pub fn parse_mouse(bytes: &[u8]) -> Result<MouseEvent, RecordParseError> {
    parse_mouse_with_encoding(bytes, MouseEncoding::Sgr)
}

/// Decode a mouse record while retaining an externally established encoding.
///
/// Pixel-coordinate reports use the same SGR wire shape as cell-coordinate
/// reports, so the caller must supply [`MouseEncoding::SgrPixels`] only after
/// the active terminal mode has been acknowledged.
///
/// # Errors
///
/// Returns the same bounded decoding errors as [`parse_mouse`].
pub fn parse_mouse_with_encoding(
    bytes: &[u8],
    encoding: MouseEncoding,
) -> Result<MouseEvent, RecordParseError> {
    if bytes.is_empty() {
        return Err(RecordParseError::Empty);
    }
    if bytes.len() > 64 {
        return Err(RecordParseError::TooLong);
    }
    if bytes.starts_with(b"\x1b[<") {
        return parse_sgr_mouse(bytes, encoding);
    }
    if bytes.starts_with(b"\x1b[M") {
        return parse_x10_mouse(bytes);
    }
    Err(RecordParseError::Unsupported)
}

fn parse_sgr_mouse(bytes: &[u8], encoding: MouseEncoding) -> Result<MouseEvent, RecordParseError> {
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
    let button = if wheel { MouseButton::None } else { mouse_button(u32::from(code)) };
    let action = if wheel {
        MouseAction::wheel(u32::from(code))
    } else if motion && (release == b'M' || button_code == 3) {
        // The Windows console host ends a move with no button held in `m`.
        MouseAction::Motion
    } else if release == b'm' || button_code == 3 {
        MouseAction::Release
    } else {
        MouseAction::Press
    };
    Ok(MouseEvent {
        button,
        action,
        column,
        row,
        motion,
        modifiers: mouse_modifiers(code),
        encoding,
        coordinate_unit: if encoding.is_pixel() {
            MouseCoordinateUnit::Pixel
        } else if encoding.is_cell() {
            MouseCoordinateUnit::Cell
        } else {
            MouseCoordinateUnit::Unknown
        },
        offset_column: 0,
        offset_row: 0,
    })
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
    let button = mouse_button(u32::from(code));
    let wheel = code & 64 != 0;
    let action = if wheel {
        MouseAction::wheel(u32::from(code))
    } else if motion {
        MouseAction::Motion
    } else if button_code == 3 {
        MouseAction::Release
    } else {
        MouseAction::Press
    };
    Ok(MouseEvent {
        button: if wheel { MouseButton::None } else { button },
        action,
        column: u16::from(column),
        row: u16::from(row),
        motion,
        modifiers: mouse_modifiers(u16::from(code)),
        encoding: MouseEncoding::X10,
        coordinate_unit: MouseCoordinateUnit::Cell,
        offset_column: 0,
        offset_row: 0,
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

/// How to read pixel mouse reports (mode 1016): the cell size and the terminal's first pixel.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct MousePixels {
    /// Cell width in pixels; not zero.
    pub cell_width: u32,
    /// Cell height in pixels; not zero.
    pub cell_height: u32,
    /// Number the terminal gives the first pixel: 0 in Kitty, 1 in xterm and foot.
    pub origin: u32,
}

impl MousePixels {
    /// The cell holding a reported position and where the middle of that pixel sits inside the
    /// cell, in 256ths. The offset is never zero, which stands for "only the cell is known".
    pub(crate) fn cell(self, position: u32, size: u32) -> Option<(u16, u8)> {
        let pixel = position.saturating_sub(self.origin);
        let cell = u16::try_from(pixel.checked_div(size)?).unwrap_or(u16::MAX);
        let offset = (u64::from(pixel % size) * 2 + 1) * 128 / u64::from(size);
        Some((cell, u8::try_from(offset.max(1)).unwrap_or(u8::MAX)))
    }
}
