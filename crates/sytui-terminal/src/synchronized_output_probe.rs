//! Passive synchronized-output capability detection.
//!
//! The probe describes a DECRQM query and consumes events dispatched by a
//! shared [`AsyncProbeCoordinator`]. It owns no IO or coordinator state, so a
//! query can be written beside the first cell frame and handled later.

use crate::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    InputReplyKind, ProbeCoordinationError, ProbeEvent, ProbeEventSink, ProbeGeneration,
    ProbeMatcher, ProbeRequest, ProbeSpec, ProbeStart, ProbeToken, SYNCHRONIZED_OUTPUT_FEATURE,
    TerminalRouteCapabilities, TerminalTextGeometryCapabilities,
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
///
/// The query travels with a DA1 request, so a terminal without the mode settles the probe at
/// once. The deadline only backs a terminal that answers neither and keeps later probes from
/// waiting on it. A positive reply that misses it still counts: the probe keeps the retired
/// token and applies the [`ProbeEvent::Late`] payload.
pub const SYNCHRONIZED_OUTPUT_PROBE_DEADLINE_MS: u64 = 250;

/// Resource request used by [`SynchronizedOutputProbe::specification`].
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
}

/// A passive boundary for shared probe dispatch.
pub trait ProbeEventApplier {
    /// Apply one event emitted by a shared probe coordinator.
    fn apply_probe_event(&mut self, event: ProbeEvent) -> bool;
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct ProbeIdentity {
    token: ProbeToken,
    generation: ProbeGeneration,
}

/// Passive, non-invasive synchronized-output capability probe.
#[derive(Debug)]
pub struct SynchronizedOutputProbe {
    generation: ProbeGeneration,
    text: TerminalTextGeometryCapabilities,
    active: Option<ProbeIdentity>,
    completed: Option<ProbeIdentity>,
    retired: Option<ProbeIdentity>,
}

impl SynchronizedOutputProbe {
    /// Construct a probe for the initial terminal generation.
    #[must_use]
    pub fn new() -> Self {
        Self::with_generation(ProbeGeneration::default())
    }

    /// Construct a probe for an explicit session and route generation.
    #[must_use]
    pub fn with_generation(generation: ProbeGeneration) -> Self {
        Self {
            text: TerminalTextGeometryCapabilities::new(generation.session()),
            generation,
            active: None,
            completed: None,
            retired: None,
        }
    }

    /// Return the bounded DECRQM query bytes.
    #[must_use]
    pub const fn query() -> &'static [u8] {
        SYNCHRONIZED_OUTPUT_QUERY
    }

    /// Build the specification submitted to the shared probe coordinator.
    ///
    /// # Errors
    ///
    /// Returns a coordination error only if the fixed probe contract is
    /// changed to violate the coordinator's matcher or name bounds.
    pub fn specification() -> Result<ProbeSpec, ProbeCoordinationError> {
        let matcher = ProbeMatcher::new(InputReplyKind::Csi, SYNCHRONIZED_OUTPUT_REPLY_COMMAND)?
            .with_payload_prefix(SYNCHRONIZED_OUTPUT_REPLY_PREFIX)?;
        ProbeSpec::new(SYNCHRONIZED_OUTPUT_PROBE_NAME, SYNCHRONIZED_OUTPUT_PROBE_REQUEST, matcher)
    }

