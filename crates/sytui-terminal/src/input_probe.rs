//! Bounded, observation-backed probes for optional terminal input modes.
//!
//! Focus, bracketed paste, and richer mouse reports have no portable query
//! reply. The probe therefore enables one DEC mode at a time, lets the shared
//! dispatcher correlate the first accepted parser record, and queues the
//! matching reset sequence on every completion path. Classic mouse input is
//! retained as the conservative fallback and is never disabled by this probe.

use core::fmt;
use std::collections::VecDeque;

use crate::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    InputCapabilities, InputEvent, MouseAction, ProbeCoordinationError, ProbeEvent, ProbeEventSink,
    ProbeGeneration, ProbeLimits, ProbeMatcher, ProbeRequest, ProbeSpec, ProbeStart,
    ProbeSubmission, ProbeToken,
};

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
const MOUSE_PIXEL_MODE_RESET: &[u8] = b"\x1b[?1016l";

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
const MAX_INPUT_PROBE_EVENTS: usize = 128;
const MAX_RESTORATION_QUERIES: usize = 64;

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

    /// Return whether one parser record is evidence for this mode.
    #[must_use]
    pub fn accepts(self, event: &InputEvent) -> bool {
        match (self, event) {
            (Self::Focus, InputEvent::Focus(_))
            | (Self::BracketedPaste, InputEvent::Paste(_))
            | (Self::MouseCell | Self::MousePixel, InputEvent::Mouse(_)) => true,
            (Self::MouseMotion, InputEvent::Mouse(mouse)) => {
                mouse.motion || matches!(mouse.action, MouseAction::Motion)
            }
            _ => false,
        }
    }

    fn index(self) -> usize {
        match self {
            Self::Focus => 0,
            Self::BracketedPaste => 1,
            Self::MouseCell => 2,
            Self::MouseMotion => 3,
            Self::MousePixel => 4,
        }
    }

    fn controls(self) -> &'static [InputModeControl] {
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

/// A lifecycle/evidence event produced by [`InputProbe`].
#[derive(Clone, Debug, Eq, PartialEq)]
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
pub enum InputProbeError {
    /// The supplied coordinator limits are invalid.
    InvalidLimits,
    /// The supplied generation is invalid.
    InvalidGeneration,
    /// Shared probe coordination rejected an operation.
    Coordination(ProbeCoordinationError),
}

