//! Bounded Kitty graphics capability query and reply handling.
//!
//! The query is deliberately smaller than a graphics upload.  A successful
//! reply proves only the exact raw/direct query sent here and static media;
//! it does not prove other encodings, compression, placement, or composition.

use core::{fmt, num::NonZeroU32};
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    sync::LazyLock,
};

use crate::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CapabilityState, CompositionCapabilities, GraphicsCapabilityProfile, GraphicsEncoding,
    InputEvent, InputReplyKind, KittyReplyPolicy, KittyStaticFeature, KittyStaticProfile,
    ProbeCoordinationError, ProbeEvent, ProbeEventSink, ProbeGeneration, ProbeMatcher,
    ProbeRequest, ProbeSpec, ProbeStart, ProbeToken, TerminalInputEvent, TerminalRouteCapabilities,
    TransferCapabilities, TransferCapabilityObservation, TransferLimits, TransferMedia,
    TransferReplyExpectation, TransferRouteEvidence,
};

/// The image id used by the fixed Kitty probe fixture.
pub const KITTY_GRAPHICS_QUERY_ID: u32 = 31;
/// The image id used by the independent raw-RGBA probe fixture.
pub const KITTY_RGBA_GRAPHICS_QUERY_ID: u32 = 32;
/// The one-pixel RGB query payload (`0x00 0x00 0x00`, base64 encoded).
pub const KITTY_GRAPHICS_QUERY_PAYLOAD: &[u8] = b"AAAA";
/// The one-pixel RGBA query payload (`0x00 0x00 0x00 0x00`, base64 encoded).
pub const KITTY_RGBA_GRAPHICS_QUERY_PAYLOAD: &[u8] = b"AAAAAA==";
/// The KGP query without the independent device-attributes query.
pub const KITTY_GRAPHICS_QUERY: &[u8] = b"\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\";
/// The exact raw-RGBA KGP query without the independent device-attributes query.
pub const KITTY_RGBA_GRAPHICS_QUERY: &[u8] = b"\x1b_Gi=32,s=1,v=1,a=q,t=d,f=32;AAAAAA==\x1b\\";
/// The primary device-attributes query paired with [`KITTY_GRAPHICS_QUERY`].
pub const KITTY_DEVICE_ATTRIBUTES_QUERY: &[u8] = b"\x1b[c";
/// The complete bounded query written by [`KittyGraphicsProbe`].
pub const KITTY_PROBE_QUERY: &[u8] = b"\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\\x1b[c";
/// The complete bounded raw-RGBA query paired with the DA1 query.
pub const KITTY_RGBA_PROBE_QUERY: &[u8] = b"\x1b_Gi=32,s=1,v=1,a=q,t=d,f=32;AAAAAA==\x1b\\\x1b[c";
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

// Probe and image ids share Kitty's one wire `i=` namespace. Process-unique
// probes remain monotonic, while image ids may restart with a new terminal
// session after active probe/image reservations are released.
// Probe coordination retains at most 256 retired matchers, so ids older than
// this bounded window cannot receive a correlated late reply.
const MAX_PROCESS_KITTY_PROBE_RESERVATIONS: usize = 256;

#[derive(Debug, Default)]
struct KittyWireIdNamespace {
    next_probe_id: u32,
    probe_ids: BTreeSet<u32>,
    probe_order: VecDeque<u32>,
    active_probe_ids: BTreeMap<u32, usize>,
    image_ids: BTreeMap<u32, usize>,
    probe_ids_exhausted: bool,
}

impl KittyWireIdNamespace {
    fn new() -> Self {
        Self { next_probe_id: KITTY_GRAPHICS_QUERY_ID, ..Self::default() }
    }
}

static PROCESS_KITTY_WIRE_IDS: LazyLock<std::sync::Mutex<KittyWireIdNamespace>> =
    LazyLock::new(|| std::sync::Mutex::new(KittyWireIdNamespace::new()));

fn process_kitty_wire_ids() -> std::sync::MutexGuard<'static, KittyWireIdNamespace> {
    PROCESS_KITTY_WIRE_IDS.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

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

/// A bounded monotonic allocator for Kitty wire ids.
///
/// The protocol has a finite `u32` id namespace. Exhaustion is therefore
/// explicit rather than silently wrapping and aliasing a previous generation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyQueryIdAllocator {
    next: u32,
    allocated: usize,
    exhausted: bool,
}

