//! Bounded recovery for Kitty terminal-side graphics state.
//!
//! Application resources stay in [`GraphicsResourceLedger`] while this
//! coordinator replaces only session-owned image and placement identities.
//! A reset therefore fences old tokens, rebuilds visible dependencies in
//! stable order, and leaves hidden resources for an explicit lazy upload.

use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
    num::NonZeroU64,
};

use crate::kitty_delete::{KittyDeleteError, KittyDeletePlan};
use crate::{
    GraphicsEncoding, GraphicsResourceError, GraphicsResourceInput, GraphicsResourceKey,
    GraphicsResourceLedger, GraphicsResourceMetadata, KittyAction, KittyCommand, KittyCommandError,
    KittyCursorMovement, KittyField, KittyFormat, KittyFramingError, KittyImageId,
    KittyPayloadError, KittyTransferFrame, KittyTransferPayload, ProbeGeneration, SessionError,
    TerminalImageResidency, TerminalImageResidencyError, TerminalImageResidencyKey,
    TerminalImageResidencyLedger, TerminalIo, TerminalPlacement, TerminalPlacementError,
    TerminalPlacementGeometry, TerminalPlacementLedger, TerminalPlacementSpec, TerminalPlatform,
    TerminalSession, TransferLimits,
};

/// Maximum accepted session resets by one recovery coordinator.
pub const MAX_KITTY_RECOVERY_RESETS: usize = 64;
/// Maximum rebuild frames admitted by one recovery coordinator.
pub const MAX_KITTY_RECOVERY_ACTIONS: usize = 131_072;
/// Default reset bound.
pub const DEFAULT_KITTY_RECOVERY_RESETS: usize = MAX_KITTY_RECOVERY_RESETS;
/// Default rebuild-frame bound.
pub const DEFAULT_KITTY_RECOVERY_ACTIONS: usize = MAX_KITTY_RECOVERY_ACTIONS;
/// Compatibility spelling for the rebuild-frame bound.
pub const MAX_KITTY_RECOVERY_FRAMES: usize = MAX_KITTY_RECOVERY_ACTIONS;

/// The bound that rejected recovery configuration.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyRecoveryLimit {
    /// Maximum accepted reset count.
    Resets,
    /// Maximum queued rebuild actions.
    Actions,
}

/// Limits applied before recovery work is admitted.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct KittyRecoveryLimits {
    /// Maximum successful resets.
    pub max_resets: usize,
    /// Maximum transfer/placement frames in one rebuild.
    pub max_actions: usize,
    /// Bounds used to frame one image transfer.
    pub transfer: TransferLimits,
}

impl KittyRecoveryLimits {
    /// Construct limits with default action and transfer bounds.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::InvalidLimit`] when `max_resets` is zero
    /// or exceeds the hard reset bound.
    pub const fn new(max_resets: usize) -> Result<Self, KittyRecoveryError> {
        Self::with_bounds(max_resets, DEFAULT_KITTY_RECOVERY_ACTIONS)
    }

    /// Construct limits with explicit reset and action bounds.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::InvalidLimit`] when either bound is zero
    /// or exceeds its hard bound.
    pub const fn with_bounds(
        max_resets: usize,
        max_actions: usize,
    ) -> Result<Self, KittyRecoveryError> {
        if max_resets == 0 || max_resets > MAX_KITTY_RECOVERY_RESETS {
            return Err(KittyRecoveryError::InvalidLimit { limit: KittyRecoveryLimit::Resets });
        }
        if max_actions == 0 || max_actions > MAX_KITTY_RECOVERY_ACTIONS {
            return Err(KittyRecoveryError::InvalidLimit { limit: KittyRecoveryLimit::Actions });
        }
        Ok(Self {
            max_resets,
            max_actions,
            transfer: TransferLimits::default_for(crate::TransferMedia::Chunked),
        })
    }

    /// Replace the transfer bounds after validating them.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::InvalidTransferLimits`] for invalid
    /// transfer bounds.
    pub const fn with_transfer(
        mut self,
        transfer: TransferLimits,
    ) -> Result<Self, KittyRecoveryError> {
        if !transfer.is_valid() {
            return Err(KittyRecoveryError::InvalidTransferLimits { transfer });
        }
        self.transfer = transfer;
        Ok(self)
    }

    /// Validate these bounds against the recovery and transfer caps.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::InvalidLimit`] or
    /// [`KittyRecoveryError::InvalidTransferLimits`] when a bound is invalid.
    pub const fn validate(self) -> Result<(), KittyRecoveryError> {
        if self.max_resets == 0 || self.max_resets > MAX_KITTY_RECOVERY_RESETS {
            return Err(KittyRecoveryError::InvalidLimit { limit: KittyRecoveryLimit::Resets });
        }
        if self.max_actions == 0 || self.max_actions > MAX_KITTY_RECOVERY_ACTIONS {
            return Err(KittyRecoveryError::InvalidLimit { limit: KittyRecoveryLimit::Actions });
        }
        if !self.transfer.is_valid() {
            return Err(KittyRecoveryError::InvalidTransferLimits { transfer: self.transfer });
        }
        Ok(())
    }
}

impl Default for KittyRecoveryLimits {
    fn default() -> Self {
        Self {
            max_resets: DEFAULT_KITTY_RECOVERY_RESETS,
            max_actions: DEFAULT_KITTY_RECOVERY_ACTIONS,
            transfer: TransferLimits::default_for(crate::TransferMedia::Chunked),
        }
    }
}

/// Observable recovery lifecycle state.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyRecoveryState {
    /// The current terminal identities are usable and no frame is pending.
    Ready,
    /// A backend error or partial write requires a newer session generation.
    RecoveryPending,
    /// A reset has rebuilt local identities and frames still need writing.
    Uploading,
    /// Cleanup is in progress and can be retried after a failed write.
    Closing,
    /// No further terminal work is admitted.
    Closed,
}

impl KittyRecoveryState {
    /// Compatibility spelling for the usable state.
    pub const ACTIVE: Self = Self::Ready;
    /// Compatibility spelling for a state waiting on reconnect.
    pub const DISCONNECTED: Self = Self::RecoveryPending;
    /// Compatibility spelling for a reset with pending output.
    pub const REBUILDING: Self = Self::Uploading;
    /// Compatibility spelling for a coordinator with no pending work.
    pub const IDLE: Self = Self::Ready;
    /// Compatibility spelling for a coordinator waiting on a reset.
    pub const NEEDS_RECOVERY: Self = Self::RecoveryPending;

    /// Return whether this state admits terminal writes.
    #[must_use]
    pub const fn accepts_output(self) -> bool {
        matches!(self, Self::Ready | Self::Uploading)
    }
}

/// Operations named in invalid-state recovery errors.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyRecoveryOperation {
    /// Add or reuse an image residency.
    Upload,
    /// Add a desired placement.
    Placement,
    /// Reset for a newer terminal session.
    Reset,
    /// Write one pending recovery frame.
    Write,
    /// Close and clean up terminal identities.
    Close,
}

/// Stable recovery failure categories.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyRecoveryErrorKind {
    /// A configured bound is invalid.
    InvalidLimit,
    /// Transfer bounds are invalid.
    InvalidTransferLimits,
    /// The operation is invalid for the current state.
    InvalidState,
    /// The coordinator has already closed.
    Closed,
    /// The reset bound was exhausted.
    ResetLimitExceeded,
    /// A session generation was reused or rolled back.
    SessionGenerationRollback,
    /// A generation namespace reached its end.
    GenerationExhausted,
    /// Immutable resource lookup failed.
    Resource,
    /// Terminal image residency lookup or transition failed.
    Residency,
    /// Terminal placement lookup or transition failed.
    Placement,
    /// Payload validation failed.
    Payload,
    /// Transfer framing failed.
    Framing,
    /// Kitty command validation failed.
    Command,
    /// Terminal IO rejected a frame.
    Session,
    /// A cleanup command could not be built or acknowledged.
    Cleanup,
    /// An acknowledgement arrived before its exact transfer was written.
    NotTransmitted,
    /// The requested encoding cannot be represented by Kitty.
    UnsupportedFormat,
    /// The requested Kitty format does not match the immutable resource.
    FormatMismatch,
    /// The requested application placement handle is not retained.
    MissingPlacement,
    /// A rebuild exceeded its action bound.
    ActionLimitExceeded,
    /// The terminal session/route witness does not match this coordinator.
    SessionMismatch,
}

/// Errors returned by bounded Kitty recovery operations.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum KittyRecoveryError {
    /// A recovery bound is invalid.
    InvalidLimit { limit: KittyRecoveryLimit },
    /// Transfer limits are invalid.
    InvalidTransferLimits { transfer: TransferLimits },
    /// An operation is invalid for the current recovery state.
    InvalidState { operation: KittyRecoveryOperation, state: KittyRecoveryState },
    /// The coordinator has already closed.
    Closed,
    /// The reset bound is exhausted.
    ResetLimitExceeded { resets: usize, maximum: usize },
    /// A reset generation is not newer than the current generation.
    SessionGenerationRollback { current: u64, requested: u64 },
    /// The session generation namespace cannot advance.
    GenerationExhausted,
    /// An immutable resource operation failed.
    Resource(GraphicsResourceError),
    /// An image residency operation failed.
    Residency(TerminalImageResidencyError),
    /// A placement operation failed.
    Placement(TerminalPlacementError),
    /// A payload could not be built from immutable bytes.
    Payload(KittyPayloadError),
    /// A transfer could not be framed.
    Framing(KittyFramingError),
    /// A placement command was rejected.
    Command(KittyCommandError),
    /// A terminal frame write failed.
    Session(SessionError),
    /// A cleanup plan could not be completed.
    Cleanup,
    /// An acknowledgement arrived before its exact transfer was written.
    NotTransmitted { image_id: KittyImageId, session_generation: u64 },
    /// The resource encoding is not a Kitty direct format.
    UnsupportedFormat { encoding: GraphicsEncoding },
    /// The requested Kitty format does not match the immutable resource format.
    FormatMismatch { encoding: GraphicsEncoding, requested: KittyFormat },
    /// No desired placement has this application-side handle.
    MissingPlacement { id: KittyRecoveryPlacementId },
    /// A rebuild would exceed the configured action bound.
    ActionLimitExceeded { actions: usize, maximum: usize },
    /// The bound session/route witness differs from the coordinator witness.
    SessionMismatch { expected: ProbeGeneration, actual: ProbeGeneration },
}

impl KittyRecoveryError {
    /// Return the stable failure classification.
    #[must_use]
    pub fn kind(&self) -> KittyRecoveryErrorKind {
        match self {
            Self::InvalidLimit { .. } => KittyRecoveryErrorKind::InvalidLimit,
            Self::InvalidTransferLimits { .. } => KittyRecoveryErrorKind::InvalidTransferLimits,
            Self::InvalidState { .. } => KittyRecoveryErrorKind::InvalidState,
            Self::Closed => KittyRecoveryErrorKind::Closed,
            Self::ResetLimitExceeded { .. } => KittyRecoveryErrorKind::ResetLimitExceeded,
            Self::SessionGenerationRollback { .. } => {
                KittyRecoveryErrorKind::SessionGenerationRollback
            }
            Self::GenerationExhausted => KittyRecoveryErrorKind::GenerationExhausted,
            Self::Resource(_) => KittyRecoveryErrorKind::Resource,
            Self::Residency(_) => KittyRecoveryErrorKind::Residency,
            Self::Placement(_) => KittyRecoveryErrorKind::Placement,
            Self::Payload(_) => KittyRecoveryErrorKind::Payload,
            Self::Framing(_) => KittyRecoveryErrorKind::Framing,
            Self::Command(_) => KittyRecoveryErrorKind::Command,
            Self::Session(_) => KittyRecoveryErrorKind::Session,
            Self::Cleanup => KittyRecoveryErrorKind::Cleanup,
            Self::NotTransmitted { .. } => KittyRecoveryErrorKind::NotTransmitted,
            Self::UnsupportedFormat { .. } => KittyRecoveryErrorKind::UnsupportedFormat,
            Self::FormatMismatch { .. } => KittyRecoveryErrorKind::FormatMismatch,
            Self::MissingPlacement { .. } => KittyRecoveryErrorKind::MissingPlacement,
            Self::ActionLimitExceeded { .. } => KittyRecoveryErrorKind::ActionLimitExceeded,
            Self::SessionMismatch { .. } => KittyRecoveryErrorKind::SessionMismatch,
        }
    }
}

impl fmt::Display for KittyRecoveryError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidLimit { limit } => {
                write!(formatter, "invalid Kitty recovery {limit:?} limit")
            }
            Self::InvalidTransferLimits { transfer } => write!(
                formatter,
                "invalid Kitty recovery transfer limits: chunk={}, payload={}",
                transfer.max_chunk_bytes, transfer.max_payload_bytes
            ),
            Self::InvalidState { operation, state } => {
                write!(formatter, "Kitty recovery {operation:?} is invalid in {state:?}")
            }
            Self::Closed => formatter.write_str("Kitty recovery is closed"),
            Self::ResetLimitExceeded { resets, maximum } => {
                write!(formatter, "Kitty recovery reset bound exhausted: {resets} >= {maximum}")
            }
            Self::SessionGenerationRollback { current, requested } => write!(
                formatter,
                "Kitty recovery session generation {requested} is not newer than {current}"
            ),
            Self::GenerationExhausted => {
                formatter.write_str("Kitty recovery session generation exhausted")
            }
            Self::Resource(error) => error.fmt(formatter),
            Self::Residency(error) => error.fmt(formatter),
            Self::Placement(error) => error.fmt(formatter),
            Self::Payload(error) => error.fmt(formatter),
            Self::Framing(error) => error.fmt(formatter),
            Self::Command(error) => error.fmt(formatter),
            Self::Session(error) => error.fmt(formatter),
            Self::Cleanup => formatter.write_str("Kitty recovery cleanup failed"),
            Self::NotTransmitted { image_id, session_generation } => write!(
                formatter,
                "Kitty image {image_id:?} acknowledgement arrived before transmission in session {session_generation}"
            ),
            Self::UnsupportedFormat { encoding } => {
                write!(
                    formatter,
                    "graphics encoding {encoding:?} is not supported by Kitty recovery"
                )
            }
            Self::FormatMismatch { encoding, requested } => write!(
                formatter,
                "Kitty format {requested:?} does not match resource encoding {encoding:?}"
            ),
            Self::MissingPlacement { id } => {
                write!(formatter, "Kitty recovery placement {:?} is missing", id.get())
            }
            Self::ActionLimitExceeded { actions, maximum } => {
                write!(formatter, "Kitty recovery actions {actions} exceed maximum {maximum}")
            }
            Self::SessionMismatch { expected, actual } => write!(
                formatter,
                "Kitty recovery session witness mismatch: expected {}@{}, got {}@{}",
                expected.session(),
                expected.route(),
                actual.session(),
                actual.route()
            ),
        }
    }
}

impl std::error::Error for KittyRecoveryError {}

