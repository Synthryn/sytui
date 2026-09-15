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

/// Name used by the shared dispatcher for the keyboard capability query.
pub const KEYBOARD_PROBE_NAME: &str = "input.keyboard";
/// Compatibility spelling for the enhanced keyboard probe name.
pub const ENHANCED_KEYBOARD_PROBE_NAME: &str = KEYBOARD_PROBE_NAME;
/// Query the terminal's current Kitty keyboard enhancement flags.
pub const KITTY_KEYBOARD_QUERY: &[u8] = b"\x1b[?u";
/// Compatibility spelling for the enhanced keyboard query.
pub const ENHANCED_KEYBOARD_QUERY: &[u8] = KITTY_KEYBOARD_QUERY;
/// Compatibility spelling for the fixed keyboard probe query.
pub const KITTY_KEYBOARD_PROBE_QUERY: &[u8] = KITTY_KEYBOARD_QUERY;
/// Restore the keyboard mode pushed by [`encode_keyboard_flags`].
pub const KITTY_KEYBOARD_POP: &[u8] = b"\x1b[<u";
/// Cancel a partially written Kitty control sequence without touching the
/// mode stack owned by the caller.
pub const KITTY_KEYBOARD_CANCEL: &[u8] = b"\x18";
/// Enable every Kitty keyboard enhancement understood by this boundary.
pub const KITTY_KEYBOARD_ENABLE: &[u8] = b"\x1b[>31u";
/// Push a known-reset Kitty keyboard mode.
pub const KITTY_KEYBOARD_DISABLE: &[u8] = b"\x1b[>0u";
/// Reset the active Kitty keyboard mode by popping the saved mode.
pub const KITTY_KEYBOARD_RESET: &[u8] = KITTY_KEYBOARD_POP;
/// Compatibility spelling for keyboard-mode restoration.
pub const KITTY_KEYBOARD_RESTORE: &[u8] = KITTY_KEYBOARD_POP;
/// Maximum bytes in the bounded keyboard capability query.
pub const MAX_KEYBOARD_PROBE_QUERY_BYTES: usize = 16;
/// Maximum bytes in a keyboard capability reply payload.
pub const MAX_KEYBOARD_PROBE_REPLY_BYTES: usize = 16;
/// Default deadline for a keyboard capability query.
pub const DEFAULT_KEYBOARD_PROBE_DEADLINE_MS: u64 = 250;
/// Compatibility spelling for the keyboard probe deadline.
pub const DEFAULT_ENHANCED_KEYBOARD_PROBE_DEADLINE_MS: u64 = DEFAULT_KEYBOARD_PROBE_DEADLINE_MS;
/// Resource request for the fixed keyboard capability query.
pub const KEYBOARD_PROBE_REQUEST: ProbeRequest = ProbeRequest {
    query_bytes: KITTY_KEYBOARD_QUERY.len(),
    deadline_ms: DEFAULT_KEYBOARD_PROBE_DEADLINE_MS,
    max_retries: 0,
    image_query_bytes: 0,
};
/// Compatibility spelling for the keyboard probe resource request.
pub const KITTY_KEYBOARD_PROBE_REQUEST: ProbeRequest = KEYBOARD_PROBE_REQUEST;

/// Maximum queued keyboard-mode pops retained for output retry.
pub const MAX_KEYBOARD_RESTORATION_QUERIES: usize = 64;
const KEYBOARD_PROBE_MATCHER_PREFIX: &str = "__sytui_keyboard_probe__";

/// A parsed Kitty keyboard capability reply.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct KeyboardProbeReply {
    /// Protocol family established by the query reply.
    pub protocol: KeyboardProtocol,
    /// Protocol version represented by the Kitty query contract.
    pub version: KeyboardProtocolVersion,
    /// Flags reported by the terminal after unsupported bits are removed.
    pub flags: KeyboardFlags,
    /// Original bounded wire flags, retained for diagnostics.
    pub reported_flags: KeyboardFlags,
}

/// Compatibility spelling for a parsed enhanced-keyboard reply.
pub type EnhancedKeyboardProbeReply = KeyboardProbeReply;

/// Evidence collected independently for one keyboard generation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KeyboardProbeCapabilities {
    /// Session and route generation owning all evidence below.
    pub generation: ProbeGeneration,
    /// Common keyboard projection for consumers that do not need probe-only
    /// evidence such as associated text and alternate-key observations.
    pub keyboard: KeyboardCapabilities,
    /// Protocol family established by a valid query reply.
    pub protocol: KeyboardProtocol,
    /// Version established by the protocol query.
    pub version: KeyboardProtocolVersion,
    /// Requested flags that this boundary understands and may negotiate.
    pub flags: KeyboardFlags,
    /// Flags active when the last query ran. These are state, not support.
    pub current_flags: KeyboardFlags,
    /// Evidence for the protocol family.
    pub protocol_evidence: CapabilityEvidenceRecord,
    /// Evidence for the protocol version.
    pub version_evidence: CapabilityEvidenceRecord,
    /// Evidence for the returned flag set.
    pub flags_evidence: CapabilityEvidenceRecord,
    /// Evidence for press, repeat, and release reports.
    pub phases: KeyPhaseCapabilities,
    /// Evidence that modifier fields were observed and decoded.
    pub modifiers: CapabilityEvidenceRecord,
    /// Evidence that Kitty super-modifier state was observed and decoded.
    pub super_modifier: CapabilityEvidenceRecord,
    /// Evidence that Kitty hyper-modifier state was observed and decoded.
    pub hyper_modifier: CapabilityEvidenceRecord,
    /// Evidence that alternate physical keys were observed and decoded.
    pub alternate_keys: CapabilityEvidenceRecord,
    /// Evidence that a Kitty base-layout key code was observed and decoded.
    pub base_layout_key: CapabilityEvidenceRecord,
    /// Evidence that a key carried associated committed text.
    pub associated_text: CapabilityEvidenceRecord,
}

/// Compatibility spelling for callers that use the longer capability name.
pub type EnhancedKeyboardCapabilities = KeyboardProbeCapabilities;

impl KeyboardProbeCapabilities {
    /// Construct a conservative capability set for `generation`.
    #[must_use]
    pub fn unknown(generation: ProbeGeneration) -> Self {
        let session = generation.session();
        let unknown = CapabilityEvidenceRecord::unknown(session);
        let mut capabilities = Self {
            generation,
            keyboard: KeyboardCapabilities::unknown(session),
            protocol: KeyboardProtocol::Classic,
            version: KeyboardProtocolVersion::CLASSIC,
            flags: KeyboardFlags::empty(),
            current_flags: KeyboardFlags::empty(),
            protocol_evidence: unknown,
            version_evidence: unknown,
            flags_evidence: unknown,
            phases: KeyPhaseCapabilities::classic(session),
            modifiers: unknown,
            super_modifier: unknown,
            hyper_modifier: unknown,
            alternate_keys: unknown,
            base_layout_key: unknown,
            associated_text: unknown,
        };
        capabilities.refresh_keyboard();
        capabilities
    }

    /// Construct the disabled result retained after a failed probe.
    #[must_use]
    pub fn disabled(generation: ProbeGeneration) -> Self {
        Self::unknown(generation)
    }

