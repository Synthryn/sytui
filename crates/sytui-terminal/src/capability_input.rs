//! Typed input capability projections.
//!
//! The parser can always keep the classic keyboard path available.  Enhanced
//! protocols and richer event phases are opt-in, and are enabled only by
//! evidence from a probe/observation or an explicitly trusted route.

mod evidence;
mod model;
mod parsing;
mod selection;
mod validation;

pub use model::{
    INPUT_BRACKETED_PASTE, INPUT_FOCUS, INPUT_KEYBOARD_ALTERNATES, INPUT_KEYBOARD_ASSOCIATED_TEXT,
    INPUT_KEYBOARD_BASE_CODE, INPUT_KEYBOARD_BASE_LAYOUT, INPUT_KEYBOARD_CLASSIC,
    INPUT_KEYBOARD_CSI_U, INPUT_KEYBOARD_HYPER, INPUT_KEYBOARD_KITTY, INPUT_KEYBOARD_MODIFIERS,
    INPUT_KEYBOARD_PRESS, INPUT_KEYBOARD_RELEASE, INPUT_KEYBOARD_REPEAT, INPUT_KEYBOARD_SUPER,
    INPUT_KEYBOARD_TEXT, INPUT_MOUSE_CELL, INPUT_MOUSE_CLASSIC, INPUT_MOUSE_MOTION,
    INPUT_MOUSE_PIXEL, InputCapabilities, InputCapabilityError, KeyPhaseCapabilities,
    KeyboardCapabilities, KeyboardFlags, KeyboardPhaseCapabilities, KeyboardProtocol,
    KeyboardProtocolVersion, KeyboardVersion, MouseCapabilities, MouseProtocol,
    TerminalInputCapabilities,
};

#[cfg(test)]
use crate::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CapabilityLedger,
};
#[cfg(test)]
use evidence::evidence;
#[cfg(test)]
use sytui_protocol::KeyPhase;

#[cfg(test)]
include!("capability_input/tests.rs");