impl From<GraphicsResourceError> for KittyRecoveryError {
    fn from(error: GraphicsResourceError) -> Self {
        Self::Resource(error)
    }
}

impl From<TerminalImageResidencyError> for KittyRecoveryError {
    fn from(error: TerminalImageResidencyError) -> Self {
        Self::Residency(error)
    }
}

impl From<TerminalPlacementError> for KittyRecoveryError {
    fn from(error: TerminalPlacementError) -> Self {
        Self::Placement(error)
    }
}

impl From<KittyPayloadError> for KittyRecoveryError {
    fn from(error: KittyPayloadError) -> Self {
        Self::Payload(error)
    }
}

impl From<KittyFramingError> for KittyRecoveryError {
    fn from(error: KittyFramingError) -> Self {
        Self::Framing(error)
    }
}

impl From<KittyCommandError> for KittyRecoveryError {
    fn from(error: KittyCommandError) -> Self {
        Self::Command(error)
    }
}

impl From<SessionError> for KittyRecoveryError {
    fn from(error: SessionError) -> Self {
        Self::Session(error)
    }
}

/// A stable application-side handle for a desired placement.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct KittyRecoveryPlacementId(NonZeroU64);

impl KittyRecoveryPlacementId {
    /// Construct a non-zero placement handle.
    #[must_use]
    pub const fn new(value: u64) -> Option<Self> {
        match NonZeroU64::new(value) {
            Some(value) => Some(Self(value)),
            None => None,
        }
    }

    /// Return the numeric application-side handle.
    #[must_use]
    pub const fn get(self) -> u64 {
        self.0.get()
    }
}

/// Placement intent retained across terminal session resets.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct KittyRecoveryPlacementSpec {
    /// Immutable application resource generation.
    pub resource: GraphicsResourceKey,
    /// Kitty representation requested for the resource.
    pub format: KittyFormat,
    /// Destination cell geometry.
    pub geometry: TerminalPlacementGeometry,
    /// Optional source crop.
    pub crop: Option<crate::CropRect>,
    /// Signed z-index.
    pub z_index: i32,
}

impl KittyRecoveryPlacementSpec {
    /// Construct a placement with no crop and neutral z-index.
    #[must_use]
    pub const fn new(
        resource: GraphicsResourceKey,
        format: KittyFormat,
        geometry: TerminalPlacementGeometry,
    ) -> Self {
        Self { resource, format, geometry, crop: None, z_index: 0 }
    }

    /// Add a source crop.
    #[must_use]
    pub const fn with_crop(mut self, crop: crate::CropRect) -> Self {
        self.crop = Some(crop);
        self
    }

    /// Add a signed z-index.
    #[must_use]
    pub const fn with_z_index(mut self, z_index: i32) -> Self {
        self.z_index = z_index;
        self
    }
}

/// A desired placement and its current session-local token.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct KittyRecoveryPlacement {
    id: KittyRecoveryPlacementId,
    placement: TerminalPlacement,
}

impl KittyRecoveryPlacement {
    /// Return the stable application-side handle.
    #[must_use]
    pub const fn id(self) -> KittyRecoveryPlacementId {
        self.id
    }

    /// Return the current terminal placement token.
    #[must_use]
    pub const fn terminal(self) -> TerminalPlacement {
        self.placement
    }

    /// Compatibility spelling for [`Self::terminal`].
    #[must_use]
    pub const fn placement(self) -> TerminalPlacement {
        self.terminal()
    }

    /// Return the terminal image residency used by this placement.
    #[must_use]
    pub const fn image(self) -> TerminalImageResidency {
        self.placement.image()
    }

    /// Return the terminal image id used by this placement.
    #[must_use]
    pub const fn image_id(self) -> KittyImageId {
        self.placement.image_id()
    }

    /// Return the session generation of the terminal placement token.
    #[must_use]
    pub const fn session_generation(self) -> u64 {
        self.placement.session_generation()
    }
}

/// Accounting snapshot for one recovery coordinator.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct KittyRecoveryStats {
    /// Current terminal session generation.
    pub session_generation: u64,
    /// Number of accepted resets.
    pub resets: usize,
    /// Number of retained application resources.
    pub resources: usize,
    /// Number of currently retained terminal residencies.
    pub residencies: usize,
    /// Number of currently retained terminal placements.
    pub placements: usize,
    /// Number of frames still waiting to be written.
    pub pending_actions: usize,
}

/// Result of closing a recovery coordinator.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyRecoveryCloseOutcome {
    /// Cleanup completed and the coordinator is closed.
    Closed,
    /// The coordinator had already been closed.
    AlreadyClosed,
}

#[derive(Clone, Debug)]
struct RecoveryAction {
    image: TerminalImageResidency,
    transfer: Option<EncodedTransfer>,
    placements: Vec<(KittyRecoveryPlacementId, Vec<u8>, KittyCommand)>,
}

#[derive(Clone, Debug)]
struct PreparedAction {
    image: TerminalImageResidency,
    transfer_chunks: usize,
    placements: Vec<(KittyRecoveryPlacementId, TerminalPlacement)>,
}

struct CleanupSelection {
    images: Vec<TerminalImageResidency>,
    placements: Vec<TerminalPlacement>,
}

#[derive(Clone, Debug)]
struct EncodedTransfer {
    bytes: Vec<u8>,
    non_final_boundaries: Vec<usize>,
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
struct TransmissionToken {
    key: TerminalImageResidencyKey,
    image_id: KittyImageId,
    session_generation: u64,
}

impl TransmissionToken {
    const fn new(image: TerminalImageResidency) -> Self {
        Self {
            key: image.key(),
            image_id: image.image_id(),
            session_generation: image.session_generation(),
        }
    }
}

#[derive(Debug)]
struct CleanupWork {
    plan: KittyDeletePlan,
    placement: Option<KittyRecoveryPlacementId>,
    resource: Option<GraphicsResourceKey>,
    replacement: Option<GraphicsResourceKey>,
    remove_intents: bool,
}

/// Coordinates bounded Kitty recovery while retaining application resources.
pub struct KittyRecovery {
    resources: GraphicsResourceLedger,
    images: TerminalImageResidencyLedger,
    placements: TerminalPlacementLedger,
    generation: ProbeGeneration,
    limits: KittyRecoveryLimits,
    state: KittyRecoveryState,
    resets: usize,
    next_placement: u64,
    intents: BTreeMap<KittyRecoveryPlacementId, KittyRecoveryPlacementSpec>,
    current: BTreeMap<KittyRecoveryPlacementId, TerminalPlacement>,
    requested_formats: BTreeMap<GraphicsResourceKey, BTreeSet<KittyFormat>>,
    transmitted: BTreeSet<TransmissionToken>,
    transmitted_placements: BTreeSet<KittyRecoveryPlacementId>,
    pending: Vec<RecoveryAction>,
    next_action: usize,
    cleanup: Vec<CleanupWork>,
    deleting_placements: BTreeSet<KittyRecoveryPlacementId>,
    retiring_resources: BTreeSet<GraphicsResourceKey>,
    pending_replacements: BTreeMap<GraphicsResourceKey, GraphicsResourceKey>,
}

/// Compatibility spelling for callers that use a coordinator name.
pub type KittyRecoveryCoordinator = KittyRecovery;
/// Compatibility spelling for terminal graphics recovery.
pub type TerminalGraphicsRecovery = KittyRecovery;
/// Compatibility spelling for a placement intent.
pub type KittyRecoveryPlacementIntent = KittyRecoveryPlacementSpec;
/// Compatibility spelling for a recovery handle.
pub type RecoveryPlacementId = KittyRecoveryPlacementId;

impl Default for KittyRecovery {
    fn default() -> Self {
        Self::new(GraphicsResourceLedger::new())
    }
}

impl KittyRecovery {
    /// Construct a coordinator with default bounded ledgers.
    #[must_use]
    pub fn new(resources: GraphicsResourceLedger) -> Self {
        Self {
            resources,
            images: TerminalImageResidencyLedger::new(),
            placements: TerminalPlacementLedger::new(),
            generation: ProbeGeneration::default(),
            limits: KittyRecoveryLimits::default(),
            state: KittyRecoveryState::Ready,
            resets: 0,
            next_placement: 1,
            intents: BTreeMap::new(),
            current: BTreeMap::new(),
            requested_formats: BTreeMap::new(),
            transmitted: BTreeSet::new(),
            transmitted_placements: BTreeSet::new(),
            pending: Vec::new(),
            next_action: 0,
            cleanup: Vec::new(),
            deleting_placements: BTreeSet::new(),
            retiring_resources: BTreeSet::new(),
            pending_replacements: BTreeMap::new(),
        }
    }

    /// Construct a coordinator with explicit recovery limits.
    ///
    /// # Errors
    ///
    /// Returns an error when `limits` or one of its transfer bounds is invalid.
    pub fn with_limits(
        resources: GraphicsResourceLedger,
        limits: KittyRecoveryLimits,
    ) -> Result<Self, KittyRecoveryError> {
        Self::with_ledger_limits(
            resources,
            crate::TerminalImageResidencyLimits::default(),
            crate::TerminalPlacementLimits::default(),
            limits,
        )
    }

    /// Construct a coordinator with explicit ledgers and recovery limits.
    ///
    /// # Errors
    ///
    /// Returns an error when a ledger or recovery bound is invalid.
    pub fn with_ledger_limits(
        resources: GraphicsResourceLedger,
        image_limits: crate::TerminalImageResidencyLimits,
        placement_limits: crate::TerminalPlacementLimits,
        limits: KittyRecoveryLimits,
    ) -> Result<Self, KittyRecoveryError> {
        limits.validate()?;
        let images = TerminalImageResidencyLedger::with_limits(image_limits)?;
        let placements = TerminalPlacementLedger::with_limits(placement_limits)?;
        Ok(Self { images, placements, limits, ..Self::new(resources) })
    }

    /// Construct a coordinator for an already known terminal session generation.
    ///
    /// # Errors
    ///
    /// Returns an error only if constructing the bounded generation witness
    /// fails; the fixed route marker is always valid.
    pub fn for_session(
        resources: GraphicsResourceLedger,
        session_generation: u64,
    ) -> Result<Self, KittyRecoveryError> {
        let mut recovery = Self::new(resources);
        recovery.images = TerminalImageResidencyLedger::for_session(session_generation);
        recovery.placements = TerminalPlacementLedger::for_session(session_generation);
        recovery.generation = ProbeGeneration::new(session_generation, "0").map_err(|_| {
            KittyRecoveryError::SessionMismatch {
                expected: ProbeGeneration::default(),
                actual: ProbeGeneration::default(),
            }
        })?;
        Ok(recovery)
    }

    /// Construct a coordinator bound to a complete session/route witness.
    #[must_use]
    pub fn for_generation(resources: GraphicsResourceLedger, generation: ProbeGeneration) -> Self {
        let mut recovery = Self::new(resources);
        recovery.images = TerminalImageResidencyLedger::for_session(generation.session());
        recovery.placements = TerminalPlacementLedger::for_session(generation.session());
        recovery.generation = generation;
        recovery
    }

    /// Return the immutable application resource ledger.
    #[must_use]
    pub const fn resources(&self) -> &GraphicsResourceLedger {
        &self.resources
    }

    /// Return the complete session/route witness bound to this coordinator.
    #[must_use]
    pub const fn generation(&self) -> &ProbeGeneration {
        &self.generation
    }

    /// Bind the coordinator to a live terminal session witness.
    ///
    /// The initial matching witness is a no-op. A strictly newer witness
    /// performs the bounded reset/rebuild; a route mismatch at the same
    /// session generation is rejected without changing any ledger.
    ///
    /// # Errors
    ///
    /// Returns an error when the session is stale, reset capacity is
    /// exhausted, or a dependency cannot be rebuilt.
    pub fn bind_session<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.ensure_not_closed()?;
        Self::ensure_live_session(session)?;
        let generation = session.probe_generation();
        if generation == &self.generation {
            self.check_session(session)?;
            return Ok(());
        }
        self.reset_for_generation_local(generation.clone())
    }

