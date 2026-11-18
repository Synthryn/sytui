use core::fmt;
use std::collections::VecDeque;

use super::ids::{InputModeControl, InputProbeKind};
#[expect(unused_imports, reason = "resolves the InputProbe API doc link")]
use crate::ProbeSubmission;
use crate::{InputCapabilities, ProbeCoordinationError, ProbeEvent, ProbeGeneration, ProbeToken};

/// Evidence about a mode before an input probe starts changing terminal
/// state.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum InputModePriorState {
    /// The probe owns a known-reset mode and may restore it after mutation.
    Disabled,
    /// The application or an outer owner already enabled the mode.
    Enabled,
    /// The prior state was not observed and must not be changed by cleanup.
    #[default]
    Unknown,
}

/// Compatibility spelling for callers naming prior state as mode evidence.
pub type InputModeState = InputModePriorState;

/// A lifecycle/evidence event produced by [`InputProbe`].
#[derive(Clone, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum InputProbeEvent {
    /// The shared dispatcher lifecycle event associated with this probe.
    Probe(ProbeEvent),
    /// A parser record completed the selected mode.
    Observed {
        /// Mode whose record was accepted.
        kind: InputProbeKind,
    },
    /// A reset sequence became ready for the terminal output owner.
    Restored {
        /// Mode control that was reset.
        kind: InputProbeKind,
        /// Bounded reset bytes.
        query: Vec<u8>,
    },
}

/// Errors returned while constructing or driving an input capability probe.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum InputProbeError {
    /// The supplied coordinator limits are invalid.
    InvalidLimits,
    /// The supplied generation is invalid.
    InvalidGeneration,
    /// Shared probe coordination rejected an operation.
    Coordination(ProbeCoordinationError),
}

impl fmt::Display for InputProbeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidLimits => f.write_str("input probe limits are invalid"),
            Self::InvalidGeneration => f.write_str("input probe generation is invalid"),
            Self::Coordination(error) => {
                write!(f, "input probe coordination failed: {error}")
            }
        }
    }
}

impl std::error::Error for InputProbeError {}

impl From<ProbeCoordinationError> for InputProbeError {
    fn from(error: ProbeCoordinationError) -> Self {
        Self::Coordination(error)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct ActiveInputProbe {
    pub(super) token: ProbeToken,
    pub(super) write_acknowledged: bool,
    pub(super) changed: bool,
}

/// Reset bytes bound to the terminal-route generation that was modified.
///
/// Reset controls are only valid on the route whose mode they undo. A caller
/// that receives one after the active generation changed must send it to the
/// original route or discard it; it must never be written to the new route.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InputModeRestoration {
    /// Generation of the terminal route whose mode was changed.
    pub generation: ProbeGeneration,
    /// Mode whose controls the bytes reset.
    pub kind: InputProbeKind,
    /// Bounded reset bytes.
    pub query: Vec<u8>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct PendingRestoration {
    pub(super) generation: ProbeGeneration,
    pub(super) kind: InputProbeKind,
    pub(super) control: InputModeControl,
    pub(super) query: Vec<u8>,
}

#[derive(Debug)]
pub(super) struct InputProbeState {
    pub(super) generation: ProbeGeneration,
    pub(super) selected: Vec<InputProbeKind>,
    pub(super) pending: VecDeque<InputProbeKind>,
    pub(super) active: [Option<ActiveInputProbe>; 5],
    pub(super) attempts: [u64; 5],
    pub(super) prior: [InputModePriorState; 5],
    pub(super) control_refs: [u8; 6],
    pub(super) capabilities: InputCapabilities,
    pub(super) deadline_ms: u64,
    pub(super) events: VecDeque<InputProbeEvent>,
    pub(super) restorations: VecDeque<PendingRestoration>,
    pub(super) in_flight_restorations: VecDeque<PendingRestoration>,
}

/// Passive dispatcher adapter for focus, paste, and mouse capability probes.
///
/// The adapter owns no IO or coordinator. Activation bytes are returned as
/// [`ProbeSubmission`] values, while reset bytes are exposed through
/// [`Self::drain_restoration_queries`] for the session's output owner.
#[derive(Debug)]
pub struct InputProbe {
    pub(super) state: InputProbeState,
}

/// Compatibility aliases for callers that use capability terminology.
pub type InputCapabilityProbe = InputProbe;
/// Compatibility alias with the terminal namespace made explicit.
pub type TerminalInputProbe = InputProbe;
/// Compatibility alias for callers naming the selected capability kind.
pub type InputCapabilityKind = InputProbeKind;
/// Compatibility alias with the terminal namespace made explicit.
pub type TerminalInputCapabilityProbe = InputProbe;
