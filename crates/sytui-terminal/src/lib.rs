//! Framework-neutral terminal lifecycle primitives.
//!
//! The ordinary terminal lifecycle deliberately does not select an
//! operating-system implementation. Callers inject byte IO and platform
//! operations through [`TerminalIo`] and [`TerminalPlatform`], which keeps
//! lifecycle tests deterministic and keeps Node and rendering concerns outside
//! this crate. The optional [`ChildPty`] owner is the explicit POSIX child
//! process boundary and remains isolated from the parent terminal stream.
#![deny(missing_docs)]

mod capabilities;
mod capability_composition;
mod capability_encoding;
mod capability_input;
mod capability_text_geometry;
mod capability_transfer;
mod child_pty;
mod child_pty_view;
mod child_vt;
mod child_vt_model;
mod child_vt_surface;
mod clock;
mod config;
mod cursor_position_probe;
mod events;
mod geometry_probe;
mod graphics_resource;
mod io;
mod key;
mod kitty;
use kitty::capability::probe as kitty_probe;
use kitty::capability::profile as kitty_profile;
use kitty::command as kitty_command;
use kitty::placement::crop as kitty_crop;
use kitty::placement::delete as kitty_delete;
use kitty::placement::frame as kitty_frame;
use kitty::placement::frame_plan as kitty_frame_plan;
use kitty::placement::geometry as kitty_geometry;
use kitty::placement::placeholder as kitty_placeholder;
use kitty::placement::stacking as kitty_stacking;
pub use kitty::transfer::color::KittyImageColorSpace;
use kitty::transfer::framing as kitty_framing;
use kitty::transfer::payload as kitty_payload;
use kitty::transfer::temp_file as kitty_temp_file;
mod lifecycle;
mod motion;
mod output;
mod passthrough;
mod platform;
mod probe_coordination;
mod probe_dispatcher;
mod probe_limits;
mod records;
mod route;
mod sha256;
mod signals;
mod synchronized_output_probe;
mod terminal_placement;
mod terminal_residency;