    /// Construct the protocol and flag evidence from a valid query reply.
    #[must_use]
    pub fn supported(generation: ProbeGeneration, flags: KeyboardFlags) -> Self {
        let session = generation.session();
        let record = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Observed,
            session,
            0,
        );
        let mut capabilities = Self {
            generation,
            keyboard: KeyboardCapabilities::unknown(session),
            protocol: KeyboardProtocol::Kitty,
            version: KeyboardProtocolVersion::KITTY,
            flags: flags.supported(),
            current_flags: flags.supported(),
            protocol_evidence: record,
            version_evidence: record,
            flags_evidence: record,
            phases: KeyPhaseCapabilities::classic(session),
            modifiers: CapabilityEvidenceRecord::unknown(session),
            super_modifier: CapabilityEvidenceRecord::unknown(session),
            hyper_modifier: CapabilityEvidenceRecord::unknown(session),
            alternate_keys: CapabilityEvidenceRecord::unknown(session),
            base_layout_key: CapabilityEvidenceRecord::unknown(session),
            associated_text: CapabilityEvidenceRecord::unknown(session),
        };
        capabilities.refresh_keyboard();
        capabilities
    }

    /// Construct protocol/current-state evidence without claiming support for
    /// any enhancement flag.
    #[must_use]
    pub fn protocol_observed(generation: ProbeGeneration, current_flags: KeyboardFlags) -> Self {
        let session = generation.session();
        let record = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Observed,
            session,
            0,
        );
        let mut capabilities = Self::unknown(generation);
        capabilities.protocol = KeyboardProtocol::Kitty;
        capabilities.version = KeyboardProtocolVersion::KITTY;
        capabilities.current_flags = current_flags.supported();
        capabilities.protocol_evidence = record;
        capabilities.version_evidence = record;
        capabilities.refresh_keyboard();
        capabilities
    }

    /// Construct a projection from a parsed capability reply.
    #[must_use]
    pub fn from_reply(generation: ProbeGeneration, reply: KeyboardProbeReply) -> Self {
        Self::supported(generation, reply.flags)
    }

    /// Convert this probe projection to the common keyboard capability type.
    #[must_use]
    pub const fn keyboard(&self) -> KeyboardCapabilities {
        self.keyboard
    }

    /// Return the common input projection for this keyboard generation.
    #[must_use]
    pub fn input_capabilities(&self) -> InputCapabilities {
        InputCapabilities::classic_for_session(self.generation.session())
            .with_keyboard(self.keyboard)
            .unwrap_or_else(|_| InputCapabilities::classic_for_session(self.generation.session()))
    }

    /// Return whether `protocol` is current and proven.
    #[must_use]
    pub fn supports_protocol(&self, protocol: KeyboardProtocol) -> bool {
        if protocol == KeyboardProtocol::Classic {
            return true;
        }
        (self.protocol == protocol
            || (matches!(protocol, KeyboardProtocol::CsiU)
                && matches!(self.protocol, KeyboardProtocol::Kitty)))
            && self.protocol_evidence.is_current(self.generation.session())
            && self.protocol_evidence.enables()
    }

    /// Return protocol evidence for this generation.
    #[must_use]
    pub const fn protocol_evidence(&self) -> CapabilityEvidenceRecord {
        self.protocol_evidence
    }

    /// Return flag evidence for this generation.
    #[must_use]
    pub const fn flags_evidence(&self) -> CapabilityEvidenceRecord {
        self.flags_evidence
    }

    /// Return whether any accepted enhancement flag is available.
    #[must_use]
    pub fn supports_enhancements(&self) -> bool {
        self.flags_evidence.is_current(self.generation.session())
            && self.flags_evidence.enables()
            && !self.flags.is_empty()
    }

    /// Return whether one negotiated flag is current and proven.
    #[must_use]
    pub fn supports_flag(&self, flag: u16) -> bool {
        flag != 0
            && flag & !KeyboardFlags::SUPPORTED == 0
            && self.flags_evidence.is_current(self.generation.session())
            && self.flags_evidence.enables()
            && self.flags.contains(flag)
    }

    /// Return whether a flag was active in the last terminal query.
    #[must_use]
    pub fn current_flag(&self, flag: u16) -> bool {
        flag != 0 && flag & !KeyboardFlags::SUPPORTED == 0 && self.current_flags.contains(flag)
    }

    /// Return whether press reports are available through the legacy fallback.
    #[must_use]
    pub fn supports_press(&self) -> bool {
        self.phases.supports(KeyPhase::Press)
    }

    /// Return whether repeat reports were directly observed.
    #[must_use]
    pub fn supports_repeat(&self) -> bool {
        self.phases.supports(KeyPhase::Repeat)
    }

    /// Return whether release reports were directly observed.
    #[must_use]
    pub fn supports_release(&self) -> bool {
        self.phases.supports(KeyPhase::Release)
    }

    /// Return whether modifier fields were directly observed.
    #[must_use]
    pub fn supports_modifiers(&self) -> bool {
        current(self.modifiers, self.generation.session())
    }

    /// Return whether Kitty super-modifier evidence was directly observed.
    #[must_use]
    pub fn supports_super(&self) -> bool {
        current(self.super_modifier, self.generation.session())
    }

    /// Return whether Kitty hyper-modifier evidence was directly observed.
    #[must_use]
    pub fn supports_hyper(&self) -> bool {
        current(self.hyper_modifier, self.generation.session())
    }

    /// Return whether alternate physical keys were directly observed.
    #[must_use]
    pub fn supports_alternate_keys(&self) -> bool {
        current(self.alternate_keys, self.generation.session())
    }

    /// Return whether a Kitty base-layout key code was directly observed.
    #[must_use]
    pub fn supports_base_layout_key(&self) -> bool {
        current(self.base_layout_key, self.generation.session())
    }

    /// Alias for [`Self::supports_base_layout_key`].
    #[must_use]
    pub fn supports_base_code(&self) -> bool {
        self.supports_base_layout_key()
    }

    /// Return whether associated committed text was directly observed.
    #[must_use]
    pub fn supports_associated_text(&self) -> bool {
        current(self.associated_text, self.generation.session())
    }

    /// Alias for [`Self::supports_associated_text`].
    #[must_use]
    pub fn supports_text(&self) -> bool {
        self.supports_associated_text()
    }

    fn observe_key(&mut self, event: &KeyEvent) {
        let record = live_evidence(self.generation.session());
        self.phases.press = self.phases.press.merge(record);
        match event.phase {
            KeyPhase::Press => {}
            KeyPhase::Repeat => self.phases.repeat = self.phases.repeat.merge(record),
            KeyPhase::Release => self.phases.release = self.phases.release.merge(record),
        }
        // A successfully decoded key report has a validated modifier field,
        // including the explicit empty value used for an unmodified key.
        self.modifiers = self.modifiers.merge(record);
        if event.modifiers.contains(sytui_protocol::Modifiers::SUPER) {
            self.super_modifier = self.super_modifier.merge(record);
        }
        if event.modifiers.contains(sytui_protocol::Modifiers::HYPER) {
            self.hyper_modifier = self.hyper_modifier.merge(record);
        }
        if event.shifted_key.is_some() || event.base_layout_key.is_some() {
            self.alternate_keys = self.alternate_keys.merge(record);
        }
        if event.base_layout_key.is_some() {
            self.base_layout_key = self.base_layout_key.merge(record);
        }
        if event.text.is_some() {
            self.associated_text = self.associated_text.merge(record);
        }
        self.refresh_keyboard();
    }

    fn refresh_keyboard(&mut self) {
        self.keyboard = KeyboardCapabilities {
            protocol: self.protocol,
            version: self.version,
            flags: self.flags,
            protocol_evidence: self.protocol_evidence,
            phases: self.phases,
            modifiers: self.modifiers,
            super_modifier: self.super_modifier,
            hyper_modifier: self.hyper_modifier,
            alternate_keys: self.alternate_keys,
            base_layout_key: self.base_layout_key,
            associated_text: self.associated_text,
        };
    }
}

/// Lifecycle state of one enhanced keyboard probe.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum KeyboardProbeStatus {
    /// No query has completed yet.
    Pending,
    /// The terminal returned a valid Kitty flag report.
    Supported(KeyboardProbeCapabilities),
    /// The query timed out, was cancelled, or was closed.
    Quiet(KeyboardProbeCapabilities),
    /// A correlated reply violated the bounded keyboard reply contract.
    Malformed(KeyboardProbeCapabilities),
}

impl KeyboardProbeStatus {
    /// Return whether the Kitty protocol query succeeded.
    #[must_use]
    pub const fn is_supported(&self) -> bool {
        matches!(self, Self::Supported(_))
    }

    /// Return whether no trustworthy reply arrived.
    #[must_use]
    pub const fn is_quiet(&self) -> bool {
        matches!(self, Self::Quiet(_))
    }

    /// Return whether the reply was malformed.
    #[must_use]
    pub const fn is_malformed(&self) -> bool {
        matches!(self, Self::Malformed(_))
    }

    /// Return the settled capability projection, if any.
    #[must_use]
    pub const fn capabilities(&self) -> Option<&KeyboardProbeCapabilities> {
        match self {
            Self::Pending => None,
            Self::Supported(capabilities)
            | Self::Quiet(capabilities)
            | Self::Malformed(capabilities) => Some(capabilities),
        }
    }
}

/// Compatibility spelling for the enhanced keyboard status.
pub type EnhancedKeyboardProbeStatus = KeyboardProbeStatus;

/// A keyboard probe lifecycle event uses the shared coordinator event shape.
pub type KeyboardProbeEvent = ProbeEvent;

/// A prepared keyboard query submitted to the shared dispatcher.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KeyboardProbeRequest {
    /// Generation captured for this query.
    pub generation: ProbeGeneration,
    /// Query bytes written to the terminal.
    pub query: Vec<u8>,
    /// Correlation and resource specification for the query.
    pub spec: ProbeSpec,
}

impl KeyboardProbeRequest {
    /// Return query bytes without transferring ownership.
    #[must_use]
    pub fn query_bytes(&self) -> &[u8] {
        &self.query
    }
}

/// Compatibility spelling for a prepared enhanced keyboard query.
pub type EnhancedKeyboardProbeRequest = KeyboardProbeRequest;

/// A dispatcher-issued keyboard probe start.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KeyboardProbeStart {
    /// Shared coordinator token.
    pub token: ProbeToken,
    /// Generation captured at admission.
    pub generation: ProbeGeneration,
    /// Query bytes associated with `token`.
    pub query: Vec<u8>,
}

impl KeyboardProbeStart {
    /// Return the generic shared-dispatcher start representation.
    #[must_use]
    pub fn as_probe_start(&self) -> ProbeStart {
        ProbeStart {
            token: self.token,
            name: String::from(KEYBOARD_PROBE_NAME),
            generation: self.generation.clone(),
            query: self.query.clone(),
        }
    }
}

