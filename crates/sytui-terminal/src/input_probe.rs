//! Bounded, observation-backed probes for optional terminal input modes.
//!
//! Focus, bracketed paste, and richer mouse reports have no portable query
//! reply. The probe therefore enables one DEC mode at a time, lets the shared
//! dispatcher correlate the first accepted parser record, and queues the
//! matching reset sequence on every completion path. Classic mouse input is
//! retained as the conservative fallback and is never disabled by this probe.

mod ids;
mod lifecycle;
mod model;
mod parsing;
mod validation;

pub use ids::{
    BRACKETED_PASTE_MODE_DISABLE, BRACKETED_PASTE_MODE_ENABLE, BRACKETED_PASTE_MODE_QUERY,
    DEFAULT_INPUT_PROBE_DEADLINE_MS, FOCUS_MODE_DISABLE, FOCUS_MODE_ENABLE, FOCUS_MODE_QUERY,
    InputProbeKind, MOUSE_CELL_MODE_DISABLE, MOUSE_CELL_MODE_ENABLE, MOUSE_CELL_MODE_QUERY,
    MOUSE_MOTION_MODE_DISABLE, MOUSE_MOTION_MODE_ENABLE, MOUSE_MOTION_MODE_QUERY,
    MOUSE_PIXEL_MODE_CONTROL, MOUSE_PIXEL_MODE_DISABLE, MOUSE_PIXEL_MODE_ENABLE,
    MOUSE_PIXEL_MODE_QUERY,
};
pub use model::{
    InputCapabilityKind, InputCapabilityProbe, InputModePriorState, InputModeRestoration,
    InputModeState, InputProbe, InputProbeError, InputProbeEvent, TerminalInputCapabilityProbe,
    TerminalInputProbe,
};

#[cfg(test)]
mod tests;