pub use capabilities::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CapabilityLedger, TerminalCapabilities, TerminalCapabilityProbe, TerminalColorDepth,
    TerminalSize,
};
pub use capability_composition::{
    COMPOSITION_INTERACTIVE_PLACEMENT, COMPOSITION_STATIC_COMPOSITION, COMPOSITION_STATIC_MEDIA,
    CompositionCapabilities, CompositionError, CompositionFeature, CropRect, GraphicsResourceId,
    GraphicsResourceKind, MAX_COMPOSITION_RESOURCES, PlacementOffset, PlacementSize,
    PlacementTextLayer,
};
pub use capability_encoding::{
    DimensionAxis, GraphicsCapabilityError, GraphicsCapabilityProfile, GraphicsCompression,
    GraphicsDimensions, GraphicsEncoding, GraphicsPayloadDeclaration, GraphicsPayloadError,
    MAX_GRAPHICS_DIMENSION, MAX_GRAPHICS_PAYLOAD_BYTES, MAX_GRAPHICS_PIXELS,
};
pub use capability_input::{
    INPUT_BRACKETED_PASTE, INPUT_FOCUS, INPUT_KEYBOARD_ALTERNATES, INPUT_KEYBOARD_ASSOCIATED_TEXT,
    INPUT_KEYBOARD_BASE_LAYOUT, INPUT_KEYBOARD_CLASSIC, INPUT_KEYBOARD_CSI_U, INPUT_KEYBOARD_HYPER,
    INPUT_KEYBOARD_KITTY, INPUT_KEYBOARD_MODIFIERS, INPUT_KEYBOARD_PRESS, INPUT_KEYBOARD_RELEASE,
    INPUT_KEYBOARD_REPEAT, INPUT_KEYBOARD_SUPER, INPUT_MOUSE_CELL, INPUT_MOUSE_CLASSIC,
    INPUT_MOUSE_MOTION, INPUT_MOUSE_PIXEL, InputCapabilities, InputCapabilityError,
    KeyPhaseCapabilities, KeyboardCapabilities, KeyboardFlags, KeyboardProtocol,
    KeyboardProtocolVersion, MouseCapabilities, MouseProtocol,
};
pub use capability_text_geometry::{
    CELL_DIMENSIONS_FEATURE, COLOR_DEPTH_FEATURE, CellDimensions, GeometryConfidence,
    NATIVE_TEXT_ALIGNMENT_FEATURE, SYNCHRONIZED_OUTPUT_FEATURE, TerminalTextGeometryCapabilities,
    TerminalTextGeometryDeclaration, TerminalTextGeometryObservation, WINDOW_PIXELS_FEATURE,
    WindowPixels,
};
pub use capability_transfer::{
    MAX_TRANSFER_CHUNK_BYTES, MAX_TRANSFER_PAYLOAD_BYTES, TransferCapabilities, TransferCapability,
    TransferCapabilityObservation, TransferLimits, TransferMedia, TransferReplyExpectation,
    TransferRoute, TransferRouteEvidence,
};
#[cfg(windows)]
pub use child_pty::ConptyChildPtySpawner;
#[cfg(unix)]
pub use child_pty::PosixChildPtySpawner;
pub use child_pty::{
    ChildPty, ChildPtyCommand, ChildPtyError, ChildPtyExit, ChildPtyKiller, ChildPtyLimits,
    ChildPtyOptions, ChildPtyParts, ChildPtyPoll, ChildPtyProcess, ChildPtyReader,
    ChildPtyReaderControl, ChildPtyResizer, ChildPtySnapshot, ChildPtySpawner, ChildPtyState,
    ChildPtyStopReason, DEFAULT_CHILD_PTY_MAX_BUFFERED_OUTPUT_BYTES,
    DEFAULT_CHILD_PTY_MAX_INPUT_BYTES, DEFAULT_CHILD_PTY_READ_BYTES, MAX_CHILD_PTY_ARGUMENT_BYTES,
    MAX_CHILD_PTY_ARGUMENTS, MAX_CHILD_PTY_BUFFERED_OUTPUT_BYTES, MAX_CHILD_PTY_DIAGNOSTICS,
    MAX_CHILD_PTY_EXECUTABLE_BYTES, MAX_CHILD_PTY_INPUT_BYTES, MAX_CHILD_PTY_INTERRUPTED_WRITES,
    MAX_CHILD_PTY_READ_BYTES,
};
pub use child_pty_view::{ChildInputModes, ChildScreenRun, ChildScreenStyle, ChildScreenView};
pub use child_vt::{
    ChildVtControl, ChildVtControlFamily, ChildVtCursor, ChildVtDiagnostic, ChildVtDiagnosticKind,
    ChildVtEdit, ChildVtErase, ChildVtError, ChildVtFeed, ChildVtLimits, ChildVtMode,
    ChildVtNotices, ChildVtOperation, ChildVtParser, ChildVtParserState, ChildVtReport,
    ChildVtStyle, ChildVtTab, DEFAULT_CHILD_VT_MAX_ESCAPE_BYTES, DEFAULT_CHILD_VT_MAX_INPUT_BYTES,
    DEFAULT_CHILD_VT_MAX_OPERATIONS, DEFAULT_CHILD_VT_MAX_PARAM_VALUE, DEFAULT_CHILD_VT_MAX_PARAMS,
    DEFAULT_CHILD_VT_MAX_TEXT_BYTES, parse_child_vt,
};
pub use child_vt_model::{
    ChildVtCell, ChildVtCellFrame, ChildVtCellRole, ChildVtCursorState, ChildVtModel,
    ChildVtModelError, ChildVtModelLimits, ChildVtScreen, ChildVtScreenKind, ChildVtStyleId,
    DEFAULT_CHILD_VT_COLUMNS, DEFAULT_CHILD_VT_MAX_BYTES, DEFAULT_CHILD_VT_MAX_CELLS,
    DEFAULT_CHILD_VT_MAX_SCROLLBACK, DEFAULT_CHILD_VT_MAX_STYLES, DEFAULT_CHILD_VT_ROWS,
    MAX_CHILD_VT_BYTES, MAX_CHILD_VT_CELLS, MAX_CHILD_VT_COLUMNS, MAX_CHILD_VT_MODES,
    MAX_CHILD_VT_OPERATIONS, MAX_CHILD_VT_ROWS, MAX_CHILD_VT_SCROLLBACK, MAX_CHILD_VT_STYLE_PARAMS,
    MAX_CHILD_VT_STYLES, MAX_CHILD_VT_TEXT_BYTES,
};
pub use child_vt_surface::{
    CHILD_VT_SURFACE_ERROR_CONTRACT_REVISION, ChildVtInput, ChildVtSurface, ChildVtSurfaceError,
    ChildVtSurfaceErrorKind, ChildVtSurfaceLimits, ChildVtSurfaceOperation, ChildVtSurfaceRect,
    ChildVtSurfaceState, ChildVtSurfaceUpdate, DEFAULT_CHILD_VT_SURFACE_INPUT_BYTES,
    DEFAULT_CHILD_VT_SURFACE_REGION_CELLS, MAX_CHILD_VT_SURFACE_INPUT_BYTES,
    MAX_CHILD_VT_SURFACE_REGION_CELLS,
};
pub use clock::{Deadline, DeadlineError, DeadlineScheduler, MonotonicClock};
pub use cursor_position_probe::{
    CURSOR_POSITION_MINIMUM_SIZE, CURSOR_POSITION_PROBE_DEADLINE_MS, CURSOR_POSITION_PROBE_NAME,
    CURSOR_POSITION_REPLY_COMMAND, CursorChallenge, CursorPositionProbe, CursorPositionStatus,
    CursorProbeError, parse_cursor_position_report,
};
pub use events::{AssembledInput, EventAssemblyError, TerminalEventAssembler};
pub use geometry_probe::{
    CELL_DIMENSIONS_QUERY, CELL_DIMENSIONS_REPORT, DEFAULT_GEOMETRY_DEADLINE_MS, GeometryProbe,
    GeometryProbeError, GeometryProbeEvent, GeometryProbeKind, GeometryReport, GeometryReportError,
    GeometrySnapshot, MAX_GEOMETRY_REPORT_BYTES, WINDOW_PIXELS_QUERY, WINDOW_PIXELS_REPORT,
};
pub use graphics_resource::{
    GRAPHICS_CONTENT_HASH_BYTES, GraphicsContentHash, GraphicsResourceArithmetic,
    GraphicsResourceError, GraphicsResourceErrorKind, GraphicsResourceGeneration,
    GraphicsResourceInput, GraphicsResourceKey, GraphicsResourceLedger, GraphicsResourceLimit,
    GraphicsResourceLimits, GraphicsResourceMetadata, MAX_GRAPHICS_RESOURCE_BYTES,
    MAX_GRAPHICS_RESOURCE_COUNT, MAX_GRAPHICS_RESOURCE_DIMENSION,
    MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES, MAX_GRAPHICS_RESOURCE_PIXELS,
};
pub use io::{PlatformError, TerminalIo, TerminalIoError, TerminalPlatform};
pub use key::{
    CompositionPhase, DEFAULT_MAX_EVENTS_PER_FEED, DEFAULT_MAX_INPUT_BYTES,
    DEFAULT_SEQUENCE_TIMEOUT_MS, DEFAULT_STANDALONE_ESCAPE_TIMEOUT_MS, InputControlKind,
    InputErrorClass, InputErrorCode, InputEvent, InputFeedResult, InputParser, InputParserError,
    InputParserLimits, InputParserState, InputReplyKind, InputStringKind, Key, KeyEvent,
    KeyParseError, MAX_INPUT_BUFFER_BYTES, TerminalInputEvent, parse_key,
};
pub use kitty_command::{
    KITTY_APC_PREFIX, KITTY_APC_TERMINATOR, KITTY_SIGN_OF_LIFE_QUERY, KittyAction, KittyCommand,
    KittyCommandError, KittyCursorMovement, KittyDeleteTarget, KittyField, KittyFormat, KittyQuiet,
    KittyReplyPolicy, KittyTransmission, MAX_KITTY_COMMAND_FIELDS, MAX_KITTY_CONTROL_BYTES,
    MAX_KITTY_ENVELOPE_BYTES, MAX_KITTY_FIELD_BYTES, MAX_KITTY_PAYLOAD_BYTES,
};
pub use kitty_frame::{
    KittyFrameEnvelope, SYNCHRONIZED_OUTPUT_CONTROLS, SYNCHRONIZED_OUTPUT_END,
    SYNCHRONIZED_OUTPUT_START,
};
pub use kitty_frame_plan::{
    DEFAULT_KITTY_NEAR_VISIBLE_CELLS, KittyFrameBridge, KittyFrameGeometry, KittyFramePlacement,
    KittyFramePlan, KittyFramePlanError, KittyFramePlanErrorKind, KittyFrameResource,
    KittyImagesAhead, KittyPictureFacts, KittyPreparedUploads, KittyScrollGuard,
    MAX_KITTY_ENCODED_BYTES, MAX_KITTY_FRAME_OUTPUT_BYTES, MAX_KITTY_IN_FLIGHT_UPLOADS,
};
pub use kitty_framing::{KittyFramingError, KittyTransferFrame, MAX_KITTY_BASE64_CHUNK_BYTES};
pub use kitty_payload::{
    KittyPayloadArithmetic, KittyPayloadError, KittyPayloadMetadata, KittyTransferPayload,
    MAX_KITTY_TRANSFER_PAYLOAD_BYTES,
};
pub use kitty_placeholder::{
    KITTY_PLACEHOLDER, KITTY_PLACEHOLDER_DIACRITICS, KittyPlaceholderBackdrop,
    KittyPlaceholderBackground, KittyPlacementMode,
};
pub use kitty_probe::{
    DEFAULT_COLORS_QUERY, DEFAULT_KITTY_PROBE_DEADLINE_MS, GraphicsQuestions, IdentityQuestions,
    KITTY_DEVICE_ATTRIBUTES_QUERY, KITTY_GRAPHICS_QUERY, KITTY_GRAPHICS_QUERY_ID,
    KITTY_GRAPHICS_QUERY_PAYLOAD, KITTY_PROBE_QUERY, KITTY_RGBA_GRAPHICS_QUERY,
    KITTY_RGBA_GRAPHICS_QUERY_ID, KITTY_RGBA_GRAPHICS_QUERY_PAYLOAD, KITTY_RGBA_PROBE_QUERY,
    KittyDeviceAttributes, KittyFeatureAnswer, KittyGraphicsProbe, KittyProbeCapabilities,
    KittyProbeError, KittyProbeReply, KittyProbeRequest, KittyProbeStart, KittyProbeStatus,
    KittyQueryId, KittyQueryIdAllocator, KittyStaticProbe, KittyStaticProbeRequest,
    MAX_KITTY_DA_FIELDS, MAX_KITTY_QUERY_BYTES, MAX_KITTY_REPLY_BYTES, TerminalIdentity,
    is_device_attributes, kitty_static_probe_deadline_ms, parse_device_attributes,
    parse_kitty_reply, parse_kitty_reply_payload, rex_draws_pictures,
};
pub use kitty_profile::{KittyStaticFeature, KittyStaticProfile};
pub use kitty_stacking::{
    KITTY_Z_INDEX_CELL_BACKGROUND_THRESHOLD, KittyCellBackgroundContext,
    KittyCellBackgroundDecision, KittyCellBackgroundIntent, KittyCellBackgroundProfile,
    KittyCellBackgroundProfileError, KittyCellBackgroundPromotion,
    KittyCellBackgroundPromotionReason, KittyCellBackgroundSafeAction, KittyRasterPromotion,
    KittyRasterPromotionReason, KittyStackingBounds, KittyStackingEntry, KittyStackingError,
    KittyStackingKey, KittyStackingKind, KittyStackingPlan,
    MAX_KITTY_CELL_BACKGROUND_PROFILE_BYTES, MAX_KITTY_STACKING_COMPARISONS,
    MAX_KITTY_STACKING_ENTRIES, MAX_KITTY_STACKING_PROMOTION_REFERENCES, lower_cell_background,
    lower_kitty_stacking, lower_kitty_stacking_with_cell_background,
    lower_kitty_stacking_with_profile,
};
pub use kitty_temp_file::{
    KittyTempFile, KittyTempFileError, KittyTempFileLedger, MAX_PENDING_KITTY_TEMP_FILES,
};
pub use lifecycle::{
    CLEAR_KEYBOARD_FLAGS, ChangedSettings, CutOutput, LifecycleState, OpenError, Operation,
    PointerShapeNames, RestoreError, RestoreIntent, RestoreOutcome, SET_KEYBOARD_FLAGS,
    SessionError, TerminalSession, WritePolicy, WriteReceipt, pointer_shape_name, set_background,
};
pub use motion::{
    DEFAULT_MOTION_DEADLINE_ENTRIES, HIGH_LATENCY_MOTION_FRAME_INTERVAL_MS,
    MAX_MOTION_TRANSITION_PROPERTIES, MOTION_FRAME_INTERVAL_MS, MotionCommitResult, MotionFrame,
    MotionHandle, MotionOwner, MotionOwnerError, MotionStart, MotionStartRequest,
    MotionTransitionValue,
};
pub use passthrough::wrap_tmux_passthrough;
#[cfg(any(unix, windows))]
pub use platform::restore_console;
pub use platform::{
    PhysicalTerminal, PhysicalTerminalIo, PhysicalTerminalPlatform, TerminalAdapterError,
    TerminalObservation, TerminalRoute,
};
pub use platform::{TmuxClientDiscards, tmux_discards, tmux_graphics};
#[cfg(unix)]
pub use platform::{output_refused_bytes, reclaim_console, set_console_raw, take_unread_input};

