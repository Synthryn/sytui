//! Non-invasive synchronized-output capability detection.
//!
//! The probe asks for the state of DEC mode 2026. It never enters or leaves
//! that mode; callers can write the query beside the first cell frame and
//! consume the reply later through [`AsyncProbeCoordinator`].

use crate::{
    AsyncProbeCoordinator, CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord,
    CapabilityEvidenceSource, InputEvent, InputReplyKind, ProbeCoordinationError, ProbeEvent,
    ProbeGeneration, ProbeLimits, ProbeMatcher, ProbeRequest, ProbeSpec, ProbeStart, ProbeToken,
    SYNCHRONIZED_OUTPUT_FEATURE, TerminalRouteCapabilities, TerminalTextGeometryCapabilities,
};

/// Route capability key used by [`TerminalRouteCapabilities`].
pub const SYNCHRONIZED_OUTPUT_ROUTE_FEATURE: &str = "synchronized-output";
/// Name retained in asynchronous probe completion metadata.
pub const SYNCHRONIZED_OUTPUT_PROBE_NAME: &str = SYNCHRONIZED_OUTPUT_FEATURE;
/// DECRQM query for DEC synchronized-output mode 2026.
pub const SYNCHRONIZED_OUTPUT_QUERY: &[u8] = b"\x1b[?2026$p";
/// CSI command emitted for a DECRQM response.
pub const SYNCHRONIZED_OUTPUT_REPLY_COMMAND: &str = "y";
/// Payload prefix emitted for a mode-2026 response.
pub const SYNCHRONIZED_OUTPUT_REPLY_PREFIX: &str = "2026;";
/// Default lifetime for one synchronized-output probe.
pub const SYNCHRONIZED_OUTPUT_PROBE_DEADLINE_MS: u64 = 250;

/// Resource request used by [`SynchronizedOutputProbe`].
pub const SYNCHRONIZED_OUTPUT_PROBE_REQUEST: ProbeRequest = ProbeRequest {
    query_bytes: SYNCHRONIZED_OUTPUT_QUERY.len(),
    deadline_ms: SYNCHRONIZED_OUTPUT_PROBE_DEADLINE_MS,
    max_retries: 0,
    image_query_bytes: 0,
};

/// Parse a DECRQM mode-2026 payload into conservative capability evidence.
///
/// Reports `1` and `3` mean that the mode is set, while `2` and `4` mean that
/// it is reset or permanently reset. All four prove that the terminal knows
/// the mode. `0`, malformed fields, and every other value are unsupported or
/// unknown as required by the terminal contract.
#[must_use]
pub fn parse_synchronized_output_reply(payload: &str) -> CapabilityEvidence {
    let Some(status) = payload.strip_prefix(SYNCHRONIZED_OUTPUT_REPLY_PREFIX) else {
        return CapabilityEvidence::Unknown;
    };
    match status {
        "1" | "2" | "3" | "4" => CapabilityEvidence::Supported,
        "0" => CapabilityEvidence::Unsupported,
        _ => CapabilityEvidence::Unknown,
    }
}

/// Route-qualified synchronized-output evidence.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SynchronizedOutputCapability {
    /// Evidence obtained from the terminal reply.
    pub probe_evidence: CapabilityEvidenceRecord,
    /// Evidence that the active route preserves synchronized output.
    pub route_evidence: CapabilityEvidenceRecord,
    /// Conservative intersection of probe and route evidence.
    pub effective_evidence: CapabilityEvidenceRecord,
}

impl SynchronizedOutputCapability {
    /// Returns whether synchronized output is safe to enable on this route.
    #[must_use]
    pub const fn is_supported(self) -> bool {
        self.effective_evidence.enables()
    }

    /// Alias for callers that use capability terminology.
    #[must_use]
    pub const fn is_enabled(self) -> bool {
        self.is_supported()
    }
}

/// Asynchronous, non-invasive synchronized-output capability probe.
#[derive(Debug)]
pub struct SynchronizedOutputProbe {
    coordinator: AsyncProbeCoordinator,
    text: TerminalTextGeometryCapabilities,
}

impl SynchronizedOutputProbe {
    /// Construct a probe for the initial terminal generation.
    ///
    /// # Errors
    ///
    /// Returns a probe coordination error when the supplied limits are invalid.
    pub fn new(limits: ProbeLimits) -> Result<Self, ProbeCoordinationError> {
        Self::with_generation(limits, ProbeGeneration::default())
    }

    /// Construct a probe for an explicit session and route generation.
    ///
    /// # Errors
    ///
    /// Returns a probe coordination error when the supplied limits or
    /// generation cannot be admitted.
    pub fn with_generation(
        limits: ProbeLimits,
        generation: ProbeGeneration,
    ) -> Result<Self, ProbeCoordinationError> {
        let mut coordinator = AsyncProbeCoordinator::new(limits)?;
        let session_generation = generation.session();
        if coordinator.generation() != &generation {
            let _ = coordinator.reconnect(generation, 0)?;
        }
        Ok(Self { coordinator, text: TerminalTextGeometryCapabilities::new(session_generation) })
    }

    /// Return the bounded coordinator used for correlation and deadlines.
    #[must_use]
    pub const fn coordinator(&self) -> &AsyncProbeCoordinator {
        &self.coordinator
    }

    /// Return the current session and route generation.
    #[must_use]
    pub fn generation(&self) -> &ProbeGeneration {
        self.coordinator.generation()
    }

    /// Return the text capability evidence ledger updated by this probe.
    #[must_use]
    pub const fn text_capabilities(&self) -> &TerminalTextGeometryCapabilities {
        &self.text
    }

