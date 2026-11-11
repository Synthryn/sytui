//! Route-qualified graphics transfer capabilities.
//!
//! A transfer is usable only when both the route and the medium have positive
//! evidence.  This keeps a local-only transport from being enabled merely
//! because a route happens to be known, and keeps uncertain route changes
//! fail-closed.

use crate::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
};

/// Maximum bytes accepted in one transfer chunk.
pub const MAX_TRANSFER_CHUNK_BYTES: usize = 64 * 1024;
/// Maximum bytes accepted for one graphics payload.
pub const MAX_TRANSFER_PAYLOAD_BYTES: usize = 4 * 1024 * 1024;

/// Graphics transfer media understood by the host boundary.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum TransferMedia {
    /// One in-band payload.
    Direct,
    /// Multiple bounded in-band payloads.
    Chunked,
    /// A host-visible file path.
    File,
    /// A host-created file whose lifetime is bounded by the transfer.
    TemporaryFile,
    /// A host-provided shared-memory handle.
    SharedMemory,
}

impl TransferMedia {
    /// Every transfer medium in stable order.
    pub const ALL: [Self; 5] =
        [Self::Direct, Self::Chunked, Self::File, Self::TemporaryFile, Self::SharedMemory];

    /// Returns whether the medium needs a local host resource.
    #[must_use]
    pub const fn is_local_only(self) -> bool {
        matches!(self, Self::File | Self::TemporaryFile | Self::SharedMemory)
    }

    const fn index(self) -> usize {
        match self {
            Self::Direct => 0,
            Self::Chunked => 1,
            Self::File => 2,
            Self::TemporaryFile => 3,
            Self::SharedMemory => 4,
        }
    }

    const fn default_reply(self) -> TransferReplyExpectation {
        match self {
            Self::Direct => TransferReplyExpectation::None,
            Self::Chunked => TransferReplyExpectation::Ack,
            Self::File | Self::TemporaryFile => TransferReplyExpectation::Completion,
            Self::SharedMemory => TransferReplyExpectation::Release,
        }
    }
}

/// Route through which a graphics payload reaches its consumer.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd)]
pub enum TransferRoute {
    /// The consumer is on the local host.
    Local,
    /// A plain SSH byte stream.
    Ssh,
    /// A terminal multiplexer route.
    Multiplexer,
    /// A route with no supported transfer implementation.
    Unsupported,
    /// No trustworthy route was established.
    #[default]
    Unknown,
    /// Route observations disagree.
    Contradictory,
}

impl TransferRoute {
    /// Returns whether this route can carry a transfer at all.
    #[must_use]
    pub const fn is_supported(self) -> bool {
        matches!(self, Self::Local | Self::Ssh | Self::Multiplexer)
    }

    /// Alias that makes route gating explicit at call sites.
    #[must_use]
    pub const fn is_usable(self) -> bool {
        self.is_supported()
    }
}

/// Evidence that identifies the route shared by all transfer media.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TransferRouteEvidence {
    /// Route identified by the observation.
    pub route: TransferRoute,
    /// Base evidence for the route.
    pub evidence: CapabilityEvidenceRecord,
}

impl TransferRouteEvidence {
    /// Construct route evidence from the shared capability evidence model.
    #[must_use]
    pub const fn new(route: TransferRoute, evidence: CapabilityEvidenceRecord) -> Self {
        Self { route, evidence }
    }
}

/// Reply contract required after a transfer is submitted.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum TransferReplyExpectation {
    /// The route does not provide a reply for the transfer.
    None,
    /// A receiver acknowledgement is required for each chunk.
    Ack,
    /// A receiver completion reply is required.
    Completion,
    /// The receiver must release the supplied resource.
    Release,
}

impl TransferReplyExpectation {
    /// Compatibility spelling for callers that use the long acknowledgement name.
    pub const CHUNK_ACKNOWLEDGEMENT: Self = Self::Ack;
    /// Compatibility spelling for callers that call an acknowledgement an ACK.
    pub const ACKNOWLEDGEMENT: Self = Self::Ack;

