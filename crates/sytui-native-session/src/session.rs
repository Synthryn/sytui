//! Lifecycle and wake coordination for one native session.

mod commit;
mod evidence;
mod frame_conversion;
mod input;
mod output;
mod semantic_observables;
mod types;
mod worker;

#[cfg(feature = "standalone")]
pub(super) use types::CompletedCommit;
#[cfg(all(feature = "standalone", test))]
pub(super) use types::WorkerCompletionReceiptState;
pub(super) use types::{
    AppliedCommit, AssembledInputRecord, DEFAULT_EVENT_LIMIT, DisposalGate, OutputProfileKind,
    ParsedOutputProfile, PendingCommit, SemanticEvent, SessionState, WORKER_SHUTDOWN_TIMEOUT,
    WakeHandler, WakeHandlerInner, capability_value,
};
pub use types::{
    CommitContext, InputDeadlineMetadata, InputDrain, InputFeedAck, NativeOutputChunkData,
};
#[cfg(all(feature = "napi", test))]
pub(super) use types::{DEFAULT_PENDING_WORK_BYTES, PendingWork};
pub(super) use worker::{NativeInputDispatcher, WakeNotifier, WorkerHandle};
#[cfg(feature = "standalone")]
pub use worker::{NativeReadyPublicationClock, NativeWorkerCompletionReceipt};

#[cfg(test)]
pub(super) use types::{PHYSICAL_TERMINAL_TEST_LOCK, WakeDispatchHook};
#[cfg(feature = "napi")]
pub(super) use worker::NativeMotionClock;
#[cfg(feature = "standalone")]
pub(super) use worker::{NativeWorkerCompletionPhase, NativeWorkerCompletionRecorder};
#[cfg(test)]
pub(super) use worker::{OutputFailureHook, RenderDelayHook};

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::mem::size_of;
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
#[cfg(test)]
use sytui_engine::GraphicsFramePlan;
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
    authority_snapshot, collect_scene_handles, focusable_node, native_input_dispatch,
    native_input_observation, property_bool, property_bounded_text, property_text,
    semantic_focusable_node, set_focus_observables,
};

#[cfg(feature = "napi")]
use crate::custom_paint::NativeCustomPaintMutation;
#[cfg(feature = "napi")]
use crate::motion::{
    motion_owner_error, motion_start_request, parse_motion_generation, parse_motion_identity,
    parse_motion_transaction, project_motion_commit, project_motion_frame, project_motion_start,
};
use crate::pixel_surface::{
    NativePixelSurfaceAdmission, NativePixelSurfaceCapability, NativePixelSurfaceReceipt,
    NativePixelSurfaceRequest, NativePixelSurfaceSwapAcknowledgement, PixelSurfaceLedger,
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
    NativeEventObservation, NativeFrameSnapshot, NativeGeometryHitRegion, NativeGeometryMask,
    NativeGeometryPlacement, NativeGeometryTarget, NativeHitTestCaptureRequest, NativeHitTestMask,
    NativeHitTestReceipt, NativeHitTestReleaseRequest, NativeInputAdmission, NativeInputEvent,
    NativeInputObservation, NativeInputTarget, NativeInteractionGeometry, NativeOutputProfile,
    NativeResizeAck, NativeStyleStateEvidence, NativeTerminalModes, NativeTerminalObservation,
    NativeTextSelection, TargetBinding,
};
#[cfg(feature = "napi")]
use crate::{
    NativeMotionCommitAcknowledgement, NativeMotionFrame, NativeMotionStart,
    NativeMotionStartRequest,
};
#[cfg(feature = "napi")]
use sytui_terminal::{MotionHandle, MotionOwner};
#[cfg(test)]
mod input_target_tests {
    use std::collections::BTreeSet;

    use super::types::PendingInput;
    use super::worker::{bound_target_handle, resolve_input_target};
    use super::{
        CommitContext, NativeInputDispatcher, TargetBinding, authority_snapshot, committed_focus,
        native_input_observation,
    };
    use sytui_engine::{Engine, StyleCacheNodeIdentity, StyleLocalVariantContext};
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, CallbackToken, EventSequence, HostHandle, KeyPhase,
        Modifiers, Mutation, MutationBatch, NodeGeneration, NodeId, PropertyValue, SemanticEvent,
        SessionId, TransactionId,
    };
    use sytui_terminal::{
        InputEvent, Key as TerminalKey, KeyEvent, KeyboardProtocol, TerminalEventAssembler,
        TerminalInputEvent,
    };

    #[test]
    fn maps_native_pointer_handles_to_public_target_witnesses() {
        let target = HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(45).expect("native node"),
            NodeGeneration::new(7).expect("generation"),
        );
        let binding = TargetBinding { public_node: 9001, native_node: 45, generation: 7 };

        let witness = bound_target_handle(target, &[binding]).expect("mapped target");

        assert_eq!(witness.session().get(), 1);
        assert_eq!(witness.node().get(), 9001);
        assert_eq!(witness.generation().get(), 7);
    }

    #[test]
    fn rejects_an_unbound_native_pointer_handle() {
        let target = HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(45).expect("native node"),
            NodeGeneration::new(7).expect("generation"),
        );

        let error = bound_target_handle(target, &[]).expect_err("missing binding must reject");

        assert_eq!(error.message(), "pointer target native node 45 has no public target binding");
    }

    #[test]
    fn rejects_a_stale_native_pointer_generation() {
        let target = HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(45).expect("native node"),
            NodeGeneration::new(7).expect("generation"),
        );
        let binding = TargetBinding { public_node: 9001, native_node: 45, generation: 8 };

        let error = bound_target_handle(target, &[binding]).expect_err("stale binding must reject");

        assert_eq!(error.message(), "pointer target generation mismatch for native node 45");
    }

    fn handle(node: u64) -> HostHandle {
        HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(node).expect("node"),
            NodeGeneration::new(1).expect("generation"),
        )
    }

    fn text(value: &str) -> BoundedText {
        BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES).expect("text")
    }

    fn key(sequence: u64) -> SemanticEvent {
        SemanticEvent::Key {
            sequence: EventSequence::new(sequence).expect("sequence"),
            target: None,
            token: None,
            key: text("Enter"),
            text: None,
            modifiers: Modifiers::empty(),
            phase: KeyPhase::Press,
        }
    }

    fn focus(sequence: u64, target: Option<HostHandle>, focused: bool) -> SemanticEvent {
        SemanticEvent::Focus {
            sequence: EventSequence::new(sequence).expect("sequence"),
            target,
            focused,
        }
    }

    fn routed_engine(with_callback: bool) -> Engine {
        let root = handle(1);
        let child = handle(2);
        let mut mutations = vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: child, parent: root, text: text("ready") },
            Mutation::SetStyle {
                handle: child,
                name: text("focusable"),
                value: PropertyValue::Bool(true),
            },
            Mutation::SetProperty {
                handle: child,
                name: text("semanticRole"),
                value: PropertyValue::Text(text("button")),
            },
            Mutation::SetProperty {
                handle: child,
                name: text("commandId"),
                value: PropertyValue::Text(text("shell.activate")),
            },
            Mutation::SetProperty {
                handle: child,
                name: text("actionId"),
                value: PropertyValue::Text(text("1")),
            },
            Mutation::SetProperty {
                handle: child,
                name: text("inputKey"),
                value: PropertyValue::Text(text("Enter")),
            },
            Mutation::SetProperty {
                handle: child,
                name: text("inputRoute"),
                value: PropertyValue::Text(text("keyboard")),
            },
        ];
        if with_callback {
            mutations.push(Mutation::CallbackToken {
                handle: child,
                token: CallbackToken::new(7).expect("callback token"),
            });
        }
        mutations.extend([
            Mutation::Append { parent: root, child },
            Mutation::Commit { transaction: TransactionId::new(1).expect("tx") },
        ]);
        let mut engine = Engine::new();
        engine
            .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("scene"))
            .expect("scene applies");
        engine
    }

    fn pending_key(engine: &Engine, sequence: u64) -> PendingInput {
        pending_event(engine, key(sequence))
    }

    fn pending_event(engine: &Engine, mut event: SemanticEvent) -> PendingInput {
        let sequence = event.sequence().get();
        let target = resolve_input_target(engine, &mut event, &[], Some(handle(2))).expect("route");
        PendingInput {
            protocol_event: Some(event),
            record: TerminalInputEvent {
                session_generation: 1,
                route_generation: String::from("1"),
                event: InputEvent::Key(KeyEvent {
                    key: TerminalKey::Enter,
                    modifiers: Modifiers::empty(),
                    protocol: KeyboardProtocol::Classic,
                    phase: KeyPhase::Press,
                    shifted_key: None,
                    base_layout_key: None,
                    text: None,
                }),
            },
            sequence,
            target,
            hit_test: None,
            admission_id: sequence,
            transaction: 1,
            context: CommitContext::default(),
            pixel_authority_epoch: 1,
            resident_bytes: 0,
        }
    }

    fn observe(
        dispatcher: &NativeInputDispatcher,
        pending: &PendingInput,
        command_sequence: u64,
    ) -> (super::NativeInputObservation, Vec<super::NativeEventObservation>) {
        let event = pending.protocol_event.clone().expect("protocol event");
        let mut dispatch = dispatcher.dispatch(event);
        if dispatch.emitted.is_some() {
            dispatcher.dispatch_command(
                &mut dispatch,
                EventSequence::new(command_sequence).expect("command sequence"),
            );
        }
        native_input_observation(dispatcher, pending, &dispatch).expect("key observation")
    }

    #[test]
    fn registered_dispatch_receipts_publish_real_route_witnesses() {
        let engine = routed_engine(true);
        let dispatcher = NativeInputDispatcher::from_engine(&engine, &[]).expect("dispatcher");
        let pending = pending_key(&engine, 1);

        let (input, events) = observe(&dispatcher, &pending, 2);

        assert_eq!(input.outcome, "completed");
        assert_eq!(input.callback_token.as_deref(), Some("7"));
        assert_eq!(input.target_id.as_deref(), Some("2"));
        assert_eq!(input.target_generation.as_deref(), Some("1"));
        assert!(input.registration.is_some());
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].outcome.as_deref(), Some("dispatched"));
        assert_eq!(events[1].sequence, "2");
        assert_eq!(events[1].registration, input.registration);
    }

    #[test]
    fn explicit_focus_is_shared_by_native_and_semantic_snapshots() {
        let engine = routed_engine(false);
        let focused = authority_snapshot(&engine, 1, &CommitContext::default(), Some(handle(2)))
            .expect("focused snapshot");
        assert_eq!(focused.focus.focused_node_id.as_deref(), Some("2"));
        assert_eq!(focused.semantic_snapshot.focused_node_id.as_deref(), Some("2"));

        let blurred = authority_snapshot(&engine, 2, &CommitContext::default(), None)
            .expect("blurred snapshot");
        assert_eq!(blurred.focus.focused_node_id, None);
        assert_eq!(blurred.semantic_snapshot.focused_node_id, None);
    }

    #[test]
    fn stale_focus_event_is_rejected_without_retargeting_input() {
        let engine = routed_engine(false);
        let mut event = focus(1, Some(handle(3)), true);
        let error = resolve_input_target(&engine, &mut event, &[], Some(handle(2)))
            .expect_err("removed focus target must be rejected");
        assert_eq!(error.message(), "focus target is stale");
    }

    #[test]
    fn focus_style_evidence_requires_a_live_focusable_node() {
        let engine = routed_engine(false);
        let focused = vec![(
            StyleCacheNodeIdentity::new(2, 1),
            StyleLocalVariantContext::new().with_focus(true),
        )];
        assert_eq!(
            committed_focus(&engine, &focused, None)
                .expect("focus evidence")
                .map(|handle| handle.node().get()),
            Some(2)
        );

        let stale = vec![(
            StyleCacheNodeIdentity::new(3, 1),
            StyleLocalVariantContext::new().with_focus(true),
        )];
        assert_eq!(
            committed_focus(&engine, &stale, None)
                .expect_err("stale focus evidence must be rejected")
                .message(),
            "commit focus evidence names a stale node"
        );
    }

    #[test]
    fn consecutive_keys_and_commands_use_one_collision_free_sequence_domain() {
        let engine = routed_engine(true);
        let dispatcher = NativeInputDispatcher::from_engine(&engine, &[]).expect("dispatcher");
        let mut assembler =
            TerminalEventAssembler::new(SessionId::new(1).expect("session")).expect("assembler");
        let first =
            pending_event(&engine, assembler.key(TerminalKey::Enter).expect("first key sequence"));
        let second =
            pending_event(&engine, assembler.key(TerminalKey::Enter).expect("second key sequence"));
        let first_command =
            assembler.reserve_owner_sequence().expect("first command sequence").get();
        let second_command =
            assembler.reserve_owner_sequence().expect("second command sequence").get();

        let (_, first_events) = observe(&dispatcher, &first, first_command);
        let (_, second_events) = observe(&dispatcher, &second, second_command);
        let sequences = first_events
            .iter()
            .chain(&second_events)
            .map(|event| event.sequence.parse::<u64>().expect("numeric event sequence"))
            .collect::<BTreeSet<_>>();

        assert_eq!(
            first_events.iter().map(|event| event.sequence.as_str()).collect::<Vec<_>>(),
            ["1", "3"]
        );
        assert_eq!(
            second_events.iter().map(|event| event.sequence.as_str()).collect::<Vec<_>>(),
            ["2", "4"]
        );
        assert_eq!(sequences.len(), 4);
    }

    #[test]
    fn retained_route_properties_cannot_fabricate_dispatch_success() {
        let engine = routed_engine(false);
        let dispatcher = NativeInputDispatcher::from_engine(&engine, &[]).expect("dispatcher");
        let pending = pending_key(&engine, 1);

        let (input, events) = observe(&dispatcher, &pending, 2);

        assert_eq!(input.outcome, "rejected");
        assert!(input.registration.is_none());
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].outcome.as_deref(), Some("ignored"));
    }

    #[test]
    fn removed_dispatch_registration_is_reported_stale() {
        let engine = routed_engine(true);
        let dispatcher = NativeInputDispatcher::from_engine(&engine, &[]).expect("dispatcher");
        let registration = dispatcher.routes.values().next().expect("registration");
        assert!(registration.handle.remove());
        let pending = pending_key(&engine, 1);

        let (input, events) = observe(&dispatcher, &pending, 2);

        assert_eq!(input.outcome, "stale");
        assert!(input.registration.is_none());
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].outcome.as_deref(), Some("stale"));
    }

    #[test]
    fn deleted_focus_target_is_not_reused_by_a_later_key_route() {
        let root = handle(1);
        let child = handle(2);
        let mut engine = Engine::new();
        engine
            .apply_batch(
                &MutationBatch::new(
                    CURRENT_PROTOCOL_REVISION,
                    vec![
                        Mutation::CreateRoot { handle: root },
                        Mutation::CreateText { handle: child, parent: root, text: text("ready") },
                        Mutation::SetStyle {
                            handle: child,
                            name: text("focusable"),
                            value: PropertyValue::Bool(true),
                        },
                        Mutation::Append { parent: root, child },
                        Mutation::Commit { transaction: TransactionId::new(1).expect("tx") },
                    ],
                )
                .expect("mount"),
            )
            .expect("mount applies");

        let mut first = key(1);
        let routed = resolve_input_target(&engine, &mut first, &[], Some(child))
            .expect("route")
            .expect("current focus target");
        assert_eq!(routed.node, 2);

        engine
            .apply_batch(
                &MutationBatch::new(
                    CURRENT_PROTOCOL_REVISION,
                    vec![
                        Mutation::Delete { handle: child },
                        Mutation::Commit { transaction: TransactionId::new(2).expect("tx") },
                    ],
                )
                .expect("delete"),
            )
            .expect("delete applies");
        let mut second = key(2);
        assert!(
            resolve_input_target(&engine, &mut second, &[], Some(child))
                .expect("route deleted target")
                .is_none()
        );
        assert!(matches!(second, SemanticEvent::Key { target: None, .. }));

        let dispatcher = NativeInputDispatcher::from_engine(&engine, &[]).expect("dispatcher");
        let pending = pending_key(&engine, 2);
        let (input, events) = observe(&dispatcher, &pending, 3);
        assert_eq!(input.outcome, "rejected");
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].outcome.as_deref(), Some("ignored"));
    }

    #[test]
    fn sensitive_semantics_redact_value_text_range_and_projection() {
        let root = handle(1);
        let child = handle(2);
        let mut engine = Engine::new();
        engine
            .apply_batch(
                &MutationBatch::new(
                    CURRENT_PROTOCOL_REVISION,
                    vec![
                        Mutation::CreateRoot { handle: root },
                        Mutation::CreateText { handle: child, parent: root, text: text("secret") },
                        Mutation::SetProperty {
                            handle: child,
                            name: text("semanticRole"),
                            value: PropertyValue::Text(text("textbox")),
                        },
                        Mutation::SetProperty {
                            handle: child,
                            name: text("semanticValue"),
                            value: PropertyValue::Text(text("secret")),
                        },
                        Mutation::SetProperty {
                            handle: child,
                            name: text("semanticSensitive"),
                            value: PropertyValue::Bool(true),
                        },
                        Mutation::Append { parent: root, child },
                        Mutation::Commit { transaction: TransactionId::new(1).expect("tx") },
                    ],
                )
                .expect("sensitive scene"),
            )
            .expect("sensitive scene applies");

        let snapshot =
            authority_snapshot(&engine, 1, &CommitContext::default(), None).expect("snapshot");
        let node = snapshot.semantic_snapshot.nodes.first().expect("semantic node");
        assert!(node.redacted);
        assert_eq!(node.name, "textbox");
        assert!(node.value.is_none());
        assert!(node.text_range.is_none());
        assert_eq!(snapshot.semantic_snapshot.textual_projection[0].text, "");
        assert!(snapshot.semantic_snapshot.live_updates.is_empty());
        assert!(!format!("{:?}", snapshot.semantic_snapshot).contains("secret"));
    }
}

/// Opaque native session handle exposed to Node-API.
///
/// The state is intentionally private. JavaScript receives only the handle's
/// methods and cannot inspect or retain native implementation state.
pub struct NativeSession {
    pub(super) state: Arc<Mutex<SessionState>>,
    dispose_gate: DisposalGate,
    pub(super) pixel_surfaces: PixelSurfaceLedger,
    #[cfg(feature = "napi")]
    motion_owner: Mutex<Option<MotionOwner<NativeMotionClock>>>,
    worker: WorkerHandle,
    wake_count: Arc<AtomicU64>,
    pub(super) wake_handler: Arc<Mutex<Option<WakeHandler>>>,
    wake_dispatch: Arc<Mutex<()>>,
    wake_cleanup_complete: Arc<AtomicBool>,
    #[cfg(feature = "standalone")]
    ready_publication_clock: Arc<Mutex<Option<NativeReadyPublicationClock>>>,
    #[cfg(test)]
    wake_dispatch_hook: Option<Arc<WakeDispatchHook>>,
}

impl NativeSession {
    pub fn new_handle() -> Self {
        Self::with_event_limit_and_mode(DEFAULT_EVENT_LIMIT, NativeTerminalMode::Physical)
    }

    pub fn new_headless_handle() -> Self {
        Self::with_event_limit_and_mode(DEFAULT_EVENT_LIMIT, NativeTerminalMode::Headless)
    }

    #[cfg(test)]
    pub(super) fn with_event_limit(event_limit: usize) -> Self {
        Self::with_event_limit_and_mode(event_limit, NativeTerminalMode::Headless)
    }

    #[cfg(test)]
    pub(super) fn with_event_limit_and_physical_terminal(event_limit: usize) -> Self {
        Self::with_event_limit_and_mode(event_limit, NativeTerminalMode::Physical)
    }

