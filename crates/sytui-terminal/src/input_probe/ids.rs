use crate::ProbeObservationKind;

/// Enable focus-in/focus-out reports.
pub const FOCUS_MODE_ENABLE: &[u8] = b"\x1b[?1004h";
/// Restore focus reporting to its state before this probe.
pub const FOCUS_MODE_DISABLE: &[u8] = b"\x1b[?1004l";
/// Enable bracketed-paste reports.
pub const BRACKETED_PASTE_MODE_ENABLE: &[u8] = b"\x1b[?2004h";
/// Restore bracketed-paste reporting to its state before this probe.
pub const BRACKETED_PASTE_MODE_DISABLE: &[u8] = b"\x1b[?2004l";
/// Enable normal mouse button/wheel tracking.
pub const MOUSE_CELL_MODE_ENABLE: &[u8] = b"\x1b[?1000h\x1b[?1006h";
/// Restore normal mouse tracking and its SGR encoding.
pub const MOUSE_CELL_MODE_DISABLE: &[u8] = b"\x1b[?1006l\x1b[?1000l";
/// Enable all-motion mouse tracking with SGR coordinates.
pub const MOUSE_MOTION_MODE_ENABLE: &[u8] = b"\x1b[?1003h\x1b[?1006h";
/// Restore all-motion mouse tracking and its SGR encoding.
pub const MOUSE_MOTION_MODE_DISABLE: &[u8] = b"\x1b[?1006l\x1b[?1003l";
/// Enable SGR pixel-coordinate mouse reports.
pub const MOUSE_PIXEL_MODE_ENABLE: &[u8] = b"\x1b[?1000h\x1b[?1016h";
/// Restore SGR pixel-coordinate mouse reports.
pub const MOUSE_PIXEL_MODE_DISABLE: &[u8] = b"\x1b[?1016l\x1b[?1000l";
/// Pixel-coordinate mode control without the required tracking mode.
pub const MOUSE_PIXEL_MODE_CONTROL: &[u8] = b"\x1b[?1016h";

/// Compatibility names for callers that describe the controls as queries.
pub const FOCUS_MODE_QUERY: &[u8] = FOCUS_MODE_ENABLE;
/// Compatibility name for the bracketed-paste activation query.
pub const BRACKETED_PASTE_MODE_QUERY: &[u8] = BRACKETED_PASTE_MODE_ENABLE;
/// Compatibility name for the cell mouse activation query.
pub const MOUSE_CELL_MODE_QUERY: &[u8] = MOUSE_CELL_MODE_ENABLE;
/// Compatibility name for the motion mouse activation query.
pub const MOUSE_MOTION_MODE_QUERY: &[u8] = MOUSE_MOTION_MODE_ENABLE;
/// Compatibility name for the pixel mouse activation query.
pub const MOUSE_PIXEL_MODE_QUERY: &[u8] = MOUSE_PIXEL_MODE_ENABLE;

/// Default lifetime for one observation-backed input mode probe.
pub const DEFAULT_INPUT_PROBE_DEADLINE_MS: u64 = 5_000;
pub(super) const MAX_INPUT_PROBE_EVENTS: usize = 128;
pub(super) const MAX_RESTORATION_QUERIES: usize = 64;

const FOCUS_PROBE_NAME: &str = "input.focus";
const PASTE_PROBE_NAME: &str = "input.bracketed-paste";
const MOUSE_CELL_PROBE_NAME: &str = "input.mouse.cell";
const MOUSE_MOTION_PROBE_NAME: &str = "input.mouse.motion";
const MOUSE_PIXEL_PROBE_NAME: &str = "input.mouse.pixel";

/// Optional input capability selected for one observation-backed probe.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum InputProbeKind {
    /// Focus-in/focus-out reports (DEC mode 1004).
    Focus,
    /// Bracketed-paste reports (DEC mode 2004).
    BracketedPaste,
    /// Cell-coordinate button and wheel reports (DEC modes 1000/1006).
    MouseCell,
    /// Cell-coordinate motion reports (DEC modes 1003/1006).
    MouseMotion,
    /// Pixel-coordinate mouse reports (DEC mode 1016).
    MousePixel,
}

impl InputProbeKind {
    /// Every optional input mode in deterministic activation order.
    pub const ALL: [Self; 5] =
        [Self::Focus, Self::BracketedPaste, Self::MouseCell, Self::MouseMotion, Self::MousePixel];