    /// Returns whether a reply is required.
    #[must_use]
    pub const fn is_required(self) -> bool {
        !matches!(self, Self::None)
    }
}

/// Bounds applied before a graphics transfer reaches a backend.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub struct TransferLimits {
    /// Maximum bytes in one chunk.
    pub max_chunk_bytes: usize,
    /// Maximum bytes in one complete payload.
    pub max_payload_bytes: usize,
}

impl TransferLimits {
    /// Construct transfer bounds. Values are validated by [`Self::is_valid`].
    #[must_use]
    pub const fn new(max_chunk_bytes: usize, max_payload_bytes: usize) -> Self {
        Self { max_chunk_bytes, max_payload_bytes }
    }

    /// Default bounded limits for the medium.
    #[must_use]
    pub const fn default_for(_media: TransferMedia) -> Self {
        Self::new(MAX_TRANSFER_CHUNK_BYTES, MAX_TRANSFER_PAYLOAD_BYTES)
    }

    /// Returns whether these bounds are positive, ordered, and within policy.
    #[must_use]
    pub const fn is_valid(self) -> bool {
        self.max_chunk_bytes > 0
            && self.max_chunk_bytes <= MAX_TRANSFER_CHUNK_BYTES
            && self.max_payload_bytes > 0
            && self.max_payload_bytes <= MAX_TRANSFER_PAYLOAD_BYTES
            && self.max_chunk_bytes <= self.max_payload_bytes
    }

    /// Returns whether a payload can be sent under these bounds.
    #[must_use]
    pub const fn accepts(self, payload_bytes: usize) -> bool {
        self.is_valid() && payload_bytes > 0 && payload_bytes <= self.max_payload_bytes
    }

    /// Returns whether a chunk can be sent under these bounds.
    #[must_use]
    pub const fn accepts_chunk(self, chunk_bytes: usize) -> bool {
        self.is_valid() && chunk_bytes > 0 && chunk_bytes <= self.max_chunk_bytes
    }
}

/// One route-qualified observation used to resolve transfer capabilities.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TransferCapabilityObservation {
    /// Medium being observed.
    pub media: TransferMedia,
    /// Base evidence for the medium.
    pub evidence: CapabilityEvidenceRecord,
    /// Reply contract observed for the medium.
    pub reply_expectation: TransferReplyExpectation,
    /// Bounds observed for the medium.
    pub limits: TransferLimits,
}

impl TransferCapabilityObservation {
    /// Construct a route-qualified observation from the shared evidence model.
    #[must_use]
    pub const fn new(
        media: TransferMedia,
        evidence: CapabilityEvidenceRecord,
        reply_expectation: TransferReplyExpectation,
        limits: TransferLimits,
    ) -> Self {
        Self { media, evidence, reply_expectation, limits }
    }
}

/// A resolved route-qualified capability for one transfer medium.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TransferCapability {
    /// Route to which this capability applies.
    pub route: TransferRoute,
    /// Medium represented by this capability.
    pub media: TransferMedia,
    /// Resolved evidence for the route shared by this capability set.
    pub route_evidence: CapabilityEvidenceRecord,
    /// Resolved evidence for the medium.
    pub evidence: CapabilityEvidenceRecord,
    /// Reply contract expected by the receiver.
    pub reply_expectation: TransferReplyExpectation,
    /// Bounds enforced before dispatch.
    pub limits: TransferLimits,
}

impl TransferCapability {
    const fn disabled(
        route: TransferRoute,
        route_evidence: CapabilityEvidenceRecord,
        media: TransferMedia,
    ) -> Self {
        Self {
            route,
            media,
            route_evidence,
            evidence: CapabilityEvidenceRecord::unknown(0),
            reply_expectation: media.default_reply(),
            limits: TransferLimits::new(0, 0),
        }
    }

