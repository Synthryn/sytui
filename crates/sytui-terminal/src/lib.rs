//! Framework-neutral terminal lifecycle primitives.
//!
//! The ordinary terminal lifecycle deliberately does not select an
//! operating-system implementation. Callers inject byte IO and platform
//! operations through [`TerminalIo`] and [`TerminalPlatform`], which keeps
//! lifecycle tests deterministic and keeps Node and rendering concerns outside
//! this crate. The optional [`ChildPty`] owner is the explicit POSIX child
//! process boundary and remains isolated from the parent terminal stream.

mod animation_playback;
mod capabilities;
mod capability_composition;
mod capability_encoding;
mod capability_input;
mod capability_text_geometry;
mod capability_tiers;
mod capability_transfer;
mod child_pty;
mod child_pty_input;
mod child_vt;
mod child_vt_model;
mod child_vt_surface;
mod clock;
mod enhanced_keyboard_probe;
mod events;
mod geometry_probe;
mod graphics_resource;
mod input_probe;
mod io;
mod iterm2_media;
mod key;
mod kitty;
use kitty::animation as kitty_animation;
use kitty::animation::protocol as kitty_animation_protocol;
use kitty::capability::probe as kitty_probe;
use kitty::capability::profile as kitty_profile;
use kitty::command as kitty_command;
use kitty::placement::crop as kitty_crop;
use kitty::placement::delete as kitty_delete;
use kitty::placement::frame as kitty_frame;
use kitty::placement::frame_plan as kitty_frame_plan;
use kitty::placement::geometry as kitty_geometry;
use kitty::placement::stacking as kitty_stacking;
use kitty::recovery as kitty_recovery;
use kitty::transfer::framing as kitty_framing;
use kitty::transfer::payload as kitty_payload;
mod lifecycle;
mod motion;
mod output;
mod platform;
mod probe_coordination;
mod probe_dispatcher;
mod probe_limits;
mod records;
mod route;
mod signals;
mod sixel;
mod synchronized_output_probe;
mod terminal_placement;
mod terminal_residency;