    /// Return the activation controls for this mode.
    #[must_use]
    pub const fn enable_query(self) -> &'static [u8] {
        match self {
            Self::Focus => FOCUS_MODE_ENABLE,
            Self::BracketedPaste => BRACKETED_PASTE_MODE_ENABLE,
            Self::MouseCell => MOUSE_CELL_MODE_ENABLE,
            Self::MouseMotion => MOUSE_MOTION_MODE_ENABLE,
            Self::MousePixel => MOUSE_PIXEL_MODE_ENABLE,
        }
    }

    /// Return the activation bytes for this mode.
    #[must_use]
    pub const fn query(self) -> &'static [u8] {
        self.enable_query()
    }

    /// Return the reset controls for this mode when used alone.
    #[must_use]
    pub const fn disable_query(self) -> &'static [u8] {
        match self {
            Self::Focus => FOCUS_MODE_DISABLE,
            Self::BracketedPaste => BRACKETED_PASTE_MODE_DISABLE,
            Self::MouseCell => MOUSE_CELL_MODE_DISABLE,
            Self::MouseMotion => MOUSE_MOTION_MODE_DISABLE,
            Self::MousePixel => MOUSE_PIXEL_MODE_DISABLE,
        }
    }

    /// Return the reset bytes for this mode when used alone.
    #[must_use]
    pub const fn restore_query(self) -> &'static [u8] {
        self.disable_query()
    }

    /// Return the reset bytes for this mode.
    #[must_use]
    pub const fn cleanup_query(self) -> &'static [u8] {
        self.disable_query()
    }

    /// Return the bounded capability name used in dispatcher starts.
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::Focus => FOCUS_PROBE_NAME,
            Self::BracketedPaste => PASTE_PROBE_NAME,
            Self::MouseCell => MOUSE_CELL_PROBE_NAME,
            Self::MouseMotion => MOUSE_MOTION_PROBE_NAME,
            Self::MousePixel => MOUSE_PIXEL_PROBE_NAME,
        }
    }

    /// Return the ledger feature represented by this mode.
    #[must_use]
    pub const fn feature(self) -> &'static str {
        match self {
            Self::Focus => crate::INPUT_FOCUS,
            Self::BracketedPaste => crate::INPUT_BRACKETED_PASTE,
            Self::MouseCell => crate::INPUT_MOUSE_CELL,
            Self::MouseMotion => crate::INPUT_MOUSE_MOTION,
            Self::MousePixel => crate::INPUT_MOUSE_PIXEL,
        }
    }

    pub(super) fn observation_kind(self) -> ProbeObservationKind {
        match self {
            Self::Focus => ProbeObservationKind::Focus,
            Self::BracketedPaste => ProbeObservationKind::BracketedPaste,
            Self::MouseCell => ProbeObservationKind::MouseCell,
            Self::MouseMotion => ProbeObservationKind::MouseMotion,
            Self::MousePixel => ProbeObservationKind::MousePixel,
        }
    }

    pub(super) fn is_mouse(self) -> bool {
        matches!(self, Self::MouseCell | Self::MouseMotion | Self::MousePixel)
    }

    pub(super) fn index(self) -> usize {
        match self {
            Self::Focus => 0,
            Self::BracketedPaste => 1,
            Self::MouseCell => 2,
            Self::MouseMotion => 3,
            Self::MousePixel => 4,
        }
    }

    pub(super) fn controls(self) -> &'static [InputModeControl] {
        match self {
            Self::Focus => &[InputModeControl::Focus],
            Self::BracketedPaste => &[InputModeControl::BracketedPaste],
            Self::MouseCell => &[InputModeControl::MouseCell, InputModeControl::MouseSgr],
            Self::MouseMotion => &[InputModeControl::MouseMotion, InputModeControl::MouseSgr],
            Self::MousePixel => &[InputModeControl::MouseCell, InputModeControl::MousePixel],
        }
    }
}

/// Short aliases for common names used by terminal implementations.
#[expect(non_upper_case_globals, reason = "Compatibility aliases preserve common terminal naming.")]
impl InputProbeKind {
    /// Alias for [`Self::BracketedPaste`].
    pub const Paste: Self = Self::BracketedPaste;
    /// Alias for [`Self::MouseCell`].
    pub const CellMouse: Self = Self::MouseCell;
    /// Alias for [`Self::MouseCell`].
    pub const Mouse: Self = Self::MouseCell;
    /// Alias for [`Self::MouseMotion`].
    pub const MotionMouse: Self = Self::MouseMotion;
    /// Alias for [`Self::MousePixel`].
    pub const PixelMouse: Self = Self::MousePixel;
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum InputModeControl {
    Focus,
    BracketedPaste,
    MouseCell,
    MouseMotion,
    MouseSgr,
    MousePixel,
}

impl InputModeControl {
    pub(super) const fn index(self) -> usize {
        match self {
            Self::Focus => 0,
            Self::BracketedPaste => 1,
            Self::MouseCell => 2,
            Self::MouseMotion => 3,
            Self::MouseSgr => 4,
            Self::MousePixel => 5,
        }
    }
}
