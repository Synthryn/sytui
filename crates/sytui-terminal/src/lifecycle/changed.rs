//! What a session has changed on the terminal beyond the modes that are simply switched off again,
//! and the bytes that put back what was there before.

use super::bidi::BIDI_LAYOUT_DISABLE;
use super::model::{LifecycleState, TerminalSession};
use crate::output::{RESET_BACKGROUND_COLOR, RESET_CURSOR_COLOR};
use crate::{TerminalIo, TerminalPlatform};

/// The changes of one moment, for something else to undo should the process die.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct ChangedSettings {
    background_set: bool,
    /// The background to write back; `None` for the configured one.
    outer_background: Option<[u8; 3]>,
    cursor_color: bool,
    /// The cursor's shape was set; within, the DECSCUSR number to write back.
    cursor_shape: Option<u8>,
    /// The Kitty keyboard flags of the program that started this one.
    key_flags: u8,
    /// Bidi was switched on, which the terminal had off.
    bidi_layout: bool,
}

impl ChangedSettings {
    /// The controls that undo the changes; empty when there are none.
    #[must_use]
    pub fn restore_bytes(self) -> Vec<u8> {
        let mut bytes = Vec::new();
        if self.background_set {
            bytes.extend(background_bytes(self.outer_background));
        }
        if self.cursor_color {
            bytes.extend_from_slice(RESET_CURSOR_COLOR);
        }
        bytes.extend(self.cursor_shape.into_iter().flat_map(cursor_shape_bytes));
        if self.key_flags != 0 {
            bytes.extend_from_slice(format!("\x1b[={};1u", self.key_flags).as_bytes());
        }
        if self.bidi_layout {
            bytes.extend_from_slice(BIDI_LAYOUT_DISABLE);
        }
        bytes
    }
}

/// Set the terminal's background (OSC 11), or give it back to the terminal's settings (OSC 111).
pub(super) fn background_bytes(color: Option<[u8; 3]>) -> Vec<u8> {
    color.map_or_else(|| RESET_BACKGROUND_COLOR.to_vec(), set_background)
}

pub(super) const fn cursor_shape_bytes(shape: u8) -> [u8; 5] {
    [0x1b, b'[', b'0' + shape, b' ', b'q']
}

impl<IO, PLATFORM> TerminalSession<IO, PLATFORM>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    /// Record the background to write back on leaving; `None` for the terminal's configured one.
    pub const fn set_outer_background(&mut self, color: Option<[u8; 3]>) {
        self.outer_background = color;
    }

    /// Record the Kitty keyboard flags the terminal named before this session set its own.
    pub const fn set_outer_key_flags(&mut self, flags: u8) {
        self.outer_key_flags = flags;
    }

    /// The cursor shape to write back where another one is set: the one the terminal named at start,
    /// else the one it is configured with.
    pub(super) const fn shape_to_restore(&self) -> Option<u8> {
        match self.reported_cursor_shape {
            Some(shape) if self.output.cursor_reshaped() => Some(shape),
            None if self.output.cursor_shaped() => Some(0),
            _ => None,
        }
    }

    /// What is changed on the terminal now, also after a restore that did not put everything back.
    #[must_use]
    pub fn changed_settings(&self) -> ChangedSettings {
        if !matches!(self.state, LifecycleState::Active | LifecycleState::RestorePending) {
            return ChangedSettings::default();
        }
        ChangedSettings {
            background_set: self.output.background_colored(),
            outer_background: self.outer_background,
            cursor_color: self.output.cursor_colored(),
            cursor_shape: self.shape_to_restore(),
            key_flags: if self.input_lease { self.outer_key_flags } else { 0 },
            bidi_layout: self.bidi_layout,
        }
    }
}

/// The control that sets the terminal's background (OSC 11).
#[must_use]
pub fn set_background([red, green, blue]: [u8; 3]) -> Vec<u8> {
    format!("\x1b]11;#{red:02x}{green:02x}{blue:02x}\x1b\\").into_bytes()
}