    #[cfg(test)]
    pub(super) fn lock_physical_terminal_test() -> std::sync::MutexGuard<'static, ()> {
        PHYSICAL_TERMINAL_TEST_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    #[cfg(test)]
    pub(super) fn with_event_limit_and_trusted_graphics(event_limit: usize) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            None,
            None,
            None,
            None,
            None,
            None,
            true,
        )
    }

    #[cfg(test)]
    pub(super) fn with_event_limit_and_trusted_graphics_and_output_failure_hook(
        event_limit: usize,
        output_failure_hook: Arc<OutputFailureHook>,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            None,
            None,
            Some(output_failure_hook),
            None,
            None,
            None,
            true,
        )
    }

    #[cfg(test)]
    pub(super) fn with_event_limit_and_trusted_graphics_and_render_hook(
        event_limit: usize,
        render_delay_hook: Arc<RenderDelayHook>,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            None,
            Some(render_delay_hook),
            None,
            None,
            None,
            None,
            true,
        )
    }

    #[cfg(test)]
    pub(super) fn with_event_limit_and_trusted_graphics_and_render_and_output_failure_hooks(
        event_limit: usize,
        render_delay_hook: Arc<RenderDelayHook>,
        output_failure_hook: Arc<OutputFailureHook>,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            None,
            Some(render_delay_hook),
            Some(output_failure_hook),
            None,
            None,
            None,
            true,
        )
    }

    fn with_event_limit_and_mode(event_limit: usize, terminal_mode: NativeTerminalMode) -> Self {
        Self::with_event_limit_and_hook(
            terminal_mode,
            event_limit,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            false,
        )
    }

    #[cfg_attr(
        test,
        expect(
            clippy::too_many_arguments,
            reason = "The test seam carries terminal mode and independent worker fault hooks."
        )
    )]
    fn with_event_limit_and_hook(
        terminal_mode: NativeTerminalMode,
        event_limit: usize,
        #[cfg(test)] wake_dispatch_hook: Option<Arc<WakeDispatchHook>>,
        #[cfg(test)] render_delay_hook: Option<Arc<RenderDelayHook>>,
        #[cfg(test)] output_failure_hook: Option<Arc<OutputFailureHook>>,
        #[cfg(test)] output_delay_hook: Option<Arc<OutputDelayHook>>,
        #[cfg(test)] restoration_hook: Option<Arc<crate::terminal::RestorationHook>>,
        #[cfg(test)] startup_error: Option<BindingError>,
        #[cfg(test)] trusted_graphics: bool,
    ) -> Self {
        let initial_state = SessionState::with_event_limit(event_limit);
        let state = Arc::new(Mutex::new(initial_state));
        let wake_handler = Arc::new(Mutex::new(None));
        let wake_dispatch = Arc::new(Mutex::new(()));
        let notifier = WakeNotifier {
            handler: Arc::clone(&wake_handler),
            dispatch: Arc::clone(&wake_dispatch),
            #[cfg(test)]
            hook: wake_dispatch_hook.clone(),
        };
        let pixel_surfaces = PixelSurfaceLedger::new(PixelSurfaceLedger::next_session_id());
        #[cfg(feature = "standalone")]
        let ready_publication_clock = Arc::new(Mutex::new(None));
        Self {
            worker: WorkerHandle::start(
                Arc::clone(&state),
                &notifier,
                terminal_mode,
                pixel_surfaces.clone(),
                #[cfg(feature = "standalone")]
                Arc::clone(&ready_publication_clock),
                #[cfg(test)]
                render_delay_hook,
                #[cfg(test)]
                output_failure_hook,
                #[cfg(test)]
                output_delay_hook,
                #[cfg(test)]
                restoration_hook,
                #[cfg(test)]
                startup_error,
                #[cfg(test)]
                trusted_graphics,
            ),
            state,
            dispose_gate: DisposalGate::default(),
            pixel_surfaces,
            #[cfg(feature = "napi")]
            motion_owner: Mutex::new(None),
            wake_count: Arc::new(AtomicU64::new(0)),
            wake_handler,
            wake_dispatch,
            wake_cleanup_complete: Arc::new(AtomicBool::new(false)),
            #[cfg(feature = "standalone")]
            ready_publication_clock,
            #[cfg(test)]
            wake_dispatch_hook,
        }
    }

    #[cfg(test)]
    pub(super) fn with_event_limit_and_wake_hook(
        event_limit: usize,
        wake_dispatch_hook: Arc<WakeDispatchHook>,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            Some(wake_dispatch_hook),
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            false,
        )
    }

    #[cfg(test)]
    pub(super) fn with_event_limit_and_render_hook(
        event_limit: usize,
        render_delay_hook: Arc<RenderDelayHook>,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            None,
            Some(render_delay_hook),
            None,
            None,
            None,
            None,
            false,
        )
    }

    #[cfg(test)]
    pub(super) fn with_event_limit_and_output_failure_hook(
        event_limit: usize,
        output_failure_hook: Arc<OutputFailureHook>,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            None,
            None,
            Some(output_failure_hook),
            None,
            None,
            None,
            false,
        )
    }

    #[cfg(test)]
    pub(super) fn with_event_limit_and_render_and_output_failure_hooks(
        event_limit: usize,
        render_delay_hook: Arc<RenderDelayHook>,
        output_failure_hook: Arc<OutputFailureHook>,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            None,
            Some(render_delay_hook),
            Some(output_failure_hook),
            None,
            None,
            None,
            false,
        )
    }

    #[cfg(test)]
    pub(super) fn with_event_limit_and_headless_render_and_output_failure_hooks(
        event_limit: usize,
        render_delay_hook: Arc<RenderDelayHook>,
        output_failure_hook: Arc<OutputFailureHook>,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            None,
            Some(render_delay_hook),
            Some(output_failure_hook),
            None,
            None,
            None,
            false,
        )
    }

    #[cfg(test)]
    pub(super) fn with_event_limit_and_startup_error(
        event_limit: usize,
        startup_error: BindingError,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            None,
            None,
            None,
            None,
            None,
            Some(startup_error),
            false,
        )
    }

    #[cfg(test)]
    pub(super) fn with_event_limit_and_stalled_output(
        event_limit: usize,
        output_delay_hook: Arc<OutputDelayHook>,
        restoration_hook: Arc<crate::terminal::RestorationHook>,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Physical,
            event_limit,
            None,
            None,
            None,
            Some(output_delay_hook),
            Some(restoration_hook),
            None,
            false,
        )
    }

    fn dispatch_wake_locked(&self) -> BindingResult<()> {
        WakeNotifier {
            handler: Arc::clone(&self.wake_handler),
            dispatch: Arc::clone(&self.wake_dispatch),
            #[cfg(test)]
            hook: self.wake_dispatch_hook.clone(),
        }
        .dispatch_held()
    }

    /// Arm the standalone helper's worker-publication clock and return the
    /// shared same-domain clock used for admission and observation intervals.
    #[cfg(feature = "standalone")]
    pub fn enable_ready_publication_probe_handle(
        &self,
    ) -> BindingResult<NativeReadyPublicationClock> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        state.ensure_worker_available()?;
        state.worker_completion_probe_enabled = true;
        drop(state);
        let mut clock = self.ready_publication_clock.lock().map_err(|_| {
            BindingError::internal("native readiness publication clock lock is poisoned")
        })?;
        if clock.is_none() {
            *clock = Some(NativeReadyPublicationClock::new());
        }
        clock
            .as_ref()
            .cloned()
            .ok_or_else(|| BindingError::internal("native readiness publication clock is missing"))
    }

    /// Return a completed commit's worker publication timestamp without
    /// draining the event. This is a standalone-helper-only observation seam.
    #[cfg(feature = "standalone")]
    pub fn ready_publication_timestamp_handle(
        &self,
        transaction: &str,
    ) -> BindingResult<Option<u64>> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        #[cfg(feature = "standalone")]
        if let Ok(transaction) = transaction.parse::<u64>() {
            if let Some(timestamp) = state
                .worker_completion_receipts
                .get(&transaction)
                .filter(|state| state.ready_signaled)
                .and_then(|state| state.ready_publication_micros)
            {
                return Ok(Some(timestamp));
            }
        }
        Ok(state.completed.iter().find_map(|completion| match completion {
            CompletedCommit::Event { event, .. } if event.transaction == transaction => {
                event.ready_publication_micros
            }
            CompletedCommit::Event { .. } | CompletedCommit::Error(_) => None,
        }))
    }

    /// Return the fixed worker-phase receipt for a completed standalone
    /// commit without draining its event.
    #[cfg(feature = "standalone")]
    pub fn worker_completion_receipt_handle(
        &self,
        transaction: &str,
    ) -> BindingResult<Option<NativeWorkerCompletionReceipt>> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        let transaction = transaction
            .parse::<u64>()
            .map_err(|_| BindingError::invalid_input("native completion transaction is invalid"))?;
        Ok(state
            .worker_completion_receipts
            .get(&transaction)
            .filter(|state| state.ready_signaled)
            .map(|state| state.receipt))
    }

    fn ensure_input_admission_available(&self) -> BindingResult<()> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        state.ensure_worker_available()?;
        state.ensure_output_synchronized()
    }

    pub fn dispose_handle(&self) -> BindingResult<()> {
        self.dispose_gate.run(|| self.dispose_once())
    }

    fn dispose_once(&self) -> BindingResult<()> {
        {
            let _dispatch = self.wake_dispatch.lock().map_err(|_| {
                BindingError::internal("native session wake dispatch lock is poisoned")
            })?;
            let mut state = self
                .state
                .lock()
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
            if !state.disposed {
                state.dispose()?;
            }
            self.worker.notify();
        }
        #[cfg(feature = "napi")]
        {
            let mut owner = self
                .motion_owner
                .lock()
                .map_err(|_| BindingError::internal("native motion owner lock is poisoned"))?;
            if let Some(owner) = owner.as_mut() {
                owner.close();
            }
        }

        // A cancellation flag cannot preempt an in-flight physical write. Join
        // the worker before restoring modes so no stale bytes can follow it.
        self.worker.stop_and_join()?;
        self.worker.restoration_owner.release_after_worker_quiesced();
        self.worker.request_restoration()?;
        self.worker.restoration_owner.wait_for_restore(WORKER_SHUTDOWN_TIMEOUT)?;

        let wake_handler = {
            let mut handler_slot = self
                .wake_handler
                .lock()
                .map_err(|_| BindingError::internal("native session wake lock is poisoned"))?;
            handler_slot.take()
        };
        if let Some(wake_handler) = wake_handler {
            match abort_wake_handler(wake_handler) {
                Ok(()) => {}
                Err(WakeHandlerAbortError::StillReferenced { error, handler }) => {
                    let mut handler_slot = self.wake_handler.lock().map_err(|_| {
                        BindingError::internal("native session wake lock is poisoned")
                    })?;
                    *handler_slot = Some(handler);
                    return Err(error);
                }
                #[cfg(feature = "napi")]
                Err(WakeHandlerAbortError::Failed(error)) => return Err(error),
            }
        }
        self.wake_count.store(0, Ordering::Release);
        self.pixel_surfaces.clear()?;
        self.wake_cleanup_complete.store(true, Ordering::Release);
        Ok(())
    }

    pub fn is_disposed_handle(&self) -> BindingResult<bool> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        Ok(state.disposed && self.wake_cleanup_complete.load(Ordering::Acquire))
    }

    pub fn ensure_custom_paint_available_handle(&self) -> BindingResult<()> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        state.ensure_worker_available()?;
        state.ensure_output_synchronized()
    }

    pub fn pixel_surface_capability_handle(&self) -> BindingResult<NativePixelSurfaceCapability> {
        self.ensure_custom_paint_available_handle()?;
        self.pixel_surfaces.capability()
    }

    pub fn pixel_surface_max_resident_bytes_handle(&self) -> BindingResult<u32> {
        self.ensure_pixel_surface_available_handle()?;
        Ok(self.pixel_surfaces.max_resident_bytes())
    }

    pub fn admit_pixel_surface_handle(
        &self,
        request: NativePixelSurfaceRequest,
    ) -> BindingResult<NativePixelSurfaceAdmission> {
        self.ensure_custom_paint_available_handle()?;
        self.pixel_surfaces.admit(request)
    }

    pub fn prepare_replace_pixel_surface_handle(
        &self,
        current: &NativePixelSurfaceReceipt,
        request: NativePixelSurfaceRequest,
    ) -> BindingResult<NativePixelSurfaceAdmission> {
        self.ensure_custom_paint_available_handle()?;
        self.pixel_surfaces.prepare_replace(current, request)
    }

    pub fn commit_pixel_surface_replacement_handle(
        &self,
        current: &NativePixelSurfaceReceipt,
        replacement: &NativePixelSurfaceReceipt,
    ) -> BindingResult<NativePixelSurfaceSwapAcknowledgement> {
        self.ensure_custom_paint_available_handle()?;
        self.pixel_surfaces.commit_replace(current, replacement)
    }

    pub fn cleanup_pixel_surface_handle(
        &self,
        receipt: &NativePixelSurfaceReceipt,
    ) -> BindingResult<NativePixelSurfaceReceipt> {
        self.ensure_pixel_surface_available_handle()?;
        self.pixel_surfaces.cleanup(receipt)
    }

    pub fn abort_pixel_surface_handle(
        &self,
        receipt: &NativePixelSurfaceReceipt,
    ) -> BindingResult<()> {
        self.ensure_pixel_surface_available_handle()?;
        self.pixel_surfaces.abort(receipt)
    }

    fn ensure_pixel_surface_available_handle(&self) -> BindingResult<()> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        state.ensure_worker_available()
    }

    #[cfg(feature = "napi")]
    fn ensure_motion_available_handle(&self) -> BindingResult<()> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        state.ensure_worker_available()
    }

    #[cfg(feature = "napi")]
    fn motion_owner_handle(
        &self,
    ) -> BindingResult<std::sync::MutexGuard<'_, Option<MotionOwner<NativeMotionClock>>>> {
        let mut owner = self
            .motion_owner
            .lock()
            .map_err(|_| BindingError::internal("native motion owner lock is poisoned"))?;
        if owner.is_none() {
            *owner = Some(
                MotionOwner::new(
                    NativeMotionClock::new(),
                    sytui_terminal::DEFAULT_MOTION_DEADLINE_ENTRIES,
                    1,
                )
                .map_err(motion_owner_error)?,
            );
        }
        Ok(owner)
    }

    #[cfg(feature = "napi")]
    pub fn start_motion_handle(
        &self,
        request: NativeMotionStartRequest,
    ) -> BindingResult<Option<NativeMotionStart>> {
        self.ensure_motion_available_handle()?;
        let request = motion_start_request(&request)?;
        let mut owner = self.motion_owner_handle()?;
        owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?
            .start(request)
            .map_err(motion_owner_error)
            .map(|start| start.as_ref().map(project_motion_start))
    }

    #[cfg(feature = "napi")]
    pub fn poll_motion_handle(&self, maximum: u32) -> BindingResult<Vec<NativeMotionFrame>> {
        self.ensure_motion_available_handle()?;
        let maximum = usize::try_from(maximum).map_err(|_| {
            BindingError::invalid_input("native motion drain count is out of range")
        })?;
        if maximum == 0 {
            return Ok(Vec::new());
        }
        let mut owner = self.motion_owner_handle()?;
        let frames = owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?
            .poll_with_limit(maximum)
            .map_err(motion_owner_error)?;
        Ok(frames.into_iter().map(|frame| project_motion_frame(&frame)).collect())
    }

    #[cfg(feature = "napi")]
    pub fn next_motion_wake_handle(&self) -> BindingResult<Option<String>> {
        self.ensure_motion_available_handle()?;
        let mut owner = self.motion_owner_handle()?;
        Ok(owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?
            .next_wake_micros()
            .map(|value| value.to_string()))
    }

    #[cfg(feature = "napi")]
    pub fn motion_wake_delay_micros_handle(&self) -> BindingResult<Option<String>> {
        self.ensure_motion_available_handle()?;
        let mut owner = self.motion_owner_handle()?;
        let owner = owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?;
        Ok(owner
            .next_wake_micros()
            .map(|deadline| deadline.saturating_sub(owner.now_micros()).to_string()))
    }

    #[cfg(feature = "napi")]
    pub fn pending_motion_handle(&self) -> BindingResult<usize> {
        self.ensure_motion_available_handle()?;
        let mut owner = self.motion_owner_handle()?;
        Ok(owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?
            .len())
    }

    #[cfg(feature = "napi")]
    pub fn commit_motion_frame_handle(
        &self,
        identity: &str,
        generation: &str,
        sequence: &str,
        transaction: &str,
        accepted: bool,
    ) -> BindingResult<NativeMotionCommitAcknowledgement> {
        self.ensure_motion_available_handle()?;
        let identity = parse_motion_identity(identity)?;
        let generation = parse_motion_generation(generation, "native motion generation")?;
        let sequence = parse_motion_transaction(sequence)?;
        let transaction = parse_motion_transaction(transaction)?;
        let mut owner = self.motion_owner_handle()?;
        let owner = owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?;
        let handle = MotionHandle::from_parts(identity, generation, owner.session_epoch())
            .ok_or_else(|| BindingError::invalid_input("native motion handle is invalid"))?;
        owner
            .commit_frame(handle, sequence, transaction, accepted)
            .map(|result| project_motion_commit(result, transaction))
            .map_err(motion_owner_error)
    }

    #[cfg(feature = "napi")]
    pub fn cancel_motion_handle(&self, identity: &str, generation: &str) -> BindingResult<bool> {
        self.ensure_motion_available_handle()?;
        let identity = parse_motion_identity(identity)?;
        let generation = parse_motion_generation(generation, "native motion generation")?;
        let mut owner = self.motion_owner_handle()?;
        let owner = owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?;
        let handle = MotionHandle::from_parts(identity, generation, owner.session_epoch())
            .ok_or_else(|| BindingError::invalid_input("native motion handle is invalid"))?;
        owner.cancel(handle).map_err(motion_owner_error)
    }
}

fn commit_transaction(batch: &MutationBatch) -> BindingResult<u64> {
    batch
        .operations()
        .iter()
        .find_map(|operation| match operation {
            Mutation::Commit { transaction } => Some(transaction.get()),
            _ => None,
        })
        .ok_or_else(|| BindingError::internal("admitted mutation batch has no commit"))
}

fn frame_options(
    terminal: &NativeTerminal,
    columns: u16,
    context: &CommitContext,
) -> BindingResult<FramePipelineOptions> {
    let terminal_capabilities = terminal.capabilities();
    let terminal_color_depth = ansi_color_depth(terminal_capabilities.color_depth);
    let profile = context.profile.as_ref();
    let color_depth = effective_color_depth(terminal_color_depth, terminal.is_headless(), context)
        .unwrap_or(AnsiColorDepth::Monochrome);
    let headless = terminal.is_headless();
    // A headless session has no terminal probe. Keep its implicit fallback
    // control-free; an explicit profile or color request is the host's proof
    // that ANSI bytes are wanted on the owned output route.
    let plain_output = profile.is_some_and(|value| value.kind == OutputProfileKind::Plain)
        || (headless && profile.is_none() && context.color_depth.is_none() && !context.no_color);
    let snapshot_sync = capability_value(
        context.capability_snapshot.as_ref(),
        &["synchronized-output", "sync-output", "synchronized_output"],
    );
    let synchronized_output = if headless {
        snapshot_sync.unwrap_or(false)
    } else {
        terminal_capabilities.synchronized_output && snapshot_sync.unwrap_or(true)
    };
    let snapshot_cursor = capability_value(context.capability_snapshot.as_ref(), &["cursor"]);
    let mode_cursor = context.modes.as_ref().map(|modes| modes.cursor);
    let cursor = if headless {
        mode_cursor.unwrap_or(false) && snapshot_cursor.unwrap_or(true)
    } else {
        terminal_capabilities.cursor
            && mode_cursor.unwrap_or(true)
            && snapshot_cursor.unwrap_or(true)
    };
    let snapshot_osc8 = capability_value(context.capability_snapshot.as_ref(), &["osc-8", "osc8"]);
    let osc8 = profile.is_some_and(|value| value.osc8) && snapshot_osc8.unwrap_or(false);
    let mut options = FramePipelineOptions::new(columns);
    options.profile = context.unicode_profile;
    options.selection = context.selection;
    options.ansi.full_frame = context.full_frame;
    options.ansi.capabilities = AnsiCapabilities { color_depth, synchronized_output, cursor, osc8 };
    options.ansi.plain_output = plain_output;
    options.ansi.maximum_bytes = terminal.maximum_output()?;
    Ok(options)
}

