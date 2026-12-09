//! Lifecycle and wake coordination for one native session.

mod commit;
mod coordinator;
mod evidence;
mod frame_conversion;
mod frame_inspection;
mod input;
mod input_caret;
mod input_coalesce;
mod input_parser;
mod inspection;
mod output;
mod semantic_observables;
mod types;
mod worker;

pub use input_parser::{NativeInputParser, NativeInputParserBatch, NativeInputParserOptions};
#[cfg(any(feature = "standalone", all(test, feature = "napi")))]
pub(super) use types::CompletedCommit;
pub(crate) use types::NativeTerminalControl;
#[cfg(all(test, any(feature = "napi", feature = "standalone")))]
pub(super) use types::WorkerCompletionReceiptState;
#[cfg(all(test, feature = "napi"))]
pub(crate) use types::WorkerOperationKind;
#[cfg(all(test, feature = "napi"))]
pub(crate) use types::with_shutdown_timeout as with_test_shutdown_timeout;
pub(super) use types::{
    AppliedCommit, AssembledInputRecord, ContextBase, DEFAULT_EVENT_LIMIT, DisposalGate,
    OutputProfileKind, ParsedOutputProfile, PendingCommit, SemanticEvent, SessionState,
    WakeHandler, WakeHandlerInner, capability_observed_value, capability_value,
    text_sizing_enabled, worker_shutdown_timeout,
};
pub use types::{
    CommitContext, InputDeadlineMetadata, InputDrain, InputFeedAck, NativeHostRouteWitness,
    NativeMouseModeLeaseCommand, NativeOutputChunkData, NativePresentationCompletion,
    NativeTerminalControlCompletion, NativeVectorGraphicsEvidence, SplitFooterOp,
};
#[cfg(all(feature = "napi", test))]
pub(super) use types::{DEFAULT_PENDING_WORK_BYTES, DEFAULT_RESIDENT_WORK_BYTES, PendingWork};
#[cfg(all(test, feature = "napi"))]
pub(crate) use types::{WorkerPanicHook, WorkerPanicPoint};
pub(super) use worker::{NativeInputDispatcher, SessionMotionClock, WakeNotifier, WorkerHandle};
pub use worker::{NativeReadyPublicationClock, NativeWorkerCompletionReceipt};

#[cfg(test)]
pub(super) use types::{PHYSICAL_TERMINAL_TEST_LOCK, WakeDispatchHook};
#[cfg(feature = "napi")]
pub(super) use worker::NativeMotionClock;
#[cfg(test)]
pub(super) use worker::{OutputFailureHook, RenderDelayHook};

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::rc::Rc;
use std::sync::mpsc::sync_channel;
use std::sync::{
    Arc, Condvar, Mutex,
    atomic::{AtomicBool, AtomicU64, Ordering},
};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

#[cfg(feature = "napi")]
use napi::{
    Status,
    bindgen_prelude::Function,
    threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode},
};
use sytui_engine::{
    AnsiCapabilities, AnsiColorDepth, CrossPlaneClipMask, Engine, FramePipelineOptions, HitRegion,
    HitTestIndex, HitTestResult, InteractionRect, LayoutOverlay, LayoutResult, LayoutViewport,
    MAX_STYLE_DATA_STATE_ENTRIES, PaintRect, PixelDimensions, PixelGeometry, PixelGeometryEvidence,
    PixelGeometryGeneration, PixelGeometryWitness, PointerEvents, ScreenPoint, ScreenSelection,
    ScrollOffset, StyleCacheContext, StyleCacheNodeIdentity, StyleCapabilityEvidence,
    StyleCapabilityTier, StyleColorDepth, StyleEnvironment, StyleEnvironmentGenerations,
    StyleLocalStateKey, StyleLocalVariantContext, StyleMotionEvidence, StyleMotionPreference,
    StyleRouteEvidence, StyleRouteKind, UnicodeProfile, VisualLayer, default_unicode_profile,
    unicode_profile,
};
#[cfg(feature = "napi")]
use sytui_engine::{CustomSurfaceRenderInput, CustomSurfaceRenderOutput, render_custom_surface};
use sytui_frontend::{
    CallbackBinding, CallbackHandle, DispatchOutcome, SemanticDispatcher, ViewId,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, CallbackToken, CommandOutcome, EventBatch,
    EventSequence, HostHandle, Limits, MAX_BATCH_BYTES, MAX_DIAGNOSTIC_BYTES, MAX_EVENT_BYTES,
    MAX_NESTING_DEPTH, MAX_PENDING_COMMITS, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, SemanticEvent as ProtocolSemanticEvent, SessionId,
};
#[cfg(feature = "napi")]
use sytui_terminal::MonotonicClock;
use sytui_terminal::{
    AssembledInput, CellDimensions, CompositionPhase, InputControlKind, InputErrorClass,
    InputErrorCode, InputEvent, InputParser, InputReplyKind, Key, KittyFrameEnvelope,
    KittyFrameGeometry, MouseAction, MouseButton, ProbeGeneration, TerminalEventAssembler,
    TerminalInputEvent, TerminalSignal,
};