/// Compatibility spelling for an enhanced keyboard probe start.
pub type EnhancedKeyboardProbeStart = KeyboardProbeStart;

/// Errors returned by keyboard query parsing and negotiation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum KeyboardProbeError {
    /// The shared dispatcher rejected query admission.
    Coordination(ProbeCoordinationError),
    /// A second query was requested while one is pending.
    AlreadyPending,
    /// No prepared query exists to bind.
    NotPrepared,
    /// The dispatcher start did not match this probe's request.
    InvalidStart,
    /// A negotiation was requested before a valid query reply.
    NotSupported,
    /// A second mode push was requested without restoring the first.
    AlreadyNegotiated,
    /// A new negotiation is blocked by an unacknowledged mode restoration.
    CleanupPending,
    /// No parser-supported enhancement flags were requested.
    NoFlags,
    /// The reply was not an exact bounded keyboard capability reply.
    MalformedReply,
    /// The reply exceeded its bounded payload size.
    ReplyTooLong,
    /// The reply flags did not fit the bounded wire representation.
    InvalidFlags,
}

impl fmt::Display for KeyboardProbeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Coordination(error) => error.fmt(formatter),
            Self::AlreadyPending => formatter.write_str("keyboard probe is already pending"),
            Self::NotPrepared => formatter.write_str("keyboard probe is not prepared"),
            Self::InvalidStart => formatter.write_str("keyboard probe start is invalid"),
            Self::NotSupported => formatter.write_str("Kitty keyboard protocol is not supported"),
            Self::AlreadyNegotiated => {
                formatter.write_str("keyboard probe mode is already negotiated")
            }
            Self::CleanupPending => {
                formatter.write_str("keyboard probe cleanup is awaiting output acknowledgement")
            }
            Self::NoFlags => {
                formatter.write_str("keyboard probe has no supported flags to negotiate")
            }
            Self::MalformedReply => formatter.write_str("keyboard probe reply is malformed"),
            Self::ReplyTooLong => formatter.write_str("keyboard probe reply is too long"),
            Self::InvalidFlags => formatter.write_str("keyboard probe flags are invalid"),
        }
    }
}

impl std::error::Error for KeyboardProbeError {}

impl From<ProbeCoordinationError> for KeyboardProbeError {
    fn from(error: ProbeCoordinationError) -> Self {
        Self::Coordination(error)
    }
}

/// Compatibility spelling for enhanced keyboard query errors.
pub type EnhancedKeyboardProbeError = KeyboardProbeError;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum KeyboardProbeStage {
    Query,
    Confirming,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct PendingKeyboardReply {
    token: ProbeToken,
    reply: Result<KeyboardProbeReply, KeyboardProbeError>,
}

/// A temporary Kitty keyboard mode or incomplete write that still requires an
/// acknowledged recovery sequence.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KeyboardModeRestoration {
    /// Generation that owns the pushed mode.
    pub generation: ProbeGeneration,
    /// Flags associated with the mode that this recovery preserves.
    pub flags: KeyboardFlags,
    /// Sequence that restores the mode or cancels an incomplete write.
    pub query: Vec<u8>,
}

/// Passive, generation-scoped Kitty keyboard capability adapter.
#[derive(Clone, Debug)]
pub struct EnhancedKeyboardProbe {
    generation: ProbeGeneration,
    request: Option<KeyboardProbeRequest>,
    token: Option<ProbeToken>,
    stage: Option<KeyboardProbeStage>,
    pending_reply: Option<PendingKeyboardReply>,
    write_acknowledged: bool,
    attempt: u64,
    current_flags: KeyboardFlags,
    requested_flags: KeyboardFlags,
    capabilities: KeyboardProbeCapabilities,
    status: KeyboardProbeStatus,
    negotiated_flags: KeyboardFlags,
    mode_generation: Option<ProbeGeneration>,
    /// Prior owner and flags retained when a push write stops before its
    /// terminal byte. This must be cancelled, never popped.
    incomplete_mode: Option<(ProbeGeneration, KeyboardFlags)>,
    restorations: VecDeque<KeyboardModeRestoration>,
}

/// Compatibility spelling for the passive adapter.
pub type KeyboardProbe = EnhancedKeyboardProbe;

impl Default for EnhancedKeyboardProbe {
    fn default() -> Self {
        Self::new()
    }
}

impl EnhancedKeyboardProbe {
    /// Construct a probe for the initial terminal generation.
    #[must_use]
    pub fn new() -> Self {
        Self::with_generation(ProbeGeneration::default())
    }

    /// Construct a probe for an explicit session and route generation.
    #[must_use]
    pub fn with_generation(generation: ProbeGeneration) -> Self {
        let capabilities = KeyboardProbeCapabilities::unknown(generation.clone());
        Self {
            generation,
            request: None,
            token: None,
            stage: None,
            pending_reply: None,
            write_acknowledged: false,
            attempt: 0,
            current_flags: KeyboardFlags::empty(),
            requested_flags: KeyboardFlags::empty(),
            capabilities,
            status: KeyboardProbeStatus::Pending,
            negotiated_flags: KeyboardFlags::empty(),
            mode_generation: None,
            incomplete_mode: None,
            restorations: VecDeque::new(),
        }
    }

