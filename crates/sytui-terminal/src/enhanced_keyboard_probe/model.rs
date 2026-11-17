use super::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    InputCapabilities, KEYBOARD_PROBE_NAME, KeyEvent, KeyPhase, KeyPhaseCapabilities,
    KeyboardCapabilities, KeyboardFlags, KeyboardProtocol, KeyboardProtocolVersion,
    ProbeCoordinationError, ProbeEvent, ProbeEventSink, ProbeGeneration, ProbeSpec, ProbeStart,
    ProbeToken, VecDeque, fmt,
};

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

    pub(super) fn observe_key(&mut self, event: &KeyEvent) {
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

    pub(super) fn refresh_keyboard(&mut self) {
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
pub(super) enum KeyboardProbeStage {
    Query,
    Confirming,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct PendingKeyboardReply {
    pub(super) token: ProbeToken,
    pub(super) reply: Result<KeyboardProbeReply, KeyboardProbeError>,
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
    pub(super) generation: ProbeGeneration,
    pub(super) request: Option<KeyboardProbeRequest>,
    pub(super) token: Option<ProbeToken>,
    pub(super) stage: Option<KeyboardProbeStage>,
    pub(super) pending_reply: Option<PendingKeyboardReply>,
    pub(super) write_acknowledged: bool,
    pub(super) attempt: u64,
    pub(super) current_flags: KeyboardFlags,
    pub(super) requested_flags: KeyboardFlags,
    pub(super) capabilities: KeyboardProbeCapabilities,
    pub(super) status: KeyboardProbeStatus,
    pub(super) negotiated_flags: KeyboardFlags,
    pub(super) mode_generation: Option<ProbeGeneration>,
    /// Prior owner and flags retained when a push write stops before its
    /// terminal byte. This must be cancelled, never popped.
    pub(super) incomplete_mode: Option<(ProbeGeneration, KeyboardFlags)>,
    pub(super) restorations: VecDeque<KeyboardModeRestoration>,
}

/// Compatibility spelling for the passive adapter.
pub type KeyboardProbe = EnhancedKeyboardProbe;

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
