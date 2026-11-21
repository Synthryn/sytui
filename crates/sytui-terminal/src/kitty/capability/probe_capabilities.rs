/// A conservative projection of one successful Kitty query.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyProbeCapabilities {
    /// Exact image encoding evidence proven by this query.
    pub encoding: GraphicsCapabilityProfile,
    /// Route-qualified transfer evidence proven by this query.
    pub transfer: TransferCapabilities,
    /// Composition tier evidence. Only static media is enabled on success.
    pub composition: CompositionCapabilities,
    /// Route-scoped image evidence, when the supplied route is usable.
    pub route: TerminalRouteCapabilities,
    /// Independent static-operation evidence for the frame bridge.
    pub static_profile: KittyStaticProfile,
    /// Whether the terminal replaces part of an uploaded image in place (`a=f`). Optional:
    /// without it a changed surface is uploaded whole.
    pub frame_edit: CapabilityEvidenceRecord,
    /// Full generation that produced this projection.
    pub generation: ProbeGeneration,
}




impl KittyProbeCapabilities {
    /// Build the conservative disabled result for a generation and route.
    #[must_use]
    pub fn disabled(generation: ProbeGeneration, route: TransferRouteEvidence) -> Self {
        let session_generation = generation.session();
        Self {
            encoding: GraphicsCapabilityProfile::unknown(session_generation),
            transfer: TransferCapabilities::from_observations(route, &[]),
            composition: CompositionCapabilities::unknown(session_generation),
            route: TerminalRouteCapabilities::unavailable_for(session_generation),
            static_profile: KittyStaticProfile::unknown(generation.clone()),
            frame_edit: CapabilityEvidenceRecord::unknown(session_generation),
            generation,
        }
    }

    /// Build the exact projection proven by a successful KGP query.
    #[must_use]
    pub fn supported(generation: ProbeGeneration, route: TransferRouteEvidence) -> Self {
        Self::supported_for_encoding(generation, route, GraphicsEncoding::RawRgb)
    }

    /// Build the exact projection proven for one raw pixel encoding.
    #[must_use]
    pub fn supported_for_encoding(
        generation: ProbeGeneration,
        route: TransferRouteEvidence,
        encoding: GraphicsEncoding,
    ) -> Self {
        Self::from_state(generation, route, CapabilityEvidence::Supported, encoding)
    }

    /// Replace the independent static-operation profile without changing the
    /// query, transfer, or route evidence.
    #[must_use]
    pub fn with_static_profile(mut self, profile: KittyStaticProfile) -> Self {
        self.static_profile = profile;
        self
    }