    /// Return the fixed Kitty keyboard capability query.
    #[must_use]
    pub const fn query() -> &'static [u8] {
        KITTY_KEYBOARD_QUERY
    }

    /// Build the fixed query specification for the shared dispatcher.
    ///
    /// # Errors
    ///
    /// Returns a coordination error only if this fixed contract violates the
    /// shared matcher or probe-name bounds.
    pub fn specification() -> Result<ProbeSpec, ProbeCoordinationError> {
        let matcher = ProbeMatcher::new(InputReplyKind::Csi, "u")?;
        ProbeSpec::new(KEYBOARD_PROBE_NAME, KEYBOARD_PROBE_REQUEST, matcher)
    }

    /// Compatibility spelling for [`Self::specification`].
    ///
    /// # Errors
    ///
    /// Returns the same fixed-contract error as [`Self::specification`].
    pub fn spec() -> Result<ProbeSpec, ProbeCoordinationError> {
        Self::specification()
    }

    /// Return the current generation.
    #[must_use]
    pub const fn generation(&self) -> &ProbeGeneration {
        &self.generation
    }

    /// Return the current capability projection, including conservative
    /// fallback evidence before the query settles.
    #[must_use]
    pub const fn capabilities(&self) -> &KeyboardProbeCapabilities {
        &self.capabilities
    }

    /// Return the latest query status.
    #[must_use]
    pub const fn status(&self) -> &KeyboardProbeStatus {
        &self.status
    }

    /// Return whether a valid Kitty capability reply has completed.
    #[must_use]
    pub const fn is_supported(&self) -> bool {
        self.status.is_supported()
    }

    /// Return direct protocol evidence for the active generation.
    #[must_use]
    pub const fn evidence(&self) -> CapabilityEvidenceRecord {
        self.capabilities.protocol_evidence
    }

    /// Return the active dispatcher token, if any.
    #[must_use]
    pub const fn token(&self) -> Option<ProbeToken> {
        self.token
    }

    /// Return whether the query is awaiting a reply.
    #[must_use]
    pub const fn is_active(&self) -> bool {
        self.token.is_some()
    }

    /// Return flags accepted by the last negotiation.
    #[must_use]
    pub const fn negotiated_flags(&self) -> KeyboardFlags {
        self.negotiated_flags
    }

    /// Return flags reported by the most recent query response.
    #[must_use]
    pub const fn current_flags(&self) -> KeyboardFlags {
        self.current_flags
    }

    /// Return the parser-supported flags requested by the active push.
    #[must_use]
    pub const fn requested_flags(&self) -> KeyboardFlags {
        self.requested_flags
    }

    /// Prepare the one-shot query for shared-dispatcher admission.
    ///
    /// # Errors
    ///
    /// Returns [`KeyboardProbeError::AlreadyPending`] when a query is already
    /// active, or when this generation already completed its one-shot query.
    pub fn start(
        &mut self,
        generation: ProbeGeneration,
    ) -> Result<KeyboardProbeRequest, KeyboardProbeError> {
        if self.request.is_some() || self.token.is_some() {
            return Err(KeyboardProbeError::AlreadyPending);
        }
        if generation != self.generation {
            self.set_generation(&generation);
        } else if !matches!(self.status, KeyboardProbeStatus::Pending) {
            return Err(KeyboardProbeError::AlreadyPending);
        }
        let prepared =
            self.request_for(KeyboardProbeStage::Query, KITTY_KEYBOARD_QUERY.to_vec())?;
        self.request = Some(prepared.clone());
        self.stage = Some(KeyboardProbeStage::Query);
        self.generation = generation;
        Ok(prepared)
    }

    /// Prepare a query using explicit verb terminology.
    ///
    /// # Errors
    ///
    /// Returns the same error as [`Self::start`].
    pub fn prepare(
        &mut self,
        generation: ProbeGeneration,
    ) -> Result<KeyboardProbeRequest, KeyboardProbeError> {
        self.start(generation)
    }

    /// Build the pending query submission for [`crate::ProbeDispatcher`].
    ///
    /// The caller must first set the dispatcher generation when it differs
    /// from [`Self::generation`].
    ///
    /// # Errors
    ///
    /// Returns [`KeyboardProbeError::NotPrepared`] when [`Self::start`] has
    /// not prepared a query.
    pub fn submission(&self) -> Result<ProbeSubmission, KeyboardProbeError> {
        let request = self.request.as_ref().ok_or(KeyboardProbeError::NotPrepared)?;
        Ok(ProbeSubmission::new(request.spec.clone(), request.query.clone()))
    }

    /// Return the pending query as a dispatcher submission, if any.
    ///
    /// # Errors
    ///
    /// Returns the same error as [`Self::submission`] when no query is
    /// prepared.
    pub fn submissions(&self) -> Result<Vec<ProbeSubmission>, KeyboardProbeError> {
        self.submission().map(|submission| vec![submission])
    }

    /// Bind a dispatcher-issued start to this passive adapter.
    ///
    /// # Errors
    ///
    /// Returns an error when the start differs from this probe's exact
    /// generation, name, or query.
    pub fn bind(&mut self, start: ProbeStart) -> Result<KeyboardProbeStart, KeyboardProbeError> {
        if self.token.is_some() {
            return Err(KeyboardProbeError::InvalidStart);
        }
        let valid = self.request.as_ref().map_or_else(
            || {
                start.name == KEYBOARD_PROBE_NAME
                    && start.generation == self.generation
                    && start.query == KITTY_KEYBOARD_QUERY
            },
            |request| {
                start.name == request.spec.name
                    && start.generation == request.generation
                    && start.query == request.query
            },
        );
        if !valid {
            return if self.request.is_none() {
                Err(KeyboardProbeError::NotPrepared)
            } else {
                Err(KeyboardProbeError::InvalidStart)
            };
        }
        let stage = if start.query == KITTY_KEYBOARD_QUERY {
            Some(KeyboardProbeStage::Query)
        } else if start.query.ends_with(KITTY_KEYBOARD_QUERY) {
            Some(KeyboardProbeStage::Confirming)
        } else {
            return Err(KeyboardProbeError::InvalidStart);
        };
        self.token = Some(start.token);
        self.stage = stage;
        self.write_acknowledged = false;
        Ok(KeyboardProbeStart {
            token: start.token,
            generation: start.generation,
            query: start.query,
        })
    }

    /// Associate a borrowed dispatcher start with this adapter.
    #[must_use]
    pub fn track_start(&mut self, start: &ProbeStart) -> bool {
        self.bind(start.clone()).is_ok()
    }

    /// Alias for [`Self::track_start`].
    #[must_use]
    pub fn attach(&mut self, start: &ProbeStart) -> bool {
        self.track_start(start)
    }

    /// Observe one parsed terminal record without consuming it.
    ///
    /// Only key reports from this generation update live evidence. Text
    /// records remain ordinary legacy input and never synthesize associated
    /// text evidence.
    #[must_use]
    pub fn observe_record(&mut self, record: &TerminalInputEvent) -> bool {
        if !self.status.is_supported() || !same_generation(record, &self.generation) {
            return false;
        }
        let InputEvent::Key(key) = &record.event else { return false };
        if !key.is_enhanced() {
            return false;
        }
        self.capabilities.observe_key(key);
        self.refresh_status_capabilities();
        true
    }

    /// Apply one event emitted by the shared dispatcher.
    pub fn apply_event<E>(&mut self, event: E)
    where
        E: AsRef<ProbeEvent>,
    {
        self.apply_one_event(event.as_ref());
    }

    /// Apply several shared-dispatcher events in order.
    pub fn apply_events<I, E>(&mut self, events: I)
    where
        I: IntoIterator<Item = E>,
        E: AsRef<ProbeEvent>,
    {
        for event in events {
            self.apply_one_event(event.as_ref());
        }
    }

    /// Apply a correlated keyboard reply payload without constructing a
    /// [`ProbeEvent::Completed`] value at the call site.
    #[must_use]
    pub fn apply_reply(
        &mut self,
        token: ProbeToken,
        generation: &ProbeGeneration,
        payload: &str,
    ) -> bool {
        if Some(token) != self.token {
            return false;
        }
        let before = (self.token, self.status.clone());
        self.apply_one_event(&ProbeEvent::Completed {
            token,
            name: String::from(KEYBOARD_PROBE_NAME),
            generation: generation.clone(),
            payload: payload.to_owned(),
        });
        before != (self.token, self.status.clone())
    }

    /// Negotiate a parser-supported flag subset and prepare a confirmation
    /// query for shared-dispatcher admission.
    ///
    /// The returned bytes push only the parser-supported subset and then query
    /// the resulting state. The output owner must acknowledge the restoration
    /// returned by [`Self::restore`] after the temporary mode is finished.
    ///
    /// # Errors
    ///
    /// Returns [`KeyboardProbeError::NotSupported`] before a valid protocol
    /// reply, [`KeyboardProbeError::CleanupPending`] while an earlier pop is
    /// unacknowledged, or [`KeyboardProbeError::AlreadyNegotiated`] while a
    /// confirmation query is active.
    pub fn negotiate(&mut self, requested: KeyboardFlags) -> Result<Vec<u8>, KeyboardProbeError> {
        Ok(self.prepare_negotiation(requested)?.query)
    }

    /// Prepare a push-plus-query confirmation request for the dispatcher.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::negotiate`].
    pub fn prepare_negotiation(
        &mut self,
        requested: KeyboardFlags,
    ) -> Result<KeyboardProbeRequest, KeyboardProbeError> {
        self.prepare_mode(requested, false)
    }

    /// Prepare a temporary known-reset mode (`CSI > 0 u`) and confirmation
    /// query. The mode is still restored with a stack pop after completion.
    pub fn prepare_disable(&mut self) -> Result<KeyboardProbeRequest, KeyboardProbeError> {
        self.prepare_mode(KeyboardFlags::empty(), true)
    }

    /// Prepare the exact known-reset activation bytes for this probe.
    pub fn disable(&mut self) -> Result<Vec<u8>, KeyboardProbeError> {
        Ok(self.prepare_disable()?.query)
    }

    fn prepare_mode(
        &mut self,
        requested: KeyboardFlags,
        allow_empty: bool,
    ) -> Result<KeyboardProbeRequest, KeyboardProbeError> {
        if !self.status.is_supported() {
            return Err(KeyboardProbeError::NotSupported);
        }
        if self.request.is_some()
            || self.token.is_some()
            || self.mode_generation.is_some()
            || self.incomplete_mode.is_some()
        {
            return Err(if self.restorations.is_empty() {
                KeyboardProbeError::AlreadyNegotiated
            } else {
                KeyboardProbeError::CleanupPending
            });
        }
        if !self.restorations.is_empty() {
            return Err(KeyboardProbeError::CleanupPending);
        }
        let requested = requested.supported();
        if requested.is_empty() && !allow_empty {
            return Err(KeyboardProbeError::NoFlags);
        }
        self.attempt = self.attempt.saturating_add(1);
        let mut query = encode_keyboard_flags(requested);
        query.extend_from_slice(KITTY_KEYBOARD_QUERY);
        let prepared = self.request_for(KeyboardProbeStage::Confirming, query)?;
        self.requested_flags = requested;
        self.negotiated_flags = requested;
        self.stage = Some(KeyboardProbeStage::Confirming);
        self.request = Some(prepared.clone());
        Ok(prepared)
    }

    /// Negotiate every flag accepted by the query reply.
    ///
    /// # Errors
    ///
    /// Returns the same error as [`Self::negotiate`].
    pub fn negotiate_accepted(&mut self) -> Result<Vec<u8>, KeyboardProbeError> {
        self.negotiate(KeyboardFlags::new(KeyboardFlags::SUPPORTED))
    }

    /// Alias for [`Self::negotiate`].
    ///
    /// # Errors
    ///
    /// Returns the same error as [`Self::negotiate`].
    pub fn enable(&mut self, requested: KeyboardFlags) -> Result<Vec<u8>, KeyboardProbeError> {
        self.negotiate(requested)
    }

    /// Start the prepared query through the shared dispatcher.
    ///
    /// # Errors
    ///
    /// Returns a coordination error when the dispatcher rejects the query.
    pub fn start_pending(
        &mut self,
        dispatcher: &mut crate::ProbeDispatcher,
        at_ms: u64,
    ) -> Result<Vec<ProbeStart>, KeyboardProbeError> {
        let submission = self.submission()?;
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [self];
        dispatcher.start_available([submission], at_ms, &mut sinks).map_err(Into::into)
    }

    /// Prepare and start the initial query through the shared dispatcher.
    ///
    /// # Errors
    ///
    /// Returns a coordination error when preparation or admission fails.
    pub fn start_with_dispatcher(
        &mut self,
        dispatcher: &mut crate::ProbeDispatcher,
        at_ms: u64,
    ) -> Result<Vec<ProbeStart>, KeyboardProbeError> {
        if self.request.is_none() && self.token.is_none() {
            self.start(dispatcher.generation().clone())?;
        }
        self.start_pending(dispatcher, at_ms)
    }

    /// Acknowledge bytes accepted by the terminal output owner for one query.
    ///
    /// A confirmation write only owns a mode pop after the complete push
    /// sequence has been accepted. A shorter non-zero write is an incomplete
    /// control sequence: queue a CAN recovery to leave the prior mode owner
    /// untouched, rather than sending `CSI < u` and popping its mode.
    #[must_use]
    pub fn acknowledge_write(&mut self, token: ProbeToken, accepted_bytes: usize) -> bool {
        if Some(token) != self.token {
            return false;
        }
        let Some(request) = self.request.as_ref() else { return false };
        if accepted_bytes > request.query.len() {
            return false;
        }
        if self.write_acknowledged {
            return accepted_bytes == request.query.len();
        }
        self.write_acknowledged = true;
        if accepted_bytes > 0 && self.stage == Some(KeyboardProbeStage::Confirming) {
            let push_bytes = encode_keyboard_flags(self.requested_flags).len();
            if accepted_bytes < push_bytes {
                self.incomplete_mode = Some((self.generation.clone(), self.current_flags));
            } else {
                self.mode_generation = Some(self.generation.clone());
            }
        }
        accepted_bytes == request.query.len()
    }

    /// Poll and dispatch keyboard query/observation records.
    ///
    /// # Errors
    ///
    /// Returns a coordination error when polling cannot advance the shared
    /// dispatcher timestamp or generation.
    pub fn poll(
        &mut self,
        dispatcher: &mut crate::ProbeDispatcher,
        records: impl IntoIterator<Item = TerminalInputEvent>,
        at_ms: u64,
    ) -> Result<Vec<KeyboardProbeEvent>, KeyboardProbeError> {
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [self];
        dispatcher.poll(records, at_ms, &mut sinks).map_err(Into::into)
    }

    /// Queue and return a pop sequence when this probe owns a temporary mode.
    #[must_use]
    pub fn restore(&mut self) -> Option<Vec<u8>> {
        self.queue_restore();
        self.take_restore()
    }

    /// Alias for [`Self::restore`].
    #[must_use]
    pub fn cleanup(&mut self) -> Option<Vec<u8>> {
        self.restore()
    }

    /// Return the oldest queued restoration without removing it.
    #[must_use]
    pub fn take_restore(&self) -> Option<Vec<u8>> {
        self.restorations.front().map(|restoration| restoration.query.clone())
    }

    /// Alias for [`Self::take_restore`].
    #[must_use]
    pub fn take_cleanup(&self) -> Option<Vec<u8>> {
        self.take_restore()
    }

    /// Alias for [`Self::take_restore`] using sequence terminology.
    #[must_use]
    pub fn restore_sequence(&self) -> Option<Vec<u8>> {
        self.take_restore()
    }

    /// Return all pending restoration records without removing them.
    #[must_use]
    pub fn restorations(&self) -> Vec<KeyboardModeRestoration> {
        self.restorations.iter().cloned().collect()
    }

    /// Return all pending restoration bytes without removing them.
    #[must_use]
    pub fn restoration_queries(&self) -> Vec<Vec<u8>> {
        self.restorations.iter().map(|restoration| restoration.query.clone()).collect()
    }

    /// Return pending restoration bytes without removing them.
    #[must_use]
    pub fn drain_restoration_queries(&self) -> Vec<Vec<u8>> {
        self.restoration_queries()
    }

    /// Alias for [`Self::drain_restoration_queries`].
    #[must_use]
    pub fn drain_restorations(&self) -> Vec<Vec<u8>> {
        self.drain_restoration_queries()
    }

    /// Alias for [`Self::drain_restoration_queries`].
    #[must_use]
    pub fn drain_cleanup_queries(&self) -> Vec<Vec<u8>> {
        self.drain_restoration_queries()
    }

    /// Alias for [`Self::drain_restoration_queries`].
    #[must_use]
    pub fn drain_restore(&self) -> Vec<Vec<u8>> {
        self.drain_restoration_queries()
    }

    /// Return whether a restoration sequence is queued.
    #[must_use]
    pub fn has_restoration_queries(&self) -> bool {
        !self.restorations.is_empty()
    }

    /// Return whether an output-owner pop acknowledgement is pending.
    #[must_use]
    pub fn has_pending_cleanup(&self) -> bool {
        self.mode_generation.is_some()
            || self.incomplete_mode.is_some()
            || !self.restorations.is_empty()
    }

    /// Acknowledge one restoration after the output owner reports its result.
    ///
    /// Failed acknowledgements leave the restoration queued for retry.
    #[must_use]
    pub fn acknowledge_restoration(&mut self, query: &[u8], successful: bool) -> bool {
        if !successful {
            return false;
        }
        let Some(index) =
            self.restorations.iter().position(|restoration| restoration.query == query)
        else {
            return false;
        };
        let _ = self.restorations.remove(index);
        true
    }

    /// Acknowledge one restoration while checking its owning generation.
    #[must_use]
    pub fn acknowledge_restoration_for(
        &mut self,
        generation: &ProbeGeneration,
        query: &[u8],
        successful: bool,
    ) -> bool {
        if !successful {
            return false;
        }
        let Some(index) = self.restorations.iter().position(|restoration| {
            &restoration.generation == generation && restoration.query == query
        }) else {
            return false;
        };
        let _ = self.restorations.remove(index);
        true
    }

    /// Alias for [`Self::acknowledge_restoration`].
    #[must_use]
    pub fn acknowledge_cleanup(&mut self, query: &[u8], successful: bool) -> bool {
        self.acknowledge_restoration(query, successful)
    }

    /// Alias for [`Self::acknowledge_restoration`].
    #[must_use]
    pub fn acknowledge_restore(&mut self, query: &[u8], successful: bool) -> bool {
        self.acknowledge_restoration(query, successful)
    }

    /// Queue restoration and clear temporary mode state at shutdown.
    #[must_use]
    pub fn shutdown(&mut self) -> Option<Vec<u8>> {
        self.request = None;
        self.token = None;
        self.stage = None;
        self.pending_reply = None;
        self.write_acknowledged = false;
        self.capabilities = KeyboardProbeCapabilities::disabled(self.generation.clone());
        self.status = KeyboardProbeStatus::Quiet(self.capabilities.clone());
        self.restore()
    }

    /// Compatibility spelling for [`Self::shutdown`].
    #[must_use]
    pub fn close(&mut self) -> Option<Vec<u8>> {
        self.shutdown()
    }

    /// Abort active query work after an output-owner failure and queue the
    /// matching mode recovery, if the output owner accepted any bytes.
    pub fn abort(&mut self) {
        self.request = None;
        self.token = None;
        self.stage = None;
        self.pending_reply = None;
        self.write_acknowledged = false;
        self.queue_restore();
    }

    /// Set a new generation and fence all prior evidence and tokens.
    pub fn set_generation(&mut self, generation: &ProbeGeneration) {
        if self.generation == *generation {
            return;
        }
        self.queue_restore();
        self.generation = generation.clone();
        self.request = None;
        self.token = None;
        self.stage = None;
        self.pending_reply = None;
        self.write_acknowledged = false;
        self.current_flags = KeyboardFlags::empty();
        self.requested_flags = KeyboardFlags::empty();
        self.capabilities = KeyboardProbeCapabilities::unknown(generation.clone());
        self.status = KeyboardProbeStatus::Pending;
        self.negotiated_flags = KeyboardFlags::empty();
    }

    fn apply_one_event(&mut self, event: &ProbeEvent) {
        match event {
            ProbeEvent::Completed { token, name, generation, payload }
                if Some(*token) == self.token
                    && name == KEYBOARD_PROBE_NAME
                    && generation == &self.generation =>
            {
                self.request = None;
                self.token = None;
                self.write_acknowledged = false;
                self.incomplete_mode = None;
                let pending = self
                    .pending_reply
                    .take()
                    .filter(|reply| reply.token == *token)
                    .map_or_else(|| parse_keyboard_probe_payload(payload), |reply| reply.reply);
                match (self.stage.take(), pending) {
                    (Some(KeyboardProbeStage::Query), Ok(reply)) => {
                        self.current_flags = reply.flags;
                        self.capabilities = KeyboardProbeCapabilities::protocol_observed(
                            generation.clone(),
                            reply.flags,
                        );
                        self.status = KeyboardProbeStatus::Supported(self.capabilities.clone());
                    }
                    (Some(KeyboardProbeStage::Confirming), Ok(reply)) => {
                        let previous = self.capabilities.clone();
                        let accepted = KeyboardFlags::new(
                            reply.flags.supported().bits() & self.requested_flags.bits(),
                        );
                        self.current_flags = reply.flags.supported();
                        self.capabilities =
                            KeyboardProbeCapabilities::supported(generation.clone(), accepted);
                        self.capabilities.phases = previous.phases;
                        self.capabilities.modifiers = previous.modifiers;
                        self.capabilities.super_modifier = previous.super_modifier;
                        self.capabilities.hyper_modifier = previous.hyper_modifier;
                        self.capabilities.alternate_keys = previous.alternate_keys;
                        self.capabilities.base_layout_key = previous.base_layout_key;
                        self.capabilities.associated_text = previous.associated_text;
                        self.capabilities.refresh_keyboard();
                        self.status = KeyboardProbeStatus::Supported(self.capabilities.clone());
                        self.negotiated_flags = accepted;
                        self.queue_restore();
                    }
                    (_, Err(_)) => {
                        self.capabilities = KeyboardProbeCapabilities::disabled(generation.clone());
                        self.status = KeyboardProbeStatus::Malformed(self.capabilities.clone());
                        self.queue_restore();
                    }
                    (None, Ok(_)) => {}
                }
            }
            ProbeEvent::TimedOut { token, generation, .. }
            | ProbeEvent::Cancelled { token, generation, .. }
            | ProbeEvent::Closed { token, generation, .. }
                if Some(*token) == self.token
                    && generation == &self.generation
                    && is_keyboard_lifecycle(event) =>
            {
                self.request = None;
                self.token = None;
                self.stage = None;
                self.pending_reply = None;
                self.write_acknowledged = false;
                self.capabilities = KeyboardProbeCapabilities::disabled(self.generation.clone());
                self.status = KeyboardProbeStatus::Quiet(self.capabilities.clone());
                let prior_flags = self
                    .incomplete_mode
                    .as_ref()
                    .map_or(KeyboardFlags::empty(), |(_, flags)| *flags);
                self.current_flags = prior_flags;
                self.capabilities.current_flags = prior_flags;
                self.requested_flags = KeyboardFlags::empty();
                self.queue_restore();
            }
            ProbeEvent::Rejected { token, .. } if Some(*token) == self.token => {
                self.request = None;
                self.token = None;
                self.stage = None;
                self.pending_reply = None;
                self.write_acknowledged = false;
                self.capabilities = KeyboardProbeCapabilities::disabled(self.generation.clone());
                self.status = KeyboardProbeStatus::Quiet(self.capabilities.clone());
                let prior_flags = self
                    .incomplete_mode
                    .as_ref()
                    .map_or(KeyboardFlags::empty(), |(_, flags)| *flags);
                self.current_flags = prior_flags;
                self.capabilities.current_flags = prior_flags;
                self.requested_flags = KeyboardFlags::empty();
                self.queue_restore();
            }
            ProbeEvent::StaleGeneration { .. }
            | ProbeEvent::Duplicate { .. }
            | ProbeEvent::Late { .. }
            | ProbeEvent::Completed { .. }
            | ProbeEvent::TimedOut { .. }
            | ProbeEvent::Cancelled { .. }
            | ProbeEvent::Closed { .. }
            | ProbeEvent::Rejected { .. } => {}
        }
    }

    fn refresh_status_capabilities(&mut self) {
        self.status = match &self.status {
            KeyboardProbeStatus::Pending => KeyboardProbeStatus::Pending,
            KeyboardProbeStatus::Supported(_) => {
                KeyboardProbeStatus::Supported(self.capabilities.clone())
            }
            KeyboardProbeStatus::Quiet(_) => KeyboardProbeStatus::Quiet(self.capabilities.clone()),
            KeyboardProbeStatus::Malformed(_) => {
                KeyboardProbeStatus::Malformed(self.capabilities.clone())
            }
        };
    }

    fn request_for(
        &self,
        stage: KeyboardProbeStage,
        query: Vec<u8>,
    ) -> Result<KeyboardProbeRequest, KeyboardProbeError> {
        if query.len() > MAX_KEYBOARD_PROBE_QUERY_BYTES.saturating_add(32) {
            return Err(KeyboardProbeError::InvalidStart);
        }
        let matcher = if stage == KeyboardProbeStage::Query {
            ProbeMatcher::new(InputReplyKind::Csi, "u")?
        } else {
            ProbeMatcher::new(
                InputReplyKind::Csi,
                format!("{KEYBOARD_PROBE_MATCHER_PREFIX}{}", self.attempt),
            )?
        };
        let spec = ProbeSpec::new(
            KEYBOARD_PROBE_NAME,
            ProbeRequest {
                query_bytes: query.len(),
                deadline_ms: DEFAULT_KEYBOARD_PROBE_DEADLINE_MS,
                max_retries: 0,
                image_query_bytes: 0,
            },
            matcher,
        )?;
        Ok(KeyboardProbeRequest { generation: self.generation.clone(), query, spec })
    }

    fn queue_restore(&mut self) {
        if let Some((generation, flags)) = self.incomplete_mode.take() {
            if self.restorations.len() < MAX_KEYBOARD_RESTORATION_QUERIES {
                self.restorations.push_back(KeyboardModeRestoration {
                    generation,
                    flags,
                    query: KITTY_KEYBOARD_CANCEL.to_vec(),
                });
            } else {
                self.incomplete_mode = Some((generation, flags));
            }
            return;
        }
        let Some(generation) = self.mode_generation.take() else { return };
        if self.restorations.len() < MAX_KEYBOARD_RESTORATION_QUERIES {
            self.restorations.push_back(KeyboardModeRestoration {
                generation,
                flags: self.negotiated_flags,
                query: KITTY_KEYBOARD_POP.to_vec(),
            });
        } else {
            self.mode_generation = Some(generation);
        }
    }
}