pub use animation_playback::{
    AnimationCacheEvidence, AnimationPlaybackBridge, AnimationPlaybackCacheEvidence,
    AnimationPlaybackDecision, AnimationPlaybackMode, AnimationPlaybackOptions,
    AnimationPlaybackPolicy, AnimationPlaybackReason, KittyAnimationPlaybackBridge,
    KittyAnimationPlaybackFrame, TerminalAnimationPolicy,
};
pub use capabilities::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CapabilityLedger, CapabilitySource, CapabilityState, TerminalCapabilities,
    TerminalCapabilityProbe, TerminalColorDepth, TerminalSize,
};
pub use capability_composition::{
    AnimationFrameCapabilityReason, AnimationId, AnimationLoop, AnimationSpec,
    COMPOSITION_ANIMATION_FRAMES, COMPOSITION_INTERACTIVE_PLACEMENT,
    COMPOSITION_STATIC_COMPOSITION, COMPOSITION_STATIC_MEDIA, Composition, CompositionCapabilities,
    CompositionCapabilityError, CompositionError, CompositionFeature, CompositionId,
    CompositionModel, CompositionPlaceholder, CompositionPlacement, CompositionResult,
    CompositionTier, CropRect, GraphicsOffset, GraphicsPlacement, GraphicsResource,
    GraphicsResourceId, GraphicsResourceKind, GraphicsResourceState,
    KittyAnimationCapabilityContext, KittyAnimationPhysicalCapture, KittyAnimationProfileIdentity,
    MAX_COMPOSITION_ANIMATION_FRAMES, MAX_COMPOSITION_PLACEHOLDER_BYTES,
    MAX_COMPOSITION_PLACEMENTS, MAX_COMPOSITION_RESOURCES, MAX_KITTY_ANIMATION_PROFILE_BYTES,
    Offset, Placeholder, Placement, PlacementAnchor, PlacementCrop, PlacementId, PlacementOffset,
    PlacementSize, PlacementTextLayer, PlacementUpdate, RelativePlacement, ResourceId, ScrollAxis,
    ScrollBinding, TextLayer, sha256_hex,
};
pub use capability_encoding::{
    DimensionAxis, GraphicsCapabilityError, GraphicsCapabilityProfile, GraphicsCompression,
    GraphicsDimensions, GraphicsEncoding, GraphicsPayload, GraphicsPayloadDeclaration,
    GraphicsPayloadError, MAX_GRAPHICS_DIMENSION, MAX_GRAPHICS_PAYLOAD_BYTES, MAX_GRAPHICS_PIXELS,
};
pub use capability_input::{
    INPUT_BRACKETED_PASTE, INPUT_FOCUS, INPUT_KEYBOARD_ALTERNATES, INPUT_KEYBOARD_ASSOCIATED_TEXT,
    INPUT_KEYBOARD_BASE_CODE, INPUT_KEYBOARD_BASE_LAYOUT, INPUT_KEYBOARD_CLASSIC,
    INPUT_KEYBOARD_CSI_U, INPUT_KEYBOARD_HYPER, INPUT_KEYBOARD_KITTY, INPUT_KEYBOARD_MODIFIERS,
    INPUT_KEYBOARD_PRESS, INPUT_KEYBOARD_RELEASE, INPUT_KEYBOARD_REPEAT, INPUT_KEYBOARD_SUPER,
    INPUT_KEYBOARD_TEXT, INPUT_MOUSE_CELL, INPUT_MOUSE_CLASSIC, INPUT_MOUSE_MOTION,
    INPUT_MOUSE_PIXEL, InputCapabilities, InputCapabilityError, KeyPhaseCapabilities,
    KeyboardCapabilities, KeyboardFlags, KeyboardPhaseCapabilities, KeyboardProtocol,
    KeyboardProtocolVersion, KeyboardVersion, MouseCapabilities, MouseProtocol,
    TerminalInputCapabilities,
};
pub use capability_text_geometry::{
    CELL_DIMENSIONS_FEATURE, COLOR_DEPTH_FEATURE, CellDimensions, GeometryConfidence,
    NATIVE_TEXT_ALIGNMENT_FEATURE, SYNCHRONIZED_OUTPUT_FEATURE, TerminalTextGeometryCapabilities,
    TerminalTextGeometryDeclaration, TerminalTextGeometryObservation, WINDOW_PIXELS_FEATURE,
    WindowPixels,
};
pub use capability_tiers::{
    CapabilityTier, DowngradeReason, DowngradeReasonCode, RenderTier, TerminalTier, TierDecision,
    TierEvaluation, TierEvidence, TierFailureCode, TierPolicy, TierReason, TierResolution,
    TierSelection, resolve_tier, select_tier,
};
pub use capability_transfer::{
    MAX_TRANSFER_CHUNK_BYTES, MAX_TRANSFER_PAYLOAD_BYTES, TransferCapabilities, TransferCapability,
    TransferCapabilityObservation, TransferLimits, TransferMedia, TransferReplyExpectation,
    TransferRoute, TransferRouteEvidence,
};
#[cfg(unix)]
pub use child_pty::PosixChildPtySpawner;
pub use child_pty::{
    ChildPty, ChildPtyCommand, ChildPtyError, ChildPtyExit, ChildPtyKiller, ChildPtyLimits,
    ChildPtyOptions, ChildPtyParts, ChildPtyPoll, ChildPtyProcess, ChildPtyReader,
    ChildPtyReaderControl, ChildPtyResizer, ChildPtySession, ChildPtySnapshot, ChildPtySpawner,
    ChildPtyState, ChildPtyStopReason, DEFAULT_CHILD_PTY_MAX_BUFFERED_OUTPUT_BYTES,
    DEFAULT_CHILD_PTY_MAX_INPUT_BYTES, DEFAULT_CHILD_PTY_MAX_OUTPUT_BYTES,
    DEFAULT_CHILD_PTY_READ_BYTES, MAX_CHILD_PTY_ARGUMENT_BYTES, MAX_CHILD_PTY_ARGUMENTS,
    MAX_CHILD_PTY_BUFFERED_OUTPUT_BYTES, MAX_CHILD_PTY_DIAGNOSTICS, MAX_CHILD_PTY_EXECUTABLE_BYTES,
    MAX_CHILD_PTY_INPUT_BYTES, MAX_CHILD_PTY_INTERRUPTED_WRITES, MAX_CHILD_PTY_OUTPUT_BYTES,
    MAX_CHILD_PTY_READ_BYTES,
};
pub use child_pty_input::{
    CHILD_PTY_PRIMARY_POINTER_ID, ChildPtyInputBridge, ChildPtyInputError, ChildPtyInputRecord,
    ChildPtyInputSession, DEFAULT_CHILD_PTY_INPUT_RECORD_BYTES, MAX_CHILD_PTY_INPUT_RECORD_BYTES,
    MAX_CHILD_PTY_POINTER_CAPTURES,
};
pub use child_vt::{
    ChildVt, ChildVtControl, ChildVtControlFamily, ChildVtCursor, ChildVtDiagnostic,
    ChildVtDiagnosticKind, ChildVtErase, ChildVtError, ChildVtFeed, ChildVtLimit, ChildVtLimits,
    ChildVtMode, ChildVtOp, ChildVtOperation, ChildVtParseResult, ChildVtParser,
    ChildVtParserState, ChildVtStyle, DEFAULT_CHILD_VT_MAX_ESCAPE_BYTES,
    DEFAULT_CHILD_VT_MAX_INPUT_BYTES, DEFAULT_CHILD_VT_MAX_OPERATIONS,
    DEFAULT_CHILD_VT_MAX_PARAM_VALUE, DEFAULT_CHILD_VT_MAX_PARAMS, DEFAULT_CHILD_VT_MAX_TEXT_BYTES,
    parse_child_vt,
};
pub use child_vt_model::{
    ChildVtCell, ChildVtCellFrame, ChildVtCellModel, ChildVtCellModelLimits, ChildVtCellRole,
    ChildVtCursorPosition, ChildVtCursorState, ChildVtFrame, ChildVtGrid, ChildVtModel,
    ChildVtModelError, ChildVtModelLimits, ChildVtScreen, ChildVtScreenKind, ChildVtStyleId,
    DEFAULT_CHILD_VT_COLUMNS, DEFAULT_CHILD_VT_MAX_BYTES, DEFAULT_CHILD_VT_MAX_CELLS,
    DEFAULT_CHILD_VT_MAX_SCROLLBACK, DEFAULT_CHILD_VT_MAX_STYLES, DEFAULT_CHILD_VT_ROWS,
    MAX_CHILD_VT_BYTES, MAX_CHILD_VT_CELLS, MAX_CHILD_VT_COLUMNS, MAX_CHILD_VT_MODES,
    MAX_CHILD_VT_OPERATIONS, MAX_CHILD_VT_ROWS, MAX_CHILD_VT_SCROLLBACK, MAX_CHILD_VT_STYLE_PARAMS,
    MAX_CHILD_VT_STYLES, MAX_CHILD_VT_TEXT_BYTES,
};
pub use child_vt_surface::{
    AnsiCellSurfaceBridge, CHILD_VT_SURFACE_ERROR_CONTRACT_REVISION,
    CHILD_VT_SURFACE_ERROR_REVISION, ChildVtEmbedding, ChildVtInput, ChildVtSurface,
    ChildVtSurfaceError, ChildVtSurfaceErrorKind, ChildVtSurfaceFrame, ChildVtSurfaceLimits,
    ChildVtSurfaceOperation, ChildVtSurfaceRect, ChildVtSurfaceState, ChildVtSurfaceUpdate,
    DEFAULT_CHILD_VT_SURFACE_INPUT_BYTES, DEFAULT_CHILD_VT_SURFACE_REGION_CELLS,
    MAX_CHILD_VT_SURFACE_INPUT_BYTES, MAX_CHILD_VT_SURFACE_REGION_CELLS,
};
pub use clock::animation::{
    AnimationError, AnimationFrame, AnimationFrameRequest, AnimationHandle, AnimationScheduler,
    AnimationStartRequest, AnimationTime, CONSTRAINED_ROUTE_FRAME_INTERVAL_MS,
    DEFAULT_ANIMATION_DEADLINE_ENTRIES,
};
pub use clock::{Deadline, DeadlineError, DeadlineKind, DeadlineScheduler, MonotonicClock};
pub use enhanced_keyboard_probe::{
    DEFAULT_ENHANCED_KEYBOARD_PROBE_DEADLINE_MS, DEFAULT_KEYBOARD_PROBE_DEADLINE_MS,
    ENHANCED_KEYBOARD_PROBE_NAME, ENHANCED_KEYBOARD_QUERY, EnhancedKeyboardCapabilities,
    EnhancedKeyboardProbe, EnhancedKeyboardProbeError, EnhancedKeyboardProbeReply,
    EnhancedKeyboardProbeRequest, EnhancedKeyboardProbeStart, EnhancedKeyboardProbeStatus,
    KEYBOARD_PROBE_NAME, KEYBOARD_PROBE_REQUEST, KITTY_KEYBOARD_CANCEL, KITTY_KEYBOARD_DISABLE,
    KITTY_KEYBOARD_ENABLE, KITTY_KEYBOARD_POP, KITTY_KEYBOARD_PROBE_QUERY,
    KITTY_KEYBOARD_PROBE_REQUEST, KITTY_KEYBOARD_QUERY, KITTY_KEYBOARD_RESET,
    KITTY_KEYBOARD_RESTORE, KeyboardModeRestoration, KeyboardProbe, KeyboardProbeCapabilities,
    KeyboardProbeError, KeyboardProbeEvent, KeyboardProbeReply, KeyboardProbeRequest,
    KeyboardProbeStart, KeyboardProbeStatus, MAX_KEYBOARD_PROBE_QUERY_BYTES,
    MAX_KEYBOARD_PROBE_REPLY_BYTES, MAX_KEYBOARD_RESTORATION_QUERIES, encode_keyboard_flags,
    keyboard_probe_query, kitty_keyboard_disable, kitty_keyboard_enable, kitty_keyboard_query,
    kitty_keyboard_reset, parse_keyboard_probe_payload, parse_keyboard_probe_reply,
    parse_keyboard_probe_reply_payload, parse_keyboard_reply, parse_keyboard_reply_payload,
    parse_kitty_keyboard_reply,
};
pub use events::{AssembledInput, EventAssemblyError, TerminalEventAssembler};
pub use geometry_probe::{
    CELL_DIMENSIONS_QUERY, CELL_DIMENSIONS_REPORT, DEFAULT_GEOMETRY_DEADLINE_MS, GeometryDiscovery,
    GeometryProbe, GeometryProbeError, GeometryProbeEvent, GeometryProbeKind, GeometryReport,
    GeometryReportError, GeometrySnapshot, MAX_GEOMETRY_REPORT_BYTES, TerminalGeometryProbe,
    WINDOW_PIXELS_QUERY, WINDOW_PIXELS_REPORT,
};
pub use graphics_resource::{
    GRAPHICS_CONTENT_HASH_BYTES, GraphicsContentHash, GraphicsResourceArithmetic,
    GraphicsResourceError, GraphicsResourceErrorKind, GraphicsResourceGeneration,
    GraphicsResourceInput, GraphicsResourceKey, GraphicsResourceLedger,
    GraphicsResourceLedgerStats, GraphicsResourceLimit, GraphicsResourceLimits,
    GraphicsResourceMetadata, MAX_GRAPHICS_RESOURCE_BYTES, MAX_GRAPHICS_RESOURCE_COUNT,
    MAX_GRAPHICS_RESOURCE_DIMENSION, MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES,
    MAX_GRAPHICS_RESOURCE_PIXELS,
};
pub use input_probe::{
    BRACKETED_PASTE_MODE_DISABLE, BRACKETED_PASTE_MODE_ENABLE, BRACKETED_PASTE_MODE_QUERY,
    DEFAULT_INPUT_PROBE_DEADLINE_MS, FOCUS_MODE_DISABLE, FOCUS_MODE_ENABLE, FOCUS_MODE_QUERY,
    InputCapabilityKind, InputCapabilityProbe, InputModePriorState, InputModeState, InputProbe,
    InputProbeError, InputProbeEvent, InputProbeKind, MOUSE_CELL_MODE_DISABLE,
    MOUSE_CELL_MODE_ENABLE, MOUSE_CELL_MODE_QUERY, MOUSE_MOTION_MODE_DISABLE,
    MOUSE_MOTION_MODE_ENABLE, MOUSE_MOTION_MODE_QUERY, MOUSE_PIXEL_MODE_CONTROL,
    MOUSE_PIXEL_MODE_DISABLE, MOUSE_PIXEL_MODE_ENABLE, MOUSE_PIXEL_MODE_QUERY,
    TerminalInputCapabilityProbe, TerminalInputProbe,
};
pub use io::{PlatformError, TerminalIo, TerminalIoError, TerminalPlatform};
pub use iterm2_media::{
    DEFAULT_ITERM2_PLACEHOLDER, ITERM2_OSC_PREFIX, ITERM2_OSC_TERMINATOR, Iterm2CellFallback,
    Iterm2InlineFrame, Iterm2MediaBackend, Iterm2MediaError, Iterm2MediaErrorKind,
    Iterm2MediaFrame, Iterm2MediaRender, Iterm2PngErrorKind, Iterm2PngMetadata,
    MAX_ITERM2_DECODED_BYTES, MAX_ITERM2_DIMENSION, MAX_ITERM2_METADATA_BYTES,
    MAX_ITERM2_NAME_BYTES, MAX_ITERM2_OUTPUT_BYTES, MAX_ITERM2_PAYLOAD_BYTES,
    MAX_ITERM2_PLACEHOLDER_BYTES, MAX_ITERM2_PNG_CHUNKS, MAX_ITERM2_PNG_METADATA_BYTES,
    encode_iterm2_media, write_iterm2_media,
};
pub use key::{
    CompositionPhase, DEFAULT_MAX_EVENTS_PER_FEED, DEFAULT_MAX_INPUT_BYTES,
    DEFAULT_SEQUENCE_TIMEOUT_MS, InputControlKind, InputErrorClass, InputErrorCode, InputEvent,
    InputFeedResult, InputParser, InputParserError, InputParserLimits, InputParserState,
    InputReplyKind, InputStringKind, Key, KeyEvent, KeyParseError, MAX_INPUT_BUFFER_BYTES,
    TerminalInputEvent, parse_key,
};
pub use kitty_animation::{
    KittyAnimationBridge, KittyAnimationComposition, KittyAnimationError, KittyAnimationErrorKind,
    KittyAnimationFallback, KittyAnimationFrameInput, KittyAnimationFramePlan,
    KittyAnimationFrameResult, KittyAnimationLowerer, KittyAnimationRect,
    KittyAnimationResidencyErrorKind, KittyAnimationResourceErrorKind, KittyAnimationTerminalError,
    MAX_KITTY_ANIMATION_FRAME_BYTES, MAX_KITTY_ANIMATION_OUTPUT_BYTES,
};
pub use kitty_command::{
    KITTY_APC_PREFIX, KITTY_APC_TERMINATOR, KittyAction, KittyCommand, KittyCommandAction,
    KittyCommandBuilder, KittyCommandError, KittyCommandField, KittyCommandQuiet,
    KittyCursorMovement, KittyDeleteTarget, KittyField, KittyFormat, KittyGraphicsCommand,
    KittyGraphicsCommandEncoder, KittyGraphicsId, KittyGraphicsPayloadDeclaration, KittyId,
    KittyImageId, KittyImageNumber, KittyPayloadDeclaration, KittyPlacementId, KittyQuiet,
    KittyReplyPolicy, KittyTransmission, MAX_KITTY_APC_BYTES, MAX_KITTY_COMMAND_BYTES,
    MAX_KITTY_COMMAND_FIELDS, MAX_KITTY_CONTROL_BYTES, MAX_KITTY_CONTROL_DATA_BYTES,
    MAX_KITTY_ENVELOPE_BYTES, MAX_KITTY_FIELD_BYTES, MAX_KITTY_FIELD_VALUE_BYTES,
    MAX_KITTY_PAYLOAD_BYTES, encode_kitty_command,
};
pub use kitty_frame::{
    KittyFrame, KittyFrameEnvelope, SYNCHRONIZED_OUTPUT_END, SYNCHRONIZED_OUTPUT_START,
};
pub use kitty_frame_plan::{
    DEFAULT_KITTY_NEAR_VISIBLE_CELLS, KittyFrameBridge, KittyFrameGeometry, KittyFramePlacement,
    KittyFramePlan, KittyFramePlanError, KittyFramePlanErrorKind, KittyFrameResource,
    MAX_KITTY_ENCODED_BYTES, MAX_KITTY_FRAME_OUTPUT_BYTES, MAX_KITTY_IN_FLIGHT_UPLOADS,
};
pub use kitty_framing::{
    KittyBase64Framer, KittyFramingError, KittyTransferFrame, KittyTransferFramer,
    MAX_KITTY_BASE64_CHUNK_BYTES, MAX_KITTY_CHUNK_BYTES, encode_kitty_transfer,
    frame_kitty_payload, write_kitty_transfer,
};
pub use kitty_payload::{
    KittyPayloadArithmetic, KittyPayloadError, KittyPayloadErrorKind, KittyPayloadMetadata,
    KittyTransferPayload, MAX_KITTY_TRANSFER_PAYLOAD_BYTES,
};
pub use kitty_probe::{
    DEFAULT_KITTY_PROBE_DEADLINE_MS, DeviceAttributesReply, KITTY_DEVICE_ATTRIBUTES_QUERY,
    KITTY_GRAPHICS_QUERY, KITTY_GRAPHICS_QUERY_ID, KITTY_GRAPHICS_QUERY_PAYLOAD, KITTY_PROBE_QUERY,
    KITTY_QUERY, KITTY_RGBA_GRAPHICS_QUERY, KITTY_RGBA_GRAPHICS_QUERY_ID,
    KITTY_RGBA_GRAPHICS_QUERY_PAYLOAD, KITTY_RGBA_PROBE_QUERY, KittyDeviceAttributes,
    KittyGraphicsCapabilities, KittyGraphicsProbe, KittyGraphicsProbeResult, KittyGraphicsReply,
    KittyProbe, KittyProbeCapabilities, KittyProbeError, KittyProbeId, KittyProbeIdAllocator,
    KittyProbeReply, KittyProbeRequest, KittyProbeResult, KittyProbeStart, KittyProbeStatus,
    KittyQueryId, KittyQueryIdAllocator, MAX_KITTY_DA_FIELDS, MAX_KITTY_QUERY_BYTES,
    MAX_KITTY_REPLY_BYTES, is_device_attributes, kitty_graphics_query, kitty_probe_query,
    kitty_probe_query_for_encoding, kitty_probe_query_with_reply_policy, parse_device_attributes,
    parse_kitty_graphics_reply, parse_kitty_reply, parse_kitty_reply_payload,
};
pub use kitty_profile::{KittyStaticFeature, KittyStaticProfile};
pub use kitty_recovery::{
    DEFAULT_KITTY_RECOVERY_ACTIONS, DEFAULT_KITTY_RECOVERY_RESETS, KittyRecovery,
    KittyRecoveryCloseOutcome, KittyRecoveryCoordinator, KittyRecoveryError,
    KittyRecoveryErrorKind, KittyRecoveryLimit, KittyRecoveryLimits, KittyRecoveryOperation,
    KittyRecoveryPlacement, KittyRecoveryPlacementId, KittyRecoveryPlacementIntent,
    KittyRecoveryPlacementSpec, KittyRecoveryState, KittyRecoveryStats, MAX_KITTY_RECOVERY_ACTIONS,
    MAX_KITTY_RECOVERY_FRAMES, MAX_KITTY_RECOVERY_RESETS, RecoveryPlacementId,
    TerminalGraphicsRecovery,
};
pub use kitty_stacking::{
    CellBackgroundDecision, CellBackgroundIntent, CellBackgroundProfile,
    CellBackgroundProfileError, CellBackgroundSafeAction, KITTY_Z_INDEX_CELL_BACKGROUND_THRESHOLD,
    KittyCellBackgroundContext, KittyCellBackgroundDecision, KittyCellBackgroundIntent,
    KittyCellBackgroundProfile, KittyCellBackgroundProfileError, KittyCellBackgroundPromotion,
    KittyCellBackgroundPromotionReason, KittyCellBackgroundSafeAction, KittyRasterPromotion,
    KittyRasterPromotionReason, KittyStackingBounds, KittyStackingEntry, KittyStackingError,
    KittyStackingErrorKind, KittyStackingKey, KittyStackingKind, KittyStackingPlan,
    MAX_KITTY_CELL_BACKGROUND_PROFILE_BYTES, MAX_KITTY_STACKING_COMPARISONS,
    MAX_KITTY_STACKING_ENTRIES, MAX_KITTY_STACKING_PROMOTION_REFERENCES,
    NativeCellBackgroundIntent, NativeCellBackgroundProfile, lower_cell_background,
    lower_cell_background_z, lower_kitty_stacking, lower_kitty_stacking_with_cell_background,
    lower_kitty_stacking_with_profile, resolve_cell_background,
};
pub use lifecycle::{
    LifecycleState, OpenError, Operation, RestoreError, RestoreIntent, RestoreOutcome,
    SessionError, TerminalSession, WritePolicy, WriteReceipt,
};
pub use motion::{
    DEFAULT_MOTION_DEADLINE_ENTRIES, MAX_MOTION_TRANSITION_PROPERTIES, MOTION_FRAME_INTERVAL_MS,
    MotionCommitResult, MotionFrame, MotionHandle, MotionOwner, MotionOwnerError, MotionStart,
    MotionStartRequest, MotionTransitionValue,
};
pub use platform::{
    PhysicalTerminal, PhysicalTerminalIo, PhysicalTerminalPlatform, TerminalAdapterError,
    TerminalObservation, TerminalRoute,
};
pub use probe_coordination::{
    AsyncProbeCoordinator, ProbeCoordinationError, ProbeEvent, ProbeGeneration, ProbeMatcher,
    ProbeSpec, ProbeStart,
};
pub use probe_dispatcher::{
    ProbeAdapter, ProbeDispatcher, ProbeEventSink, ProbeInputKind, ProbeObservationKind,
    ProbeOwnershipSnapshot, ProbeSubmission, SessionProbeDispatcher,
};
pub use probe_limits::{
    DEFAULT_MAX_DEADLINE_MS, DEFAULT_MAX_DIAGNOSTIC_BYTES, DEFAULT_MAX_DIAGNOSTICS,
    DEFAULT_MAX_IMAGE_QUERY_BYTES, DEFAULT_MAX_OUTSTANDING_PROBES, DEFAULT_MAX_QUERY_BYTES,
    DEFAULT_MAX_REPLY_BYTES, DEFAULT_MAX_REPLY_FIELDS, DEFAULT_MAX_RETRIES,
    DEFAULT_MAX_STARTUP_BUDGET_MS, DEFAULT_MAX_STARTUP_PROBES, DEFAULT_MAX_STARTUP_REPLY_BYTES,
    DiagnosticRetention, ProbeCoordinator, ProbeLimitError, ProbeLimitKind, ProbeLimits, ProbeMode,
    ProbeRequest, ProbeToken, StartupBudget,
};
pub use records::{
    MouseAction, MouseButton, MouseCoordinateSpace, MouseCoordinateUnit, MouseEncoding, MouseEvent,
    MouseReportEncoding, RecordParseError, parse_mouse, parse_mouse_with_encoding, parse_resize,
};
pub use route::{
    CAPABILITY_IMAGES, DEFAULT_SCREEN_FOOTER_HEIGHT, MAX_TERMINAL_ROUTE_HOPS, PlacementResidency,
    ScreenMode, TerminalGraphicsCapabilities, TerminalRouteCapabilities, TerminalRouteError,
    TerminalRouteHop, TerminalRouteHopKind, TerminalRouteMetadata, TerminalRouteSession,
    TerminalRouteStack, TerminalScreenGeometry, TerminalScreenMode,
};
pub use signals::{
    SignalController, SignalError, SignalPlan, SignalState, SignalTransition, TerminalSignal,
};
pub use sixel::{
    MAX_SIXEL_DIMENSION, MAX_SIXEL_ENCODED_BYTES, MAX_SIXEL_FALLBACK_BYTES,
    MAX_SIXEL_PALETTE_ENTRIES, MAX_SIXEL_PIXELS, MAX_SIXEL_WORK, SixelCapabilities,
    SixelCapabilityProfile, SixelClearAuthority, SixelEncoder, SixelError, SixelErrorKind,
    SixelImageRegion, SixelOwnerId, SixelPlacement, SixelRegion, SixelRender, SixelRenderPath,
    SixelViewport,
};
pub use synchronized_output_probe::{
    ProbeEventApplier, SYNCHRONIZED_OUTPUT_PROBE_DEADLINE_MS, SYNCHRONIZED_OUTPUT_PROBE_NAME,
    SYNCHRONIZED_OUTPUT_PROBE_REQUEST, SYNCHRONIZED_OUTPUT_QUERY,
    SYNCHRONIZED_OUTPUT_REPLY_COMMAND, SYNCHRONIZED_OUTPUT_REPLY_PREFIX,
    SYNCHRONIZED_OUTPUT_ROUTE_FEATURE, SynchronizedOutputCapability, SynchronizedOutputProbe,
    SynchronizedOutputRouteEvidence, parse_synchronized_output_reply,
};
pub use sytui_protocol::KeyPhase;
pub use terminal_placement::{
    DEFAULT_TERMINAL_PLACEMENT_ID, MAX_TERMINAL_PLACEMENT_ID, MAX_TERMINAL_PLACEMENTS,
    TerminalPlacement, TerminalPlacementError, TerminalPlacementErrorKind,
    TerminalPlacementGeometry, TerminalPlacementLedger, TerminalPlacementLedgerStats,
    TerminalPlacementLimit, TerminalPlacementLimits, TerminalPlacementSpec,
    TerminalPlacementUpdate,
};
pub use terminal_residency::{
    DEFAULT_TERMINAL_IMAGE_ID, GraphicsResidencyLedger, MAX_TERMINAL_IMAGE_ID,
    MAX_TERMINAL_IMAGE_RESIDENCIES, MAX_TERMINAL_RESIDENCIES, TerminalImageFormat, TerminalImageId,
    TerminalImageResidency, TerminalImageResidencyError, TerminalImageResidencyErrorKind,
    TerminalImageResidencyKey, TerminalImageResidencyLedger, TerminalImageResidencyLedgerStats,
    TerminalImageResidencyLimit, TerminalImageResidencyLimits, TerminalImageResidencyState,
};