    /// Returns whether this medium is safe to dispatch.
    #[must_use]
    pub const fn is_enabled(self) -> bool {
        self.route.is_usable()
            && !(matches!(self.route, TransferRoute::Ssh) && self.media.is_local_only())
            && self.route_evidence.enables()
            && self.evidence.enables()
            && self.route_evidence.session_generation == self.evidence.session_generation
            && self.limits.is_valid()
    }

    /// Alias for callers that ask whether a medium is supported.
    #[must_use]
    pub const fn is_supported(self) -> bool {
        self.is_enabled()
    }

    /// Returns whether the medium accepts this complete payload size.
    #[must_use]
    pub const fn accepts_payload(self, payload_bytes: usize) -> bool {
        self.is_enabled() && self.limits.accepts(payload_bytes)
    }

    /// Returns whether the medium accepts this chunk size.
    #[must_use]
    pub const fn accepts_chunk(self, chunk_bytes: usize) -> bool {
        self.is_enabled() && self.limits.accepts_chunk(chunk_bytes)
    }
}

/// Resolved graphics transfer capabilities for one route.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TransferCapabilities {
    /// Route selected by the evidence set.
    pub route: TransferRoute,
    /// Route evidence required by every medium in this set.
    pub route_evidence: CapabilityEvidenceRecord,
    /// Authoritative session generation for this capability set.
    pub session_generation: u64,
    /// Whether every supplied observation belonged to that generation.
    generation_consistent: bool,
    /// Capabilities in [`TransferMedia::ALL`] order.
    pub media: [TransferCapability; 5],
}

impl Default for TransferCapabilities {
    fn default() -> Self {
        Self::unknown()
    }
}

impl TransferCapabilities {
    /// Conservative capabilities with no route evidence.
    #[must_use]
    pub const fn unknown() -> Self {
        Self::with_route(TransferRoute::Unknown, CapabilityEvidenceRecord::unknown(0), 0)
    }

    /// Capabilities for an unsupported route.
    #[must_use]
    pub const fn unsupported() -> Self {
        Self::with_route(
            TransferRoute::Unsupported,
            CapabilityEvidenceRecord::new(
                CapabilityEvidence::Unsupported,
                CapabilityEvidenceSource::RouteObservation,
                CapabilityConfidence::Confirmed,
                0,
                0,
            ),
            0,
        )
    }

    /// Conservative local fixture; every medium still needs positive evidence.
    #[must_use]
    pub const fn local() -> Self {
        Self::with_route(TransferRoute::Local, CapabilityEvidenceRecord::unknown(0), 0)
    }

    /// Conservative multiplexer fixture; every medium still needs positive evidence.
    #[must_use]
    pub const fn multiplexer() -> Self {
        Self::with_route(TransferRoute::Multiplexer, CapabilityEvidenceRecord::unknown(0), 0)
    }

    /// Plain SSH permits only direct and chunked in-band transfers for generation zero.
    #[must_use]
    pub const fn plain_ssh() -> Self {
        Self::plain_ssh_for(0)
    }

    /// Construct plain-SSH capabilities for a specific session generation.
    #[must_use]
    pub const fn plain_ssh_for(session_generation: u64) -> Self {
        let limits = TransferLimits::new(MAX_TRANSFER_CHUNK_BYTES, MAX_TRANSFER_PAYLOAD_BYTES);
        let direct = Self::supported_fixture(
            TransferRoute::Ssh,
            TransferMedia::Direct,
            TransferReplyExpectation::None,
            limits,
            session_generation,
        );
        let chunked = Self::supported_fixture(
            TransferRoute::Ssh,
            TransferMedia::Chunked,
            TransferReplyExpectation::Ack,
            limits,
            session_generation,
        );
        Self {
            route: TransferRoute::Ssh,
            route_evidence: direct.route_evidence,
            session_generation: direct.route_evidence.session_generation,
            generation_consistent: true,
            media: [
                direct,
                chunked,
                Self::rejected_fixture(TransferRoute::Ssh, TransferMedia::File, session_generation),
                Self::rejected_fixture(
                    TransferRoute::Ssh,
                    TransferMedia::TemporaryFile,
                    session_generation,
                ),
                Self::rejected_fixture(
                    TransferRoute::Ssh,
                    TransferMedia::SharedMemory,
                    session_generation,
                ),
            ],
        }
    }