impl ProbeEventSink for EnhancedKeyboardProbe {
    fn probe_claim(&mut self, start: &ProbeStart) -> Option<crate::ProbeObservationKind> {
        (start.name == KEYBOARD_PROBE_NAME).then_some(crate::ProbeObservationKind::EnhancedKeyboard)
    }

    fn probe_started(&mut self, start: &ProbeStart) {
        let _ = self.track_start(start);
    }

    fn probe_event(&mut self, event: &ProbeEvent) {
        self.apply_one_event(event);
    }

    fn probe_write_acknowledged(&mut self, token: ProbeToken, accepted_bytes: usize) {
        let _ = self.acknowledge_write(token, accepted_bytes);
    }

    fn probe_input(&mut self, record: &TerminalInputEvent) {
        if let Some(token) = self.token {
            if same_generation(record, &self.generation) {
                if let InputEvent::Reply { kind, command, payload } = &record.event {
                    if *kind == InputReplyKind::Csi && command == "u" {
                        self.pending_reply = Some(PendingKeyboardReply {
                            token,
                            reply: parse_keyboard_probe_payload(payload),
                        });
                    }
                }
            }
        }
        if same_generation(record, &self.generation)
            && matches!(record.event, InputEvent::Error(_) | InputEvent::Eof)
        {
            self.capabilities = KeyboardProbeCapabilities::disabled(self.generation.clone());
            self.status = KeyboardProbeStatus::Quiet(self.capabilities.clone());
            self.queue_restore();
            return;
        }
        let _ = self.observe_record(record);
    }