    /// Compatibility spelling for [`Self::bind_session`].
    ///
    /// # Errors
    ///
    /// Returns the errors from [`Self::bind_session`].
    pub fn bind<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.bind_session(session)
    }

    /// Insert one immutable application resource as a hidden resource.
    ///
    /// # Errors
    ///
    /// Returns the underlying resource or Kitty-format admission error before
    /// any coordinator state is changed.
    fn insert_resource_local(
        &mut self,
        input: GraphicsResourceInput<'_>,
    ) -> Result<GraphicsResourceKey, KittyRecoveryError> {
        self.ensure_mutation(KittyRecoveryOperation::Upload)?;
        kitty_format(input.format)?;
        let key = self.resources.insert(input)?;
        self.invalidate_actions();
        Ok(key)
    }

    /// Insert an immutable resource after validating a live session witness.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] before changing any
    /// ledger when `session` is not bound to this coordinator, or the errors
    /// from [`Self::insert_resource`].
    pub fn insert_resource<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
        input: GraphicsResourceInput<'_>,
    ) -> Result<GraphicsResourceKey, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.insert_resource_local(input)
    }

    /// Insert one immutable resource and mark it visible for this session.
    ///
    /// # Errors
    ///
    /// Returns the underlying resource or Kitty-format admission error before
    /// any coordinator state is changed.
    fn insert_visible_resource_local(
        &mut self,
        input: GraphicsResourceInput<'_>,
    ) -> Result<GraphicsResourceKey, KittyRecoveryError> {
        let key = self.insert_resource_local(input)?;
        if let Err(error) = self.set_visible_local(key, true) {
            let _ = self.resources.release(key);
            return Err(error);
        }
        Ok(key)
    }

    /// Insert and show a resource after validating a live session witness.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] before changing any
    /// ledger when `session` is not bound to this coordinator, or the errors
    /// from [`Self::insert_visible_resource`].
    pub fn insert_visible_resource<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
        input: GraphicsResourceInput<'_>,
    ) -> Result<GraphicsResourceKey, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.insert_visible_resource_local(input)
    }

    /// Replace a resource after validating a live session witness.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] before changing any
    /// ledger when `session` is not bound to this coordinator, or the errors
    /// from [`Self::replace_resource`].
    pub fn replace_resource<IO, PLATFORM>(
        &mut self,
        session: &mut TerminalSession<IO, PLATFORM>,
        input: GraphicsResourceInput<'_>,
    ) -> Result<GraphicsResourceKey, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.ensure_mutation(KittyRecoveryOperation::Upload)?;
        let (old, requested_formats, mut plans, predicted) = self.replacement_preflight(&input)?;
        if predicted == old {
            return Ok(old);
        }
        for plan in &mut plans {
            if let Err(error) = write_cleanup_plan_commands(&plan.plan, session) {
                if matches!(error, KittyRecoveryError::Session(SessionError::OutputFenced)) {
                    self.mark_recovery_pending();
                } else {
                    self.invalidate_actions();
                }
                return Err(error);
            }
        }
        for plan in &mut plans {
            let steps = plan.plan.len();
            for _ in 0..steps {
                plan.plan
                    .acknowledge_current(&mut self.images, &mut self.placements)
                    .map_err(map_cleanup_error)?;
            }
        }
        self.reclaim_resource_residencies(old);
        self.current.retain(|_, placement| placement.resource() != old);
        let replacement = self.resources.replace(input)?;
        self.requested_formats.remove(&old);
        if !requested_formats.is_empty() {
            self.requested_formats.insert(replacement, requested_formats);
        }
        for spec in self.intents.values_mut() {
            if spec.resource == old {
                spec.resource = replacement;
            }
        }
        self.retire_transmissions(old);
        self.rebuild_resource(replacement)?;
        self.invalidate_actions();
        Ok(replacement)
    }

    /// Release one logical resource reference and reconcile terminal state.
    ///
    /// # Errors
    ///
    /// Returns an error before releasing when the resource is stale or cleanup
    /// capacity is exhausted.
    fn release_resource_local(
        &mut self,
        resource: GraphicsResourceKey,
    ) -> Result<(), KittyRecoveryError> {
        self.ensure_mutation(KittyRecoveryOperation::Upload)?;
        self.resources.lookup(resource)?;
        if self.retiring_resources.contains(&resource) {
            return Err(KittyRecoveryError::InvalidState {
                operation: KittyRecoveryOperation::Upload,
                state: self.state,
            });
        }
        let metadata = self.resources.lookup(resource)?;
        let work = if metadata.references() == 1 {
            self.resource_cleanup(resource, None, true)?
        } else {
            Vec::new()
        };
        self.ensure_action_capacity(work.iter().map(|work| work.plan.remaining()).sum())?;
        self.resources.release(resource)?;
        if metadata.references() == 1 {
            self.mark_resource_lost(resource);
            self.retiring_resources.insert(resource);
            self.queue_cleanup(work);
            if self.cleanup.is_empty() {
                self.finish_resource_cleanup(resource, None, true)?;
            }
        }
        self.invalidate_actions();
        Ok(())
    }

    /// Release a resource after validating a live session witness.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] before changing any
    /// ledger when `session` is not bound to this coordinator, or the errors
    /// from [`Self::release_resource`].
    pub fn release_resource<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
        resource: GraphicsResourceKey,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.release_resource_local(resource)
    }

    /// Return the terminal image residency ledger.
    #[must_use]
    pub const fn residencies(&self) -> &TerminalImageResidencyLedger {
        &self.images
    }

    /// Compatibility spelling for [`Self::residencies`].
    #[must_use]
    pub const fn images(&self) -> &TerminalImageResidencyLedger {
        self.residencies()
    }

    /// Return the terminal placement ledger.
    #[must_use]
    pub const fn placement_ledger(&self) -> &TerminalPlacementLedger {
        &self.placements
    }

    /// Return the current lifecycle state.
    #[must_use]
    pub const fn state(&self) -> KittyRecoveryState {
        self.state
    }

    /// Return the current terminal session generation.
    #[must_use]
    pub const fn session_generation(&self) -> u64 {
        self.images.session_generation()
    }

    /// Return the number of accepted resets.
    #[must_use]
    pub const fn reset_count(&self) -> usize {
        self.resets
    }

    /// Return configured recovery bounds.
    #[must_use]
    pub const fn limits(&self) -> KittyRecoveryLimits {
        self.limits
    }

    /// Return bounded coordinator accounting.
    #[must_use]
    pub fn stats(&mut self) -> KittyRecoveryStats {
        KittyRecoveryStats {
            session_generation: self.session_generation(),
            resets: self.resets,
            resources: self.resources.len(),
            residencies: self.images.len(),
            placements: self.placements.len(&self.images),
            pending_actions: self.pending.len().saturating_sub(self.next_action),
        }
    }

    /// Mark one application resource visible or hidden.
    ///
    /// Visible resources are uploaded once for the current session. Hidden
    /// resources remain available in the application ledger and are uploaded
    /// only when [`Self::ensure_residency`] or a placement requests them.
    ///
    /// # Errors
    ///
    /// Returns an error when the resource is stale, its encoding is not a
    /// Kitty format, or the coordinator is waiting for reconnect/closing.
    fn set_visible_local(
        &mut self,
        resource: GraphicsResourceKey,
        visible: bool,
    ) -> Result<(), KittyRecoveryError> {
        self.ensure_mutation(KittyRecoveryOperation::Upload)?;
        let prior_visible = self.resources.lookup(resource)?.is_visible();
        let format = visible.then(|| kitty_format(resource.format())).transpose()?;
        if self.retiring_resources.contains(&resource) {
            return Err(KittyRecoveryError::InvalidState {
                operation: KittyRecoveryOperation::Upload,
                state: self.state,
            });
        }
        let placement_uses_resource = self.intents.values().any(|spec| spec.resource == resource);
        let work = if !visible && !placement_uses_resource {
            self.resource_cleanup(resource, None, false)?
        } else {
            Vec::new()
        };
        self.ensure_action_capacity(work.iter().map(|work| work.plan.remaining()).sum())?;
        self.resources.set_visible(resource, visible)?;
        if let Some(format) = format {
            if let Err(error) = self.ensure_residency_internal(resource, format, false) {
                let _ = self.resources.set_visible(resource, prior_visible);
                return Err(error);
            }
        } else if !placement_uses_resource {
            self.mark_resource_lost(resource);
            self.retire_transmissions(resource);
            self.retiring_resources.insert(resource);
            self.queue_cleanup(work);
            if self.cleanup.is_empty() {
                self.finish_resource_cleanup(resource, None, false)?;
            }
            self.invalidate_actions();
        } else {
            self.retire_transmissions(resource);
            self.invalidate_actions();
        }
        Ok(())
    }

    /// Mark one resource visible or hidden after validating a live session.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] before changing any
    /// ledger when `session` is not the coordinator's bound witness, or the
    /// errors from [`Self::set_visible`].
    pub fn set_visible<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
        resource: GraphicsResourceKey,
        visible: bool,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.set_visible_local(resource, visible)
    }

    /// Explicitly make one resource resident in the current session.
    ///
    /// # Errors
    ///
    /// Returns an error when the resource or terminal residency is stale, or
    /// the coordinator is waiting for reconnect/closing.
    fn ensure_residency_local(
        &mut self,
        resource: GraphicsResourceKey,
        format: KittyFormat,
    ) -> Result<TerminalImageResidency, KittyRecoveryError> {
        self.ensure_mutation(KittyRecoveryOperation::Upload)?;
        self.ensure_residency_internal(resource, format, true)
    }

    /// Explicitly make one resource resident after validating a live session.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] before changing any
    /// ledger when `session` is not bound to this coordinator, or the errors
    /// from [`Self::ensure_residency`].
    pub fn ensure_residency<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
        resource: GraphicsResourceKey,
        format: KittyFormat,
    ) -> Result<TerminalImageResidency, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.ensure_residency_local(resource, format)
    }

    /// Return a current residency for an application resource and format.
    ///
    /// # Errors
    ///
    /// Returns the underlying residency lookup error when no current token is
    /// retained.
    pub fn lookup_residency(
        &self,
        resource: GraphicsResourceKey,
        format: KittyFormat,
    ) -> Result<TerminalImageResidency, KittyRecoveryError> {
        self.images
            .lookup(TerminalImageResidencyKey::new(resource, format))
            .map_err(KittyRecoveryError::Residency)
    }

    /// Confirm a terminal upload using its generation-correlated token.
    ///
    /// The token must have been written successfully by this coordinator in
    /// the same live session and route. A premature acknowledgement is
    /// rejected before the residency ledger is touched.
    ///
    /// # Errors
    ///
    /// Returns an error when `session` is stale/inactive, the token was not
    /// written by this coordinator, or the residency transition is invalid.
    pub fn confirm_residency<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
        residency: TerminalImageResidency,
    ) -> Result<TerminalImageResidency, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.confirm_residency_local(residency)
    }

    fn confirm_residency_local(
        &mut self,
        residency: TerminalImageResidency,
    ) -> Result<TerminalImageResidency, KittyRecoveryError> {
        self.ensure_not_closed()?;
        if !self.transmitted.contains(&TransmissionToken::new(residency)) {
            return Err(KittyRecoveryError::NotTransmitted {
                image_id: residency.image_id(),
                session_generation: residency.session_generation(),
            });
        }
        let confirmed = self.images.confirm(residency).map_err(KittyRecoveryError::Residency)?;
        self.transmitted.insert(TransmissionToken::new(confirmed));
        self.invalidate_actions();
        Ok(confirmed)
    }

    /// Confirm an upload after validating a live session witness.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] before changing any
    /// ledger when `session` is not bound to this coordinator, or the errors
    /// from [`Self::confirm_residency`].
    pub fn confirm_residency_for_session<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
        residency: TerminalImageResidency,
    ) -> Result<TerminalImageResidency, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.confirm_residency_local(residency)
    }

    fn ensure_residency_internal(
        &mut self,
        resource: GraphicsResourceKey,
        format: KittyFormat,
        retain_request: bool,
    ) -> Result<TerminalImageResidency, KittyRecoveryError> {
        let metadata = self.resources.lookup(resource)?;
        let expected = kitty_format(metadata.format())?;
        if format != expected {
            return Err(KittyRecoveryError::FormatMismatch {
                encoding: metadata.format(),
                requested: format,
            });
        }
        let key = TerminalImageResidencyKey::new(resource, format);
        let previous = self.images.lookup(key).ok();
        let residency = self.images.upload(resource, format)?;
        if retain_request {
            self.requested_formats.entry(resource).or_default().insert(format);
        }
        if previous != Some(residency) {
            self.retire_transmissions(resource);
        }
        self.invalidate_actions();
        Ok(residency)
    }

    /// Create a placement intent that survives a terminal session reset.
    ///
    /// # Errors
    ///
    /// Returns an error when the resource, image, geometry, crop, or recovery
    /// state is invalid.
    fn create_placement_local(
        &mut self,
        spec: KittyRecoveryPlacementSpec,
    ) -> Result<KittyRecoveryPlacement, KittyRecoveryError> {
        self.ensure_mutation(KittyRecoveryOperation::Placement)?;
        let metadata = self.resources.lookup(spec.resource)?;
        let expected = kitty_format(metadata.format())?;
        if spec.format != expected {
            return Err(KittyRecoveryError::FormatMismatch {
                encoding: metadata.format(),
                requested: spec.format,
            });
        }
        validate_geometry_for_replacement(spec.geometry)?;
        validate_crop_for_replacement(metadata.dimensions(), spec.crop)?;
        let image = self.ensure_residency_internal(spec.resource, spec.format, false)?;
        let id = self.allocate_placement_id()?;
        let placement = self.placements.create(
            &self.images,
            TerminalPlacementSpec {
                image,
                geometry: spec.geometry,
                crop: spec.crop,
                z_index: spec.z_index,
            },
        )?;
        self.intents.insert(id, spec);
        self.current.insert(id, placement);
        self.transmitted_placements.remove(&id);
        self.invalidate_actions();
        Ok(KittyRecoveryPlacement { id, placement })
    }

    /// Create a placement after validating a live session witness.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] before changing any
    /// ledger when `session` is not bound to this coordinator, or the errors
    /// from [`Self::create_placement`].
    pub fn create_placement<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
        spec: KittyRecoveryPlacementSpec,
    ) -> Result<KittyRecoveryPlacement, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.create_placement_local(spec)
    }

    /// Return the current token for an application placement handle.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::MissingPlacement`] when `id` is unknown.
    pub fn lookup_placement(
        &self,
        id: KittyRecoveryPlacementId,
    ) -> Result<KittyRecoveryPlacement, KittyRecoveryError> {
        let placement =
            self.current.get(&id).copied().ok_or(KittyRecoveryError::MissingPlacement { id })?;
        Ok(KittyRecoveryPlacement { id, placement })
    }

    /// Compatibility spelling for [`Self::lookup_placement`].
    ///
    /// # Errors
    ///
    /// Returns the errors from [`Self::lookup_placement`].
    pub fn placement(
        &self,
        id: KittyRecoveryPlacementId,
    ) -> Result<KittyRecoveryPlacement, KittyRecoveryError> {
        self.lookup_placement(id)
    }

    /// Delete one desired placement and its current terminal token.
    ///
    /// # Errors
    ///
    /// Returns an error when the coordinator is closing/closed or the terminal
    /// placement token is stale.
    fn delete_placement_local(
        &mut self,
        id: KittyRecoveryPlacementId,
    ) -> Result<bool, KittyRecoveryError> {
        self.ensure_mutation(KittyRecoveryOperation::Placement)?;
        if self.deleting_placements.contains(&id) {
            return Ok(false);
        }
        let Some(placement) = self.current.get(&id).copied() else {
            return Ok(false);
        };
        let image = placement.image();
        if self.retiring_resources.contains(&image.resource()) {
            return Err(KittyRecoveryError::InvalidState {
                operation: KittyRecoveryOperation::Placement,
                state: self.state,
            });
        }
        let other_placement = self.current.iter().any(|(other_id, other)| {
            *other_id != id
                && other.image().key() == image.key()
                && other.image_id() == image.image_id()
        });
        let orphan = !other_placement && !self.image_is_desired_except(image, Some(id));
        self.ensure_action_capacity(if orphan { 2 } else { 1 })?;
        let plan = if orphan {
            KittyDeletePlan::for_image(image, [placement])
        } else {
            KittyDeletePlan::for_placement(placement)
        }
        .map_err(|_| KittyRecoveryError::Cleanup)?;
        self.cleanup.push(CleanupWork {
            plan,
            placement: Some(id),
            resource: orphan.then_some(image.resource()),
            replacement: None,
            remove_intents: false,
        });
        self.deleting_placements.insert(id);
        if orphan {
            self.retiring_resources.insert(image.resource());
            self.retire_transmissions(image.resource());
        }
        self.invalidate_actions();
        Ok(true)
    }

    /// Queue placement deletion after validating a live session witness.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] before changing any
    /// ledger when `session` is not bound to this coordinator, or the errors
    /// from [`Self::delete_placement`].
    pub fn delete_placement<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
        id: KittyRecoveryPlacementId,
    ) -> Result<bool, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.delete_placement_local(id)
    }

    /// Record a terminal-side residency loss and require a newer session.
    ///
    /// # Errors
    ///
    /// Returns an error when `residency` is stale or the coordinator is closed.
    fn mark_residency_lost_local(
        &mut self,
        residency: TerminalImageResidency,
    ) -> Result<(), KittyRecoveryError> {
        self.ensure_not_closed()?;
        self.images.mark_lost(residency)?;
        self.transmitted.remove(&TransmissionToken::new(residency));
        let key = residency.key();
        self.current.retain(|_, placement| placement.image().key() != key);
        self.transmitted_placements.retain(|id| self.current.contains_key(id));
        self.mark_recovery_pending();
        Ok(())
    }

    /// Record a residency loss after validating a live session witness.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] before changing any
    /// ledger when `session` is not bound to this coordinator, or the errors
    /// from [`Self::mark_residency_lost`].
    pub fn mark_residency_lost<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
        residency: TerminalImageResidency,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.mark_residency_lost_local(residency)
    }

    /// Record an interrupted/partial upload and require a newer session.
    ///
    /// # Errors
    ///
    /// Returns the errors from [`Self::mark_residency_lost`].
    fn mark_partial_upload_local(
        &mut self,
        residency: TerminalImageResidency,
    ) -> Result<(), KittyRecoveryError> {
        self.mark_residency_lost_local(residency)
    }

    /// Record a partial upload after validating a live session witness.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] before changing any
    /// ledger when `session` is not bound to this coordinator, or the errors
    /// from [`Self::mark_partial_upload`].
    pub fn mark_partial_upload<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
        residency: TerminalImageResidency,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.mark_partial_upload_local(residency)
    }

    /// Record a backend failure without discarding application resources.
    fn mark_backend_error_local(&mut self) {
        if !matches!(self.state, KittyRecoveryState::Closed) {
            self.mark_recovery_pending();
        }
    }

    /// Record a backend error after validating a live session witness.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] without changing
    /// coordinator state when `session` is not bound to this coordinator.
    pub fn mark_backend_error<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.mark_backend_error_local();
        Ok(())
    }

    /// Record a session error after validating its live session witness.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::SessionMismatch`] without changing
    /// coordinator state when `session` is not bound to this coordinator.
    pub fn on_session_error<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
        _error: SessionError,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.mark_backend_error_local();
        Ok(())
    }

    /// Reset terminal-owned ledgers for a complete newer session/route witness.
    ///
    /// # Errors
    ///
    /// Returns an error when the witness is not newer, the reset bound is
    /// exhausted, or a dependency cannot be rebuilt.
    fn reset_for_generation_local(
        &mut self,
        generation: ProbeGeneration,
    ) -> Result<(), KittyRecoveryError> {
        self.ensure_mutation(KittyRecoveryOperation::Reset)?;
        if generation.session() < self.session_generation() {
            return Err(KittyRecoveryError::SessionGenerationRollback {
                current: self.session_generation(),
                requested: generation.session(),
            });
        }
        if generation.session() == self.session_generation() {
            if generation != self.generation {
                return Err(KittyRecoveryError::SessionMismatch {
                    expected: self.generation.clone(),
                    actual: generation,
                });
            }
            return Err(KittyRecoveryError::SessionGenerationRollback {
                current: self.session_generation(),
                requested: generation.session(),
            });
        }
        if self.resets >= self.limits.max_resets {
            return Err(KittyRecoveryError::ResetLimitExceeded {
                resets: self.resets,
                maximum: self.limits.max_resets,
            });
        }

        let plan = self.rebuild_plan(generation.session())?;
        let (images, placements, current) = self.build_ledgers(generation.session(), &plan)?;
        self.images = images;
        self.placements = placements;
        self.current = current;
        self.generation = generation;
        for id in std::mem::take(&mut self.deleting_placements) {
            self.intents.remove(&id);
            self.current.remove(&id);
            self.transmitted_placements.remove(&id);
        }
        for resource in std::mem::take(&mut self.retiring_resources) {
            self.intents.retain(|_, spec| spec.resource != resource);
            self.current.retain(|_, placement| placement.resource() != resource);
            self.requested_formats.remove(&resource);
            self.retire_transmissions(resource);
        }
        self.pending_replacements.clear();
        self.cleanup.clear();
        self.transmitted.clear();
        self.transmitted_placements.clear();
        self.pending.clear();
        self.next_action = 0;
        self.resets = self.resets.saturating_add(1);
        self.state = KittyRecoveryState::Uploading;
        Ok(())
    }

    #[cfg(test)]
    fn reset_for_test(&mut self) -> Result<(), KittyRecoveryError> {
        let session_generation = self
            .session_generation()
            .checked_add(1)
            .ok_or(KittyRecoveryError::GenerationExhausted)?;
        let generation = ProbeGeneration::new(session_generation, self.generation.route())
            .unwrap_or_else(|_| panic!("generation"));
        self.reset_for_generation_local(generation)
    }

    /// Reconnect from a live terminal session's current witness.
    ///
    /// # Errors
    ///
    /// Returns the errors from [`Self::reset_for_generation`].
    pub fn reconnect_session<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        Self::ensure_live_session(session)?;
        let generation = session.probe_generation().clone();
        // Replaying a successful reconnect is harmless. A pending recovery
        // still requires a newer endpoint, so do not let a repeated call
        // make the same uncertain terminal state look healthy.
        if generation == self.generation
            && matches!(self.state, KittyRecoveryState::Ready | KittyRecoveryState::Uploading)
        {
            return Ok(());
        }
        self.reset_for_generation_local(generation)
    }

    /// Reset from a live terminal session's current witness.
    ///
    /// # Errors
    ///
    /// Returns the errors from [`Self::reset_for_generation`].
    pub fn reset_for_session<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        Self::ensure_live_session(session)?;
        self.reset_for_generation_local(session.probe_generation().clone())
    }

    /// Reset from the current live terminal session generation.
    ///
    /// # Errors
    ///
    /// Returns the errors from [`Self::reset_for_session`].
    pub fn reset<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.reset_for_session(session)
    }

    /// Reconnect and rebuild from the current live terminal session generation.
    ///
    /// # Errors
    ///
    /// Returns the errors from [`Self::reconnect_session`].
    pub fn reconnect<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.reconnect_session(session)
    }

    /// Recover from the current live terminal session generation.
    ///
    /// # Errors
    ///
    /// Returns the errors from [`Self::reset`].
    pub fn recover<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.reset_for_session(session)
    }

    /// Reconnect using the current live terminal session generation.
    ///
    /// # Errors
    ///
    /// Returns the errors from [`Self::reconnect`].
    pub fn on_reconnect<IO, PLATFORM>(
        &mut self,
        session: &TerminalSession<IO, PLATFORM>,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.reconnect_session(session)
    }

    /// Write one complete pending transfer/placement frame.
    ///
    /// # Errors
    ///
    /// Returns an error when the session rejects output, a pending payload is
    /// invalid, or recovery is waiting for reconnect/closing.
    pub fn write_next<IO, PLATFORM>(
        &mut self,
        session: &mut TerminalSession<IO, PLATFORM>,
    ) -> Result<bool, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.check_session(session)?;
        self.ensure_mutation(KittyRecoveryOperation::Write)?;
        if self.state == KittyRecoveryState::Ready {
            if let Err(error) = self.admit_visible_resources() {
                self.mark_recovery_pending();
                return Err(error);
            }
        }
        if self.state == KittyRecoveryState::Ready {
            return Ok(false);
        }
        if let Some(written) = self.write_cleanup_next(session)? {
            return Ok(written);
        }
        if let Err(error) = self.prepare_actions() {
            self.mark_recovery_pending();
            return Err(error);
        }
        let Some(action) = self.pending.get(self.next_action) else {
            self.state = KittyRecoveryState::Ready;
            return Ok(false);
        };
        let image = action.image;
        if let Err(error) = write_action(session, action) {
            self.transmitted.remove(&TransmissionToken::new(image));
            let _ = self.images.mark_lost(image);
            self.mark_recovery_pending();
            return Err(error);
        }
        self.transmitted.insert(TransmissionToken::new(action.image));
        for (id, _, _) in &action.placements {
            self.transmitted_placements.insert(*id);
        }
        self.next_action += 1;
        if self.next_action == self.pending.len() {
            self.pending.clear();
            self.next_action = 0;
            self.state = KittyRecoveryState::Ready;
        }
        Ok(true)
    }

    /// Write all pending recovery frames.
    ///
    /// # Errors
    ///
    /// Returns the first frame or session error encountered.
    pub fn write_pending<IO, PLATFORM>(
        &mut self,
        session: &mut TerminalSession<IO, PLATFORM>,
    ) -> Result<usize, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        let mut written = 0;
        while self.write_next(session)? {
            written += 1;
        }
        Ok(written)
    }

    /// Close without terminal writes, fencing all terminal tokens.
    pub fn abandon_local(&mut self) -> KittyRecoveryCloseOutcome {
        if self.state == KittyRecoveryState::Closed {
            return KittyRecoveryCloseOutcome::AlreadyClosed;
        }
        self.finalize_close();
        KittyRecoveryCloseOutcome::Closed
    }

    /// Delete current terminal placements/images before closing.
    ///
    /// # Errors
    ///
    /// Returns [`KittyRecoveryError::Cleanup`] when a cleanup plan or terminal
    /// write fails. The closing state remains retryable.
    pub fn close_with_session<IO, PLATFORM>(
        &mut self,
        session: &mut TerminalSession<IO, PLATFORM>,
    ) -> Result<KittyRecoveryCloseOutcome, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        if self.state == KittyRecoveryState::Closed {
            return Ok(KittyRecoveryCloseOutcome::AlreadyClosed);
        }
        self.check_session(session)?;
        self.ensure_not_closed()?;
        while self.write_cleanup_next(session)?.is_some() {}
        let images = self.images.residencies().collect::<Vec<_>>();
        let placements = self.placements.placements(&self.images).collect::<Vec<_>>();
        let actions = cleanup_steps(&images, &placements)?;
        self.ensure_action_capacity(actions)?;
        let mut plans = Vec::new();
        for image in images {
            plans.push(
                KittyDeletePlan::for_image(image, placements.iter().copied())
                    .map_err(|_| KittyRecoveryError::Cleanup)?,
            );
        }
        self.state = KittyRecoveryState::Closing;
        for mut plan in plans {
            plan.write_pending(session, &mut self.images, &mut self.placements)
                .map_err(map_cleanup_error)?;
        }
        self.finalize_close();
        Ok(KittyRecoveryCloseOutcome::Closed)
    }

    /// Close after validating the live terminal session witness.
    ///
    /// # Errors
    ///
    /// Returns the errors from [`Self::close_with_session`].
    pub fn close<IO, PLATFORM>(
        &mut self,
        session: &mut TerminalSession<IO, PLATFORM>,
    ) -> Result<KittyRecoveryCloseOutcome, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.close_with_session(session)
    }

    /// Compatibility spelling for [`Self::close_with_session`].
    ///
    /// # Errors
    ///
    /// Returns the errors from [`Self::close_with_session`].
    pub fn shutdown<IO, PLATFORM>(
        &mut self,
        session: &mut TerminalSession<IO, PLATFORM>,
    ) -> Result<KittyRecoveryCloseOutcome, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        self.close_with_session(session)
    }

    fn resource_key(
        &self,
        id: crate::GraphicsResourceId,
    ) -> Result<GraphicsResourceKey, KittyRecoveryError> {
        self.resources
            .resources()
            .find(|resource| resource.id() == id)
            .map(GraphicsResourceMetadata::key)
            .ok_or(KittyRecoveryError::Resource(GraphicsResourceError::Missing { id }))
    }

    fn replacement_preflight(
        &mut self,
        input: &GraphicsResourceInput<'_>,
    ) -> Result<
        (GraphicsResourceKey, BTreeSet<KittyFormat>, Vec<CleanupWork>, GraphicsResourceKey),
        KittyRecoveryError,
    > {
        let predicted = self.resources.replacement_key(*input)?;
        let requested = kitty_format(input.format)?;
        let old = self.resource_key(input.id)?;
        if self.retiring_resources.contains(&old) {
            return Err(KittyRecoveryError::InvalidState {
                operation: KittyRecoveryOperation::Upload,
                state: self.state,
            });
        }
        let requested_formats = self.requested_formats.get(&old).cloned().unwrap_or_default();
        if let Some(format) = requested_formats.iter().copied().find(|format| *format != requested)
        {
            return Err(KittyRecoveryError::FormatMismatch {
                encoding: input.format,
                requested: format,
            });
        }
        for spec in self.intents.values().filter(|spec| spec.resource == old) {
            if spec.format != requested {
                return Err(KittyRecoveryError::FormatMismatch {
                    encoding: input.format,
                    requested: spec.format,
                });
            }
            validate_geometry_for_replacement(spec.geometry)?;
            validate_crop_for_replacement(
                crate::GraphicsDimensions {
                    width: input.dimensions.width,
                    height: input.dimensions.height,
                },
                spec.crop,
            )?;
        }
        if predicted == old {
            return Ok((old, requested_formats, Vec::new(), predicted));
        }
        let selection = self.select_resource_cleanup(old);
        let cleanup_actions = cleanup_steps(&selection.images, &selection.placements)?;
        if predicted != old
            && (self.resources.lookup(old)?.is_visible()
                || self.intents.values().any(|spec| spec.resource == old))
        {
            let placements = self.intents.values().filter(|spec| spec.resource == old).count();
            let rebuild_placements = self
                .intents
                .iter()
                .filter(|(id, spec)| spec.resource == old && !self.deleting_placements.contains(id))
                .count();
            let other_placements =
                self.current.values().filter(|placement| placement.resource() != old).count();
            let projected_placements = other_placements.checked_add(placements).ok_or(
                KittyRecoveryError::Placement(TerminalPlacementError::PlacementLimitExceeded {
                    actual: usize::MAX,
                    maximum: self.placements.limits().max_placements,
                }),
            )?;
            if projected_placements > self.placements.limits().max_placements {
                return Err(KittyRecoveryError::Placement(
                    TerminalPlacementError::PlacementLimitExceeded {
                        actual: projected_placements,
                        maximum: self.placements.limits().max_placements,
                    },
                ));
            }
            self.placements.validate_ids_available(rebuild_placements)?;
            self.images.validate_upload(predicted, requested)?;
            let transfer = transfer_chunk_count_for_bytes(
                predicted,
                requested,
                input.bytes,
                self.limits.transfer,
            )?;
            let replacement_actions = transfer.checked_add(placements).ok_or(
                KittyRecoveryError::ActionLimitExceeded {
                    actions: usize::MAX,
                    maximum: self.limits.max_actions,
                },
            )?;
            let actions = cleanup_actions.checked_add(replacement_actions).ok_or(
                KittyRecoveryError::ActionLimitExceeded {
                    actions: usize::MAX,
                    maximum: self.limits.max_actions,
                },
            )?;
            self.ensure_action_capacity(actions)?;
        }
        let plans = Self::build_cleanup(selection, None, false)?;
        Ok((old, requested_formats, plans, predicted))
    }

    fn ensure_action_capacity(&self, additional: usize) -> Result<(), KittyRecoveryError> {
        let existing = self.cleanup.iter().map(|work| work.plan.remaining()).sum::<usize>();
        let actions =
            existing.checked_add(additional).ok_or(KittyRecoveryError::ActionLimitExceeded {
                actions: usize::MAX,
                maximum: self.limits.max_actions,
            })?;
        if actions > self.limits.max_actions {
            return Err(KittyRecoveryError::ActionLimitExceeded {
                actions,
                maximum: self.limits.max_actions,
            });
        }
        Ok(())
    }

    fn resource_cleanup(
        &mut self,
        resource: GraphicsResourceKey,
        replacement: Option<GraphicsResourceKey>,
        remove_intents: bool,
    ) -> Result<Vec<CleanupWork>, KittyRecoveryError> {
        let selection = self.select_resource_cleanup(resource);
        let steps = cleanup_steps(&selection.images, &selection.placements)?;
        self.ensure_action_capacity(steps)?;
        Self::build_cleanup(selection, replacement, remove_intents)
    }

    fn select_resource_cleanup(&mut self, resource: GraphicsResourceKey) -> CleanupSelection {
        let images = self
            .images
            .residencies()
            .filter(|image| image.resource() == resource)
            .collect::<Vec<_>>();
        let placements = self.placements.placements(&self.images).collect::<Vec<_>>();
        CleanupSelection { images, placements }
    }

    fn build_cleanup(
        selection: CleanupSelection,
        replacement: Option<GraphicsResourceKey>,
        remove_intents: bool,
    ) -> Result<Vec<CleanupWork>, KittyRecoveryError> {
        let mut work = Vec::new();
        for image in selection.images {
            let plan = KittyDeletePlan::for_image(image, selection.placements.iter().copied())
                .map_err(map_cleanup_error)?;
            work.push(CleanupWork {
                plan,
                placement: None,
                resource: Some(image.resource()),
                replacement,
                remove_intents,
            });
        }
        Ok(work)
    }

    fn queue_cleanup(&mut self, work: Vec<CleanupWork>) {
        self.cleanup.extend(work);
    }

    fn retire_transmissions(&mut self, resource: GraphicsResourceKey) {
        self.transmitted.retain(|token| token.key.resource() != resource);
    }

    fn finish_resource_cleanup(
        &mut self,
        resource: GraphicsResourceKey,
        replacement: Option<GraphicsResourceKey>,
        remove_intents: bool,
    ) -> Result<(), KittyRecoveryError> {
        self.retire_transmissions(resource);
        self.reclaim_resource_residencies(resource);
        self.requested_formats.remove(&resource);
        self.current.retain(|_, placement| placement.resource() != resource);
        if remove_intents {
            self.intents.retain(|_, spec| spec.resource != resource);
            self.pending_replacements.remove(&resource);
            self.retiring_resources.remove(&resource);
            return Ok(());
        }
        if let Some(replacement) = replacement {
            if let Err(error) = self.rebuild_resource(replacement) {
                self.retiring_resources.insert(resource);
                self.pending_replacements.insert(resource, replacement);
                return Err(error);
            }
            self.pending_replacements.remove(&resource);
        }
        self.retiring_resources.remove(&resource);
        Ok(())
    }

    fn reclaim_resource_residencies(&mut self, resource: GraphicsResourceKey) {
        let images = self
            .images
            .residencies()
            .filter(|image| image.resource() == resource)
            .collect::<Vec<_>>();
        for image in images {
            let _ = self.images.remove(image);
        }
    }

    fn mark_resource_lost(&mut self, resource: GraphicsResourceKey) {
        self.retire_transmissions(resource);
        let images = self
            .images
            .residencies()
            .filter(|image| image.resource() == resource)
            .collect::<Vec<_>>();
        for image in images {
            let _ = self.images.mark_lost(image);
        }
    }

    fn rebuild_resource(
        &mut self,
        resource: GraphicsResourceKey,
    ) -> Result<(), KittyRecoveryError> {
        let metadata = self.resources.lookup(resource)?;
        let has_intent = self.intents.values().any(|spec| spec.resource == resource);
        if !metadata.is_visible() && !has_intent {
            return Ok(());
        }
        let format = kitty_format(metadata.format())?;
        let image = self.ensure_residency_internal(resource, format, false)?;
        let intents = self
            .intents
            .iter()
            .filter(|(id, spec)| {
                spec.resource == resource
                    && !self.deleting_placements.contains(id)
                    && !self.current.contains_key(id)
            })
            .map(|(id, spec)| (*id, *spec))
            .collect::<Vec<_>>();
        for (id, spec) in intents {
            let placement = self.placements.create(
                &self.images,
                TerminalPlacementSpec {
                    image,
                    geometry: spec.geometry,
                    crop: spec.crop,
                    z_index: spec.z_index,
                },
            )?;
            self.current.insert(id, placement);
        }
        Ok(())
    }

    fn ensure_not_closed(&self) -> Result<(), KittyRecoveryError> {
        if self.state == KittyRecoveryState::Closed {
            Err(KittyRecoveryError::Closed)
        } else {
            Ok(())
        }
    }

    fn check_generation(&self, generation: &ProbeGeneration) -> Result<(), KittyRecoveryError> {
        if &self.generation != generation
            || self.images.session_generation() != generation.session()
            || self.placements.session_generation() != generation.session()
        {
            return Err(KittyRecoveryError::SessionMismatch {
                expected: self.generation.clone(),
                actual: generation.clone(),
            });
        }
        Ok(())
    }

    fn check_session<IO, PLATFORM>(
        &self,
        session: &TerminalSession<IO, PLATFORM>,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        Self::ensure_live_session(session)?;
        self.check_generation(session.probe_generation())
    }

    fn ensure_live_session<IO, PLATFORM>(
        session: &TerminalSession<IO, PLATFORM>,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        if !session.is_active() {
            return Err(KittyRecoveryError::Session(SessionError::InvalidState {
                operation: crate::Operation::Write,
                state: session.state(),
            }));
        }
        Ok(())
    }

    fn ensure_mutation(&self, operation: KittyRecoveryOperation) -> Result<(), KittyRecoveryError> {
        self.ensure_not_closed()?;
        if self.state == KittyRecoveryState::Closing
            || (self.state == KittyRecoveryState::RecoveryPending
                && operation != KittyRecoveryOperation::Reset)
        {
            return Err(KittyRecoveryError::InvalidState { operation, state: self.state });
        }
        Ok(())
    }

    fn mark_recovery_pending(&mut self) {
        self.pending.clear();
        self.next_action = 0;
        self.state = KittyRecoveryState::RecoveryPending;
    }

    fn write_cleanup_next<IO, PLATFORM>(
        &mut self,
        session: &mut TerminalSession<IO, PLATFORM>,
    ) -> Result<Option<bool>, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        let Some(work) = self.cleanup.first_mut() else {
            return Ok(None);
        };
        let result = work.plan.write_current(session, &mut self.images, &mut self.placements);
        let completed = match result {
            Ok(written) => written,
            Err(error) => {
                if matches!(error, KittyDeleteError::Session(SessionError::OutputFenced)) {
                    self.mark_recovery_pending();
                }
                return Err(map_cleanup_error(error));
            }
        };
        if !completed {
            return Ok(Some(false));
        }
        if !self.cleanup[0].plan.is_complete() {
            return Ok(Some(true));
        }
        let work = self.cleanup.remove(0);
        if let Some(id) = work.placement {
            self.deleting_placements.remove(&id);
            self.intents.remove(&id);
            self.current.remove(&id);
            self.transmitted_placements.remove(&id);
        }
        if let Some(resource) = work.resource {
            let still_pending =
                self.cleanup.iter().any(|pending| pending.resource == Some(resource));
            if !still_pending {
                self.finish_resource_cleanup(resource, work.replacement, work.remove_intents)?;
            }
        }
        Ok(Some(true))
    }

    fn invalidate_actions(&mut self) {
        self.pending.clear();
        self.next_action = 0;
        if self.state == KittyRecoveryState::Ready {
            self.state = KittyRecoveryState::Uploading;
        }
    }

    fn admit_visible_resources(&mut self) -> Result<(), KittyRecoveryError> {
        let visible = self
            .resources
            .visible_resources()
            .map(|metadata| (metadata.key(), kitty_format(metadata.format())))
            .collect::<Vec<_>>();
        for (resource, format) in visible {
            let format = format?;
            let key = TerminalImageResidencyKey::new(resource, format);
            let resident = self.images.lookup(key).is_ok_and(|image| !image.is_lost());
            if !resident {
                self.ensure_residency_internal(resource, format, false)?;
            }
        }
        Ok(())
    }

    fn allocate_placement_id(&mut self) -> Result<KittyRecoveryPlacementId, KittyRecoveryError> {
        let id = KittyRecoveryPlacementId::new(self.next_placement)
            .ok_or(KittyRecoveryError::GenerationExhausted)?;
        self.next_placement =
            self.next_placement.checked_add(1).ok_or(KittyRecoveryError::GenerationExhausted)?;
        Ok(id)
    }

    fn rebuild_plan(
        &self,
        session_generation: u64,
    ) -> Result<BTreeMap<GraphicsResourceKey, BTreeSet<KittyFormat>>, KittyRecoveryError> {
        let mut formats = BTreeMap::<GraphicsResourceKey, BTreeSet<KittyFormat>>::new();
        for metadata in self.resources.visible_resources() {
            let format = kitty_format(metadata.format())?;
            formats.entry(metadata.key()).or_default().insert(format);
        }
        for (resource, requested) in &self.requested_formats {
            if let Ok(metadata) = self.resources.lookup(*resource) {
                let expected = kitty_format(metadata.format())?;
                if requested.iter().any(|format| *format != expected) {
                    return Err(KittyRecoveryError::FormatMismatch {
                        encoding: metadata.format(),
                        requested: requested
                            .iter()
                            .copied()
                            .find(|format| *format != expected)
                            .unwrap_or(expected),
                    });
                }
                // An explicit residency request is a retained dependency even
                // when the resource is hidden. Unrequested hidden resources
                // stay absent and are uploaded only on demand.
                formats.entry(*resource).or_default().extend(requested.iter().copied());
            }
        }
        for (id, spec) in &self.intents {
            if self.deleting_placements.contains(id)
                || self.retiring_resources.contains(&spec.resource)
            {
                continue;
            }
            let metadata = self.resources.lookup(spec.resource)?;
            let expected = kitty_format(metadata.format())?;
            if spec.format != expected {
                return Err(KittyRecoveryError::FormatMismatch {
                    encoding: metadata.format(),
                    requested: spec.format,
                });
            }
            formats.entry(spec.resource).or_default().insert(spec.format);
        }
        if session_generation <= self.session_generation() {
            return Err(KittyRecoveryError::SessionGenerationRollback {
                current: self.session_generation(),
                requested: session_generation,
            });
        }
        Ok(formats)
    }

    fn build_ledgers(
        &self,
        session_generation: u64,
        formats: &BTreeMap<GraphicsResourceKey, BTreeSet<KittyFormat>>,
    ) -> Result<
        (
            TerminalImageResidencyLedger,
            TerminalPlacementLedger,
            BTreeMap<KittyRecoveryPlacementId, TerminalPlacement>,
        ),
        KittyRecoveryError,
    > {
        let mut images = TerminalImageResidencyLedger::with_limits_for_session(
            self.images.limits(),
            session_generation,
        )?;
        let mut placements = TerminalPlacementLedger::with_limits_for_session(
            self.placements.limits(),
            session_generation,
        )?;
        let mut image_tokens =
            BTreeMap::<(GraphicsResourceKey, KittyFormat), TerminalImageResidency>::new();
        for (resource, resource_formats) in formats {
            for format in resource_formats {
                let image = images.upload(*resource, *format)?;
                image_tokens.insert((*resource, *format), image);
            }
        }
        let mut current = BTreeMap::new();
        for (id, spec) in &self.intents {
            if self.deleting_placements.contains(id)
                || self.retiring_resources.contains(&spec.resource)
            {
                continue;
            }
            let image = image_tokens.get(&(spec.resource, spec.format)).copied().ok_or(
                KittyRecoveryError::Residency(TerminalImageResidencyError::Missing {
                    key: crate::TerminalImageResidencyKey::new(spec.resource, spec.format),
                }),
            )?;
            let placement = placements.create(
                &images,
                TerminalPlacementSpec {
                    image,
                    geometry: spec.geometry,
                    crop: spec.crop,
                    z_index: spec.z_index,
                },
            )?;
            current.insert(*id, placement);
        }
        Ok((images, placements, current))
    }

    fn prepare_actions(&mut self) -> Result<(), KittyRecoveryError> {
        if !self.pending.is_empty() {
            return Ok(());
        }
        let prepared = self.precompute_actions()?;
        let actions = prepared
            .into_iter()
            .map(|action| {
                let transfer = if action.transfer_chunks == 0 {
                    None
                } else {
                    Some(encode_transfer(&self.resources, action.image, self.limits.transfer)?)
                };
                let placement_commands = action
                    .placements
                    .into_iter()
                    .map(|(id, placement)| {
                        Ok((
                            id,
                            absolute_cursor_position(placement.geometry())?,
                            placement_command(placement)?,
                        ))
                    })
                    .collect::<Result<Vec<_>, KittyRecoveryError>>()?;
                Ok(RecoveryAction { image: action.image, transfer, placements: placement_commands })
            })
            .collect::<Result<Vec<_>, KittyRecoveryError>>()?;
        self.pending = actions;
        self.next_action = 0;
        Ok(())
    }

    fn precompute_actions(&self) -> Result<Vec<PreparedAction>, KittyRecoveryError> {
        let mut grouped = BTreeMap::<
            TerminalImageResidencyKey,
            (TerminalImageResidency, usize, Vec<(KittyRecoveryPlacementId, TerminalPlacement)>),
        >::new();
        let mut actions = self.cleanup.iter().map(|work| work.plan.remaining()).sum::<usize>();
        for (id, placement) in &self.current {
            if self.transmitted_placements.contains(id)
                || self.deleting_placements.contains(id)
                || self.retiring_resources.contains(&placement.resource())
            {
                continue;
            }
            let image = placement.image();
            if image.is_lost() {
                continue;
            }
            actions = actions.checked_add(1).ok_or(KittyRecoveryError::ActionLimitExceeded {
                actions: usize::MAX,
                maximum: self.limits.max_actions,
            })?;
            let entry = grouped.entry(image.key()).or_insert((image, 0, Vec::new()));
            entry.2.push((*id, *placement));
        }
        for image in self.images.residencies() {
            if image.is_lost()
                || image.is_confirmed()
                || self.transmitted.contains(&TransmissionToken::new(image))
                || self.retiring_resources.contains(&image.resource())
                || !self.image_is_desired(image)
            {
                continue;
            }
            let chunks = transfer_chunk_count(&self.resources, image, self.limits.transfer)?;
            actions =
                actions.checked_add(chunks).ok_or(KittyRecoveryError::ActionLimitExceeded {
                    actions: usize::MAX,
                    maximum: self.limits.max_actions,
                })?;
            let entry = grouped.entry(image.key()).or_insert((image, 0, Vec::new()));
            entry.1 = chunks;
        }
        if actions > self.limits.max_actions {
            return Err(KittyRecoveryError::ActionLimitExceeded {
                actions,
                maximum: self.limits.max_actions,
            });
        }
        Ok(grouped
            .into_values()
            .map(|(image, transfer_chunks, placements)| PreparedAction {
                image,
                transfer_chunks,
                placements,
            })
            .collect())
    }

    fn image_is_desired(&self, image: TerminalImageResidency) -> bool {
        self.image_is_desired_except(image, None)
    }

    fn image_is_desired_except(
        &self,
        image: TerminalImageResidency,
        ignored_placement: Option<KittyRecoveryPlacementId>,
    ) -> bool {
        self.resources.lookup(image.resource()).is_ok_and(GraphicsResourceMetadata::is_visible)
            || self
                .requested_formats
                .get(&image.resource())
                .is_some_and(|formats| formats.contains(&image.format()))
            || self.intents.iter().any(|(id, spec)| {
                Some(*id) != ignored_placement
                    && !self.deleting_placements.contains(id)
                    && spec.resource == image.resource()
                    && spec.format == image.format()
            })
    }

    fn finalize_close(&mut self) {
        self.pending.clear();
        self.next_action = 0;
        self.transmitted.clear();
        self.transmitted_placements.clear();
        self.cleanup.clear();
        self.deleting_placements.clear();
        self.retiring_resources.clear();
        self.pending_replacements.clear();
        self.current.clear();
        self.intents.clear();
        self.images.reset();
        self.placements.reset();
        self.state = KittyRecoveryState::Closed;
    }
}

