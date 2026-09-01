//! Bounded Kitty graphics capability query and reply handling.
//!
//! The query is deliberately smaller than a graphics upload.  A successful
//! reply proves only the exact RGB/direct query sent here and static media;
//! it does not prove PNG, RGBA, compression, placement, or composition.

use core::{fmt, num::NonZeroU32};
use std::collections::BTreeSet;

use crate::{
    AsyncProbeCoordinator, CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord,
    CapabilityEvidenceSource, CompositionCapabilities, GraphicsCapabilityProfile, GraphicsEncoding,
    InputEvent, InputReplyKind, ProbeCoordinationError, ProbeEvent, ProbeGeneration, ProbeMatcher,
    ProbeRequest, ProbeSpec, ProbeStart, ProbeToken, TerminalInputEvent, TerminalRouteCapabilities,
    TransferCapabilities, TransferCapabilityObservation, TransferLimits, TransferMedia,
    TransferReplyExpectation, TransferRouteEvidence,
};

/// The image id used by the fixed Kitty probe fixture.
pub const KITTY_GRAPHICS_QUERY_ID: u32 = 31;
/// The one-pixel RGB query payload (`0x00 0x00 0x00`, base64 encoded).
pub const KITTY_GRAPHICS_QUERY_PAYLOAD: &[u8] = b"AAAA";
/// The KGP query without the independent device-attributes query.
pub const KITTY_GRAPHICS_QUERY: &[u8] = b"\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\";
/// The primary device-attributes query paired with [`KITTY_GRAPHICS_QUERY`].
pub const KITTY_DEVICE_ATTRIBUTES_QUERY: &[u8] = b"\x1b[c";
/// The complete bounded query written by [`KittyGraphicsProbe`].
pub const KITTY_PROBE_QUERY: &[u8] = b"\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\\x1b[c";
/// Compatibility spelling for the complete Kitty capability query.
pub const KITTY_QUERY: &[u8] = KITTY_PROBE_QUERY;
/// Maximum bytes emitted by one encoded Kitty capability query.
pub const MAX_KITTY_QUERY_BYTES: usize = 128;
/// Maximum printable bytes retained in one Kitty reply message.
pub const MAX_KITTY_REPLY_BYTES: usize = 256;
/// Maximum primary device-attributes fields retained by this probe.
pub const MAX_KITTY_DA_FIELDS: usize = 64;
/// Default deadline for the one-shot Kitty capability query.
pub const DEFAULT_KITTY_PROBE_DEADLINE_MS: u64 = 5_000;

/// A validated positive Kitty protocol id.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct KittyQueryId(NonZeroU32);

/// Compatibility spelling for callers that call the query id a probe id.
pub type KittyProbeId = KittyQueryId;

impl KittyQueryId {
    /// Construct a Kitty id. Kitty reserves zero, so it is rejected.
    ///
    /// # Errors
    ///
    /// Returns [`KittyProbeError::InvalidId`] when `value` is zero.
    pub const fn new(value: u32) -> Result<Self, KittyProbeError> {
        match NonZeroU32::new(value) {
            Some(value) => Ok(Self(value)),
            None => Err(KittyProbeError::InvalidId),
        }
    }

    /// Return the wire id.
    #[must_use]
    pub const fn get(self) -> u32 {
        self.0.get()
    }
}

impl Default for KittyQueryId {
    fn default() -> Self {
        // This constant is non-zero by construction.
        Self(NonZeroU32::new(KITTY_GRAPHICS_QUERY_ID).unwrap_or(NonZeroU32::MIN))
    }
}

impl PartialEq<u32> for KittyQueryId {
    fn eq(&self, other: &u32) -> bool {
        self.get() == *other
    }
}

impl PartialEq<KittyQueryId> for u32 {
    fn eq(&self, other: &KittyQueryId) -> bool {
        *self == other.get()
    }
}

/// A bounded allocator that never reuses a wire id during its lifetime.
///
/// The protocol has a finite `u32` id namespace. Exhaustion is therefore
/// explicit rather than silently aliasing a previous generation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyQueryIdAllocator {
    next: u32,
    used: BTreeSet<u32>,
}