/// Turn raw mode on again. Nothing but the session changes it on this platform.
///
/// # Errors
///
/// Never fails on this platform.
#[cfg(not(unix))]
pub const fn reclaim_console() -> std::io::Result<bool> {
    Ok(false)
}

/// The input that came while the terminal was last given back. None is read then on this platform.
#[cfg(not(unix))]
#[must_use]
pub const fn take_unread_input() -> Vec<u8> {
    Vec::new()
}

/// Put back the modes of the terminal. There is none to put back on this platform.
///
/// # Errors
///
/// Never fails on this platform.
#[cfg(not(any(unix, windows)))]
pub const fn restore_console() -> std::io::Result<()> {
    Ok(())
}
pub use probe_coordination::{
    ProbeCoordinationError, ProbeEvent, ProbeGeneration, ProbeMatcher, ProbeReplyCoordinator,
    ProbeSpec, ProbeStart,
};
pub use probe_dispatcher::{ProbeDispatcher, ProbeEventSink, ProbeSubmission};
pub use probe_limits::{
    DEFAULT_MAX_DEADLINE_MS, DEFAULT_MAX_OUTSTANDING_PROBES, DEFAULT_MAX_QUERY_BYTES,
    DEFAULT_MAX_REPLY_BYTES, DEFAULT_MAX_REPLY_FIELDS, DEFAULT_MAX_STARTUP_BUDGET_MS,
    DEFAULT_MAX_STARTUP_PROBES, DEFAULT_MAX_STARTUP_REPLY_BYTES, ProbeCoordinator, ProbeLimitError,
    ProbeLimitKind, ProbeLimits, ProbeMode, ProbeRequest, ProbeToken, StartupBudget,
};
pub use records::{
    MouseAction, MouseButton, MouseCoordinateUnit, MouseEncoding, MouseEvent, MousePixels,
    RecordParseError, parse_mouse, parse_mouse_with_encoding,
};
pub use route::{
    CAPABILITY_IMAGES, DEFAULT_SCREEN_FOOTER_HEIGHT, TerminalGraphicsCapabilities,
    TerminalRouteCapabilities, TerminalScreenGeometry, TerminalScreenMode,
};
pub use sha256::sha256_hex;
pub use signals::TerminalSignal;
pub use synchronized_output_probe::{
    SYNCHRONIZED_OUTPUT_PROBE_DEADLINE_MS, SYNCHRONIZED_OUTPUT_PROBE_NAME,
    SYNCHRONIZED_OUTPUT_PROBE_REQUEST, SYNCHRONIZED_OUTPUT_QUERY,
    SYNCHRONIZED_OUTPUT_REPLY_COMMAND, SYNCHRONIZED_OUTPUT_REPLY_PREFIX,
    SynchronizedOutputCapability, SynchronizedOutputProbe, parse_synchronized_output_reply,
};
pub use sytui_protocol::KeyPhase;
pub use terminal_placement::{
    DEFAULT_TERMINAL_PLACEMENT_ID, MAX_TERMINAL_PLACEMENT_ID, MAX_TERMINAL_PLACEMENTS,
    TerminalPlacement, TerminalPlacementError, TerminalPlacementErrorKind,
    TerminalPlacementGeometry, TerminalPlacementLedger, TerminalPlacementLimit,
    TerminalPlacementLimits, TerminalPlacementSpec, TerminalPlacementUpdate,
};
pub use terminal_residency::{
    DEFAULT_TERMINAL_IMAGE_ID, MAX_TERMINAL_IMAGE_ID, MAX_TERMINAL_IMAGE_RESIDENCIES,
    TerminalImageResidency, TerminalImageResidencyError, TerminalImageResidencyErrorKind,
    TerminalImageResidencyKey, TerminalImageResidencyLedger, TerminalImageResidencyLimit,
    TerminalImageResidencyLimits, TerminalImageResidencyState,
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
}

/// Test-only injected IO implementations.
#[cfg(any(test, feature = "fake-io"))]
pub mod testing;