fn map_cleanup_error(error: KittyDeleteError) -> KittyRecoveryError {
    match error {
        KittyDeleteError::Session(error) => KittyRecoveryError::Session(error),
        _ => KittyRecoveryError::Cleanup,
    }
}

fn write_cleanup_plan_commands<IO, PLATFORM>(
    plan: &KittyDeletePlan,
    session: &mut TerminalSession<IO, PLATFORM>,
) -> Result<(), KittyRecoveryError>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    for command in plan.commands() {
        let bytes = command.encode().map_err(KittyRecoveryError::Command)?;
        session.write_frame(&bytes).map_err(KittyRecoveryError::Session)?;
    }
    Ok(())
}

fn cleanup_steps(
    images: &[TerminalImageResidency],
    placements: &[TerminalPlacement],
) -> Result<usize, KittyRecoveryError> {
    images.iter().try_fold(0usize, |steps, image| {
        let placements = placements
            .iter()
            .filter(|placement| {
                placement.image().key() == image.key() && placement.image_id() == image.image_id()
            })
            .count();
        steps.checked_add(placements).and_then(|steps| steps.checked_add(1)).ok_or(
            KittyRecoveryError::ActionLimitExceeded {
                actions: usize::MAX,
                maximum: MAX_KITTY_RECOVERY_ACTIONS,
            },
        )
    })
}