fn profile_default_color_depth(profile: &ParsedOutputProfile) -> AnsiColorDepth {
    match profile.kind {
        OutputProfileKind::Plain => AnsiColorDepth::Monochrome,
        OutputProfileKind::Ansi => AnsiColorDepth::Ansi16,
        OutputProfileKind::Terminfo => {
            let name = profile.name.as_deref().unwrap_or_default().to_ascii_lowercase();
            if name.contains("256color") { AnsiColorDepth::Ansi256 } else { AnsiColorDepth::Ansi16 }
        }
    }
}

fn effective_color_depth(
    terminal_color_depth: AnsiColorDepth,
    headless: bool,
    context: &CommitContext,
) -> Option<AnsiColorDepth> {
    effective_color_depth_with_fallback(terminal_color_depth, headless, context, true)
}

fn effective_color_depth_with_fallback(
    terminal_color_depth: AnsiColorDepth,
    headless: bool,
    context: &CommitContext,
    fallback_to_terminal: bool,
) -> Option<AnsiColorDepth> {
    let profile = context.profile.as_ref();
    if context.no_color
        || profile.is_some_and(|value| value.no_color || value.kind == OutputProfileKind::Plain)
    {
        return Some(AnsiColorDepth::Monochrome);
    }
    let requested = match (context.color_depth, profile.and_then(|value| value.color_depth)) {
        (Some(context_depth), Some(profile_depth)) => {
            Some(lower_color_depth(context_depth, profile_depth))
        }
        (Some(depth), None) | (None, Some(depth)) => Some(depth),
        (None, None) => profile.map(profile_default_color_depth),
    };
    let requested = requested.or_else(|| fallback_to_terminal.then_some(terminal_color_depth))?;
    let available = if headless { requested } else { terminal_color_depth };
    Some(lower_color_depth(requested, available))
}

const fn ansi_color_depth(depth: sytui_terminal::TerminalColorDepth) -> AnsiColorDepth {
    match depth {
        sytui_terminal::TerminalColorDepth::Monochrome => AnsiColorDepth::Monochrome,
        sytui_terminal::TerminalColorDepth::Ansi16 => AnsiColorDepth::Ansi16,
        sytui_terminal::TerminalColorDepth::Ansi256 => AnsiColorDepth::Ansi256,
        sytui_terminal::TerminalColorDepth::TrueColor => AnsiColorDepth::TrueColor,
    }
}

fn lower_color_depth(requested: AnsiColorDepth, available: AnsiColorDepth) -> AnsiColorDepth {
    if color_depth_rank(requested) <= color_depth_rank(available) { requested } else { available }
}

const fn color_depth_rank(depth: AnsiColorDepth) -> u8 {
    match depth {
        AnsiColorDepth::Monochrome => 0,
        AnsiColorDepth::Ansi16 => 1,
        AnsiColorDepth::Ansi256 => 2,
        AnsiColorDepth::TrueColor => 3,
    }
}

fn pixel_geometry_from_trusted(
    layout: &LayoutResult,
    trusted: &KittyFrameGeometry,
) -> BindingResult<Option<PixelGeometry>> {
    if layout.viewport.columns != u32::from(trusted.columns)
        || layout.viewport.rows != u32::from(trusted.rows)
    {
        return Ok(None);
    }
    let generation = PixelGeometryGeneration::new(
        trusted.session_generation,
        trusted.route_generation.clone(),
        trusted.resize_generation,
    )
    .map_err(|error| {
        BindingError::invalid_input(format!("native graphics generation failed: {error}"))
    })?;
    let cell =
        PixelDimensions::try_new(trusted.cell_width, trusted.cell_height).map_err(|error| {
            BindingError::invalid_input(format!("native graphics cell geometry failed: {error}"))
        })?;
    let window =
        PixelDimensions::try_new(trusted.window_width, trusted.window_height).map_err(|error| {
            BindingError::invalid_input(format!("native graphics window geometry failed: {error}"))
        })?;
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(cell, generation.clone()),
        PixelGeometryEvidence::observed(window, generation.clone()),
    )
    .map_err(|error| {
        BindingError::invalid_input(format!("native graphics geometry failed: {error}"))
    })?;
    PixelGeometry::from_observed(layout, Some(&witness), &generation).map_err(|error| {
        BindingError::invalid_input(format!("native graphics projection failed: {error}"))
    })
}

fn style_cache_context(terminal: &NativeTerminal, pending: &PendingCommit) -> StyleCacheContext {
    let context = &pending.context;
    let terminal_capabilities = terminal.capabilities();
    let snapshot = context.capability_snapshot.as_ref();
    let route_generation = snapshot
        .and_then(|snapshot| snapshot.route_generation.parse::<u64>().ok())
        .unwrap_or(context.session_generation);
    let color_depth = style_cache_color_depth(terminal, context);
    let mouse = capability_value(snapshot, &["mouse", "mouse.cell"])
        .or_else(|| context.modes.map(|modes| modes.mouse))
        .or_else(|| (!terminal.is_headless()).then_some(terminal_capabilities.mouse));
    let synchronized_output =
        capability_value(snapshot, &["synchronized-output", "sync-output", "synchronized_output"])
            .or_else(|| {
                (!terminal.is_headless()).then_some(terminal_capabilities.synchronized_output)
            });
    let pixel_geometry = capability_value(snapshot, &["pixel-geometry", "mouse.pixel"])
        .or_else(|| terminal.trusted_graphics_geometry().map(|_| true));
    let media = capability_value(snapshot, &["media", "graphics", "kitty"]);
    let tier = if media == Some(true) || pixel_geometry == Some(true) {
        StyleCapabilityTier::Media
    } else if color_depth != StyleColorDepth::Unknown
        || mouse.is_some()
        || synchronized_output.is_some()
    {
        StyleCapabilityTier::EnhancedCell
    } else if !terminal.is_headless() {
        StyleCapabilityTier::Cell
    } else {
        StyleCapabilityTier::Unknown
    };
    let mut capabilities =
        StyleCapabilityEvidence::new(tier, route_generation).with_color_depth(color_depth);
    if let Some(mouse) = mouse {
        capabilities = capabilities.with_mouse(mouse);
    }
    if let Some(pixel_geometry) = pixel_geometry {
        capabilities = capabilities.with_pixel_geometry(pixel_geometry);
    }
    if let Some(synchronized_output) = synchronized_output {
        capabilities = capabilities.with_synchronized_output(synchronized_output);
    }
    let route = snapshot
        .and_then(|snapshot| snapshot.route.as_deref())
        .and_then(style_route_kind)
        .or_else(|| (!terminal.is_headless()).then_some(StyleRouteKind::Local))
        .unwrap_or(StyleRouteKind::Unknown);
    let motion = if context.reduced_motion == Some(true)
        || capability_value(snapshot, &["reduced-motion", "motion-reduce"]) == Some(true)
    {
        StyleMotionPreference::Reduced
    } else if context.reduced_motion == Some(false)
        || capability_value(snapshot, &["motion-safe", "motion-standard"]) == Some(true)
    {
        StyleMotionPreference::Standard
    } else {
        StyleMotionPreference::Unknown
    };
    let environment = StyleEnvironment::with_generations(
        StyleEnvironmentGenerations::new(
            route_generation,
            route_generation,
            context.session_generation,
        ),
        capabilities,
        StyleRouteEvidence::new(route, route_generation),
        StyleMotionEvidence::new(motion, context.session_generation),
    );
    let style_context = StyleCacheContext::new()
        .with_environment(environment)
        .with_viewport(pending.viewport.layout(), context.scene_revision.max(1));
    mouse.map_or(style_context, |value| style_context.with_local_mouse(value))
}

fn style_cache_color_depth(terminal: &NativeTerminal, context: &CommitContext) -> StyleColorDepth {
    let terminal_color_depth = ansi_color_depth(terminal.capabilities().color_depth);
    match effective_color_depth_with_fallback(
        terminal_color_depth,
        terminal.is_headless(),
        context,
        false,
    ) {
        Some(depth) => style_color_depth(depth),
        None if terminal.is_headless() => StyleColorDepth::Unknown,
        None => style_color_depth(terminal_color_depth),
    }
}

fn style_color_depth(depth: AnsiColorDepth) -> StyleColorDepth {
    match depth {
        AnsiColorDepth::Monochrome => StyleColorDepth::Monochrome,
        AnsiColorDepth::Ansi16 => StyleColorDepth::Ansi16,
        AnsiColorDepth::Ansi256 => StyleColorDepth::Ansi256,
        AnsiColorDepth::TrueColor => StyleColorDepth::TrueColor,
    }
}

fn style_route_kind(route: &str) -> Option<StyleRouteKind> {
    match route {
        "local" => Some(StyleRouteKind::Local),
        "remote" => Some(StyleRouteKind::Remote),
        "ssh" => Some(StyleRouteKind::Ssh),
        "tmux" => Some(StyleRouteKind::Tmux),
        "zellij" => Some(StyleRouteKind::Zellij),
        "mosh" => Some(StyleRouteKind::Mosh),
        "conpty" => Some(StyleRouteKind::Conpty),
        "nested" => Some(StyleRouteKind::Nested),
        "bandwidth-constrained" => Some(StyleRouteKind::BandwidthConstrained),
        _ => None,
    }
}

fn apply_pending_commit(
    candidate: &mut Engine,
    pending: &PendingCommit,
    terminal: &NativeTerminal,
    previous_focused_node: Option<HostHandle>,
    #[cfg(feature = "standalone")] mut completion: Option<&mut NativeWorkerCompletionRecorder>,
) -> BindingResult<(
    NativeEvent,
    sytui_engine::CommittedFrame,
    NativeAuthoritySnapshot,
    NativeInputDispatcher,
    HitTestIndex,
    Option<HostHandle>,
)> {
    let transaction = commit_transaction(&pending.batch)?;
    candidate.set_style_cache_context(style_cache_context(terminal, pending));
    candidate.set_style_state_evidence(&pending.context.style_states).map_err(|error| {
        BindingError::invalid_input(format!("native style state evidence was rejected: {error}"))
    })?;
    #[cfg(feature = "standalone")]
    candidate.apply_batch(&pending.batch).map_err(|error| {
        BindingError::invalid_input(format!("mutation batch rejected during execution: {error}"))
    })?;
    #[cfg(not(feature = "standalone"))]
    candidate.apply_batch(&pending.batch).map_err(|error| {
        BindingError::invalid_input(format!("mutation batch rejected during execution: {error}"))
    })?;
    #[cfg(feature = "standalone")]
    if let Some(trace) = completion.as_deref_mut() {
        trace.finish(NativeWorkerCompletionPhase::AcceptedMutation);
        trace.start(NativeWorkerCompletionPhase::StyleLayout);
    }
    let layout = if pending.context.overlays.is_empty() {
        candidate.layout(pending.viewport.layout())
    } else {
        candidate.layout_with_overlays(pending.viewport.layout(), pending.context.overlays.clone())
    }
    .map_err(|error| {
        BindingError::invalid_input(format!("native layout assembly failed: {error}"))
    })?;
    let geometry = NativeInteractionGeometry::from_layout(
        &layout,
        transaction,
        pending.context.session_generation,
        pending.context.scene_revision,
        pending.context.root_epoch,
        &pending.context.overlay_backdrops,
    )?;
    let modal_scope = topmost_modal_scope(candidate, &geometry)?;
    candidate.set_modal_scope(modal_scope).map_err(|error| {
        BindingError::invalid_input(format!("native modal scope assembly failed: {error}"))
    })?;
    let geometry = geometry.bind_targets(&pending.context.target_bindings)?;
    let hit_regions = native_hit_regions(candidate, &geometry, modal_scope.is_some())?;
    candidate.replace_hit_regions(&hit_regions).map_err(|error| {
        BindingError::invalid_input(format!("native hit geometry assembly failed: {error}"))
    })?;
    #[cfg(feature = "standalone")]
    if let Some(trace) = completion.as_deref_mut() {
        trace.finish(NativeWorkerCompletionPhase::StyleLayout);
        trace.start(NativeWorkerCompletionPhase::CompositionDamageOutput);
    }
    let options = frame_options(terminal, pending.viewport.columns, &pending.context)?;
    let pixel_geometry = terminal
        .trusted_graphics_geometry()
        .and_then(|trusted| pixel_geometry_from_trusted(&layout, &trusted).ok().flatten());
    let frame = match pixel_geometry {
        Some(geometry) => candidate.commit_frame_with_pixel_geometry(options, geometry),
        None => candidate.commit_frame_with_options(options),
    }
    .map_err(|error| {
        BindingError::invalid_input(format!("native frame assembly failed: {error}"))
    })?;
    let native_frame =
        NativeFrameSnapshot::from_committed(&frame, pending.context.unicode_profile)?;
    let ansi_spans = frame.ansi().spans().to_vec();
    let node_count = candidate.node_count();
    let mut event = NativeEvent::from(SemanticEvent { transaction, node_count });
    event.applied = Some(pending.context.clone().applied(
        transaction,
        &geometry,
        &native_frame,
        &ansi_spans,
    )?);
    let focused_node =
        committed_focus(candidate, &pending.context.style_states, previous_focused_node)?;
    let observables = authority_snapshot(candidate, transaction, &pending.context, focused_node)?;
    let input_dispatcher =
        NativeInputDispatcher::from_engine(candidate, &pending.context.target_bindings)?;
    Ok((event, frame, observables, input_dispatcher, candidate.hit_test_snapshot(), focused_node))
}

fn committed_focus(
    engine: &Engine,
    style_states: &[(StyleCacheNodeIdentity, StyleLocalVariantContext)],
    previous: Option<HostHandle>,
) -> BindingResult<Option<HostHandle>> {
    let mut explicit = None;
    let mut blurred = BTreeSet::new();
    for (identity, state) in style_states {
        match state.state(StyleLocalStateKey::Focus) {
            Some(true) => {
                if explicit.replace(*identity).is_some() {
                    return Err(BindingError::invalid_input(
                        "commit focus evidence names multiple nodes",
                    ));
                }
            }
            Some(false) => {
                blurred.insert((identity.id, identity.generation));
            }
            None => {}
        }
    }

    if let Some(identity) = explicit {
        let handle = scene_handle(engine, identity).ok_or_else(|| {
            BindingError::invalid_input("commit focus evidence names a stale node")
        })?;
        if !semantic_focusable_node(engine, handle) {
            // `focus` is also a style predicate. Ignore evidence on nodes that
            // cannot receive interaction focus instead of turning a visual
            // state update into an input admission failure.
            return Ok(previous.filter(|focused| semantic_focusable_node(engine, *focused)));
        }
        return Ok(Some(handle));
    }

    let Some(previous) = previous else { return Ok(None) };
    if blurred.contains(&(previous.node().get(), previous.generation().get())) {
        return Ok(None);
    }
    Ok(semantic_focusable_node(engine, previous).then_some(previous))
}

fn scene_handle(engine: &Engine, identity: StyleCacheNodeIdentity) -> Option<HostHandle> {
    let mut handles = Vec::new();
    for root in engine.roots() {
        collect_scene_handles(engine, root, &mut handles).ok()?;
    }
    handles.into_iter().find(|handle| {
        handle.node().get() == identity.id && handle.generation().get() == identity.generation
    })
}

fn assemble_input(
    records: Vec<TerminalInputEvent>,
    assembler: &mut TerminalEventAssembler,
) -> BindingResult<Vec<AssembledInputRecord>> {
    let mut events = Vec::new();
    for record in records {
        let source = record.clone();
        match assembler.assemble(record).map_err(|error| {
            BindingError::invalid_input(format!("terminal input event assembly failed: {error}"))
        })? {
            AssembledInput::Protocol(protocol_events) => {
                for protocol_event in protocol_events {
                    events.push(AssembledInputRecord {
                        sequence: protocol_event.sequence().get(),
                        protocol_event: Some(protocol_event),
                        record: source.clone(),
                    });
                }
            }
            AssembledInput::Terminal { sequence, event: terminal } => {
                events.push(AssembledInputRecord {
                    sequence: sequence.get(),
                    protocol_event: None,
                    record: TerminalInputEvent {
                        session_generation: source.session_generation,
                        route_generation: source.route_generation,
                        event: terminal,
                    },
                });
            }
        }
    }
    Ok(events)
}

fn native_hit_regions(
    engine: &Engine,
    geometry: &NativeInteractionGeometry,
    bind_modal_scopes: bool,
) -> BindingResult<Vec<HitRegion>> {
    geometry
        .hit_regions
        .iter()
        .map(|region| native_hit_region(engine, region, bind_modal_scopes))
        .collect::<BindingResult<Vec<_>>>()
}

fn native_hit_region(
    engine: &Engine,
    region: &NativeGeometryHitRegion,
    bind_modal_scope: bool,
) -> BindingResult<HitRegion> {
    let target = native_geometry_handle(&region.target, "native hit target")?;
    let owner = native_geometry_handle(&region.owner, "native hit owner")?;
    let mut hit = HitRegion::new(target, owner, native_interaction_rect(&region.rect));
    hit.clip_rect = region.clip_rect.as_ref().map(native_interaction_rect);
    hit.owner_span = region.owner_span.as_ref().map(native_interaction_rect);
    hit.scroll_offset = Some(ScrollOffset::new(
        i64::from(region.scroll_offset.columns),
        i64::from(region.scroll_offset.rows),
    ));
    hit.layer = if region.backdrop || region.modal_scope.is_some() {
        VisualLayer::Modal
    } else {
        VisualLayer::Content
    };
    hit.paint_order = u64::from(region.paint_order);
    hit.visible = region.visible;
    let node = engine.node(target).map_err(|error| {
        BindingError::invalid_input(format!("native hit target style failed: {error}"))
    })?;
    hit.pointer_events =
        match property_text(node.styles(), &["pointerEvents", "pointer-events"]).as_deref() {
            None | Some("auto") => PointerEvents::Auto,
            Some("none") => PointerEvents::None,
            Some(_) => {
                return Err(BindingError::invalid_input(
                    "native hit target pointer-events style is unsupported",
                ));
            }
        };
    hit.disabled =
        property_bool(node.styles(), "disabled") || property_bool(node.properties(), "disabled");
    hit.modal_backdrop = region.backdrop;
    hit.modal_scope = bind_modal_scope
        .then_some(region.modal_scope.as_ref())
        .flatten()
        .map(|scope| native_geometry_handle(scope, "native modal scope"))
        .transpose()?;
    if let Some(mask) = region.rounded_mask.as_ref() {
        let shape_generation = mask.shape_generation.parse::<u64>().map_err(|_| {
            BindingError::invalid_input("native rounded hit mask shape generation is invalid")
        })?;
        if shape_generation == 0 {
            return Err(BindingError::invalid_input(
                "native rounded hit mask shape generation must be non-zero",
            ));
        }
        let bounds = PaintRect::new(
            mask.bounds.column,
            mask.bounds.row,
            mask.bounds.width,
            mask.bounds.height,
        );
        if region.clip_rect.as_ref().is_some_and(|clip| {
            native_interaction_rect(clip) != native_interaction_rect(&mask.bounds)
        }) {
            return Err(BindingError::invalid_input(
                "native rounded hit mask bounds do not match its clip bounds",
            ));
        }
        let depth = usize::try_from(mask.depth)
            .map_err(|_| BindingError::invalid_input("native rounded hit mask depth is invalid"))?;
        hit.rounded_mask = Some(
            CrossPlaneClipMask::from_binary_data(bounds, depth, shape_generation, &mask.data)
                .map_err(|error| {
                    BindingError::invalid_input(format!(
                        "native rounded hit mask was rejected: {error}"
                    ))
                })?,
        );
    }
    Ok(hit)
}

fn topmost_modal_scope(
    engine: &Engine,
    geometry: &NativeInteractionGeometry,
) -> BindingResult<Option<HostHandle>> {
    let scope = geometry
        .placements
        .iter()
        .filter(|placement| placement.is_overlay && !placement.backdrop)
        .filter_map(|placement| {
            placement
                .modal_scope
                .as_ref()
                .map(|scope| (placement.z_index, placement.source_order, scope.clone()))
        })
        .max_by_key(|(z_index, source_order, _)| (*z_index, *source_order));
    let Some((_, _, scope)) = scope else { return Ok(None) };
    let session = engine
        .session()
        .ok_or_else(|| BindingError::invalid_state("native modal scope has no session"))?;
    let node = scope.native_node.parse::<u64>().map_err(|_| {
        BindingError::invalid_input("native modal scope node is not an unsigned 64-bit integer")
    })?;
    let node = NodeId::new(node)
        .map_err(|_| BindingError::invalid_input("native modal scope node is invalid"))?;
    let generation = scope.generation.parse::<u64>().map_err(|_| {
        BindingError::invalid_input(
            "native modal scope generation is not an unsigned 64-bit integer",
        )
    })?;
    let generation = NodeGeneration::new(generation)
        .map_err(|_| BindingError::invalid_input("native modal scope generation is invalid"))?;
    Ok(Some(HostHandle::new(session, node, generation)))
}