/// Bytes read from a terminal input stream before parser interpretation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ByteInput(Vec<u8>);

impl ByteInput {
    /// Creates an input record from owned bytes.
    #[must_use]
    pub fn new(bytes: impl Into<Vec<u8>>) -> Self {
        Self(bytes.into())
    }

    /// Returns the bytes without transferring ownership.
    #[must_use]
    pub fn as_slice(&self) -> &[u8] {
        &self.0
    }

    /// Transfers ownership of the input bytes to the caller.
    #[must_use]
    pub fn into_inner(self) -> Vec<u8> {
        self.0
    }

    /// Returns whether this record contains no bytes.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// Returns the number of bytes in this record.
    #[must_use]
    pub fn len(&self) -> usize {
        self.0.len()
    }
}

/// A typed terminal resize record.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Resize {
    /// Number of columns in the terminal viewport.
    pub columns: u16,
    /// Number of rows in the terminal viewport.
    pub rows: u16,
}

impl Resize {
    /// Creates a resize record.
    #[must_use]
    pub const fn new(columns: u16, rows: u16) -> Self {
        Self { columns, rows }
    }

    /// Converts this record to the platform-independent terminal size type.
    #[must_use]
    pub const fn size(self) -> TerminalSize {
        TerminalSize::new(self.columns, self.rows)
    }
}