fn kitty_format(encoding: GraphicsEncoding) -> Result<KittyFormat, KittyRecoveryError> {
    match encoding {
        GraphicsEncoding::RawRgb => Ok(KittyFormat::Rgb),
        GraphicsEncoding::RawRgba => Ok(KittyFormat::Rgba),
        GraphicsEncoding::Png => Ok(KittyFormat::Png),
        other => Err(KittyRecoveryError::UnsupportedFormat { encoding: other }),
    }
}

fn transfer_chunk_count(
    resources: &GraphicsResourceLedger,
    image: TerminalImageResidency,
    limits: TransferLimits,
) -> Result<usize, KittyRecoveryError> {
    let key = image.resource();
    let bytes = resources.bytes(key)?;
    transfer_chunk_count_for_bytes(key, image.format(), bytes, limits)
}

fn transfer_chunk_count_for_bytes(
    key: GraphicsResourceKey,
    format: KittyFormat,
    bytes: &[u8],
    limits: TransferLimits,
) -> Result<usize, KittyRecoveryError> {
    let encoding = key.format();
    let expected = kitty_format(encoding)?;
    if format != expected {
        return Err(KittyRecoveryError::FormatMismatch { encoding, requested: format });
    }
    let payload_bytes = bytes.len();
    match format {
        KittyFormat::Rgb => {
            let expected = u64::from(key.dimensions().width)
                .checked_mul(u64::from(key.dimensions().height))
                .and_then(|pixels| pixels.checked_mul(3))
                .ok_or(KittyRecoveryError::Payload(KittyPayloadError::ArithmeticOverflow {
                    operation: crate::KittyPayloadArithmetic::PayloadBytes,
                }))?;
            if expected != u64::try_from(payload_bytes).unwrap_or(u64::MAX) {
                return Err(KittyRecoveryError::Payload(
                    KittyPayloadError::PayloadLengthMismatch {
                        expected: usize::try_from(expected).unwrap_or(usize::MAX),
                        actual: payload_bytes,
                    },
                ));
            }
        }
        KittyFormat::Rgba => {
            let expected = u64::from(key.dimensions().width)
                .checked_mul(u64::from(key.dimensions().height))
                .and_then(|pixels| pixels.checked_mul(4))
                .ok_or(KittyRecoveryError::Payload(KittyPayloadError::ArithmeticOverflow {
                    operation: crate::KittyPayloadArithmetic::PayloadBytes,
                }))?;
            if expected != u64::try_from(payload_bytes).unwrap_or(u64::MAX) {
                return Err(KittyRecoveryError::Payload(
                    KittyPayloadError::PayloadLengthMismatch {
                        expected: usize::try_from(expected).unwrap_or(usize::MAX),
                        actual: payload_bytes,
                    },
                ));
            }
        }
        KittyFormat::Png if payload_bytes == 0 => {
            return Err(KittyRecoveryError::Payload(KittyPayloadError::EmptyPayload));
        }
        KittyFormat::Png => {}
    }
    if !limits.is_valid() {
        return Err(KittyRecoveryError::Framing(KittyFramingError::InvalidLimits { limits }));
    }
    if payload_bytes == 0 {
        return Err(KittyRecoveryError::Framing(KittyFramingError::EmptyPayload));
    }
    if payload_bytes > limits.max_payload_bytes {
        return Err(KittyRecoveryError::Framing(KittyFramingError::PayloadTooLarge {
            bytes: payload_bytes,
            maximum: limits.max_payload_bytes,
        }));
    }
    let encoded_limit = limits.max_chunk_bytes.min(crate::MAX_KITTY_BASE64_CHUNK_BYTES);
    let full_raw = (encoded_limit / 4)
        .checked_mul(3)
        .ok_or(KittyRecoveryError::Framing(KittyFramingError::ArithmeticOverflow))?;
    if full_raw == 0 {
        return Err(KittyRecoveryError::Framing(KittyFramingError::ChunkLimitTooSmall {
            maximum: encoded_limit,
        }));
    }
    payload_bytes
        .checked_add(full_raw - 1)
        .map(|length| length / full_raw)
        .ok_or(KittyRecoveryError::Framing(KittyFramingError::ArithmeticOverflow))
}

