//! The mouse pointer's shape, set with OSC 22 and reset with its empty name.

use super::model::{Operation, RETRY_POINTER_SHAPE, SessionError, TerminalSession};
use crate::{PlatformError, TerminalIo, TerminalIoError, TerminalPlatform};

/// Which names a terminal reads in OSC 22.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PointerShapeNames {
    /// The CSS keywords, less the ones Kitty refuses.
    Css,
    /// The X cursor font names, which xterm reads.
    X11,
}

/// `(CSS keyword, name for CSS terminals, X name)`; an empty name is the terminal's own pointer.
const SHAPES: [(&str, &str, &str); 36] = [
    ("alias", "alias", ""),
    ("all-scroll", "move", "fleur"),
    ("auto", "", ""),
    ("cell", "cell", "plus"),
    ("col-resize", "ew-resize", "sb_h_double_arrow"),
    ("context-menu", "default", "left_ptr"),
    ("copy", "copy", ""),
    ("crosshair", "crosshair", "crosshair"),
    ("default", "default", "left_ptr"),
    ("e-resize", "e-resize", "right_side"),
    ("ew-resize", "ew-resize", "sb_h_double_arrow"),
    ("grab", "grab", "hand1"),
    ("grabbing", "grabbing", "fleur"),
    ("help", "help", "question_arrow"),
    ("move", "move", "fleur"),
    ("n-resize", "n-resize", "top_side"),
    ("ne-resize", "ne-resize", "top_right_corner"),
    ("nesw-resize", "nesw-resize", "bottom_left_corner"),
    ("no-drop", "no-drop", "X_cursor"),
    ("none", "default", ""),
    ("not-allowed", "not-allowed", "X_cursor"),
    ("ns-resize", "ns-resize", "sb_v_double_arrow"),
    ("nw-resize", "nw-resize", "top_left_corner"),
    ("nwse-resize", "nwse-resize", "bottom_right_corner"),
    ("pointer", "pointer", "hand2"),
    ("progress", "progress", "watch"),
    ("row-resize", "ns-resize", "sb_v_double_arrow"),
    ("s-resize", "s-resize", "bottom_side"),
    ("se-resize", "se-resize", "bottom_right_corner"),
    ("sw-resize", "sw-resize", "bottom_left_corner"),
    ("text", "text", "xterm"),
    ("vertical-text", "vertical-text", ""),
    ("w-resize", "w-resize", "left_side"),
    ("wait", "wait", "watch"),
    ("zoom-in", "zoom-in", ""),
    ("zoom-out", "zoom-out", ""),
];

/// The OSC 22 name of a CSS `cursor` keyword; empty for one with no shape of its own.
#[must_use]
pub fn pointer_shape_name(cursor: &str, names: PointerShapeNames) -> &'static str {
    SHAPES.iter().find(|(css, ..)| *css == cursor).map_or("", |(_, css, x11)| match names {
        PointerShapeNames::Css => css,
        PointerShapeNames::X11 => x11,
    })
}

fn set_shape_bytes(name: &str) -> Vec<u8> {
    format!("\x1b]22;{name}\x1b\\").into_bytes()
}

impl<IO, PLATFORM> TerminalSession<IO, PLATFORM>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    /// Shows the pointer shape `name` over the terminal, writing only when it differs from the
    /// shape already set. Restoring and suspending put the terminal's own pointer back.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Platform`] for headless sessions, or an IO error
    /// when the control write fails.
    pub fn set_pointer_shape(&mut self, name: &'static str) -> Result<(), SessionError> {
        if !self.physical_mode_session {
            return Err(SessionError::Platform(PlatformError::Unsupported));
        }
        self.ensure_control_ready(Operation::Write, RETRY_POINTER_SHAPE)?;
        if self.pointer_shape == name && self.control_retry & RETRY_POINTER_SHAPE == 0 {
            return Ok(());
        }
        match self.write_control_for(&set_shape_bytes(name), true) {
            Ok(()) => {
                self.pointer_shape = name;
                self.control_retry &= !RETRY_POINTER_SHAPE;
                Ok(())
            }
            Err(error) => {
                if error.accepted > 0 {
                    self.pointer_shape = name;
                }
                self.control_retry |= RETRY_POINTER_SHAPE;
                Err(SessionError::Io(error.error))
            }
        }
    }

    pub(super) const fn pending_pointer_shape(&self) -> bool {
        !self.pointer_shape.is_empty() || self.control_retry & RETRY_POINTER_SHAPE != 0
    }

    pub(super) fn pointer_shape_replay(&self) -> Vec<u8> {
        if self.pointer_shape.is_empty() { Vec::new() } else { set_shape_bytes(self.pointer_shape) }
    }

    pub(super) fn reset_pointer_shape(&mut self) -> Result<(), TerminalIoError> {
        if !self.pending_pointer_shape() {
            return Ok(());
        }
        match self.write_control(&set_shape_bytes("")) {
            Ok(()) => {
                self.pointer_shape = "";
                self.control_retry &= !RETRY_POINTER_SHAPE;
                Ok(())
            }
            Err(error) => {
                self.control_retry |= RETRY_POINTER_SHAPE;
                Err(error.error)
            }
        }
    }
}
