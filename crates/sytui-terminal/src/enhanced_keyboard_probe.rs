//! Bounded Kitty keyboard capability negotiation.
//!
//! The adapter only owns its request and evidence. [`crate::ProbeDispatcher`]
//! owns correlation and input consumption; this keeps keyboard observations
//! independent from the other terminal probes sharing a session.

use core::fmt;
use std::collections::VecDeque;

use sytui_protocol::KeyPhase;

use crate::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    InputCapabilities, InputEvent, InputReplyKind, KeyEvent, KeyPhaseCapabilities,
    KeyboardCapabilities, KeyboardFlags, KeyboardProtocol, KeyboardProtocolVersion,
    ProbeCoordinationError, ProbeEvent, ProbeEventSink, ProbeGeneration, ProbeMatcher,
    ProbeRequest, ProbeSpec, ProbeStart, ProbeSubmission, ProbeToken, TerminalInputEvent,
};

mod ids;
mod lifecycle;
mod model;
mod parsing;
#[cfg(test)]
mod tests;
mod validation;

#[rustfmt::skip]
pub use ids::{
    KEYBOARD_PROBE_NAME,
    ENHANCED_KEYBOARD_PROBE_NAME,
    KITTY_KEYBOARD_QUERY,
    ENHANCED_KEYBOARD_QUERY,
    KITTY_KEYBOARD_PROBE_QUERY,
    KITTY_KEYBOARD_POP,
    KITTY_KEYBOARD_CANCEL,
    KITTY_KEYBOARD_ENABLE,
    KITTY_KEYBOARD_DISABLE,
    KITTY_KEYBOARD_RESET,
    KITTY_KEYBOARD_RESTORE,
    MAX_KEYBOARD_PROBE_QUERY_BYTES,
    MAX_KEYBOARD_PROBE_REPLY_BYTES,
    DEFAULT_KEYBOARD_PROBE_DEADLINE_MS,
    DEFAULT_ENHANCED_KEYBOARD_PROBE_DEADLINE_MS,
    KEYBOARD_PROBE_REQUEST,
    KITTY_KEYBOARD_PROBE_REQUEST,
    MAX_KEYBOARD_RESTORATION_QUERIES,
};
#[rustfmt::skip]
pub use model::{
    KeyboardProbeReply,
    EnhancedKeyboardProbeReply,
    KeyboardProbeCapabilities,
    EnhancedKeyboardCapabilities,
    KeyboardProbeStatus,
    EnhancedKeyboardProbeStatus,
    KeyboardProbeEvent,
    KeyboardProbeRequest,
    EnhancedKeyboardProbeRequest,
    KeyboardProbeStart,
    EnhancedKeyboardProbeStart,
    KeyboardProbeError,
    EnhancedKeyboardProbeError,
    KeyboardModeRestoration,
    EnhancedKeyboardProbe,
    KeyboardProbe,
};
#[rustfmt::skip]
pub use parsing::{
    encode_keyboard_flags,
    kitty_keyboard_enable,
    kitty_keyboard_disable,
    kitty_keyboard_reset,
    parse_keyboard_probe_reply,
    parse_kitty_keyboard_reply,
    parse_keyboard_reply,
    parse_keyboard_probe_payload,
    parse_keyboard_probe_reply_payload,
    parse_keyboard_reply_payload,
    keyboard_probe_query,
    kitty_keyboard_query,
};
