/// A successful or failed response to a Kitty query action.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum KittyProbeReply {
    /// The terminal accepted the exact RGB/direct query.
    Success { id: KittyQueryId },
    /// The terminal recognized the query but rejected it.
    Error { id: KittyQueryId, message: String },
}

/// Compatibility spelling for a parsed KGP reply.
pub type KittyGraphicsReply = KittyProbeReply;

impl KittyProbeReply {
    /// Return the response id.
    #[must_use]
    pub const fn id(&self) -> KittyQueryId {
        match self {
            Self::Success { id } | Self::Error { id, .. } => *id,
        }
    }

    /// Return whether the response is an exact `OK` acknowledgement.
    #[must_use]
    pub const fn is_success(&self) -> bool {
        matches!(self, Self::Success { .. })
    }

    /// Return an error message when the terminal rejected the query.
    #[must_use]
    pub fn error_message(&self) -> Option<&str> {
        match self {
            Self::Success { .. } => None,
            Self::Error { message, .. } => Some(message),
        }
    }
}

/// Parsed primary device-attributes response.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyDeviceAttributes {
    /// Numeric DA1 parameters, with the private marker removed by the input
    /// parser before this value reaches the probe.
    pub parameters: Vec<u32>,
}

/// Compatibility spelling for primary device-attributes replies.
pub type DeviceAttributesReply = KittyDeviceAttributes;

/// Compatibility spelling for the bounded id allocator.
pub type KittyProbeIdAllocator = KittyQueryIdAllocator;

impl KittyDeviceAttributes {
}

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
    /// Full generation that produced this projection.
    pub generation: ProbeGeneration,
}

/// Compatibility spelling for a projected Kitty capability result.
pub type KittyGraphicsCapabilities = KittyProbeCapabilities;

/// Compatibility spelling for the high-level one-shot result.
pub type KittyProbeResult = KittyProbeStatus;

