use crate::{
    CapabilityEvidenceRecord, CompositionCapabilities, GraphicsCapabilityProfile,
    InputCapabilities, TerminalRouteCapabilities, TerminalRouteStack,
    TerminalTextGeometryCapabilities, TransferCapabilities, TransferRoute, TransferRouteEvidence,
};

/// Capability evidence consumed by the tier predicates.
///
/// The route is the already-intersected effective route.  The evaluator reads
/// no hop identity or metadata, so terminal names and mediator brands cannot
/// enable a tier.  Every component must belong to the route's generation when
/// that component participates in a predicate.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TierEvidence {
    /// Current keyboard, focus, paste, and mouse evidence.
    pub input: InputCapabilities,
    /// Current text, synchronization, and pixel geometry evidence.
    pub geometry: TerminalTextGeometryCapabilities,
    /// Current graphics encoding and compression evidence.
    pub encoding: GraphicsCapabilityProfile,
    /// Current route-qualified graphics transfer evidence.
    pub transfer: TransferCapabilities,
    /// Current graphics placement and composition evidence.
    pub composition: CompositionCapabilities,
    /// Effective capabilities surviving every route hop.
    pub route: TerminalRouteCapabilities,
}

impl TierEvidence {
    /// Construct evidence in the same order as the independent capability
    /// seams: input, geometry, encoding, transfer, composition, route.
    #[must_use]
    pub const fn new(
        input: InputCapabilities,
        geometry: TerminalTextGeometryCapabilities,
        encoding: GraphicsCapabilityProfile,
        transfer: TransferCapabilities,
        composition: CompositionCapabilities,
        route: TerminalRouteCapabilities,
    ) -> Self {
        Self { input, geometry, encoding, transfer, composition, route }
    }

    /// Construct evidence from a route stack's safe intersection.
    #[must_use]
    pub fn from_route_stack(
        input: InputCapabilities,
        geometry: TerminalTextGeometryCapabilities,
        encoding: GraphicsCapabilityProfile,
        transfer: TransferCapabilities,
        composition: CompositionCapabilities,
        route: &TerminalRouteStack,
    ) -> Self {
        Self::new(input, geometry, encoding, transfer, composition, route.safe_intersection())
    }

    /// Construct an all-unknown profile for one generation.
    #[must_use]
    pub fn unknown(session_generation: u64) -> Self {
        let route_evidence = TransferRouteEvidence::new(
            TransferRoute::Unknown,
            CapabilityEvidenceRecord::unknown(session_generation),
        );
        Self::new(
            InputCapabilities::new(session_generation),
            TerminalTextGeometryCapabilities::new(session_generation),
            GraphicsCapabilityProfile::unknown(session_generation),
            TransferCapabilities::from_observations(route_evidence, &[]),
            CompositionCapabilities::unknown(session_generation),
            TerminalRouteCapabilities::unavailable_for(session_generation),
        )
    }

    /// Return the route generation used as the policy authority.
    #[must_use]
    pub const fn session_generation(&self) -> u64 {
        self.route.session_generation()
    }

    /// Return whether all component generations currently agree.
    #[must_use]
    pub const fn generations_match(&self) -> bool {
        let generation = self.session_generation();
        self.input.session_generation() == generation
            && self.geometry.session_generation() == generation
            && self.encoding.session_generation() == generation
            && self.transfer.session_generation == generation
            && self.composition.session_generation() == generation
    }
}