fn native_geometry_handle(target: &NativeGeometryTarget, label: &str) -> BindingResult<HostHandle> {
    let node = target.native_node.parse::<u64>().map_err(|_| {
        BindingError::internal(format!("{label} native node is not an unsigned 64-bit integer"))
    })?;
    let generation = target.generation.parse::<u64>().map_err(|_| {
        BindingError::internal(format!("{label} generation is not an unsigned 64-bit integer"))
    })?;
    let session = SessionId::new(1)
        .map_err(|_| BindingError::internal("native hit session generation is invalid"))?;
    let node = NodeId::new(node)
        .map_err(|_| BindingError::internal(format!("{label} native node is invalid")))?;
    let generation = NodeGeneration::new(generation)
        .map_err(|_| BindingError::internal(format!("{label} generation is invalid")))?;
    Ok(HostHandle::new(session, node, generation))
}

fn native_interaction_rect(rect: &crate::NativeGeometryRect) -> InteractionRect {
    InteractionRect::new(i64::from(rect.column), i64::from(rect.row), rect.width, rect.height)
}

fn same_geometry_target(left: &NativeGeometryTarget, right: &NativeGeometryTarget) -> bool {
    left.node == right.node
        && left.generation == right.generation
        && left.native_node == right.native_node
}

#[expect(
    clippy::too_many_arguments,
    reason = "The witness fields are intentionally explicit at this trust boundary."
)]
fn ensure_hit_witness(
    transaction: &str,
    session_generation: &str,
    scene_revision: &str,
    root_epoch: &str,
    columns: u32,
    rows: u32,
    geometry_hash: &str,
    applied: &AppliedCommit,
) -> BindingResult<()> {
    let current = &applied.applied;
    if transaction != current.transaction
        || session_generation != current.session_generation
        || scene_revision != current.scene_revision
        || root_epoch != current.root_epoch
        || columns != current.columns
        || rows != current.rows
        || geometry_hash != current.geometry.geometry_hash
    {
        return Err(BindingError::invalid_input("native hit-test commit witness is stale"));
    }
    Ok(())
}

fn native_rounded_mask(
    mask: &NativeGeometryMask,
    clip_rect: Option<&crate::NativeGeometryRect>,
) -> BindingResult<CrossPlaneClipMask> {
    let shape_generation = mask.shape_generation.parse::<u64>().map_err(|_| {
        BindingError::invalid_input("native rounded hit mask shape generation is invalid")
    })?;
    if shape_generation == 0 {
        return Err(BindingError::invalid_input(
            "native rounded hit mask shape generation must be non-zero",
        ));
    }
    if clip_rect
        .is_some_and(|clip| native_interaction_rect(clip) != native_interaction_rect(&mask.bounds))
    {
        return Err(BindingError::invalid_input(
            "native rounded hit mask bounds do not match its clip bounds",
        ));
    }
    let expected_pixels = u64::from(mask.bounds.width)
        .checked_mul(u64::from(mask.bounds.height))
        .and_then(|pixels| usize::try_from(pixels).ok())
        .ok_or_else(|| BindingError::invalid_input("native rounded hit mask bounds are invalid"))?;
    if expected_pixels != mask.data.len() {
        return Err(BindingError::invalid_input(
            "native rounded hit mask data length does not match its bounds",
        ));
    }
    let bounds =
        PaintRect::new(mask.bounds.column, mask.bounds.row, mask.bounds.width, mask.bounds.height);
    let depth = usize::try_from(mask.depth)
        .map_err(|_| BindingError::invalid_input("native rounded hit mask depth is invalid"))?;
    CrossPlaneClipMask::from_binary_data(bounds, depth, shape_generation, &mask.data).map_err(
        |error| {
            BindingError::invalid_input(format!("native rounded hit mask was rejected: {error}"))
        },
    )
}

enum WakeHandlerAbortError {
    StillReferenced {
        error: BindingError,
        handler: WakeHandler,
    },
    #[cfg(feature = "napi")]
    Failed(BindingError),
}

#[cfg_attr(
    feature = "napi",
    expect(
        deprecated,
        reason = "The pinned Node-API crate exposes abort through this deprecated compatibility method."
    )
)]
fn abort_wake_handler(wake_handler: WakeHandler) -> Result<(), WakeHandlerAbortError> {
    let inner = Arc::try_unwrap(wake_handler).map_err(|handler| {
        WakeHandlerAbortError::StillReferenced {
            error: BindingError::internal("native session wake handler is still in use"),
            handler,
        }
    })?;
    match inner {
        #[cfg(feature = "napi")]
        WakeHandlerInner::Native(wake_handler) => wake_handler.abort().map_err(|error| {
            WakeHandlerAbortError::Failed(BindingError::internal(format!(
                "failed to abort native wake handler: {error}"
            )))
        }),
        #[cfg(not(feature = "napi"))]
        WakeHandlerInner::Standalone => Ok(()),
        #[cfg(test)]
        WakeHandlerInner::Test(_) => Ok(()),
    }
}

#[cfg(all(test, feature = "napi"))]
mod viewport_tests {
    use std::sync::{
        Arc, Barrier,
        atomic::{AtomicBool, Ordering},
    };