/// Compatibility spelling for the high-level one-shot result.
pub type KittyGraphicsProbeResult = KittyProbeStatus;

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

    /// Compatibility spelling for [`Self::supports_rgba`].
    #[must_use]
    pub const fn supports_raw_rgba(&self) -> bool {
        self.supports_rgba()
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
        let _ = encoding.merge_encoding(encoding_kind, record);
        if encoding_kind == GraphicsEncoding::RawRgba {
            // The RGBA query payload is zlib compressed.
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
    Rejected { capabilities: KittyProbeCapabilities, message: String },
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

const KITTY_PROBE_NAME: &str = "graphics.kitty";
const DEFAULT_KITTY_QUERY_BYTES: usize = 64;

impl AsRef<ProbeEvent> for ProbeEvent {
    fn as_ref(&self) -> &ProbeEvent {
        self
    }
}

/// Passive token-tracking adapter for one KGP query.
#[derive(Debug)]
pub struct KittyGraphicsProbe {
    route: TransferRouteEvidence,
    id: KittyQueryId,
    allocator: KittyQueryIdAllocator,
    process_unique_ids: bool,
    process_id_ready: bool,
    generation: Option<ProbeGeneration>,
    request: Option<KittyProbeRequest>,
    token: Option<ProbeToken>,
    force_new_id: bool,
    reply_policy: KittyReplyPolicy,
    encoding: GraphicsEncoding,
    saw_device_attributes: bool,
    device_attributes: Option<KittyDeviceAttributes>,
    status: KittyProbeStatus,
}

/// Compatibility spelling for the stateful KGP adapter.
pub type KittyProbe = KittyGraphicsProbe;

impl Drop for KittyGraphicsProbe {
    fn drop(&mut self) {
        self.release_process_probe_reservation();
    }
}

impl Default for KittyGraphicsProbe {
    fn default() -> Self {
        Self::new(TransferRouteEvidence::new(
            crate::TransferRoute::Unknown,
            CapabilityEvidenceRecord::unknown(0),
        ))
    }
}

impl KittyGraphicsProbe {
    /// Construct a probe with explicit route evidence.
    #[must_use]
    pub fn new(route: TransferRouteEvidence) -> Self {
        Self::with_encoding_unchecked(route, GraphicsEncoding::RawRgb)
    }

    /// Construct a probe for an exact raw RGB or raw RGBA KGP query.
    ///
    /// # Errors
    ///
    /// Returns [`KittyProbeError::UnsupportedEncoding`] for encodings that
    /// cannot be proven by this bounded raw-pixel probe.
    pub fn with_encoding(
        route: TransferRouteEvidence,
        encoding: GraphicsEncoding,
    ) -> Result<Self, KittyProbeError> {
        validate_probe_encoding(encoding)?;
        Ok(Self::with_encoding_unchecked(route, encoding))
    }

    /// Construct a raw-RGBA probe for a native physical graphics route.
    pub fn raw_rgba(route: TransferRouteEvidence) -> Result<Self, KittyProbeError> {
        Self::with_encoding(route, GraphicsEncoding::RawRgba)
    }

    fn with_encoding_unchecked(route: TransferRouteEvidence, encoding: GraphicsEncoding) -> Self {
        let first_id = match encoding {
            GraphicsEncoding::RawRgba => KITTY_RGBA_GRAPHICS_QUERY_ID,
            _ => KITTY_GRAPHICS_QUERY_ID,
        };
        let id = KittyQueryId(NonZeroU32::new(first_id).unwrap_or(NonZeroU32::MIN));
        Self {
            route,
            id,
            allocator: KittyQueryIdAllocator { next: first_id, allocated: 0, exhausted: false },
            process_unique_ids: false,
            process_id_ready: false,
            generation: None,
            request: None,
            token: None,
            force_new_id: false,
            reply_policy: KittyReplyPolicy::Normal,
            encoding,
            saw_device_attributes: false,
            device_attributes: None,
            status: KittyProbeStatus::Pending,
        }
    }

    /// Construct a probe with explicit route evidence and first wire id.
    ///
    /// # Errors
    ///
    /// Returns [`KittyProbeError::InvalidId`] when `id` is zero.
    pub fn with_id(route: TransferRouteEvidence, id: u32) -> Result<Self, KittyProbeError> {
        Self::with_id_and_encoding(route, id, GraphicsEncoding::RawRgb)
    }

    /// Construct a probe with an explicit first wire id and raw encoding.
    ///
    /// The caller owns the id allocator used to choose `id`; this adapter
    /// retains the following ids only for reprobes that stay inside the same
    /// adapter instance.
    pub fn with_id_and_encoding(
        route: TransferRouteEvidence,
        id: u32,
        encoding: GraphicsEncoding,
    ) -> Result<Self, KittyProbeError> {
        validate_probe_encoding(encoding)?;
        let id = KittyQueryId::new(id)?;
        let allocator = KittyQueryIdAllocator::new(id.get())?;
        Ok(Self {
            route,
            id,
            allocator,
            process_unique_ids: false,
            process_id_ready: false,
            generation: None,
            request: None,
            token: None,
            force_new_id: false,
            reply_policy: KittyReplyPolicy::Normal,
            encoding,
            saw_device_attributes: false,
            device_attributes: None,
            status: KittyProbeStatus::Pending,
        })
    }

    /// Construct a probe whose every newly emitted query receives a
    /// process-monotonic wire id.
    ///
    /// Physical terminal owners use this constructor because Kitty replies
    /// can outlive the Rust object that submitted them. The first id is
    /// reserved immediately; later generations and retries reserve another
    /// id from the same process-wide namespace.
    pub fn with_process_unique_id_and_encoding(
        route: TransferRouteEvidence,
        encoding: GraphicsEncoding,
    ) -> Result<Self, KittyProbeError> {
        validate_probe_encoding(encoding)?;
        let id = allocate_process_kitty_query_id()?;
        let mut probe = Self::with_id_and_encoding(route, id.get(), encoding)?;
        probe.process_unique_ids = true;
        probe.process_id_ready = true;
        Ok(probe)
    }

    /// Return the complete fixed query fixture using id 31.
    #[must_use]
    pub const fn query() -> &'static [u8] {
        KITTY_PROBE_QUERY
    }

    /// Encode a complete query using an explicit positive wire id.
    ///
    /// The output is bounded by [`MAX_KITTY_QUERY_BYTES`].
    pub fn encode_query(id: KittyQueryId) -> Vec<u8> {
        Self::encode_query_for_encoding(id, GraphicsEncoding::RawRgb)
    }

    /// Encode an exact raw RGB or raw RGBA query using normal replies.
    pub fn encode_query_for_encoding(id: KittyQueryId, encoding: GraphicsEncoding) -> Vec<u8> {
        Self::encode_query_for_encoding_with_reply_policy(id, encoding, KittyReplyPolicy::Normal)
    }

    /// Encode a complete query with an explicit bounded reply policy.
    ///
    /// The normal form remains byte-for-byte compatible with the fixed query
    /// fixture. Non-normal policies add the KGP `q` field while retaining the
    /// same matcher and bounded payload.
    #[must_use]
    pub fn encode_query_with_reply_policy(
        id: KittyQueryId,
        reply_policy: KittyReplyPolicy,
    ) -> Vec<u8> {
        Self::encode_query_for_encoding_with_reply_policy(
            id,
            GraphicsEncoding::RawRgb,
            reply_policy,
        )
    }

    /// Encode an exact raw RGB or raw RGBA query with a bounded reply policy.
    #[must_use]
    pub fn encode_query_for_encoding_with_reply_policy(
        id: KittyQueryId,
        encoding: GraphicsEncoding,
        reply_policy: KittyReplyPolicy,
    ) -> Vec<u8> {
        let (format, payload) = match encoding {
            GraphicsEncoding::RawRgb => (24, KITTY_GRAPHICS_QUERY_PAYLOAD),
            GraphicsEncoding::RawRgba => (32, KITTY_RGBA_GRAPHICS_QUERY_PAYLOAD),
            _ => return Vec::new(),
        };
        let mut query = Vec::with_capacity(DEFAULT_KITTY_QUERY_BYTES);
        query.extend_from_slice(b"\x1b_Gi=");
        query.extend_from_slice(id.get().to_string().as_bytes());
        if !matches!(reply_policy, KittyReplyPolicy::Normal) {
            query.extend_from_slice(b",q=");
            query.push(b'0' + reply_policy.quiet().wire());
        }
        query.extend_from_slice(b",s=1,v=1,a=q,t=d,f=");
        query.extend_from_slice(format.to_string().as_bytes());
        if encoding == GraphicsEncoding::RawRgba {
            query.extend_from_slice(b",o=z");
        }
        query.push(b';');
        query.extend_from_slice(payload);
        query.extend_from_slice(b"\x1b\\\x1b[c");
        debug_assert!(query.len() <= MAX_KITTY_QUERY_BYTES);
        query
    }

    /// Return the query bytes for this probe's current id.
    #[must_use]
    pub fn query_bytes(&self) -> Vec<u8> {
        Self::encode_query_for_encoding_with_reply_policy(self.id, self.encoding, self.reply_policy)
    }

    /// Return the reply verbosity used by the next query.
    #[must_use]
    pub const fn reply_policy(&self) -> KittyReplyPolicy {
        self.reply_policy
    }

    /// Return the current wire id.
    #[must_use]
    pub const fn id(&self) -> KittyQueryId {
        self.id
    }

    /// Return the exact raw encoding tested by this probe.
    #[must_use]
    pub const fn encoding(&self) -> GraphicsEncoding {
        self.encoding
    }

    /// Return the route evidence carried by this probe.
    #[must_use]
    pub const fn route(&self) -> TransferRouteEvidence {
        self.route
    }

    /// Return the currently captured coordinator generation, if started.
    #[must_use]
    pub fn generation(&self) -> Option<&ProbeGeneration> {
        self.generation.as_ref()
    }

    /// Return the current probe token, if started.
    #[must_use]
    pub const fn token(&self) -> Option<ProbeToken> {
        self.token
    }

    /// Return whether a primary device-attributes response was observed.
    #[must_use]
    pub const fn saw_device_attributes(&self) -> bool {
        self.saw_device_attributes
    }

    /// Return the first valid DA1 response observed for this query.
    #[must_use]
    pub const fn device_attributes(&self) -> Option<&KittyDeviceAttributes> {
        self.device_attributes.as_ref()
    }

    /// Return the latest high-level status.
    #[must_use]
    pub const fn status(&self) -> &KittyProbeStatus {
        &self.status
    }

    /// Prepare a fresh one-shot query for admission by the shared dispatcher.
    ///
    /// This adapter never owns the coordinator: the caller must pass the
    /// returned [`KittyProbeRequest::spec`] and bytes to the session, then
    /// associate the resulting [`ProbeStart`] with [`Self::bind`].
    ///
    /// A second request while one is pending is rejected. A generation change
    /// clears prior evidence and allocates a new wire id.
    ///
    /// # Errors
    ///
    /// Returns [`KittyProbeError::AlreadyPending`] when this one-shot query is
    /// still pending, or an id/specification error.
    pub fn start(
        &mut self,
        generation: ProbeGeneration,
    ) -> Result<KittyProbeRequest, KittyProbeError> {
        self.start_with_reply_policy(generation, KittyReplyPolicy::Normal)
    }

    /// Prepare a query with an explicit bounded reply-verbosity policy.
    ///
    /// Query mode suppresses successful acknowledgements, so the existing
    /// probe deadline settles a silent terminal without an unbounded wait.
    /// Terminal errors remain observable because query mode uses `q=1`.
    ///
    /// # Errors
    ///
    /// Returns the same errors as [`Self::start`].
    pub fn start_with_reply_policy(
        &mut self,
        generation: ProbeGeneration,
        reply_policy: KittyReplyPolicy,
    ) -> Result<KittyProbeRequest, KittyProbeError> {
        if self.request.is_some() || self.token.is_some() {
            return Err(KittyProbeError::AlreadyPending);
        }
        self.reply_policy = reply_policy;
        if self.generation.as_ref() != Some(&generation) {
            self.clear_evidence();
            if self.process_unique_ids {
                if self.process_id_ready {
                    self.process_id_ready = false;
                } else {
                    self.id = allocate_process_kitty_query_id()?;
                }
            } else {
                self.id = self.allocator.allocate()?;
            }
            self.generation = Some(generation.clone());
            self.force_new_id = false;
        } else if self.force_new_id || self.status != KittyProbeStatus::Pending {
            // The coordinator retains completed matchers for duplicate
            // detection, so a new one-shot in this generation needs a new id.
            // A dispatcher generation callback can arrive before the next
            // request; `force_new_id` keeps that boundary from reusing the
            // previous wire id.
            self.id = if self.process_unique_ids {
                allocate_process_kitty_query_id()?
            } else {
                self.allocator.allocate()?
            };
            self.force_new_id = false;
        }
        if self.process_unique_ids {
            while !retain_active_kitty_probe_id(self.id) {
                self.id = allocate_process_kitty_query_id()?;
            }
        }
        let query = self.query_bytes();
        if query.len() > MAX_KITTY_QUERY_BYTES {
            self.release_process_probe_reservation();
            return Err(KittyProbeError::QueryTooLarge { bytes: query.len() });
        }
        let matcher = match ProbeMatcher::new(InputReplyKind::Apc, format!("Gi={}", self.id.get()))
        {
            Ok(matcher) => matcher,
            Err(error) => {
                self.release_process_probe_reservation();
                return Err(error.into());
            }
        };
        let request = ProbeRequest {
            query_bytes: query.len(),
            deadline_ms: DEFAULT_KITTY_PROBE_DEADLINE_MS,
            max_retries: 0,
            image_query_bytes: match self.encoding {
                GraphicsEncoding::RawRgb => KITTY_GRAPHICS_QUERY_PAYLOAD.len(),
                GraphicsEncoding::RawRgba => KITTY_RGBA_GRAPHICS_QUERY_PAYLOAD.len(),
                _ => 0,
            },
        };
        let spec = ProbeSpec::new(KITTY_PROBE_NAME, request, matcher)?;
        let prepared = KittyProbeRequest {
            id: self.id,
            generation,
            query,
            spec,
            reply_policy,
            encoding: self.encoding,
        };
        self.request = Some(prepared.clone());
        self.saw_device_attributes = false;
        self.device_attributes = None;
        self.status = KittyProbeStatus::Pending;
        Ok(prepared)
    }

    /// Prepare a query using a more explicit verb.
    ///
    /// # Errors
    ///
    /// Returns the same error as [`Self::start`].
    pub fn prepare(
        &mut self,
        generation: ProbeGeneration,
    ) -> Result<KittyProbeRequest, KittyProbeError> {
        self.start(generation)
    }

    /// Prepare a query with an explicit reply-verbosity policy.
    ///
    /// # Errors
    ///
    /// Returns the same error as [`Self::start_with_reply_policy`].
    pub fn prepare_with_reply_policy(
        &mut self,
        generation: ProbeGeneration,
        reply_policy: KittyReplyPolicy,
    ) -> Result<KittyProbeRequest, KittyProbeError> {
        self.start_with_reply_policy(generation, reply_policy)
    }

    /// Associate a dispatcher-issued start with the prepared query.
    ///
    /// # Errors
    ///
    /// Returns [`KittyProbeError::NotPrepared`] when no request is pending, or
    /// [`KittyProbeError::InvalidStart`] when the dispatcher start does not
    /// match the exact query/specification supplied by this adapter.
    pub fn bind(&mut self, start: ProbeStart) -> Result<KittyProbeStart, KittyProbeError> {
        let Some(request) = self.request.as_ref() else {
            return Err(KittyProbeError::NotPrepared);
        };
        let ProbeStart { token, name, generation, query } = start;
        if self.token.is_some()
            || generation != request.generation
            || name != request.spec.name
            || query != request.query
        {
            return Err(KittyProbeError::InvalidStart);
        }
        self.token = Some(token);
        Ok(KittyProbeStart {
            token,
            id: request.id,
            generation: request.generation.clone(),
            query: request.query.clone(),
            encoding: request.encoding,
        })
    }

    /// Observe an active operation's raw parser record without dispatching or
    /// consuming it.
    ///
    /// Returns `true` only for a valid current-generation DA1 reply while a
    /// prepared or bound Kitty operation is active. DA1 never enables Kitty.
    #[must_use]
    pub fn observe_record(&mut self, record: &TerminalInputEvent) -> bool {
        if (self.request.is_none() && self.token.is_none()) || !self.is_current_generation(record) {
            return false;
        }
        let Ok(attributes) = parse_device_attributes(record) else { return false };
        self.saw_device_attributes = true;
        self.device_attributes.get_or_insert(attributes);
        true
    }

    /// Apply an event dispatched by the shared coordinator.
    ///
    /// This method is intentionally passive: it does not poll, drain, close,
    /// reconnect, or otherwise mutate the coordinator that produced `event`.
    pub fn apply_event<E>(&mut self, event: E)
    where
        E: AsRef<ProbeEvent>,
    {
        self.apply_one_event(event.as_ref());
    }

    /// Apply a batch of events dispatched by the shared coordinator.
    pub fn apply_events<I, E>(&mut self, events: I)
    where
        I: IntoIterator<Item = E>,
        E: AsRef<ProbeEvent>,
    {
        for event in events {
            self.apply_one_event(event.as_ref());
        }
    }

    /// Reset this adapter for a new route evidence generation.
    pub fn reset(&mut self, route: TransferRouteEvidence) {
        self.release_process_probe_reservation();
        self.route = route;
        self.generation = None;
        self.request = None;
        self.token = None;
        self.force_new_id = true;
        self.process_id_ready = false;
        self.clear_evidence();
    }

    fn clear_evidence(&mut self) {
        self.saw_device_attributes = false;
        self.device_attributes = None;
        self.status = KittyProbeStatus::Pending;
    }

    fn release_process_probe_reservation(&mut self) {
        if self.process_unique_ids {
            release_active_kitty_probe_id(self.id);
        }
    }

    fn is_current_generation(&self, record: &TerminalInputEvent) -> bool {
        let Ok(received) =
            ProbeGeneration::new(record.session_generation, record.route_generation.clone())
        else {
            return false;
        };
        self.generation.as_ref().is_none_or(|generation| generation == &received)
    }

    fn apply_one_event(&mut self, event: &ProbeEvent) {
        match event {
            ProbeEvent::Completed { token, name, generation, payload }
                if Some(*token) == self.token
                    && name == KITTY_PROBE_NAME
                    && self.generation.as_ref() == Some(generation) =>
            {
                self.release_process_probe_reservation();
                self.request = None;
                self.token = None;
                self.status = match parse_payload(self.id, payload) {
                    Ok(KittyProbeReply::Success { .. }) => {
                        KittyProbeStatus::Supported(KittyProbeCapabilities::supported_for_encoding(
                            generation.clone(),
                            self.route,
                            self.encoding,
                        ))
                    }
                    Ok(KittyProbeReply::Error { message, .. }) => KittyProbeStatus::Rejected {
                        capabilities: KittyProbeCapabilities::rejected_for_encoding(
                            generation.clone(),
                            self.route,
                            self.encoding,
                        ),
                        message,
                    },
                    Err(_) => KittyProbeStatus::Malformed(KittyProbeCapabilities::disabled(
                        generation.clone(),
                        self.route,
                    )),
                };
            }
            ProbeEvent::TimedOut { token, name, generation }
                if Some(*token) == self.token
                    && name == KITTY_PROBE_NAME
                    && self.generation.as_ref() == Some(generation) =>
            {
                self.release_process_probe_reservation();
                self.request = None;
                self.token = None;
                self.status = KittyProbeStatus::Quiet(KittyProbeCapabilities::disabled(
                    generation.clone(),
                    self.route,
                ));
            }
            ProbeEvent::Cancelled { token, name, generation }
            | ProbeEvent::Closed { token, name, generation }
                if Some(*token) == self.token
                    && name == KITTY_PROBE_NAME
                    && self.generation.as_ref() == Some(generation) =>
            {
                self.release_process_probe_reservation();
                self.request = None;
                self.token = None;
                self.status = KittyProbeStatus::Quiet(KittyProbeCapabilities::disabled(
                    generation.clone(),
                    self.route,
                ));
            }
            ProbeEvent::Rejected { token, .. } if Some(*token) == self.token => {
                self.release_process_probe_reservation();
                self.request = None;
                self.token = None;
                self.status = KittyProbeStatus::Malformed(KittyProbeCapabilities::disabled(
                    self.generation.clone().unwrap_or_default(),
                    self.route,
                ));
            }
            _ => {}
        }
    }
}

impl ProbeEventSink for KittyGraphicsProbe {
    fn probe_started(&mut self, start: &ProbeStart) {
        let _ = self.bind(start.clone());
    }

    fn probe_event(&mut self, event: &ProbeEvent) {
        self.apply_one_event(event);
    }

    fn probe_generation_changed(&mut self, generation: &ProbeGeneration) {
        if self.generation.as_ref() == Some(generation) {
            return;
        }
        self.release_process_probe_reservation();
        self.generation = Some(generation.clone());
        self.request = None;
        self.token = None;
        self.force_new_id = true;
        self.clear_evidence();
    }
}

/// Parse one input event as a strictly correlated KGP response.
///
/// Only an APC reply whose command is exactly `Gi=<id>` is accepted. A
/// printable payload other than the exact `OK` token is an explicit terminal
/// error; every other record is malformed and remains disabled.
///
/// # Errors
///
/// Returns [`KittyProbeError::MalformedReply`] when the record is not an APC
/// reply with a positive `Gi` id and bounded printable payload.
pub fn parse_kitty_reply(record: &TerminalInputEvent) -> Result<KittyProbeReply, KittyProbeError> {
    let InputEvent::Reply { kind, command, payload } = &record.event else {
        return Err(KittyProbeError::MalformedReply);
    };
    if *kind != InputReplyKind::Apc {
        return Err(KittyProbeError::MalformedReply);
    }
    let id = parse_command_id(command)?;
    parse_payload(id, payload)
}

/// Compatibility spelling for [`parse_kitty_reply`].
///
/// # Errors
///
/// Returns the same error as [`parse_kitty_reply`].
pub fn parse_kitty_graphics_reply(
    record: &TerminalInputEvent,
) -> Result<KittyProbeReply, KittyProbeError> {
    parse_kitty_reply(record)
}

/// Parse the bounded payload from an already-correlated KGP reply.
///
/// This is useful when [`crate::AsyncProbeCoordinator`] has already validated the
/// command and generation and returned only its payload in a completion event.
///
/// # Errors
///
/// Returns [`KittyProbeError::MalformedReply`] for an empty, non-printable, or
/// over-sized payload.
pub fn parse_kitty_reply_payload(
    id: KittyQueryId,
    payload: &str,
) -> Result<KittyProbeReply, KittyProbeError> {
    parse_payload(id, payload)
}

/// Parse a primary device-attributes input event.
///
/// # Errors
///
/// Returns [`KittyProbeError::MalformedDeviceAttributes`] when the record is
/// not a bounded CSI `c` reply with numeric fields.
pub fn parse_device_attributes(
    record: &TerminalInputEvent,
) -> Result<KittyDeviceAttributes, KittyProbeError> {
    let InputEvent::Reply { kind, command, payload } = &record.event else {
        return Err(KittyProbeError::MalformedDeviceAttributes);
    };
    if *kind != InputReplyKind::Csi || command != "c" || payload.is_empty() {
        return Err(KittyProbeError::MalformedDeviceAttributes);
    }
    let mut parameters = Vec::new();
    for field in payload.split(';') {
        if parameters.len() >= MAX_KITTY_DA_FIELDS || field.is_empty() {
            return Err(KittyProbeError::MalformedDeviceAttributes);
        }
        if !field.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err(KittyProbeError::MalformedDeviceAttributes);
        }
        let value = field.parse::<u32>().map_err(|_| KittyProbeError::MalformedDeviceAttributes)?;
        parameters.push(value);
    }
    Ok(KittyDeviceAttributes { parameters })
}

