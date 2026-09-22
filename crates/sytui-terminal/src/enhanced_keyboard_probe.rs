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

pub use ids::*;
pub use model::*;
pub use parsing::*;