use frame_conversion::{
    CompactNativeAppliedCommit, CompactNativeEvent, compact_native_applied_resident_bytes,
    compact_native_event_resident_bytes,
};
use semantic_observables::{
    AuthoritySnapshot, PatchableBatch, authority_snapshot, collect_scene_handles, focusable_node,
    native_input_dispatch, native_input_observation, patchable_batch, property_bool,
    property_bounded_text, property_text, semantic_focusable_node,
};

#[cfg(test)]
use coordinator::committed_focus;
use coordinator::{
    PreviousReceipt, apply_pending_commit, assemble_input, commit_frame_for, ensure_hit_witness,
    native_geometry_handle, native_rounded_mask, same_geometry_target, solve_layout,
};
#[cfg(any(feature = "napi", test))]
use coordinator::{WakeHandlerReleaseError, release_wake_handler};
#[cfg(all(test, feature = "napi"))]
use coordinator::{ansi_color_depth, effective_color_depth, style_cache_color_depth};

#[cfg(feature = "napi")]
use crate::motion::{
    motion_owner_error, motion_start_request, parse_motion_generation, parse_motion_identity,
    parse_motion_transaction, project_motion_commit, project_motion_frame, project_motion_start,
};
#[cfg(test)]
use crate::terminal::OutputDelayHook;
use crate::terminal::{
    CommittedFrameError, DEFAULT_COLUMNS, DEFAULT_OUTPUT_BYTES, DEFAULT_ROWS, NativeTerminal,
    NativeTerminalMode, NativeTerminalRestorationOwner,
};

use crate::{
    BindingError, BindingResult, CommitAck, NativeAnsiSpan, NativeAppliedCommit,
    NativeAuthoritySnapshot, NativeCapabilitySnapshot, NativeCommitContext, NativeEvent,
    NativeEventObservation, NativeFrameSnapshot, NativeFrameWarning, NativeGeometryHitRegion,
    NativeGeometryMask, NativeGeometryPlacement, NativeGeometryTarget, NativeHitTestCaptureRequest,
    NativeHitTestMask, NativeHitTestReceipt, NativeHitTestReleaseRequest, NativeInputAdmission,
    NativeInputEvent, NativeInputObservation, NativeInputTarget, NativeInteractionGeometry,
    NativeOutputProfile, NativeResizeAck, NativeStyleStateEvidence, NativeTerminalModes,
    NativeTerminalObservation, NativeTextSelection, TargetBinding,
};
#[cfg(feature = "napi")]
use crate::{
    NativeMotionCommitAcknowledgement, NativeMotionFrame, NativeMotionStart,
    NativeMotionStartRequest,
};
#[cfg(feature = "napi")]
use sytui_terminal::{MotionHandle, MotionOwner};

/// Opaque native session handle exposed to Node-API.
///
/// The state is intentionally private. JavaScript receives only the handle's
/// methods and cannot inspect or retain native implementation state.
#[expect(
    missing_debug_implementations,
    reason = "a field holds a trait object or foreign handle without Debug"
)]
pub struct NativeSession {
    pub(super) state: Arc<Mutex<SessionState>>,
    dispose_gate: DisposalGate,
    #[cfg(feature = "napi")]
    motion_owner: Mutex<Option<MotionOwner<NativeMotionClock>>>,
    worker: WorkerHandle,
    wake_count: Arc<AtomicU64>,
    pub(super) wake_handler: Arc<Mutex<Option<WakeHandler>>>,
    wake_dispatch: Arc<Mutex<()>>,
    /// Serializes commit-context admission; holds the sets delta contexts change.
    context_base: Mutex<ContextBase>,
    wake_cleanup_complete: Arc<AtomicBool>,
    ready_publication_clock: Arc<Mutex<Option<NativeReadyPublicationClock>>>,
    #[cfg(test)]
    wake_dispatch_hook: Option<Arc<WakeDispatchHook>>,
}

#[cfg(test)]
mod input_target_tests;
#[cfg(test)]
mod retained_hybrid_scene_tests;
#[cfg(all(test, feature = "standalone"))]
mod standalone_worker_completion_tests;
#[cfg(all(test, feature = "napi"))]
mod viewport_tests;