/// Test-only injected IO implementations.
#[cfg(any(test, feature = "fake-io"))]
pub mod testing;

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::testing::{FakePlatformOperation, FakeTerminalIo, FakeTerminalPlatform};
    use super::{
        CapabilityEvidence, Key, LifecycleState, OpenError, PlatformError, ProbeMode, ProbeRequest,
        RestoreOutcome, SessionError, TerminalCapabilities, TerminalCapabilityProbe,
        TerminalColorDepth, TerminalIoError, TerminalPlatform, TerminalScreenMode, TerminalSession,
        TerminalSize, WritePolicy, WriteReceipt,
    };

    #[derive(Debug)]
    struct RecordingPlatform {
        inner: FakeTerminalPlatform,
        calls: Arc<Mutex<Vec<FakePlatformOperation>>>,
    }

    impl RecordingPlatform {
        fn new(calls: Arc<Mutex<Vec<FakePlatformOperation>>>) -> Self {
            Self { inner: FakeTerminalPlatform::default(), calls }
        }

        fn record(&self, operation: FakePlatformOperation) {
            if let Ok(mut calls) = self.calls.lock() {
                calls.push(operation);
            }
        }
    }

    impl TerminalPlatform for RecordingPlatform {
        fn capabilities(&self) -> TerminalCapabilities {
            self.inner.capabilities()
        }

        fn size(&self) -> Result<TerminalSize, PlatformError> {
            self.inner.size()
        }

        fn enable_raw_mode(&mut self) -> Result<(), PlatformError> {
            self.record(FakePlatformOperation::EnableRawMode);
            self.inner.enable_raw_mode()
        }

        fn disable_raw_mode(&mut self) -> Result<(), PlatformError> {
            self.record(FakePlatformOperation::DisableRawMode);
            self.inner.disable_raw_mode()
        }

        fn enter_alternate_screen(&mut self) -> Result<(), PlatformError> {
            self.record(FakePlatformOperation::EnterAlternateScreen);
            self.inner.enter_alternate_screen()
        }

        fn leave_alternate_screen(&mut self) -> Result<(), PlatformError> {
            self.record(FakePlatformOperation::LeaveAlternateScreen);
            self.inner.leave_alternate_screen()
        }
    }

    #[test]
    fn fake_terminal_lifecycle_reads_writes_resizes_and_restores() {
        let mut io = FakeTerminalIo::default();
        io.push_input(b"hello");
        let mut platform = FakeTerminalPlatform::default();
        platform.set_size(TerminalSize::new(100, 30));

        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
        assert_eq!(session.state(), LifecycleState::Active);
        assert_eq!(session.size(), TerminalSize::new(100, 30));
        assert_eq!(session.capabilities(), TerminalCapabilities::supported());
        assert!(session.is_active());
        assert!(session.restore_intent().raw_mode);

        let mut input = [0; 5];
        assert_eq!(session.read(&mut input), Ok(5));
        assert_eq!(&input, b"hello");
        assert_eq!(session.write(b"world"), Ok(5));
        assert_eq!(session.flush(), Ok(()));
        assert_eq!(session.resize(), Ok(TerminalSize::new(100, 30)));
        assert_eq!(session.restore(), Ok(RestoreOutcome::Restored));
        assert_eq!(session.state(), LifecycleState::Restored);
        assert_eq!(session.restore(), Ok(RestoreOutcome::AlreadyRestored));
    }

    #[test]
    fn non_alternate_screen_modes_keep_the_main_buffer_and_reserve_footer_rows() {
        let calls = Arc::new(Mutex::new(Vec::new()));
        let platform = RecordingPlatform::new(Arc::clone(&calls));
        let mut session = TerminalSession::open_with_screen_mode_and_footer_height(
            FakeTerminalIo::default(),
            platform,
            TerminalScreenMode::SplitFooter,
            12,
        )
        .expect("split-footer session opens");

        assert_eq!(session.screen_mode(), TerminalScreenMode::SplitFooter);
        assert_eq!(session.size(), TerminalSize::new(80, 24));
        assert_eq!(session.render_size(), TerminalSize::new(80, 12));
        assert_eq!(session.screen_geometry().render_offset, 12);
        assert!(!session.restore_intent().alternate_screen);
        assert_eq!(
            calls.lock().map_or_else(|_| Vec::new(), |calls| calls.clone()),
            vec![FakePlatformOperation::EnableRawMode]
        );

        session.restore().expect("split-footer session restores");
    }

    #[test]
    fn footer_geometry_caps_to_small_terminal_height() {
        let geometry = crate::TerminalScreenGeometry::new(
            TerminalScreenMode::SplitFooter,
            TerminalSize::new(20, 8),
            12,
        );
        assert_eq!(geometry.render, TerminalSize::new(20, 8));
        assert_eq!(geometry.effective_footer_height, 8);
        assert_eq!(geometry.render_offset, 0);
    }

    #[test]
    fn unknown_probe_evidence_never_guesses_optional_support() {
        let capabilities = TerminalCapabilities::from_probe(TerminalCapabilityProbe::unknown());
        assert_eq!(capabilities, TerminalCapabilities::unavailable());
    }

    #[test]
    fn explicit_probe_evidence_preserves_color_depth_and_features() {
        let capabilities = TerminalCapabilities::from_probe(TerminalCapabilityProbe {
            color_depth: Some(TerminalColorDepth::Ansi256),
            unicode: CapabilityEvidence::Supported,
            keyboard: CapabilityEvidence::Supported,
            cursor: CapabilityEvidence::Supported,
            mouse: CapabilityEvidence::Unsupported,
            bracketed_paste: CapabilityEvidence::Unknown,
            synchronized_output: CapabilityEvidence::Supported,
            alternate_screen: CapabilityEvidence::Supported,
            raw_mode: CapabilityEvidence::Supported,
        });
        assert!(capabilities.color);
        assert_eq!(capabilities.color_depth, TerminalColorDepth::Ansi256);
        assert!(capabilities.unicode);
        assert!(capabilities.keyboard);
        assert!(!capabilities.mouse);
        assert!(!capabilities.bracketed_paste);
    }

    #[test]
    fn zero_terminal_dimensions_fail_before_mode_acquisition() {
        let io = FakeTerminalIo::default();
        let mut platform = FakeTerminalPlatform::default();
        platform.set_size(TerminalSize::new(0, 24));
        let error = match TerminalSession::open(io, platform) {
            Ok(_) => panic!("zero width is unavailable"),
            Err(error) => error,
        };
        assert!(matches!(error, OpenError::InvalidSize(TerminalSize { columns: 0, rows: 24 })));
    }

    #[test]
    fn raw_mode_startup_failure_attempts_immediate_restoration() {
        let calls = Arc::new(Mutex::new(Vec::new()));
        let mut platform = RecordingPlatform::new(Arc::clone(&calls));
        platform.inner.fail_next(FakePlatformOperation::EnableRawMode, PlatformError::Failed);

        let error = TerminalSession::open(FakeTerminalIo::default(), platform)
            .err()
            .expect("raw-mode startup failure is visible");

        assert_eq!(
            error,
            OpenError::RawMode { error: PlatformError::Failed, raw_mode_restore: None }
        );
        assert_eq!(
            calls.lock().map_or_else(|_| Vec::new(), |calls| calls.clone()),
            vec![FakePlatformOperation::EnableRawMode, FakePlatformOperation::DisableRawMode,]
        );
    }

    #[test]
    fn raw_mode_startup_cleanup_failure_is_reported() {
        let calls = Arc::new(Mutex::new(Vec::new()));
        let mut platform = RecordingPlatform::new(Arc::clone(&calls));
        platform.inner.fail_next(FakePlatformOperation::EnableRawMode, PlatformError::Failed);
        platform.inner.fail_next(FakePlatformOperation::DisableRawMode, PlatformError::Failed);

        let error = TerminalSession::open(FakeTerminalIo::default(), platform)
            .err()
            .expect("raw-mode startup failure is visible");

        assert_eq!(
            error,
            OpenError::RawMode {
                error: PlatformError::Failed,
                raw_mode_restore: Some(PlatformError::Failed),
            }
        );
        assert_eq!(
            calls.lock().map_or_else(|_| Vec::new(), |calls| calls.clone()),
            vec![FakePlatformOperation::EnableRawMode, FakePlatformOperation::DisableRawMode,]
        );
    }

    #[test]
    fn alternate_screen_startup_failure_restores_all_acquired_modes() {
        let calls = Arc::new(Mutex::new(Vec::new()));
        let mut platform = RecordingPlatform::new(Arc::clone(&calls));
        platform
            .inner
            .fail_next(FakePlatformOperation::EnterAlternateScreen, PlatformError::Failed);

        let error = TerminalSession::open(FakeTerminalIo::default(), platform)
            .err()
            .expect("alternate-screen startup failure is visible");

        assert!(matches!(
            error,
            OpenError::AlternateScreen {
                error: PlatformError::Failed,
                alternate_screen_restore: None,
                raw_mode_restore: None,
            }
        ));
        assert_eq!(
            calls.lock().map_or_else(|_| Vec::new(), |calls| calls.clone()),
            vec![
                FakePlatformOperation::EnableRawMode,
                FakePlatformOperation::EnterAlternateScreen,
                FakePlatformOperation::LeaveAlternateScreen,
                FakePlatformOperation::DisableRawMode,
            ]
        );
    }

    #[test]
    fn alternate_screen_startup_cleanup_failures_are_reported_together() {
        let calls = Arc::new(Mutex::new(Vec::new()));
        let mut platform = RecordingPlatform::new(Arc::clone(&calls));
        platform
            .inner
            .fail_next(FakePlatformOperation::EnterAlternateScreen, PlatformError::Failed);
        platform
            .inner
            .fail_next(FakePlatformOperation::LeaveAlternateScreen, PlatformError::Failed);
        platform.inner.fail_next(FakePlatformOperation::DisableRawMode, PlatformError::Failed);

        let error = TerminalSession::open(FakeTerminalIo::default(), platform)
            .err()
            .expect("alternate-screen startup failure is visible");

        assert_eq!(
            error,
            OpenError::AlternateScreen {
                error: PlatformError::Failed,
                alternate_screen_restore: Some(PlatformError::Failed),
                raw_mode_restore: Some(PlatformError::Failed),
            }
        );
        assert_eq!(
            calls.lock().map_or_else(|_| Vec::new(), |calls| calls.clone()),
            vec![
                FakePlatformOperation::EnableRawMode,
                FakePlatformOperation::EnterAlternateScreen,
                FakePlatformOperation::LeaveAlternateScreen,
                FakePlatformOperation::DisableRawMode,
            ]
        );
    }

    #[test]
    fn failed_restore_is_explicit_and_retryable() {
        let io = FakeTerminalIo::default();
        let mut platform = FakeTerminalPlatform::default();
        platform.fail_next(FakePlatformOperation::LeaveAlternateScreen, PlatformError::Failed);

        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
        session
            .start_probe(
                ProbeRequest {
                    query_bytes: 1,
                    deadline_ms: 10,
                    max_retries: 0,
                    image_query_bytes: 0,
                },
                0,
            )
            .expect("probe starts");
        let error = session.restore().expect_err("restore failure is visible");
        assert!(error.remaining().alternate_screen);
        assert_eq!(session.state(), LifecycleState::RestorePending);
        assert_eq!(session.outstanding_probes(), 1);
        assert_eq!(session.restore(), Ok(RestoreOutcome::Restored));
        assert_eq!(session.state(), LifecycleState::Restored);
        assert_eq!(session.outstanding_probes(), 0);
    }

    #[test]
    fn session_operations_are_rejected_after_restore() {
        let io = FakeTerminalIo::default();
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
        session.restore().expect("restore succeeds");

        let error = session.write(b"late output").expect_err("closed output is rejected");
        assert_eq!(
            error,
            SessionError::InvalidState {
                operation: super::Operation::Write,
                state: LifecycleState::Restored,
            }
        );
    }

    #[test]
    fn public_probe_boundary_rejects_hostile_query_before_output() {
        let io = FakeTerminalIo::default();
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open_headless(io, platform).expect("headless session");
        let token = session
            .start_probe(
                ProbeRequest {
                    query_bytes: 4,
                    deadline_ms: 10,
                    max_retries: 0,
                    image_query_bytes: 0,
                },
                0,
            )
            .expect("probe starts");
        session.mark_probe_enhanced();
        let hostile = vec![0; 4_097];
        assert!(matches!(session.write_probe_query(token, &hostile), Err(SessionError::Probe(_))));
        assert_eq!(session.probe_mode(), ProbeMode::Cell);
        assert!(session.io().output().is_empty());
        assert_eq!(session.outstanding_probes(), 1);
        session.mark_probe_enhanced();
        assert!(matches!(
            session.admit_probe_reply(token, usize::MAX, 0, 1),
            Err(SessionError::Probe(_))
        ));
        assert_eq!(session.probe_mode(), ProbeMode::Cell);
        session.cancel_probe(token).expect("probe cancellation");
    }

    #[test]
    fn session_admits_bounded_probe_lifecycle_operations_once() {
        let io = FakeTerminalIo::default();
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open_headless(io, platform).expect("headless session");
        let token = session
            .start_probe(
                ProbeRequest {
                    query_bytes: 4,
                    deadline_ms: 10,
                    max_retries: 1,
                    image_query_bytes: 4,
                },
                0,
            )
            .expect("probe starts");
        session.admit_probe_query(token, b"query").expect_err("query exceeds its probe budget");
        session.cancel_probe(token).expect("failed query remains cancellable");

        let token = session
            .start_probe(
                ProbeRequest {
                    query_bytes: 4,
                    deadline_ms: 10,
                    max_retries: 1,
                    image_query_bytes: 4,
                },
                1,
            )
            .expect("second probe starts");
        session.admit_probe_query(token, b"q").expect("query admitted");
        session.admit_probe_image_query(token, b"img").expect("image query admitted");
        session.admit_probe_reply_field(token, 1, 2).expect("parser field admitted");
        session.admit_probe_reply(token, 1, 1, 3).expect("reply admitted");
        session.retry_probe(token, 4).expect("bounded retry admitted");
        session.retain_probe_diagnostic(b"diagnostic").expect("diagnostic admitted");
        assert_eq!(session.drain_probe_diagnostics(), vec![b"diagnostic".to_vec()]);
        session.complete_probe(token).expect("probe completion");
        assert_eq!(session.outstanding_probes(), 0);
    }

    #[test]
    fn restoring_session_closes_probes_and_keeps_cell_mode() {
        let io = FakeTerminalIo::default();
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open_headless(io, platform).expect("headless session");
        let _token = session
            .start_probe(
                ProbeRequest {
                    query_bytes: 1,
                    deadline_ms: 10,
                    max_retries: 0,
                    image_query_bytes: 0,
                },
                0,
            )
            .expect("probe starts");
        session.mark_probe_enhanced();
        session.restore().expect("restore closes probes");
        assert_eq!(session.probe_mode(), ProbeMode::Cell);
        assert_eq!(session.outstanding_probes(), 0);
    }

    #[test]
    fn fake_terminal_writes_frame_and_parses_one_key() {
        let mut io = FakeTerminalIo::default();
        io.push_input(b"\x1b[A");
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

        session.write_frame(b"\x1b[2J\x1b[Hframe\r\n").expect("frame writes");
        assert_eq!(session.read_key(), Ok(Key::Up));
        session.restore().expect("restore succeeds");
    }

    #[test]
    fn bounded_writer_handles_short_writes_and_reports_budget_exhaustion() {
        let mut io = FakeTerminalIo::default();
        io.set_maximum_write(2);
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
        let receipt = session
            .write_frame_with_policy(b"abcdef", WritePolicy::new(6, 4))
            .expect("short writes complete");
        assert_eq!(receipt.bytes, 6);
        assert_eq!(receipt.writes, 3);
        assert_eq!(session.io().write_calls(), 3);
        let error = session
            .write_frame_with_policy(b"abcdef", WritePolicy::new(6, 2))
            .expect_err("write budget");
        assert!(matches!(error, SessionError::WriteLimitExceeded { bytes: 4, writes: 2 }));
    }

    #[test]
    fn bounded_writer_retries_only_with_a_deadline_and_restores_after_cancel() {
        let mut io = FakeTerminalIo::default();
        io.queue_write_result(Ok(0));
        io.queue_write_result(Ok(6));
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

        let one_attempt = session
            .write_frame_with_policy(b"abcdef", WritePolicy::new(6, 4))
            .expect_err("default policy does not retry WouldBlock");
        assert_eq!(one_attempt, SessionError::Io(TerminalIoError::WouldBlock));
        assert_eq!(session.io().write_calls(), 1);
        session.close().expect("close after one failed attempt");

        let mut io = FakeTerminalIo::default();
        io.queue_write_result(Ok(0));
        io.queue_write_result(Ok(6));
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
        let policy = WritePolicy::new(6, 4).with_retry_deadline_ms(50);
        let receipt = session
            .write_frame_with_policy(b"abcdef", policy)
            .expect("deadline policy retries the transient WouldBlock");
        assert_eq!(receipt, WriteReceipt { bytes: 6, writes: 2 });
        assert_eq!(session.io().write_calls(), 2);
        session.close().expect("close after retry");

        let mut io = FakeTerminalIo::default();
        io.queue_write_result(Ok(0));
        io.queue_write_result(Ok(6));
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
        let mut checks = 0;
        let error = session
            .write_frame_with_policy_cancellable(b"abcdef", policy, || {
                checks += 1;
                checks > 1
            })
            .expect_err("cancellation stops a retry before another IO call");
        assert_eq!(error, SessionError::WriteCancelled);
        assert_eq!(session.io().write_calls(), 1);
        session.close().expect("close after cancellation");
    }

    #[test]
    fn restore_closes_synchronized_output_and_shows_a_hidden_cursor() {
        let io = FakeTerminalIo::default();
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
        session.set_synchronized_output(true).expect("sync output");
        session.set_cursor_visible(false).expect("hide cursor");
        session.restore().expect("restore succeeds");
        assert_eq!(session.io().output(), b"\x1b[?2026h\x1b[?25l\x1b[?2026l\x1b[?25h");
        assert_eq!(session.restore_intent(), super::RestoreIntent::default());
    }

    #[test]
    fn suspend_resume_preserves_probe_and_output_ownership() {
        let mut session =
            TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
                .expect("fake platform opens");
        let token = session
            .start_probe(
                ProbeRequest {
                    query_bytes: 1,
                    deadline_ms: 10,
                    max_retries: 0,
                    image_query_bytes: 0,
                },
                0,
            )
            .expect("probe starts");
        session.mark_probe_enhanced();
        session.set_synchronized_output(true).expect("sync output");
        session.set_cursor_visible(false).expect("hide cursor");

        session.suspend().expect("suspend succeeds");
        assert_eq!(session.state(), LifecycleState::Restored);
        assert_eq!(session.outstanding_probes(), 1);
        assert_eq!(session.probe_mode(), ProbeMode::Enhanced);
        assert!(!session.restore_intent().synchronized_output);
        assert!(!session.restore_intent().cursor_hidden);

        session.reacquire().expect("resume succeeds");
        assert_eq!(session.state(), LifecycleState::Active);
        assert_eq!(session.outstanding_probes(), 1);
        assert_eq!(session.probe_mode(), ProbeMode::Enhanced);
        assert!(session.restore_intent().synchronized_output);
        assert!(session.restore_intent().cursor_hidden);
        session.cancel_probe(token).expect("probe remains cancellable");
        session.close().expect("close succeeds");
    }

    #[test]
    fn suspend_resume_restores_controls_before_a_saved_output_fence() {
        let mut session =
            TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
                .expect("fake platform opens");
        session.set_synchronized_output(true).expect("sync output");
        session.set_cursor_visible(false).expect("hide cursor");
        session.fence_output();

        session.suspend().expect("suspend succeeds");
        session.reacquire().expect("resume succeeds");

        assert_eq!(session.state(), LifecycleState::Active);
        assert!(session.output_is_fenced());
        assert!(session.restore_intent().synchronized_output);
        assert!(session.restore_intent().cursor_hidden);
        assert_eq!(
            session.io().output(),
            b"\x1b[?2026h\x1b[?25l\x1b[?2026l\x1b[?25h\x1b[?2026h\x1b[?25l"
        );
        session.close().expect("close succeeds");
    }

    #[test]
    fn reacquire_rollback_tracks_each_released_platform_mode() {
        let mut session =
            TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
                .expect("fake platform opens");
        session.suspend().expect("suspend succeeds");
        session
            .platform_mut_for_test()
            .fail_next(FakePlatformOperation::EnterAlternateScreen, PlatformError::Failed);
        session
            .platform_mut_for_test()
            .fail_next(FakePlatformOperation::LeaveAlternateScreen, PlatformError::Failed);

        assert!(session.reacquire().is_err());
        assert_eq!(session.state(), LifecycleState::RestorePending);
        assert!(!session.restore_intent().raw_mode);
        assert!(session.restore_intent().alternate_screen);

        session.reacquire().expect("rollback cleanup and resume retry");
        assert_eq!(session.state(), LifecycleState::Active);
        assert!(session.restore_intent().raw_mode);
        assert!(session.restore_intent().alternate_screen);
        session.close().expect("close succeeds");
    }

    #[test]
    fn headless_suspend_resume_acquires_no_platform_modes() {
        let calls = Arc::new(Mutex::new(Vec::new()));
        let mut session = TerminalSession::open_headless(
            FakeTerminalIo::default(),
            RecordingPlatform::new(Arc::clone(&calls)),
        )
        .expect("headless session");
        session.suspend().expect("headless suspend");
        session.reacquire().expect("headless resume");
        assert_eq!(session.state(), LifecycleState::Active);
        assert!(calls.lock().map_or_else(|_| false, |calls| calls.is_empty()));
        session.close().expect("headless close");
    }

    #[test]
    fn suspend_and_resume_failures_are_retryable_without_losing_probe_state() {
        let mut session =
            TerminalSession::open(FakeTerminalIo::default(), FakeTerminalPlatform::default())
                .expect("fake platform opens");
        let _token = session
            .start_probe(
                ProbeRequest {
                    query_bytes: 1,
                    deadline_ms: 10,
                    max_retries: 0,
                    image_query_bytes: 0,
                },
                0,
            )
            .expect("probe starts");
        session
            .platform_mut_for_test()
            .fail_next(FakePlatformOperation::DisableRawMode, PlatformError::Failed);
        assert!(session.suspend().is_err());
        assert_eq!(session.state(), LifecycleState::RestorePending);
        assert_eq!(session.outstanding_probes(), 1);
        session.suspend().expect("suspend retry");
        session
            .platform_mut_for_test()
            .fail_next(FakePlatformOperation::EnableRawMode, PlatformError::Failed);
        assert!(session.reacquire().is_err());
        assert_eq!(session.state(), LifecycleState::Restored);
        assert_eq!(session.outstanding_probes(), 1);
        session.reacquire().expect("resume retry");
        assert_eq!(session.state(), LifecycleState::Active);
        session.close().expect("close succeeds");
    }

    #[test]
    fn failed_output_cleanup_remains_retryable_and_visible() {
        let mut io = FakeTerminalIo::default();
        io.fail_write(TerminalIoError::Failed);
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
        session.set_synchronized_output(true).expect_err("first write fails");
        session.set_synchronized_output(true).expect("retry sync output");
        session.io_mut_for_test().fail_write(TerminalIoError::Failed);
        let error = session.restore().expect_err("cleanup failure is visible");
        assert_eq!(error.output(), Some(TerminalIoError::Failed));
        assert!(error.remaining().synchronized_output);
        session.restore().expect("cleanup retries");
    }

    #[test]
    fn partial_synchronized_output_write_retains_cleanup_ownership() {
        let mut io = FakeTerminalIo::default();
        io.queue_write_result(Ok(3));
        io.queue_write_result(Err(TerminalIoError::Failed));
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

        session
            .set_synchronized_output(true)
            .expect_err("partial synchronized-output write is visible");
        assert!(session.restore_intent().synchronized_output);
        session.restore().expect("partial control write is cleaned up");
        assert_eq!(
            session.io().output(),
            b"\x1b[?\x1b[?2026l",
            "a partial control sequence must be followed by its cleanup"
        );
    }

    #[test]
    fn failed_synchronized_output_write_retries_cleanup_even_without_accepted_bytes() {
        let mut io = FakeTerminalIo::default();
        io.fail_write(TerminalIoError::Failed);
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

        session
            .set_synchronized_output(true)
            .expect_err("synchronized-output write failure is visible");
        assert!(session.restore_intent().synchronized_output);
        session.restore().expect("retry flag requests safe cleanup");
        assert_eq!(session.io().output(), b"\x1b[?2026l");
    }

    #[test]
    fn partial_cursor_write_retains_cleanup_ownership() {
        let mut io = FakeTerminalIo::default();
        io.queue_write_result(Ok(2));
        io.queue_write_result(Err(TerminalIoError::Failed));
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

        session.set_cursor_visible(false).expect_err("partial cursor write is visible");
        assert!(session.restore_intent().cursor_hidden);
        session.restore().expect("partial control write is cleaned up");
        assert_eq!(
            session.io().output(),
            b"\x1b[\x1b[?25h",
            "a partial control sequence must be followed by its cleanup"
        );
    }

    #[test]
    fn failed_cursor_write_retries_cleanup_even_without_accepted_bytes() {
        let mut io = FakeTerminalIo::default();
        io.fail_write(TerminalIoError::Failed);
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

        session.set_cursor_visible(false).expect_err("cursor write failure is visible");
        assert!(session.restore_intent().cursor_hidden);
        session.restore().expect("retry flag requests safe cleanup");
        assert_eq!(session.io().output(), b"\x1b[?25h");
    }

    #[test]
    fn output_control_flush_failure_keeps_sync_and_cursor_cleanup_owned() {
        let mut io = FakeTerminalIo::default();
        io.fail_flush(TerminalIoError::Failed);
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

        session.set_synchronized_output(true).expect_err("sync control flush failure is visible");
        assert!(session.restore_intent().synchronized_output);
        session.set_synchronized_output(true).expect("sync control retries");
        session.set_cursor_visible(false).expect("cursor hides");
        session.io_mut_for_test().fail_flush(TerminalIoError::Failed);
        session.set_cursor_visible(true).expect_err("cursor control flush failure is visible");
        assert!(session.restore_intent().cursor_hidden);

        session.restore().expect("output controls restore");
        assert_eq!(session.restore_intent(), super::RestoreIntent::default());
        assert_eq!(
            session.io().output(),
            b"\x1b[?2026h\x1b[?2026h\x1b[?25l\x1b[?25h\x1b[?2026l\x1b[?25h"
        );
    }

    #[test]
    fn interrupted_frame_closes_completed_synchronized_output() {
        let mut io = FakeTerminalIo::default();
        io.fail_after_bytes(8, TerminalIoError::Failed);
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

        let frame = b"\x1b[?2026hcell\x1b[?2026l";
        session
            .write_frame_with_policy(frame, WritePolicy::new(frame.len(), frame.len()))
            .expect_err("the sink interrupts after the sync opener");
        assert_eq!(session.io().output(), b"\x1b[?2026h\x1b[?2026l");
        assert!(!session.restore_intent().synchronized_output);
        session.restore().expect("terminal modes restore after interruption");
    }

    #[test]
    fn interrupted_frame_terminates_partial_apc_and_dcs_envelopes() {
        for envelope in [b"\x1b_Gpayload".as_slice(), b"\x1bPpayload".as_slice()] {
            let mut io = FakeTerminalIo::default();
            io.fail_after_bytes(4, TerminalIoError::Failed);
            let platform = FakeTerminalPlatform::default();
            let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

            session
                .write_frame_with_policy(envelope, WritePolicy::new(envelope.len(), envelope.len()))
                .expect_err("the sink interrupts the string envelope");
            let mut expected = envelope[..4].to_vec();
            expected.extend_from_slice(b"\x1b\\");
            assert_eq!(session.io().output(), expected.as_slice());
            session.restore().expect("terminal modes restore after interruption");
        }
    }

    #[test]
    fn interrupted_frame_resets_partial_ansi_style() {
        let mut io = FakeTerminalIo::default();
        io.fail_after_bytes(5, TerminalIoError::Failed);
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

        let frame = b"\x1b[31mred";
        session
            .write_frame_with_policy(frame, WritePolicy::new(frame.len(), frame.len()))
            .expect_err("the sink interrupts after the style control");
        assert_eq!(session.io().output(), b"\x1b[31m\x1b[0m");
        session.restore().expect("terminal modes restore after interruption");
    }

    #[test]
    fn output_frame_bytes_remain_unchanged_when_the_sink_succeeds() {
        let io = FakeTerminalIo::default();
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

        session.write_frame(b"cell output").expect("frame writes");
        assert_eq!(session.io().output(), b"cell output");
        session.restore().expect("terminal modes restore");
        assert_eq!(session.io().output(), b"cell output");
    }

    #[test]
    fn cancellation_controls_close_partial_sequences_without_extra_output() {
        for frame in [b"\x1b[31\x18".as_slice(), b"\x1b_Gpayload\x18".as_slice()] {
            let io = FakeTerminalIo::default();
            let platform = FakeTerminalPlatform::default();
            let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

            session.write_frame(frame).expect("cancellation frame writes");
            session.restore().expect("cancellation leaves no pending output");
            assert_eq!(session.io().output(), frame);
        }
    }

    #[test]
    fn direct_write_failure_cleans_up_accepted_partial_output() {
        let mut io = FakeTerminalIo::default();
        io.queue_write_result(Ok(5));
        io.queue_write_result(Err(TerminalIoError::Failed));
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
        let frame = b"\x1b[?2026hframe";

        assert_eq!(session.write(frame), Ok(5));
        session.write(&frame[5..]).expect_err("the second chunk fails");
        assert_eq!(session.io().output(), b"\x1b[?20\x1b[?2026l");
    }

    #[test]
    fn failed_frame_flush_resets_output_before_close() {
        let mut io = FakeTerminalIo::default();
        io.fail_flush(TerminalIoError::Failed);
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

        session.write_frame(b"cell output").expect_err("frame flush fails");
        assert_eq!(session.io().output(), b"cell output\x1b[0m");
        session.restore().expect("terminal modes restore after flush failure");
    }

    #[test]
    fn failed_cleanup_of_partial_sync_retries_the_sync_close() {
        let mut io = FakeTerminalIo::default();
        io.queue_write_result(Ok(5));
        io.queue_write_result(Err(TerminalIoError::Failed));
        io.fail_flush(TerminalIoError::Failed);
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

        session
            .write_frame_with_policy(b"\x1b[?2026hframe", WritePolicy::new(13, 13))
            .expect_err("the frame stops inside synchronized-output setup");
        session.restore().expect("the retry closes synchronized output");
        assert_eq!(session.io().output(), b"\x1b[?20\x1b[?2026l\x1b[?2026l");
    }

    #[test]
    fn failed_interrupted_output_cleanup_fences_following_frames() {
        let mut io = FakeTerminalIo::default();
        io.queue_write_result(Ok(8));
        io.queue_write_result(Err(TerminalIoError::Failed));
        io.queue_write_result(Err(TerminalIoError::Failed));
        io.queue_write_result(Err(TerminalIoError::Failed));
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");
        let frame = b"\x1b[?2026hpartial";

        session
            .write_frame(frame)
            .expect_err("the frame is interrupted after opening synchronized output");
        assert_eq!(session.io().output(), b"\x1b[?2026h");

        session.write_frame(b"later").expect_err("a failed cleanup must reject caller output");
        assert_eq!(session.io().output(), b"\x1b[?2026h");

        session.write_frame(b"later").expect("cleanup recovery permits the next frame");
        assert_eq!(session.io().output(), b"\x1b[?2026h\x1b[?2026llater");
    }

    #[test]
    fn invalid_write_count_observes_and_cleans_the_offered_control() {
        let mut io = FakeTerminalIo::default();
        io.queue_write_result(Ok(usize::MAX));
        let platform = FakeTerminalPlatform::default();
        let mut session = TerminalSession::open(io, platform).expect("fake platform opens");

        session.write(b"\x1b[?2026h").expect_err("an invalid accepted count is rejected");
        assert_eq!(session.io().output(), b"\x1b[?2026h\x1b[?2026l");
    }
}