/// Return whether a record is a syntactically valid DA1 reply.
#[must_use]
pub fn is_device_attributes(record: &TerminalInputEvent) -> bool {
    parse_device_attributes(record).is_ok()
}

fn parse_command_id(command: &str) -> Result<KittyQueryId, KittyProbeError> {
    let value = command.strip_prefix("Gi=").ok_or(KittyProbeError::MalformedReply)?;
    if value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(KittyProbeError::MalformedReply);
    }
    let value = value.parse::<u32>().map_err(|_| KittyProbeError::InvalidId)?;
    KittyQueryId::new(value)
}

fn parse_payload(id: KittyQueryId, payload: &str) -> Result<KittyProbeReply, KittyProbeError> {
    if payload.len() > MAX_KITTY_REPLY_BYTES
        || !payload.bytes().all(|byte| (0x20..=0x7e).contains(&byte))
        || payload.is_empty()
    {
        return Err(KittyProbeError::MalformedReply);
    }
    if payload == "OK" {
        return Ok(KittyProbeReply::Success { id });
    }
    Ok(KittyProbeReply::Error { id, message: payload.to_owned() })
}

/// Errors returned by query construction and strict reply parsing.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum KittyProbeError {
    /// The wire id was zero or otherwise invalid.
    InvalidId,
    /// The finite wire-id namespace was exhausted.
    IdExhausted,
    /// The generated query exceeded the local hard bound.
    QueryTooLarge { bytes: usize },
    /// The bounded probe supports only raw RGB and raw RGBA payloads.
    UnsupportedEncoding { encoding: GraphicsEncoding },
    /// A second one-shot query was requested while the first is pending.
    AlreadyPending,
    /// No prepared request is available to bind to a dispatcher token.
    NotPrepared,
    /// The dispatcher token did not match the prepared query.
    InvalidStart,
    /// The input record was not an exact APC KGP response.
    MalformedReply,
    /// The input record was not a bounded DA1 response.
    MalformedDeviceAttributes,
    /// The shared coordinator rejected a matcher or specification.
    Coordination(ProbeCoordinationError),
}