impl fmt::Display for InputProbeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidLimits => formatter.write_str("input probe limits are invalid"),
            Self::InvalidGeneration => formatter.write_str("input probe generation is invalid"),
            Self::Coordination(error) => {
                write!(formatter, "input probe coordination failed: {error}")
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

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum InputModeControl {
    Focus,
    BracketedPaste,
    MouseCell,
    MouseMotion,
    MouseSgr,
    MousePixel,
}

impl InputModeControl {
    const fn index(self) -> usize {
        match self {
            Self::Focus => 0,
            Self::BracketedPaste => 1,
            Self::MouseCell => 2,
            Self::MouseMotion => 3,
            Self::MouseSgr => 4,
            Self::MousePixel => 5,
        }
    }

    const fn disable_query(self) -> &'static [u8] {
        match self {
            Self::Focus => FOCUS_MODE_DISABLE,
            Self::BracketedPaste => BRACKETED_PASTE_MODE_DISABLE,
            Self::MouseCell => b"\x1b[?1000l",
            Self::MouseMotion => b"\x1b[?1003l",
            Self::MouseSgr => b"\x1b[?1006l",
            Self::MousePixel => MOUSE_PIXEL_MODE_RESET,
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct ActiveInputProbe {
    token: ProbeToken,
    generation: ProbeGeneration,
}

#[derive(Debug)]
struct InputProbeState {
    generation: ProbeGeneration,
    selected: Vec<InputProbeKind>,
    pending: VecDeque<InputProbeKind>,
    active: [Option<ActiveInputProbe>; 5],
    attempts: [u64; 5],
    control_refs: [u8; 6],
    capabilities: InputCapabilities,
    deadline_ms: u64,
    events: VecDeque<InputProbeEvent>,
    restorations: VecDeque<Vec<u8>>,
}

/// Passive dispatcher adapter for focus, paste, and mouse capability probes.
///
/// The adapter owns no IO or coordinator. Activation bytes are returned as
/// [`ProbeSubmission`] values, while reset bytes are exposed through
/// [`Self::drain_restoration_queries`] for the session's output owner.
#[derive(Debug)]
pub struct InputProbe {
    state: InputProbeState,
}

/// Compatibility aliases for callers that use capability terminology.
pub type InputCapabilityProbe = InputProbe;
/// Compatibility alias with the terminal namespace made explicit.
pub type TerminalInputProbe = InputProbe;
/// Compatibility alias for callers naming the selected capability kind.
pub type InputCapabilityKind = InputProbeKind;
/// Compatibility alias with the terminal namespace made explicit.
pub type TerminalInputCapabilityProbe = InputProbe;

impl InputProbe {
    /// Construct a probe for an arbitrary subset of optional input modes.
    ///
    /// Duplicate kinds are ignored, and an empty subset is valid. Classic
    /// keyboard and mouse paths remain available in every projection.
    ///
    /// # Errors
    ///
    /// Returns [`InputProbeError::InvalidLimits`] when `limits` is invalid.
    pub fn new(
        kinds: impl IntoIterator<Item = InputProbeKind>,
        limits: ProbeLimits,
    ) -> Result<Self, InputProbeError> {
        limits.validate().map_err(|error| {
            InputProbeError::Coordination(ProbeCoordinationError::Limits(error))
        })?;
        Ok(Self::with_generation_and_deadline(
            kinds,
            ProbeGeneration::default(),
            limits.max_deadline_ms,
        ))
    }

    /// Construct a probe for every optional input mode.
    ///
    /// # Errors
    ///
    /// Returns [`InputProbeError::InvalidLimits`] when `limits` is invalid.
    pub fn all(limits: ProbeLimits) -> Result<Self, InputProbeError> {
        Self::new(InputProbeKind::ALL, limits)
    }

    /// Construct a probe for one generation with the default deadline.
    ///
    /// # Errors
    ///
    /// Returns [`InputProbeError::InvalidGeneration`] when `generation` is
    /// invalid. `ProbeGeneration` values are already validated, so this
    /// variant exists for API symmetry with other probe adapters.
    pub fn with_generation(
        kinds: impl IntoIterator<Item = InputProbeKind>,
        generation: ProbeGeneration,
    ) -> Result<Self, InputProbeError> {
        Ok(Self::with_generation_and_deadline(kinds, generation, DEFAULT_INPUT_PROBE_DEADLINE_MS))
    }

    fn with_generation_and_deadline(
        kinds: impl IntoIterator<Item = InputProbeKind>,
        generation: ProbeGeneration,
        deadline_ms: u64,
    ) -> Self {
        let mut selected = Vec::new();
        for kind in kinds {
            if !selected.contains(&kind) {
                selected.push(kind);
            }
        }
        selected.sort_unstable();
        let pending = selected.iter().copied().collect();
        Self {
            state: InputProbeState {
                capabilities: InputCapabilities::classic_for_session(generation.session()),
                generation,
                selected,
                pending,
                active: std::array::from_fn(|_| None),
                attempts: [0; 5],
                control_refs: [0; 6],
                deadline_ms: deadline_ms.max(1),
                events: VecDeque::new(),
                restorations: VecDeque::new(),
            },
        }
    }

    /// Return the currently selected subset in deterministic order.
    #[must_use]
    pub fn kinds(&self) -> &[InputProbeKind] {
        &self.state.selected
    }

    /// Return the current input capability projection.
    #[must_use]
    pub const fn capabilities(&self) -> &InputCapabilities {
        &self.state.capabilities
    }

    /// Alias for [`Self::capabilities`].
    #[must_use]
    pub const fn input_capabilities(&self) -> &InputCapabilities {
        self.capabilities()
    }

    /// Return whether one selected mode has current positive evidence.
    #[must_use]
    pub fn supports(&self, kind: InputProbeKind) -> bool {
        match kind {
            InputProbeKind::Focus => self.state.capabilities.supports_focus(),
            InputProbeKind::BracketedPaste => self.state.capabilities.supports_bracketed_paste(),
            InputProbeKind::MouseCell => {
                self.state.capabilities.supports_mouse(crate::MouseProtocol::Cell)
            }
            InputProbeKind::MouseMotion => self.state.capabilities.supports_mouse_motion(),
            InputProbeKind::MousePixel => {
                self.state.capabilities.supports_mouse(crate::MouseProtocol::Pixel)
            }
        }
    }

    /// Return the current evidence record for one selected mode.
    #[must_use]
    pub fn evidence(&self, kind: InputProbeKind) -> CapabilityEvidenceRecord {
        match kind {
            InputProbeKind::Focus => self.state.capabilities.focus,
            InputProbeKind::BracketedPaste => self.state.capabilities.bracketed_paste,
            InputProbeKind::MouseCell => self.state.capabilities.mouse.cell,
            InputProbeKind::MouseMotion => self.state.capabilities.mouse.motion,
            InputProbeKind::MousePixel => self.state.capabilities.mouse.pixel,
        }
    }

    /// Return the generation that owns current evidence.
    #[must_use]
    pub const fn generation(&self) -> &ProbeGeneration {
        &self.state.generation
    }

    /// Return whether one mode has an active shared-dispatcher token.
    #[must_use]
    pub fn is_active(&self, kind: InputProbeKind) -> bool {
        self.state.active[kind.index()].is_some()
    }

    /// Return the active token for one mode, when admitted.
    #[must_use]
    pub fn token(&self, kind: InputProbeKind) -> Option<ProbeToken> {
        self.state.active[kind.index()].as_ref().map(|active| active.token)
    }

    /// Return whether at least one selected mode has not settled.
    #[must_use]
    pub fn has_pending_queries(&self) -> bool {
        !self.state.pending.is_empty()
    }

    /// Return activation submissions that have not yet been admitted.
    ///
    /// # Errors
    ///
    /// Returns a coordination error when constructing the fixed matcher
    /// exceeds a shared bound.
    pub fn submissions(&self) -> Result<Vec<ProbeSubmission>, InputProbeError> {
        self.state
            .pending
            .iter()
            .copied()
            .filter(|kind| self.token(*kind).is_none())
            .map(|kind| self.submission(kind))
            .collect()
    }

    /// Start all available selected modes through a shared dispatcher.
    ///
    /// A full coordinator is a normal partial-admission result; callers can
    /// call this again after another shared probe settles.
    ///
    /// # Errors
    ///
    /// Returns an input-probe error when the shared dispatcher rejects an
    /// admission or the fixed mode specification is invalid.
    pub fn start(
        &mut self,
        dispatcher: &mut crate::ProbeDispatcher,
        at_ms: u64,
    ) -> Result<Vec<ProbeStart>, InputProbeError> {
        let submissions = self.submissions()?;
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [self];
        dispatcher.start_available(submissions, at_ms, &mut sinks).map_err(InputProbeError::from)
    }

    /// Alias for [`Self::start`].
    ///
    /// # Errors
    ///
    /// Returns the same error as [`Self::start`].
    pub fn start_pending(
        &mut self,
        dispatcher: &mut crate::ProbeDispatcher,
        at_ms: u64,
    ) -> Result<Vec<ProbeStart>, InputProbeError> {
        self.start(dispatcher, at_ms)
    }

    /// Poll and dispatch records through the shared dispatcher.
    ///
    /// # Errors
    ///
    /// Returns an input-probe error when the shared dispatcher rejects the
    /// timestamp, generation, or lifecycle operation.
    pub fn poll(
        &mut self,
        dispatcher: &mut crate::ProbeDispatcher,
        records: impl IntoIterator<Item = crate::TerminalInputEvent>,
        at_ms: u64,
    ) -> Result<Vec<InputProbeEvent>, InputProbeError> {
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [self];
        dispatcher.poll(records, at_ms, &mut sinks).map_err(InputProbeError::from)?;
        Ok(self.drain_events())
    }

    /// Return and remove queued lifecycle/evidence events.
    #[must_use]
    pub fn drain_events(&mut self) -> Vec<InputProbeEvent> {
        self.state.events.drain(..).collect()
    }

    /// Return reset bytes waiting for the terminal output owner.
    #[must_use]
    pub fn drain_restoration_queries(&mut self) -> Vec<Vec<u8>> {
        self.state.restorations.drain(..).collect()
    }

    /// Return reset bytes waiting for the terminal output owner without
    /// removing them from the queue.
    #[must_use]
    pub fn restoration_queries(&self) -> Vec<Vec<u8>> {
        self.state.restorations.iter().cloned().collect()
    }

    /// Alias for [`Self::drain_restoration_queries`].
    #[must_use]
    pub fn drain_restorations(&mut self) -> Vec<Vec<u8>> {
        self.drain_restoration_queries()
    }

    /// Alias for [`Self::drain_restoration_queries`].
    #[must_use]
    pub fn drain_cleanup_queries(&mut self) -> Vec<Vec<u8>> {
        self.drain_restoration_queries()
    }

    /// Alias for [`Self::drain_restoration_queries`].
    #[must_use]
    pub fn drain_restore(&mut self) -> Vec<Vec<u8>> {
        self.drain_restoration_queries()
    }

    /// Return whether reset work is waiting.
    #[must_use]
    pub fn has_restoration_queries(&self) -> bool {
        !self.state.restorations.is_empty()
    }

    /// Reset the adapter for a new generation without owning the dispatcher.
    ///
    /// Any active temporary controls are queued for restoration before the
    /// generation-scoped evidence and pending subset are replaced.
    pub fn set_generation(&mut self, generation: &ProbeGeneration) {
        if self.state.generation == *generation {
            return;
        }
        self.state.events.clear();
        self.release_all_controls();
        self.state.generation = generation.clone();
        self.state.capabilities = InputCapabilities::classic_for_session(generation.session());
        self.state.pending = self.state.selected.iter().copied().collect();
        self.state.active = std::array::from_fn(|_| None);
        self.state.attempts = [0; 5];
        self.state.control_refs = [0; 6];
    }

    /// Alias for [`Self::set_generation`].
    #[expect(
        clippy::needless_pass_by_value,
        reason = "The reset alias accepts ownership for callers that replace a generation."
    )]
    pub fn reset(&mut self, generation: ProbeGeneration) {
        self.set_generation(&generation);
    }

    /// Queue restoration for every active mode and clear local probe tokens.
    ///
    /// This is useful when an output owner reports a write/error boundary
    /// before a dispatcher lifecycle event can be delivered.
    pub fn abort(&mut self) {
        self.release_all_controls();
        self.state.active = std::array::from_fn(|_| None);
        self.state.pending = self.state.selected.iter().copied().collect();
    }

    fn submission(&self, kind: InputProbeKind) -> Result<ProbeSubmission, InputProbeError> {
        let matcher = ProbeMatcher::new(
            crate::InputReplyKind::Csi,
            format!("__sytui_input_probe__{}:{}", kind.name(), self.state.attempts[kind.index()]),
        )?;
        let request = ProbeRequest {
            query_bytes: kind.enable_query().len(),
            deadline_ms: self.state.deadline_ms,
            max_retries: 0,
            image_query_bytes: 0,
        };
        let spec = ProbeSpec::new(kind.name(), request, matcher)?;
        Ok(ProbeSubmission::new(spec, kind.enable_query()))
    }

    fn observed_tokens(&self, record: &crate::TerminalInputEvent) -> Vec<ProbeToken> {
        if record.session_generation != self.state.generation.session()
            || record.route_generation != self.state.generation.route()
        {
            return Vec::new();
        }
        self.state
            .selected
            .iter()
            .copied()
            .filter(|kind| kind.accepts(&record.event))
            .filter_map(|kind| self.token(kind))
            .collect()
    }

    fn failed_tokens(&self, record: &crate::TerminalInputEvent) -> Vec<ProbeToken> {
        if record.session_generation != self.state.generation.session()
            || record.route_generation != self.state.generation.route()
        {
            return Vec::new();
        }
        if !matches!(record.event, InputEvent::Error(_) | InputEvent::Eof) {
            return Vec::new();
        }
        self.state
            .active
            .iter()
            .filter_map(|active| active.as_ref().map(|item| item.token))
            .collect()
    }

    fn apply_probe_event(&mut self, event: &ProbeEvent) {
        self.push_event(InputProbeEvent::Probe(event.clone()));
        let token = event_token(event);
        let Some(kind) = self.kind_for_token(token) else { return };
        match event {
            ProbeEvent::Completed { generation, .. } if generation == &self.state.generation => {
                self.state.active[kind.index()] = None;
                self.mark_supported(kind);
                self.push_event(InputProbeEvent::Observed { kind });
                self.release_kind_controls(kind);
            }
            ProbeEvent::Completed { .. }
            | ProbeEvent::TimedOut { .. }
            | ProbeEvent::Cancelled { .. }
            | ProbeEvent::Closed { .. }
            | ProbeEvent::Rejected { .. }
            | ProbeEvent::StaleGeneration { .. } => self.fail_kind(kind),
            ProbeEvent::Duplicate { .. } | ProbeEvent::Late { .. } => {}
        }
    }

    fn fail_kind(&mut self, kind: InputProbeKind) {
        self.state.active[kind.index()] = None;
        self.enqueue_pending(kind);
        self.release_kind_controls(kind);
    }

    fn mark_supported(&mut self, kind: InputProbeKind) {
        let record = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::LiveBehavior,
            CapabilityConfidence::Observed,
            self.state.generation.session(),
            0,
        );
        match kind {
            InputProbeKind::Focus => {
                let _ = self.state.capabilities.set_focus(record);
            }
            InputProbeKind::BracketedPaste => {
                let _ = self.state.capabilities.set_bracketed_paste(record);
            }
            InputProbeKind::MouseCell => {
                let mouse = self.state.capabilities.mouse;
                if let Ok(mouse) = mouse.with_evidence(crate::MouseProtocol::Cell, record) {
                    let _ = self.state.capabilities.set_mouse(mouse);
                }
            }
            InputProbeKind::MouseMotion => {
                let mouse = self.state.capabilities.mouse;
                if let Ok(mouse) = mouse.with_motion_evidence(record) {
                    let _ = self.state.capabilities.set_mouse(mouse);
                }
            }
            InputProbeKind::MousePixel => {
                let mouse = self.state.capabilities.mouse;
                if let Ok(mouse) = mouse.with_evidence(crate::MouseProtocol::Pixel, record) {
                    let _ = self.state.capabilities.set_mouse(mouse);
                }
            }
        }
    }

    fn kind_for_token(&self, token: ProbeToken) -> Option<InputProbeKind> {
        self.state.selected.iter().copied().find(|kind| self.token(*kind) == Some(token))
    }

    fn acquire_kind_controls(&mut self, kind: InputProbeKind) {
        for control in kind.controls() {
            let index = control.index();
            self.state.control_refs[index] = self.state.control_refs[index].saturating_add(1);
        }
    }

    fn release_kind_controls(&mut self, kind: InputProbeKind) {
        for control in kind.controls().iter().rev() {
            let index = control.index();
            if self.state.control_refs[index] == 0 {
                continue;
            }
            self.state.control_refs[index] -= 1;
            if self.state.control_refs[index] == 0 {
                self.queue_restoration(kind, control.disable_query());
            }
        }
    }

    fn release_all_controls(&mut self) {
        let mut controls = Vec::new();
        for (index, references) in self.state.control_refs.iter_mut().enumerate().rev() {
            if *references == 0 {
                continue;
            }
            *references = 0;
            let control = match index {
                0 => InputModeControl::Focus,
                1 => InputModeControl::BracketedPaste,
                2 => InputModeControl::MouseCell,
                3 => InputModeControl::MouseMotion,
                4 => InputModeControl::MouseSgr,
                5 => InputModeControl::MousePixel,
                _ => continue,
            };
            controls.push(control);
        }
        for control in controls {
            let kind = self
                .state
                .selected
                .iter()
                .copied()
                .find(|selected| selected.controls().contains(&control))
                .unwrap_or(InputProbeKind::Focus);
            self.queue_restoration(kind, control.disable_query());
        }
    }

    fn queue_restoration(&mut self, kind: InputProbeKind, query: &[u8]) {
        if self.state.restorations.iter().any(|queued| queued == query)
            || self.state.restorations.len() >= MAX_RESTORATION_QUERIES
        {
            return;
        }
        let query = query.to_vec();
        self.state.restorations.push_back(query.clone());
        self.push_event(InputProbeEvent::Restored { kind, query });
    }

    fn enqueue_pending(&mut self, kind: InputProbeKind) {
        if self.state.selected.contains(&kind) && !self.state.pending.contains(&kind) {
            self.state.pending.push_back(kind);
        }
    }

    fn push_event(&mut self, event: InputProbeEvent) {
        if self.state.events.len() < MAX_INPUT_PROBE_EVENTS {
            self.state.events.push_back(event);
        }
    }
}