    /// Resolve capabilities from one route observation and per-medium evidence.
    #[must_use]
    pub fn from_observations(
        route: TransferRouteEvidence,
        observations: &[TransferCapabilityObservation],
    ) -> Self {
        Self::from_evidence(&[route], observations)
    }

    /// Resolve capabilities from split route and medium evidence.
    ///
    /// Route evidence is authoritative for the session generation. A missing,
    /// unknown, unsupported, contradictory, stale, or mixed-generation route
    /// disables every medium. Stale or mixed-generation medium evidence also
    /// disables the complete set rather than allowing a partial upgrade.
    #[must_use]
    pub fn from_evidence(
        routes: &[TransferRouteEvidence],
        observations: &[TransferCapabilityObservation],
    ) -> Self {
        let (route, route_evidence, session_generation, route_consistent) = resolve_route(routes);
        let mut capabilities = Self::with_route(route, route_evidence, session_generation);
        let generation_consistent = route_consistent
            && observations
                .iter()
                .all(|observation| observation.evidence.is_current(session_generation));
        capabilities.generation_consistent = generation_consistent;
        if generation_consistent {
            for media in TransferMedia::ALL {
                let Some(capability) =
                    resolve_media(route, route_evidence, session_generation, media, observations)
                else {
                    continue;
                };
                capabilities.media[media.index()] = capability;
            }
        }
        capabilities
    }

    /// Return the capability for one medium.
    #[must_use]
    pub const fn get(self, media: TransferMedia) -> TransferCapability {
        self.media[media.index()]
    }

    /// Alias for [`Self::get`].
    #[must_use]
    pub const fn capability(self, media: TransferMedia) -> TransferCapability {
        self.get(media)
    }

    /// Return a copy that enables the temporary-file medium when `evidence` proves it for this
    /// generation. A temporary file needs the terminal on the same host, so only a
    /// direct local route qualifies; SSH and multiplexer routes stay unchanged.
    #[must_use]
    pub fn with_temp_file(mut self, evidence: CapabilityEvidenceRecord) -> Self {
        if self.route == TransferRoute::Local
            && evidence.is_current(self.session_generation)
            && evidence.enables()
        {
            self.media[TransferMedia::TemporaryFile.index()] = TransferCapability {
                route: self.route,
                media: TransferMedia::TemporaryFile,
                route_evidence: self.route_evidence,
                evidence,
                reply_expectation: TransferMedia::TemporaryFile.default_reply(),
                limits: TransferLimits::default_for(TransferMedia::TemporaryFile),
            };
        }
        self
    }

    /// Return whether a medium is safe on this route.
    #[must_use]
    pub const fn supports(self, media: TransferMedia) -> bool {
        self.get(media).is_enabled()
    }

    const fn with_route(
        route: TransferRoute,
        route_evidence: CapabilityEvidenceRecord,
        session_generation: u64,
    ) -> Self {
        Self {
            route,
            route_evidence,
            session_generation,
            generation_consistent: true,
            media: [
                TransferCapability::disabled(route, route_evidence, TransferMedia::Direct),
                TransferCapability::disabled(route, route_evidence, TransferMedia::Chunked),
                TransferCapability::disabled(route, route_evidence, TransferMedia::File),
                TransferCapability::disabled(route, route_evidence, TransferMedia::TemporaryFile),
                TransferCapability::disabled(route, route_evidence, TransferMedia::SharedMemory),
            ],
        }
    }