    use super::{
        CommitContext, NativeSession, NativeTerminalModes, OutputFailureHook, OutputProfileKind,
        ParsedOutputProfile, PendingWork, RenderDelayHook, ansi_color_depth, effective_color_depth,
    };
    use crate::terminal::NativeTerminalMode;
    use crate::{
        BindingErrorKind, NativeCapabilityEvidence, NativeCapabilitySnapshot, NativeCommitContext,
        NativeMotionProperty, NativeMotionStartRequest, NativeMotionTiming,
        NativeMotionTransitionTrack, NativeMotionValue, NativeOutputProfile, NativeStyleDataState,
        NativeStyleStateEvidence, NativeTargetBinding,
    };
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch,
        NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
    };

    fn handle(node: u64) -> HostHandle {
        HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(node).expect("node"),
            NodeGeneration::new(1).expect("generation"),
        )
    }

    fn text(value: &str) -> BoundedText {
        BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES).expect("text")
    }

    fn root_batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: handle(1) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("root batch")
        .encode()
        .expect("encoded root batch")
    }

    fn dense_text_batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: handle(1) },
                Mutation::CreateText {
                    handle: handle(2), parent: handle(1), text: text("🙂abc")
                },
                Mutation::Append { parent: handle(1), child: handle(2) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("dense text batch")
        .encode()
        .expect("encoded dense text batch")
    }

    fn component_like_batch(transaction: u64, role: &str) -> Vec<u8> {
        let container = handle(2);
        let mut operations = vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::CreateView { handle: container, parent: handle(1) },
            Mutation::SetProperty {
                handle: container,
                name: text("role"),
                value: PropertyValue::Text(text(role)),
            },
            Mutation::Append { parent: handle(1), child: container },
        ];
        let mut next_node = 3;
        for index in 0..64 {
            if role == "grid" {
                let row = handle(next_node);
                next_node += 1;
                operations.extend([
                    Mutation::CreateView { handle: row, parent: container },
                    Mutation::SetProperty {
                        handle: row,
                        name: text("role"),
                        value: PropertyValue::Text(text("row")),
                    },
                    Mutation::SetStyle {
                        handle: row,
                        name: text("direction"),
                        value: PropertyValue::Text(text("row")),
                    },
                    Mutation::Append { parent: container, child: row },
                ]);
                for column in 0..3 {
                    let cell = handle(next_node);
                    next_node += 1;
                    operations.extend([
                        Mutation::CreateText {
                            handle: cell,
                            parent: row,
                            text: text(&format!("R{index:02}C{column}:value")),
                        },
                        Mutation::SetProperty {
                            handle: cell,
                            name: text("role"),
                            value: PropertyValue::Text(text("cell")),
                        },
                        Mutation::SetProperty {
                            handle: cell,
                            name: text("selectable"),
                            value: PropertyValue::Bool(true),
                        },
                        Mutation::Append { parent: row, child: cell },
                    ]);
                }
            } else {
                let item = handle(next_node);
                next_node += 1;
                let (item_role, label) = if role == "tree" {
                    ("treeitem", format!("  Tree item {index:02}"))
                } else {
                    ("listitem", format!("List item {index:02}"))
                };
                operations.extend([
                    Mutation::CreateText { handle: item, parent: container, text: text(&label) },
                    Mutation::SetProperty {
                        handle: item,
                        name: text("role"),
                        value: PropertyValue::Text(text(item_role)),
                    },
                    Mutation::SetProperty {
                        handle: item,
                        name: text("selectable"),
                        value: PropertyValue::Bool(true),
                    },
                    Mutation::Append { parent: container, child: item },
                ]);
            }
        }
        operations.push(Mutation::Commit {
            transaction: TransactionId::new(transaction).expect("transaction"),
        });
        MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
            .expect("component-like batch")
            .encode()
            .expect("encoded component-like batch")
    }

    fn incompressible_dense_batch(transaction: u64) -> Vec<u8> {
        let mut operations = Vec::new();
        let value = text(
            "abcdefghijklmnopqrstabcdefghijklmnopqrstabcdefghijklmnopqrstabcdefghijklmnopqrst",
        );
        let mut next_node = 2;
        for _ in 0..512 {
            let item = handle(next_node);
            next_node += 1;
            operations.extend([
                Mutation::CreateText { handle: item, parent: handle(1), text: value.clone() },
                Mutation::SetStyle {
                    handle: item,
                    name: text("foreground"),
                    value: PropertyValue::Text(text(&format!("truecolor:{next_node:06x}"))),
                },
                Mutation::Append { parent: handle(1), child: item },
            ]);
        }
        operations.push(Mutation::Commit {
            transaction: TransactionId::new(transaction).expect("transaction"),
        });
        MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
            .expect("incompressible dense batch")
            .encode()
            .expect("encoded incompressible dense batch")
    }

    fn long_child_batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateText {
                    handle: handle(2),
                    parent: handle(1),
                    text: BoundedText::try_from_str(
                        "abcdefghijklmnopqrstuvwxyz",
                        sytui_protocol::MAX_TEXT_BYTES,
                    )
                    .expect("text"),
                },
                Mutation::Append { parent: handle(1), child: handle(2) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("child batch")
        .encode()
        .expect("encoded child batch")
    }

    fn geometry_heavy_batch(transaction: u64, node_count: u64) -> Vec<u8> {
        let text =
            BoundedText::try_from_str("x", sytui_protocol::MAX_TEXT_BYTES).expect("geometry text");
        let mut operations = Vec::with_capacity(
            usize::try_from(node_count)
                .expect("geometry node count")
                .saturating_mul(2)
                .saturating_add(1),
        );
        for node in 2..=node_count.saturating_add(1) {
            operations.push(Mutation::CreateText {
                handle: handle(node),
                parent: handle(1),
                text: text.clone(),
            });
            operations.push(Mutation::Append { parent: handle(1), child: handle(node) });
        }
        operations.push(Mutation::Commit {
            transaction: TransactionId::new(transaction).expect("transaction"),
        });
        MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
            .expect("geometry-heavy batch")
            .encode()
            .expect("encoded geometry-heavy batch")
    }

    fn ambiguous_root_batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: handle(1) },
                Mutation::CreateText {
                    handle: handle(2),
                    parent: handle(1),
                    text: BoundedText::try_from_str("·", sytui_protocol::MAX_TEXT_BYTES)
                        .expect("ambiguous text"),
                },
                Mutation::SetStyle {
                    handle: handle(2),
                    name: BoundedText::try_from_str("width", sytui_protocol::MAX_TEXT_BYTES)
                        .expect("text width style"),
                    value: PropertyValue::Text(
                        BoundedText::try_from_str("cells:8", sytui_protocol::MAX_TEXT_BYTES)
                            .expect("text width"),
                    ),
                },
                Mutation::Append { parent: handle(1), child: handle(2) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("ambiguous root batch")
        .encode()
        .expect("encoded ambiguous root batch")
    }

    fn styled_root_batch(transaction: u64) -> Vec<u8> {
        styled_root_batch_with_colors(transaction, "red", None)
    }

    fn styled_root_batch_with_colors(
        transaction: u64,
        foreground: &str,
        background: Option<&str>,
    ) -> Vec<u8> {
        let mut operations = vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::CreateText {
                handle: handle(2),
                parent: handle(1),
                text: BoundedText::try_from_str("styled", sytui_protocol::MAX_TEXT_BYTES)
                    .expect("text"),
            },
            Mutation::SetStyle {
                handle: handle(2),
                name: BoundedText::try_from_str("foreground", sytui_protocol::MAX_TEXT_BYTES)
                    .expect("foreground style"),
                value: PropertyValue::Text(
                    BoundedText::try_from_str(foreground, sytui_protocol::MAX_TEXT_BYTES)
                        .expect("foreground value"),
                ),
            },
        ];
        if let Some(background) = background {
            operations.push(Mutation::SetStyle {
                handle: handle(2),
                name: BoundedText::try_from_str("background", sytui_protocol::MAX_TEXT_BYTES)
                    .expect("background style"),
                value: PropertyValue::Text(
                    BoundedText::try_from_str(background, sytui_protocol::MAX_TEXT_BYTES)
                        .expect("background value"),
                ),
            });
        }
        operations.extend([
            Mutation::Append { parent: handle(1), child: handle(2) },
            Mutation::Commit { transaction: TransactionId::new(transaction).expect("transaction") },
        ]);
        MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
            .expect("styled root batch")
            .encode()
            .expect("encoded styled root batch")
    }

    fn class_root_batch(transaction: u64, source: &str) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: handle(1) },
                Mutation::CreateText {
                    handle: handle(2),
                    parent: handle(1),
                    text: BoundedText::try_from_str("styled", sytui_protocol::MAX_TEXT_BYTES)
                        .expect("text"),
                },
                Mutation::SetStyleClasses {
                    handle: handle(2),
                    source: BoundedText::try_from_str(source, sytui_protocol::MAX_TEXT_BYTES)
                        .expect("class source"),
                },
                Mutation::Append { parent: handle(1), child: handle(2) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("class root batch")
        .encode()
        .expect("encoded class root batch")
    }

    fn style_state(node: u64, generation: u64, focus: Option<bool>) -> NativeStyleStateEvidence {
        NativeStyleStateEvidence {
            node: node.to_string(),
            generation: generation.to_string(),
            hover: None,
            focus,
            focus_visible: None,
            focus_within: None,
            active: None,
            selected: None,
            disabled: None,
            checked: None,
            expanded: None,
            data_states: None,
        }
    }

    fn empty_commit_batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![Mutation::Commit {
                transaction: TransactionId::new(transaction).expect("transaction"),
            }],
        )
        .expect("empty commit batch")
        .encode()
        .expect("encoded empty commit batch")
    }

    fn update_child_batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::SetText {
                    handle: handle(2),
                    text: BoundedText::try_from_str(
                        "updated-child",
                        sytui_protocol::MAX_TEXT_BYTES,
                    )
                    .expect("updated text"),
                },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("update batch")
        .encode()
        .expect("encoded update batch")
    }

    fn context(transaction: u64) -> NativeCommitContext {
        NativeCommitContext {
            session_generation: String::from("1"),
            scene_revision: transaction.to_string(),
            root_epoch: String::from("1"),
            columns: 20,
            rows: 4,
            frame: None,
            style_states: None,
            target_bindings: None,
            overlays: None,
            color_depth: None,
            no_color: None,
            profile: None,
            unicode_profile: None,
            capability_snapshot: None,
            reduced_motion: None,
            modes: None,
            full_frame: None,
            recovery_of_transaction: None,
            selection: None,
        }
    }

    #[test]
    fn effective_color_depth_clamps_context_and_profile_once() {
        let mut context = CommitContext::default();
        context.color_depth = Some(sytui_engine::AnsiColorDepth::TrueColor);
        context.profile = Some(ParsedOutputProfile {
            kind: OutputProfileKind::Terminfo,
            name: Some(String::from("xterm-256color")),
            color_depth: Some(sytui_engine::AnsiColorDepth::Ansi16),
            no_color: false,
            osc8: false,
        });
        assert_eq!(
            effective_color_depth(
                ansi_color_depth(sytui_terminal::TerminalColorDepth::TrueColor),
                false,
                &context
            ),
            Some(sytui_engine::AnsiColorDepth::Ansi16)
        );

        context.profile = None;
        context.no_color = true;
        assert_eq!(
            effective_color_depth(
                ansi_color_depth(sytui_terminal::TerminalColorDepth::TrueColor),
                false,
                &context
            ),
            Some(sytui_engine::AnsiColorDepth::Monochrome)
        );
    }

    #[test]
    fn headless_style_depth_stays_unknown_without_explicit_profile() {
        let terminal = crate::terminal::NativeTerminal::new_headless(
            super::DEFAULT_COLUMNS,
            super::DEFAULT_ROWS,
            super::DEFAULT_OUTPUT_BYTES,
        )
        .expect("headless terminal");
        assert_eq!(
            super::style_cache_color_depth(&terminal, &CommitContext::default()),
            sytui_engine::StyleColorDepth::Unknown
        );

        let context = CommitContext {
            profile: Some(ParsedOutputProfile {
                kind: OutputProfileKind::Ansi,
                name: None,
                color_depth: None,
                no_color: false,
                osc8: false,
            }),
            ..CommitContext::default()
        };
        assert_eq!(
            super::style_cache_color_depth(&terminal, &context),
            sytui_engine::StyleColorDepth::Ansi16
        );

        let conflicting = CommitContext {
            color_depth: Some(sytui_engine::AnsiColorDepth::TrueColor),
            profile: Some(ParsedOutputProfile {
                kind: OutputProfileKind::Terminfo,
                name: Some(String::from("xterm-256color")),
                color_depth: Some(sytui_engine::AnsiColorDepth::Ansi16),
                no_color: false,
                osc8: false,
            }),
            ..CommitContext::default()
        };
        assert_eq!(
            super::style_cache_color_depth(&terminal, &conflicting),
            sytui_engine::StyleColorDepth::Ansi16
        );
    }

    fn native_motion_request(policy: Option<&str>) -> NativeMotionStartRequest {
        let property = NativeMotionProperty {
            id: 140,
            name: String::from("opacity"),
            mode: String::from("interpolated"),
            value_kind: String::from("fixed-point"),
            invalidation: String::from("paint"),
        };
        let value = |raw: &str| NativeMotionValue {
            property: property.clone(),
            kind: String::from("fixed-point"),
            boolean: None,
            integer: None,
            raw: Some(raw.to_owned()),
            scale: Some(3),
            numerator: None,
            denominator: None,
            length: None,
            color: None,
            semantic_color: None,
            text: None,
            bytes: None,
            enumeration: None,
        };
        NativeMotionStartRequest {
            identity: String::from("2"),
            tracks: vec![NativeMotionTransitionTrack {
                property: property.clone(),
                from: value("0"),
                to: value("1000"),
            }],
            timing: NativeMotionTiming {
                duration_ms: 100,
                delay_ms: 0,
                easing: String::from("linear"),
                cubic_bezier: None,
                steps: None,
                repeat: Some(1),
                infinite: false,
                fill: String::from("none"),
                direction: String::from("normal"),
                play_state: String::from("running"),
            },
            policy: policy.map(str::to_owned),
        }
    }

    fn wait_for_ready_event(session: &NativeSession) {
        for _ in 0..100_000 {
            if session.pending_ready_events_handle().expect("ready event query") > 0 {
                return;
            }
            std::thread::yield_now();
        }
        panic!("native worker did not publish commit completion");
    }

    fn drain_ready_events(session: &NativeSession, maximum: u32) -> Vec<crate::NativeEvent> {
        wait_for_ready_event(session);
        session.drain_events_handle(maximum).expect("ready event drain")
    }

    #[test]
    fn native_motion_commit_acceptance_controls_playback_and_rejection_cancels() {
        let session = NativeSession::with_event_limit(2);
        let start = session
            .start_motion_handle(native_motion_request(None))
            .expect("motion start")
            .expect("full motion is admitted");
        assert!(!start.active);
        assert_eq!(session.pending_motion_handle().expect("pending motion"), 1);
        let rejected = session
            .commit_motion_frame_handle(
                &start.identity,
                &start.generation,
                &start.frame.sequence,
                "1",
                false,
            )
            .expect("rejected frame settlement");
        assert!(!rejected.accepted);
        assert!(rejected.cancelled);
        assert_eq!(session.pending_motion_handle().expect("cancelled motion"), 0);

        let start = session
            .start_motion_handle(native_motion_request(None))
            .expect("motion restart")
            .expect("full motion is admitted");
        let accepted = session
            .commit_motion_frame_handle(
                &start.identity,
                &start.generation,
                &start.frame.sequence,
                "2",
                true,
            )
            .expect("accepted frame settlement");
        assert!(accepted.accepted);
        assert!(accepted.active);
        assert!(accepted.next_wake_micros.is_some());
        assert!(session.motion_wake_delay_micros_handle().expect("motion wake delay").is_some());
        assert_eq!(session.pending_motion_handle().expect("active motion"), 1);
        session.dispose_handle().expect("dispose");
    }

    #[test]
    fn native_motion_reduced_policy_is_terminal_without_a_wake() {
        let session = NativeSession::with_event_limit(2);
        let start = session
            .start_motion_handle(native_motion_request(Some("reduced")))
            .expect("reduced motion start")
            .expect("reduced motion frame");
        assert!(start.frame.final_frame);
        assert_eq!(session.next_motion_wake_handle().expect("motion wake"), None);
        assert_eq!(session.motion_wake_delay_micros_handle().expect("motion wake delay"), None);
        let accepted = session
            .commit_motion_frame_handle(
                &start.identity,
                &start.generation,
                &start.frame.sequence,
                "1",
                true,
            )
            .expect("reduced frame settlement");
        assert!(accepted.accepted);
        assert!(!accepted.active);
        assert_eq!(session.pending_motion_handle().expect("reduced motion"), 0);
        session.dispose_handle().expect("dispose");
    }

    #[test]
    fn oversized_completed_frame_fails_before_output_publication() {
        let session = NativeSession::with_event_limit(2);
        session.state.lock().expect("state lock").maximum_output = 1;

        session
            .commit_with_context_handle(&root_batch(1), context(1))
            .expect("oversized frame admission");
        wait_for_ready_event(&session);
        let error =
            session.drain_events_handle(1).expect_err("oversized completed frame must fail");
        assert_eq!(error.kind(), BindingErrorKind::InvalidState);
        assert!(error.message().contains("completed frame payload"));
        assert_eq!(session.pending_output_handle().expect("output query"), 0);
        assert_eq!(session.state.lock().expect("state lock").completed_event_bytes, 0);
        session.dispose_handle().expect("dispose");
    }

    #[test]
    fn incompressible_completed_frame_rejects_before_publication() {
        let session = NativeSession::with_event_limit(2);
        session
            .commit_with_context_handle(&root_batch(1), context(1))
            .expect("initial frame admission");
        assert!(session.wait_for_commit_handle("1").expect("initial frame settlement"));
        session.drain_events_handle(1).expect("initial event drain");
        session.drain_output_handle(u32::MAX).expect("initial output drain");
        let retained_bytes = {
            let state = session.state.lock().expect("state lock");
            assert!(state.completed.is_empty());
            assert_eq!(
                state.last_applied_commit.as_ref().expect("initial applied witness").transaction,
                1
            );
            state.completed_event_bytes
        };
        assert!(retained_bytes > 0);

        let mut dense = context(2);
        dense.columns = 80;
        dense.rows = 512;
        session
            .commit_with_context_handle(&incompressible_dense_batch(2), dense)
            .expect("incompressible frame admission");
        assert!(session.wait_for_commit_handle("2").expect("incompressible frame settlement"));

        let error =
            session.drain_events_handle(1).expect_err("incompressible completed frame must fail");
        assert_eq!(error.kind(), BindingErrorKind::InvalidState);
        assert!(error.message().contains("completed frame payload exceeds resident byte limit"));
        assert_eq!(session.pending_output_handle().expect("output query"), 0);
        assert_eq!(session.pending_ready_events_handle().expect("ready event query"), 0);
        let state = session.state.lock().expect("state lock");
        assert_eq!(state.completed_event_bytes, retained_bytes);
        assert!(state.completed.is_empty());
        assert_eq!(
            state.last_applied_commit.as_ref().expect("preserved applied witness").transaction,
            1
        );
        drop(state);
        session.dispose_handle().expect("dispose");
    }

    #[test]
    fn completed_frame_backpressure_releases_on_event_drain() {
        let control = NativeSession::with_event_limit(3);
        control
            .commit_with_context_handle(&root_batch(1), context(1))
            .expect("control first frame admission");
        drain_ready_events(&control, 1);
        control
            .commit_with_context_handle(&long_child_batch(2), context(2))
            .expect("control second frame admission");
        wait_for_ready_event(&control);
        let second_event_bytes = control
            .state
            .lock()
            .expect("control state lock")
            .completed
            .front()
            .expect("control second completion")
            .resident_bytes();
        control.dispose_handle().expect("control dispose");

        let session = NativeSession::with_event_limit(3);
        session
            .commit_with_context_handle(&root_batch(1), context(1))
            .expect("first frame admission");
        wait_for_ready_event(&session);
        let (first_event_bytes, first_applied_bytes) = {
            let state = session.state.lock().expect("state lock");
            (
                state.completed_event_bytes,
                state
                    .last_applied_commit
                    .as_ref()
                    .expect("first applied witness")
                    .applied_resident_bytes,
            )
        };
        assert!(first_event_bytes > 0);
        assert!(first_event_bytes > first_applied_bytes);
        let overlap_limit =
            first_applied_bytes.checked_add(second_event_bytes).expect("overlap limit");
        assert!(
            first_event_bytes
                .checked_add(second_event_bytes)
                .is_some_and(|queued| queued > overlap_limit)
        );
        session.state.lock().expect("state lock").maximum_output = overlap_limit;

        session
            .commit_with_context_handle(&long_child_batch(2), context(2))
            .expect("second frame admission");
        let mut first_event_only = false;
        for _ in 0..100_000 {
            if session.pending_ready_events_handle().expect("ready event query") == 1 {
                first_event_only = true;
                break;
            }
            std::thread::yield_now();
        }
        assert!(first_event_only, "second frame must wait for resident capacity");
        assert_eq!(session.pending_ready_events_handle().expect("ready event query"), 1);
        assert_eq!(
            session.state.lock().expect("state lock").completed_event_bytes,
            first_event_bytes
        );

        let first = session.drain_events_handle(1).expect("first event drain");
        assert_eq!(first[0].transaction, "1");
        wait_for_ready_event(&session);
        let second = session.drain_events_handle(1).expect("second event drain");
        assert_eq!(second[0].transaction, "2");
        let state = session.state.lock().expect("state lock");
        assert_eq!(
            state.completed_event_bytes,
            state
                .last_applied_commit
                .as_ref()
                .expect("retained applied witness")
                .applied_resident_bytes
        );
        drop(state);
        session.dispose_handle().expect("dispose");
    }

    #[test]
    fn completed_frame_accounting_releases_on_dispose() {
        let session = NativeSession::with_event_limit(2);
        session.commit_with_context_handle(&root_batch(1), context(1)).expect("frame admission");
        wait_for_ready_event(&session);
        assert!(session.state.lock().expect("state lock").completed_event_bytes > 0);

        session.dispose_handle().expect("dispose");

        assert_eq!(session.state.lock().expect("state lock").completed_event_bytes, 0);
    }

    #[test]
    fn dense_completed_frame_respects_the_resident_limit() {
        let session = NativeSession::with_event_limit(2);
        let mut dense = context(1);
        dense.columns = 80;
        dense.rows = 512;
        session
            .commit_with_context_handle(&dense_text_batch(1), dense)
            .expect("dense frame admission");
        assert!(session.wait_for_commit_handle("1").expect("dense frame wait"));

        let resident_bytes = session.state.lock().expect("state lock").completed_event_bytes;
        assert!(resident_bytes <= super::DEFAULT_OUTPUT_BYTES);
        let event = session.drain_events_handle(1).expect("dense frame drain").remove(0);
        let frame = event.applied.expect("dense applied frame").native_frame;
        assert_eq!(frame.cells.len(), 80 * 512);
        assert!(frame.spans.iter().any(|span| span.text == "🙂"));
        assert!(
            frame
                .cells
                .iter()
                .any(|cell| cell.kind == "continuation" && cell.head_offset == Some(1))
        );
        session.dispose_handle().expect("dispose");
    }

    #[test]
    fn capped_component_like_frames_fit_and_preserve_the_public_event() {
        for (name, role) in [("List", "list"), ("Tree", "tree"), ("Table", "grid")] {
            let session = NativeSession::with_event_limit(2);
            let mut dense = context(1);
            dense.columns = 80;
            dense.rows = 512;
            session
                .commit_with_context_handle(&component_like_batch(1, role), dense)
                .unwrap_or_else(|error| {
                    panic!("{name} frame admission failed: {}", error.message())
                });
            assert!(session.wait_for_commit_handle("1").expect("component frame wait"));

            let resident_bytes = session.state.lock().expect("state lock").completed_event_bytes;
            assert!(
                resident_bytes <= super::DEFAULT_OUTPUT_BYTES,
                "{name} frame exceeded the resident limit: {resident_bytes}"
            );
            let retained = session
                .last_applied_commit_handle()
                .expect("retained applied query")
                .expect("retained applied frame");
            let event = session.drain_events_handle(1).expect("component frame drain").remove(0);
            let applied = event.applied.expect("component applied frame");
            assert_eq!(format!("{applied:?}"), format!("{retained:?}"));
            assert_eq!(applied.native_frame.cells.len(), 80 * 512);
            assert!(applied.native_frame.spans.iter().any(|span| span.selectable));
            assert!(applied.native_frame.spans.iter().any(|span| span.source_node.is_some()));
            drop(applied);
            drop(retained);

            let state = session.state.lock().expect("state lock");
            assert_eq!(
                state.completed_event_bytes,
                state
                    .last_applied_commit
                    .as_ref()
                    .expect("retained applied witness")
                    .applied_resident_bytes
            );
            drop(state);
            session.dispose_handle().expect("dispose");
        }
    }

    #[test]
    fn delayed_dense_replacement_keeps_the_old_and_new_frames_within_the_limit() {
        let hook = RenderDelayHook::new();
        let session = NativeSession::with_event_limit_and_render_hook(2, Arc::clone(&hook));
        let mut first_context = context(1);
        first_context.columns = 80;
        first_context.rows = 512;
        session
            .commit_with_context_handle(&dense_text_batch(1), first_context)
            .expect("first dense frame admission");
        hook.entered.wait();
        hook.release.wait();
        assert!(session.wait_for_commit_handle("1").expect("first dense frame wait"));
        let first = session.drain_events_handle(1).expect("first dense frame drain").remove(0);
        assert_eq!(first.transaction, "1");
        drop(first);
        let first_applied_bytes = {
            let state = session.state.lock().expect("state lock");
            let applied = state.last_applied_commit.as_ref().expect("first applied witness");
            assert_eq!(state.completed_event_bytes, applied.applied_resident_bytes);
            applied.applied_resident_bytes
        };

        hook.armed.store(true, Ordering::Release);
        let mut second_context = context(2);
        second_context.columns = 80;
        second_context.rows = 512;
        session
            .commit_with_context_handle(&update_child_batch(2), second_context)
            .expect("second dense frame admission");
        hook.entered.wait();
        {
            let state = session.state.lock().expect("state lock");
            assert_eq!(state.completed_event_bytes, first_applied_bytes);
            assert_eq!(
                state.last_applied_commit.as_ref().expect("delayed applied witness").transaction,
                1
            );
        }
        hook.release.wait();
        assert!(session.wait_for_commit_handle("2").expect("second dense frame wait"));
        {
            let state = session.state.lock().expect("state lock");
            let second_event_bytes =
                state.completed.front().expect("second completion").resident_bytes();
            assert!(
                first_applied_bytes
                    .checked_add(second_event_bytes)
                    .is_some_and(|overlap| overlap <= super::DEFAULT_OUTPUT_BYTES),
                "dense applied-frame replacement exceeded the resident limit"
            );
            assert_eq!(state.completed_event_bytes, second_event_bytes);
            assert_eq!(
                state
                    .last_applied_commit
                    .as_ref()
                    .expect("replacement applied witness")
                    .transaction,
                2
            );
        }
        let second = session.drain_events_handle(1).expect("second dense frame drain").remove(0);
        assert_eq!(second.transaction, "2");
        let state = session.state.lock().expect("state lock");
        assert_eq!(
            state.completed_event_bytes,
            state
                .last_applied_commit
                .as_ref()
                .expect("final applied witness")
                .applied_resident_bytes
        );
        drop(state);
        session.dispose_handle().expect("dispose");
    }

    #[test]
    fn retained_applied_overlap_rejects_without_dropping_the_public_witness() {
        let session = NativeSession::with_event_limit(2);
        let mut first_context = context(1);
        first_context.columns = 80;
        first_context.rows = 512;
        session
            .commit_with_context_handle(&dense_text_batch(1), first_context)
            .expect("first dense frame admission");
        assert!(session.wait_for_commit_handle("1").expect("first dense frame wait"));
        let first_event_bytes = {
            let state = session.state.lock().expect("state lock");
            state.completed.front().expect("first completion").resident_bytes()
        };
        session.drain_events_handle(1).expect("first dense frame drain");
        let first_applied_bytes = {
            let mut state = session.state.lock().expect("state lock");
            let bytes = state
                .last_applied_commit
                .as_ref()
                .expect("first applied witness")
                .applied_resident_bytes;
            assert!(bytes < first_event_bytes);
            assert_eq!(state.completed_event_bytes, bytes);
            state.maximum_output = first_event_bytes;
            bytes
        };

        let mut second_context = context(2);
        second_context.columns = 80;
        second_context.rows = 512;
        session
            .commit_with_context_handle(&empty_commit_batch(2), second_context)
            .expect("second dense frame admission");
        assert!(session.wait_for_commit_handle("2").expect("second dense frame settlement"));
        let error =
            session.drain_events_handle(1).expect_err("retained applied overlap must reject");
        assert_eq!(error.kind(), BindingErrorKind::InvalidState);
        assert!(error.message().contains("plus retained applied frame"));
        let state = session.state.lock().expect("state lock");
        assert_eq!(state.completed_event_bytes, first_applied_bytes);
        assert_eq!(
            state.last_applied_commit.as_ref().expect("preserved applied witness").transaction,
            1
        );
        drop(state);
        assert_eq!(
            session
                .last_applied_commit_handle()
                .expect("last applied query")
                .expect("last applied witness")
                .transaction,
            "1"
        );
        session.dispose_handle().expect("dispose");
    }

    #[test]
    fn geometry_heavy_completed_event_backpressure_releases_on_event_drain() {
        let heavy_batch = geometry_heavy_batch(2, 256);
        let control = NativeSession::with_event_limit(4);
        control
            .commit_with_context_handle(&root_batch(1), context(1))
            .expect("control root admission");
        drain_ready_events(&control, 1);
        control
            .commit_with_context_handle(&heavy_batch, context(2))
            .expect("control geometry admission");
        wait_for_ready_event(&control);
        let heavy_bytes = control.state.lock().expect("state lock").completed_event_bytes;
        assert!(heavy_bytes > 0);
        control.drain_events_handle(1).expect("control geometry drain");
        control.dispose_handle().expect("control dispose");

        let session = NativeSession::with_event_limit(4);
        session.commit_with_context_handle(&root_batch(1), context(1)).expect("root admission");
        wait_for_ready_event(&session);
        let (first_bytes, first_applied_bytes) = {
            let state = session.state.lock().expect("state lock");
            (
                state.completed_event_bytes,
                state
                    .last_applied_commit
                    .as_ref()
                    .expect("first applied witness")
                    .applied_resident_bytes,
            )
        };
        assert!(heavy_bytes > first_bytes);
        let overlap_limit = first_applied_bytes.checked_add(heavy_bytes).expect("overlap limit");
        assert!(first_bytes.checked_add(heavy_bytes).is_some_and(|queued| queued > overlap_limit));
        session.state.lock().expect("state lock").maximum_output = overlap_limit;
        session.commit_with_context_handle(&heavy_batch, context(2)).expect("geometry admission");

        let mut first_event_only = false;
        for _ in 0..100_000 {
            if session.pending_ready_events_handle().expect("ready event query") == 1 {
                first_event_only = true;
                break;
            }
            std::thread::yield_now();
        }
        assert!(first_event_only, "geometry payload must wait for resident capacity");
        assert_eq!(session.pending_ready_events_handle().expect("ready event query"), 1);

        let first = session.drain_events_handle(1).expect("root event drain");
        assert_eq!(first[0].transaction, "1");
        wait_for_ready_event(&session);
        let heavy = session.drain_events_handle(1).expect("geometry event drain");
        assert_eq!(heavy[0].transaction, "2");
        let state = session.state.lock().expect("state lock");
        assert_eq!(
            state.completed_event_bytes,
            state
                .last_applied_commit
                .as_ref()
                .expect("retained applied witness")
                .applied_resident_bytes
        );
        drop(state);
        session.dispose_handle().expect("dispose");
    }

    fn styled_output(color_depth: Option<&str>, no_color: Option<bool>) -> Vec<u8> {
        let session = NativeSession::with_event_limit(2);
        let mut context = context(1);
        context.color_depth = color_depth.map(String::from);
        context.no_color = no_color;
        session
            .commit_with_context_handle(&styled_root_batch(1), context)
            .expect("styled commit accepted");
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).expect("styled output")
    }

    fn arbitrary_rgb_output(color_depth: &str) -> String {
        let session = NativeSession::with_event_limit_and_mode(2, NativeTerminalMode::Headless);
        let mut context = context(1);
        context.color_depth = Some(String::from(color_depth));
        session
            .commit_with_context_handle(
                &styled_root_batch_with_colors(1, "truecolor:12abef", Some("truecolor:345678")),
                context,
            )
            .expect("arbitrary RGB commit accepted");
        drain_ready_events(&session, 1);
        String::from_utf8(session.drain_output_handle(u32::MAX).expect("arbitrary RGB output"))
            .expect("arbitrary RGB output UTF-8")
    }

    fn headless_output(context: NativeCommitContext) -> Vec<u8> {
        let session = NativeSession::with_event_limit_and_mode(2, NativeTerminalMode::Headless);
        session
            .commit_with_context_handle(&styled_root_batch(1), context)
            .expect("headless styled commit accepted");
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).expect("headless styled output")
    }

    fn class_output(source: &str, mut context: NativeCommitContext) -> String {
        context.columns = context.columns.max(20);
        let session = NativeSession::with_event_limit_and_mode(2, NativeTerminalMode::Headless);
        session
            .commit_with_context_handle(&class_root_batch(1, source), context)
            .expect("headless class commit accepted");
        drain_ready_events(&session, 1);
        String::from_utf8(session.drain_output_handle(u32::MAX).expect("class output"))
            .expect("class output UTF-8")
    }

    fn evidence(feature: &str) -> NativeCapabilityEvidence {
        NativeCapabilityEvidence {
            feature: feature.to_owned(),
            state: String::from("observed"),
            source: String::from("probe"),
            route_generation: String::from("1"),
            recognition: String::from("confirmed"),
            conflict: false,
        }
    }

    #[test]
    fn pixel_surface_capability_comes_from_the_live_terminal_route() {
        let headless = NativeSession::new_headless_handle();
        assert!(headless.pixel_surface_capability_handle().is_err());

        let supported = NativeSession::with_event_limit_and_trusted_graphics(2);
        let capability = supported.pixel_surface_capability_handle().expect("capability");
        assert_eq!(capability.session_generation, "7");
        assert_eq!(capability.route_generation, "kitty");
        assert_eq!((capability.columns, capability.rows), (80, 24));
        assert_eq!((capability.cell_width, capability.cell_height), (8, 16));
        assert_eq!((capability.window_width, capability.window_height), (640, 384));
    }

    #[test]
    fn contextual_color_profile_is_applied_by_the_native_encoder() {
        let ansi16 = String::from_utf8(styled_output(Some("ansi16"), Some(false)))
            .expect("native ANSI16 output");
        assert!(ansi16.contains("\x1b[0;31;49m"));

        let monochrome = String::from_utf8(styled_output(Some("ansi16"), Some(true)))
            .expect("native monochrome output");
        assert!(monochrome.contains("\x1b[0m"));
        assert!(!monochrome.contains(";31;"));
    }

    #[test]
    fn arbitrary_rgb_style_values_preserve_truecolor_and_lower_to_ansi256() {
        let truecolor = arbitrary_rgb_output("truecolor");
        assert!(truecolor.contains("38;2;18;171;239"));
        assert!(truecolor.contains("48;2;52;86;120"));

        let ansi256 = arbitrary_rgb_output("ansi256");
        assert!(ansi256.contains("38;5;"));
        assert!(ansi256.contains("48;5;"));
        assert!(!ansi256.contains("38;2;"));
        assert!(!ansi256.contains("48;2;"));
    }

    #[test]
    fn contextual_color_profile_rejects_unknown_depth_before_admission() {
        let session = NativeSession::with_event_limit(2);
        let mut context = context(1);
        context.color_depth = Some(String::from("indexed"));
        let error = session
            .commit_with_context_handle(&root_batch(1), context)
            .expect_err("unknown color depth must be rejected");
        assert_eq!(error.kind(), crate::BindingErrorKind::InvalidInput);
    }

    #[test]
    fn committed_capability_evidence_activates_native_classes() {
        let mut context = context(1);
        context.columns = 800;
        context.color_depth = Some(String::from("truecolor"));
        context.capability_snapshot = Some(NativeCapabilitySnapshot {
            route: Some(String::from("local")),
            route_generation: String::from("1"),
            evidence: vec![evidence("media")],
        });
        let output = class_output("media:bg-red", context);
        assert!(
            output.contains("48;2;128;0;0"),
            "media variant did not publish background: {output:?}"
        );
    }

    #[test]
    fn native_responsive_classes_use_the_committed_viewport_and_fail_closed_without_state() {
        let output = class_output("sm:text-red", context(1));
        assert!(
            !output.contains("38;2;128;0;0"),
            "responsive class activated without viewport: {output:?}"
        );

        let mut wide = context(1);
        wide.columns = 800;
        wide.color_depth = Some(String::from("truecolor"));
        let output = class_output("sm:text-red", wide);
        assert!(
            output.contains("38;2;128;0;0"),
            "responsive class ignored committed viewport: {output:?}"
        );

        let output = class_output("hover:text-red", context(1));
        assert!(
            !output.contains("38;2;128;0;0"),
            "local hover activated without state evidence: {output:?}"
        );

        let mut global_feature = context(1);
        global_feature.color_depth = Some(String::from("truecolor"));
        global_feature.capability_snapshot = Some(NativeCapabilitySnapshot {
            route: Some(String::from("local")),
            route_generation: String::from("1"),
            evidence: vec![evidence("focus")],
        });
        let output = class_output("focus:text-red", global_feature);
        assert!(
            !output.contains("38;2;128;0;0"),
            "session-wide capability evidence activated node-local focus: {output:?}"
        );
    }

    #[test]
    fn node_local_style_state_re_evaluates_unchanged_classes_on_false_transition() {
        let session = NativeSession::with_event_limit_and_mode(2, NativeTerminalMode::Headless);
        let mut focused = context(1);
        focused.color_depth = Some(String::from("truecolor"));
        let mut focused_state = style_state(2, 1, Some(true));
        focused_state.data_states = Some(vec![NativeStyleDataState {
            key: String::from("state"),
            value: String::from("open"),
        }]);
        focused.style_states = Some(vec![focused_state]);
        session
            .commit_with_context_handle(
                &class_root_batch(1, r"focus:text-red data-\[state\=open\]:bg-red"),
                focused,
            )
            .expect("focused class commit accepted");
        drain_ready_events(&session, 1);
        let focused_output =
            String::from_utf8(session.drain_output_handle(u32::MAX).expect("focused output"))
                .expect("focused output UTF-8");
        assert!(focused_output.contains("38;2;128;0;0"));
        assert!(focused_output.contains("48;2;128;0;0"));

        let mut unfocused = context(2);
        unfocused.color_depth = Some(String::from("truecolor"));
        let mut unfocused_state = style_state(2, 1, Some(false));
        unfocused_state.data_states = Some(vec![NativeStyleDataState {
            key: String::from("state"),
            value: String::from("closed"),
        }]);
        unfocused.style_states = Some(vec![unfocused_state]);
        session
            .commit_with_context_handle(&empty_commit_batch(2), unfocused)
            .expect("unfocused class commit accepted");
        drain_ready_events(&session, 1);
        let unfocused_output =
            String::from_utf8(session.drain_output_handle(u32::MAX).expect("unfocused output"))
                .expect("unfocused output UTF-8");
        assert!(!unfocused_output.contains("38;2;128;0;0"));
        assert!(!unfocused_output.contains("48;2;128;0;0"));
    }

    #[test]
    fn node_local_data_state_admission_is_bounded_and_unique() {
        let oversized = NativeSession::with_event_limit_and_mode(2, NativeTerminalMode::Headless);
        let mut oversized_context = context(1);
        let mut oversized_state = style_state(2, 1, None);
        oversized_state.data_states = Some(
            (0..=sytui_engine::MAX_STYLE_DATA_STATE_ENTRIES)
                .map(|index| NativeStyleDataState {
                    key: format!("k{index}"),
                    value: String::from("v"),
                })
                .collect(),
        );
        oversized_context.style_states = Some(vec![oversized_state]);
        let error = oversized
            .commit_with_context_handle(&class_root_batch(1, "bg-red"), oversized_context)
            .expect_err("33 data-state entries must be rejected");
        assert_eq!(error.kind(), BindingErrorKind::InvalidInput);

        let duplicate = NativeSession::with_event_limit_and_mode(2, NativeTerminalMode::Headless);
        let mut duplicate_context = context(1);
        let mut duplicate_state = style_state(2, 1, None);
        let mut data_states = (0..(sytui_engine::MAX_STYLE_DATA_STATE_ENTRIES - 1))
            .map(|index| NativeStyleDataState {
                key: format!("k{index}"),
                value: String::from("v"),
            })
            .collect::<Vec<_>>();
        data_states.push(NativeStyleDataState {
            key: String::from("k0"),
            value: String::from("replacement"),
        });
        duplicate_state.data_states = Some(data_states);
        duplicate_context.style_states = Some(vec![duplicate_state]);
        let error = duplicate
            .commit_with_context_handle(&class_root_batch(1, "bg-red"), duplicate_context)
            .expect_err("duplicate data-state keys must be rejected");
        assert_eq!(error.kind(), BindingErrorKind::InvalidInput);
    }

    #[test]
    fn node_local_relationship_state_is_evaluated_for_multiple_nodes() {
        let session = NativeSession::with_event_limit_and_mode(2, NativeTerminalMode::Headless);
        let batch = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: handle(1) },
                Mutation::CreateView { handle: handle(2), parent: handle(1) },
                Mutation::CreateView { handle: handle(3), parent: handle(2) },
                Mutation::CreateText { handle: handle(4), parent: handle(2), text: text("target") },
                Mutation::SetStyleClasses {
                    handle: handle(4),
                    source: text(
                        r"group-hover:bg-red group-data-\[state\=open\]:bg-blue peer-focus:text-blue",
                    ),
                },
                Mutation::Append { parent: handle(1), child: handle(2) },
                Mutation::Append { parent: handle(2), child: handle(3) },
                Mutation::Append { parent: handle(2), child: handle(4) },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ],
        )
        .expect("relationship batch")
        .encode()
        .expect("encoded relationship batch");
        let mut initial_context = context(1);
        initial_context.color_depth = Some(String::from("truecolor"));
        initial_context.modes = Some(NativeTerminalModes {
            alternate_screen: false,
            bracketed_paste: false,
            cursor: false,
            mouse: true,
        });
        initial_context.style_states = Some(vec![
            NativeStyleStateEvidence {
                node: String::from("2"),
                generation: String::from("1"),
                hover: Some(true),
                focus: None,
                focus_visible: None,
                focus_within: None,
                active: None,
                selected: None,
                disabled: None,
                checked: None,
                expanded: None,
                data_states: Some(vec![NativeStyleDataState {
                    key: String::from("state"),
                    value: String::from("open"),
                }]),
            },
            style_state(3, 1, Some(true)),
        ]);
        session
            .commit_with_context_handle(&batch, initial_context)
            .expect("relationship commit accepted");
        drain_ready_events(&session, 1);
        let output =
            String::from_utf8(session.drain_output_handle(u32::MAX).expect("relationship output"))
                .expect("relationship output UTF-8");
        assert!(output.contains("48;2;0;0;128"));
        assert!(output.contains("38;2;0;0;128"));

        let mut cleared = context(2);
        cleared.color_depth = Some(String::from("truecolor"));
        cleared.modes = Some(NativeTerminalModes {
            alternate_screen: false,
            bracketed_paste: false,
            cursor: false,
            mouse: true,
        });
        cleared.style_states = Some(vec![
            NativeStyleStateEvidence {
                node: String::from("2"),
                generation: String::from("1"),
                hover: Some(false),
                focus: None,
                focus_visible: None,
                focus_within: None,
                active: None,
                selected: None,
                disabled: None,
                checked: None,
                expanded: None,
                data_states: Some(vec![NativeStyleDataState {
                    key: String::from("state"),
                    value: String::from("closed"),
                }]),
            },
            style_state(3, 1, Some(false)),
        ]);
        session
            .commit_with_context_handle(&empty_commit_batch(2), cleared)
            .expect("relationship false commit accepted");
        drain_ready_events(&session, 1);
        let cleared_output =
            String::from_utf8(session.drain_output_handle(u32::MAX).expect("cleared output"))
                .expect("cleared output UTF-8");
        assert!(!cleared_output.contains("48;2;0;0;128"));
        assert!(!cleared_output.contains("38;2;0;0;128"));
    }

    #[test]
    fn contextual_unicode_profile_is_applied_by_the_native_frame_pipeline() {
        let decoded =
            MutationBatch::decode(&ambiguous_root_batch(1)).expect("decode ambiguous batch");
        let Mutation::CreateText { text, .. } = &decoded.operations()[1] else {
            panic!("expected ambiguous text mutation");
        };
        assert_eq!(text.as_str(), "·");
        let narrow = NativeSession::with_event_limit(2);
        narrow
            .commit_with_context_handle(&ambiguous_root_batch(1), context(1))
            .expect("narrow Unicode commit accepted");
        let narrow_event = drain_ready_events(&narrow, 1);
        let narrow_span = narrow_event[0]
            .applied
            .as_ref()
            .expect("narrow applied frame")
            .native_frame
            .spans
            .first()
            .expect("narrow text span");

        let wide = NativeSession::with_event_limit(2);
        let mut wide_context = context(1);
        wide_context.unicode_profile = Some(String::from("sytui-unicode-17-cjk-wide-v1"));
        wide.commit_with_context_handle(&ambiguous_root_batch(1), wide_context)
            .expect("wide Unicode commit accepted");
        let wide_event = drain_ready_events(&wide, 1);
        let wide_span = wide_event[0]
            .applied
            .as_ref()
            .expect("wide applied frame")
            .native_frame
            .spans
            .first()
            .expect("wide text span");

        assert_eq!(
            narrow_event[0]
                .applied
                .as_ref()
                .expect("narrow applied frame")
                .native_frame
                .unicode_profile,
            "sytui-unicode-17-narrow-v1"
        );
        assert_eq!(
            wide_event[0]
                .applied
                .as_ref()
                .expect("wide applied frame")
                .native_frame
                .unicode_profile,
            "sytui-unicode-17-cjk-wide-v1"
        );
        assert_eq!(narrow_span.width, 1);
        assert_eq!(wide_span.width, 2);
    }

    #[test]
    fn contextual_unicode_profile_rejects_unknown_profile_before_admission() {
        let session = NativeSession::with_event_limit(2);
        let mut context = context(1);
        context.unicode_profile = Some(String::from("sytui-unicode-18-narrow-v1"));
        let error = session
            .commit_with_context_handle(&root_batch(1), context)
            .expect_err("unknown Unicode profile must be rejected");

        assert_eq!(error.kind(), crate::BindingErrorKind::InvalidInput);
        assert_eq!(session.pending_events_handle().expect("pending event query"), 0);
    }

    #[test]
    fn failed_frame_lowering_does_not_publish_engine_or_output_state() {
        let session = NativeSession::with_event_limit_and_mode(4, NativeTerminalMode::Headless);
        let mut invalid = context(1);
        invalid.target_bindings = Some(vec![NativeTargetBinding {
            public_node: String::from("9001"),
            native_node: String::from("999"),
            generation: String::from("1"),
        }]);
        session
            .commit_with_context_handle(&root_batch(1), invalid)
            .expect("lowering failure is discovered during execution");
        for _ in 0..100_000 {
            if session.pending_ready_events_handle().expect("ready event query") > 0 {
                break;
            }
            std::thread::yield_now();
        }
        let error = session
            .drain_events_handle(1)
            .expect_err("invalid target lowering must fail the frame");
        assert_eq!(error.kind(), crate::BindingErrorKind::InvalidInput);
        assert!(!session.output_desynchronized_for_test());
        assert_eq!(session.pending_output_handle().expect("output query"), 0);
        assert!(!session.failed_commit_requires_recovery_handle().expect("failed recovery state"));
        assert_eq!(
            session.failed_commit_transaction_handle().expect("failed transaction witness"),
            Some(String::from("1"))
        );
        assert!(session.last_applied_commit_handle().expect("applied query").is_none());
        assert_eq!(session.last_frame_revision_handle().expect("revision query"), None);

        session
            .commit_with_context_handle(&styled_root_batch(2), context(2))
            .expect("next frame can recover without a terminal repaint");
        let events = drain_ready_events(&session, 1);
        assert_eq!(events[0].transaction, "2");
        assert!(!session.drain_output_handle(u32::MAX).expect("recovered output").is_empty());
    }

    #[test]
    fn preparation_failure_preserves_undrained_headless_output_records() {
        let session = NativeSession::with_event_limit_and_mode(4, NativeTerminalMode::Headless);
        session
            .commit_with_context_handle(&styled_root_batch(1), context(1))
            .expect("initial frame accepted");
        drain_ready_events(&session, 1);
        assert_eq!(
            session
                .peek_output_with_provenance_handle()
                .expect("initial output peek")
                .expect("initial output record")
                .transaction,
            "1"
        );

        let mut invalid = context(2);
        invalid.target_bindings = Some(vec![NativeTargetBinding {
            public_node: String::from("9001"),
            native_node: String::from("999"),
            generation: String::from("1"),
        }]);
        session
            .commit_with_context_handle(&update_child_batch(2), invalid)
            .expect("preparation failure is discovered during execution");
        for _ in 0..100_000 {
            if session.pending_ready_events_handle().expect("ready event query") > 0 {
                break;
            }
            std::thread::yield_now();
        }
        session
            .drain_events_handle(1)
            .expect_err("invalid lowering must fail without clearing output");
        assert_eq!(
            session
                .peek_output_with_provenance_handle()
                .expect("output peek after failure")
                .expect("prior output record")
                .transaction,
            "1"
        );

        session
            .commit_with_context_handle(&update_child_batch(3), context(3))
            .expect("incremental frame accepted after preparation failure");
        drain_ready_events(&session, 1);
        assert_eq!(
            session
                .peek_output_with_provenance_handle()
                .expect("output peek before drain")
                .expect("prior output record")
                .transaction,
            "1"
        );
        session.drain_output_handle(u32::MAX).expect("prior output drain");
        assert_eq!(
            session
                .peek_output_with_provenance_handle()
                .expect("next output peek")
                .expect("incremental output record")
                .transaction,
            "3"
        );
    }

    #[test]
    fn headless_plain_profile_emits_text_without_terminal_controls() {
        let mut commit = context(1);
        commit.profile = Some(NativeOutputProfile {
            kind: String::from("plain"),
            name: None,
            color_depth: None,
            no_color: None,
            osc8: None,
        });
        commit.modes = Some(NativeTerminalModes {
            alternate_screen: false,
            bracketed_paste: false,
            cursor: false,
            mouse: false,
        });
        let output = String::from_utf8(headless_output(commit)).expect("plain UTF-8 output");

        assert_eq!(output, "styled");
        assert!(!output.contains('\x1b'));
    }

    #[test]
    fn headless_without_output_context_defaults_to_plain_text() {
        let output = String::from_utf8(headless_output(context(1))).expect("plain UTF-8 output");

        assert_eq!(output, "styled");
        assert!(!output.contains('\x1b'));
    }

    #[test]
    fn headless_ansi_profile_defaults_to_a_conservative_color_depth() {
        let mut commit = context(1);
        commit.profile = Some(NativeOutputProfile {
            kind: String::from("ansi"),
            name: None,
            color_depth: None,
            no_color: None,
            osc8: None,
        });
        commit.modes = Some(NativeTerminalModes {
            alternate_screen: false,
            bracketed_paste: false,
            cursor: false,
            mouse: false,
        });
        let output = String::from_utf8(headless_output(commit)).expect("ANSI UTF-8 output");

        assert!(output.contains("\x1b[0;31;49m"));
        assert!(!output.contains("\x1b[2J"));
    }

    #[test]
    fn plain_profile_rejects_ansi_options_before_admission() {
        let session = NativeSession::with_event_limit_and_mode(2, NativeTerminalMode::Headless);
        let mut commit = context(1);
        commit.profile = Some(NativeOutputProfile {
            kind: String::from("plain"),
            name: None,
            color_depth: Some(String::from("ansi16")),
            no_color: None,
            osc8: None,
        });
        let error = session
            .commit_with_context_handle(&root_batch(1), commit)
            .expect_err("plain profile with ANSI options must be rejected");

        assert_eq!(error.kind(), crate::BindingErrorKind::InvalidInput);
    }

    #[test]
    fn headless_context_uses_capability_snapshot_for_synchronized_output() {
        let mut commit = context(1);
        commit.profile = Some(NativeOutputProfile {
            kind: String::from("ansi"),
            name: None,
            color_depth: Some(String::from("ansi16")),
            no_color: Some(false),
            osc8: Some(false),
        });
        commit.capability_snapshot = Some(NativeCapabilitySnapshot {
            route: None,
            route_generation: String::from("1"),
            evidence: vec![NativeCapabilityEvidence {
                feature: String::from("sync-output"),
                state: String::from("observed"),
                source: String::from("probe"),
                route_generation: String::from("1"),
                recognition: String::from("confirmed"),
                conflict: false,
            }],
        });
        commit.modes = Some(NativeTerminalModes {
            alternate_screen: false,
            bracketed_paste: false,
            cursor: false,
            mouse: false,
        });
        let output = String::from_utf8(headless_output(commit)).expect("ANSI UTF-8 output");

        assert!(output.contains("\x1b[?2026h"));
        assert!(output.ends_with("\x1b[?2026l"));
    }

    #[test]
    fn deferred_commit_uses_one_admitted_viewport_for_layout_and_output() {
        let delayed = NativeSession::with_event_limit(8);
        delayed
            .commit_with_context_handle(&root_batch(1), context(1))
            .expect("contextual root accepted");
        delayed.resize_handle(80, 24).expect("resize admitted before drain");
        let root_events = drain_ready_events(&delayed, 1);
        let root_applied = root_events[0].applied.as_ref().expect("root witness");
        assert_eq!((root_applied.columns, root_applied.rows), (20, 4));
        assert_eq!(
            root_applied
                .geometry
                .placements
                .iter()
                .find(|placement| placement.node == "18446744073709551615")
                .expect("viewport placement")
                .rect
                .width,
            20
        );
        let delayed_root_output = delayed.drain_output_handle(u32::MAX).expect("root output");

        let control = NativeSession::with_event_limit(8);
        control.resize_handle(20, 4).expect("control resize admitted");
        control
            .commit_with_context_handle(&root_batch(1), context(1))
            .expect("control root accepted");
        drain_ready_events(&control, 1);
        let control_root_output = control.drain_output_handle(u32::MAX).expect("control output");
        assert_eq!(delayed_root_output, control_root_output);

        delayed
            .commit_with_context_handle(&long_child_batch(2), context(2))
            .expect("contextual child accepted");
        control
            .commit_with_context_handle(&long_child_batch(2), context(2))
            .expect("control child accepted");
        let delayed_child = drain_ready_events(&delayed, 1);
        let control_child = drain_ready_events(&control, 1);
        assert_eq!(control_child.len(), 1);
        assert_eq!(delayed_child[0].applied.as_ref().expect("child witness").columns, 20);
        let delayed_child_output = delayed.drain_output_handle(u32::MAX).expect("child output");
        let control_child_output = control.drain_output_handle(u32::MAX).expect("control output");
        assert_eq!(delayed_child_output, control_child_output);
    }

    #[test]
    fn output_records_keep_commit_witnesses_when_commits_are_batched() {
        let session = NativeSession::with_event_limit(8);
        let mut first_context = context(1);
        first_context.frame = Some(String::from("public-frame-1"));
        let mut second_context = context(2);
        second_context.frame = Some(String::from("public-frame-2"));
        let mut third_context = context(3);
        third_context.frame = Some(String::from("public-frame-3"));
        let mut fourth_context = context(4);
        fourth_context.frame = Some(String::from("public-frame-4"));
        session
            .commit_with_context_handle(&root_batch(1), first_context)
            .expect("first commit accepted");
        session
            .commit_with_context_handle(&long_child_batch(2), second_context)
            .expect("second commit accepted");
        session
            .commit_with_context_handle(&update_child_batch(3), third_context)
            .expect("third commit accepted");
        session
            .commit_with_context_handle(&update_child_batch(4), fourth_context)
            .expect("no-op commit accepted");
        let root = drain_ready_events(&session, 1);
        let first = drain_ready_events(&session, 1);
        let second = drain_ready_events(&session, 1);
        let no_op = drain_ready_events(&session, 1);
        assert_eq!(root[0].applied.as_ref().expect("root witness").frame, "public-frame-1");
        assert_eq!(first[0].applied.as_ref().expect("first witness").frame, "public-frame-2");
        assert_eq!(second[0].applied.as_ref().expect("second witness").frame, "public-frame-3");
        assert_eq!(no_op[0].applied.as_ref().expect("no-op witness").frame, "public-frame-4");

        let first_record = session
            .peek_output_with_provenance_handle()
            .expect("first output peek")
            .expect("first output record");
        assert_eq!(first_record.transaction, "2");
        assert_eq!(first_record.frame, "public-frame-2");
        assert_eq!(first_record.root_epoch, "1");
        assert_eq!(first_record.offset, 0);
        assert!(first_record.total > 1);
        assert_eq!(first_record.bytes.len(), first_record.total as usize);

        let first_piece = session
            .drain_output_with_provenance_handle(1)
            .expect("first output piece")
            .expect("first output chunk");
        assert_eq!(first_piece.transaction, "2");
        assert_eq!(first_piece.frame, "public-frame-2");
        assert_eq!(first_piece.root_epoch, "1");
        assert_eq!(first_piece.offset, 0);
        assert_eq!(first_piece.bytes.len(), 1);

        while session
            .peek_output_with_provenance_handle()
            .expect("output peek")
            .is_some_and(|record| record.transaction == "2")
        {
            let record = session
                .peek_output_with_provenance_handle()
                .expect("output peek")
                .expect("output record");
            let chunk = session
                .drain_output_with_provenance_handle(record.total.max(1))
                .expect("output chunk")
                .expect("output bytes");
            assert_eq!(chunk.transaction, record.transaction);
            assert_eq!(chunk.frame, record.frame);
            assert_eq!(chunk.offset, record.offset);
        }
        let second_record = session
            .peek_output_with_provenance_handle()
            .expect("second output peek")
            .expect("second output record");
        assert_eq!(second_record.transaction, "3");
        assert_eq!(second_record.frame, "public-frame-3");
        while session.peek_output_with_provenance_handle().expect("output peek").is_some() {
            let record = session
                .peek_output_with_provenance_handle()
                .expect("output peek")
                .expect("output record");
            let _ = session
                .drain_output_with_provenance_handle(record.total.max(1))
                .expect("output chunk")
                .expect("output bytes");
        }
        assert!(session.peek_output_with_provenance_handle().expect("no-op output peek").is_none());
    }

    #[test]
    fn admission_and_drains_remain_responsive_while_worker_render_is_delayed() {
        let hook = Arc::new(RenderDelayHook {
            armed: AtomicBool::new(true),
            entered: Arc::new(Barrier::new(2)),
            release: Arc::new(Barrier::new(2)),
        });
        let session = NativeSession::with_event_limit_and_render_hook(4, Arc::clone(&hook));
        session.commit_with_context_handle(&root_batch(1), context(1)).expect("commit accepted");

        hook.entered.wait();

        assert!(session.drain_events_handle(1).expect("delayed drain is nonblocking").is_empty());
        assert_eq!(session.feed_input_handle(b"x").expect("input admission"), 1);
        let resize = session.resize_handle(40, 10).expect("resize admission");
        assert_eq!((resize.columns, resize.rows), (40, 10));
        let _ = session.drain_input_events_handle(1).expect("delayed input drain");

        hook.release.wait();

        for _ in 0..100_000 {
            if session.pending_ready_events_handle().expect("ready commit query") > 0 {
                break;
            }
            std::thread::yield_now();
        }
        assert_eq!(session.drain_events_handle(1).expect("commit completion").len(), 1);
        for _ in 0..100_000 {
            if session.pending_ready_input_events_handle().expect("ready input query") >= 2 {
                break;
            }
            std::thread::yield_now();
        }
        assert_eq!(
            session
                .drain_input_events_with_provenance_handle(2)
                .expect("input completions")
                .admissions
                .len(),
            2
        );
    }

    #[test]
    fn queued_commit_resize_and_input_epochs_only_allow_the_latest_publication() {
        let hook = RenderDelayHook::new();
        let session = NativeSession::with_event_limit_and_trusted_graphics_and_render_hook(
            8,
            Arc::clone(&hook),
        );
        assert!(session.pixel_surface_capability_handle().is_ok());
        session.commit_with_context_handle(&root_batch(1), context(1)).expect("commit accepted");
        hook.entered.wait();

        assert_eq!(session.pixel_surfaces.authority_epoch_for_test().expect("commit epoch"), 2);
        assert!(session.pixel_surface_capability_handle().is_err());
        session.resize_handle(40, 10).expect("first resize");
        assert_eq!(session.feed_input_handle(b"x").expect("first input"), 1);
        session.resize_handle(50, 12).expect("second resize");
        assert_eq!(session.feed_input_handle(b"y").expect("second input"), 1);

        let epochs = session
            .state
            .lock()
            .expect("session state")
            .work
            .iter()
            .map(|work| match work {
                PendingWork::Commit(pending) => pending.pixel_authority_epoch,
                PendingWork::Input(pending) | PendingWork::Resize { pending, .. } => {
                    pending.pixel_authority_epoch
                }
            })
            .collect::<Vec<_>>();
        assert_eq!(epochs, vec![3, 4, 5, 6]);
        assert_eq!(session.pixel_surfaces.authority_epoch_for_test().expect("latest epoch"), 6);

        hook.release.wait();
        for _ in 0..100_000 {
            if session.pending_ready_input_events_handle().expect("ready input query") >= 4 {
                break;
            }
            std::thread::yield_now();
        }
        assert_eq!(
            session
                .drain_input_events_with_provenance_handle(4)
                .expect("input completions")
                .admissions
                .len(),
            4
        );
        let capability = session.pixel_surface_capability_handle().expect("latest capability");
        assert_eq!((capability.columns, capability.rows), (50, 12));
        assert_eq!(session.pixel_surfaces.authority_epoch_for_test().expect("final epoch"), 6);
        assert_eq!(
            session
                .pixel_surfaces
                .outstanding_authority_operations_for_test()
                .expect("outstanding operations"),
            0
        );
    }

    #[test]
    fn out_of_order_recovery_waits_for_older_resize_and_input_execution() {
        let hook = RenderDelayHook::new();
        let failure = Arc::new(OutputFailureHook { armed: AtomicBool::new(true) });
        let session =
            NativeSession::with_event_limit_and_trusted_graphics_and_render_and_output_failure_hooks(
                8,
                Arc::clone(&hook),
                failure,
            );
        session.commit_with_context_handle(&root_batch(1), context(1)).expect("commit accepted");
        hook.entered.wait();
        session.resize_handle(40, 10).expect("queued resize");
        assert_eq!(session.feed_input_handle(b"x").expect("queued input"), 1);
        assert_eq!(
            session
                .pixel_surfaces
                .outstanding_authority_operations_for_test()
                .expect("initial operations"),
            3
        );
        hook.release.wait();

        for _ in 0..100_000 {
            if session.pending_ready_events_handle().expect("failure query") > 0 {
                break;
            }
            std::thread::yield_now();
        }
        let error = session.drain_events_handle(1).expect_err("output failure");
        assert_eq!(error.kind(), crate::BindingErrorKind::InvalidState);
        assert_eq!(
            session.output_recovery_transaction_handle().expect("recovery transaction"),
            Some(String::from("1"))
        );

        hook.armed.store(true, Ordering::Release);
        let mut recovery = context(2);
        recovery.columns = 40;
        recovery.rows = 10;
        recovery.full_frame = Some(true);
        recovery.recovery_of_transaction = Some(String::from("1"));
        session.commit_with_context_handle(&root_batch(2), recovery).expect("recovery accepted");
        hook.entered.wait();

        let queued_epochs = session
            .state
            .lock()
            .expect("session state")
            .work
            .iter()
            .map(|work| match work {
                PendingWork::Commit(pending) => pending.pixel_authority_epoch,
                PendingWork::Input(pending) | PendingWork::Resize { pending, .. } => {
                    pending.pixel_authority_epoch
                }
            })
            .collect::<Vec<_>>();
        assert_eq!(queued_epochs, vec![3, 4]);
        assert_eq!(
            session
                .pixel_surfaces
                .outstanding_authority_operations_for_test()
                .expect("recovery operations"),
            3
        );
        assert!(session.pixel_surface_capability_handle().is_err());
        hook.release.wait();

        for _ in 0..100_000 {
            if session.pending_ready_input_events_handle().expect("input query") >= 2
                && session.pending_ready_events_handle().expect("recovery query") > 0
            {
                break;
            }
            std::thread::yield_now();
        }
        assert_eq!(session.drain_events_handle(1).expect("recovery completion").len(), 1);
        assert_eq!(
            session
                .drain_input_events_with_provenance_handle(2)
                .expect("input completions")
                .admissions
                .len(),
            2
        );
        let capability = session.pixel_surface_capability_handle().expect("final capability");
        assert_eq!((capability.columns, capability.rows), (40, 10));
        assert_eq!(
            session
                .pixel_surfaces
                .outstanding_authority_operations_for_test()
                .expect("completed operations"),
            0
        );
    }

    #[test]
    fn synchronous_completion_wait_observes_the_exact_worker_transaction() {
        let hook = RenderDelayHook::new();
        let session = NativeSession::with_event_limit_and_render_hook(4, Arc::clone(&hook));
        session.commit_with_context_handle(&root_batch(1), context(1)).expect("commit accepted");
        session
            .commit_with_context_handle(&long_child_batch(2), context(2))
            .expect("second commit accepted");

        hook.entered.wait();
        let release = Arc::clone(&hook.release);
        let releaser = std::thread::spawn(move || {
            release.wait();
        });

        assert!(session.wait_for_commit_handle("2").expect("completion wait should succeed"));
        releaser.join().expect("completion release should join");
        let events = session.drain_events_handle(2).expect("completion drain");
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].transaction, "1");
        assert_eq!(events[1].transaction, "2");
    }
}