    #[cfg(test)]
    pub(crate) fn complete_static_for_test(
        generation: ProbeGeneration,
        route: TransferRouteEvidence,
    ) -> Self {
        let mut capabilities = Self::supported(generation.clone(), route);
        let session_generation = generation.session();
        let record = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::LiveBehavior,
            CapabilityConfidence::Confirmed,
            session_generation,
            1,
        );
        #[expect(clippy::let_underscore_must_use, reason = "the test asserts the resulting state, not the call result")]
        let _ = capabilities.encoding.merge_encoding(GraphicsEncoding::RawRgba, record);
        capabilities.transfer = TransferCapabilities::from_observations(
            TransferRouteEvidence::new(
                capabilities.transfer.route,
                capabilities.transfer.route_evidence,
            ),
            &[
                TransferCapabilityObservation::new(
                    TransferMedia::Direct,
                    record,
                    TransferReplyExpectation::None,
                    TransferLimits::default_for(TransferMedia::Direct),
                ),
                TransferCapabilityObservation::new(
                    TransferMedia::Chunked,
                    record,
                    TransferReplyExpectation::Ack,
                    TransferLimits::default_for(TransferMedia::Chunked),
                ),
            ],
        );
        capabilities.static_profile = KittyStaticFeature::ALL
            .into_iter()
            .fold(KittyStaticProfile::unknown(generation), |profile, feature| {
                profile.with_evidence(feature, record)
            });
        capabilities
    }

    /// Build a negative projection for an explicit KGP error response.
    #[must_use]
    pub fn rejected(generation: ProbeGeneration, route: TransferRouteEvidence) -> Self {
        Self::rejected_for_encoding(generation, route, GraphicsEncoding::RawRgb)
    }

    /// Build a negative projection for one explicitly rejected raw encoding.
    #[must_use]
    pub fn rejected_for_encoding(
        generation: ProbeGeneration,
        route: TransferRouteEvidence,
        encoding: GraphicsEncoding,
    ) -> Self {
        Self::from_state(generation, route, CapabilityEvidence::Unsupported, encoding)
    }

    /// Return whether the terminal proved it edits an uploaded image's pixels in place.
    #[must_use]
    pub const fn supports_frame_edit(&self) -> bool {
        self.frame_edit.is_current(self.generation.session()) && self.frame_edit.enables()
    }

    /// Return whether the query proved static Kitty media on this route.
    #[must_use]
    pub fn supports_media(&self) -> bool {
        self.composition.supports(crate::CompositionFeature::StaticMedia)
    }

    /// Return whether the exact RGB encoding was proven.
    #[must_use]
    pub const fn supports_rgb(&self) -> bool {
        self.encoding.supports_encoding(GraphicsEncoding::RawRgb)
    }

    /// Return whether the exact raw RGBA encoding was proven.
    #[must_use]
    pub const fn supports_rgba(&self) -> bool {
        self.encoding.supports_encoding(GraphicsEncoding::RawRgba)
    }


    /// Return whether the exact direct transfer was proven.
    #[must_use]
    pub const fn supports_direct_transfer(&self) -> bool {
        self.transfer.supports(TransferMedia::Direct)
    }

    /// Return whether one independent static operation is currently proven.
    #[must_use]
    pub fn supports_static_feature(&self, feature: KittyStaticFeature) -> bool {
        self.static_profile.supports(feature, &self.generation)
    }

    fn from_state(
        generation: ProbeGeneration,
        route: TransferRouteEvidence,
        state: CapabilityEvidence,
        encoding_kind: GraphicsEncoding,
    ) -> Self {
        // This query only carries raw RGB/RGBA bytes. Keep the infallible
        // compatibility helpers fail-closed for unrelated encodings instead
        // of manufacturing evidence for a different graphics protocol.
        if !matches!(encoding_kind, GraphicsEncoding::RawRgb | GraphicsEncoding::RawRgba) {
            return Self::disabled(generation, route);
        }
        let session_generation = generation.session();
        let source = CapabilityEvidenceSource::ProbeReply;
        let record = CapabilityEvidenceRecord::new(
            state,
            source,
            CapabilityConfidence::Confirmed,
            session_generation,
            1,
        );
        let mut encoding = GraphicsCapabilityProfile::unknown(session_generation);
        #[expect(clippy::let_underscore_must_use, reason = "a rejected or redundant update leaves the owner state unchanged by contract")]
        let _ = encoding.merge_encoding(encoding_kind, record);
        if encoding_kind == GraphicsEncoding::RawRgba {
            // The RGBA query payload is zlib compressed.
            #[expect(clippy::let_underscore_must_use, reason = "a rejected or redundant update leaves the owner state unchanged by contract")]
            let _ = encoding.merge_compression(crate::GraphicsCompression::Zlib, record);
        }
        let transfer_observation = TransferCapabilityObservation::new(
            TransferMedia::Direct,
            record,
            TransferReplyExpectation::None,
            TransferLimits::default_for(TransferMedia::Direct),
        );
        let transfer = TransferCapabilities::from_observations(route, &[transfer_observation]);
        let composition =
            if state == CapabilityEvidence::Supported && transfer.supports(TransferMedia::Direct) {
                CompositionCapabilities::media_only(session_generation)
            } else if state == CapabilityEvidence::Unsupported {
                let mut composition = CompositionCapabilities::unknown(session_generation);
                let _ = composition.record(
                    crate::CompositionFeature::StaticMedia,
                    CapabilityEvidence::Unsupported,
                    source,
                    CapabilityConfidence::Confirmed,
                );
                composition
            } else {
                CompositionCapabilities::unknown(session_generation)
            };
        // Keep generic route graphics evidence untouched: this query proves
        // Kitty only, not Sixel or another graphics protocol.
        let route_capabilities = TerminalRouteCapabilities::unavailable_for(session_generation);
        Self {
            encoding,
            transfer,
            composition,
            route: route_capabilities,
            static_profile: KittyStaticProfile::unknown(generation.clone()),
            frame_edit: CapabilityEvidenceRecord::unknown(session_generation),
            generation,
        }
    }
}

