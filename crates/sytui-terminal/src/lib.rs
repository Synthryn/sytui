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
    DEFAULT_SEQUENCE_TIMEOUT_MS, DEFAULT_STANDALONE_ESCAPE_TIMEOUT_MS, InputControlKind,
    InputErrorClass, InputErrorCode, InputEvent, InputFeedResult, InputParser, InputParserError,
    InputParserLimits, InputParserState, InputReplyKind, InputStringKind, Key, KeyEvent,
    KeyParseError, MAX_INPUT_BUFFER_BYTES, TerminalInputEvent, parse_key,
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
    KittyQueryId, KittyQueryIdAllocator, KittyStaticProbe, KittyStaticProbeRequest,
    MAX_KITTY_DA_FIELDS, MAX_KITTY_QUERY_BYTES, MAX_KITTY_REPLY_BYTES, is_device_attributes,
    kitty_graphics_query, kitty_probe_query, kitty_probe_query_for_encoding,
    kitty_probe_query_with_reply_policy, parse_device_attributes, parse_kitty_graphics_reply,
    parse_kitty_reply, parse_kitty_reply_payload,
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