fn encode_transfer(
    resources: &GraphicsResourceLedger,
    image: TerminalImageResidency,
    limits: TransferLimits,
) -> Result<EncodedTransfer, KittyRecoveryError> {
    let key = image.resource();
    let encoding = key.format();
    let expected = kitty_format(encoding)?;
    if image.format() != expected {
        return Err(KittyRecoveryError::FormatMismatch { encoding, requested: image.format() });
    }
    let bytes = resources.bytes(key)?;
    let dimensions = key.dimensions();
    let payload = match image.format() {
        KittyFormat::Rgb => KittyTransferPayload::rgb(dimensions.width, dimensions.height, bytes)?,
        KittyFormat::Rgba => {
            KittyTransferPayload::rgba(dimensions.width, dimensions.height, bytes)?
        }
        KittyFormat::Png => KittyTransferPayload::png(bytes)?,
    };
    let frame = KittyTransferFrame::new(&payload, limits)?;
    patch_transfer_image_id(&frame, image.image_id())
}

fn patch_transfer_image_id(
    frame: &KittyTransferFrame,
    image_id: KittyImageId,
) -> Result<EncodedTransfer, KittyRecoveryError> {
    let chunks = frame.chunks().collect::<Vec<_>>();
    let first = chunks.first().copied().ok_or(KittyRecoveryError::Cleanup)?;
    let marker = b",m=";
    let marker_at = first
        .windows(marker.len())
        .position(|window| window == marker)
        .ok_or(KittyRecoveryError::Cleanup)?;
    let insertion = format!(",i={}", image_id.get());
    let first_len = first.len().saturating_add(insertion.len());
    let mut output = Vec::new();
    output
        .try_reserve_exact(frame.len().saturating_add(insertion.len()))
        .map_err(|_| KittyRecoveryError::Cleanup)?;
    output.extend_from_slice(&first[..marker_at]);
    output.extend_from_slice(insertion.as_bytes());
    output.extend_from_slice(&first[marker_at..]);
    for chunk in chunks.iter().skip(1) {
        output.extend_from_slice(chunk);
    }
    let mut non_final_boundaries = Vec::new();
    if chunks.len() > 1 {
        non_final_boundaries.push(first_len);
    }
    let mut boundary = first_len;
    for (index, chunk) in chunks.iter().skip(1).enumerate() {
        boundary += chunk.len();
        if index + 2 < chunks.len() {
            non_final_boundaries.push(boundary);
        }
    }
    Ok(EncodedTransfer { bytes: output, non_final_boundaries })
}

fn placement_command(placement: TerminalPlacement) -> Result<KittyCommand, KittyRecoveryError> {
    let geometry = placement.geometry();
    let mut fields = vec![
        KittyField::ImageId(placement.image_id()),
        KittyField::PlacementId(placement.id()),
        KittyField::Columns(u64::from(geometry.columns)),
        KittyField::Rows(u64::from(geometry.rows)),
    ];
    if let Some(crop) = placement.crop() {
        fields.extend([
            KittyField::SourceX(u64::from(crop.x)),
            KittyField::SourceY(u64::from(crop.y)),
            KittyField::SourceWidth(u64::from(crop.width)),
            KittyField::SourceHeight(u64::from(crop.height)),
        ]);
    }
    if placement.z_index() != 0 {
        fields.push(KittyField::ZIndex(i64::from(placement.z_index())));
    }
    fields.push(KittyField::CursorMovement(KittyCursorMovement::Stay));
    Ok(KittyCommand::new(KittyAction::Put).with_fields(fields)?)
}

fn absolute_cursor_position(
    geometry: TerminalPlacementGeometry,
) -> Result<Vec<u8>, KittyRecoveryError> {
    if geometry.x < 0 || geometry.y < 0 {
        return Err(KittyRecoveryError::Placement(TerminalPlacementError::InvalidGeometry));
    }
    let column = u64::try_from(geometry.x)
        .ok()
        .and_then(|column| column.checked_add(1))
        .ok_or(KittyRecoveryError::Placement(TerminalPlacementError::InvalidGeometry))?;
    let row = u64::try_from(geometry.y)
        .ok()
        .and_then(|row| row.checked_add(1))
        .ok_or(KittyRecoveryError::Placement(TerminalPlacementError::InvalidGeometry))?;
    let column = column.to_string();
    let row = row.to_string();
    let mut bytes = Vec::with_capacity(3 + row.len() + column.len());
    bytes.extend_from_slice(b"\x1b[");
    bytes.extend_from_slice(row.as_bytes());
    bytes.push(b';');
    bytes.extend_from_slice(column.as_bytes());
    bytes.push(b'H');
    Ok(bytes)
}

fn validate_geometry_for_replacement(
    geometry: TerminalPlacementGeometry,
) -> Result<(), KittyRecoveryError> {
    if geometry.is_non_empty() {
        Ok(())
    } else {
        Err(KittyRecoveryError::Placement(TerminalPlacementError::InvalidGeometry))
    }
}

fn validate_crop_for_replacement(
    dimensions: crate::GraphicsDimensions,
    crop: Option<crate::CropRect>,
) -> Result<(), KittyRecoveryError> {
    let Some(crop) = crop else { return Ok(()) };
    let right = crop
        .x
        .checked_add(crop.width)
        .ok_or(KittyRecoveryError::Placement(TerminalPlacementError::InvalidCrop))?;
    let bottom = crop
        .y
        .checked_add(crop.height)
        .ok_or(KittyRecoveryError::Placement(TerminalPlacementError::InvalidCrop))?;
    if crop.width == 0 || crop.height == 0 || right > dimensions.width || bottom > dimensions.height
    {
        return Err(KittyRecoveryError::Placement(TerminalPlacementError::InvalidCrop));
    }
    Ok(())
}