    fn probe_generation_changed(&mut self, generation: &ProbeGeneration) {
        self.set_generation(generation);
    }
}

impl crate::ProbeEventApplier for EnhancedKeyboardProbe {
    fn apply_probe_event(&mut self, event: ProbeEvent) -> bool {
        let before = (self.token, self.status.clone(), self.restorations.len());
        self.apply_one_event(&event);
        before != (self.token, self.status.clone(), self.restorations.len())
    }
}

/// Encode an accepted Kitty enhancement flag set as a push sequence.
#[must_use]
pub fn encode_keyboard_flags(flags: KeyboardFlags) -> Vec<u8> {
    let bits = flags.supported().bits();
    let mut query = Vec::with_capacity(8);
    query.extend_from_slice(b"\x1b[>");
    query.extend_from_slice(bits.to_string().as_bytes());
    query.push(b'u');
    query
}

/// Return the exact all-enhancements activation sequence.
#[must_use]
pub const fn kitty_keyboard_enable() -> &'static [u8] {
    KITTY_KEYBOARD_ENABLE
}

/// Return the exact known-reset activation sequence.
#[must_use]
pub const fn kitty_keyboard_disable() -> &'static [u8] {
    KITTY_KEYBOARD_DISABLE
}

/// Return the exact stack-pop restoration sequence.
#[must_use]
pub const fn kitty_keyboard_reset() -> &'static [u8] {
    KITTY_KEYBOARD_RESET
}

