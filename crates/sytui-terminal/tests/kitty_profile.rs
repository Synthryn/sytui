use sytui_protocol::ClipRect;
use sytui_terminal::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CellDimensions, CompositionCapabilities, CompositionFeature, GeometryConfidence,
    GraphicsCapabilityProfile, GraphicsCompression, GraphicsEncoding, InputCapabilities,
    InputEvent, InputParser, KittyFormat, KittyFrameBridge, KittyFrameGeometry,
    KittyFramePlacement, KittyFramePlan, KittyFrameResource, KittyGraphicsProbe,
    KittyProbeCapabilities, KittyProbeReply, KittyQueryId, KittyQueryIdAllocator,
    KittyStackingBounds, KittyStackingEntry, KittyStackingKind, KittyStaticFeature,
    KittyStaticProfile, KittyTransferFramer, KittyTransferPayload, ProbeGeneration,
    TerminalColorDepth, TerminalSize, TerminalTextGeometryCapabilities,
    TransferCapabilityObservation, TransferLimits, TransferMedia, TransferReplyExpectation,
    TransferRoute, TransferRouteEvidence, WindowPixels, lower_kitty_stacking, parse_kitty_reply,
    parse_kitty_reply_payload,
};

#[path = "kitty_profile/artifact.rs"]
mod artifact;
#[path = "kitty_profile/capture_tests.rs"]
mod capture_tests;
#[path = "kitty_profile/fixtures.rs"]
mod fixtures;
#[path = "kitty_profile/profile_tests.rs"]
mod profile_tests;
use fixtures::*;

const KITTY_VERSION: &str = "0.48.1";
const KITTY_PLATFORM: &str = "macos-arm64";
const KITTY_ROUTE: &str = "kitty-v0.48.1-macos-arm64";
const KITTY_SESSION: u64 = 1;
const KITTY_FEATURE_COUNT: usize = 14;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum KittyCertification {
    PhysicalCaptured,
    PhysicalUnavailable,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum FixtureState {
    Supported,
    Unsupported,
    Unknown,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum KittyFeature {
    Query,
    Da1,
    Formats,
    Zlib,
    Chunking,
    Ids,
    Placements,
    Crop,
    Offset,
    Alpha,
    SignedZ,
    Cleanup,
    Resize,
    Movement,
}

impl KittyFeature {
    const ALL: [Self; KITTY_FEATURE_COUNT] = [
        Self::Query,
        Self::Da1,
        Self::Formats,
        Self::Zlib,
        Self::Chunking,
        Self::Ids,
        Self::Placements,
        Self::Crop,
        Self::Offset,
        Self::Alpha,
        Self::SignedZ,
        Self::Cleanup,
        Self::Resize,
        Self::Movement,
    ];
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct CaptureBinding {
    active_pty: bool,
    capture_id: u64,
    session_generation: u64,
    version: &'static str,
    platform: &'static str,
    route: &'static str,
    columns: u16,
    rows: u16,
    cell: CellDimensions,
    window: WindowPixels,
}

impl CaptureBinding {
    fn captured() -> Self {
        Self {
            active_pty: true,
            capture_id: 1,
            session_generation: KITTY_SESSION,
            version: KITTY_VERSION,
            platform: KITTY_PLATFORM,
            route: KITTY_ROUTE,
            columns: 22,
            rows: 52,
            cell: CellDimensions::new(17, 37),
            window: WindowPixels::new(374, 1_924),
        }
    }

    fn is_valid(&self) -> bool {
        self.active_pty
            && self.capture_id != 0
            && self.session_generation == KITTY_SESSION
            && self.version == KITTY_VERSION
            && self.platform == KITTY_PLATFORM
            && self.route == KITTY_ROUTE
            && self.columns != 0
            && self.rows != 0
            && self.cell.is_valid()
            && self.window.is_valid()
            && u32::from(self.columns).checked_mul(self.cell.width) == Some(self.window.width)
            && u32::from(self.rows).checked_mul(self.cell.height) == Some(self.window.height)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct CorrelatedObservation {
    session_generation: u64,
    route: &'static str,
    state: FixtureState,
}

impl CorrelatedObservation {
    const fn supported() -> Self {
        Self {
            session_generation: KITTY_SESSION,
            route: KITTY_ROUTE,
            state: FixtureState::Supported,
        }
    }

    fn resolve(self, binding: &CaptureBinding) -> FixtureState {
        if !binding.is_valid()
            || self.session_generation != binding.session_generation
            || self.route != binding.route
        {
            FixtureState::Unknown
        } else {
            self.state
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct ReplyObservation {
    evidence: CorrelatedObservation,
    expected_id: u32,
    response_id: u32,
}

impl ReplyObservation {
    fn resolve(self, binding: &CaptureBinding) -> FixtureState {
        if self.expected_id == self.response_id {
            self.evidence.resolve(binding)
        } else {
            FixtureState::Unknown
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct FormatObservation {
    reply: ReplyObservation,
    format: KittyFormat,
}

impl FormatObservation {
    fn resolve(self, binding: &CaptureBinding, expected: KittyFormat) -> FixtureState {
        if self.format == expected { self.reply.resolve(binding) } else { FixtureState::Unknown }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct CommandObservation {
    evidence: CorrelatedObservation,
    kind: CommandKind,
    image_id: Option<u32>,
    placement_id: Option<u32>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum CommandKind {
    Transmit,
    Put,
    ScopedDelete,
    FreeImage,
}

/// Sanitized physical observations; feature states are derived below rather
/// than stored as an independently promotable capability mask.
#[derive(Clone, Debug, Eq, PartialEq)]
struct KittyCaptureArtifact {
    binding: CaptureBinding,
    query: ReplyObservation,
    da1: CorrelatedObservation,
    da1_payload: &'static str,
    formats: [FormatObservation; 2],
    zlib: ReplyObservation,
    zlib_compression: GraphicsCompression,
    chunking: ReplyObservation,
    chunk_count: usize,
    chunk_markers: bool,
    commands: Vec<CommandObservation>,
    placement: CorrelatedObservation,
    placement_ids: [u32; 2],
    crop: sytui_terminal::CropRect,
    crop_evidence: CorrelatedObservation,
    offset: (u32, u32),
    offset_evidence: CorrelatedObservation,
    alpha: [u8; 3],
    alpha_evidence: CorrelatedObservation,
    signed_z: [i32; 2],
    signed_z_evidence: CorrelatedObservation,
    resize_evidence: CorrelatedObservation,
    resize_before: WindowPixels,
    resize_after: WindowPixels,
    movement: CorrelatedObservation,
    movement_destination: sytui_protocol::ClipRect,
    cleanup: CorrelatedObservation,
    cleanup_scope: [(u32, u32); 2],
    cleanup_image: u32,
}
