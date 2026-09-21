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