/// Parse a keyboard capability query reply from a dispatched terminal record.
///
/// # Errors
///
/// Returns [`KeyboardProbeError::MalformedReply`] when the record is not a CSI
/// `u` reply with one bounded decimal flag field.
pub fn parse_keyboard_probe_reply(
    record: &TerminalInputEvent,
) -> Result<KeyboardProbeReply, KeyboardProbeError> {
    let InputEvent::Reply { kind, command, payload } = &record.event else {
        return Err(KeyboardProbeError::MalformedReply);
    };
    if *kind != InputReplyKind::Csi || command != "u" {
        return Err(KeyboardProbeError::MalformedReply);
    }
    parse_keyboard_probe_payload(payload)
}

/// Compatibility spelling for [`parse_keyboard_probe_reply`].
///
/// # Errors
///
/// Returns the same error as [`parse_keyboard_probe_reply`].
pub fn parse_kitty_keyboard_reply(
    record: &TerminalInputEvent,
) -> Result<KeyboardProbeReply, KeyboardProbeError> {
    parse_keyboard_probe_reply(record)
}

/// Compatibility spelling for [`parse_keyboard_probe_reply`].
///
/// # Errors
///
/// Returns the same error as [`parse_keyboard_probe_reply`].
pub fn parse_keyboard_reply(
    record: &TerminalInputEvent,
) -> Result<KeyboardProbeReply, KeyboardProbeError> {
    parse_keyboard_probe_reply(record)
}

/// Parse the bounded payload from an already-correlated reply event.
///
/// # Errors
///
/// Returns [`KeyboardProbeError::MalformedReply`] when the payload is empty or
/// non-decimal, [`KeyboardProbeError::ReplyTooLong`] when it exceeds the
/// bounded reply size, or [`KeyboardProbeError::InvalidFlags`] when it does
/// not fit the wire flag representation.
pub fn parse_keyboard_probe_payload(
    payload: &str,
) -> Result<KeyboardProbeReply, KeyboardProbeError> {
    if payload.is_empty() {
        return Err(KeyboardProbeError::MalformedReply);
    }
    if payload.len() > MAX_KEYBOARD_PROBE_REPLY_BYTES {
        return Err(KeyboardProbeError::ReplyTooLong);
    }
    if !payload.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(KeyboardProbeError::MalformedReply);
    }
    let value = payload.parse::<u16>().map_err(|_| KeyboardProbeError::InvalidFlags)?;
    let reported_flags = KeyboardFlags::new(value);
    Ok(KeyboardProbeReply {
        protocol: KeyboardProtocol::Kitty,
        version: KeyboardProtocolVersion::KITTY,
        flags: reported_flags.supported(),
        reported_flags,
    })
}

/// Compatibility spelling for [`parse_keyboard_probe_payload`].
///
/// # Errors
///
/// Returns the same bounded parsing error as [`parse_keyboard_probe_payload`].
pub fn parse_keyboard_probe_reply_payload(
    payload: &str,
) -> Result<KeyboardProbeReply, KeyboardProbeError> {
    parse_keyboard_probe_payload(payload)
}

/// Compatibility spelling for [`parse_keyboard_probe_payload`].
///
/// # Errors
///
/// Returns the same bounded parsing error as [`parse_keyboard_probe_payload`].
pub fn parse_keyboard_reply_payload(
    payload: &str,
) -> Result<KeyboardProbeReply, KeyboardProbeError> {
    parse_keyboard_probe_payload(payload)
}

/// Return the fixed Kitty keyboard capability query.
#[must_use]
pub const fn keyboard_probe_query() -> &'static [u8] {
    KITTY_KEYBOARD_QUERY
}

/// Compatibility spelling for [`keyboard_probe_query`].
#[must_use]
pub const fn kitty_keyboard_query() -> &'static [u8] {
    KITTY_KEYBOARD_QUERY
}

fn live_evidence(session: u64) -> CapabilityEvidenceRecord {
    CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::LiveBehavior,
        CapabilityConfidence::Observed,
        session,
        0,
    )
}

fn current(record: CapabilityEvidenceRecord, session: u64) -> bool {
    record.is_current(session) && record.enables()
}

fn same_generation(record: &TerminalInputEvent, generation: &ProbeGeneration) -> bool {
    record.session_generation == generation.session()
        && record.route_generation == generation.route()
}