impl ProbeEventSink for InputProbe {
    fn probe_started(&mut self, start: &ProbeStart) {
        let Some(kind) = self.state.selected.iter().copied().find(|kind| {
            start.name == kind.name()
                && start.query == kind.enable_query()
                && start.generation == self.state.generation
        }) else {
            return;
        };
        if self.state.active[kind.index()].is_some() {
            return;
        }
        self.state.active[kind.index()] =
            Some(ActiveInputProbe { token: start.token, generation: start.generation.clone() });
        self.state.attempts[kind.index()] = self.state.attempts[kind.index()].saturating_add(1);
        if let Some(index) = self.state.pending.iter().position(|pending| *pending == kind) {
            let _ = self.state.pending.remove(index);
        }
        self.acquire_kind_controls(kind);
    }

    fn probe_input(&mut self, record: &crate::TerminalInputEvent) -> Vec<ProbeToken> {
        self.observed_tokens(record)
    }

    fn probe_input_error(&mut self, record: &crate::TerminalInputEvent) -> Vec<ProbeToken> {
        self.failed_tokens(record)
    }

    fn probe_event(&mut self, event: &ProbeEvent) {
        self.apply_probe_event(event);
    }

    fn probe_generation_changed(&mut self, generation: &ProbeGeneration) {
        self.set_generation(generation);
    }
}

