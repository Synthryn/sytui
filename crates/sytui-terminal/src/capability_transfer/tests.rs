use super::*;

const LIMITS: TransferLimits =
    TransferLimits::new(MAX_TRANSFER_CHUNK_BYTES, MAX_TRANSFER_PAYLOAD_BYTES);

fn observation(media: TransferMedia, state: CapabilityEvidence) -> TransferCapabilityObservation {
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