    const fn supported_fixture(
        route: TransferRoute,
        media: TransferMedia,
        reply_expectation: TransferReplyExpectation,
        limits: TransferLimits,
        session_generation: u64,
    ) -> TransferCapability {
        TransferCapability {
            route,
            media,
            route_evidence: CapabilityEvidenceRecord::new(
                CapabilityEvidence::Supported,
                CapabilityEvidenceSource::RouteObservation,
                CapabilityConfidence::Confirmed,
                session_generation,
                0,
            ),
            evidence: CapabilityEvidenceRecord::new(
                CapabilityEvidence::Supported,
                CapabilityEvidenceSource::RouteObservation,
                CapabilityConfidence::Confirmed,
                session_generation,
                0,
            ),
            reply_expectation,
            limits,
        }
    }

    const fn rejected_fixture(
        route: TransferRoute,
        media: TransferMedia,
        session_generation: u64,
    ) -> TransferCapability {
        TransferCapability {
            route,
            media,
            route_evidence: CapabilityEvidenceRecord::new(
                CapabilityEvidence::Supported,
                CapabilityEvidenceSource::RouteObservation,
                CapabilityConfidence::Confirmed,
                session_generation,
                0,
            ),
            evidence: CapabilityEvidenceRecord::new(
                CapabilityEvidence::Unsupported,
                CapabilityEvidenceSource::RouteObservation,
                CapabilityConfidence::Confirmed,
                session_generation,
                0,
            ),
            reply_expectation: media.default_reply(),
            limits: TransferLimits::new(MAX_TRANSFER_CHUNK_BYTES, MAX_TRANSFER_PAYLOAD_BYTES),
        }
    }
}

fn resolve_route(
    observations: &[TransferRouteEvidence],
) -> (TransferRoute, CapabilityEvidenceRecord, u64, bool) {
    let Some(first) = observations.first() else {
        return (TransferRoute::Unknown, CapabilityEvidenceRecord::unknown(0), 0, false);
    };
    let session_generation = first.evidence.session_generation;
    let same_generation =
        observations.iter().all(|observation| observation.evidence.is_current(session_generation));
    let same_route = observations.iter().all(|observation| observation.route == first.route);
    let route = if same_route { first.route } else { TransferRoute::Contradictory };
    let evidence = if !same_generation || !same_route {
        CapabilityEvidenceRecord::new(
            CapabilityEvidence::Unknown,
            CapabilityEvidenceSource::RouteObservation,
            CapabilityConfidence::Confirmed,
            session_generation,
            first.evidence.revision,
        )
    } else {
        observations
            .iter()
            .skip(1)
            .fold(first.evidence, |resolved, candidate| resolved.merge(candidate.evidence))
    };
    (route, evidence, session_generation, same_generation)
}