impl fmt::Display for KittyProbeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidId => formatter.write_str("Kitty graphics id is invalid"),
            Self::IdExhausted => formatter.write_str("Kitty graphics id namespace is exhausted"),
            Self::QueryTooLarge { bytes } => {
                write!(formatter, "Kitty graphics query is too large: {bytes} bytes")
            }
            Self::UnsupportedEncoding { encoding } => {
                write!(formatter, "Kitty graphics probe encoding is unsupported: {encoding:?}")
            }
            Self::AlreadyPending => formatter.write_str("Kitty graphics probe is already pending"),
            Self::NotPrepared => formatter.write_str("Kitty graphics probe is not prepared"),
            Self::InvalidStart => formatter.write_str("Kitty graphics probe start is invalid"),
            Self::MalformedReply => formatter.write_str("Kitty graphics reply is malformed"),
            Self::MalformedDeviceAttributes => {
                formatter.write_str("primary device-attributes reply is malformed")
            }
            Self::Coordination(error) => error.fmt(formatter),
        }
    }
}

impl std::error::Error for KittyProbeError {}

impl From<ProbeCoordinationError> for KittyProbeError {
    fn from(error: ProbeCoordinationError) -> Self {
        Self::Coordination(error)
    }
}

/// Build a complete bounded KGP + DA query for a positive wire id.
pub fn kitty_probe_query(id: KittyQueryId) -> Vec<u8> {
    KittyGraphicsProbe::encode_query(id)
}

