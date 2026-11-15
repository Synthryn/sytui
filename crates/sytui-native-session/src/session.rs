//! Lifecycle and wake coordination for one native session.

mod commit;
mod coordinator;
mod evidence;
mod frame_conversion;
mod frame_inspection;
mod input;
mod input_caret;
mod inspection;
mod output;
mod semantic_observables;
mod types;
mod worker;

#[cfg(any(feature = "standalone", test))]
pub(super) use types::CompletedCommit;
pub(crate) use types::NativeTerminalControl;
#[cfg(test)]
pub(super) use types::WorkerCompletionReceiptState;
#[cfg(test)]
pub(crate) use types::WorkerOperationKind;
#[cfg(test)]
pub(crate) use types::with_shutdown_timeout as with_test_shutdown_timeout;
pub(super) use types::{
    AppliedCommit, AssembledInputRecord, ContextBase, DEFAULT_EVENT_LIMIT, DisposalGate,
    OutputProfileKind, ParsedOutputProfile, PendingCommit, SemanticEvent, SessionState,
    WakeHandler, WakeHandlerInner, capability_observed_value, capability_value,
    worker_shutdown_timeout,
};
pub use types::{
    CommitContext, InputDeadlineMetadata, InputDrain, InputFeedAck, NativeHostRouteWitness,
    NativeMouseModeLeaseCommand, NativeOutputChunkData, NativePresentationCompletion,
    NativeTerminalControlCompletion, NativeVectorGraphicsEvidence,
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
            input_offset: None,
            sequence,
            target,
            hit_test: None,
            admission_id: sequence,
            transaction: 1,
            context: std::sync::Arc::new(CommitContext::default()),
            context_bytes: 0,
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
            .expect("focused snapshot")
            .to_native();
        assert_eq!(focused.focus.focused_node_id.as_deref(), Some("2"));
        assert_eq!(focused.semantic_snapshot.focused_node_id.as_deref(), Some("2"));

        let blurred = authority_snapshot(&engine, 2, &CommitContext::default(), None)
            .expect("blurred snapshot")
            .to_native();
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
    fn focus_style_evidence_for_a_removed_node_leaves_focus_where_it_was() {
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
        let previous = committed_focus(&engine, &focused, None).expect("focus evidence");
        assert_eq!(
            committed_focus(&engine, &stale, previous)
                .expect("a removed node is not a failure")
                .map(|handle| handle.node().get()),
            Some(2)
        );
        assert_eq!(committed_focus(&engine, &stale, None).expect("no focus to keep"), None);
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

        let snapshot = authority_snapshot(&engine, 1, &CommitContext::default(), None)
            .expect("snapshot")
            .to_native();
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

#[cfg(all(test, feature = "napi"))]
mod viewport_tests {
    use std::sync::{
        Arc, Barrier,
        atomic::{AtomicBool, Ordering},
    };

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    use super::OutputDelayHook;
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    use super::types::COMPLETION_WAIT_TIMEOUT;
    use super::{
        CommitContext, NativeHostRouteWitness, NativeMouseModeLeaseCommand, NativeSession,
        NativeTerminalModes, OutputFailureHook, OutputProfileKind, ParsedOutputProfile,
        PendingWork, RenderDelayHook, ansi_color_depth, effective_color_depth,
    };
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    use super::{WakeDispatchHook, WorkerOperationKind, WorkerPanicHook, WorkerPanicPoint};
    use crate::terminal::{NativeMouseModeRestoreStatus, NativeTerminalMode};
    use crate::{
        BindingErrorKind, NativeCapabilityEvidence, NativeCapabilitySnapshot, NativeCommitContext,
        NativeMotionProperty, NativeMotionStartRequest, NativeMotionTiming,
        NativeMotionTransitionTrack, NativeMotionValue, NativeOutputProfile, NativeStyleDataState,
        NativeStyleStateEvidence, TestValueExt,
    };
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch,
        NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
    };
    use sytui_terminal::ProbeGeneration;

    fn handle(node: u64) -> HostHandle {
        HostHandle::new(
            SessionId::new(1).assert_value("session"),
            NodeId::new(node).assert_value("node"),
            NodeGeneration::new(1).assert_value("generation"),
        )
    }

    fn text(value: &str) -> BoundedText {
        BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES).assert_value("text")
    }

    #[expect(
        clippy::expect_used,
        reason = "The test helper exercises the scheduler with a synthetic physical observation."
    )]
    fn mark_test_terminal_physical(session: &NativeSession) -> ProbeGeneration {
        let mut state = session.state.lock().expect("session state");
        {
            let observation = state.terminal_observation.as_mut().expect("terminal observation");
            observation.headless = false;
            observation.input_is_terminal = true;
            observation.output_is_terminal = true;
        }
        ProbeGeneration::new(
            state.input_parser.session_generation(),
            state.input_parser.route_generation().to_owned(),
        )
        .expect("current terminal generation")
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    fn session_with_worker_panic(
        operation: WorkerOperationKind,
        point: WorkerPanicPoint,
    ) -> (NativeSession, Arc<WorkerPanicHook>) {
        let worker_panic = WorkerPanicHook::new(operation, point);
        let wake_hook = Arc::new(WakeDispatchHook {
            armed: AtomicBool::new(false),
            entered: Arc::new(Barrier::new(2)),
            release: Arc::new(Barrier::new(2)),
            worker_panic: Some(Arc::clone(&worker_panic)),
        });
        (NativeSession::with_event_limit_and_wake_hook(8, wake_hook), worker_panic)
    }

    #[track_caller]
    fn wait_for_ready_input(session: &NativeSession) {
        let completed = crate::test_wait::wait_until(|| {
            session.pending_ready_input_events_handle().assert_value("ready input query") > 0
        });
        assert!(completed, "native worker did not publish resize completion");
        let _ = session
            .drain_input_events_with_provenance_handle(u32::MAX)
            .assert_value("ready input drain");
    }

    fn root_batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: handle(1) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).assert_value("transaction"),
                },
            ],
        )
        .assert_value("root batch")
        .encode()
        .assert_value("encoded root batch")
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
                    transaction: TransactionId::new(transaction).assert_value("transaction"),
                },
            ],
        )
        .assert_value("dense text batch")
        .encode()
        .assert_value("encoded dense text batch")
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
            transaction: TransactionId::new(transaction).assert_value("transaction"),
        });
        MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
            .assert_value("component-like batch")
            .encode()
            .assert_value("encoded component-like batch")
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
            transaction: TransactionId::new(transaction).assert_value("transaction"),
        });
        MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
            .assert_value("incompressible dense batch")
            .encode()
            .assert_value("encoded incompressible dense batch")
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
                    .assert_value("text"),
                },
                Mutation::Append { parent: handle(1), child: handle(2) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).assert_value("transaction"),
                },
            ],
        )
        .assert_value("child batch")
        .encode()
        .assert_value("encoded child batch")
    }

    fn geometry_heavy_batch(transaction: u64, node_count: u64) -> Vec<u8> {
        let text = BoundedText::try_from_str("x", sytui_protocol::MAX_TEXT_BYTES)
            .assert_value("geometry text");
        let mut operations = Vec::with_capacity(
            usize::try_from(node_count)
                .assert_value("geometry node count")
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
            transaction: TransactionId::new(transaction).assert_value("transaction"),
        });
        MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
            .assert_value("geometry-heavy batch")
            .encode()
            .assert_value("encoded geometry-heavy batch")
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
                        .assert_value("ambiguous text"),
                },
                Mutation::SetStyle {
                    handle: handle(2),
                    name: BoundedText::try_from_str("width", sytui_protocol::MAX_TEXT_BYTES)
                        .assert_value("text width style"),
                    value: PropertyValue::Text(
                        BoundedText::try_from_str("cells:8", sytui_protocol::MAX_TEXT_BYTES)
                            .assert_value("text width"),
                    ),
                },
                Mutation::Append { parent: handle(1), child: handle(2) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).assert_value("transaction"),
                },
            ],
        )
        .assert_value("ambiguous root batch")
        .encode()
        .assert_value("encoded ambiguous root batch")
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
                    .assert_value("text"),
            },
            Mutation::SetStyle {
                handle: handle(2),
                name: BoundedText::try_from_str("foreground", sytui_protocol::MAX_TEXT_BYTES)
                    .assert_value("foreground style"),
                value: PropertyValue::Text(
                    BoundedText::try_from_str(foreground, sytui_protocol::MAX_TEXT_BYTES)
                        .assert_value("foreground value"),
                ),
            },
        ];
        if let Some(background) = background {
            operations.push(Mutation::SetStyle {
                handle: handle(2),
                name: BoundedText::try_from_str("background", sytui_protocol::MAX_TEXT_BYTES)
                    .assert_value("background style"),
                value: PropertyValue::Text(
                    BoundedText::try_from_str(background, sytui_protocol::MAX_TEXT_BYTES)
                        .assert_value("background value"),
                ),
            });
        }
        operations.extend([
            Mutation::Append { parent: handle(1), child: handle(2) },
            Mutation::Commit {
                transaction: TransactionId::new(transaction).assert_value("transaction"),
            },
        ]);
        MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
            .assert_value("styled root batch")
            .encode()
            .assert_value("encoded styled root batch")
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
                        .assert_value("text"),
                },
                Mutation::SetStyleClasses {
                    handle: handle(2),
                    source: BoundedText::try_from_str(source, sytui_protocol::MAX_TEXT_BYTES)
                        .assert_value("class source"),
                },
                Mutation::Append { parent: handle(1), child: handle(2) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).assert_value("transaction"),
                },
            ],
        )
        .assert_value("class root batch")
        .encode()
        .assert_value("encoded class root batch")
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
            aria: None,
            groups: None,
            peers: None,
            container: None,
        }
    }

    fn empty_commit_batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![Mutation::Commit {
                transaction: TransactionId::new(transaction).assert_value("transaction"),
            }],
        )
        .assert_value("empty commit batch")
        .encode()
        .assert_value("encoded empty commit batch")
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
                    .assert_value("updated text"),
                },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).assert_value("transaction"),
                },
            ],
        )
        .assert_value("update batch")
        .encode()
        .assert_value("encoded update batch")
    }

    #[test]
    fn input_that_arrives_before_the_presentation_choice_does_not_refuse_it() {
        // A terminal reply or an early key can reach the session before the host has chosen how
        // frames are presented. Only a commit makes that choice too late.
        let failure = Arc::new(super::OutputFailureHook { armed: AtomicBool::new(false) });
        let session = NativeSession::with_event_limit_and_trusted_graphics_and_output_failure_hook(
            4, failure,
        );
        session.feed_input_handle(b"a").expect("early input");

        session.defer_presentation_handle().expect("presentation chosen after early input");
    }

    #[test]
    fn a_commit_before_the_presentation_choice_refuses_it() {
        let failure = Arc::new(super::OutputFailureHook { armed: AtomicBool::new(false) });
        let session = NativeSession::with_event_limit_and_trusted_graphics_and_output_failure_hook(
            4, failure,
        );
        session.commit_with_context_handle(&dense_text_batch(1), context(1)).expect("commit");

        let refused = session.defer_presentation_handle().expect_err("too late to defer");
        assert_eq!(refused.kind(), BindingErrorKind::InvalidState);
    }

    #[test]
    fn prepared_commit_discard_never_enters_native_output() {
        let failure = Arc::new(super::OutputFailureHook { armed: AtomicBool::new(true) });
        let session = NativeSession::with_event_limit_and_trusted_graphics_and_output_failure_hook(
            4,
            Arc::clone(&failure),
        );
        session.defer_presentation_handle().expect("defer presentation");
        session.commit_with_context_handle(&dense_text_batch(1), context(1)).expect("prepare");
        assert!(session.wait_for_commit_handle("1").expect("prepared layout"));
        let events = session.drain_events_handle(1).expect("prepared witness");
        assert_eq!(events[0].transaction, "1");
        assert!(
            failure.armed.load(Ordering::Acquire),
            "preparation must not attempt native output"
        );
        assert_eq!(session.pending_output_handle().expect("pending output"), 0);
        assert!(session.last_applied_commit_handle().expect("applied state").is_none());
        session
            .present_commit_handle("1", true)
            .expect("discard")
            .wait_handle()
            .expect("discarded");
        assert!(failure.armed.load(Ordering::Acquire), "discard must not attempt native output");
        assert!(session.last_applied_commit_handle().expect("applied state").is_none());
        session
            .commit_with_context_handle(&update_child_batch(2), context(2))
            .expect("replacement");
        assert!(session.wait_for_commit_handle("2").expect("replacement prepared"));
        session.drain_events_handle(1).expect("replacement witness");
        // The waiting presentation reports the output failure itself, not a
        // worker disposal.
        let error = session
            .present_commit_handle("2", false)
            .expect("present")
            .wait_handle()
            .expect_err("output failure");
        assert_eq!(error.message(), "native terminal output made partial progress");
        assert!(!failure.armed.load(Ordering::Acquire), "presentation crosses native output");
        session.dispose_handle().expect("dispose");
    }

    #[test]
    fn discarded_layout_retains_mutations_for_successor_delta_without_publishing_authority() {
        let session = NativeSession::with_event_limit(4);
        session.defer_presentation_handle().expect("defer presentation");
        session.commit_with_context_handle(&dense_text_batch(1), context(1)).expect("prepare");
        assert!(session.wait_for_commit_handle("1").expect("prepared"));
        session.drain_events_handle(1).expect("prepared witness");
        session
            .present_commit_handle("1", true)
            .expect("discard")
            .wait_handle()
            .expect("discarded");
        assert!(session.last_applied_commit_handle().expect("authority").is_none());
        assert_eq!(session.pending_output_handle().expect("output"), 0);
        session.commit_with_context_handle(&update_child_batch(2), context(2)).expect("delta");
        assert!(session.wait_for_commit_handle("2").expect("delta prepared"));
        let events = session.drain_events_handle(1).expect("delta witness");
        assert_eq!(events[0].transaction, "2");
        session
            .present_commit_handle("2", false)
            .expect("present")
            .wait_handle()
            .expect("presented");
        assert!(session.pending_output_handle().expect("output") > 0);
        assert_eq!(
            session
                .last_applied_commit_handle()
                .expect("authority")
                .expect("presented")
                .transaction,
            "2"
        );
        session.dispose_handle().expect("dispose");
    }

    #[test]
    fn prepared_commit_installs_engine_only_after_presentation() {
        let session = NativeSession::with_event_limit(4);
        session.defer_presentation_handle().expect("defer presentation");
        session.commit_with_context_handle(&dense_text_batch(1), context(1)).expect("prepare");
        assert!(session.wait_for_commit_handle("1").expect("prepared"));
        session.drain_events_handle(1).expect("prepared witness");
        session
            .present_commit_handle("1", false)
            .expect("present")
            .wait_handle()
            .expect("presented");
        assert!(session.pending_output_handle().expect("output") > 0);
        assert_eq!(
            session
                .last_applied_commit_handle()
                .expect("applied")
                .expect("presented frame")
                .transaction,
            "1"
        );
        session.commit_with_context_handle(&update_child_batch(2), context(2)).expect("successor");
        assert!(session.wait_for_commit_handle("2").expect("successor prepared"));
        session.drain_events_handle(1).expect("successor witness");
        session
            .present_commit_handle("2", true)
            .expect("discard successor")
            .wait_handle()
            .expect("discarded");
        assert_eq!(
            session
                .last_applied_commit_handle()
                .expect("applied")
                .expect("retained frame")
                .transaction,
            "1"
        );
        session.dispose_handle().expect("dispose");
    }

    #[test]
    fn completion_receipts_are_opt_in_per_transaction_and_outlive_the_event_drain() {
        let session = NativeSession::with_event_limit(4);
        let unarmed = session.completion_receipt_handle("1").expect_err("receipts are not armed");
        assert_eq!(unarmed.kind(), BindingErrorKind::InvalidState);

        session.commit_with_context_handle(&dense_text_batch(1), context(1)).expect("first commit");
        assert!(session.wait_for_commit_handle("1").expect("first settlement"));
        assert_eq!(session.drain_events_handle(1).expect("first event")[0].transaction, "1");

        session.enable_completion_receipts_handle().expect("arm receipts");
        assert_eq!(
            session.completion_receipt_handle("1").expect("pre-arming lookup"),
            None,
            "a commit that completed before arming has no receipt"
        );

        session.commit_with_context_handle(&update_child_batch(2), context(2)).expect("second");
        assert!(session.wait_for_commit_handle("2").expect("second settlement"));
        assert_eq!(session.drain_events_handle(1).expect("second event")[0].transaction, "2");
        let receipt = session
            .completion_receipt_handle("2")
            .expect("armed lookup")
            .expect("receipt retained after the event drain");
        assert_eq!(
            session.completion_receipt_handle("2").expect("repeat lookup"),
            Some(receipt),
            "reading a receipt does not consume it"
        );
        let malformed = session.completion_receipt_handle("two").expect_err("malformed id");
        assert_eq!(malformed.kind(), BindingErrorKind::InvalidInput);

        session.dispose_handle().expect("dispose");
        let disposed = session.completion_receipt_handle("2").expect_err("receipts die with it");
        assert_eq!(disposed.kind(), BindingErrorKind::InvalidState);
    }

    #[test]
    fn a_failed_commit_publishes_no_completion_receipt() {
        let failure = Arc::new(OutputFailureHook { armed: AtomicBool::new(true) });
        let session = NativeSession::with_event_limit_and_trusted_graphics_and_output_failure_hook(
            4,
            Arc::clone(&failure),
        );
        session.enable_completion_receipts_handle().expect("arm receipts");
        session.commit_with_context_handle(&dense_text_batch(1), context(1)).expect("admission");
        let _ = session.wait_for_commit_handle("1");
        assert!(!failure.armed.load(Ordering::Acquire), "the output failure was exercised");
        assert_eq!(session.completion_receipt_handle("1").expect("lookup"), None);
        session.dispose_handle().expect("dispose");
    }

    #[test]
    fn completion_receipt_residency_is_charged_once_per_transaction_and_stays_bounded() {
        let receipt = || super::WorkerCompletionReceiptState {
            receipt: crate::NativeWorkerCompletionReceipt::default(),
            ready_signaled: true,
            ready_publication_micros: None,
        };
        let mut state = super::SessionState::default();
        assert_eq!(state.completion_receipt_resident_bytes().expect("empty"), 0);
        state.record_completion_receipt(1, receipt());
        let one = state.completion_receipt_resident_bytes().expect("one receipt");
        assert!(one > 0);
        state.record_completion_receipt(1, receipt());
        assert_eq!(
            state.completion_receipt_resident_bytes().expect("updated in place"),
            one,
            "re-recording a transaction never charges it twice"
        );
        state.record_completion_receipt(2, receipt());
        assert_eq!(state.completion_receipt_resident_bytes().expect("two receipts"), one * 2);
        for transaction in 3..=(super::types::MAX_COMPLETION_RECEIPTS as u64 + 5) {
            state.record_completion_receipt(transaction, receipt());
        }
        assert_eq!(
            state.completion_receipt_resident_bytes().expect("saturated"),
            one * super::types::MAX_COMPLETION_RECEIPTS,
            "eviction keeps the residency at the bounded set"
        );
    }

    #[test]
    fn completion_receipts_keep_only_the_newest_bounded_set() {
        let mut state = super::SessionState::default();
        let newest = (super::types::MAX_COMPLETION_RECEIPTS as u64) + 3;
        for transaction in 1..=newest {
            state.record_completion_receipt(
                transaction,
                super::WorkerCompletionReceiptState {
                    receipt: crate::NativeWorkerCompletionReceipt::default(),
                    ready_signaled: true,
                    ready_publication_micros: None,
                },
            );
        }
        assert_eq!(state.worker_completion_receipts.len(), super::types::MAX_COMPLETION_RECEIPTS);
        assert!(!state.worker_completion_receipts.contains_key(&1));
        assert!(!state.worker_completion_receipts.contains_key(&3));
        assert!(state.worker_completion_receipts.contains_key(&4));
        assert!(state.worker_completion_receipts.contains_key(&newest));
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
            reveal_focus: None,
            dark: None,
            hover_capable: None,
            selection: None,
            delta: None,
        }
    }

    #[test]
    fn effective_color_depth_clamps_context_and_profile_once() {
        let mut context = CommitContext {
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

    #[track_caller]
    fn wait_for_ready_event(session: &NativeSession) {
        let completed = crate::test_wait::wait_until(|| {
            session.pending_ready_events_handle().assert_value("ready event query") > 0
        });
        assert!(completed, "native worker did not publish commit completion");
    }

    #[track_caller]
    fn drain_ready_events(session: &NativeSession, maximum: u32) -> Vec<crate::NativeEvent> {
        wait_for_ready_event(session);
        session.drain_events_handle(maximum).assert_value("ready event drain")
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
        session.state.lock().expect("state lock").maximum_completed_event_bytes = 1;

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
        // The dense frame exceeds the terminal-output scale, not the completed-event default.
        session.state.lock().expect("state lock").maximum_completed_event_bytes =
            super::DEFAULT_OUTPUT_BYTES;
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
        session.state.lock().expect("state lock").maximum_completed_event_bytes = overlap_limit;

        session
            .commit_with_context_handle(&long_child_batch(2), context(2))
            .expect("second frame admission");
        let first_event_only = crate::test_wait::wait_until(|| {
            session.pending_ready_events_handle().expect("ready event query") == 1
        });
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
    fn authority_snapshot_accounting_replaces_and_releases_retained_text() {
        let session = NativeSession::with_event_limit(2);
        session
            .commit_with_context_handle(&component_like_batch(1, "list"), context(1))
            .expect("semantic scene admission");
        wait_for_ready_event(&session);
        let first_bytes = {
            let state = session.state.lock().expect("state lock");
            let applied = state.last_applied_commit.as_ref().expect("applied snapshot");
            let actual = applied.observables.recount_text_bytes();
            assert_eq!(state.retained_observable_text_bytes, actual);
            actual
        };
        assert!(first_bytes > 0);
        drain_ready_events(&session, 1);

        let replacement = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::SetText { handle: handle(3), text: text("x") },
                Mutation::Commit { transaction: TransactionId::new(2).assert_value("transaction") },
            ],
        )
        .assert_value("replacement batch")
        .encode()
        .assert_value("encoded replacement batch");
        session
            .commit_with_context_handle(&replacement, context(2))
            .expect("replacement scene admission");
        wait_for_ready_event(&session);
        let replacement_bytes = {
            let state = session.state.lock().expect("state lock");
            let applied = state.last_applied_commit.as_ref().expect("replacement snapshot");
            let actual = applied.observables.recount_text_bytes();
            assert_eq!(state.retained_observable_text_bytes, actual);
            actual
        };
        assert!(replacement_bytes < first_bytes);

        session.dispose_handle().expect("dispose");
        assert_eq!(session.state.lock().expect("state lock").retained_observable_text_bytes, 0);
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
            state.maximum_completed_event_bytes = first_event_bytes;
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
        session.state.lock().expect("state lock").maximum_completed_event_bytes = overlap_limit;
        session.commit_with_context_handle(&heavy_batch, context(2)).expect("geometry admission");

        let first_event_only = crate::test_wait::wait_until(|| {
            session.pending_ready_events_handle().expect("ready event query") == 1
        });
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
            .assert_value("styled commit accepted");
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).assert_value("styled output")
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
            .assert_value("arbitrary RGB commit accepted");
        drain_ready_events(&session, 1);
        String::from_utf8(
            session.drain_output_handle(u32::MAX).assert_value("arbitrary RGB output"),
        )
        .assert_value("arbitrary RGB output UTF-8")
    }

    fn headless_output(context: NativeCommitContext) -> Vec<u8> {
        let session = NativeSession::with_event_limit_and_mode(2, NativeTerminalMode::Headless);
        session
            .commit_with_context_handle(&styled_root_batch(1), context)
            .assert_value("headless styled commit accepted");
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).assert_value("headless styled output")
    }

    fn class_output(source: &str, mut context: NativeCommitContext) -> String {
        context.columns = context.columns.max(20);
        let session = NativeSession::with_event_limit_and_mode(2, NativeTerminalMode::Headless);
        session
            .commit_with_context_handle(&class_root_batch(1, source), context)
            .assert_value("headless class commit accepted");
        drain_ready_events(&session, 1);
        String::from_utf8(session.drain_output_handle(u32::MAX).assert_value("class output"))
            .assert_value("class output UTF-8")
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
    fn host_route_binding_is_validated_separate_from_native_probe_generation() {
        let session = NativeSession::new_headless_handle();
        assert!(
            session.native_vector_graphics_evidence_handle().expect("unknown evidence").is_none()
        );
        let malformed = crate::NativeHostRouteWitness {
            route: String::new(),
            route_generation: String::from("4"),
            epoch: String::from("9"),
        };
        assert!(session.bind_host_route_witness_handle(Some(malformed)).is_err());
        {
            let state = session.state.lock().expect("session state");
            assert!(state.host_route_witness.is_none());
            assert!(state.native_graphics_evidence.is_none());
        }

        let witness = crate::NativeHostRouteWitness {
            route: String::from("host-route"),
            route_generation: String::from("host-generation-a"),
            epoch: String::from("host-epoch-a"),
        };
        assert!(session.bind_host_route_witness_handle(Some(witness.clone())).expect("bind route"));
        assert!(
            !session
                .bind_host_route_witness_handle(Some(witness.clone()))
                .expect("same binding is a no-op")
        );
        {
            let state = session.state.lock().expect("session state");
            assert_eq!(state.host_route_witness, Some(witness));
            assert_eq!(state.input_parser.session_generation(), 0);
            assert_eq!(state.input_parser.route_generation(), "native-graphics-1");
            assert!(state.native_graphics_evidence.is_none());
        }
        assert!(
            session.native_vector_graphics_evidence_handle().expect("headless unknown").is_none()
        );

        session.resize_handle(40, 10).expect("resize admission");
        assert!(
            session.native_vector_graphics_evidence_handle().expect("resized unknown").is_none()
        );
        session.dispose_handle().expect("dispose");
        assert!(
            session.native_vector_graphics_evidence_handle().expect("closed unknown").is_none()
        );
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn terminal_observation_stays_on_completed_stamp_while_route_and_resize_are_queued() {
        let (session, hook) = session_with_worker_panic(
            WorkerOperationKind::HostRouteBinding,
            WorkerPanicPoint::DuringWake,
        );
        let initial = session
            .terminal_observation_handle()
            .expect("initial observation")
            .expect("worker observation");
        assert!(initial.headless);
        assert_eq!(initial.color_depth, None);
        assert!(!initial.input_is_terminal);
        assert!(!initial.output_is_terminal);
        assert_eq!(initial.host_route, None);
        assert_eq!(initial.host_route_generation, None);
        assert_eq!(initial.host_route_epoch, None);

        let witness = NativeHostRouteWitness {
            route: String::from("ssh"),
            route_generation: String::from("host-generation-a"),
            epoch: String::from("host-epoch-a"),
        };
        assert!(
            session
                .bind_host_route_witness_handle(Some(witness.clone()))
                .expect("route binding admitted")
        );
        hook.entered.wait();
        session.resize_handle(40, 10).expect("resize admitted behind route binding");

        let queued = session
            .terminal_observation_handle()
            .expect("queued observation")
            .expect("last completed observation");
        assert_eq!(queued.columns, initial.columns);
        assert_eq!(queued.rows, initial.rows);
        assert_eq!(queued.host_route, initial.host_route);
        assert_eq!(queued.host_route_generation, initial.host_route_generation);
        assert_eq!(queued.host_route_epoch, initial.host_route_epoch);
        assert_eq!(queued.native_session_generation, initial.native_session_generation);
        assert_eq!(queued.native_route_generation, initial.native_route_generation);
        assert_eq!(queued.resize_generation, initial.resize_generation);
        {
            let state = session.state.lock().expect("session state");
            assert_eq!(state.host_route_witness, Some(witness.clone()));
            assert_eq!((state.frame_columns, state.frame_rows), (40, 10));
        }

        hook.release.wait();
        wait_for_ready_input(&session);
        let current = session
            .terminal_observation_handle()
            .expect("current observation")
            .expect("current worker observation");
        let state = session.state.lock().expect("session state");
        assert_eq!((current.columns, current.rows), (40, 10));
        assert_eq!(current.host_route.as_deref(), Some(witness.route.as_str()));
        assert_eq!(
            current.host_route_generation.as_deref(),
            Some(witness.route_generation.as_str())
        );
        assert_eq!(current.host_route_epoch.as_deref(), Some(witness.epoch.as_str()));
        assert_eq!(
            current.native_session_generation,
            state.input_parser.session_generation().to_string()
        );
        assert_eq!(current.native_route_generation, state.input_parser.route_generation());
        assert_eq!(current.resize_generation, "1");
        assert!(current.headless);
        assert_eq!(current.color_depth, None);
        assert!(!current.input_is_terminal);
        assert!(!current.output_is_terminal);
        drop(state);

        let replacement = NativeSession::new_headless_handle();
        let replacement_observation = replacement
            .terminal_observation_handle()
            .expect("replacement observation")
            .expect("replacement worker observation");
        assert_eq!(replacement_observation.host_route, None);
        assert_eq!(replacement_observation.resize_generation, "0");
        assert!(replacement_observation.headless);
        session.dispose_handle().expect("dispose original session");
        replacement.dispose_handle().expect("dispose replacement session");
    }

    #[test]
    fn repeated_host_witness_rebind_does_not_republish_the_first_native_generation() {
        let hook = RenderDelayHook::new();
        let session = NativeSession::with_event_limit_and_trusted_graphics_and_render_hook(
            4,
            Arc::clone(&hook),
        );
        session.commit_handle(&root_batch(1)).expect("blocking commit accepted");
        hook.entered.wait();

        let route_a = crate::NativeHostRouteWitness {
            route: String::from("route-a"),
            route_generation: String::from("generation-a"),
            epoch: String::from("epoch-a"),
        };
        let route_b = crate::NativeHostRouteWitness {
            route: String::from("route-b"),
            route_generation: String::from("generation-b"),
            epoch: String::from("epoch-b"),
        };
        {
            let mut state = session.state.lock().expect("session state");
            state.input_parser =
                sytui_terminal::InputParser::with_generation(7, "kitty").expect("parser");
            state.terminal_observation.as_mut().expect("observation").headless = false;
        }
        assert!(
            session.bind_host_route_witness_handle(Some(route_a.clone())).expect("bind route A")
        );
        assert!(session.bind_host_route_witness_handle(Some(route_b)).expect("bind route B"));
        assert!(
            session
                .bind_host_route_witness_handle(Some(route_a.clone()))
                .expect("bind route A again")
        );
        {
            let mut state = session.state.lock().expect("session state");
            state.native_graphics_evidence = Some(crate::NativeVectorGraphicsEvidence {
                route: route_a.route.clone(),
                route_generation: route_a.route_generation.clone(),
                epoch: route_a.epoch.clone(),
                native_session_generation: String::from("7"),
                native_route_generation: String::from("native-graphics-1"),
                resize_generation: String::from("0"),
            });
        }
        assert!(session.native_vector_graphics_evidence_handle().expect("stale proof").is_none());

        hook.release.wait();
        let _ = drain_ready_events(&session, 1);
        let bindings_settled = crate::test_wait::wait_until(|| {
            let state = session.state.lock().expect("session state");
            state.work.is_empty() && state.in_flight == 0
        });
        assert!(bindings_settled, "host route bindings did not settle");
        let final_generation = mark_test_terminal_physical(&session);
        assert_eq!(final_generation.route(), "native-graphics-3");

        let evidence = session
            .native_vector_graphics_evidence_handle()
            .expect("current proof")
            .expect("final route A proof");
        assert_eq!(evidence.route, route_a.route);
        assert_eq!(evidence.route_generation, route_a.route_generation);
        assert_eq!(evidence.epoch, route_a.epoch);
        assert_eq!(evidence.native_route_generation, "native-graphics-3");
        session.dispose_handle().expect("dispose");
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

    fn program_fixture(index: u32) -> Vec<u8> {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join(format!("../../packages/sytui/test/fixtures/tailwind-records/{index:02}.json"));
        let text = std::fs::read_to_string(path).assert_value("fixture");
        let hex = text
            .split("\"wireHex\"")
            .nth(1)
            .and_then(|rest| rest.split('"').nth(1))
            .assert_value("wire hex");
        (0..hex.len())
            .step_by(2)
            .map(|at| u8::from_str_radix(&hex[at..at + 2], 16).assert_value("hex digit"))
            .collect()
    }

    #[test]
    fn official_programs_follow_commit_evidence_and_report_diagnostics_once() {
        let session = NativeSession::with_event_limit_and_mode(4, NativeTerminalMode::Headless);
        let batch = |transaction: u64, operations: Vec<Mutation>| {
            let mut operations = operations;
            operations.push(Mutation::Commit {
                transaction: TransactionId::new(transaction).expect("transaction"),
            });
            MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
                .assert_value("batch")
                .encode()
                .assert_value("batch bytes")
        };
        let hover_context = |transaction: u64, hover: bool| {
            let mut context = context(transaction);
            context.color_depth = Some(String::from("truecolor"));
            context.hover_capable = Some(true);
            context.dark = Some(false);
            context.reduced_motion = Some(true);
            let mut state = style_state(2, 1, None);
            state.hover = Some(hover);
            state.aria = Some(vec![NativeStyleDataState {
                key: String::from("selected"),
                value: String::from("true"),
            }]);
            state.groups = Some(vec![String::new()]);
            state.container = Some(crate::NativeStyleContainer { name: String::from("card") });
            context.style_states = Some(vec![state]);
            context
        };
        session
            .commit_with_context_handle(
                &batch(
                    1,
                    vec![
                        Mutation::CreateRoot { handle: handle(1) },
                        Mutation::CreateView { handle: handle(2), parent: handle(1) },
                        Mutation::CreateText {
                            handle: handle(3),
                            parent: handle(2),
                            text: text("hi"),
                        },
                        Mutation::RegisterPrograms {
                            packets: vec![program_fixture(25), program_fixture(16)],
                        },
                        Mutation::AttachPrograms {
                            handle: handle(2),
                            program_ids: vec![27, 18],
                            theme_scope_id: 0,
                        },
                    ],
                ),
                hover_context(1, true),
            )
            .expect("program commit accepted");
        let events = drain_ready_events(&session, 1);
        // The motion evaluator owns `transition-none`, so nothing is left unretained.
        assert!(events[0].style_diagnostics.is_none(), "{:?}", events[0].style_diagnostics);
        let hovered =
            String::from_utf8(session.drain_output_handle(u32::MAX).expect("hover output"))
                .expect("UTF-8");
        assert!(hovered.contains("48;2;251;44;54"), "hover:bg-red-500 paints: {hovered:?}");

        session
            .commit_with_context_handle(&empty_commit_batch(2), hover_context(2, false))
            .expect("unhover commit accepted");
        let events = drain_ready_events(&session, 1);
        assert!(events[0].style_diagnostics.is_none(), "each diagnostic is reported once");
        let plain = String::from_utf8(session.drain_output_handle(u32::MAX).expect("output"))
            .expect("UTF-8");
        assert!(!plain.contains("48;2;251;44;54"), "background leaves with hover: {plain:?}");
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
                aria: None,
                groups: None,
                peers: None,
                container: None,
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
                aria: None,
                groups: None,
                peers: None,
                container: None,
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
        // Two nodes cannot both hold focus.
        invalid.style_states =
            Some(vec![style_state(1, 1, Some(true)), style_state(2, 1, Some(true))]);
        session
            .commit_with_context_handle(&root_batch(1), invalid)
            .expect("lowering failure is discovered during execution");
        assert!(
            crate::test_wait::wait_until(|| session
                .pending_ready_events_handle()
                .expect("ready event query")
                > 0),
            "native worker did not publish the lowering failure"
        );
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
        // Two nodes cannot both hold focus.
        invalid.style_states =
            Some(vec![style_state(1, 1, Some(true)), style_state(2, 1, Some(true))]);
        session
            .commit_with_context_handle(&update_child_batch(2), invalid)
            .expect("preparation failure is discovered during execution");
        assert!(
            crate::test_wait::wait_until(|| session
                .pending_ready_events_handle()
                .expect("ready event query")
                > 0),
            "native worker did not publish the preparation failure"
        );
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

        assert!(
            crate::test_wait::wait_until(|| session
                .pending_ready_events_handle()
                .expect("ready commit query")
                > 0),
            "native worker did not publish commit completion"
        );
        assert_eq!(session.drain_events_handle(1).expect("commit completion").len(), 1);
        assert!(
            crate::test_wait::wait_until(|| session
                .pending_ready_input_events_handle()
                .expect("ready input query")
                >= 2),
            "native worker did not publish both input completions"
        );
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
    fn clipboard_write_refuses_a_headless_terminal() {
        let session = NativeSession::with_event_limit(4);
        let error = session.write_clipboard_text_handle("copied").err().expect("refused");
        assert_eq!(error.message(), "native clipboard write requires a physical terminal");
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn mouse_mode_completion_waits_across_queued_timeout_until_worker_settles() {
        let hook = RenderDelayHook::new();
        let session = NativeSession::with_event_limit_and_render_hook(4, Arc::clone(&hook));
        session
            .commit_with_context_handle(&dense_text_batch(1), context(1))
            .expect("commit accepted");
        hook.entered.wait();

        mark_test_terminal_physical(&session);
        let completion = session.set_mouse_mode_lease_handle(false).expect("mouse release queued");
        let (completed, result) = std::sync::mpsc::sync_channel(1);
        let waiter = std::thread::spawn(move || {
            completed
                .send(completion.wait_until_complete_handle())
                .expect("completion waiter remains open");
        });
        assert!(matches!(result.try_recv(), Err(std::sync::mpsc::TryRecvError::Empty)));

        let first_result =
            result.recv_timeout(COMPLETION_WAIT_TIMEOUT + std::time::Duration::from_millis(250));
        let remained_pending =
            matches!(&first_result, Err(std::sync::mpsc::RecvTimeoutError::Timeout));
        assert!(
            session
                .state
                .lock()
                .expect("session state")
                .work
                .iter()
                .any(|work| matches!(work, PendingWork::TerminalControl { .. })),
            "mouse mode command remains queued behind the delayed frame",
        );
        hook.release.wait();
        let completion_result = match first_result {
            Ok(completion_result) => completion_result,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                result.recv_timeout(std::time::Duration::from_secs(5)).unwrap_or_else(|_| {
                    Err(crate::BindingError::internal(
                        "mouse mode worker did not settle after backlog release",
                    ))
                })
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                Err(crate::BindingError::internal("mouse mode completion waiter disconnected"))
            }
        };
        assert!(remained_pending, "a receive timeout must not reject a live worker command");
        assert_eq!(completion_result, Ok(()));
        waiter.join().expect("completion waiter joins");
        let state = session.state.lock().expect("settled session state");
        assert!(state.work.is_empty());
        assert_eq!(state.in_flight, 0);
        assert!(state.in_flight_work.is_none());
        assert_eq!(state.pending_work_bytes, 0);
        drop(state);
        assert!(!session.drain_output_handle(u32::MAX).expect("completed frame output").is_empty());
    }

    #[test]
    fn mouse_mode_lease_admission_captures_generation_after_route_handoff_and_resize() {
        let hook = RenderDelayHook::new();
        let session = NativeSession::with_event_limit_and_render_hook(8, Arc::clone(&hook));
        let headless = session
            .set_mouse_mode_lease_handle(false)
            .err()
            .expect("headless operation is rejected");
        assert_eq!(headless.kind(), crate::BindingErrorKind::InvalidState);
        assert!(session.state.lock().expect("session state").work.is_empty());

        session.commit_with_context_handle(&root_batch(1), context(1)).expect("commit accepted");
        hook.entered.wait();
        mark_test_terminal_physical(&session);
        session
            .bind_host_route_witness_handle(Some(NativeHostRouteWitness {
                route: String::from("ssh"),
                route_generation: String::from("host-2"),
                epoch: String::from("2"),
            }))
            .expect("route generation advances");
        session.resize_handle(40, 10).expect("terminal resize advances generation");
        let current_generation = {
            let state = session.state.lock().expect("session state");
            ProbeGeneration::new(
                state.input_parser.session_generation(),
                state.input_parser.route_generation().to_owned(),
            )
            .expect("current input-parser generation")
        };
        let completion =
            session.set_mouse_mode_lease_handle(false).expect("current generation release queues");
        {
            let state = session.state.lock().expect("session state");
            let generation = state.work.iter().find_map(|work| match work {
                PendingWork::TerminalControl { command, .. } => Some(command.generation().clone()),
                _ => None,
            });
            assert_eq!(generation, Some(current_generation));
        }
        hook.release.wait();
        assert_eq!(completion.wait_handle(), Ok(()));
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn mouse_mode_write_serializes_route_change_after_generation_check() {
        let (session, hook) = session_with_worker_panic(
            WorkerOperationKind::MouseModeLease,
            WorkerPanicPoint::AfterPublication,
        );
        let session = Arc::new(session);
        let generation = mark_test_terminal_physical(&session);
        let current_route = generation.route().to_owned();
        let completion = session
            .submit_mouse_mode_lease_command_handle(NativeMouseModeLeaseCommand::Release(
                generation,
            ))
            .expect("mouse release queued");
        hook.entered.wait();
        assert!(matches!(
            session.wake_dispatch.try_lock(),
            Err(std::sync::TryLockError::WouldBlock)
        ));

        let route_session = Arc::clone(&session);
        let (started, started_rx) = std::sync::mpsc::sync_channel(1);
        let (completed, completed_rx) = std::sync::mpsc::sync_channel(1);
        let route_update = std::thread::spawn(move || {
            started.send(()).expect("test remains open");
            let result =
                route_session.bind_host_route_witness_handle(Some(NativeHostRouteWitness {
                    route: String::from("ssh"),
                    route_generation: String::from("host-3"),
                    epoch: String::from("3"),
                }));
            completed.send(result).expect("test remains open");
        });
        started_rx.recv_timeout(std::time::Duration::from_secs(5)).expect("route update started");
        assert!(matches!(completed_rx.try_recv(), Err(std::sync::mpsc::TryRecvError::Empty)));
        assert_eq!(
            session.state.lock().expect("session state").input_parser.route_generation(),
            current_route
        );

        hook.release.wait();
        assert_eq!(completion.wait_handle(), Ok(()));
        assert!(
            completed_rx
                .recv_timeout(std::time::Duration::from_secs(5))
                .expect("route update completion")
                .expect("route update accepted")
        );
        route_update.join().expect("route update thread joins");
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn in_flight_mouse_mode_completion_precedes_overlapping_dispose() {
        let (session, hook) = session_with_worker_panic(
            WorkerOperationKind::MouseModeLease,
            WorkerPanicPoint::AfterPublication,
        );
        let session = Arc::new(session);
        let generation = mark_test_terminal_physical(&session);
        let completion = session
            .submit_mouse_mode_lease_command_handle(NativeMouseModeLeaseCommand::Release(
                generation,
            ))
            .expect("mouse release queued");
        hook.entered.wait();
        let close_session = Arc::clone(&session);
        let (started, started_rx) = std::sync::mpsc::sync_channel(1);
        let (closed, closed_rx) = std::sync::mpsc::sync_channel(1);
        let closer = std::thread::spawn(move || {
            started.send(()).expect("test remains open");
            closed.send(close_session.dispose_handle()).expect("test remains open");
        });
        started_rx.recv_timeout(std::time::Duration::from_secs(5)).expect("close started");
        assert!(!session.state.lock().expect("session state").disposed);
        assert!(matches!(
            session.wake_dispatch.try_lock(),
            Err(std::sync::TryLockError::WouldBlock)
        ));

        hook.release.wait();
        assert_eq!(completion.wait_handle(), Ok(()));
        closed_rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("close completion")
            .expect("close succeeds");
        closer.join().expect("close thread joins");
        assert!(session.state.lock().expect("session state").disposed);
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn dispose_winning_while_mouse_mode_is_queued_returns_explicit_error() {
        let render = RenderDelayHook::new();
        let session =
            Arc::new(NativeSession::with_event_limit_and_render_hook(4, Arc::clone(&render)));
        session.commit_with_context_handle(&root_batch(1), context(1)).expect("commit accepted");
        render.entered.wait();
        let generation = mark_test_terminal_physical(&session);
        let completion = session
            .submit_mouse_mode_lease_command_handle(NativeMouseModeLeaseCommand::Release(
                generation,
            ))
            .expect("mouse release queued behind commit");

        let close_session = Arc::clone(&session);
        let (started, started_rx) = std::sync::mpsc::sync_channel(1);
        let (closed, closed_rx) = std::sync::mpsc::sync_channel(1);
        let closer = std::thread::spawn(move || {
            started.send(()).expect("test remains open");
            closed.send(close_session.dispose_handle()).expect("test remains open");
        });
        started_rx.recv_timeout(std::time::Duration::from_secs(5)).expect("close started");
        let disposed =
            crate::test_wait::wait_until(|| session.state.lock().expect("session state").disposed);
        assert!(disposed, "dispose should cancel queued mouse work before joining");
        render.release.wait();
        closed_rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("close completion")
            .expect("close succeeds");
        closer.join().expect("close thread joins");

        let error = completion.wait_handle().expect_err("closed session rejects queued command");
        assert_eq!(error.message(), "native session is already disposed");
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn refused_clipboard_write_fails_alone_and_frames_continue() {
        let session = NativeSession::with_event_limit(8);
        session.commit_with_context_handle(&root_batch(1), context(1)).expect("commit accepted");
        let _ = drain_ready_events(&session, 8);
        // A physical observation whose terminal forbids VT controls (TERM=dumb).
        mark_test_terminal_physical(&session);

        let completion = session.write_clipboard_text_handle("copied").expect("admitted");
        let error = completion.wait_until_complete_handle().expect_err("refused by the worker");
        assert_eq!(
            error.message(),
            "native terminal control sequences are disabled for this terminal"
        );
        assert!(!error.is_output_fenced());

        session
            .commit_with_context_handle(&empty_commit_batch(2), context(2))
            .expect("later frame accepted");
        let events = drain_ready_events(&session, 8);
        assert!(!events.is_empty(), "the later frame completes");
    }

    #[test]
    fn mouse_mode_command_rechecks_generation_when_worker_reaches_it() {
        let hook = RenderDelayHook::new();
        let session = NativeSession::with_event_limit_and_render_hook(4, Arc::clone(&hook));
        session.commit_with_context_handle(&root_batch(1), context(1)).expect("commit accepted");
        hook.entered.wait();

        mark_test_terminal_physical(&session);
        let completion =
            session.set_mouse_mode_lease_handle(false).expect("current mouse release queued");
        session.resize_handle(40, 10).expect("new terminal generation queued");
        hook.release.wait();

        let error = completion.wait_handle().expect_err("queued generation became stale");
        assert_eq!(error.code(), "SYTUI_NAPI_STALE_GENERATION");
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn mouse_mode_terminal_errors_reach_the_completion() {
        let session = NativeSession::with_event_limit(4);
        mark_test_terminal_physical(&session);
        let completion = session.set_mouse_mode_lease_handle(true).expect("mouse acquire queued");

        let error = completion.wait_handle().expect_err("headless backend rejects acquire");
        assert_eq!(error.message(), "native mouse mode lease requires a physical terminal",);
        let state = session.state.lock().expect("session state");
        assert_eq!(state.pending_work_bytes, 0);
        assert_eq!(state.in_flight, 0);
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    #[expect(
        clippy::disallowed_methods,
        reason = "The PTY subprocess test needs bounded wall-clock deadlines for real OS IO."
    )]
    fn physical_mouse_mode_write_failure_fails_closed_and_disposes()
    -> Result<(), Box<dyn std::error::Error>> {
        use rustix::fs::{Mode, OFlags, fcntl_getfl, fcntl_setfl, open};
        use rustix::pty::{OpenptFlags, grantpt, openpt, ptsname, unlockpt};
        use rustix::termios::{Winsize, tcsetwinsize};
        use std::io::Write;
        use std::process::{Command, Stdio};

        const CHILD_MARKER: &str = "SYTUI_1715_MOUSE_PTY_CHILD";
        const CONTROL_SOCKET_ENV: &str = "SYTUI_1715_MOUSE_CONTROL_SOCKET";
        const READY_MARKER: &str = "SYTUI_1715_MOUSE_PTY_READY";
        const ACK_MARKER: &[u8] = b"SYTUI_1715_MOUSE_ACK";
        const CHILD_TEST: &str = "session::viewport_tests::physical_mouse_mode_write_failure_child";

        let master = openpt(OpenptFlags::RDWR | OpenptFlags::NOCTTY)?;
        // The child must not inherit a master that would keep the slave connected.
        rustix::io::fcntl_setfd(&master, rustix::io::FdFlags::CLOEXEC)?;
        grantpt(&master)?;
        unlockpt(&master)?;
        let slave_name = ptsname(&master, Vec::new())?;
        let slave =
            std::fs::File::from(open(&slave_name, OFlags::RDWR | OFlags::NOCTTY, Mode::empty())?);
        tcsetwinsize(&slave, Winsize { ws_row: 24, ws_col: 80, ws_xpixel: 0, ws_ypixel: 0 })?;
        let child_stdout = slave.try_clone()?;

        let (control_listener, control_path) = bind_test_control_socket()?;
        let _control_path = TestSocketPath(control_path.clone());
        let mut master_file = std::fs::File::from(master);
        let flags = fcntl_getfl(&master_file)?;
        fcntl_setfl(&master_file, flags | OFlags::NONBLOCK)?;
        let drain_master = master_file.try_clone()?;
        let (drain_stop_sender, drain_stop_receiver) = std::sync::mpsc::sync_channel(1);
        let drain_thread =
            std::thread::spawn(move || drain_pty_until_stopped(drain_master, drain_stop_receiver));

        let mut child = match Command::new(std::env::current_exe()?)
            .args(["--exact", CHILD_TEST, "--quiet"])
            .env(CHILD_MARKER, "1")
            .env(CONTROL_SOCKET_ENV, &control_path)
            .env("MOSH_CONNECTION", "test")
            // A VT terminal type lets the physical owner take the alternate screen.
            .env("TERM", "xterm-256color")
            .stdin(Stdio::from(slave))
            .stdout(Stdio::from(child_stdout))
            .stderr(Stdio::piped())
            .spawn()
        {
            Ok(child) => child,
            Err(error) => {
                let _ = drain_stop_sender.send(());
                let _ = drain_thread.join();
                return Err(error.into());
            }
        };
        let child_stderr = child
            .stderr
            .take()
            .ok_or_else(|| std::io::Error::other("PTY child stderr was not captured"))?;
        let (stderr_sender, stderr_receiver) = std::sync::mpsc::sync_channel(8);
        let stderr_reader = std::thread::spawn(move || {
            use std::io::BufRead;

            let mut reader = std::io::BufReader::new(child_stderr);
            loop {
                let mut line = String::new();
                match reader.read_line(&mut line) {
                    Ok(0) => break,
                    Ok(_) => {
                        if stderr_sender.send(line).is_err() {
                            break;
                        }
                    }
                    Err(error) => {
                        let _ = stderr_sender.send(format!("PTY stderr read failed: {error}"));
                        break;
                    }
                }
            }
        });

        let startup_deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        let mut stderr_text = String::new();
        let ready = loop {
            let remaining = startup_deadline.saturating_duration_since(std::time::Instant::now());
            if remaining.is_zero() {
                break false;
            }
            match stderr_receiver.recv_timeout(remaining) {
                Ok(line) => {
                    stderr_text.push_str(&line);
                    if line.trim() == READY_MARKER {
                        break true;
                    }
                    if line.starts_with("SYTUI_1715_MOUSE_PTY_ERROR:") {
                        break false;
                    }
                }
                Err(_) => break false,
            }
        };
        if !ready {
            for line in stderr_receiver.try_iter() {
                stderr_text.push_str(&line);
            }
            let _ = child.kill();
            let _ = child.wait();
            let _ = drain_stop_sender.send(());
            let _ = drain_thread.join();
            for line in stderr_receiver.try_iter() {
                stderr_text.push_str(&line);
            }
            let _ = stderr_reader.join();
            return Err(format!("PTY child did not reach its write gate: {stderr_text}").into());
        }

        let _ = drain_stop_sender.send(());
        let mut output = match drain_thread.join() {
            Ok(Ok(output)) => output,
            Ok(Err(error)) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stderr_reader.join();
                return Err(error.into());
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stderr_reader.join();
                return Err("PTY drain thread panicked".into());
            }
        };
        let mut control_stream = match accept_test_control_socket(&control_listener) {
            Ok(stream) => stream,
            Err(error) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stderr_reader.join();
                return Err(error.into());
            }
        };
        output.extend(read_available_pty_output(&mut master_file)?);
        // A full queue can regain space without a reader on Linux; hangup makes writes fail.
        // The drain thread has closed its clone, so this closes the last master.
        drop(master_file);
        control_stream.write_all(b"\n")?;
        control_stream.flush()?;

        let child_status = match wait_for_pty_child(&mut child, &stderr_receiver, &mut stderr_text)
        {
            Ok(status) => status,
            Err(error) => {
                let _ = stderr_reader.join();
                for line in stderr_receiver.try_iter() {
                    stderr_text.push_str(&line);
                }
                return Err(format!("{error}; child stderr: {stderr_text}").into());
            }
        };
        stderr_reader.join().map_err(|_| "PTY stderr reader panicked")?;
        for line in stderr_receiver.try_iter() {
            stderr_text.push_str(&line);
        }
        assert!(child_status.success(), "PTY child {child_status:?} failed: {stderr_text}");

        let track_enable = b"\x1b[?1003h";
        let sgr_enable = b"\x1b[?1006h";
        let track_enable_at = output
            .windows(track_enable.len())
            .position(|window| window == track_enable)
            .ok_or("PTY did not receive DEC any-motion tracking enable")?;
        let sgr_enable_at = output
            .windows(sgr_enable.len())
            .position(|window| window == sgr_enable)
            .ok_or("PTY did not receive DEC SGR enable")?;
        let track_disable = b"\x1b[?1003l";
        let sgr_disable = b"\x1b[?1006l";
        let ack_at = output
            .windows(ACK_MARKER.len())
            .position(|window| window == ACK_MARKER)
            .ok_or("PTY did not receive the post-flush acknowledgement marker")?;
        let offsets = |needle: &[u8]| {
            output
                .windows(needle.len())
                .enumerate()
                .filter_map(|(offset, window)| (window == needle).then_some(offset))
                .collect::<Vec<_>>()
        };
        let track_enable_offsets = offsets(track_enable);
        let sgr_enable_offsets = offsets(sgr_enable);
        let track_disable_offsets = offsets(track_disable);
        let sgr_disable_offsets = offsets(sgr_disable);
        // Writes after the injected hang-up fail, so primary-screen restoration is outside
        // this transcript; entry must precede the first mode lease.
        let alternate_enter = offsets(b"\x1b[?1049h");
        assert_eq!(alternate_enter.len(), 1, "the physical owner enters the alternate screen once");
        assert!(alternate_enter[0] < track_enable_at);
        assert_eq!(track_enable_offsets.len(), 2);
        assert_eq!(sgr_enable_offsets.len(), 2);
        assert_eq!(track_disable_offsets.len(), 1);
        assert_eq!(sgr_disable_offsets.len(), 1);
        assert!(track_enable_at < sgr_enable_at && sgr_enable_at < ack_at);
        assert!(
            ack_at < sgr_disable_offsets[0]
                && sgr_disable_offsets[0] < track_disable_offsets[0]
                && track_disable_offsets[0] < track_enable_offsets[1]
                && track_enable_offsets[1] < sgr_enable_offsets[1]
        );
        Ok(())
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    #[expect(
        clippy::exit,
        reason = "The child exits before libtest writes into its intentionally hung-up PTY."
    )]
    #[expect(
        clippy::disallowed_methods,
        reason = "The child exits before libtest writes into its intentionally hung-up PTY."
    )]
    fn physical_mouse_mode_write_failure_child() {
        const CHILD_MARKER: &str = "SYTUI_1715_MOUSE_PTY_CHILD";

        if std::env::var_os(CHILD_MARKER).is_none() {
            return;
        }

        match run_physical_mouse_mode_write_failure_child() {
            Ok(()) => std::process::exit(0),
            Err(error) => {
                let message = format!("SYTUI_1715_MOUSE_PTY_ERROR: {error}\n");
                let _ = rustix::io::write(rustix::stdio::stderr(), message.as_bytes());
                std::process::exit(1);
            }
        }
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[expect(
        clippy::disallowed_methods,
        reason = "The PTY child observes its real stdio and bounds cross-process test waits."
    )]
    fn run_physical_mouse_mode_write_failure_child() -> Result<(), String> {
        use std::io::{Read, Write};
        use std::os::unix::net::UnixStream;
        use std::sync::mpsc::sync_channel;
        use std::time::{Duration, Instant};

        const ACK_MARKER: &[u8] = b"SYTUI_1715_MOUSE_ACK";

        let output_hook = OutputDelayHook::new();
        output_hook.armed.store(false, Ordering::Release);
        let restoration_hook = crate::terminal::RestorationHook::new();
        restoration_hook.armed.store(false, Ordering::Release);
        let session = Arc::new(NativeSession::with_event_limit_and_stalled_output(
            8,
            Arc::clone(&output_hook),
            Arc::clone(&restoration_hook),
        ));
        let route_generation = session
            .state
            .lock()
            .map_err(|_| String::from("session state lock was poisoned"))?
            .input_parser
            .route_generation()
            .to_owned();
        {
            let state = session
                .state
                .lock()
                .map_err(|_| String::from("session state lock was poisoned"))?;
            let observation = state
                .terminal_observation
                .as_ref()
                .ok_or_else(|| String::from("physical terminal observation unavailable"))?;
            if observation.headless
                || !observation.input_is_terminal
                || !observation.output_is_terminal
            {
                return Err(String::from("PTY child did not bind a physical terminal"));
            }
        }
        if session
            .native_vector_graphics_evidence_handle()
            .map_err(|error| error.message().to_owned())?
            .is_some()
        {
            return Err(String::from("PTY child unexpectedly had graphics evidence"));
        }

        session
            .set_mouse_mode_lease_handle(true)
            .map_err(|error| error.message().to_owned())?
            .wait_handle()
            .map_err(|error| error.message().to_owned())?;
        let mut stdout_lock = std::io::stdout().lock();
        stdout_lock.write_all(ACK_MARKER).map_err(|error| error.to_string())?;
        stdout_lock.flush().map_err(|error| error.to_string())?;
        drop(stdout_lock);

        if session.feed_input_handle(b"x").map_err(|error| error.message().to_owned())? != 1 {
            return Err(String::from("PTY input did not admit one event"));
        }
        let input_deadline = Instant::now() + Duration::from_secs(30);
        while session
            .pending_ready_input_events_handle()
            .map_err(|error| error.message().to_owned())?
            == 0
        {
            if Instant::now() >= input_deadline {
                return Err(String::from("PTY input event did not complete before the deadline"));
            }
            std::thread::yield_now();
        }
        session
            .set_mouse_mode_lease_handle(false)
            .map_err(|error| error.message().to_owned())?
            .wait_handle()
            .map_err(|error| error.message().to_owned())?;
        if session.mouse_mode_restore_status_handle()
            != NativeMouseModeRestoreStatus::ConfirmedRestored
        {
            return Err(String::from("successful physical release was not confirmed"));
        }
        output_hook.armed.store(true, Ordering::Release);
        let reacquire = session
            .set_mouse_mode_lease_handle(true)
            .map_err(|error| error.message().to_owned())?;
        output_hook.entered.wait();
        if session.mouse_mode_restore_status_handle() != NativeMouseModeRestoreStatus::Unknown {
            return Err(String::from("mouse acquire kept a stale confirmed status"));
        }
        output_hook.release.wait();
        reacquire.wait_handle().map_err(|error| error.message().to_owned())?;

        let sgr_disable_writes_before = output_hook
            .transcript()
            .iter()
            .filter(|bytes| bytes.as_slice() == b"\x1b[?1006l")
            .count();
        output_hook.armed.store(true, Ordering::Release);
        let completion = session
            .set_mouse_mode_lease_handle(false)
            .map_err(|error| error.message().to_owned())?;
        output_hook.entered.wait();
        let ready_message = b"SYTUI_1715_MOUSE_PTY_READY\n";
        rustix::io::write(rustix::stdio::stderr(), ready_message)
            .map_err(|error| format!("signal PTY parent drain: {error}"))?;
        let control_path = std::env::var_os("SYTUI_1715_MOUSE_CONTROL_SOCKET")
            .ok_or_else(|| String::from("PTY parent control socket path was not supplied"))?;
        let mut control_stream = UnixStream::connect(control_path)
            .map_err(|error| format!("connect PTY parent control socket: {error}"))?;
        let mut parent_signal = [0; 1];
        control_stream
            .read_exact(&mut parent_signal)
            .map_err(|error| format!("wait for PTY parent signal: {error}"))?;

        let route_session = Arc::clone(&session);
        let (started, started_rx) = sync_channel(1);
        let route_update = std::thread::spawn(move || {
            let _ = started.send(());
            route_session.bind_host_route_witness_handle(Some(NativeHostRouteWitness {
                route: String::from("ssh"),
                route_generation: String::from("pty-host-2"),
                epoch: String::from("2"),
            }))
        });
        started_rx
            .recv_timeout(Duration::from_secs(5))
            .map_err(|_| String::from("route update did not start"))?;
        if !matches!(session.wake_dispatch.try_lock(), Err(std::sync::TryLockError::WouldBlock)) {
            return Err(String::from("mouse write did not hold dispatch through output"));
        }
        {
            let state = session
                .state
                .lock()
                .map_err(|_| String::from("session state lock was poisoned"))?;
            if !output_hook.transcript().iter().any(|bytes| bytes == b"\x1b[?1006l") {
                return Err(String::from("release command did not reach the physical writer"));
            }
            if state.input_parser.route_generation() != route_generation {
                return Err(String::from("route advanced while mouse write held dispatch"));
            }
        }

        output_hook.release.wait();
        let write_error = match completion.wait_handle() {
            Ok(()) => return Err(String::from("mouse command acknowledged a failed PTY write")),
            Err(error) => error,
        };
        let status_after_release = session.mouse_mode_restore_status_handle();
        if status_after_release != NativeMouseModeRestoreStatus::Unknown {
            return Err(format!(
                "failed physical release was reported as {status_after_release:?}"
            ));
        }
        let sgr_disable_writes_after = output_hook
            .transcript()
            .iter()
            .filter(|bytes| bytes.as_slice() == b"\x1b[?1006l")
            .count();
        if sgr_disable_writes_after.saturating_sub(sgr_disable_writes_before) != 2 {
            return Err(format!(
                "expected one failed mouse release and one bounded retry, observed {} writes",
                sgr_disable_writes_after.saturating_sub(sgr_disable_writes_before)
            ));
        }
        let transcript_after_release = output_hook.transcript();
        let route_error = route_update
            .join()
            .map_err(|_| String::from("route update thread panicked"))?
            .err()
            .ok_or_else(|| String::from("route update succeeded after terminal write failure"))?;
        if route_error.message() != write_error.message() {
            return Err(format!(
                "route error {:?} did not preserve worker failure {:?}",
                route_error.message(),
                write_error.message()
            ));
        }
        let unavailable_input = session
            .drain_input_events_with_provenance_handle(1)
            .map_err(|error| error.message().to_owned())?;
        if unavailable_input.events.len() != 1
            || unavailable_input.events[0].terminal_outcome.as_deref() != Some("unavailable")
        {
            return Err(String::from("terminal write failure did not settle completed input"));
        }
        {
            let state = session
                .state
                .lock()
                .map_err(|_| String::from("session state lock was poisoned"))?;
            if state.worker_failure.as_ref().map(crate::BindingError::message)
                != Some(write_error.message())
                || state.pending_work_bytes != 0
                || state.in_flight != 0
                || !state.work.is_empty()
                || state.input_parser.route_generation() != route_generation
            {
                return Err(String::from("terminal failure state was not published atomically"));
            }
        }

        let close_started = Instant::now();
        if session.dispose_handle().is_ok() {
            return Err(String::from("dispose silently succeeded with hung-up PTY output"));
        }
        if session.mouse_mode_restore_status_handle() != NativeMouseModeRestoreStatus::Unknown {
            return Err(String::from("dispose changed unknown mouse-mode state to confirmed"));
        }
        let transcript_after_dispose = output_hook.transcript();
        let sgr_disable_writes_after_dispose = transcript_after_dispose
            .iter()
            .filter(|bytes| bytes.as_slice() == b"\x1b[?1006l")
            .count();
        if sgr_disable_writes_after_dispose != sgr_disable_writes_after {
            let added_writes =
                transcript_after_dispose.get(transcript_after_release.len()..).unwrap_or_default();
            return Err(format!(
                "dispose retried the failed physical mouse release: {added_writes:?}"
            ));
        }
        if close_started.elapsed() > Duration::from_secs(3) {
            return Err(String::from("dispose exceeded the bounded PTY close deadline"));
        }
        Ok(())
    }

    /// A terminal that withholds cursor authority needs the CSI 6n / CUP
    /// challenge to settle before its first commit. The host reads terminal
    /// input before that frame, so a late reply admits the commit and the
    /// graphics probes proceed; an unanswered challenge expires and the commit
    /// fails closed.
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn late_cursor_reply_admits_the_first_commit_and_silence_expires()
    -> Result<(), Box<dyn std::error::Error>> {
        for late in [true, false] {
            let output = run_cursor_challenge_child(late)?;
            let challenge = find_bytes(&output.master, b"\x1b[6n").ok_or_else(|| {
                format!(
                    "no challenge: {:?} / {}",
                    String::from_utf8_lossy(&output.master),
                    output.stderr
                )
            })?;
            assert!(
                find_bytes(&output.master[challenge..], b"\x1b[14t").is_some(),
                "graphics probing must proceed after the challenge settles (late={late}): {:?}",
                String::from_utf8_lossy(&output.master)
            );
            assert!(
                output.stderr.contains(if late { "CURSOR_COMMIT:ok" } else { "CURSOR_COMMIT:err" }),
                "late={late}: {}",
                output.stderr
            );
        }
        Ok(())
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    struct CursorChallengeRun {
        master: Vec<u8>,
        stderr: String,
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
        haystack.windows(needle.len()).position(|window| window == needle)
    }

    /// The 1-based position the last `CSI row;col H` before `end` addressed.
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    fn last_cup_before(bytes: &[u8], end: usize) -> (u32, u32) {
        let text = String::from_utf8_lossy(&bytes[..end]);
        let mut position = (1, 1);
        for (start, _) in text.match_indices("\x1b[") {
            let rest = &text[start + 2..];
            let Some(stop) =
                rest.find(|character: char| !character.is_ascii_digit() && character != ';')
            else {
                continue;
            };
            if rest.as_bytes()[stop] != b'H' {
                continue;
            }
            let mut parts = rest[..stop].split(';');
            let row = parts.next().and_then(|value| value.parse().ok()).unwrap_or(1);
            let column = parts.next().and_then(|value| value.parse().ok()).unwrap_or(1);
            position = (row, column);
        }
        position
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[expect(
        clippy::disallowed_methods,
        reason = "The PTY subprocess test needs bounded wall-clock deadlines for real OS IO."
    )]
    fn run_cursor_challenge_child(
        late: bool,
    ) -> Result<CursorChallengeRun, Box<dyn std::error::Error>> {
        use rustix::fs::{Mode, OFlags, open};
        use rustix::pty::{OpenptFlags, grantpt, openpt, ptsname, unlockpt};
        use rustix::termios::{Winsize, tcsetwinsize};
        use std::io::{Read, Write};
        use std::process::{Command, Stdio};

        const CHILD_TEST: &str = "session::viewport_tests::cursor_challenge_child";

        let master = openpt(OpenptFlags::RDWR | OpenptFlags::NOCTTY)?;
        rustix::io::fcntl_setfd(&master, rustix::io::FdFlags::CLOEXEC)?;
        grantpt(&master)?;
        unlockpt(&master)?;
        let slave_name = ptsname(&master, Vec::new())?;
        let slave =
            std::fs::File::from(open(&slave_name, OFlags::RDWR | OFlags::NOCTTY, Mode::empty())?);
        tcsetwinsize(&slave, Winsize { ws_row: 24, ws_col: 80, ws_xpixel: 0, ws_ypixel: 0 })?;
        let child_stdout = slave.try_clone()?;
        let mut master_file = std::fs::File::from(master);
        let mut reply_master = master_file.try_clone()?;

        let mut child = Command::new(std::env::current_exe()?)
            .args(["--exact", CHILD_TEST, "--quiet"])
            .env("SYTUI_CURSOR_CHILD", "1")
            .env("TERM", "xterm-256color")
            .env_remove("TMUX")
            .env_remove("ZELLIJ")
            .env_remove("STY")
            .env_remove("SSH_CONNECTION")
            .env_remove("SSH_CLIENT")
            .env_remove("SSH_TTY")
            .env_remove("MOSH_CONNECTION")
            .env_remove("NO_COLOR")
            .stdin(Stdio::from(slave))
            .stdout(Stdio::from(child_stdout))
            .stderr(Stdio::piped())
            .spawn()?;
        let mut child_stderr = child.stderr.take().ok_or("PTY child stderr was not captured")?;
        let stderr_reader = std::thread::spawn(move || {
            let mut text = String::new();
            let _ = child_stderr.read_to_string(&mut text);
            text
        });
        // The emulated terminal answers the challenge with the position it
        // tracked, after a delay, or never.
        let responder = std::thread::spawn(move || {
            let mut seen = Vec::new();
            let mut answered = false;
            let mut chunk = [0_u8; 4096];
            loop {
                match master_file.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(count) => seen.extend_from_slice(&chunk[..count]),
                }
                let query = if answered { None } else { find_bytes(&seen, b"\x1b[6n") };
                if let Some(query) = query {
                    answered = true;
                    if late {
                        let (row, column) = last_cup_before(&seen, query);
                        std::thread::sleep(std::time::Duration::from_millis(400));
                        let _ = reply_master.write_all(format!("\x1b[{row};{column}R").as_bytes());
                    }
                }
            }
            seen
        });
        let mut stderr_text = String::new();
        let (sender, receiver) = std::sync::mpsc::sync_channel(1);
        let status = wait_for_pty_child(&mut child, &receiver, &mut stderr_text)?;
        drop(sender);
        let stderr = stderr_reader.join().map_err(|_| "PTY stderr reader panicked")?;
        let master = responder.join().map_err(|_| "PTY responder panicked")?;
        assert!(status.success(), "PTY child {status:?} failed: {stderr}");
        Ok(CursorChallengeRun { master, stderr })
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    #[expect(
        clippy::exit,
        reason = "The child exits before libtest observes its intentionally exiting PTY."
    )]
    #[expect(
        clippy::disallowed_methods,
        reason = "The child exits before libtest observes its intentionally exiting PTY."
    )]
    fn cursor_challenge_child() {
        if std::env::var_os("SYTUI_CURSOR_CHILD").is_none() {
            return;
        }
        let code = match run_cursor_challenge_child_body() {
            Ok(()) => 0,
            Err(error) => {
                let message = format!("CURSOR_CHILD_ERROR: {error}\n");
                let _ = rustix::io::write(rustix::stdio::stderr(), message.as_bytes());
                1
            }
        };
        std::process::exit(code);
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[expect(
        clippy::disallowed_methods,
        reason = "The PTY child polls its nonblocking terminal and gives the probe chain real time."
    )]
    fn run_cursor_challenge_child_body() -> Result<(), String> {
        use rustix::termios::{OptionalActions, tcgetattr, tcsetattr};
        use std::io::Read;

        // The host puts the terminal in raw mode; a cooked line discipline
        // would hold the cursor report back for a newline.
        let mut raw = tcgetattr(rustix::stdio::stdin()).map_err(|error| error.to_string())?;
        raw.make_raw();
        tcsetattr(rustix::stdio::stdin(), OptionalActions::Now, &raw)
            .map_err(|error| error.to_string())?;
        let session = Arc::new(NativeSession::with_event_limit_and_physical_terminal(8));
        // The host reads terminal input before the first frame; the reader
        // stands in for it.
        let input = Arc::clone(&session);
        std::thread::spawn(move || {
            let mut chunk = [0_u8; 256];
            let mut stdin = std::io::stdin();
            loop {
                match stdin.read(&mut chunk) {
                    Ok(0) => break,
                    Ok(count) => {
                        if input.feed_input_handle(&chunk[..count]).is_err() {
                            break;
                        }
                    }
                    // The terminal owner makes the shared descriptor nonblocking.
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        std::thread::sleep(std::time::Duration::from_millis(5));
                    }
                    Err(_) => break,
                }
            }
        });
        // No cursor authority: only the challenge can admit positioned output.
        session
            .commit_with_context_handle(&root_batch(1), context(1))
            .map_err(|error| error.message().to_owned())?;
        if !crate::test_wait::wait_until(|| {
            session.pending_ready_events_handle().is_ok_and(|pending| pending > 0)
        }) {
            return Err(String::from("the first commit never settled"));
        }
        // Let the probe chain that follows the settled challenge reach the terminal.
        std::thread::sleep(std::time::Duration::from_millis(500));
        let outcome = match session.drain_events_handle(1) {
            Ok(_) => String::from("ok"),
            Err(error) => format!("err {}", error.message()),
        };
        let message = format!("CURSOR_COMMIT:{outcome}\n");
        let _ = rustix::io::write(rustix::stdio::stderr(), message.as_bytes());
        Ok(())
    }

    /// D-42: behind tmux with the Kitty opt-in the route sends no probe, wraps every
    /// Kitty command in tmux passthrough and shows images through Unicode placeholders.
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn tmux_opt_in_emits_wrapped_placeholder_graphics_without_probes()
    -> Result<(), Box<dyn std::error::Error>> {
        let output = run_tmux_opt_in_child()?;
        let master = &output.master;
        assert!(output.stderr.contains("TMUX_COMMIT:ok"), "{}", output.stderr);
        assert!(
            find_bytes(master, b"\x1bPtmux;").is_some(),
            "no passthrough envelope: {:?}",
            String::from_utf8_lossy(master)
        );
        let first_cell =
            find_bytes(master, "\u{10EEEE}".as_bytes()).ok_or("no placeholder cells")?;
        // The placeholder replaces a cell of the scene, so it repeats that cell's colour.
        let before = &master[first_cell.saturating_sub(24)..first_cell];
        assert!(
            find_bytes(before, b"\x1b[48;").is_some(),
            "placeholder written without the scene background: {:?}",
            String::from_utf8_lossy(before)
        );
        assert!(find_bytes(master, b"U=1").is_some(), "no virtual placement");
        for probe in [&b"\x1b[6n"[..], b"\x1b[14t", b"\x1b[16t", b"a=q"] {
            assert!(find_bytes(master, probe).is_none(), "probe sent: {probe:?}");
        }
        let mut from = 0;
        while let Some(offset) = find_bytes(&master[from..], b"\x1b_G") {
            let at = from + offset;
            assert!(at > 0 && master[at - 1] == 0x1b, "unwrapped Kitty command at {at}");
            from = at + 1;
        }
        Ok(())
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    fn run_tmux_opt_in_child() -> Result<CursorChallengeRun, Box<dyn std::error::Error>> {
        use rustix::fs::{Mode, OFlags, open};
        use rustix::pty::{OpenptFlags, grantpt, openpt, ptsname, unlockpt};
        use rustix::termios::{Winsize, tcsetwinsize};
        use std::io::Read;
        use std::process::{Command, Stdio};

        const CHILD_TEST: &str = "session::viewport_tests::tmux_opt_in_child";

        let master = openpt(OpenptFlags::RDWR | OpenptFlags::NOCTTY)?;
        rustix::io::fcntl_setfd(&master, rustix::io::FdFlags::CLOEXEC)?;
        grantpt(&master)?;
        unlockpt(&master)?;
        let slave_name = ptsname(&master, Vec::new())?;
        let slave =
            std::fs::File::from(open(&slave_name, OFlags::RDWR | OFlags::NOCTTY, Mode::empty())?);
        tcsetwinsize(&slave, Winsize { ws_row: 24, ws_col: 80, ws_xpixel: 640, ws_ypixel: 384 })?;
        let child_stdout = slave.try_clone()?;
        let master_file = std::fs::File::from(master);

        let mut child = Command::new(std::env::current_exe()?)
            .args(["--exact", CHILD_TEST, "--quiet"])
            .env("SYTUI_TMUX_CHILD", "1")
            .env("TERM", "xterm-256color")
            .env("TMUX", "/tmp/tmux-test/default,1,0")
            .env("SYTUI_GRAPHICS", "kitty")
            .env_remove("SYTUI_RENDERER")
            .env_remove("ZELLIJ")
            .env_remove("STY")
            .env_remove("SSH_CONNECTION")
            .env_remove("SSH_CLIENT")
            .env_remove("SSH_TTY")
            .env_remove("MOSH_CONNECTION")
            .env_remove("NO_COLOR")
            .stdin(Stdio::from(slave))
            .stdout(Stdio::from(child_stdout))
            .stderr(Stdio::piped())
            .spawn()?;
        let mut child_stderr = child.stderr.take().ok_or("PTY child stderr was not captured")?;
        let stderr_reader = std::thread::spawn(move || {
            let mut text = String::new();
            let _ = child_stderr.read_to_string(&mut text);
            text
        });
        let (sender, receiver) = std::sync::mpsc::sync_channel(1);
        let drain = std::thread::spawn(move || drain_pty_until_stopped(master_file, receiver));
        let mut stderr_text = String::new();
        let (_unused, status_receiver) = std::sync::mpsc::sync_channel(1);
        let status = wait_for_pty_child(&mut child, &status_receiver, &mut stderr_text)?;
        let _ = sender.send(());
        let stderr = stderr_reader.join().map_err(|_| "PTY stderr reader panicked")?;
        let master = drain.join().map_err(|_| "PTY drain panicked")??;
        assert!(status.success(), "PTY child {status:?} failed: {stderr}");
        Ok(CursorChallengeRun { master, stderr })
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    #[expect(
        clippy::exit,
        reason = "The child exits before libtest observes its intentionally exiting PTY."
    )]
    #[expect(
        clippy::disallowed_methods,
        reason = "The child exits before libtest observes its intentionally exiting PTY."
    )]
    fn tmux_opt_in_child() {
        if std::env::var_os("SYTUI_TMUX_CHILD").is_none() {
            return;
        }
        let code = match run_tmux_opt_in_child_body() {
            Ok(()) => 0,
            Err(error) => {
                let message = format!("TMUX_CHILD_ERROR: {error}\n");
                let _ = rustix::io::write(rustix::stdio::stderr(), message.as_bytes());
                1
            }
        };
        std::process::exit(code);
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[expect(
        clippy::disallowed_methods,
        reason = "The PTY child gives the native worker real time to write its frame."
    )]
    fn run_tmux_opt_in_child_body() -> Result<(), String> {
        use rustix::termios::{OptionalActions, tcgetattr, tcsetattr};

        let mut raw = tcgetattr(rustix::stdio::stdin()).map_err(|error| error.to_string())?;
        raw.make_raw();
        tcsetattr(rustix::stdio::stdin(), OptionalActions::Now, &raw)
            .map_err(|error| error.to_string())?;
        let session = NativeSession::with_event_limit_and_physical_terminal(8);
        // A shadowed, translucent box has no cell form: it lowers to a Kitty image.
        let shadow = sytui_protocol::StyleShadowValue::new(
            0,
            0,
            1,
            0,
            sytui_protocol::StylePaintColor::Ansi16(0),
        )
        .map_err(|error| error.to_string())?;
        let style =
            |name: &str, value| Mutation::SetStyle { handle: handle(1), name: text(name), value };
        let batch = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: handle(1) },
                style("width", PropertyValue::Integer(10)),
                style("height", PropertyValue::Integer(2)),
                style("background", PropertyValue::Text(text("blue"))),
                style("shadow", PropertyValue::Shadow(Some(shadow))),
                style("opacity", PropertyValue::Integer(128)),
                Mutation::Commit {
                    transaction: TransactionId::new(1).map_err(|error| error.to_string())?,
                },
            ],
        )
        .map_err(|error| error.to_string())?
        .encode()
        .map_err(|error| error.to_string())?;
        session
            .commit_with_context_handle(
                &batch,
                NativeCommitContext { columns: 80, rows: 24, ..context(1) },
            )
            .map_err(|error| error.message().to_owned())?;
        if !crate::test_wait::wait_until(|| {
            session.pending_ready_events_handle().is_ok_and(|pending| pending > 0)
        }) {
            return Err(String::from("the first commit never settled"));
        }
        std::thread::sleep(std::time::Duration::from_millis(300));
        let outcome = match session.drain_events_handle(1) {
            Ok(_) => String::from("ok"),
            Err(error) => format!("err {}", error.message()),
        };
        let message = format!("TMUX_COMMIT:{outcome}\n");
        let _ = rustix::io::write(rustix::stdio::stderr(), message.as_bytes());
        Ok(())
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    fn drain_pty_until_stopped(
        mut master: std::fs::File,
        stop: std::sync::mpsc::Receiver<()>,
    ) -> Result<Vec<u8>, std::io::Error> {
        use std::io::Read;
        use std::time::Duration;

        let mut output = Vec::new();
        let mut chunk = [0; 16 * 1024];
        let mut stopping = false;
        loop {
            if !stopping {
                stopping = match stop.try_recv() {
                    Ok(()) | Err(std::sync::mpsc::TryRecvError::Disconnected) => true,
                    Err(std::sync::mpsc::TryRecvError::Empty) => false,
                };
            }
            match master.read(&mut chunk) {
                Ok(0) => break,
                Ok(count) => {
                    output.extend_from_slice(&chunk[..count]);
                    if output.len() > 16 * 1024 * 1024 {
                        return Err(std::io::Error::other("PTY output exceeded the test bound"));
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    if stopping {
                        break;
                    }
                    match stop.recv_timeout(Duration::from_millis(10)) {
                        Ok(()) | Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                            stopping = true;
                        }
                        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
                    }
                }
                Err(error) if error.raw_os_error() == Some(5) => break,
                Err(error) => return Err(error),
            }
        }
        Ok(output)
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    struct TestSocketPath(std::path::PathBuf);

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    impl Drop for TestSocketPath {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[expect(
        clippy::disallowed_methods,
        reason = "The test uses its process ID to isolate a local Unix-domain control socket."
    )]
    fn bind_test_control_socket()
    -> Result<(std::os::unix::net::UnixListener, std::path::PathBuf), std::io::Error> {
        use std::os::unix::net::UnixListener;
        use std::sync::atomic::{AtomicU64, Ordering};

        static NEXT_SOCKET: AtomicU64 = AtomicU64::new(1);
        for _ in 0..16 {
            let serial = NEXT_SOCKET.fetch_add(1, Ordering::Relaxed);
            let path = std::path::PathBuf::from(format!(
                "/tmp/sytui-native-mouse-{}-{serial}.sock",
                std::process::id()
            ));
            match UnixListener::bind(&path) {
                Ok(listener) => {
                    listener.set_nonblocking(true)?;
                    return Ok((listener, path));
                }
                Err(error) if error.kind() == std::io::ErrorKind::AddrInUse => {}
                Err(error) => return Err(error),
            }
        }
        Err(std::io::Error::new(
            std::io::ErrorKind::AddrInUse,
            "could not allocate a unique test control socket",
        ))
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[expect(
        clippy::disallowed_methods,
        reason = "The bounded socket handshake uses a real deadline for child liveness."
    )]
    fn accept_test_control_socket(
        listener: &std::os::unix::net::UnixListener,
    ) -> Result<std::os::unix::net::UnixStream, std::io::Error> {
        use std::time::{Duration, Instant};

        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            match listener.accept() {
                Ok((stream, _)) => return Ok(stream),
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    if Instant::now() >= deadline {
                        return Err(std::io::Error::new(
                            std::io::ErrorKind::TimedOut,
                            "PTY child did not connect to parent control socket",
                        ));
                    }
                    std::thread::yield_now();
                }
                Err(error) => return Err(error),
            }
        }
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    fn read_available_pty_output(master: &mut std::fs::File) -> Result<Vec<u8>, std::io::Error> {
        use std::io::Read;

        let mut output = Vec::new();
        let mut chunk = [0; 16 * 1024];
        loop {
            match master.read(&mut chunk) {
                Ok(0) => break,
                Ok(count) => {
                    output.extend_from_slice(&chunk[..count]);
                    if output.len() > 16 * 1024 * 1024 {
                        return Err(std::io::Error::other("PTY output exceeded the test bound"));
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => break,
                Err(error) if error.raw_os_error() == Some(5) => break,
                Err(error) => return Err(error),
            }
        }
        Ok(output)
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[expect(
        clippy::disallowed_methods,
        reason = "The parent test kills a hung child after a bounded timeout."
    )]
    fn wait_for_pty_child(
        child: &mut std::process::Child,
        stderr: &std::sync::mpsc::Receiver<String>,
        stderr_text: &mut String,
    ) -> Result<std::process::ExitStatus, std::io::Error> {
        use std::time::{Duration, Instant};

        let started = Instant::now();
        loop {
            if let Some(status) = child.try_wait()? {
                return Ok(status);
            }
            if started.elapsed() >= Duration::from_secs(10) {
                for line in stderr.try_iter() {
                    stderr_text.push_str(&line);
                }
                let _ = child.kill();
                let _ = child.wait();
                return Err(std::io::Error::new(
                    std::io::ErrorKind::TimedOut,
                    format!("PTY child did not close with bounded physical output: {stderr_text}"),
                ));
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn output_desynchronization_cancels_queued_mouse_mode_command() {
        let render = RenderDelayHook::new();
        let failure = Arc::new(OutputFailureHook { armed: AtomicBool::new(true) });
        let session = NativeSession::with_event_limit_and_render_and_output_failure_hooks(
            4,
            Arc::clone(&render),
            failure,
        );
        session.commit_with_context_handle(&root_batch(1), context(1)).expect("commit accepted");
        render.entered.wait();

        let generation = mark_test_terminal_physical(&session);
        let completion = session
            .submit_mouse_mode_lease_command_handle(NativeMouseModeLeaseCommand::Release(
                generation,
            ))
            .expect("mouse release queued");
        render.release.wait();

        let error = completion.wait_handle().expect_err("output failure cancels the command");
        assert_eq!(
            error.message(),
            "native terminal output is desynchronized; submit a full-frame recovery commit",
        );
        let state = session.state.lock().expect("session state");
        assert!(state.work.is_empty());
        assert_eq!(state.pending_work_bytes, 0);
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn queued_mouse_mode_command_gets_worker_failure_when_prior_work_panics() {
        let (session, hook) = session_with_worker_panic(
            WorkerOperationKind::Commit,
            WorkerPanicPoint::BeforePublication,
        );
        session.commit_with_context_handle(&root_batch(1), context(1)).expect("commit accepted");
        hook.entered.wait();

        let generation = mark_test_terminal_physical(&session);
        let completion = session
            .submit_mouse_mode_lease_command_handle(NativeMouseModeLeaseCommand::Release(
                generation,
            ))
            .expect("mouse release queued behind commit");
        hook.release.wait();

        let error = completion.wait_handle().expect_err("worker panic cancels queued command");
        assert_eq!(error.message(), "native session worker panicked");
        let state = session.state.lock().expect("session state");
        assert!(state.work.is_empty());
        assert_eq!(state.pending_work_bytes, 0);
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn in_flight_mouse_mode_panic_releases_queue_accounting_and_fails_ack() {
        let (session, hook) = session_with_worker_panic(
            WorkerOperationKind::MouseModeLease,
            WorkerPanicPoint::BeforePublication,
        );
        let generation = mark_test_terminal_physical(&session);
        let completion = session
            .submit_mouse_mode_lease_command_handle(NativeMouseModeLeaseCommand::Release(
                generation,
            ))
            .expect("mouse release queued");
        hook.entered.wait();
        hook.release.wait();

        let error = completion.wait_handle().expect_err("worker panic prevents success ack");
        assert_eq!(error.message(), "native session worker panicked");
        let state = session.state.lock().expect("session state");
        assert_eq!(state.pending_work_bytes, 0);
        assert_eq!(state.in_flight, 0);
        assert!(state.in_flight_work.is_none());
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
        hook.release.wait();

        assert!(
            crate::test_wait::wait_until(|| session
                .pending_ready_events_handle()
                .expect("failure query")
                > 0),
            "native worker did not publish the output failure"
        );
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

        assert_eq!(session.state.lock().expect("session state").work.len(), 2);
        hook.release.wait();

        let recovery_settled = crate::test_wait::wait_until(|| {
            session.pending_ready_input_events_handle().expect("input query") >= 2
                && session.pending_ready_events_handle().expect("recovery query") > 0
        });
        assert!(recovery_settled, "recovery completions did not settle");
        assert_eq!(session.drain_events_handle(1).expect("recovery completion").len(), 1);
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
                style(
                    content,
                    "shadow",
                    PropertyValue::Shadow(Some(
                        sytui_protocol::StyleShadowValue::new(
                            0,
                            0,
                            1,
                            0,
                            sytui_protocol::StylePaintColor::Ansi16(0),
                        )
                        .expect("shadow"),
                    )),
                ),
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
                style(
                    modal,
                    "shadow",
                    PropertyValue::Shadow(Some(
                        sytui_protocol::StyleShadowValue::new(
                            0,
                            0,
                            1,
                            0,
                            sytui_protocol::StylePaintColor::Ansi16(0),
                        )
                        .expect("shadow"),
                    )),
                ),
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
                    kind: String::from("rectangle"),
                    id: String::from("90"),
                    owner: String::from("5"),
                    x: 0,
                    y: 0,
                    width: Some(INITIAL_COLUMNS),
                    height: Some(INITIAL_ROWS),
                    z_index: 2,
                    clip_to_owner: Some(false),
                    retained_root: None,
                    backdrop: Some(true),
                },
                NativeOverlay {
                    kind: String::from("rectangle"),
                    id: String::from("91"),
                    owner: String::from("6"),
                    x: modal_x,
                    y: 3,
                    width: Some(6),
                    height: Some(2),
                    z_index: 2,
                    clip_to_owner: Some(true),
                    retained_root: None,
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
            reveal_focus: None,
            dark: None,
            hover_capable: None,
            selection: None,
            delta: None,
        }
    }

    fn wait_for_ready_commit(session: &NativeSession) -> Vec<crate::NativeEvent> {
        assert!(
            crate::test_wait::wait_until(|| session
                .pending_ready_events_handle()
                .expect("ready event query")
                > 0),
            "native worker did not publish commit completion"
        );
        session.drain_events_handle(1).expect("ready event drain")
    }

    fn wait_for_commit_failure(session: &NativeSession) -> BindingError {
        assert!(
            crate::test_wait::wait_until(|| session
                .pending_ready_events_handle()
                .expect("ready event query")
                > 0),
            "native worker did not publish commit failure"
        );
        session.drain_events_handle(1).expect_err("failed commit must publish an error")
    }

    fn wait_for_ready_input(session: &NativeSession) {
        assert!(
            crate::test_wait::wait_until(|| {
                session.pending_ready_input_events_handle().expect("ready input query") > 0
            }),
            "native worker did not publish resize completion"
        );
        let _ = session
            .drain_input_events_with_provenance_handle(u32::MAX)
            .expect("resize input drain");
    }

    fn pointer_target(session: &NativeSession, column: u32, row: u32) -> String {
        let input = format!("\x1b[<0;{};{}M", column.saturating_add(1), row.saturating_add(1));
        assert_eq!(session.feed_input_handle(input.as_bytes()).expect("pointer admission"), 1);
        assert!(
            crate::test_wait::wait_until(|| {
                session.pending_ready_input_events_handle().expect("pointer ready query") > 0
            }),
            "native worker did not publish pointer completion"
        );
        let drain = session.drain_input_events_with_provenance_handle(1).expect("pointer drain");
        let event = drain.events.first().expect("pointer event");
        event.target.as_ref().map_or_else(
            || panic!("pointer target missing: {event:?}"),
            |target| target.node.clone(),
        )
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
                    .and_then(|payload| payload.compress())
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
        let mut frames = expected_transfer_chunks(plan, &[1]);
        frames
            .push(b"\x1b[1;1H\x1b_Ga=p,i=1,p=1,x=0,y=0,w=80,h=80,c=10,r=5,C=1,z=-1\x1b\\".to_vec());
        frames
    }

    fn expected_replacement_graphics(plan: &GraphicsFramePlan) -> Vec<Vec<u8>> {
        let mut frames =
            vec![b"\x1b_Ga=d,i=1,p=1,d=i\x1b\\".to_vec(), b"\x1b_Ga=d,i=1,d=I\x1b\\".to_vec()];
        frames.extend(expected_transfer_chunks(plan, &[2]));
        frames
            .push(b"\x1b[1;1H\x1b_Ga=p,i=2,p=2,x=0,y=0,w=80,h=80,c=10,r=5,C=1,z=-1\x1b\\".to_vec());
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

    /// Input admitted under a committed context must release exactly the bytes
    /// it was charged, or the queue never drains and later commits back-pressure forever.
    #[test]
    fn drained_pointer_input_releases_every_admitted_pending_work_byte() {
        let session = NativeSession::with_event_limit_and_trusted_graphics(32);
        session.resize_handle(INITIAL_COLUMNS, INITIAL_ROWS).expect("initial resize");
        wait_for_ready_input(&session);
        session
            .commit_with_context_handle(
                &initial_scene(1),
                context(1, 8, (INITIAL_COLUMNS, INITIAL_ROWS), (false, 2), false, None),
            )
            .expect("initial commit admission");
        let _ = wait_for_ready_commit(&session);
        for _ in 0..4 {
            pointer_target(&session, 3, 4);
        }
        assert!(
            crate::test_wait::wait_until(|| {
                let state = session.state.lock().expect("session state");
                state.work.is_empty() && state.in_flight == 0
            }),
            "native worker did not go idle"
        );
        let state = session.state.lock().expect("session state");
        assert!(state.completed_input.is_empty());
        assert_eq!(state.pending_work_bytes, 0, "an idle queue holds no admitted bytes");
    }

    /// `advance_input`, `signal` and `eof` admit through `admit_parser_operation`, which
    /// charges its own pending-work bytes; each must drain back to zero as well.
    #[test]
    fn drained_parser_operations_release_every_admitted_pending_work_byte() {
        let session = NativeSession::with_event_limit_and_trusted_graphics(32);
        session.resize_handle(INITIAL_COLUMNS, INITIAL_ROWS).expect("initial resize");
        wait_for_ready_input(&session);
        session
            .commit_with_context_handle(
                &initial_scene(1),
                context(1, 8, (INITIAL_COLUMNS, INITIAL_ROWS), (false, 2), false, None),
            )
            .expect("initial commit admission");
        let _ = wait_for_ready_commit(&session);
        let assert_drained = |session: &NativeSession, operation: &str| {
            assert!(
                crate::test_wait::wait_until(|| {
                    session.pending_ready_input_events_handle().expect("ready input query") > 0
                }),
                "{operation} did not publish a completion"
            );
            let _ =
                session.drain_input_events_with_provenance_handle(u32::MAX).expect("input drain");
            assert!(
                crate::test_wait::wait_until(|| {
                    let state = session.state.lock().expect("session state");
                    state.work.is_empty() && state.in_flight == 0
                }),
                "{operation}: native worker did not go idle"
            );
            let state = session.state.lock().expect("session state");
            assert_eq!(state.pending_work_bytes, 0, "{operation} left admitted bytes behind");
        };

        assert_eq!(session.feed_input_handle(b"\x1b").expect("pending escape"), 0);
        let generation = session.pending_input_deadline_handle().expect("deadline").generation;
        let ack = session.advance_input_handle(&generation.to_string()).expect("advance admission");
        assert!(ack.count > 0, "the elapsed escape deadline must admit an input");
        assert_drained(&session, "advance_input");

        let ack = session.signal_handle("interrupt").expect("signal admission");
        assert!(ack.count > 0);
        assert_drained(&session, "signal");

        let ack = session.eof_handle().expect("eof admission");
        assert!(ack.count > 0);
        assert_drained(&session, "eof");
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
        assert_eq!(initial_resource_ids.len(), 1);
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
        // Resources are content-addressed: scrolled content is a new resource.
        let movement_resource_ids = graphics_resource_ids(&session);
        assert_eq!(movement_resource_ids.len(), initial_resource_ids.len());

        session
            .commit_with_context_handle(
                &update_scene(3, 2, true),
                context(3, 8, (INITIAL_COLUMNS, INITIAL_ROWS), (false, 3), false, None),
            )
            .expect("cached idle admission");
        let idle_event = wait_for_ready_commit(&session);
        assert!(idle_event[0].applied.is_some());
        assert!(session.drain_output_handle(u32::MAX).expect("idle output").is_empty());
        assert_eq!(graphics_resource_ids(&session), movement_resource_ids);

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
        // The panel and the modal are separate translucent groups. The edge of the modal's
        // shadow only grazes the panel's text, so the two are not merged into one screen surface.
        assert_eq!(dismissed_plan.resources().len(), 2);
        assert_eq!(dismissed_plan.damage(), &[sytui_engine::PaintRect::new(0, 0, 80, 80)]);
        let deletes =
            [b"\x1b_Ga=d,i=2,p=2,d=i\x1b\\".to_vec(), b"\x1b_Ga=d,i=2,d=I\x1b\\".to_vec()];
        let placements = [
            b"\x1b[1;1H\x1b_Ga=p,i=3,p=3,x=0,y=0,w=80,h=48,c=10,r=3,C=1,z=-2\x1b\\".to_vec(),
            b"\x1b[3;1H\x1b_Ga=p,i=4,p=4,x=0,y=0,w=80,h=48,c=10,r=3,C=1,z=-1\x1b\\".to_vec(),
        ];
        // Old image out first, both uploads next (in either order), placements last.
        let uploads = dismissed_graphics.len() - placements.len();
        assert_eq!(dismissed_graphics[..deletes.len()], deletes);
        assert_eq!(dismissed_graphics[uploads..], placements);
        let mut sent = dismissed_graphics[deletes.len()..uploads].to_vec();
        let mut expected_uploads = expected_transfer_chunks(&dismissed_plan, &[3, 4]);
        sent.sort();
        expected_uploads.sort();
        assert_eq!(sent, expected_uploads);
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
        // The root canvas paints the whole 12x6-cell viewport, so the surface is the viewport
        // size (96x96 px) rather than the root box plus the modal's shadow.
        assert_eq!(reflow_plan.damage(), &[sytui_engine::PaintRect::new(0, 0, 96, 96)]);
        let mut expected_reflow = vec![
            b"\x1b_Ga=d,i=3,p=3,d=i\x1b\\".to_vec(),
            b"\x1b_Ga=d,i=4,p=4,d=i\x1b\\".to_vec(),
            b"\x1b_Ga=d,i=3,d=I\x1b\\".to_vec(),
            b"\x1b_Ga=d,i=4,d=I\x1b\\".to_vec(),
        ];
        expected_reflow.extend(expected_transfer_chunks(&reflow_plan, &[1]));
        expected_reflow
            .push(b"\x1b[1;1H\x1b_Ga=p,i=1,p=1,x=0,y=0,w=96,h=96,c=12,r=6,C=1,z=-1\x1b\\".to_vec());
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
            vec![b"\x1b_Ga=d,i=1,p=1,d=i\x1b\\".to_vec(), b"\x1b_Ga=d,i=1,d=I\x1b\\".to_vec(),]
        );
        assert_eq!(
            forced_cells,
            b"SCROLLABLE  \n            \n            \nMODAL       \n            \n            "
        );
        assert!(forced_plan.resources().is_empty());
        assert!(forced_plan.placements().is_empty());
        // Clearing the previous viewport-sized root surface damages its full extent.
        assert_eq!(forced_plan.damage(), &[sytui_engine::PaintRect::new(0, 0, 96, 96)]);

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
        let mut state =
            SessionState { worker_completion_probe_enabled: true, ..SessionState::default() };
        let event = CompactNativeEvent::from_native(
            NativeEvent {
                kind: String::from("commit"),
                transaction: String::from("1"),
                node_count: 0,
                applied: None,
                style_diagnostics: None,
            },
            None,
        )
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