#[cfg(test)]
mod retained_hybrid_scene_tests {
    use std::sync::atomic::AtomicBool;

    use super::{NativeSession, OutputFailureHook};
    use crate::{BindingError, NativeCommitContext, NativeOverlay, NativeTargetBinding};
    use sytui_engine::GraphicsFramePlan;
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch,
        NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
    };
    use sytui_terminal::{
        KittyImageId, KittyTransferFrame, KittyTransferPayload, TransferLimits, TransferMedia,
    };

    const INITIAL_COLUMNS: u32 = 10;
    const INITIAL_ROWS: u32 = 5;
    const REFLOW_COLUMNS: u32 = 12;
    const REFLOW_ROWS: u32 = 6;

    fn handle(node: u64) -> HostHandle {
        HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(node).expect("node"),
            NodeGeneration::new(1).expect("generation"),
        )
    }

    fn text(value: &str) -> BoundedText {
        BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES).expect("bounded text")
    }

    fn style(node: HostHandle, name: &str, value: PropertyValue) -> Mutation {
        Mutation::SetStyle { handle: node, name: text(name), value }
    }

    fn property(node: HostHandle, name: &str, value: PropertyValue) -> Mutation {
        Mutation::SetProperty { handle: node, name: text(name), value }
    }

    fn initial_scene(transaction: u64) -> Vec<u8> {
        let root = handle(1);
        let panel = handle(2);
        let content = handle(3);
        let label = handle(4);
        let modal = handle(5);
        let modal_content = handle(6);
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: panel, parent: root },
                Mutation::CreateView { handle: content, parent: panel },
                Mutation::CreateText { handle: label, parent: content, text: text("SCROLLABLE") },
                Mutation::CreateView { handle: modal, parent: root },
                Mutation::CreateView { handle: modal_content, parent: modal },
                property(modal_content, "text", PropertyValue::Text(text("MODAL"))),
                style(root, "direction", PropertyValue::Text(text("column"))),
                style(root, "width", PropertyValue::Integer(i64::from(INITIAL_COLUMNS))),
                style(root, "height", PropertyValue::Integer(i64::from(INITIAL_ROWS))),
                style(root, "overflow", PropertyValue::Text(text("clip"))),
                style(root, "background", PropertyValue::Text(text("black"))),
                style(panel, "direction", PropertyValue::Text(text("row"))),
                style(panel, "width", PropertyValue::Integer(i64::from(INITIAL_COLUMNS))),
                style(panel, "height", PropertyValue::Integer(3)),
                style(panel, "overflow", PropertyValue::Text(text("scroll"))),
                style(content, "direction", PropertyValue::Text(text("row"))),
                style(content, "width", PropertyValue::Integer(14)),
                style(content, "height", PropertyValue::Integer(3)),
                style(content, "background", PropertyValue::Text(text("blue"))),
                style(content, "radius", PropertyValue::Integer(2)),
                style(content, "opacity", PropertyValue::Integer(128)),
                style(content, "shadow", PropertyValue::Text(text("0,0,1,0,black"))),
                style(content, "textPolicy", PropertyValue::Text(text("preferred"))),
                style(label, "width", PropertyValue::Integer(14)),
                style(label, "foreground", PropertyValue::Text(text("white"))),
                property(panel, "offsetColumn", PropertyValue::Integer(0)),
                property(label, "inputFocused", PropertyValue::Bool(false)),
                property(label, "hovered", PropertyValue::Bool(false)),
                style(modal, "width", PropertyValue::Integer(i64::from(INITIAL_COLUMNS))),
                style(modal, "height", PropertyValue::Integer(2)),
                style(modal, "background", PropertyValue::Text(text("red"))),
                style(modal, "radius", PropertyValue::Integer(2)),
                style(modal, "opacity", PropertyValue::Integer(128)),
                style(modal, "shadow", PropertyValue::Text(text("0,0,1,0,black"))),
                style(modal_content, "width", PropertyValue::Integer(6)),
                style(modal_content, "height", PropertyValue::Integer(2)),
                style(modal_content, "background", PropertyValue::Text(text("red"))),
                style(modal_content, "radius", PropertyValue::Integer(2)),
                style(modal_content, "opacity", PropertyValue::Integer(128)),
                Mutation::Append { parent: content, child: label },
                Mutation::Append { parent: panel, child: content },
                Mutation::Append { parent: root, child: panel },
                Mutation::Append { parent: modal, child: modal_content },
                Mutation::Append { parent: root, child: modal },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("initial scene batch")
        .encode()
        .expect("initial scene encoding")
    }

    fn update_scene(transaction: u64, offset_column: u32, focused: bool) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                property(
                    handle(2),
                    "offsetColumn",
                    PropertyValue::Integer(i64::from(offset_column)),
                ),
                property(handle(4), "inputFocused", PropertyValue::Bool(focused)),
                property(handle(4), "hovered", PropertyValue::Bool(focused)),
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("scene update batch")
        .encode()
        .expect("scene update encoding")
    }

    fn forced_cell_scene(transaction: u64, focused: bool) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                property(handle(2), "offsetColumn", PropertyValue::Integer(0)),
                property(handle(4), "inputFocused", PropertyValue::Bool(focused)),
                property(handle(4), "hovered", PropertyValue::Bool(focused)),
                Mutation::RemoveStyle { handle: handle(3), name: text("background") },
                Mutation::RemoveStyle { handle: handle(3), name: text("radius") },
                Mutation::RemoveStyle { handle: handle(3), name: text("opacity") },
                Mutation::RemoveStyle { handle: handle(3), name: text("shadow") },
                Mutation::RemoveStyle { handle: handle(5), name: text("background") },
                Mutation::RemoveStyle { handle: handle(5), name: text("radius") },
                Mutation::RemoveStyle { handle: handle(5), name: text("opacity") },
                Mutation::RemoveStyle { handle: handle(5), name: text("shadow") },
                Mutation::RemoveStyle { handle: handle(6), name: text("background") },
                Mutation::RemoveStyle { handle: handle(6), name: text("radius") },
                Mutation::RemoveStyle { handle: handle(6), name: text("opacity") },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("forced cell batch")
        .encode()
        .expect("forced cell encoding")
    }

    fn target_bindings() -> Vec<NativeTargetBinding> {
        (1..=6)
            .map(|node| NativeTargetBinding {
                public_node: node.to_string(),
                native_node: node.to_string(),
                generation: String::from("1"),
            })
            .collect()
    }

    fn overlays(dismissed: bool, modal_x: i32) -> Option<Vec<NativeOverlay>> {
        (!dismissed).then(|| {
            vec![
                NativeOverlay {
                    id: String::from("90"),
                    owner: String::from("5"),
                    x: 0,
                    y: 0,
                    width: INITIAL_COLUMNS,
                    height: INITIAL_ROWS,
                    z_index: 2,
                    clip_to_owner: false,
                    backdrop: Some(true),
                },
                NativeOverlay {
                    id: String::from("91"),
                    owner: String::from("6"),
                    x: modal_x,
                    y: 3,
                    width: 6,
                    height: 2,
                    z_index: 2,
                    clip_to_owner: true,
                    backdrop: Some(false),
                },
            ]
        })
    }

    fn context(
        transaction: u64,
        session_generation: u64,
        viewport: (u32, u32),
        modal: (bool, i32),
        full_frame: bool,
        recovery_of_transaction: Option<u64>,
    ) -> NativeCommitContext {
        let (columns, rows) = viewport;
        let (dismissed, modal_x) = modal;
        NativeCommitContext {
            session_generation: session_generation.to_string(),
            scene_revision: transaction.to_string(),
            root_epoch: String::from("1"),
            columns,
            rows,
            frame: Some(format!("hybrid-{transaction}")),
            style_states: None,
            target_bindings: Some(target_bindings()),
            overlays: overlays(dismissed, modal_x),
            color_depth: None,
            no_color: None,
            profile: None,
            unicode_profile: None,
            capability_snapshot: None,
            reduced_motion: None,
            modes: None,
            full_frame: Some(full_frame),
            recovery_of_transaction: recovery_of_transaction.map(|value| value.to_string()),
            selection: None,
        }
    }

    fn wait_for_ready_commit(session: &NativeSession) -> Vec<crate::NativeEvent> {
        for _ in 0..100_000 {
            if session.pending_ready_events_handle().expect("ready event query") > 0 {
                return session.drain_events_handle(1).expect("ready event drain");
            }
            std::thread::yield_now();
        }
        panic!("native worker did not publish commit completion");
    }

    fn wait_for_commit_failure(session: &NativeSession) -> BindingError {
        for _ in 0..100_000 {
            if session.pending_ready_events_handle().expect("ready event query") > 0 {
                return session
                    .drain_events_handle(1)
                    .expect_err("failed commit must publish an error");
            }
            std::thread::yield_now();
        }
        panic!("native worker did not publish commit failure");
    }

    fn wait_for_ready_input(session: &NativeSession) {
        for _ in 0..100_000 {
            if session.pending_ready_input_events_handle().expect("ready input query") > 0 {
                let _ = session
                    .drain_input_events_with_provenance_handle(u32::MAX)
                    .expect("resize input drain");
                return;
            }
            std::thread::yield_now();
        }
        panic!("native worker did not publish resize completion");
    }

    fn pointer_target(session: &NativeSession, column: u32, row: u32) -> String {
        let input = format!("\x1b[<0;{};{}M", column.saturating_add(1), row.saturating_add(1));
        assert_eq!(session.feed_input_handle(input.as_bytes()).expect("pointer admission"), 1);
        for _ in 0..100_000 {
            if session.pending_ready_input_events_handle().expect("pointer ready query") > 0 {
                let drain =
                    session.drain_input_events_with_provenance_handle(1).expect("pointer drain");
                let event = drain.events.first().expect("pointer event");
                return event.target.as_ref().map_or_else(
                    || panic!("pointer target missing: {event:?}"),
                    |target| target.node.clone(),
                );
            }
            std::thread::yield_now();
        }
        panic!("native worker did not publish pointer completion");
    }

    fn apc_frames(bytes: &[u8]) -> Vec<Vec<u8>> {
        let mut frames = Vec::new();
        let mut start = 0;
        while start < bytes.len() {
            if bytes[start..].starts_with(b"\x1b7") || bytes[start..].starts_with(b"\x1b8") {
                start += 2;
                continue;
            }
            let offset = bytes[start..]
                .windows(sytui_terminal::KITTY_APC_TERMINATOR.len())
                .position(|window| window == sytui_terminal::KITTY_APC_TERMINATOR)
                .expect("APC terminator");
            let end = start + offset + sytui_terminal::KITTY_APC_TERMINATOR.len();
            frames.push(bytes[start..end].to_vec());
            start = end;
        }
        frames
    }

    fn split_output(output: &[u8]) -> (Vec<Vec<u8>>, &[u8]) {
        let split = output
            .windows(sytui_terminal::KITTY_APC_TERMINATOR.len())
            .rposition(|window| window == b"\x1b\\")
            .map_or(output.len(), |offset| offset + 2);
        let (graphics, cells) = output.split_at(split);
        let cells = cells.strip_prefix(b"\x1b8").unwrap_or(cells);
        (apc_frames(graphics), cells)
    }

    fn expected_transfer_chunks(plan: &GraphicsFramePlan, image_ids: &[u32]) -> Vec<Vec<u8>> {
        let mut frames = Vec::new();
        for (index, resource) in plan.resources().iter().enumerate() {
            let payload =
                KittyTransferPayload::rgba(resource.width(), resource.height(), resource.rgba())
                    .expect("transfer payload");
            let transfer = KittyTransferFrame::new(
                &payload,
                TransferLimits::default_for(TransferMedia::Chunked),
            )
            .expect("transfer frame")
            .with_image_id(
                KittyImageId::new(*image_ids.get(index).expect("image id")).expect("image id"),
            )
            .expect("image transfer");
            frames.extend(transfer.chunks().map(ToOwned::to_owned));
        }
        frames
    }

    fn expected_initial_graphics(plan: &GraphicsFramePlan) -> Vec<Vec<u8>> {
        let mut frames = expected_transfer_chunks(plan, &[1, 2]);
        frames.extend([
            b"\x1b[1;1H\x1b_Ga=p,i=1,p=1,x=0,y=0,w=80,h=80,c=10,r=5,C=1,z=-2\x1b\\".to_vec(),
            b"\x1b[4;3H\x1b_Ga=p,i=2,p=2,x=0,y=0,w=32,h=32,c=4,r=2,C=1,z=-1\x1b\\".to_vec(),
        ]);
        frames
    }

    fn expected_replacement_graphics(plan: &GraphicsFramePlan) -> Vec<Vec<u8>> {
        let mut frames = vec![
            b"\x1b_Ga=d,i=1,p=1,d=i\x1b\\".to_vec(),
            b"\x1b_Ga=d,i=2,p=2,d=i\x1b\\".to_vec(),
            b"\x1b_Ga=d,i=1,d=I\x1b\\".to_vec(),
            b"\x1b_Ga=d,i=2,d=I\x1b\\".to_vec(),
        ];
        frames.extend(expected_transfer_chunks(plan, &[3, 4]));
        frames.extend([
            b"\x1b[1;1H\x1b_Ga=p,i=3,p=3,x=0,y=0,w=80,h=80,c=10,r=5,C=1,z=-2\x1b\\".to_vec(),
            b"\x1b[4;4H\x1b_Ga=p,i=4,p=4,x=0,y=0,w=24,h=32,c=3,r=2,C=1,z=-1\x1b\\".to_vec(),
        ]);
        frames
    }

    fn graphics_resource_ids(session: &NativeSession) -> Vec<u64> {
        session
            .last_graphics_plan_for_test()
            .expect("graphics plan")
            .expect("applied graphics plan")
            .resources()
            .iter()
            .map(|resource| resource.resource().get())
            .collect()
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "One production scene trace intentionally exercises every retained output phase."
    )]
    fn production_native_session_derives_one_hybrid_scene_end_to_end() {
        let session = NativeSession::with_event_limit_and_trusted_graphics(32);
        session.resize_handle(INITIAL_COLUMNS, INITIAL_ROWS).expect("initial resize");
        wait_for_ready_input(&session);

        let initial_batch = initial_scene(1);
        session
            .commit_with_context_handle(
                &initial_batch,
                context(1, 8, (INITIAL_COLUMNS, INITIAL_ROWS), (false, 2), false, None),
            )
            .expect("initial commit admission");
        let initial_event = wait_for_ready_commit(&session);
        let initial_applied = initial_event[0].applied.as_ref().expect("initial applied commit");
        assert_eq!(initial_applied.transaction, "1");
        assert_eq!(
            (initial_applied.columns, initial_applied.rows),
            (INITIAL_COLUMNS, INITIAL_ROWS)
        );
        assert!(initial_applied.native_frame.spans.iter().any(|span| span.text == "S"));
        assert_eq!(initial_applied.geometry.hit_regions.len(), 8);
        let initial_modal = initial_applied
            .geometry
            .placements
            .iter()
            .find(|placement| placement.native_node == "91")
            .expect("modal placement");
        assert_eq!(initial_modal.modal_scope.as_ref().map(|scope| scope.node.as_str()), Some("1"));
        let initial_backdrop = initial_applied
            .geometry
            .hit_regions
            .iter()
            .find(|region| region.backdrop)
            .expect("modal backdrop hit region");
        assert_eq!(
            initial_backdrop.modal_scope.as_ref().map(|scope| scope.node.as_str()),
            Some("1")
        );
        assert_eq!(
            (
                initial_backdrop.rect.column,
                initial_backdrop.rect.row,
                initial_backdrop.rect.width,
                initial_backdrop.rect.height,
            ),
            (0, 0, INITIAL_COLUMNS, INITIAL_ROWS)
        );
        let background_hit = initial_applied
            .geometry
            .hit_regions
            .iter()
            .find(|region| region.target.native_node == "2")
            .expect("background hit region");
        assert!(background_hit.modal_scope.is_none());
        assert!(!background_hit.backdrop);

        let initial_output = session.drain_output_handle(u32::MAX).expect("initial output");
        assert!(initial_output.windows(3).any(|window| window == b"\x1b_G"));
        let (initial_graphics, initial_cells) = split_output(&initial_output);
        let initial_plan = session
            .last_graphics_plan_for_test()
            .expect("graphics plan")
            .expect("applied graphics plan");
        assert_eq!(initial_plan.damage(), &[sytui_engine::PaintRect::new(0, 0, 80, 80)]);
        let expected_initial = expected_initial_graphics(&initial_plan);
        assert_eq!(initial_graphics.len(), expected_initial.len());
        for (index, (actual, expected)) in
            initial_graphics.iter().zip(expected_initial.iter()).enumerate()
        {
            assert_eq!(
                actual,
                expected,
                "initial graphics frame {index}: actual len {}, expected len {}, actual prefix {:?}, expected prefix {:?}",
                actual.len(),
                expected.len(),
                &actual[..actual.len().min(96)],
                &expected[..expected.len().min(96)]
            );
        }
        assert_eq!(initial_graphics[0].get(0..3), Some(b"\x1b_G".as_slice()));
        assert!(initial_graphics.iter().all(|frame| frame.ends_with(b"\x1b\\")));
        assert_eq!(initial_cells, b"SCROLLABLE\n          \n          \nMOMODA    \n          ");
        let initial_resource_ids = graphics_resource_ids(&session);
        assert_eq!(initial_resource_ids.len(), 2);
        assert_eq!(pointer_target(&session, 3, 4), "6");
        assert_eq!(pointer_target(&session, 1, 4), "5");

        session
            .commit_with_context_handle(
                &update_scene(2, 2, true),
                context(2, 8, (INITIAL_COLUMNS, INITIAL_ROWS), (false, 3), false, None),
            )
            .expect("movement commit admission");
        let movement_event = wait_for_ready_commit(&session);
        let movement_applied = movement_event[0].applied.as_ref().expect("movement applied commit");
        let movement_label = movement_applied
            .geometry
            .placements
            .iter()
            .find(|placement| placement.native_node == "4")
            .expect("movement label geometry");
        assert_eq!(movement_label.scroll_offset.columns, 0);
        assert_eq!(movement_label.rect.column, -2);
        let movement_output = session.drain_output_handle(u32::MAX).expect("movement output");
        let (movement_graphics, movement_cells) = split_output(&movement_output);
        let movement_plan = session
            .last_graphics_plan_for_test()
            .expect("movement graphics plan")
            .expect("movement plan");
        assert_eq!(movement_plan.damage(), &[sytui_engine::PaintRect::new(0, 0, 80, 80)]);
        let expected_movement = expected_replacement_graphics(&movement_plan);
        assert_eq!(movement_graphics.len(), expected_movement.len());
        for (index, (actual, expected)) in
            movement_graphics.iter().zip(expected_movement.iter()).enumerate()
        {
            assert_eq!(
                actual,
                expected,
                "movement graphics frame {index}: actual len {}, expected len {}, actual prefix {:?}, expected prefix {:?}",
                actual.len(),
                expected.len(),
                &actual[..actual.len().min(96)],
                &expected[..expected.len().min(96)]
            );
        }
        assert!(movement_graphics.iter().all(|frame| frame.ends_with(b"\x1b\\")));
        assert!(!movement_cells.is_empty());
        assert_eq!(graphics_resource_ids(&session), initial_resource_ids);

        session
            .commit_with_context_handle(
                &update_scene(3, 2, true),
                context(3, 8, (INITIAL_COLUMNS, INITIAL_ROWS), (false, 3), false, None),
            )
            .expect("cached idle admission");
        let idle_event = wait_for_ready_commit(&session);
        assert!(idle_event[0].applied.is_some());
        assert!(session.drain_output_handle(u32::MAX).expect("idle output").is_empty());
        assert_eq!(graphics_resource_ids(&session), initial_resource_ids);

        session
            .commit_with_context_handle(
                &update_scene(4, 2, true),
                context(4, 8, (INITIAL_COLUMNS, INITIAL_ROWS), (true, 3), false, None),
            )
            .expect("modal dismissal admission");
        let dismissed_event = wait_for_ready_commit(&session);
        let dismissed_applied =
            dismissed_event[0].applied.as_ref().expect("dismissed applied commit");
        assert!(
            dismissed_applied
                .geometry
                .placements
                .iter()
                .all(|placement| placement.modal_scope.is_none())
        );
        assert!(
            dismissed_applied
                .geometry
                .hit_regions
                .iter()
                .all(|region| region.modal_scope.is_none())
        );
        let dismissed_output = session.drain_output_handle(u32::MAX).expect("dismissed output");
        let dismissed_graphics = split_output(&dismissed_output).0;
        let dismissed_plan = session
            .last_graphics_plan_for_test()
            .expect("dismissed graphics plan")
            .expect("dismissed plan");
        assert_eq!(dismissed_plan.resources().len(), 2);
        assert_eq!(dismissed_plan.damage(), &[sytui_engine::PaintRect::new(0, 0, 80, 80)]);
        let mut expected_dismissed = vec![
            b"\x1b_Ga=d,i=3,p=3,d=i\x1b\\".to_vec(),
            b"\x1b_Ga=d,i=4,p=4,d=i\x1b\\".to_vec(),
            b"\x1b_Ga=d,i=3,d=I\x1b\\".to_vec(),
            b"\x1b_Ga=d,i=4,d=I\x1b\\".to_vec(),
        ];
        expected_dismissed.extend(expected_transfer_chunks(&dismissed_plan, &[5, 6]));
        expected_dismissed.extend([
            b"\x1b[1;1H\x1b_Ga=p,i=5,p=5,x=0,y=0,w=80,h=48,c=10,r=3,C=1,z=-2\x1b\\".to_vec(),
            b"\x1b[4;1H\x1b_Ga=p,i=6,p=6,x=0,y=0,w=80,h=32,c=10,r=2,C=1,z=-1\x1b\\".to_vec(),
        ]);
        assert_eq!(dismissed_graphics, expected_dismissed);
        assert_eq!(pointer_target(&session, 1, 1), "4");

        session.resize_handle(REFLOW_COLUMNS, REFLOW_ROWS).expect("reflow resize");
        wait_for_ready_input(&session);
        session
            .commit_with_context_handle(
                &update_scene(5, 0, false),
                context(5, 9, (REFLOW_COLUMNS, REFLOW_ROWS), (false, 2), false, None),
            )
            .expect("reflow commit admission");
        let reflow_event = wait_for_ready_commit(&session);
        let reflow_applied = reflow_event[0].applied.as_ref().expect("reflow applied commit");
        assert_eq!((reflow_applied.columns, reflow_applied.rows), (REFLOW_COLUMNS, REFLOW_ROWS));
        let reflow_output = session.drain_output_handle(u32::MAX).expect("reflow output");
        let (reflow_graphics, reflow_cells) = split_output(&reflow_output);
        assert!(!reflow_cells.is_empty());
        let reflow_plan = session
            .last_graphics_plan_for_test()
            .expect("reflow graphics plan")
            .expect("reflow plan");
        assert_eq!(reflow_plan.damage(), &[sytui_engine::PaintRect::new(0, 0, 80, 80)]);
        let mut expected_reflow = vec![
            b"\x1b_Ga=d,i=5,p=5,d=i\x1b\\".to_vec(),
            b"\x1b_Ga=d,i=6,p=6,d=i\x1b\\".to_vec(),
            b"\x1b_Ga=d,i=5,d=I\x1b\\".to_vec(),
            b"\x1b_Ga=d,i=6,d=I\x1b\\".to_vec(),
        ];
        expected_reflow.extend(expected_transfer_chunks(&reflow_plan, &[1, 2]));
        expected_reflow.extend([
            b"\x1b[1;1H\x1b_Ga=p,i=1,p=1,x=0,y=0,w=80,h=80,c=10,r=5,C=1,z=-2\x1b\\".to_vec(),
            b"\x1b[4;3H\x1b_Ga=p,i=2,p=2,x=0,y=0,w=32,h=32,c=4,r=2,C=1,z=-1\x1b\\".to_vec(),
        ]);
        assert_eq!(reflow_graphics, expected_reflow);

        session
            .commit_with_context_handle(
                &forced_cell_scene(6, false),
                context(6, 9, (REFLOW_COLUMNS, REFLOW_ROWS), (true, 2), false, None),
            )
            .expect("forced cell commit admission");
        let forced_event = wait_for_ready_commit(&session);
        assert!(forced_event[0].applied.is_some());
        let forced_output = session.drain_output_handle(u32::MAX).expect("forced cell output");
        let (forced_graphics, forced_cells) = split_output(&forced_output);
        let forced_plan = session
            .last_graphics_plan_for_test()
            .expect("forced graphics plan")
            .expect("forced plan");
        assert_eq!(
            forced_graphics,
            vec![
                b"\x1b_Ga=d,i=1,p=1,d=i\x1b\\".to_vec(),
                b"\x1b_Ga=d,i=2,p=2,d=i\x1b\\".to_vec(),
                b"\x1b_Ga=d,i=1,d=I\x1b\\".to_vec(),
                b"\x1b_Ga=d,i=2,d=I\x1b\\".to_vec(),
            ]
        );
        assert_eq!(forced_cells, b"SCROLLABLE\n          \n          \nMODAL     \n          ");
        assert!(forced_plan.resources().is_empty());
        assert!(forced_plan.placements().is_empty());
        assert_eq!(forced_plan.damage(), &[sytui_engine::PaintRect::new(0, 0, 80, 80)]);

        let failure_hook = std::sync::Arc::new(OutputFailureHook { armed: AtomicBool::new(true) });
        let failed = NativeSession::with_event_limit_and_trusted_graphics_and_output_failure_hook(
            32,
            std::sync::Arc::clone(&failure_hook),
        );
        failed.resize_handle(INITIAL_COLUMNS, INITIAL_ROWS).expect("failure resize");
        wait_for_ready_input(&failed);
        failed
            .commit_with_context_handle(
                &initial_scene(1),
                context(1, 8, (INITIAL_COLUMNS, INITIAL_ROWS), (false, 2), false, None),
            )
            .expect("failure setup admission");
        let failure = wait_for_commit_failure(&failed);
        assert_eq!(failure.kind(), crate::BindingErrorKind::InvalidState);
        assert!(failed.output_desynchronized_for_test());
        assert_eq!(
            failed.output_recovery_transaction_handle().expect("recovery witness"),
            Some(String::from("1"))
        );
        assert!(failed.last_applied_commit_handle().expect("failed applied witness").is_none());
        assert!(failed.last_graphics_plan_for_test().expect("failed graphics witness").is_none());
        assert_eq!(failed.last_frame_revision_handle().expect("failed frame revision"), None);
        assert!(failed.drain_output_handle(u32::MAX).is_err());

        failed
            .commit_with_context_handle(
                &initial_scene(2),
                context(2, 8, (INITIAL_COLUMNS, INITIAL_ROWS), (false, 2), true, Some(1)),
            )
            .expect("recovery admission");
        let recovery_event = wait_for_ready_commit(&failed);
        assert!(recovery_event[0].applied.is_some());
        assert!(!failed.output_desynchronized_for_test());
        let recovery_output = failed.drain_output_handle(u32::MAX).expect("recovery output");
        let (recovery_graphics, recovery_cells) = split_output(&recovery_output);
        let recovery_plan = failed
            .last_graphics_plan_for_test()
            .expect("recovery graphics plan")
            .expect("recovery plan");
        assert_eq!(recovery_graphics, expected_initial_graphics(&recovery_plan));
        assert_eq!(recovery_cells, b"SCROLLABLE\n          \n          \nMOMODA    \n          ");
    }
}

#[cfg(all(test, feature = "standalone"))]
mod standalone_worker_completion_tests {
    use super::*;

    #[test]
    fn completed_event_stays_hidden_until_final_receipt_publication() {
        let mut state = SessionState::default();
        state.worker_completion_probe_enabled = true;
        let event = CompactNativeEvent::from_native(NativeEvent {
            kind: String::from("commit"),
            transaction: String::from("1"),
            node_count: 0,
            applied: None,
        })
        .expect("compact event");
        state.completed.push_back(CompletedCommit::Event {
            event: Box::new(event),
            resident_bytes: 0,
            applied_resident_bytes: 0,
        });
        state.worker_completion_receipts.insert(
            1,
            WorkerCompletionReceiptState {
                receipt: NativeWorkerCompletionReceipt::default(),
                ready_signaled: false,
                ready_publication_micros: None,
            },
        );
        assert_eq!(state.completed_event_visible_len(), 0);
        state.worker_completion_receipts.get_mut(&1).expect("receipt state").ready_signaled = true;
        assert_eq!(state.completed_event_visible_len(), 1);
    }
}