/// Current high-level state of a one-shot Kitty probe.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum KittyProbeStatus {
    /// No reply has completed the active query.
    Pending,
    /// The exact KGP query succeeded.
    Supported(KittyProbeCapabilities),
    /// The terminal explicitly rejected the exact query.
    Rejected {
        /// Capabilities known when the query was rejected.
        capabilities: KittyProbeCapabilities,
        /// Message the terminal returned.
        message: String,
    },
    /// The query produced no KGP reply before its deadline.
    Quiet(KittyProbeCapabilities),
    /// A correlated KGP reply was present but violated the reply contract.
    Malformed(KittyProbeCapabilities),
}

impl KittyProbeStatus {
    /// Return whether the query enabled the exact supported projection.
    #[must_use]
    pub const fn is_supported(&self) -> bool {
        matches!(self, Self::Supported(_))
    }

    /// Return whether the query finished without a KGP acknowledgement.
    #[must_use]
    pub const fn is_quiet(&self) -> bool {
        matches!(self, Self::Quiet(_))
    }

    /// Return the conservative capability projection, when the query settled.
    #[must_use]
    pub const fn capabilities(&self) -> Option<&KittyProbeCapabilities> {
        match self {
            Self::Pending => None,
            Self::Supported(capabilities)
            | Self::Rejected { capabilities, .. }
            | Self::Quiet(capabilities)
            | Self::Malformed(capabilities) => Some(capabilities),
        }
    }
}

/// Query work prepared for admission by the shared session dispatcher.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyProbeRequest {
    /// Correlated wire id in the query and matcher.
    pub id: KittyQueryId,
    /// Generation captured when this request was prepared.
    pub generation: ProbeGeneration,
    /// Exact bounded query bytes, including the DA1 query.
    pub query: Vec<u8>,
    /// Matcher/specification to pass to [`crate::AsyncProbeCoordinator::start`].
    pub spec: ProbeSpec,
    /// Reply verbosity requested by the query.
    pub reply_policy: KittyReplyPolicy,
    /// Raw encoding tested by this request.
    pub encoding: GraphicsEncoding,
}

impl KittyProbeRequest {
    /// Return the query bytes without transferring ownership.
    #[must_use]
    pub fn query_bytes(&self) -> &[u8] {
        &self.query
    }
}

/// Start information for a Kitty probe, including its wire id.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyProbeStart {
    /// Correlated bounded-probe token.
    pub token: ProbeToken,
    /// Wire id in the KGP query and acknowledgement.
    pub id: KittyQueryId,
    /// Generation captured by the coordinator.
    pub generation: ProbeGeneration,
    /// Complete APC + DA query bytes.
    pub query: Vec<u8>,
    /// Raw encoding tested by this request.
    pub encoding: GraphicsEncoding,
}

impl KittyProbeStart {
    /// Return the generic coordinator start record.
    #[must_use]
    pub fn as_probe_start(&self) -> ProbeStart {
        ProbeStart {
            token: self.token,
            name: String::from(KITTY_PROBE_NAME),
            generation: self.generation.clone(),
            query: self.query.clone(),
        }
    }
}