fn is_keyboard_lifecycle(event: &ProbeEvent) -> bool {
    match event {
        ProbeEvent::TimedOut { name, .. }
        | ProbeEvent::Cancelled { name, .. }
        | ProbeEvent::Closed { name, .. } => name == KEYBOARD_PROBE_NAME,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{FakeTerminalAction, FakeTerminalPeer};
    use crate::{InputParser, ProbeDispatcher, ProbeLimits, TerminalIo};

    #[test]
    fn query_reply_is_bounded_and_negotiation_masks_unknown_flags() {
        let reply = parse_keyboard_probe_payload("31").expect("flags");
        assert_eq!(reply.protocol, KeyboardProtocol::Kitty);
        assert_eq!(reply.version, KeyboardProtocolVersion::KITTY);
        assert_eq!(reply.flags.bits(), KeyboardFlags::SUPPORTED);
        assert_eq!(encode_keyboard_flags(reply.flags), b"\x1b[>31u");
        assert!(matches!(
            parse_keyboard_probe_payload("?31"),
            Err(KeyboardProbeError::MalformedReply)
        ));
    }

    #[test]
    fn keyboard_mode_controls_keep_exact_enable_disable_and_reset_bytes() {
        assert_eq!(kitty_keyboard_enable(), b"\x1b[>31u");
        assert_eq!(kitty_keyboard_disable(), b"\x1b[>0u");
        assert_eq!(kitty_keyboard_reset(), b"\x1b[<u");
        assert_eq!(KITTY_KEYBOARD_CANCEL, b"\x18");
        assert_eq!(
            encode_keyboard_flags(KeyboardFlags::new(KeyboardFlags::SUPPORTED)),
            b"\x1b[>31u"
        );
        assert_eq!(encode_keyboard_flags(KeyboardFlags::empty()), b"\x1b[>0u");
    }

    #[test]
    fn dispatcher_collects_independent_key_evidence_without_text_duplication() {
        let limits = ProbeLimits { max_outstanding_probes: 1, ..ProbeLimits::DEFAULT };
        let mut dispatcher = ProbeDispatcher::new(limits).expect("dispatcher");
        let mut probe = EnhancedKeyboardProbe::new();
        let request = probe.start(dispatcher.generation().clone()).expect("request");
        let start = {
            let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
            dispatcher
                .start(ProbeSubmission::new(request.spec, request.query), 0, &mut sinks)
                .expect("start")
        };
        let mut peer = FakeTerminalPeer::with_script([FakeTerminalAction::reply_for(
            KITTY_KEYBOARD_QUERY,
            b"\x1b[?0u",
            0,
            0,
        )])
        .expect("peer");
        peer.write(&start.query).expect("query");
        let records = peer.poll_events();
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
        dispatcher.poll(records, 1, &mut sinks).expect("reply");
        assert!(probe.status().is_supported());
        assert_eq!(probe.capabilities().current_flags.bits(), 0);
        assert!(probe.capabilities().supports_protocol(KeyboardProtocol::Kitty));
        let confirmation_query = probe.negotiate_accepted().expect("negotiate");
        assert_eq!(confirmation_query, b"\x1b[>31u\x1b[?u");
        peer.push_script(FakeTerminalAction::reply_for(&confirmation_query, b"\x1b[?31u", 0, 0))
            .expect("confirmation script");
        let starts = probe.start_pending(&mut dispatcher, 2).expect("confirmation start");
        assert_eq!(starts.len(), 1);
        peer.write(&starts[0].query).expect("confirmation query");
        {
            let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
            dispatcher
                .acknowledge_write(starts[0].token, starts[0].query.len(), &mut sinks)
                .expect("confirmation write acknowledgement");
        }
        let records = peer.poll_events();
        probe.poll(&mut dispatcher, records, 3).expect("confirmation reply");
        assert_eq!(probe.capabilities().flags.bits(), KeyboardFlags::SUPPORTED);
        assert_eq!(probe.take_restore(), Some(KITTY_KEYBOARD_POP.to_vec()));
        assert!(probe.has_pending_cleanup());
        assert!(!probe.acknowledge_restoration(KITTY_KEYBOARD_POP, false));
        assert_eq!(probe.take_restore(), Some(KITTY_KEYBOARD_POP.to_vec()));
        assert!(probe.acknowledge_restoration(KITTY_KEYBOARD_POP, true));
        assert!(!probe.has_pending_cleanup());

        let mut parser = InputParser::default();
        let legacy = parser.feed(b"\x1b[1;5A", 4).events.into_iter().next().expect("legacy key");
        assert!(matches!(
            legacy.event,
            InputEvent::Key(KeyEvent { protocol: KeyboardProtocol::Classic, .. })
        ));
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
        dispatcher.poll([legacy], 4, &mut sinks).expect("legacy key");
        assert!(!probe.capabilities().supports_modifiers());
        let result = parser.feed(b"\x1b[97;6:2;233u", 5);
        assert_eq!(result.events.len(), 1);
        let record = result.events.into_iter().next().expect("key");
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
        dispatcher.poll([record], 5, &mut sinks).expect("key observation");
        assert!(probe.capabilities().supports_repeat());
        assert!(probe.capabilities().supports_modifiers());
        assert!(probe.capabilities().supports_associated_text());
        assert_eq!(probe.capabilities().associated_text.state, CapabilityEvidence::Supported);
    }

    #[test]
    fn timeout_malformed_duplicate_and_generation_cleanup_are_fail_closed() {
        let mut probe = EnhancedKeyboardProbe::new();
        let mut dispatcher = ProbeDispatcher::new(ProbeLimits::DEFAULT).expect("dispatcher");
        let request = probe.start(dispatcher.generation().clone()).expect("request");
        {
            let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
            dispatcher
                .start(ProbeSubmission::new(request.spec, request.query), 0, &mut sinks)
                .expect("start")
        };
        let timed_out = {
            let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
            dispatcher
                .poll([], DEFAULT_KEYBOARD_PROBE_DEADLINE_MS + 1, &mut sinks)
                .expect("timeout")
        };
        assert!(matches!(timed_out.as_slice(), [ProbeEvent::TimedOut { .. }]));
        assert!(probe.status().is_quiet());

        let generation = ProbeGeneration::new(1, "route-2").expect("generation");
        {
            let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
            dispatcher
                .reconnect(generation.clone(), DEFAULT_KEYBOARD_PROBE_DEADLINE_MS + 2, &mut sinks)
                .expect("reconnect");
        }
        let request = probe.start(generation).expect("request after timeout");
        {
            let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
            dispatcher
                .start(
                    ProbeSubmission::new(request.spec, request.query),
                    DEFAULT_KEYBOARD_PROBE_DEADLINE_MS + 2,
                    &mut sinks,
                )
                .expect("start after timeout");
        }
        let malformed = dispatcher
            .poll(
                [TerminalInputEvent {
                    session_generation: 1,
                    route_generation: String::from("route-2"),
                    event: InputEvent::Reply {
                        kind: InputReplyKind::Csi,
                        command: String::from("u"),
                        payload: String::from("not-flags"),
                    },
                }],
                DEFAULT_KEYBOARD_PROBE_DEADLINE_MS + 3,
                &mut [&mut probe],
            )
            .expect("malformed completion");
        assert!(matches!(malformed.as_slice(), [ProbeEvent::Completed { .. }]));
        assert!(probe.status().is_malformed());
        assert!(!probe.capabilities().supports_protocol(KeyboardProtocol::Kitty));

        assert_eq!(probe.shutdown(), None);
        assert!(!probe.is_active());
    }

    #[test]
    fn generation_change_keeps_pop_until_ack_and_blocks_new_negotiation() {
        let limits = ProbeLimits::DEFAULT;
        let mut dispatcher = ProbeDispatcher::new(limits).expect("dispatcher");
        let mut probe = EnhancedKeyboardProbe::new();
        let request = probe.start(dispatcher.generation().clone()).expect("query");
        {
            let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
            dispatcher
                .start(ProbeSubmission::new(request.spec, request.query), 0, &mut sinks)
                .expect("query start")
        };
        let reply = TerminalInputEvent {
            session_generation: 0,
            route_generation: String::from("0"),
            event: InputEvent::Reply {
                kind: InputReplyKind::Csi,
                command: String::from("u"),
                payload: String::from("0"),
            },
        };
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
        dispatcher.poll([reply], 1, &mut sinks).expect("query reply");
        let request =
            probe.prepare_negotiation(KeyboardFlags::new(KeyboardFlags::SUPPORTED)).expect("push");
        let query_len = request.query.len();
        {
            let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
            dispatcher
                .start(ProbeSubmission::new(request.spec, request.query), 2, &mut sinks)
                .expect("push start");
        }
        let token = probe.token().expect("push token");
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
        dispatcher
            .acknowledge_write(token, query_len, &mut sinks)
            .expect("push write acknowledgement");

        let next = ProbeGeneration::new(1, "route-2").expect("generation");
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
        dispatcher.reconnect(next.clone(), 3, &mut sinks).expect("reconnect");
        let restorations = probe.restorations();
        assert_eq!(restorations.len(), 1);
        assert_eq!(restorations[0].generation.session(), 0);
        assert!(!probe.acknowledge_restoration_for(&next, KITTY_KEYBOARD_POP, true));
        assert!(probe.has_pending_cleanup());

        let _ = probe.start_with_dispatcher(&mut dispatcher, 4).expect("new generation query");
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
        dispatcher
            .poll(
                [TerminalInputEvent {
                    session_generation: 1,
                    route_generation: String::from("route-2"),
                    event: InputEvent::Reply {
                        kind: InputReplyKind::Csi,
                        command: String::from("u"),
                        payload: String::from("0"),
                    },
                }],
                5,
                &mut sinks,
            )
            .expect("new generation reply");
        assert_eq!(
            probe.prepare_negotiation(KeyboardFlags::new(KeyboardFlags::SUPPORTED)),
            Err(KeyboardProbeError::CleanupPending)
        );
        assert!(probe.acknowledge_restoration(KITTY_KEYBOARD_POP, true));
        assert!(!probe.has_pending_cleanup());
        assert!(probe.prepare_negotiation(KeyboardFlags::new(KeyboardFlags::SUPPORTED)).is_ok());
    }

    #[test]
    fn failed_keyboard_push_does_not_queue_pop() {
        let mut dispatcher = ProbeDispatcher::default();
        let mut probe = EnhancedKeyboardProbe::new();
        let capabilities = KeyboardProbeCapabilities::protocol_observed(
            ProbeGeneration::default(),
            KeyboardFlags::empty(),
        );
        probe.capabilities = capabilities.clone();
        probe.status = KeyboardProbeStatus::Supported(capabilities);
        let request =
            probe.prepare_negotiation(KeyboardFlags::new(KeyboardFlags::SUPPORTED)).expect("push");
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
        let start = dispatcher
            .start(ProbeSubmission::new(request.spec, request.query), 0, &mut sinks)
            .expect("push start");

        let events = dispatcher
            .acknowledge_write(start.token, 0, &mut sinks)
            .expect("failed push acknowledgement");
        assert!(events.iter().any(|event| matches!(event, ProbeEvent::Cancelled { .. })));
        assert_eq!(dispatcher.outstanding(), 0);
        assert!(!probe.has_pending_cleanup());
        assert!(probe.restorations().is_empty());
    }

    #[test]
    fn incomplete_keyboard_push_cancels_without_popping_prior_owner() {
        let mut dispatcher = ProbeDispatcher::default();
        let mut probe = EnhancedKeyboardProbe::new();
        let prior_flags = KeyboardFlags::new(KeyboardFlags::REPORT_EVENT_TYPES);
        let capabilities =
            KeyboardProbeCapabilities::protocol_observed(ProbeGeneration::default(), prior_flags);
        probe.capabilities = capabilities.clone();
        probe.status = KeyboardProbeStatus::Supported(capabilities);
        probe.current_flags = prior_flags;
        let request =
            probe.prepare_negotiation(KeyboardFlags::new(KeyboardFlags::SUPPORTED)).expect("push");
        let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
        let start = dispatcher
            .start(ProbeSubmission::new(request.spec, request.query), 0, &mut sinks)
            .expect("push start");

        let events = dispatcher
            .acknowledge_write(start.token, 1, &mut sinks)
            .expect("partial push acknowledgement");
        assert!(events.iter().any(|event| matches!(event, ProbeEvent::Cancelled { .. })));
        assert_eq!(dispatcher.outstanding(), 0);
        assert_eq!(probe.current_flags(), prior_flags);
        assert_eq!(probe.restoration_queries(), vec![KITTY_KEYBOARD_CANCEL.to_vec()]);
        assert!(!probe.restoration_queries().contains(&KITTY_KEYBOARD_POP.to_vec()));
        assert_eq!(probe.restorations()[0].flags, prior_flags);
        assert!(probe.has_pending_cleanup());
        assert!(probe.acknowledge_restoration(KITTY_KEYBOARD_CANCEL, true));
        assert!(!probe.has_pending_cleanup());
    }

    #[test]
    fn legacy_text_and_stale_key_records_do_not_upgrade_protocol_or_text() {
        let mut probe = EnhancedKeyboardProbe::new();
        let mut parser = InputParser::default();
        let text = parser.feed(b"a", 1).events.into_iter().next().expect("text");
        assert!(!probe.observe_record(&text));
        assert!(!probe.capabilities().supports_protocol(KeyboardProtocol::Kitty));
        assert!(!probe.capabilities().supports_associated_text());

        let stale = TerminalInputEvent {
            session_generation: 1,
            route_generation: String::from("other"),
            event: InputEvent::Key(KeyEvent::plain(crate::Key::Character('a'))),
        };
        assert!(!probe.observe_record(&stale));
        assert!(!probe.capabilities().supports_associated_text());
    }
}