    /// Return direct synchronized-output probe evidence.
    #[must_use]
    pub fn evidence(&self) -> CapabilityEvidenceRecord {
        self.text.ledger().get(SYNCHRONIZED_OUTPUT_FEATURE)
    }

    /// Return the route-safe synchronized-output capability.
    #[must_use]
    pub fn capability(&self, route: &TerminalRouteCapabilities) -> SynchronizedOutputCapability {
        let probe_evidence = self.evidence();
        let route_evidence = route.record(SYNCHRONIZED_OUTPUT_ROUTE_FEATURE);
        let effective_evidence =
            probe_evidence.intersect(route_evidence, route.session_generation());
        SynchronizedOutputCapability { probe_evidence, route_evidence, effective_evidence }
    }

    /// Return whether synchronized output is safe for `route`.
    #[must_use]
    pub fn supports(&self, route: &TerminalRouteCapabilities) -> bool {
        self.capability(route).is_supported()
    }

    /// Start one bounded query without waiting for its reply.
    ///
    /// # Errors
    ///
    /// Returns a probe coordination error when bounded admission or matcher
    /// validation fails.
    pub fn start(&mut self, at_ms: u64) -> Result<ProbeStart, ProbeCoordinationError> {
        let matcher = ProbeMatcher::new(InputReplyKind::Csi, SYNCHRONIZED_OUTPUT_REPLY_COMMAND)?
            .with_payload_prefix(SYNCHRONIZED_OUTPUT_REPLY_PREFIX)?;
        let spec = ProbeSpec::new(
            SYNCHRONIZED_OUTPUT_PROBE_NAME,
            SYNCHRONIZED_OUTPUT_PROBE_REQUEST,
            matcher,
        )?;
        self.coordinator.start(spec, SYNCHRONIZED_OUTPUT_QUERY, at_ms)
    }

    /// Alias that makes the capability being probed explicit.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::start`].
    pub fn start_probe(&mut self, at_ms: u64) -> Result<ProbeStart, ProbeCoordinationError> {
        self.start(at_ms)
    }

    /// Poll deadlines without sleeping.
    ///
    /// # Errors
    ///
    /// Returns a probe coordination error when the timestamp or coordinator
    /// state is invalid.
    pub fn poll(&mut self, at_ms: u64) -> Result<Vec<ProbeEvent>, ProbeCoordinationError> {
        self.coordinator.poll(at_ms)
    }

    /// Consume one parser record and update evidence only for an accepted
    /// completion or duplicate. Late and stale records never upgrade it.
    ///
    /// # Errors
    ///
    /// Returns a probe coordination error when the timestamp or record
    /// generation is invalid.
    pub fn receive(
        &mut self,
        record: crate::TerminalInputEvent,
        at_ms: u64,
    ) -> Result<Vec<ProbeEvent>, ProbeCoordinationError> {
        let payload = match &record.event {
            InputEvent::Reply { kind, command, payload }
                if *kind == InputReplyKind::Csi
                    && command == SYNCHRONIZED_OUTPUT_REPLY_COMMAND
                    && payload.starts_with(SYNCHRONIZED_OUTPUT_REPLY_PREFIX) =>
            {
                Some(payload.clone())
            }
            _ => None,
        };
        let events = self.coordinator.receive(record, at_ms)?;
        if let Some(payload) = payload {
            if events.iter().any(|event| {
                matches!(event, ProbeEvent::Completed { .. } | ProbeEvent::Duplicate { .. })
            }) {
                self.apply_reply(&payload);
            }
        }
        Ok(events)
    }

    /// Cancel one active probe.
    ///
    /// # Errors
    ///
    /// Returns [`ProbeCoordinationError::UnknownProbe`] when `token` is not
    /// active.
    pub fn cancel(&mut self, token: ProbeToken) -> Result<ProbeEvent, ProbeCoordinationError> {
        self.coordinator.cancel(token)
    }

    /// Start a new route generation and discard prior-generation evidence.
    ///
    /// # Errors
    ///
    /// Returns a probe coordination error when the timestamp or coordinator
    /// state is invalid.
    pub fn reconnect(
        &mut self,
        generation: ProbeGeneration,
        at_ms: u64,
    ) -> Result<Vec<ProbeEvent>, ProbeCoordinationError> {
        let session_generation = generation.session();
        let events = self.coordinator.reconnect(generation, at_ms)?;
        self.text = TerminalTextGeometryCapabilities::new(session_generation);
        Ok(events)
    }

    /// Close the coordinator and cancel active work.
    pub fn close(&mut self) -> Vec<ProbeEvent> {
        self.coordinator.close_with_events()
    }

    fn apply_reply(&mut self, payload: &str) {
        let state = parse_synchronized_output_reply(payload);
        if state.is_unknown() {
            return;
        }
        let evidence = CapabilityEvidenceRecord::new(
            state,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Observed,
            self.generation().session(),
            0,
        );
        let _ = self.text.observe_synchronized_output_evidence(evidence);
    }
}

impl Default for SynchronizedOutputProbe {
    fn default() -> Self {
        match Self::new(ProbeLimits::DEFAULT) {
            Ok(probe) => probe,
            Err(_) => Self {
                coordinator: AsyncProbeCoordinator::default(),
                text: TerminalTextGeometryCapabilities::default(),
            },
        }
    }
}

/// Compatibility alias for callers that name the result as route evidence.
pub type SynchronizedOutputRouteEvidence = SynchronizedOutputCapability;