impl Default for InputProbe {
    fn default() -> Self {
        Self::with_generation_and_deadline(
            InputProbeKind::ALL,
            ProbeGeneration::default(),
            DEFAULT_INPUT_PROBE_DEADLINE_MS,
        )
    }
}

fn event_token(event: &ProbeEvent) -> ProbeToken {
    match event {
        ProbeEvent::Completed { token, .. }
        | ProbeEvent::TimedOut { token, .. }
        | ProbeEvent::Cancelled { token, .. }
        | ProbeEvent::Closed { token, .. }
        | ProbeEvent::Rejected { token, .. }
        | ProbeEvent::StaleGeneration { token, .. }
        | ProbeEvent::Duplicate { token, .. }
        | ProbeEvent::Late { token, .. } => *token,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{InputParser, InputReplyKind, ProbeDispatcher, TerminalInputEvent};

    fn record(event: InputEvent) -> TerminalInputEvent {
        TerminalInputEvent { session_generation: 0, route_generation: String::from("0"), event }
    }

    #[test]
    fn selected_subsets_have_independent_activation_and_fallback() {
        let probe = InputProbe::new(
            [InputProbeKind::Focus, InputProbeKind::MousePixel],
            ProbeLimits::DEFAULT,
        )
        .expect("probe");
        assert_eq!(probe.kinds(), &[InputProbeKind::Focus, InputProbeKind::MousePixel]);
        assert!(!probe.capabilities().supports_focus());
        assert!(probe.capabilities().mouse.supports_classic());
        assert!(!probe.capabilities().mouse.supports_pixel());
        assert!(probe.has_pending_queries());
        assert!(InputProbeKind::MousePixel.query().ends_with(b"\x1b[?1016h"));
    }

    #[test]
    fn observation_completion_does_not_retain_paste_text() {
        let mut dispatcher = ProbeDispatcher::default();
        let mut probe =
            InputProbe::new([InputProbeKind::BracketedPaste], ProbeLimits::DEFAULT).expect("probe");
        let starts = probe.start(&mut dispatcher, 0).expect("start");
        assert_eq!(starts.len(), 1);
        assert_eq!(starts[0].query, BRACKETED_PASTE_MODE_ENABLE);
        let events = probe
            .poll(&mut dispatcher, [record(InputEvent::Paste(String::from("secret")))], 1)
            .expect("observation");
        assert!(events.iter().any(|event| matches!(
            event,
            InputProbeEvent::Observed { kind: InputProbeKind::BracketedPaste }
        )));
        assert!(events.iter().all(|event| !matches!(
            event,
            InputProbeEvent::Probe(ProbeEvent::Completed { payload, .. }) if payload == "secret"
        )));
        assert!(probe.capabilities().supports_bracketed_paste());
        assert_eq!(probe.drain_restoration_queries(), vec![BRACKETED_PASTE_MODE_DISABLE.to_vec()]);
        assert_eq!(dispatcher.outstanding(), 0);
    }

    #[test]
    fn mouse_observations_enable_each_selected_feature() {
        let mut dispatcher =
            ProbeDispatcher::new(ProbeLimits { max_outstanding_probes: 3, ..ProbeLimits::DEFAULT })
                .expect("dispatcher");
        let mut probe = InputProbe::new(
            [InputProbeKind::MouseCell, InputProbeKind::MouseMotion, InputProbeKind::MousePixel],
            ProbeLimits { max_outstanding_probes: 3, ..ProbeLimits::DEFAULT },
        )
        .expect("probe");
        assert_eq!(probe.start(&mut dispatcher, 0).expect("starts").len(), 3);
        let mouse = crate::MouseEvent {
            button: crate::MouseButton::Primary,
            action: MouseAction::Press,
            column: 2,
            row: 3,
            motion: false,
            modifiers: sytui_protocol::Modifiers::empty(),
        };
        probe.poll(&mut dispatcher, [record(InputEvent::Mouse(mouse))], 1).expect("cell/pixel");
        assert!(probe.capabilities().mouse.supports_cell());
        assert!(probe.capabilities().mouse.supports_pixel());
        assert!(!probe.capabilities().mouse.supports_motion());

        let motion = crate::MouseEvent { action: MouseAction::Motion, motion: true, ..mouse };
        probe.poll(&mut dispatcher, [record(InputEvent::Mouse(motion))], 2).expect("motion");
        assert!(probe.capabilities().mouse.supports_motion());
        assert_eq!(dispatcher.outstanding(), 0);
    }

    #[test]
    fn timeout_and_close_queue_mode_resets_without_leaks() {
        let limits =
            ProbeLimits { max_outstanding_probes: 2, max_deadline_ms: 10, ..ProbeLimits::DEFAULT };
        let mut dispatcher = ProbeDispatcher::new(limits).expect("dispatcher");
        let mut probe = InputProbe::new([InputProbeKind::Focus, InputProbeKind::MouseCell], limits)
            .expect("probe");
        assert_eq!(probe.start(&mut dispatcher, 0).expect("starts").len(), 2);
        probe.poll(&mut dispatcher, [], 11).expect("timeout");
        assert_eq!(dispatcher.outstanding(), 0);
        let first_restore = probe.drain_restoration_queries();
        assert!(first_restore.iter().any(|query| query == FOCUS_MODE_DISABLE));
        assert!(first_restore.iter().any(|query| query == b"\x1b[?1006l"));
        assert!(first_restore.iter().any(|query| query == b"\x1b[?1000l"));

        let _ = probe.start(&mut dispatcher, 12).expect("retry");
        assert_eq!(dispatcher.outstanding(), 2);
        dispatcher.close(&mut [&mut probe]);
        assert_eq!(dispatcher.outstanding(), 0);
        assert!(!probe.drain_restoration_queries().is_empty());
    }

    #[test]
    fn parser_error_cancels_active_modes_and_restores_controls() {
        let limits = ProbeLimits { max_outstanding_probes: 2, ..ProbeLimits::DEFAULT };
        let mut dispatcher = ProbeDispatcher::new(limits).expect("dispatcher");
        let mut probe =
            InputProbe::new([InputProbeKind::Focus, InputProbeKind::BracketedPaste], limits)
                .expect("probe");
        assert_eq!(probe.start(&mut dispatcher, 0).expect("starts").len(), 2);
        let events = probe
            .poll(
                &mut dispatcher,
                [record(InputEvent::Error(crate::InputParserError {
                    code: crate::InputErrorCode::MalformedUtf8,
                    class: crate::InputErrorClass::InvalidInput,
                    expected: String::from("UTF-8"),
                    received: String::from("invalid"),
                    remedy: String::from("retry"),
                }))],
                1,
            )
            .expect("error cancellation");
        assert_eq!(dispatcher.outstanding(), 0);
        assert_eq!(
            events
                .iter()
                .filter(|event| matches!(
                    event,
                    InputProbeEvent::Probe(ProbeEvent::Cancelled { .. })
                ))
                .count(),
            2
        );
        let restores = probe.drain_restoration_queries();
        assert!(restores.iter().any(|query| query == FOCUS_MODE_DISABLE));
        assert!(restores.iter().any(|query| query == BRACKETED_PASTE_MODE_DISABLE));
    }

    #[test]
    fn generation_change_fences_old_records_and_resets_subset() {
        let mut dispatcher = ProbeDispatcher::default();
        let mut probe =
            InputProbe::new([InputProbeKind::Focus], ProbeLimits::DEFAULT).expect("probe");
        assert_eq!(probe.start(&mut dispatcher, 0).expect("start").len(), 1);
        let next = ProbeGeneration::new(1, "route-2").expect("generation");
        dispatcher.reconnect(next.clone(), 1, &mut [&mut probe]).expect("reconnect");
        assert_eq!(probe.generation(), &next);
        assert_eq!(probe.capabilities().session_generation(), 1);
        assert!(!probe.capabilities().supports_focus());
        assert_eq!(probe.drain_restoration_queries(), vec![FOCUS_MODE_DISABLE.to_vec()]);
        assert_eq!(dispatcher.outstanding(), 0);
        let _ = probe.start(&mut dispatcher, 2).expect("new start");
        let stale = TerminalInputEvent {
            session_generation: 0,
            route_generation: String::from("0"),
            event: InputEvent::Focus(true),
        };
        probe.poll(&mut dispatcher, [stale], 3).expect("stale record");
        assert!(!probe.capabilities().supports_focus());
    }

    #[test]
    fn parser_replay_produces_focus_paste_and_mouse_observations() {
        let mut parser = InputParser::new();
        let result = parser.feed(b"\x1b[I\x1b[200~draft\x1b[201~\x1b[<0;2;3M\x1b[<32;2;3M", 1);
        assert!(result.events.iter().any(|record| matches!(record.event, InputEvent::Focus(true))));
        assert!(result.events.iter().any(|record| matches!(record.event, InputEvent::Paste(_))));
        assert!(result.events.iter().any(|record| matches!(record.event, InputEvent::Mouse(_))));
        assert!(
            result.events.iter().any(|record| matches!(
                record.event,
                InputEvent::Reply { kind: InputReplyKind::Csi, .. }
            )) || result.events.iter().any(|record| matches!(record.event, InputEvent::Mouse(_)))
        );
    }
}