impl Default for KittyQueryIdAllocator {
    fn default() -> Self {
        Self { next: KITTY_GRAPHICS_QUERY_ID, used: BTreeSet::new() }
    }
}

impl KittyQueryIdAllocator {
    /// Construct an empty allocator whose first id is `first`.
    ///
    /// # Errors
    ///
    /// Returns [`KittyProbeError::InvalidId`] when `first` is zero.
    pub fn new(first: u32) -> Result<Self, KittyProbeError> {
        if first == 0 {
            return Err(KittyProbeError::InvalidId);
        }
        Ok(Self { next: first, used: BTreeSet::new() })
    }

    /// Allocate one id without reusing a previous generation's id.
    ///
    /// # Errors
    ///
    /// Returns [`KittyProbeError::IdExhausted`] after the complete wire
    /// namespace has been used.
    pub fn allocate(&mut self) -> Result<KittyQueryId, KittyProbeError> {
        let start = self.next;
        loop {
            let candidate = self.next;
            self.next = self.next.checked_add(1).unwrap_or(1);
            if self.used.insert(candidate) {
                return KittyQueryId::new(candidate);
            }
            if self.next == start {
                return Err(KittyProbeError::IdExhausted);
            }
        }
    }

    /// Return the number of ids retained by this allocator.
    #[must_use]
    pub fn allocated(&self) -> usize {
        self.used.len()
    }
}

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
    /// Return whether the DA1 response advertises the conventional sixel bit.
    #[must_use]
    pub fn advertises_sixel(&self) -> bool {
        self.parameters.contains(&4)
    }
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
            generation,
        }
    }

    /// Build the exact projection proven by a successful KGP query.
    #[must_use]
    pub fn supported(generation: ProbeGeneration, route: TransferRouteEvidence) -> Self {
        Self::from_state(generation, route, CapabilityEvidence::Supported)
    }

    /// Build a negative projection for an explicit KGP error response.
    #[must_use]
    pub fn rejected(generation: ProbeGeneration, route: TransferRouteEvidence) -> Self {
        Self::from_state(generation, route, CapabilityEvidence::Unsupported)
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

    /// Return whether the exact direct transfer was proven.
    #[must_use]
    pub const fn supports_direct_transfer(&self) -> bool {
        self.transfer.supports(TransferMedia::Direct)
    }

    fn from_state(
        generation: ProbeGeneration,
        route: TransferRouteEvidence,
        state: CapabilityEvidence,
    ) -> Self {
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
        let _ = encoding.merge_encoding(GraphicsEncoding::RawRgb, record);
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
        let mut route_capabilities = TerminalRouteCapabilities::unavailable_for(session_generation);
        if route.route.is_supported()
            && route.evidence.is_current(session_generation)
            && route.evidence.enables()
        {
            route_capabilities.graphics.images = record;
        }
        Self { encoding, transfer, composition, route: route_capabilities, generation }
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

/// Stateful adapter over [`AsyncProbeCoordinator`] for one KGP query.
#[derive(Clone, Debug)]
pub struct KittyGraphicsProbe {
    route: TransferRouteEvidence,
    id: KittyQueryId,
    allocator: KittyQueryIdAllocator,
    generation: Option<ProbeGeneration>,
    token: Option<ProbeToken>,
    started: bool,
    saw_device_attributes: bool,
    device_attributes: Option<KittyDeviceAttributes>,
    status: KittyProbeStatus,
}

/// Compatibility spelling for the stateful KGP adapter.
pub type KittyProbe = KittyGraphicsProbe;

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
        Self {
            route,
            id: KittyQueryId::default(),
            allocator: KittyQueryIdAllocator::default(),
            generation: None,
            token: None,
            started: false,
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
        let id = KittyQueryId::new(id)?;
        let mut allocator = KittyQueryIdAllocator::new(id.get())?;
        let allocated = allocator.allocate()?;
        debug_assert_eq!(allocated, id);
        Ok(Self {
            route,
            id,
            allocator,
            generation: None,
            token: None,
            started: false,
            saw_device_attributes: false,
            device_attributes: None,
            status: KittyProbeStatus::Pending,
        })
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
        let mut query = Vec::with_capacity(DEFAULT_KITTY_QUERY_BYTES);
        query.extend_from_slice(b"\x1b_Gi=");
        query.extend_from_slice(id.get().to_string().as_bytes());
        query.extend_from_slice(b",s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\\x1b[c");
        debug_assert!(query.len() <= MAX_KITTY_QUERY_BYTES);
        query
    }

    /// Return the query bytes for this probe's current id.
    #[must_use]
    pub fn query_bytes(&self) -> Vec<u8> {
        Self::encode_query(self.id)
    }

    /// Return the current wire id.
    #[must_use]
    pub const fn id(&self) -> KittyQueryId {
        self.id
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

    /// Start a fresh correlated query.
    ///
    /// A new id is selected after a generation change so a delayed response
    /// can never alias a newly-started generation on the wire.
    ///
    /// # Errors
    ///
    /// Returns a coordinator or bounded-query error.
    pub fn start(
        &mut self,
        coordinator: &mut AsyncProbeCoordinator,
        at_ms: u64,
    ) -> Result<KittyProbeStart, KittyProbeError> {
        let generation = coordinator.generation().clone();
        if self.generation.as_ref() != Some(&generation) {
            self.id = if self.started {
                self.allocator.allocate()?
            } else {
                self.allocator.used.insert(self.id.get());
                self.id
            };
            self.generation = Some(generation);
            self.started = true;
        }
        let mut query = self.query_bytes();
        if query.len() > MAX_KITTY_QUERY_BYTES {
            return Err(KittyProbeError::QueryTooLarge { bytes: query.len() });
        }
        let start = loop {
            let matcher = ProbeMatcher::new(InputReplyKind::Apc, format!("Gi={}", self.id.get()))?;
            let request = ProbeRequest {
                query_bytes: query.len(),
                deadline_ms: DEFAULT_KITTY_PROBE_DEADLINE_MS,
                max_retries: 0,
                image_query_bytes: KITTY_GRAPHICS_QUERY_PAYLOAD.len(),
            };
            let spec = ProbeSpec::new(KITTY_PROBE_NAME, request, matcher)?;
            match coordinator.start(spec, &query, at_ms) {
                Ok(start) => break start,
                Err(ProbeCoordinationError::DuplicateMatcher) => {
                    self.id = self.allocator.allocate()?;
                    query = self.query_bytes();
                }
                Err(error) => return Err(error.into()),
            }
        };
        self.token = Some(start.token);
        self.saw_device_attributes = false;
        self.status = KittyProbeStatus::Pending;
        Ok(KittyProbeStart {
            token: start.token,
            id: self.id,
            generation: start.generation,
            query: start.query,
        })
    }

    /// Consume one parsed input record and update this probe's status.
    ///
    /// Device attributes are observed for fallback diagnostics but never
    /// enable Kitty graphics. Correlation remains owned by the shared
    /// [`AsyncProbeCoordinator`].
    ///
    /// # Errors
    ///
    /// Returns the coordinator error when the record's generation or reply
    /// exceeds the coordinator's bounds.
    pub fn receive(
        &mut self,
        coordinator: &mut AsyncProbeCoordinator,
        record: TerminalInputEvent,
        at_ms: u64,
    ) -> Result<Vec<ProbeEvent>, KittyProbeError> {
        if let Ok(attributes) = parse_device_attributes(&record) {
            self.saw_device_attributes = true;
            self.device_attributes.get_or_insert(attributes);
        }
        let events = coordinator.receive(record, at_ms)?;
        self.apply_events(&events);
        Ok(events)
    }

    /// Poll the coordinator and turn an unanswered query into quiet/disabled
    /// state. No wall-clock waiting is performed here.
    ///
    /// # Errors
    ///
    /// Returns the coordinator error when the timestamp is stale or the
    /// coordinator is closed.
    pub fn poll(
        &mut self,
        coordinator: &mut AsyncProbeCoordinator,
        at_ms: u64,
    ) -> Result<Vec<ProbeEvent>, KittyProbeError> {
        let events = coordinator.poll(at_ms)?;
        self.apply_events(&events);
        Ok(events)
    }

    /// Reset this adapter for a new route evidence generation.
    pub fn reset(&mut self, route: TransferRouteEvidence) {
        self.route = route;
        self.generation = None;
        self.token = None;
        self.saw_device_attributes = false;
        self.device_attributes = None;
        self.status = KittyProbeStatus::Pending;
    }

    /// Reconnect the shared coordinator and reset this probe's route evidence.
    ///
    /// # Errors
    ///
    /// Returns the coordinator error when the timestamp or coordinator state
    /// is invalid.
    pub fn reconnect(
        &mut self,
        coordinator: &mut AsyncProbeCoordinator,
        generation: ProbeGeneration,
        route: TransferRouteEvidence,
        at_ms: u64,
    ) -> Result<Vec<ProbeEvent>, KittyProbeError> {
        let events = coordinator.reconnect(generation, at_ms)?;
        self.reset(route);
        Ok(events)
    }

    fn apply_events(&mut self, events: &[ProbeEvent]) {
        for event in events {
            match event {
                ProbeEvent::Completed { token, generation, payload, .. }
                    if Some(*token) == self.token =>
                {
                    self.status = match parse_payload(self.id, payload) {
                        Ok(KittyProbeReply::Success { .. }) => KittyProbeStatus::Supported(
                            KittyProbeCapabilities::supported(generation.clone(), self.route),
                        ),
                        Ok(KittyProbeReply::Error { message, .. }) => KittyProbeStatus::Rejected {
                            capabilities: KittyProbeCapabilities::rejected(
                                generation.clone(),
                                self.route,
                            ),
                            message,
                        },
                        Err(_) => KittyProbeStatus::Malformed(KittyProbeCapabilities::disabled(
                            generation.clone(),
                            self.route,
                        )),
                    };
                }
                ProbeEvent::TimedOut { token, generation, .. } if Some(*token) == self.token => {
                    self.status = KittyProbeStatus::Quiet(KittyProbeCapabilities::disabled(
                        generation.clone(),
                        self.route,
                    ));
                }
                ProbeEvent::Cancelled { token, .. }
                | ProbeEvent::Closed { token, .. }
                | ProbeEvent::Rejected { token, .. }
                    if Some(*token) == self.token =>
                {
                    self.status = KittyProbeStatus::Quiet(KittyProbeCapabilities::disabled(
                        self.generation.clone().unwrap_or_default(),
                        self.route,
                    ));
                }
                _ => {}
            }
        }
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
/// This is useful when [`AsyncProbeCoordinator`] has already validated the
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
    /// The input record was not an exact APC KGP response.
    MalformedReply,
    /// The input record was not a bounded DA1 response.
    MalformedDeviceAttributes,
    /// Shared coordinator correlation rejected an operation.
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

/// Build only the KGP APC query for a positive wire id.
pub fn kitty_graphics_query(id: KittyQueryId) -> Vec<u8> {
    let mut query = Vec::with_capacity(DEFAULT_KITTY_QUERY_BYTES);
    query.extend_from_slice(b"\x1b_Gi=");
    query.extend_from_slice(id.get().to_string().as_bytes());
    query.extend_from_slice(b",s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\");
    query
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{FakeTerminalAction, FakeTerminalPeer};
    use crate::{
        CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceSource, InputParser,
        ProbeLimits, TerminalIo, TransferRoute,
    };

    fn route(generation: u64) -> TransferRouteEvidence {
        TransferRouteEvidence::new(
            TransferRoute::Local,
            CapabilityEvidenceRecord::new(
                CapabilityEvidence::Supported,
                CapabilityEvidenceSource::RouteObservation,
                CapabilityConfidence::Confirmed,
                generation,
                1,
            ),
        )
    }

    fn record(generation: u64, route: &str, event: InputEvent) -> TerminalInputEvent {
        TerminalInputEvent {
            session_generation: generation,
            route_generation: route.to_owned(),
            event,
        }
    }

    fn apc(generation: u64, route: &str, id: u32, payload: &str) -> TerminalInputEvent {
        record(
            generation,
            route,
            InputEvent::Reply {
                kind: InputReplyKind::Apc,
                command: format!("Gi={id}"),
                payload: payload.to_owned(),
            },
        )
    }

    fn da(generation: u64, route: &str) -> TerminalInputEvent {
        record(
            generation,
            route,
            InputEvent::Reply {
                kind: InputReplyKind::Csi,
                command: String::from("c"),
                payload: String::from("1;2;4"),
            },
        )
    }

    #[test]
    fn query_bytes_are_exact_and_bounded() {
        let id = KittyQueryId::new(31).expect("non-zero fixture id");
        assert_eq!(KittyGraphicsProbe::query(), KITTY_PROBE_QUERY);
        assert_eq!(KittyGraphicsProbe::encode_query(id), KITTY_PROBE_QUERY);
        assert_eq!(kitty_graphics_query(id), KITTY_GRAPHICS_QUERY);
        assert!(KITTY_PROBE_QUERY.len() <= MAX_KITTY_QUERY_BYTES);
    }

    #[test]
    fn strict_reply_parser_accepts_only_correlated_apc_fields() {
        assert_eq!(
            parse_kitty_reply(&apc(0, "0", 31, "OK")),
            Ok(KittyProbeReply::Success { id: KittyQueryId::default() })
        );
        assert_eq!(
            parse_kitty_reply(&apc(0, "0", 31, "EINVAL: bad query")),
            Ok(KittyProbeReply::Error {
                id: KittyQueryId::default(),
                message: String::from("EINVAL: bad query"),
            })
        );
        assert_eq!(
            parse_kitty_reply(&record(0, "0", InputEvent::Text(String::from("Gi=31;OK")))),
            Err(KittyProbeError::MalformedReply)
        );
        assert_eq!(
            parse_kitty_reply(&apc(0, "0", 31, "OK\n")),
            Err(KittyProbeError::MalformedReply)
        );
        assert_eq!(
            parse_kitty_reply(&record(
                0,
                "0",
                InputEvent::Reply {
                    kind: InputReplyKind::Apc,
                    command: String::from("Gi=31,p=2"),
                    payload: String::from("OK"),
                },
            )),
            Err(KittyProbeError::MalformedReply)
        );
    }

    #[test]
    fn success_projects_only_rgb_direct_and_static_media() {
        let capabilities = KittyProbeCapabilities::supported(ProbeGeneration::default(), route(0));
        assert!(capabilities.supports_rgb());
        assert!(capabilities.supports_direct_transfer());
        assert!(capabilities.supports_media());
        assert!(!capabilities.encoding.supports_encoding(GraphicsEncoding::RawRgba));
        assert!(!capabilities.encoding.supports_encoding(GraphicsEncoding::Png));
        assert!(!capabilities.encoding.supports_compression(crate::GraphicsCompression::Zlib));
        assert!(!capabilities.transfer.supports(TransferMedia::Chunked));
        assert!(!capabilities.composition.supports(crate::CompositionFeature::StaticComposition));
        assert!(
            !capabilities.composition.supports(crate::CompositionFeature::InteractivePlacement)
        );
    }

    #[test]
    fn fake_peer_correlates_success_error_quiet_and_duplicate_replies() {
        let mut peer = FakeTerminalPeer::with_script([
            FakeTerminalAction::reply_for(
                KITTY_PROBE_QUERY,
                b"\x1b_Gi=31;OK\x1b\\\x1b[?1;2;4c",
                0,
                1,
            ),
            FakeTerminalAction::reply_for(
                kitty_probe_query(KittyQueryId::new(32).expect("id")),
                b"\x1b_Gi=32;EINVAL\x1b\\\x1b[?1;2c",
                0,
                0,
            ),
        ])
        .expect("script");
        let limits = ProbeLimits {
            max_outstanding_probes: 2,
            max_startup_budget_ms: 20_000,
            ..ProbeLimits::DEFAULT
        };
        let mut coordinator = AsyncProbeCoordinator::new(limits).expect("coordinator");
        let mut first = KittyGraphicsProbe::new(route(0));
        let first_start = first.start(&mut coordinator, 0).expect("first start");
        assert_eq!(first_start.id, 31);
        peer.write(&first_start.query).expect("first query");
        let first_records = peer.poll_events();
        for record in first_records {
            first.receive(&mut coordinator, record, 0).expect("first record");
        }
        assert!(matches!(first.status(), KittyProbeStatus::Supported(_)));
        assert!(first.saw_device_attributes());
        assert_eq!(coordinator.outstanding(), 0);

        let mut second = KittyGraphicsProbe::new(route(0));
        let second_start = second.start(&mut coordinator, 1).expect("second start");
        assert_eq!(second_start.id, 32);
        peer.write(&second_start.query).expect("second query");
        let second_records = peer.poll_events();
        for record in second_records {
            second.receive(&mut coordinator, record, 1).expect("second record");
        }
        assert!(matches!(second.status(), KittyProbeStatus::Rejected { .. }));
    }

    #[test]
    fn timeout_after_da_is_quiet_and_reconnect_allocates_a_new_id() {
        let limits = ProbeLimits {
            max_outstanding_probes: 2,
            max_startup_budget_ms: 20_000,
            ..ProbeLimits::DEFAULT
        };
        let mut coordinator = AsyncProbeCoordinator::new(limits).expect("coordinator");
        let mut probe = KittyGraphicsProbe::new(route(0));
        let first = probe.start(&mut coordinator, 0).expect("first");
        assert_eq!(first.id, 31);
        probe.receive(&mut coordinator, da(0, "0"), 1).expect("DA");
        probe.poll(&mut coordinator, DEFAULT_KITTY_PROBE_DEADLINE_MS + 1).expect("timeout");
        assert!(matches!(probe.status(), KittyProbeStatus::Quiet(_)));
        coordinator
            .reconnect(ProbeGeneration::new(1, "route-2").expect("generation"), 5_002)
            .expect("reconnect");
        probe.reset(route(1));
        let second = probe.start(&mut coordinator, 5_002).expect("second");
        assert_ne!(first.id, second.id);
    }

    #[test]
    fn malformed_and_late_records_do_not_upgrade_capabilities() {
        let mut coordinator = AsyncProbeCoordinator::default();
        let mut probe = KittyGraphicsProbe::new(route(0));
        let start = probe.start(&mut coordinator, 0).expect("start");
        let malformed = apc(0, "0", start.id.get(), "OK\n");
        let events = probe.receive(&mut coordinator, malformed, 1).expect("malformed");
        assert!(matches!(events.as_slice(), [ProbeEvent::Completed { .. }]));
        assert!(matches!(probe.status(), KittyProbeStatus::Malformed(_)));
        assert!(!matches!(probe.status(), KittyProbeStatus::Supported(_)));
    }

    #[test]
    fn device_attributes_parser_is_bounded() {
        assert_eq!(
            parse_device_attributes(&da(0, "0")),
            Ok(KittyDeviceAttributes { parameters: vec![1, 2, 4] })
        );
        let malformed = record(
            0,
            "0",
            InputEvent::Reply {
                kind: InputReplyKind::Csi,
                command: String::from("c"),
                payload: String::from("1;x"),
            },
        );
        assert_eq!(
            parse_device_attributes(&malformed),
            Err(KittyProbeError::MalformedDeviceAttributes)
        );
    }

    #[test]
    fn input_parser_emits_the_expected_kitty_reply_shape() {
        let mut parser = InputParser::default();
        let result = parser.feed(b"\x1b_Gi=31;OK\x1b\\", 0);
        assert!(matches!(
            result.events.as_slice(),
            [event]
                if matches!(
                    &event.event,
                    InputEvent::Reply {
                        kind: InputReplyKind::Apc,
                        command,
                        payload,
                    } if command == "Gi=31" && payload == "OK"
                )
        ));
    }

    #[test]
    fn fake_peer_query_has_no_cell_output_side_effect() {
        let mut peer = FakeTerminalPeer::default();
        peer.write(KITTY_PROBE_QUERY).expect("query write");
        assert_eq!(peer.output(), KITTY_PROBE_QUERY);
        assert_eq!(peer.output_envelopes().len(), 2);
    }
}
