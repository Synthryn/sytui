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

const KITTY_PROBE_NAME: &str = "graphics.kitty";
const DEFAULT_KITTY_QUERY_BYTES: usize = 64;

impl AsRef<ProbeEvent> for ProbeEvent {
    fn as_ref(&self) -> &ProbeEvent {
        self
    }
}

/// Passive token-tracking adapter for one KGP query.
#[derive(Debug)]
#[expect(clippy::struct_excessive_bools, reason = "the flags vary independently; an enum would add states that cannot occur")]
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
    ///
    /// # Errors
    ///
    /// Returns [`KittyProbeError`] when the input or the current state is rejected.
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
    ///
    /// # Errors
    ///
    /// Returns [`KittyProbeError`] when the input or the current state is rejected.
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
    ///
    /// # Errors
    ///
    /// Returns [`KittyProbeError`] when the input or the current state is rejected.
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
    #[must_use] pub fn encode_query(id: KittyQueryId) -> Vec<u8> {
        Self::encode_query_for_encoding(id, GraphicsEncoding::RawRgb)
    }

    /// Encode an exact raw RGB or raw RGBA query using normal replies.
    #[must_use] pub fn encode_query_for_encoding(id: KittyQueryId, encoding: GraphicsEncoding) -> Vec<u8> {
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
            GraphicsEncoding::Unknown => return Vec::new(),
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
                GraphicsEncoding::Unknown => 0,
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
        #[expect(clippy::let_underscore_must_use, reason = "a rejected or redundant update leaves the owner state unchanged by contract")]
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