/// Build a complete bounded KGP + DA query with an explicit reply policy.
#[must_use]
pub fn kitty_probe_query_with_reply_policy(
    id: KittyQueryId,
    reply_policy: KittyReplyPolicy,
) -> Vec<u8> {
    KittyGraphicsProbe::encode_query_with_reply_policy(id, reply_policy)
}

/// Build a complete bounded KGP + DA query for one raw pixel encoding.
///
/// Unsupported encodings return an empty vector; callers that need a typed
/// error should use [`KittyGraphicsProbe::with_encoding`] first.
#[must_use]
pub fn kitty_probe_query_for_encoding(id: KittyQueryId, encoding: GraphicsEncoding) -> Vec<u8> {
    KittyGraphicsProbe::encode_query_for_encoding(id, encoding)
}

/// Build only the KGP APC query for a positive wire id.
pub fn kitty_graphics_query(id: KittyQueryId) -> Vec<u8> {
    let mut query = Vec::with_capacity(DEFAULT_KITTY_QUERY_BYTES);
    query.extend_from_slice(b"\x1b_Gi=");
    query.extend_from_slice(id.get().to_string().as_bytes());
    query.extend_from_slice(b",s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\");
    query
}

fn validate_probe_encoding(encoding: GraphicsEncoding) -> Result<(), KittyProbeError> {
    if matches!(encoding, GraphicsEncoding::RawRgb | GraphicsEncoding::RawRgba) {
        Ok(())
    } else {
        Err(KittyProbeError::UnsupportedEncoding { encoding })
    }
}