impl Default for KittyQueryIdAllocator {
    fn default() -> Self {
        Self { next: KITTY_GRAPHICS_QUERY_ID, allocated: 0, exhausted: false }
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
        Ok(Self { next: first, allocated: 0, exhausted: false })
    }

    /// Allocate one id without reusing a previous generation's id.
    ///
    /// # Errors
    ///
    /// Returns [`KittyProbeError::IdExhausted`] after the complete wire
    /// namespace has been used.
    pub fn allocate(&mut self) -> Result<KittyQueryId, KittyProbeError> {
        if self.exhausted {
            return Err(KittyProbeError::IdExhausted);
        }
        let candidate = KittyQueryId::new(self.next)?;
        self.allocated = self.allocated.checked_add(1).ok_or(KittyProbeError::IdExhausted)?;
        if self.next == u32::MAX {
            self.exhausted = true;
        } else {
            self.next += 1;
        }
        Ok(candidate)
    }

    /// Return the number of ids allocated by this allocator.
    #[must_use]
    pub fn allocated(&self) -> usize {
        self.allocated
    }
}

fn allocate_process_kitty_query_id() -> Result<KittyQueryId, KittyProbeError> {
    let mut namespace = process_kitty_wire_ids();
    if namespace.probe_ids_exhausted {
        return Err(KittyProbeError::IdExhausted);
    }
    loop {
        let candidate = namespace.next_probe_id;
        if namespace.image_ids.contains_key(&candidate) {
            if candidate == u32::MAX {
                namespace.probe_ids_exhausted = true;
                return Err(KittyProbeError::IdExhausted);
            }
            namespace.next_probe_id += 1;
            continue;
        }

        let id = KittyQueryId::new(candidate)?;
        namespace.probe_ids.insert(candidate);
        if candidate == u32::MAX {
            namespace.probe_ids_exhausted = true;
        } else {
            namespace.next_probe_id += 1;
        }
        namespace.probe_order.push_back(candidate);
        if namespace.probe_order.len() > MAX_PROCESS_KITTY_PROBE_RESERVATIONS {
            if let Some(retired) = namespace.probe_order.pop_front() {
                if !namespace.active_probe_ids.contains_key(&retired) {
                    namespace.probe_ids.remove(&retired);
                }
            }
        }
        return Ok(id);
    }
}

/// Return whether a runtime image id is still available in the process-wide
/// Kitty wire namespace.
pub(crate) fn kitty_runtime_image_id_available(id: KittyQueryId) -> bool {
    let namespace = process_kitty_wire_ids();
    !namespace.probe_ids.contains(&id.get()) && !namespace.active_probe_ids.contains_key(&id.get())
}

/// Reserve a runtime image id after its local ledger checks pass.
pub(crate) fn reserve_kitty_runtime_image_id(id: KittyQueryId) -> bool {
    let mut namespace = process_kitty_wire_ids();
    if namespace.probe_ids.contains(&id.get()) {
        return false;
    }
    retain_runtime_image_id(&mut namespace, id);
    true
}

pub(crate) fn retain_kitty_runtime_image_id(id: KittyQueryId) {
    let mut namespace = process_kitty_wire_ids();
    if !namespace.probe_ids.contains(&id.get()) {
        retain_runtime_image_id(&mut namespace, id);
    }
}

fn retain_runtime_image_id(namespace: &mut KittyWireIdNamespace, id: KittyQueryId) {
    *namespace.image_ids.entry(id.get()).or_default() += 1;
}

/// Release one active runtime image reservation.
pub(crate) fn release_kitty_runtime_image_id(id: KittyQueryId) {
    let mut namespace = process_kitty_wire_ids();
    let Some(count) = namespace.image_ids.get_mut(&id.get()) else { return };
    if *count == 1 {
        namespace.image_ids.remove(&id.get());
    } else {
        *count -= 1;
    }
}

#[cfg(test)]
pub(crate) fn kitty_runtime_image_reservation_count(id: KittyQueryId) -> usize {
    process_kitty_wire_ids().image_ids.get(&id.get()).copied().unwrap_or(0)
}

fn retain_active_kitty_probe_id(id: KittyQueryId) -> bool {
    let mut namespace = process_kitty_wire_ids();
    if namespace.image_ids.contains_key(&id.get()) {
        return false;
    }
    *namespace.active_probe_ids.entry(id.get()).or_default() += 1;
    namespace.probe_ids.insert(id.get());
    true
}