fn write_action<IO, PLATFORM>(
    session: &mut TerminalSession<IO, PLATFORM>,
    action: &RecoveryAction,
) -> Result<(), KittyRecoveryError>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    let mut envelope = crate::kitty_frame::KittyFrameEnvelope::new(Vec::new());
    if let Some(transfer) = &action.transfer {
        envelope.push_graphics(&transfer.bytes);
    }
    for (_, cursor, command) in &action.placements {
        envelope.push_graphics(cursor);
        envelope.push_command(command)?;
    }
    let bytes = envelope.into_bytes();
    if bytes.is_empty() {
        return Err(KittyRecoveryError::Cleanup);
    }
    let boundaries = action
        .transfer
        .as_ref()
        .map_or(&[] as &[usize], |transfer| transfer.non_final_boundaries.as_slice());
    let mut accepted = 0;
    let result = session
        .write_frame_with_progress(
            &bytes,
            crate::WritePolicy::new(bytes.len(), bytes.len().max(1)),
            |offset| accepted = offset,
        )
        .map(|_| ())
        .map_err(KittyRecoveryError::Session);
    if result.is_err() && boundaries.iter().any(|boundary| *boundary <= accepted) {
        session.fence_output();
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{FakeTerminalIo, FakeTerminalPlatform};
    use crate::{GraphicsResourceId, GraphicsResourceInput, GraphicsResourceKind, TerminalSize};

    fn resource(id: u64, visible: bool) -> (GraphicsResourceLedger, GraphicsResourceKey) {
        let mut resources = GraphicsResourceLedger::new();
        let key = resources
            .insert(GraphicsResourceInput::new(
                GraphicsResourceId::new(id).unwrap_or_else(|_| panic!("resource id")),
                GraphicsResourceKind::Media,
                GraphicsEncoding::RawRgba,
                1,
                1,
                &[1, 2, 3, 4],
            ))
            .unwrap_or_else(|_| panic!("resource"));
        resources.set_visible(key, visible).unwrap_or_else(|_| panic!("visible"));
        (resources, key)
    }

    fn session(io: FakeTerminalIo) -> TerminalSession<FakeTerminalIo, FakeTerminalPlatform> {
        TerminalSession::open_headless(io, FakeTerminalPlatform::default())
            .unwrap_or_else(|_| panic!("session"))
    }

    fn session_at(
        io: FakeTerminalIo,
        generation: u64,
    ) -> TerminalSession<FakeTerminalIo, FakeTerminalPlatform> {
        let mut session = session(io);
        if generation != 0 {
            let witness =
                ProbeGeneration::new(generation, "0").unwrap_or_else(|_| panic!("generation"));
            session.reconnect_probes(witness, 0).unwrap_or_else(|_| panic!("reconnect"));
        }
        session
    }

    #[test]
    fn reset_rebuilds_visible_once_and_keeps_hidden_lazy() {
        let (mut resources, visible) = resource(1, true);
        let hidden = resources
            .insert(GraphicsResourceInput::new(
                GraphicsResourceId::new(2).unwrap_or_else(|_| panic!("resource id")),
                GraphicsResourceKind::Media,
                GraphicsEncoding::RawRgba,
                1,
                1,
                &[5, 6, 7, 8],
            ))
            .unwrap_or_else(|_| panic!("resource"));
        let mut recovery = KittyRecovery::new(resources);
        recovery.reset_for_test().unwrap_or_else(|_| panic!("reset"));
        assert_eq!(recovery.residencies().len(), 1);
        assert_eq!(recovery.stats().resources, 2);
        let mut session = session_at(FakeTerminalIo::default(), 1);
        assert_eq!(recovery.write_pending(&mut session), Ok(1));
        assert_eq!(recovery.write_pending(&mut session), Ok(0));
        let lazy = recovery
            .ensure_residency_local(hidden, KittyFormat::Rgba)
            .unwrap_or_else(|_| panic!("lazy upload"));
        assert_eq!(lazy.image_id().get(), 2);
        assert!(recovery.resources().lookup(visible).is_ok());
    }

    #[test]
    fn explicit_hidden_residency_is_rebuilt_but_unrequested_hidden_stays_lazy() {
        let (mut resources, requested) = resource(1, false);
        let unrequested = resources
            .insert(GraphicsResourceInput::new(
                GraphicsResourceId::new(2).unwrap_or_else(|_| panic!("resource id")),
                GraphicsResourceKind::Media,
                GraphicsEncoding::RawRgba,
                1,
                1,
                &[5, 6, 7, 8],
            ))
            .unwrap_or_else(|_| panic!("resource"));
        let mut recovery = KittyRecovery::new(resources);
        recovery
            .ensure_residency_local(requested, KittyFormat::Rgba)
            .unwrap_or_else(|_| panic!("requested residency"));
        recovery.reset_for_test().unwrap_or_else(|_| panic!("reset"));

        assert!(recovery.lookup_residency(requested, KittyFormat::Rgba).is_ok());
        assert!(recovery.lookup_residency(unrequested, KittyFormat::Rgba).is_err());
    }

    #[test]
    fn visible_resource_is_admitted_lazily_once_without_an_explicit_reset() {
        let (resources, key) = resource(1, true);
        let mut recovery = KittyRecovery::new(resources);
        let mut session = session(FakeTerminalIo::default());
        assert_eq!(recovery.write_pending(&mut session), Ok(1));
        assert_eq!(recovery.write_pending(&mut session), Ok(0));
        assert_eq!(recovery.residencies().stats().confirmed, 0);
        assert!(recovery.lookup_residency(key, KittyFormat::Rgba).is_ok());
    }

    #[test]
    fn placement_frame_contains_transfer_before_placement_command() {
        let (resources, key) = resource(1, false);
        let mut recovery = KittyRecovery::new(resources);
        recovery
            .create_placement_local(KittyRecoveryPlacementSpec::new(
                key,
                KittyFormat::Rgba,
                TerminalPlacementGeometry::new(0, 0, 1, 1),
            ))
            .unwrap_or_else(|_| panic!("placement"));
        recovery.reset_for_test().unwrap_or_else(|_| panic!("reset"));
        let mut session = session_at(FakeTerminalIo::default(), 1);
        recovery.write_pending(&mut session).unwrap_or_else(|_| panic!("write"));
        let output = session.io().output();
        let transfer_end = output
            .windows(2)
            .position(|window| window == crate::KITTY_APC_TERMINATOR)
            .unwrap_or_else(|| panic!("transfer"));
        let transfer_end = transfer_end + crate::KITTY_APC_TERMINATOR.len();
        assert!(output[..transfer_end].windows(4).any(|window| window == b"i=1,"));
        assert!(output[transfer_end..].windows(4).any(|window| window == b"a=p,"));
    }

    #[test]
    fn recovery_placement_frame_uses_one_based_absolute_coordinates() {
        let (resources, key) = resource(1, false);
        let mut recovery = KittyRecovery::new(resources);
        recovery
            .create_placement_local(KittyRecoveryPlacementSpec::new(
                key,
                KittyFormat::Rgba,
                TerminalPlacementGeometry::new(4, 6, 1, 1),
            ))
            .unwrap_or_else(|_| panic!("placement"));
        recovery.reset_for_test().unwrap_or_else(|_| panic!("reset"));
        let mut session = session_at(FakeTerminalIo::default(), 1);
        recovery.write_pending(&mut session).unwrap_or_else(|_| panic!("write"));
        let output = session.io().output();
        let transfer_end = output
            .windows(2)
            .position(|window| window == crate::KITTY_APC_TERMINATOR)
            .unwrap_or_else(|| panic!("transfer"))
            + crate::KITTY_APC_TERMINATOR.len();
        assert_eq!(&output[transfer_end..], b"\x1b[7;5H\x1b_Ga=p,i=1,p=1,c=1,r=1,C=1\x1b\\");
    }

    #[test]
    fn recovery_placement_frame_preserves_bottom_edge_position() {
        let (resources, key) = resource(1, false);
        let mut recovery = KittyRecovery::new(resources);
        recovery
            .create_placement_local(KittyRecoveryPlacementSpec::new(
                key,
                KittyFormat::Rgba,
                TerminalPlacementGeometry::new(79, 23, 1, 1),
            ))
            .unwrap_or_else(|_| panic!("placement"));
        recovery.reset_for_test().unwrap_or_else(|_| panic!("reset"));
        let mut session = session_at(FakeTerminalIo::default(), 1);
        recovery.write_pending(&mut session).unwrap_or_else(|_| panic!("write"));
        let output = session.io().output();
        let transfer_end = output
            .windows(2)
            .position(|window| window == crate::KITTY_APC_TERMINATOR)
            .unwrap_or_else(|| panic!("transfer"))
            + crate::KITTY_APC_TERMINATOR.len();
        assert_eq!(&output[transfer_end..], b"\x1b[24;80H\x1b_Ga=p,i=1,p=1,c=1,r=1,C=1\x1b\\");
    }

    #[test]
    fn placement_delete_is_queued_before_local_retirement() {
        let (resources, key) = resource(1, false);
        let mut recovery = KittyRecovery::new(resources);
        let placement = recovery
            .create_placement_local(KittyRecoveryPlacementSpec::new(
                key,
                KittyFormat::Rgba,
                TerminalPlacementGeometry::new(0, 0, 1, 1),
            ))
            .unwrap_or_else(|_| panic!("placement"));
        assert!(
            recovery.delete_placement_local(placement.id()).unwrap_or_else(|_| panic!("queue"))
        );
        assert!(recovery.lookup_placement(placement.id()).is_ok());
        let mut session = session(FakeTerminalIo::default());
        assert_eq!(recovery.write_pending(&mut session), Ok(2));
        assert!(matches!(
            recovery.lookup_placement(placement.id()),
            Err(KittyRecoveryError::MissingPlacement { .. })
        ));
        assert_eq!(recovery.residencies().len(), 0);
    }

    #[test]
    fn partial_placement_cleanup_keeps_plan_for_retry() {
        let (resources, key) = resource(1, false);
        let mut recovery = KittyRecovery::new(resources);
        let placement = recovery
            .create_placement_local(KittyRecoveryPlacementSpec::new(
                key,
                KittyFormat::Rgba,
                TerminalPlacementGeometry::new(0, 0, 1, 1),
            ))
            .unwrap_or_else(|_| panic!("placement"));
        recovery.delete_placement_local(placement.id()).unwrap_or_else(|_| panic!("queue"));
        let mut session = session(FakeTerminalIo::default());
        session.io_mut_for_test().fail_write(crate::TerminalIoError::Failed);
        assert!(recovery.write_pending(&mut session).is_err());
        assert!(recovery.lookup_placement(placement.id()).is_ok());
        assert_eq!(recovery.write_pending(&mut session), Ok(2));
        assert!(matches!(
            recovery.lookup_placement(placement.id()),
            Err(KittyRecoveryError::MissingPlacement { .. })
        ));
    }

    #[test]
    fn replacement_reconciles_intents_after_cleanup_and_fences_old_ack() {
        let (resources, key) = resource(1, true);
        let mut recovery = KittyRecovery::new(resources);
        let old_image = recovery
            .ensure_residency_local(key, KittyFormat::Rgba)
            .unwrap_or_else(|_| panic!("image"));
        let old_placement = recovery
            .create_placement_local(KittyRecoveryPlacementSpec::new(
                key,
                KittyFormat::Rgba,
                TerminalPlacementGeometry::new(0, 0, 1, 1),
            ))
            .unwrap_or_else(|_| panic!("placement"));
        let mut session = session(FakeTerminalIo::default());
        assert_eq!(recovery.write_pending(&mut session), Ok(1));
        let replacement = recovery
            .replace_resource(
                &mut session,
                GraphicsResourceInput::new(
                    GraphicsResourceId::new(1).unwrap_or_else(|_| panic!("resource id")),
                    GraphicsResourceKind::Media,
                    GraphicsEncoding::RawRgba,
                    1,
                    1,
                    &[5, 6, 7, 8],
                ),
            )
            .unwrap_or_else(|_| panic!("replacement"));
        assert_ne!(replacement, key);
        assert!(matches!(
            recovery.confirm_residency(&session, old_image),
            Err(KittyRecoveryError::NotTransmitted { .. })
        ));
        let written = recovery.write_pending(&mut session);
        assert_eq!(
            written,
            Ok(1),
            "written={written:?}, stats={:?}, visible={}",
            recovery.stats(),
            recovery.resources().visible_resources().count()
        );
        let current = recovery
            .lookup_placement(old_placement.id())
            .unwrap_or_else(|_| panic!("current placement"));
        assert_ne!(current.image_id(), old_image.image_id());
        assert_eq!(recovery.resources().bytes(replacement), Ok(&[5, 6, 7, 8][..]));
    }

    #[test]
    fn release_reclaims_terminal_residency_after_bounded_cleanup() {
        let (resources, key) = resource(1, true);
        let mut recovery = KittyRecovery::new(resources);
        recovery.ensure_residency_local(key, KittyFormat::Rgba).unwrap_or_else(|_| panic!("image"));
        let mut session = session(FakeTerminalIo::default());
        assert_eq!(recovery.write_pending(&mut session), Ok(1));
        recovery.release_resource_local(key).unwrap_or_else(|_| panic!("release"));
        assert!(recovery.resources().lookup(key).is_err());
        assert_eq!(recovery.residencies().len(), 1);
        assert_eq!(recovery.write_pending(&mut session), Ok(1));
        assert_eq!(recovery.residencies().len(), 0);
    }

    #[test]
    fn visibility_toggle_retires_transmission_and_reloads_on_show() {
        let (resources, key) = resource(1, true);
        let mut recovery = KittyRecovery::new(resources);
        let mut session = session(FakeTerminalIo::default());
        assert_eq!(recovery.write_pending(&mut session), Ok(1));
        let sent = recovery
            .lookup_residency(key, KittyFormat::Rgba)
            .unwrap_or_else(|_| panic!("residency"));
        recovery.set_visible_local(key, false).unwrap_or_else(|_| panic!("hide"));
        assert!(
            recovery
                .lookup_residency(key, KittyFormat::Rgba)
                .unwrap_or_else(|_| panic!("lost residency"))
                .is_lost()
        );
        assert_eq!(recovery.write_pending(&mut session), Ok(1));
        assert_eq!(recovery.residencies().len(), 0);
        recovery.set_visible_local(key, true).unwrap_or_else(|_| panic!("show"));
        assert_eq!(recovery.write_pending(&mut session), Ok(1));
        let current = recovery
            .lookup_residency(key, KittyFormat::Rgba)
            .unwrap_or_else(|_| panic!("current residency"));
        assert_ne!(current.image_id(), sent.image_id());
    }

    #[test]
    fn reconnect_fences_old_placement_and_rebuilds_new_id() {
        let (resources, key) = resource(1, true);
        let mut recovery = KittyRecovery::new(resources);
        let placement = recovery
            .create_placement_local(KittyRecoveryPlacementSpec::new(
                key,
                KittyFormat::Rgba,
                TerminalPlacementGeometry::new(0, 0, 1, 1),
            ))
            .unwrap_or_else(|_| panic!("placement"));
        let old = placement.terminal();
        recovery.reset_for_test().unwrap_or_else(|_| panic!("reset"));
        let current =
            recovery.lookup_placement(placement.id()).unwrap_or_else(|_| panic!("lookup"));
        assert_ne!(old.session_generation(), current.terminal().session_generation());
        assert_eq!(old.id(), current.terminal().id());
        assert!(matches!(recovery.placement_ledger().session_generation(), 1));
    }

    #[test]
    fn backend_error_and_partial_upload_wait_for_reconnect() {
        let (resources, key) = resource(1, true);
        let mut recovery = KittyRecovery::new(resources);
        let image = recovery
            .ensure_residency_local(key, KittyFormat::Rgba)
            .unwrap_or_else(|_| panic!("image"));
        recovery.mark_partial_upload_local(image).unwrap_or_else(|_| panic!("partial"));
        assert_eq!(recovery.state(), KittyRecoveryState::RecoveryPending);
        assert!(matches!(
            recovery.ensure_residency_local(key, KittyFormat::Rgba),
            Err(KittyRecoveryError::InvalidState { .. })
        ));
        recovery.mark_backend_error_local();
        recovery.reset_for_test().unwrap_or_else(|_| panic!("reconnect"));
        assert_eq!(recovery.state(), KittyRecoveryState::Uploading);
    }

    #[test]
    fn partial_terminal_write_is_retryable_only_after_reset() {
        let (resources, key) = resource(1, true);
        let mut recovery = KittyRecovery::new(resources);
        recovery.ensure_residency_local(key, KittyFormat::Rgba).unwrap_or_else(|_| panic!("image"));
        recovery.reset_for_test().unwrap_or_else(|_| panic!("reset"));
        let mut io = FakeTerminalIo::default();
        io.fail_after_bytes(8, crate::TerminalIoError::Failed);
        let mut session = session_at(io, 1);
        assert!(recovery.write_next(&mut session).is_err());
        assert_eq!(recovery.state(), KittyRecoveryState::RecoveryPending);
        assert!(
            recovery
                .residencies()
                .lookup(crate::TerminalImageResidencyKey::new(key, KittyFormat::Rgba))
                .unwrap_or_else(|_| panic!("residency"))
                .is_lost()
        );
        recovery.reset_for_test().unwrap_or_else(|_| panic!("reconnect"));
        assert_eq!(recovery.state(), KittyRecoveryState::Uploading);
    }

    #[test]
    fn partial_non_final_transfer_fences_the_session() {
        let mut resources = GraphicsResourceLedger::new();
        let bytes = vec![3_u8; 2_000];
        let key = resources
            .insert(GraphicsResourceInput::new(
                GraphicsResourceId::new(1).unwrap_or_else(|_| panic!("resource id")),
                GraphicsResourceKind::Media,
                GraphicsEncoding::RawRgba,
                20,
                25,
                &bytes,
            ))
            .unwrap_or_else(|_| panic!("resource"));
        resources.set_visible(key, true).unwrap_or_else(|_| panic!("visible"));
        let limits = KittyRecoveryLimits::with_bounds(4, 4_000)
            .and_then(|limits| limits.with_transfer(TransferLimits::new(4, 2_000)))
            .unwrap_or_else(|_| panic!("limits"));
        let mut recovery =
            KittyRecovery::with_limits(resources, limits).unwrap_or_else(|_| panic!("recovery"));
        recovery.ensure_residency_local(key, KittyFormat::Rgba).unwrap_or_else(|_| panic!("image"));
        recovery.reset_for_test().unwrap_or_else(|_| panic!("reset"));
        let mut io = FakeTerminalIo::default();
        io.fail_after_bytes(100, crate::TerminalIoError::Failed);
        let mut session = session_at(io, 1);
        let result = recovery.write_next(&mut session);
        assert!(result.is_err(), "result={result:?}, bytes={}", session.io().output().len());
        assert_eq!(session.write_frame(b"later"), Err(crate::SessionError::OutputFenced));
    }

    #[test]
    fn action_bound_is_checked_before_transfer_framing() {
        let mut resources = GraphicsResourceLedger::new();
        let bytes = vec![3_u8; 2_000];
        let key = resources
            .insert(GraphicsResourceInput::new(
                GraphicsResourceId::new(1).unwrap_or_else(|_| panic!("resource id")),
                GraphicsResourceKind::Media,
                GraphicsEncoding::RawRgba,
                20,
                25,
                &bytes,
            ))
            .unwrap_or_else(|_| panic!("resource"));
        resources.set_visible(key, true).unwrap_or_else(|_| panic!("visible"));
        let limits = KittyRecoveryLimits::with_bounds(4, 4)
            .and_then(|limits| limits.with_transfer(TransferLimits::new(4, 2_000)))
            .unwrap_or_else(|_| panic!("limits"));
        let mut recovery =
            KittyRecovery::with_limits(resources, limits).unwrap_or_else(|_| panic!("recovery"));
        recovery.reset_for_test().unwrap_or_else(|_| panic!("reset"));
        let mut session = session_at(FakeTerminalIo::default(), 1);
        assert!(matches!(
            recovery.write_next(&mut session),
            Err(KittyRecoveryError::ActionLimitExceeded { .. })
        ));
        assert!(session.io().output().is_empty());
        assert_eq!(recovery.residencies().stats().unknown, 1);
    }

    #[test]
    fn mismatched_route_witness_fails_before_upload_or_close() {
        let (resources, key) = resource(1, true);
        let mut recovery = KittyRecovery::new(resources);
        let mut session = session(FakeTerminalIo::default());
        let witness = ProbeGeneration::new(0, "other-route").unwrap_or_else(|_| panic!("witness"));
        session.reconnect_probes(witness, 0).unwrap_or_else(|_| panic!("reconnect"));
        assert!(matches!(
            recovery.ensure_residency(&session, key, KittyFormat::Rgba),
            Err(KittyRecoveryError::SessionMismatch { .. })
        ));
        assert_eq!(recovery.residencies().len(), 0);
        assert!(matches!(
            recovery.close_with_session(&mut session),
            Err(KittyRecoveryError::SessionMismatch { .. })
        ));
        assert_ne!(recovery.state(), KittyRecoveryState::Closed);
    }

    #[test]
    fn kitty_format_mismatch_is_rejected_before_residency_or_placement_mutation() {
        let (resources, key) = resource(1, false);
        let mut recovery = KittyRecovery::new(resources);
        assert!(matches!(
            recovery.ensure_residency_local(key, KittyFormat::Rgb),
            Err(KittyRecoveryError::FormatMismatch { .. })
        ));
        assert_eq!(recovery.residencies().len(), 0);
        assert!(matches!(
            recovery.create_placement_local(KittyRecoveryPlacementSpec::new(
                key,
                KittyFormat::Rgb,
                TerminalPlacementGeometry::new(0, 0, 1, 1),
            )),
            Err(KittyRecoveryError::FormatMismatch { .. })
        ));
        assert_eq!(recovery.residencies().len(), 0);
        assert!(
            recovery
                .lookup_placement(KittyRecoveryPlacementId::new(1).unwrap_or_else(|| panic!("id")))
                .is_err()
        );
    }

    #[test]
    fn premature_ack_is_nonmutating_until_exact_frame_write() {
        let (resources, key) = resource(1, false);
        let mut recovery = KittyRecovery::new(resources);
        let image = recovery
            .ensure_residency_local(key, KittyFormat::Rgba)
            .unwrap_or_else(|_| panic!("image"));
        let session = session(FakeTerminalIo::default());
        assert!(matches!(
            recovery.confirm_residency(&session, image),
            Err(KittyRecoveryError::NotTransmitted { .. })
        ));
        assert!(
            recovery
                .residencies()
                .lookup(crate::TerminalImageResidencyKey::new(key, KittyFormat::Rgba))
                .unwrap_or_else(|_| panic!("residency"))
                .is_unknown()
        );
        let mut session = session;
        assert_eq!(recovery.write_pending(&mut session), Ok(1));
        assert!(recovery.confirm_residency(&session, image).is_ok());
    }

    #[test]
    fn session_reconnect_derives_full_witness_before_rebuild() {
        let (resources, key) = resource(1, true);
        let mut recovery = KittyRecovery::new(resources);
        let mut session = session(FakeTerminalIo::default());
        recovery.bind_session(&session).unwrap_or_else(|_| panic!("bind"));
        let generation =
            ProbeGeneration::new(1, "reconnected").unwrap_or_else(|_| panic!("generation"));
        session.reconnect_probes(generation, 0).unwrap_or_else(|_| panic!("reconnect"));
        recovery.reconnect_session(&session).unwrap_or_else(|_| panic!("recovery reconnect"));
        assert_eq!(recovery.generation().route(), "reconnected");
        assert_eq!(recovery.write_pending(&mut session), Ok(1));
        assert!(recovery.lookup_residency(key, KittyFormat::Rgba).is_ok());
    }

    #[test]
    fn repeated_reconnect_after_success_is_idempotent() {
        let (resources, key) = resource(1, true);
        let mut recovery = KittyRecovery::new(resources);
        let mut session = session(FakeTerminalIo::default());
        recovery.bind_session(&session).unwrap_or_else(|_| panic!("bind"));
        recovery
            .ensure_residency(&session, key, KittyFormat::Rgba)
            .unwrap_or_else(|_| panic!("residency"));
        assert_eq!(recovery.reconnect_session(&session), Ok(()));
        assert_eq!(recovery.write_pending(&mut session), Ok(1));
        assert_eq!(recovery.reconnect_session(&session), Ok(()));
        assert_eq!(recovery.session_generation(), session.probe_generation().session());
    }

    #[test]
    fn replacement_action_bound_fails_before_resource_mutation() {
        let (resources, key) = resource(1, true);
        let limits = KittyRecoveryLimits::with_bounds(4, 1).unwrap_or_else(|_| panic!("limits"));
        let mut recovery =
            KittyRecovery::with_limits(resources, limits).unwrap_or_else(|_| panic!("recovery"));
        recovery
            .create_placement_local(KittyRecoveryPlacementSpec::new(
                key,
                KittyFormat::Rgba,
                TerminalPlacementGeometry::new(0, 0, 1, 1),
            ))
            .unwrap_or_else(|_| panic!("placement"));
        let mut session = session(FakeTerminalIo::default());
        let result = recovery.replace_resource(
            &mut session,
            GraphicsResourceInput::new(
                GraphicsResourceId::new(1).unwrap_or_else(|_| panic!("resource id")),
                GraphicsResourceKind::Media,
                GraphicsEncoding::RawRgba,
                1,
                1,
                &[8, 9, 10, 11],
            ),
        );
        assert!(matches!(result, Err(KittyRecoveryError::ActionLimitExceeded { .. })));
        assert!(recovery.resources().lookup(key).is_ok());
    }

    #[test]
    fn replacement_cleanup_failure_rolls_back_without_exposing_new_generation() {
        let (resources, key) = resource(1, true);
        let mut recovery = KittyRecovery::new(resources);
        let placement = recovery
            .create_placement_local(KittyRecoveryPlacementSpec::new(
                key,
                KittyFormat::Rgba,
                TerminalPlacementGeometry::new(0, 0, 1, 1),
            ))
            .unwrap_or_else(|_| panic!("placement"));
        let mut session = session(FakeTerminalIo::default());
        session.io_mut_for_test().fail_write(crate::TerminalIoError::Failed);
        let input = GraphicsResourceInput::new(
            GraphicsResourceId::new(1).unwrap_or_else(|_| panic!("resource id")),
            GraphicsResourceKind::Media,
            GraphicsEncoding::RawRgba,
            1,
            1,
            &[8, 9, 10, 11],
        );
        assert!(recovery.replace_resource(&mut session, input).is_err());
        assert!(recovery.resources().lookup(key).is_ok());
        assert!(recovery.lookup_placement(placement.id()).is_ok());
        assert_eq!(recovery.residencies().len(), 1);
        let replacement = recovery
            .replace_resource(&mut session, input)
            .unwrap_or_else(|_| panic!("retry replacement"));
        assert_ne!(replacement, key);
        assert!(recovery.lookup_placement(placement.id()).is_ok());
    }

    #[test]
    fn replacement_rejects_exhausted_placement_namespace_before_cleanup() {
        let (resources, key) = resource(1, true);
        let placement_limits = crate::TerminalPlacementLimits::with_bounds(4, 1, 1)
            .unwrap_or_else(|_| panic!("placement limits"));
        let mut recovery = KittyRecovery::with_ledger_limits(
            resources,
            crate::TerminalImageResidencyLimits::default(),
            placement_limits,
            KittyRecoveryLimits::default(),
        )
        .unwrap_or_else(|_| panic!("recovery"));
        let placement = recovery
            .create_placement_local(KittyRecoveryPlacementSpec::new(
                key,
                KittyFormat::Rgba,
                TerminalPlacementGeometry::new(0, 0, 1, 1),
            ))
            .unwrap_or_else(|_| panic!("placement"));
        let old_image = placement.image();
        let mut session = session(FakeTerminalIo::default());
        let input = GraphicsResourceInput::new(
            GraphicsResourceId::new(1).unwrap_or_else(|_| panic!("resource id")),
            GraphicsResourceKind::Media,
            GraphicsEncoding::RawRgba,
            1,
            1,
            &[8, 9, 10, 11],
        );

        let first = recovery.replace_resource(&mut session, input);
        assert!(matches!(
            first,
            Err(KittyRecoveryError::Placement(TerminalPlacementError::IdExhausted))
        ));
        assert!(recovery.resources().lookup(key).is_ok());
        assert_eq!(recovery.lookup_placement(placement.id()), Ok(placement));
        assert_eq!(recovery.lookup_residency(key, KittyFormat::Rgba), Ok(old_image));
        assert!(session.io().output().is_empty());

        let retry = recovery.replace_resource(&mut session, input);
        assert!(matches!(
            retry,
            Err(KittyRecoveryError::Placement(TerminalPlacementError::IdExhausted))
        ));
        assert!(recovery.resources().lookup(key).is_ok());
        assert_eq!(recovery.lookup_placement(placement.id()), Ok(placement));
        assert_eq!(recovery.lookup_residency(key, KittyFormat::Rgba), Ok(old_image));
    }

    #[test]
    fn close_preserves_resources_and_rejects_later_work() {
        let (resources, key) = resource(1, true);
        let mut recovery = KittyRecovery::new(resources);
        recovery.ensure_residency_local(key, KittyFormat::Rgba).unwrap_or_else(|_| panic!("image"));
        let bytes = recovery.resources().bytes(key).unwrap_or_else(|_| panic!("bytes")).to_vec();
        assert_eq!(recovery.abandon_local(), KittyRecoveryCloseOutcome::Closed);
        assert_eq!(recovery.resources().bytes(key), Ok(bytes.as_slice()));
        assert_eq!(recovery.abandon_local(), KittyRecoveryCloseOutcome::AlreadyClosed);
        assert!(matches!(recovery.reset_for_test(), Err(KittyRecoveryError::Closed)));
    }

    #[test]
    fn reset_limit_is_bounded_and_generation_rollback_is_non_destructive() {
        let (resources, key) = resource(1, true);
        let limits = KittyRecoveryLimits::with_bounds(1, 4).unwrap_or_else(|_| panic!("limits"));
        let mut recovery = KittyRecovery::with_ledger_limits(
            resources,
            crate::TerminalImageResidencyLimits::new(4).unwrap_or_else(|_| panic!("images")),
            crate::TerminalPlacementLimits::new(4).unwrap_or_else(|_| panic!("placements")),
            limits,
        )
        .unwrap_or_else(|_| panic!("recovery"));
        recovery.ensure_residency_local(key, KittyFormat::Rgba).unwrap_or_else(|_| panic!("image"));
        assert_eq!(
            recovery.reset_for_generation_local(
                ProbeGeneration::new(0, "0").unwrap_or_else(|_| panic!("generation")),
            ),
            Err(KittyRecoveryError::SessionGenerationRollback { current: 0, requested: 0 })
        );
        recovery.reset_for_test().unwrap_or_else(|_| panic!("reset"));
        assert!(matches!(
            recovery.reset_for_test(),
            Err(KittyRecoveryError::ResetLimitExceeded { .. })
        ));
        assert_eq!(recovery.resources().len(), 1);
    }

    #[test]
    fn close_with_session_emits_cleanup_before_fencing_tokens() {
        let (resources, key) = resource(1, true);
        let mut recovery = KittyRecovery::new(resources);
        recovery.ensure_residency_local(key, KittyFormat::Rgba).unwrap_or_else(|_| panic!("image"));
        let mut session = session_at(FakeTerminalIo::default(), 0);
        assert_eq!(
            recovery.close_with_session(&mut session),
            Ok(KittyRecoveryCloseOutcome::Closed)
        );
        assert!(!session.io().output().is_empty());
        assert_eq!(session.size(), TerminalSize::new(80, 24));
    }

    #[test]
    fn close_cleanup_failure_keeps_close_retryable() {
        let (resources, key) = resource(1, true);
        let mut recovery = KittyRecovery::new(resources);
        let mut session = session(FakeTerminalIo::default());
        recovery.ensure_residency_local(key, KittyFormat::Rgba).unwrap_or_else(|_| panic!("image"));
        session.io_mut_for_test().fail_write(crate::TerminalIoError::Failed);
        assert!(recovery.close_with_session(&mut session).is_err());
        assert_eq!(recovery.state(), KittyRecoveryState::Closing);
        assert_eq!(
            recovery.close_with_session(&mut session),
            Ok(KittyRecoveryCloseOutcome::Closed)
        );
        assert_eq!(recovery.resources().len(), 1);
    }
}
