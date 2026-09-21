use core::{fmt, num::NonZeroU32};
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    sync::LazyLock,
};

use crate::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CompositionCapabilities, GraphicsCapabilityProfile, GraphicsEncoding, InputEvent,
    InputReplyKind, KittyReplyPolicy, KittyStaticFeature, KittyStaticProfile,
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