fn release_active_kitty_probe_id(id: KittyQueryId) {
    let mut namespace = process_kitty_wire_ids();
    let Some(count) = namespace.active_probe_ids.get_mut(&id.get()) else { return };
    if *count == 1 {
        namespace.active_probe_ids.remove(&id.get());
        if !namespace.probe_order.contains(&id.get()) {
            namespace.probe_ids.remove(&id.get());
        }
    } else {
        *count -= 1;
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

    /// Build an explicit static-profile fixture for one route.
    ///
    /// This constructor is intended for a caller that already owns positive
    /// operation-level evidence, such as the pinned physical Kitty capture.
    /// A generic KGP query continues to use [`Self::supported`] and does not
    /// gain these optional claims.
    #[must_use]
    pub fn static_supported(generation: ProbeGeneration, route: TransferRouteEvidence) -> Self {
        let mut capabilities = Self::supported(generation.clone(), route);
        let session_generation = generation.session();
        let record = CapabilityEvidenceRecord::new(
            CapabilityState::Supported,
            CapabilityEvidenceSource::LiveBehavior,
            CapabilityConfidence::Confirmed,
            session_generation,
            1,
        );
        let _ = capabilities.encoding.merge_encoding(GraphicsEncoding::RawRgba, record);
        let observations = [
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
        ];
        capabilities.transfer = TransferCapabilities::from_observations(
            TransferRouteEvidence::new(
                capabilities.transfer.route,
                capabilities.transfer.route_evidence,
            ),
            &observations,
        );
        capabilities.static_profile = KittyStaticProfile::supported(generation);
        capabilities
    }

    /// Replace the independent static-operation profile without changing the
    /// query, transfer, or route evidence.
    #[must_use]
    pub fn with_static_profile(mut self, profile: KittyStaticProfile) -> Self {
        self.static_profile = profile;
        self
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

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::*;
    use crate::testing::{FakeTerminalAction, FakeTerminalPeer};
    use crate::{
        AsyncProbeCoordinator, CAPABILITY_IMAGES, CapabilityConfidence, CapabilityEvidence,
        CapabilityEvidenceSource, InputParser, ProbeDispatcher, ProbeEventSink, ProbeLimits,
        ProbeSubmission, TerminalIo, TransferRoute,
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

    fn dispatch(
        probe: &mut KittyGraphicsProbe,
        coordinator: &mut AsyncProbeCoordinator,
        generation: ProbeGeneration,
        at_ms: u64,
    ) -> KittyProbeStart {
        let request = probe.start(generation).expect("prepare Kitty query");
        let start =
            coordinator.start(request.spec, &request.query, at_ms).expect("admit Kitty query");
        probe.bind(start).expect("bind dispatcher token")
    }

    #[test]
    fn query_is_exact_and_request_supplies_its_matcher_spec() {
        let mut probe = KittyGraphicsProbe::new(route(0));
        let generation = ProbeGeneration::default();
        let request = probe.start(generation.clone()).expect("query request");
        assert_eq!(request.query, KITTY_PROBE_QUERY);
        assert_eq!(request.spec.name, "graphics.kitty");
        assert_eq!(request.spec.matcher.kind(), InputReplyKind::Apc);
        assert_eq!(request.spec.matcher.command(), "Gi=31");
        assert_eq!(request.spec.request.query_bytes, request.query.len());
        assert_eq!(KittyGraphicsProbe::query(), KITTY_PROBE_QUERY);
        assert_eq!(kitty_graphics_query(KittyQueryId::default()), KITTY_GRAPHICS_QUERY);
        assert!(request.query.len() <= MAX_KITTY_QUERY_BYTES);
        assert_eq!(probe.start(generation), Err(KittyProbeError::AlreadyPending));
    }

    #[test]
    fn raw_rgba_probe_preserves_rgb_bytes_and_admits_only_rgba_on_success() {
        let generation = ProbeGeneration::default();
        let mut probe = KittyGraphicsProbe::raw_rgba(route(0)).expect("raw RGBA probe");
        let request = probe.start(generation.clone()).expect("raw RGBA request");
        assert_eq!(request.encoding, GraphicsEncoding::RawRgba);
        assert_eq!(request.query, KITTY_RGBA_PROBE_QUERY);
        assert_eq!(request.spec.request.image_query_bytes, KITTY_RGBA_GRAPHICS_QUERY_PAYLOAD.len());
        assert_eq!(
            KittyGraphicsProbe::encode_query_for_encoding(
                KittyQueryId::new(42).expect("query id"),
                GraphicsEncoding::RawRgba,
            ),
            b"\x1b_Gi=42,s=1,v=1,a=q,t=d,f=32;AAAAAA==\x1b\\\x1b[c"
        );
        assert!(matches!(
            KittyGraphicsProbe::with_encoding(route(0), GraphicsEncoding::Png),
            Err(KittyProbeError::UnsupportedEncoding { encoding: GraphicsEncoding::Png })
        ));

        let mut coordinator = AsyncProbeCoordinator::default();
        let query_id = request.id;
        let start = coordinator.start(request.spec, &request.query, 0).expect("admit query");
        probe.bind(start.clone()).expect("bind query");
        let events =
            coordinator.receive(apc(0, "0", query_id.get(), "OK"), 1).expect("receive reply");
        probe.apply_events(&events);
        let capabilities = probe.status().capabilities().expect("capabilities");
        assert!(probe.status().is_supported());
        assert!(capabilities.supports_rgba());
        assert!(!capabilities.supports_rgb());
    }

    #[test]
    fn reply_policy_is_explicit_and_query_mode_stays_bounded() {
        let generation = ProbeGeneration::default();
        let mut probe = KittyGraphicsProbe::new(route(0));
        let request = probe
            .start_with_reply_policy(generation, KittyReplyPolicy::Query)
            .expect("query policy");
        assert_eq!(request.reply_policy, KittyReplyPolicy::Query);
        assert_eq!(request.query, b"\x1b_Gi=31,q=1,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\\x1b[c");
        assert_eq!(probe.reply_policy(), KittyReplyPolicy::Query);
        assert!(KittyReplyPolicy::Query.preserves_errors());
    }

    #[test]
    fn strict_parser_rejects_stripped_and_malformed_apc_replies() {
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
        let oversized = "x".repeat(MAX_KITTY_REPLY_BYTES + 1);
        assert_eq!(
            parse_kitty_reply_payload(KittyQueryId::default(), &oversized),
            Err(KittyProbeError::MalformedReply)
        );
    }

    #[test]
    fn query_id_allocator_exhausts_without_wrapping_or_retaining_history() {
        let mut allocator = KittyQueryIdAllocator::new(u32::MAX).expect("max id is valid");
        assert_eq!(allocator.allocate(), KittyQueryId::new(u32::MAX));
        assert_eq!(allocator.allocated(), 1);
        assert_eq!(allocator.allocate(), Err(KittyProbeError::IdExhausted));
        assert_eq!(allocator.allocated(), 1);
    }

    #[test]
    fn concurrent_process_probe_ids_are_unique_and_bounded() {
        let ids = Arc::new(Mutex::new(Vec::new()));
        std::thread::scope(|scope| {
            for _ in 0..32 {
                let ids = Arc::clone(&ids);
                scope.spawn(move || {
                    let probe = KittyGraphicsProbe::with_process_unique_id_and_encoding(
                        route(0),
                        GraphicsEncoding::RawRgb,
                    )
                    .expect("process probe");
                    ids.lock().expect("ids lock").push(probe.id().get());
                });
            }
        });
        let mut ids = ids.lock().expect("ids lock").clone();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), 32);
        assert!(ids.windows(2).all(|window| window[0] < window[1]));
        assert!(
            PROCESS_KITTY_WIRE_IDS.lock().expect("namespace lock").probe_order.len()
                <= MAX_PROCESS_KITTY_PROBE_RESERVATIONS
        );
    }

    #[test]
    fn success_projects_only_rgb_direct_static_media_and_no_generic_route_bit() {
        let capabilities = KittyProbeCapabilities::supported(ProbeGeneration::default(), route(0));
        assert!(capabilities.supports_rgb());
        assert!(capabilities.supports_direct_transfer());
        assert!(capabilities.supports_media());
        assert!(!capabilities.encoding.supports_encoding(GraphicsEncoding::RawRgba));
        assert!(!capabilities.encoding.supports_encoding(GraphicsEncoding::Png));
        assert!(!capabilities.encoding.supports_compression(crate::GraphicsCompression::Zlib));
        assert!(!capabilities.transfer.supports(TransferMedia::Chunked));
        assert!(!capabilities.transfer.supports(TransferMedia::File));
        assert!(!capabilities.composition.supports(crate::CompositionFeature::StaticComposition));
        assert!(
            !capabilities.composition.supports(crate::CompositionFeature::InteractivePlacement)
        );
        assert!(!capabilities.composition.supports(crate::CompositionFeature::AnimationFrames));
        assert!(!capabilities.route.supports(CAPABILITY_IMAGES));
    }

    #[test]
    fn direct_encoding_helpers_fail_closed_for_unrelated_encodings() {
        let generation = ProbeGeneration::new(7, "kitty").expect("generation");
        let route = route(7);
        let expected = KittyProbeCapabilities::disabled(generation.clone(), route);

        for encoding in [
            GraphicsEncoding::Png,
            GraphicsEncoding::Sixel,
            GraphicsEncoding::Iterm2Image,
            GraphicsEncoding::Unknown,
        ] {
            assert_eq!(
                KittyProbeCapabilities::supported_for_encoding(generation.clone(), route, encoding,),
                expected,
                "supported helper admitted {encoding:?}",
            );
            assert_eq!(
                KittyProbeCapabilities::rejected_for_encoding(generation.clone(), route, encoding,),
                expected,
                "rejected helper manufactured evidence for {encoding:?}",
            );
        }
    }

    #[test]
    fn passive_dispatch_applies_success_error_da_and_duplicate_without_draining() {
        let mut peer = FakeTerminalPeer::with_script([
            FakeTerminalAction::reply_for(
                KITTY_PROBE_QUERY,
                b"\x1b[?1;2;4c\x1b_Gi=31;OK\x1b\\",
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
        let limits = ProbeLimits { max_outstanding_probes: 2, ..ProbeLimits::DEFAULT };
        let mut coordinator = AsyncProbeCoordinator::new(limits).expect("coordinator");
        let generation = ProbeGeneration::default();
        let mut first = KittyGraphicsProbe::new(route(0));
        let first_start = dispatch(&mut first, &mut coordinator, generation.clone(), 0);
        assert_eq!(first_start.id, 31);
        peer.write(&first_start.query).expect("first query");
        for record in peer.poll_events() {
            let _ = first.observe_record(&record);
            let events = coordinator.receive(record, 0).expect("dispatch first reply");
            first.apply_events(&events);
        }
        assert!(first.status().is_supported());
        assert!(first.saw_device_attributes());
        assert!(first.device_attributes().is_some_and(KittyDeviceAttributes::advertises_sixel));
        assert_eq!(coordinator.outstanding(), 0);

        let mut second = KittyGraphicsProbe::with_id(route(0), 32).expect("second probe");
        let second_start = dispatch(&mut second, &mut coordinator, generation, 1);
        peer.write(&second_start.query).expect("second query");
        for record in peer.poll_events() {
            let _ = second.observe_record(&record);
            let events = coordinator.receive(record, 1).expect("dispatch second reply");
            second.apply_events(&events);
        }
        assert!(
            matches!(second.status(), KittyProbeStatus::Rejected { message, .. } if message == "EINVAL")
        );
        assert!(first.status().is_supported());
    }

    #[test]
    fn passive_dispatch_handles_out_of_order_timeout_late_and_reconnect() {
        let first_query = kitty_probe_query(KittyQueryId::default());
        let second_id = KittyQueryId::new(32).expect("id");
        let second_query = kitty_probe_query(second_id);
        let mut peer = FakeTerminalPeer::with_script([
            FakeTerminalAction::reply_for(first_query, b"\x1b_Gi=31;OK\x1b\\", 20, 0),
            FakeTerminalAction::reply_for(second_query, b"\x1b_Gi=32;OK\x1b\\", 5, 0),
        ])
        .expect("script");
        let limits = ProbeLimits {
            max_outstanding_probes: 2,
            max_startup_budget_ms: 20_000,
            ..ProbeLimits::DEFAULT
        };
        let mut coordinator = AsyncProbeCoordinator::new(limits).expect("coordinator");
        let generation = ProbeGeneration::default();
        let mut first = KittyGraphicsProbe::new(route(0));
        let mut second = KittyGraphicsProbe::with_id(route(0), 32).expect("second probe");
        let first_start = dispatch(&mut first, &mut coordinator, generation.clone(), 0);
        let second_start = dispatch(&mut second, &mut coordinator, generation, 0);
        peer.write(&first_start.query).expect("first query");
        peer.write(&second_start.query).expect("second query");
        peer.advance(5);
        for record in peer.poll_events() {
            let events = coordinator.receive(record, 5).expect("dispatch early reply");
            second.apply_events(&events);
            first.apply_events(&events);
        }
        assert!(second.status().is_supported());
        assert!(!first.status().is_supported());
        peer.advance(15);
        for record in peer.poll_events() {
            let events = coordinator.receive(record, 20).expect("dispatch late reply");
            first.apply_events(&events);
        }
        assert!(first.status().is_supported());

        let mut quiet = KittyGraphicsProbe::with_id(route(0), 33).expect("quiet probe");
        let quiet_start = dispatch(&mut quiet, &mut coordinator, ProbeGeneration::default(), 20);
        let timeout = coordinator.poll(DEFAULT_KITTY_PROBE_DEADLINE_MS + 21).expect("timeout");
        quiet.apply_events(&timeout);
        assert!(quiet.status().is_quiet());
        let late = coordinator
            .receive(apc(0, "0", quiet_start.id.get(), "OK"), DEFAULT_KITTY_PROBE_DEADLINE_MS + 22)
            .expect("late reply");
        quiet.apply_events(&late);
        assert!(quiet.status().is_quiet());

        let cancelled = coordinator
            .reconnect(ProbeGeneration::new(1, "route-2").expect("generation"), 10_000)
            .expect("reconnect");
        quiet.apply_events(&cancelled);
        quiet.reset(route(1));
        let current = dispatch(
            &mut quiet,
            &mut coordinator,
            ProbeGeneration::new(1, "route-2").expect("generation"),
            10_000,
        );
        assert_ne!(quiet_start.id, current.id);
        assert!(!quiet.status().is_supported());
    }

    #[test]
    fn dispatcher_generation_change_forces_a_fresh_id_and_fences_foreign_events() {
        let mut dispatcher = ProbeDispatcher::default();
        let mut probe = KittyGraphicsProbe::new(route(0));
        let initial_generation = dispatcher.generation().clone();
        let request = probe.start(initial_generation.clone()).expect("prepare initial query");
        let initial_id = request.id;
        let initial = {
            let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
            dispatcher
                .start(ProbeSubmission::new(request.spec, request.query), 0, &mut sinks)
                .expect("admit initial query")
        };

        probe.apply_event(ProbeEvent::Completed {
            token: initial.token,
            name: String::from("unrelated-probe"),
            generation: initial_generation,
            payload: String::from("OK"),
        });
        assert_eq!(probe.token(), Some(initial.token));
        assert!(matches!(probe.status(), KittyProbeStatus::Pending));

        let next_generation = ProbeGeneration::new(1, "route-2").expect("next generation");
        {
            let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
            dispatcher.reconnect(next_generation.clone(), 1, &mut sinks).expect("reconnect");
        }
        let request = probe.start(next_generation.clone()).expect("prepare next query");
        assert_ne!(request.id, KittyQueryId::default());
        let current = {
            let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
            dispatcher
                .start(ProbeSubmission::new(request.spec, request.query), 1, &mut sinks)
                .expect("admit next query")
        };
        assert_eq!(current.generation, next_generation);

        let events = {
            let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
            dispatcher
                .receive(apc(0, "0", initial_id.get(), "OK"), 2, &mut sinks)
                .expect("classify old reply")
        };
        assert!(matches!(
            events.as_slice(),
            [ProbeEvent::Late { token, .. }] if *token == initial.token
        ));
        assert_eq!(probe.token(), Some(current.token));
        assert!(matches!(probe.status(), KittyProbeStatus::Pending));
    }

    #[test]
    fn replacement_rgba_probe_uses_a_fresh_id_after_delayed_old_reply() {
        let mut ids = KittyQueryIdAllocator::default();
        let _rgb_id = ids.allocate().expect("RGB query id");
        let old_id = ids.allocate().expect("first RGBA query id");
        let replacement_id = ids.allocate().expect("replacement RGBA query id");
        assert_eq!(old_id.get(), 32);
        assert_eq!(replacement_id.get(), 33);

        let mut coordinator = AsyncProbeCoordinator::default();
        let old_generation = ProbeGeneration::default();
        let old_route = route(0);
        let mut old = KittyGraphicsProbe::with_id_and_encoding(
            old_route,
            old_id.get(),
            GraphicsEncoding::RawRgba,
        )
        .expect("old RGBA probe");
        let old_request = old.start(old_generation.clone()).expect("old request");
        let old_start =
            coordinator.start(old_request.spec, &old_request.query, 0).expect("admit old request");
        old.bind(old_start.clone()).expect("bind old request");

        let replacement_generation = ProbeGeneration::new(1, "route-1").expect("generation");
        let cancelled =
            coordinator.reconnect(replacement_generation.clone(), 2).expect("reconnect");
        old.apply_events(&cancelled);

        let mut replacement = KittyGraphicsProbe::with_id_and_encoding(
            route(1),
            replacement_id.get(),
            GraphicsEncoding::RawRgba,
        )
        .expect("replacement RGBA probe");
        let replacement_request =
            replacement.start(replacement_generation.clone()).expect("replacement request");
        let replacement_start = coordinator
            .start(replacement_request.spec, &replacement_request.query, 2)
            .expect("admit replacement request");
        replacement.bind(replacement_start).expect("bind replacement request");

        let delayed = coordinator
            .receive(apc(0, "0", old_id.get(), "OK"), 3)
            .expect("classify delayed reply");
        replacement.apply_events(&delayed);
        assert!(matches!(replacement.status(), KittyProbeStatus::Pending));

        let current = coordinator
            .receive(
                apc(
                    replacement_generation.session(),
                    replacement_generation.route(),
                    replacement_id.get(),
                    "OK",
                ),
                4,
            )
            .expect("complete replacement reply");
        replacement.apply_events(&current);
        assert!(replacement.status().is_supported());
        assert!(
            replacement
                .status()
                .capabilities()
                .is_some_and(|capabilities| { capabilities.supports_rgba() })
        );
    }

    #[test]
    fn close_reopen_process_ids_do_not_admit_delayed_old_replies() {
        let mut coordinator = AsyncProbeCoordinator::default();
        let old_generation = ProbeGeneration::new(1, "kitty-old").expect("old generation");
        let new_generation = ProbeGeneration::new(2, "kitty-new").expect("new generation");
        let mut old =
            KittyGraphicsProbe::with_id_and_encoding(route(1), 32, GraphicsEncoding::RawRgba)
                .expect("old RGBA probe");

        coordinator.reconnect(old_generation.clone(), 0).expect("open old owner");
        let old_first = dispatch(&mut old, &mut coordinator, old_generation.clone(), 0);
        assert_eq!(old_first.id.get(), 32);
        let completed =
            coordinator.receive(apc(1, "kitty-old", 32, "OK"), 1).expect("complete old probe");
        old.apply_events(&completed);

        let old_second_request = old.start(old_generation.clone()).expect("old reprobe");
        assert_eq!(old_second_request.id.get(), 33);
        let old_second = coordinator
            .start(old_second_request.spec, &old_second_request.query, 1)
            .expect("admit old reprobe");
        old.bind(old_second).expect("bind old reprobe");

        // Closing the old owner retires its active matcher before the new
        // owner starts. The process allocator must leave Gi=32 and Gi=33
        // unavailable to that replacement owner.
        let cancelled = coordinator.reconnect(new_generation.clone(), 2).expect("reconnect");
        old.apply_events(&cancelled);
        let mut current = KittyGraphicsProbe::with_process_unique_id_and_encoding(
            route(2),
            GraphicsEncoding::RawRgba,
        )
        .expect("new RGBA probe");
        while current.id().get() <= 33 {
            current = KittyGraphicsProbe::with_process_unique_id_and_encoding(
                route(2),
                GraphicsEncoding::RawRgba,
            )
            .expect("replacement RGBA probe");
        }
        let current_start = dispatch(&mut current, &mut coordinator, new_generation.clone(), 2);
        assert!(current_start.id.get() > 33);

        for old_id in [32, 33] {
            let delayed = coordinator
                .receive(apc(2, "kitty-new", old_id, "OK"), 3)
                .expect("classify delayed old reply");
            current.apply_events(&delayed);
        }
        assert!(matches!(current.status(), KittyProbeStatus::Pending));

        let accepted = coordinator
            .receive(apc(2, "kitty-new", current_start.id.get(), "OK"), 4)
            .expect("complete current probe");
        current.apply_events(&accepted);
        assert!(current.status().is_supported());
    }

    #[test]
    fn da1_requires_an_active_current_generation_operation_and_survives_stale_events() {
        let generation = ProbeGeneration::default();
        let stale_generation = ProbeGeneration::new(1, "0").expect("stale generation");
        let mut coordinator = AsyncProbeCoordinator::default();
        let mut probe = KittyGraphicsProbe::new(route(0));

        assert!(!probe.observe_record(&da(0, "0")));
        let request = probe.start(generation).expect("prepare query");
        assert!(probe.observe_record(&da(0, "0")));
        assert!(probe.saw_device_attributes());

        let start = coordinator.start(request.spec, &request.query, 0).expect("admit query");
        probe.bind(start.clone()).expect("bind query");
        assert!(!probe.observe_record(&da(1, "0")));
        assert!(probe.saw_device_attributes());

        let stale_events = coordinator
            .receive(apc(stale_generation.session(), stale_generation.route(), 31, "OK"), 1)
            .expect("classify stale reply");
        assert!(matches!(
            stale_events.as_slice(),
            [ProbeEvent::StaleGeneration { token, .. }] if *token == start.token
        ));
        probe.apply_events(&stale_events);
        assert!(probe.saw_device_attributes());
        assert_eq!(probe.token(), Some(start.token));
        assert!(matches!(probe.status(), KittyProbeStatus::Pending));

        let completed =
            coordinator.receive(apc(0, "0", 31, "OK"), 2).expect("complete current reply");
        probe.apply_events(&completed);
        assert!(probe.status().is_supported());
        assert!(!probe.observe_record(&da(0, "0")));
        assert!(probe.saw_device_attributes());
    }

    #[test]
    fn max_id_probe_reports_exhaustion_when_reprobe_needs_another_generation() {
        let mut coordinator = AsyncProbeCoordinator::default();
        let mut probe = KittyGraphicsProbe::with_id(route(0), u32::MAX).expect("max id probe");
        let request = probe.start(ProbeGeneration::default()).expect("first max-id query");
        let start = coordinator.start(request.spec, &request.query, 0).expect("admit max-id query");
        probe.bind(start).expect("bind max-id query");
        let events =
            coordinator.receive(apc(0, "0", u32::MAX, "OK"), 1).expect("complete max-id query");
        probe.apply_events(&events);
        assert!(probe.status().is_supported());
        assert_eq!(
            probe.start(ProbeGeneration::new(1, "route-2").expect("next generation")),
            Err(KittyProbeError::IdExhausted)
        );
    }

    #[test]
    fn oversized_correlated_reply_is_malformed_and_releases_the_probe() {
        let limits = ProbeLimits { max_reply_bytes: 1, ..ProbeLimits::DEFAULT };
        let mut dispatcher = ProbeDispatcher::new(limits).expect("dispatcher");
        let mut probe = KittyGraphicsProbe::new(route(0));
        let request = probe.start(dispatcher.generation().clone()).expect("prepare query");
        let token = {
            let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
            dispatcher
                .start(ProbeSubmission::new(request.spec, request.query), 0, &mut sinks)
                .expect("admit query")
                .token
        };

        let events = {
            let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
            dispatcher
                .receive(apc(0, "0", KITTY_GRAPHICS_QUERY_ID, "OK"), 1, &mut sinks)
                .expect("classify oversized reply")
        };
        assert!(matches!(
            events.as_slice(),
            [ProbeEvent::Rejected { token: rejected, .. }] if *rejected == token
        ));
        assert!(matches!(probe.status(), KittyProbeStatus::Malformed(_)));
        assert_eq!(probe.token(), None);
        assert_eq!(dispatcher.outstanding(), 0);
    }

    #[test]
    fn malformed_completed_event_stays_disabled_and_da_parser_is_bounded() {
        let mut probe = KittyGraphicsProbe::new(route(0));
        let mut coordinator = AsyncProbeCoordinator::default();
        let start = dispatch(&mut probe, &mut coordinator, ProbeGeneration::default(), 0);
        probe.apply_event(&ProbeEvent::Completed {
            token: start.token,
            name: String::from("graphics.kitty"),
            generation: ProbeGeneration::default(),
            payload: String::from("OK\n"),
        });
        assert!(matches!(probe.status(), KittyProbeStatus::Malformed(_)));
        assert!(!probe.status().is_supported());
        assert_eq!(
            parse_device_attributes(&da(0, "0")).map(|reply| reply.parameters),
            Ok(vec![1, 2, 4])
        );
        assert!(
            !probe.observe_record(&record(0, "0", InputEvent::Text(String::from("[?1;2;4c")),))
        );
    }

    #[test]
    fn input_parser_emits_correlated_apc_reply_shape() {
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
}
