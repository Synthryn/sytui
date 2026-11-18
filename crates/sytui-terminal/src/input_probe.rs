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
    BRACKETED_PASTE_MODE_DISABLE, BRACKETED_PASTE_MODE_ENABLE, DEFAULT_INPUT_PROBE_DEADLINE_MS,
    FOCUS_MODE_DISABLE, FOCUS_MODE_ENABLE, InputProbeKind, MOUSE_CELL_MODE_DISABLE,
    MOUSE_CELL_MODE_ENABLE, MOUSE_MOTION_MODE_DISABLE, MOUSE_MOTION_MODE_ENABLE,
    MOUSE_PIXEL_MODE_CONTROL, MOUSE_PIXEL_MODE_DISABLE, MOUSE_PIXEL_MODE_ENABLE,
};
pub use model::{
    InputModePriorState, InputModeRestoration, InputProbe, InputProbeError, InputProbeEvent,
};

#[cfg(test)]
mod tests;