fn resolve_media(
    route: TransferRoute,
    route_evidence: CapabilityEvidenceRecord,
    session_generation: u64,
    media: TransferMedia,
    observations: &[TransferCapabilityObservation],
) -> Option<TransferCapability> {
    let mut matching = observations.iter().filter(|observation| observation.media == media);
    let first = matching.next()?;
    let mut evidence = first.evidence;
    let mut metadata_consistent = true;
    for observation in matching {
        if observation.reply_expectation != first.reply_expectation
            || observation.limits != first.limits
        {
            metadata_consistent = false;
        }
        evidence = evidence.merge(observation.evidence);
    }
    if !metadata_consistent {
        evidence = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Unknown,
            CapabilityEvidenceSource::RouteObservation,
            CapabilityConfidence::Confirmed,
            session_generation,
            evidence.revision,
        );
    }
    Some(TransferCapability {
        route,
        media,
        route_evidence,
        evidence,
        reply_expectation: first.reply_expectation,
        limits: first.limits,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIMITS: TransferLimits =
        TransferLimits::new(MAX_TRANSFER_CHUNK_BYTES, MAX_TRANSFER_PAYLOAD_BYTES);

    fn observation(
        media: TransferMedia,
        state: CapabilityEvidence,
    ) -> TransferCapabilityObservation {
        observation_for_generation(media, state, 1)
    }

    fn observation_for_generation(
        media: TransferMedia,
        state: CapabilityEvidence,
        session_generation: u64,
    ) -> TransferCapabilityObservation {
        TransferCapabilityObservation::new(
            media,
            CapabilityEvidenceRecord::new(
                state,
                CapabilityEvidenceSource::RouteObservation,
                CapabilityConfidence::Confirmed,
                session_generation,
                0,
            ),
            media.default_reply(),
            LIMITS,
        )
    }

    fn route(route: TransferRoute, state: CapabilityEvidence) -> TransferRouteEvidence {
        route_for_generation(route, state, 1)
    }

    fn route_for_generation(
        route: TransferRoute,
        state: CapabilityEvidence,
        session_generation: u64,
    ) -> TransferRouteEvidence {
        TransferRouteEvidence::new(
            route,
            CapabilityEvidenceRecord::new(
                state,
                CapabilityEvidenceSource::RouteObservation,
                CapabilityConfidence::Confirmed,
                session_generation,
                0,
            ),
        )
    }

    #[test]
    fn plain_ssh_allows_in_band_media_only() {
        let capabilities = TransferCapabilities::plain_ssh();

        assert!(capabilities.supports(TransferMedia::Direct));
        assert!(capabilities.supports(TransferMedia::Chunked));
        assert!(!capabilities.supports(TransferMedia::File));
        assert!(!capabilities.supports(TransferMedia::TemporaryFile));
        assert!(!capabilities.supports(TransferMedia::SharedMemory));

        let observed_file = TransferCapabilityObservation::new(
            TransferMedia::File,
            CapabilityEvidenceRecord::new(
                CapabilityEvidence::Supported,
                CapabilityEvidenceSource::RouteObservation,
                CapabilityConfidence::Confirmed,
                1,
                0,
            ),
            TransferReplyExpectation::Completion,
            LIMITS,
        );
        let ssh = route(TransferRoute::Ssh, CapabilityEvidence::Supported);
        assert!(
            !TransferCapabilities::from_observations(ssh, &[observed_file])
                .supports(TransferMedia::File)
        );
    }

    #[test]
    fn plain_ssh_for_scopes_enabled_media_to_the_session_generation() {
        let capabilities = TransferCapabilities::plain_ssh_for(7);

        assert_eq!(capabilities.session_generation, 7);
        assert!(capabilities.supports(TransferMedia::Direct));
        assert!(capabilities.supports(TransferMedia::Chunked));
        assert!(!capabilities.supports(TransferMedia::File));
        assert_eq!(TransferCapabilities::plain_ssh_for(8).session_generation, 8);
    }

    #[test]
    fn local_media_require_positive_evidence_and_valid_limits() {
        let local = route(TransferRoute::Local, CapabilityEvidence::Supported);
        let unknown = TransferCapabilities::from_observations(
            local,
            &[observation(TransferMedia::File, CapabilityEvidence::Unknown)],
        );
        assert!(!unknown.supports(TransferMedia::File));

        let supported = TransferCapabilities::from_observations(
            local,
            &[observation(TransferMedia::File, CapabilityEvidence::Supported)],
        );
        assert!(supported.supports(TransferMedia::File));

        let invalid = TransferCapabilityObservation::new(
            TransferMedia::File,
            CapabilityEvidenceRecord::new(
                CapabilityEvidence::Supported,
                CapabilityEvidenceSource::RouteObservation,
                CapabilityConfidence::Confirmed,
                1,
                0,
            ),
            TransferReplyExpectation::Completion,
            TransferLimits::new(0, MAX_TRANSFER_PAYLOAD_BYTES),
        );
        assert!(
            !TransferCapabilities::from_observations(
                route(TransferRoute::Local, CapabilityEvidence::Supported),
                &[invalid]
            )
            .supports(TransferMedia::File)
        );
    }

    #[test]
    fn route_fixtures_fail_closed_for_unsupported_or_uncertain_routes() {
        assert!(!TransferCapabilities::unsupported().supports(TransferMedia::Direct));
        assert!(!TransferCapabilities::unknown().supports(TransferMedia::Direct));

        let multiplexer = TransferCapabilities::from_observations(
            route(TransferRoute::Multiplexer, CapabilityEvidence::Supported),
            &[observation(TransferMedia::Chunked, CapabilityEvidence::Supported)],
        );
        assert!(multiplexer.supports(TransferMedia::Chunked));
    }

    #[test]
    fn contradictory_route_observations_disable_every_medium() {
        let routes = [
            route(TransferRoute::Local, CapabilityEvidence::Supported),
            route(TransferRoute::Ssh, CapabilityEvidence::Supported),
        ];
        let capabilities = TransferCapabilities::from_evidence(
            &routes,
            &[observation(TransferMedia::Direct, CapabilityEvidence::Supported)],
        );

        assert_eq!(capabilities.route, TransferRoute::Contradictory);
        assert!(!capabilities.supports(TransferMedia::Direct));
    }

    #[test]
    fn contradictory_medium_evidence_is_unknown() {
        let observations = [
            observation(TransferMedia::Chunked, CapabilityEvidence::Supported),
            observation(TransferMedia::Chunked, CapabilityEvidence::Unsupported),
        ];
        let capability = TransferCapabilities::from_observations(
            route(TransferRoute::Local, CapabilityEvidence::Supported),
            &observations,
        )
        .get(TransferMedia::Chunked);

        assert_eq!(capability.evidence.state, CapabilityEvidence::Unknown);
        assert!(!capability.is_enabled());
    }

    #[test]
    fn mixed_generations_never_enable_a_transfer() {
        let route_evidence = route(TransferRoute::Local, CapabilityEvidence::Supported);
        let stale_medium = TransferCapabilityObservation::new(
            TransferMedia::File,
            CapabilityEvidenceRecord::new(
                CapabilityEvidence::Supported,
                CapabilityEvidenceSource::RouteObservation,
                CapabilityConfidence::Confirmed,
                2,
                0,
            ),
            TransferReplyExpectation::Completion,
            LIMITS,
        );
        let capabilities = TransferCapabilities::from_observations(route_evidence, &[stale_medium]);
        assert!(!capabilities.supports(TransferMedia::File));

        let stale_route = TransferRouteEvidence::new(
            TransferRoute::Local,
            CapabilityEvidenceRecord::new(
                CapabilityEvidence::Supported,
                CapabilityEvidenceSource::RouteObservation,
                CapabilityConfidence::Confirmed,
                2,
                0,
            ),
        );
        let current_route = route(TransferRoute::Local, CapabilityEvidence::Supported);
        let routes = [current_route, stale_route];
        let current_medium = [observation(TransferMedia::File, CapabilityEvidence::Supported)];
        let capabilities = TransferCapabilities::from_evidence(&routes, &current_medium);
        assert!(!capabilities.supports(TransferMedia::File));
    }

    #[test]
    fn mixed_generation_observations_disable_the_complete_set() {
        let route_evidence =
            route_for_generation(TransferRoute::Local, CapabilityEvidence::Supported, 2);
        let observations = [
            observation_for_generation(TransferMedia::File, CapabilityEvidence::Supported, 2),
            observation_for_generation(TransferMedia::File, CapabilityEvidence::Supported, 1),
        ];
        let capabilities = TransferCapabilities::from_observations(route_evidence, &observations);

        for media in TransferMedia::ALL {
            assert!(!capabilities.supports(media));
            assert!(!capabilities.get(media).is_enabled());
        }
    }

    #[test]
    fn payload_and_chunk_limits_are_enforced() {
        let capability = TransferCapabilities::plain_ssh().get(TransferMedia::Chunked);

        assert!(capability.accepts_chunk(MAX_TRANSFER_CHUNK_BYTES));
        assert!(!capability.accepts_chunk(MAX_TRANSFER_CHUNK_BYTES + 1));
        assert!(capability.accepts_payload(MAX_TRANSFER_PAYLOAD_BYTES));
        assert!(!capability.accepts_payload(MAX_TRANSFER_PAYLOAD_BYTES + 1));
    }
}