    /// Return the current session and route generation.
    #[must_use]
    pub const fn generation(&self) -> &ProbeGeneration {
        &self.generation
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

    /// Return whether the shared dispatcher has an active token for this probe.
    #[must_use]
    pub const fn is_active(&self) -> bool {
        self.active.is_some()
    }

    /// Register an admitted start returned by the shared coordinator.
    ///
    /// A start is accepted only when its name, query, and generation match this
    /// probe's fixed contract. The coordinator remains owned by the caller.
    pub fn track_start(&mut self, start: &ProbeStart) -> bool {
        if self.active.is_some()
            || start.name != SYNCHRONIZED_OUTPUT_PROBE_NAME
            || start.query != SYNCHRONIZED_OUTPUT_QUERY
            || start.generation != self.generation
        {
            return false;
        }
        self.active =
            Some(ProbeIdentity { token: start.token, generation: start.generation.clone() });
        self.completed = None;
        self.retired = None;
        true
    }

    /// Returns whether a reply that missed the deadline can still upgrade the evidence.
    #[must_use]
    pub const fn awaits_late_reply(&self) -> bool {
        self.retired.is_some()
    }

    /// Apply one event emitted by the shared coordinator.
    pub fn apply_event(&mut self, event: ProbeEvent) -> bool {
        match event {
            ProbeEvent::Completed { token, name, generation, payload } => {
                if name != SYNCHRONIZED_OUTPUT_PROBE_NAME {
                    return false;
                }
                self.apply_reply(token, &generation, &payload)
            }
            ProbeEvent::TimedOut { token, name, generation }
            | ProbeEvent::Cancelled { token, name, generation }
            | ProbeEvent::Closed { token, name, generation } => {
                self.retire_active(&ProbeIdentity { token, generation }, &name)
            }
            ProbeEvent::Rejected { token, .. } => {
                if self.active.as_ref().is_some_and(|identity| identity.token == token) {
                    self.active = None;
                    true
                } else {
                    false
                }
            }
            ProbeEvent::Late { token, generation, payload } => {
                let current = self.retired.as_ref().is_some_and(|identity| {
                    identity.token == token && identity.generation == generation
                }) && generation == self.generation;
                if current {
                    self.retired = None;
                    self.apply_payload(&payload);
                }
                current
            }
            ProbeEvent::StaleGeneration { .. } | ProbeEvent::Duplicate { .. } => false,
        }
    }

    /// Apply a correlated reply payload supplied alongside a dispatched event.
    ///
    /// This method also accepts a duplicate completion so callers that retain
    /// the raw payload can preserve contradictory-reply fail-closed behavior;
    /// [`ProbeEvent::Duplicate`] itself intentionally carries no payload.
    pub fn apply_reply(
        &mut self,
        token: ProbeToken,
        generation: &ProbeGeneration,
        payload: &str,
    ) -> bool {
        let identity = ProbeIdentity { token, generation: generation.clone() };
        let accepted =
            self.active == Some(identity.clone()) || self.completed == Some(identity.clone());
        if !accepted || generation != &self.generation {
            return false;
        }
        if self.active == Some(identity.clone()) {
            self.active = None;
            self.completed = Some(identity);
        }
        self.apply_payload(payload);
        true
    }

    /// Set a new route/session generation without coordinating the transition.
    ///
    /// The shared dispatcher must cancel or retire old tokens before or while
    /// changing generation. This method only fences those tokens and resets
    /// generation-scoped evidence.
    pub fn set_generation(&mut self, generation: &ProbeGeneration) {
        if self.generation == *generation {
            return;
        }
        self.generation = generation.clone();
        self.text = TerminalTextGeometryCapabilities::new(generation.session());
        self.active = None;
        self.completed = None;
        self.retired = None;
    }

    /// Return the route-safe synchronized-output capability.
    #[must_use]
    pub fn capability(&self, route: &TerminalRouteCapabilities) -> SynchronizedOutputCapability {
        let probe_evidence = self.evidence();
        let route_evidence = route.synchronized_output_evidence();
        let effective_evidence =
            probe_evidence.intersect(route_evidence, route.session_generation());
        SynchronizedOutputCapability { probe_evidence, route_evidence, effective_evidence }
    }

    /// Return whether synchronized output is safe for `route`.
    #[must_use]
    pub fn supports(&self, route: &TerminalRouteCapabilities) -> bool {
        self.capability(route).is_supported()
    }

    fn retire_active(&mut self, identity: &ProbeIdentity, name: &str) -> bool {
        if name != SYNCHRONIZED_OUTPUT_PROBE_NAME
            || self.active.as_ref() != Some(identity)
            || identity.generation != self.generation
        {
            return false;
        }
        self.active = None;
        self.retired = Some(identity.clone());
        true
    }

    fn apply_payload(&mut self, payload: &str) {
        let state = parse_synchronized_output_reply(payload);
        if state.is_unknown() {
            return;
        }
        let evidence = CapabilityEvidenceRecord::new(
            state,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Observed,
            self.generation.session(),
            0,
        );
        let _ = self.text.observe_synchronized_output_evidence(evidence);
    }
}

impl ProbeEventApplier for SynchronizedOutputProbe {
    fn apply_probe_event(&mut self, event: ProbeEvent) -> bool {
        self.apply_event(event)
    }
}

impl ProbeEventSink for SynchronizedOutputProbe {
    fn probe_started(&mut self, start: &ProbeStart) {
        let _ = self.track_start(start);
    }

    fn probe_event(&mut self, event: &ProbeEvent) {
        let _ = self.apply_event(event.clone());
    }

    fn probe_generation_changed(&mut self, generation: &ProbeGeneration) {
        self.set_generation(generation);
    }
}

impl Default for SynchronizedOutputProbe {
    fn default() -> Self {
        Self::new()
    }
}
