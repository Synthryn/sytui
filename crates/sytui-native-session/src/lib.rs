//! Private Rust-owned native session core shared by host bindings.
//!
//! The Node-API crate owns JavaScript registration and argument conversion;
//! this crate owns the retained engine, terminal lifecycle, and session state.

#[cfg(feature = "napi")]
pub mod custom_paint;
#[cfg(feature = "napi")]
pub mod custom_surface;
pub mod error;
#[cfg(feature = "napi")]
pub mod motion;
pub mod pixel_surface;
#[cfg(all(feature = "napi", target_os = "linux"))]
pub mod sealed_executable;
pub mod session;
#[cfg(feature = "napi")]
pub mod style_registry;
pub mod terminal;

#[cfg(feature = "napi")]
pub use custom_paint::{
    NativeCustomPaintCellFallback, NativeCustomPaintColor, NativeCustomPaintFallback,
    NativeCustomPaintMutation, NativeCustomPaintNode, NativeCustomPaintNodeRequest,
    NativeCustomPaintNodeValue, NativeCustomPaintPathCommand, NativeCustomPaintPayload,
    NativeCustomPaintPoint, NativeCustomPaintRect, NativeCustomPaintRegistration,
    NativeCustomPaintRegistrationInput, NativeCustomPaintRegistry, NativeCustomPaintSemantics,
    NativeCustomPaintUsage,
};
#[cfg(feature = "napi")]
pub use custom_surface::{
    NativeCustomSurfaceCell, NativeCustomSurfaceCellOutput, NativeCustomSurfaceLimits,
    NativeCustomSurfacePoint, NativeCustomSurfaceRect, NativeCustomSurfaceRenderOutput,
    NativeCustomSurfaceRenderRequest, NativeCustomSurfaceRun, NativeCustomSurfaceRunOutput,
    NativeCustomSurfaceSpan, NativeCustomSurfaceStyle,
};
pub use error::{BindingError, BindingErrorKind, BindingResult};
#[cfg(feature = "napi")]
pub use motion::{
    NativeMotionAnimation, NativeMotionAuthoring, NativeMotionColor,
    NativeMotionCommitAcknowledgement, NativeMotionCubicBezier, NativeMotionDiagnostic,
    NativeMotionFrame, NativeMotionKeyframe, NativeMotionKeyframes, NativeMotionLength,
    NativeMotionProperty, NativeMotionSemanticColor, NativeMotionStart, NativeMotionStartRequest,
    NativeMotionSteps, NativeMotionTimeline, NativeMotionTiming, NativeMotionTransition,
    NativeMotionTransitionTrack, NativeMotionValue,
};
pub use pixel_surface::{
    NativePixelSurfaceAdmission, NativePixelSurfaceAdmissionOutput, NativePixelSurfaceCapability,
    NativePixelSurfaceRaster, NativePixelSurfaceReceipt, NativePixelSurfaceRect,
    NativePixelSurfaceRequest, NativePixelSurfaceResource, NativePixelSurfaceSemantic,
    NativePixelSurfaceSwapAcknowledgement,
};
#[cfg(all(feature = "napi", target_os = "linux"))]
pub use sealed_executable::{NativeSealedExecutable, create_sealed_executable};
use session::SemanticEvent;
pub use session::{
    CommitContext, InputDeadlineMetadata, InputDrain, InputFeedAck, NativeOutputChunkData,
    NativeSession,
};
#[cfg(feature = "standalone")]
pub use session::{NativeReadyPublicationClock, NativeWorkerCompletionReceipt};
#[cfg(all(test, feature = "napi"))]
pub(crate) use session::{OutputFailureHook, RenderDelayHook, WakeDispatchHook};
#[cfg(feature = "napi")]
pub use style_registry::{
    NativeStyleColor, NativeStyleExtensionRange, NativeStyleInitialValue, NativeStyleLengthValue,
    NativeStyleProperty, NativeStylePropertyReference, NativeStyleRegistry,
    NativeStyleRegistryProvenance, NativeStyleRegistrySnapshot, NativeStyleSemanticColor,
    NativeStyleUtility, NativeStyleValueType, NativeStyleVariant, NativeStyleVariantSource,
};
use sytui_engine::{MAX_STYLE_BUNDLE_BYTES, StyleBundle, canonical_style_catalog};
#[cfg(all(test, feature = "napi"))]
pub(crate) use terminal::{OutputDelayHook, RestorationHook};

pub mod types;
pub use types::*;

impl From<SemanticEvent> for NativeEvent {
    fn from(event: SemanticEvent) -> Self {
        Self {
            kind: String::from("commit"),
            transaction: event.transaction.to_string(),
            node_count: u32::try_from(event.node_count).unwrap_or(u32::MAX),
            applied: None,
        }
    }
}

/// Validate an embedded style bundle without depending on a host binding.
pub fn validate_style_bundle_bytes(bytes: &[u8]) -> BindingResult<NativeStyleBundleMetadata> {
    if bytes.len() > MAX_STYLE_BUNDLE_BYTES {
        return Err(BindingError::invalid_input("style bundle exceeds its byte limit"));
    }
    let bundle = StyleBundle::from_bytes(bytes)
        .map_err(|error| BindingError::invalid_input(error.to_string()))?;
    let catalog = canonical_style_catalog().map_err(|error| {
        BindingError::internal(format!("canonical style catalog is unavailable: {error}"))
    })?;
    bundle
        .validate_against(catalog)
        .map_err(|error| BindingError::invalid_input(error.to_string()))?;
    let bytes = u32::try_from(bytes.len())
        .map_err(|_| BindingError::internal("style bundle size exceeds Node-API range"))?;
    Ok(NativeStyleBundleMetadata {
        revision: bundle.revision().to_string(),
        bytes,
        input_identity: format!("{:016x}", bundle.input_identity().digest()),
    })
}

#[cfg(all(test, feature = "napi"))]
mod tests {
    use std::{
        collections::BTreeSet,
        panic::{AssertUnwindSafe, catch_unwind},
        sync::{
            Arc, Barrier, Mutex,
            atomic::{AtomicBool, AtomicU64, Ordering},
        },
    };

    use super::custom_paint::NativeCustomPaintMutation;
    use super::{BindingError, BindingErrorKind, NativeSession};
    use napi::{Error as NapiError, Status};
    use sytui_engine::{
        CustomSurfaceCellInput, CustomSurfaceLimits, CustomSurfacePoint, CustomSurfaceRect,
        CustomSurfaceRenderInput, DEFAULT_UNICODE_PROFILE, Engine, LayoutPlacement, LayoutRect,
        LayoutResult, LayoutScroll, LayoutSize, LayoutViewport,
    };
    use sytui_protocol::{
        BoundedText, CURRENT_CUSTOM_PAINT_REVISION, CURRENT_PROTOCOL_REVISION, ClipRect,
        CustomPaintCellFallback, CustomPaintColor, CustomPaintFallback, CustomPaintNodeValue,
        CustomPaintPayload, CustomPaintSemanticRole, CustomPaintSemantics, EventBatch, HostHandle,
        MAX_PENDING_COMMITS, MAX_TEXT_BYTES, Mutation, MutationBatch, NodeGeneration, NodeId,
        PropertyValue, SemanticEvent, SessionId, TransactionId,
    };

    #[test]
    fn creates_an_opaque_handle_in_the_active_state() {
        let session = NativeSession::new_headless_handle();

        assert!(!session.is_disposed_handle().expect("state lock"));
    }

    #[test]
    fn headless_observation_keeps_color_unknown_without_explicit_profile() {
        let session = NativeSession::new_headless_handle();
        let observation = session
            .terminal_observation_handle()
            .expect("observation lock")
            .expect("worker observation");

        assert!(observation.headless);
        assert_eq!(observation.color_depth, None);
        assert!(!observation.input_is_terminal);
        assert!(!observation.output_is_terminal);
    }

    #[test]
    fn native_frame_preserves_source_owner_and_hashes_owner_identity() {
        fn frame(owner: u64) -> super::NativeFrameSnapshot {
            let child = handle(owner);
            let batch = MutationBatch::new(
                CURRENT_PROTOCOL_REVISION,
                vec![
                    Mutation::CreateRoot { handle: handle(1) },
                    Mutation::CreateText {
                        handle: child,
                        parent: handle(1),
                        text: BoundedText::try_from_str("x", sytui_protocol::MAX_TEXT_BYTES)
                            .expect("text"),
                    },
                    Mutation::Append { parent: handle(1), child },
                    Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
                ],
            )
            .expect("batch");
            let mut engine = Engine::new();
            engine.apply_batch(&batch).expect("batch applies");
            let committed = engine.commit_frame(1).expect("frame");
            let screen = committed.screen();
            super::NativeFrameSnapshot::from_screen(screen, None).expect("native frame")
        }

        let first = frame(41);
        let second = frame(42);

        assert_eq!(first.unicode_profile, "sytui-unicode-17-narrow-v1");
        assert_eq!(first.spans[0].source_node.as_deref(), Some("41"));
        assert_eq!(second.spans[0].source_node.as_deref(), Some("42"));
        assert_ne!(first.frame_hash, second.frame_hash);
    }

    #[test]
    fn core_session_dispose_round_trips_the_handle() {
        let session = NativeSession::new_headless_handle();

        assert!(!session.is_disposed_handle().expect("new handle state is readable"));
        session.dispose_handle().expect("first disposal succeeds");
        assert!(session.is_disposed_handle().expect("disposed handle state is readable"));
    }

    #[test]
    fn worker_startup_failure_is_recorded_before_work_can_be_admitted() {
        let startup_error = BindingError::internal("injected native worker startup failure");
        let session = NativeSession::with_event_limit_and_startup_error(2, startup_error.clone());

        assert_eq!(
            session.commit_handle(&batch(1)).expect_err("failed worker rejects commit"),
            startup_error
        );
        assert_eq!(session.pending_ready_events_handle().expect("startup failure is ready"), 1);
        assert_eq!(
            session.drain_events_handle(2).expect_err("startup failure is reported"),
            startup_error
        );
        assert_eq!(
            session.pending_ready_events_handle().expect("startup failure consumed once"),
            0
        );
        assert!(
            session.drain_events_handle(1).expect("empty failed queue is nonblocking").is_empty()
        );
    }

    #[test]
    fn disposal_is_explicit_and_repeated_disposal_is_idempotent() {
        let session = NativeSession::new_headless_handle();

        session.dispose_handle().expect("first dispose succeeds");
        assert!(session.is_disposed_handle().expect("state lock"));
        session.dispose_handle().expect("second dispose is a no-op");
    }

    #[test]
    fn concurrent_disposal_is_idempotent_and_closes_operational_calls() {
        let session = Arc::new(NativeSession::new_headless_handle());
        let barrier = Arc::new(Barrier::new(9));
        let workers = (0..8)
            .map(|_| {
                let session = Arc::clone(&session);
                let barrier = Arc::clone(&barrier);
                std::thread::spawn(move || {
                    barrier.wait();
                    session.dispose_handle()
                })
            })
            .collect::<Vec<_>>();
        barrier.wait();

        for worker in workers {
            worker.join().expect("disposal worker does not panic").expect("disposal succeeds");
        }
        assert!(session.is_disposed_handle().expect("state lock"));
        session.dispose_handle().expect("repeated dispose is a no-op");
        assert_eq!(
            session.pending_events_handle().expect_err("disposed operation must fail").kind(),
            BindingErrorKind::InvalidState
        );
    }

    #[test]
    fn maps_typed_errors_to_stable_node_api_status_and_reason() {
        let error: NapiError = BindingError::invalid_input("malformed call").into();

        assert_eq!(error.status, Status::InvalidArg);
        assert_eq!(error.reason, "SYTUI_NAPI_INVALID_INPUT: malformed call");
    }

    #[test]
    fn maps_engine_custom_surface_errors_to_stable_node_api_codes() {
        let session = NativeSession::new_headless_handle();
        let error = session
            .render_custom_surface_handle(CustomSurfaceRenderInput {
                columns: 20,
                rows: 1,
                clip: CustomSurfaceRect { column: 0, row: 0, width: 20, height: 1 },
                origin: CustomSurfacePoint { column: 0, row: 0 },
                profile: String::from(DEFAULT_UNICODE_PROFILE.id),
                cells: vec![CustomSurfaceCellInput {
                    column: 0,
                    row: 0,
                    text: String::from("ab"),
                    text_utf16: "ab".encode_utf16().collect(),
                    style: None,
                    semantic_owner: None,
                    hit_owner: None,
                }],
                runs: Vec::new(),
                limits: CustomSurfaceLimits {
                    max_cells: 32,
                    max_output_spans: 64,
                    max_runs: 32,
                    max_text_bytes: 1024,
                    max_text_units: 1024,
                },
            })
            .expect_err("engine shape failure");
        assert_eq!(error.code(), "cell_surface.invalid_shape");

        let napi_error: NapiError = error.into();
        assert_eq!(napi_error.status, Status::InvalidArg);
        assert!(napi_error.reason.starts_with("cell_surface.invalid_shape: "));
        session.dispose_handle().expect("dispose custom surface test session");
    }

    #[test]
    fn handle_state_can_be_shared_without_exposing_native_values() {
        fn assert_send_sync<T: Send + Sync>() {}

        assert_send_sync::<NativeSession>();
    }

    fn batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![Mutation::Commit {
                transaction: TransactionId::new(transaction).expect("transaction"),
            }],
        )
        .expect("valid batch")
        .encode()
        .expect("encoded batch")
    }

    const MAX_WORKER_YIELDS: usize = 100_000;

    fn drain_ready_events(session: &NativeSession, maximum: u32) -> Vec<super::NativeEvent> {
        wait_for_ready_events(session);
        session.drain_events_handle(maximum).expect("ready event drain")
    }

    fn wait_for_ready_events(session: &NativeSession) {
        wait_for_ready_events_count(session, 1);
    }

    fn wait_for_ready_events_count(session: &NativeSession, count: usize) {
        for _ in 0..MAX_WORKER_YIELDS {
            if session.pending_ready_events_handle().expect("ready event query") >= count {
                return;
            }
            std::thread::yield_now();
        }
        panic!("native worker did not publish commit completion");
    }

    fn drain_ready_input(session: &NativeSession, maximum: u32) -> super::session::InputDrain {
        let count = usize::try_from(maximum).unwrap_or(usize::MAX);
        if count > 0 {
            wait_for_ready_input_count(session, count);
        }
        session.drain_input_events_with_provenance_handle(maximum).expect("ready input drain")
    }

    fn wait_for_ready_input_count(session: &NativeSession, count: usize) {
        for _ in 0..MAX_WORKER_YIELDS {
            if session.pending_ready_input_events_handle().expect("ready input query") >= count {
                return;
            }
            std::thread::yield_now();
        }
        panic!(
            "native worker did not publish input completion (ready={}, pending={})",
            session.pending_ready_input_events_handle().unwrap_or(usize::MAX),
            session.pending_input_events_handle().unwrap_or(usize::MAX)
        );
    }

    fn wait_for_wake_count(wake_count: &AtomicU64, count: u64) {
        for _ in 0..MAX_WORKER_YIELDS {
            if wake_count.load(Ordering::Acquire) >= count {
                return;
            }
            std::thread::yield_now();
        }
        panic!(
            "native worker did not dispatch wake (actual={}, expected={count})",
            wake_count.load(Ordering::Acquire)
        );
    }

    fn handle(node: u64) -> HostHandle {
        handle_with_generation(node, 1)
    }

    fn handle_with_generation(node: u64, generation: u64) -> HostHandle {
        HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(node).expect("node"),
            NodeGeneration::new(generation).expect("generation"),
        )
    }

    fn root_batch(transaction: u64) -> Vec<u8> {
        root_batch_with_generation(transaction, 1)
    }

    fn root_batch_with_generation(transaction: u64, generation: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: handle_with_generation(1, generation) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("valid root batch")
        .encode()
        .expect("encoded root batch")
    }

    fn replacement_root_batch(transaction: u64, generation: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::Delete { handle: handle_with_generation(1, generation - 1) },
                Mutation::CreateRoot { handle: handle_with_generation(1, generation) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("valid replacement root batch")
        .encode()
        .expect("encoded replacement root batch")
    }

    fn invalid_batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateView { handle: handle(2), parent: handle(1) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("valid protocol batch")
        .encode()
        .expect("encoded batch")
    }

    fn invalid_after_root_batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateView { handle: handle(2), parent: handle(99) },
                Mutation::Append { parent: handle(1), child: handle(2) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("valid protocol batch")
        .encode()
        .expect("encoded batch")
    }

    fn child_batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateText {
                    handle: handle(2),
                    parent: handle(1),
                    text: BoundedText::try_from_str("ready", sytui_protocol::MAX_TEXT_BYTES)
                        .expect("text"),
                },
                Mutation::Append { parent: handle(1), child: handle(2) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("valid child batch")
        .encode()
        .expect("encoded child batch")
    }

    fn update_child_batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::SetText {
                    handle: handle(2),
                    text: BoundedText::try_from_str("updated", sytui_protocol::MAX_TEXT_BYTES)
                        .expect("updated text"),
                },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("valid update batch")
        .encode()
        .expect("encoded update batch")
    }

    fn replacement_child_batch(transaction: u64, generation: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::Delete { handle: handle_with_generation(2, generation - 1) },
                Mutation::CreateText {
                    handle: handle_with_generation(2, generation),
                    parent: handle(1),
                    text: BoundedText::try_from_str("replacement", sytui_protocol::MAX_TEXT_BYTES)
                        .expect("replacement text"),
                },
                Mutation::Append {
                    parent: handle(1),
                    child: handle_with_generation(2, generation),
                },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("replacement child batch")
        .encode()
        .expect("encoded replacement child batch")
    }

    fn recovery_child_batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateText {
                    handle: handle_with_generation(3, 2),
                    parent: handle(1),
                    text: BoundedText::try_from_str("recovered", sytui_protocol::MAX_TEXT_BYTES)
                        .expect("recovery text"),
                },
                Mutation::Append { parent: handle(1), child: handle_with_generation(3, 2) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("recovery child batch")
        .encode()
        .expect("encoded recovery child batch")
    }

    fn full_frame_context(
        scene_revision: &str,
        root_epoch: &str,
        columns: u32,
        rows: u32,
    ) -> super::NativeCommitContext {
        super::NativeCommitContext {
            session_generation: String::from("1"),
            scene_revision: String::from(scene_revision),
            root_epoch: String::from(root_epoch),
            columns,
            rows,
            frame: None,
            unicode_profile: None,
            style_states: None,
            target_bindings: None,
            overlays: None,
            color_depth: None,
            no_color: None,
            profile: None,
            capability_snapshot: None,
            reduced_motion: None,
            modes: None,
            full_frame: Some(true),
            recovery_of_transaction: Some(String::from("2")),
            selection: None,
        }
    }

    fn custom_paint_context() -> super::session::CommitContext {
        super::session::CommitContext::from_napi(super::NativeCommitContext {
            session_generation: String::from("1"),
            scene_revision: String::from("0"),
            root_epoch: String::from("0"),
            columns: 80,
            rows: 24,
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
        })
        .expect("custom paint context")
    }

    fn assert_recovery_rejects_input_and_controls(session: &NativeSession) {
        let expected = super::BindingError::invalid_state(
            "native terminal output is desynchronized; submit a full-frame recovery commit",
        );
        assert_eq!(session.feed_input_handle(b"control").expect_err("input is rejected"), expected);
        assert_eq!(session.eof_handle().expect_err("EOF is rejected"), expected);
        assert_eq!(session.signal_handle("interrupt").expect_err("signal is rejected"), expected);
        assert_eq!(
            session
                .composition_handle("start", String::from("draft"), 0)
                .expect_err("composition is rejected"),
            expected
        );
        assert_eq!(session.resize_handle(60, 20).expect_err("resize is rejected"), expected);
        assert_eq!(session.pending_input_events_handle().expect("queued input count"), 2);
        assert_eq!(session.pending_ready_input_events_handle().expect("input remains hidden"), 0);
        assert!(session.drain_input_events_with_provenance_handle(2).is_err());
    }

    fn interactive_root_batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: handle(1) },
                Mutation::SetStyle {
                    handle: handle(1),
                    name: BoundedText::try_from_str("width", sytui_protocol::MAX_TEXT_BYTES)
                        .expect("width style"),
                    value: PropertyValue::Text(
                        BoundedText::try_from_str("cells:8", sytui_protocol::MAX_TEXT_BYTES)
                            .expect("width value"),
                    ),
                },
                Mutation::SetStyle {
                    handle: handle(1),
                    name: BoundedText::try_from_str("height", sytui_protocol::MAX_TEXT_BYTES)
                        .expect("height style"),
                    value: PropertyValue::Integer(4),
                },
                Mutation::CreateText {
                    handle: handle(2),
                    parent: handle(1),
                    text: BoundedText::try_from_str("ready", sytui_protocol::MAX_TEXT_BYTES)
                        .expect("text"),
                },
                Mutation::Append { parent: handle(1), child: handle(2) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("valid interactive root batch")
        .encode()
        .expect("encoded interactive root batch")
    }

    #[derive(Clone, Copy)]
    enum InterleavingOperation {
        Commit,
        Drain,
        ReplaceA,
        ReplaceB,
        Dispose,
    }

    fn bounded_interleaving(sequence: usize) -> [InterleavingOperation; 5] {
        let mut value = sequence;
        std::array::from_fn(|_| {
            let operation = value % 5;
            value /= 5;
            match operation {
                0 => InterleavingOperation::Commit,
                1 => InterleavingOperation::Drain,
                2 => InterleavingOperation::ReplaceA,
                3 => InterleavingOperation::ReplaceB,
                _ => InterleavingOperation::Dispose,
            }
        })
    }

    #[expect(
        clippy::too_many_lines,
        reason = "The deterministic interleaving oracle keeps each state transition visible in one test."
    )]
    fn run_bounded_interleaving(sequence: usize) {
        let session = NativeSession::with_event_limit(3);
        let wake_a = Arc::new(AtomicU64::new(0));
        let wake_b = Arc::new(AtomicU64::new(0));
        session.replace_test_wake_handler(Arc::clone(&wake_a)).expect("initial test wake handler");

        let mut disposed = false;
        let mut pending = Vec::new();
        let mut expected_wakes = 0;
        let mut expected_handler = 0;
        let mut expected_handler_wakes = [0_u64, 0_u64];

        for (step, operation) in bounded_interleaving(sequence).into_iter().enumerate() {
            match operation {
                InterleavingOperation::Commit => {
                    let transaction = sequence as u64 * 5 + step as u64 + 1;
                    let result = session.commit_handle(&batch(transaction));
                    if disposed {
                        assert_eq!(
                            result.expect_err("disposed commit must fail").kind(),
                            BindingErrorKind::InvalidState
                        );
                    } else if pending.len() == 3 {
                        assert_eq!(
                            result.expect_err("full queue commit must fail").kind(),
                            BindingErrorKind::InvalidState
                        );
                    } else {
                        let acknowledgement = result.expect("commit accepted");
                        let woke = pending.is_empty();
                        assert!(acknowledgement.accepted);
                        assert_eq!(acknowledgement.transaction, transaction.to_string());
                        assert_eq!(
                            usize::try_from(acknowledgement.queued).unwrap_or(usize::MAX),
                            pending.len() + 1
                        );
                        assert_eq!(acknowledgement.woke, woke);
                        pending.push(transaction);
                        if woke {
                            expected_wakes += 1;
                            expected_handler_wakes[expected_handler] += 1;
                        }
                    }
                }
                InterleavingOperation::Drain => {
                    let maximum = u32::try_from(step % 3).unwrap_or(0);
                    if disposed {
                        let result = session.drain_events_handle(maximum);
                        assert_eq!(
                            result.expect_err("disposed drain must fail").kind(),
                            BindingErrorKind::InvalidState
                        );
                    } else {
                        let count =
                            usize::try_from(maximum).unwrap_or(usize::MAX).min(pending.len());
                        if count > 0 {
                            wait_for_ready_events_count(&session, count);
                        }
                        let mut events =
                            session.drain_events_handle(maximum).expect("drain accepted");
                        assert_eq!(events.len(), count);
                        for expected_transaction in pending.drain(..count) {
                            let event = events.remove(0);
                            assert_eq!(event.transaction, expected_transaction.to_string());
                            assert_eq!(event.node_count, 0);
                        }
                    }
                }
                InterleavingOperation::ReplaceA | InterleavingOperation::ReplaceB => {
                    let replacement = match operation {
                        InterleavingOperation::ReplaceA => Arc::clone(&wake_a),
                        InterleavingOperation::ReplaceB => Arc::clone(&wake_b),
                        InterleavingOperation::Commit
                        | InterleavingOperation::Drain
                        | InterleavingOperation::Dispose => unreachable!(),
                    };
                    let replacement_index = match operation {
                        InterleavingOperation::ReplaceA => 0,
                        InterleavingOperation::ReplaceB => 1,
                        InterleavingOperation::Commit
                        | InterleavingOperation::Drain
                        | InterleavingOperation::Dispose => unreachable!(),
                    };
                    let result = session.replace_test_wake_handler(replacement);
                    if disposed {
                        assert_eq!(
                            result.expect_err("disposed replacement must fail").kind(),
                            BindingErrorKind::InvalidState
                        );
                    } else {
                        result.expect("wake handler replacement");
                        expected_handler = replacement_index;
                        if session.pending_ready_events_handle().expect("ready event query") > 0 {
                            expected_handler_wakes[expected_handler] += 1;
                        }
                    }
                }
                InterleavingOperation::Dispose => {
                    let result = session.dispose_handle();
                    if disposed {
                        result.expect("repeated dispose is a no-op");
                    } else {
                        result.expect("dispose succeeds");
                        disposed = true;
                        pending.clear();
                        expected_wakes = 0;
                    }
                }
            }

            if disposed {
                assert_eq!(session.wake_count_handle(), 0);
                assert_eq!(
                    session
                        .pending_events_handle()
                        .expect_err("disposed pending query must fail")
                        .kind(),
                    BindingErrorKind::InvalidState
                );
            } else {
                assert_eq!(session.pending_events_handle().expect("pending query"), pending.len());
                assert_eq!(session.wake_count_handle(), expected_wakes);
            }
            assert!(wake_a.load(Ordering::Acquire) >= expected_handler_wakes[0]);
            assert!(wake_b.load(Ordering::Acquire) >= expected_handler_wakes[1]);
        }
    }

    #[test]
    fn commit_ack_is_synchronous_and_wakes_only_at_queue_edge() {
        let session = NativeSession::with_event_limit(4);

        let first = session.commit_handle(&batch(1)).expect("first commit accepted");
        let second = session.commit_handle(&batch(2)).expect("second commit accepted");

        assert!(first.accepted);
        assert!(first.woke);
        assert!(!second.woke);
        assert_eq!(session.wake_count_handle(), 1);
        assert_eq!(drain_ready_events(&session, 1).len(), 1);
        assert_eq!(drain_ready_events(&session, 1).len(), 1);
    }

    #[test]
    fn custom_paint_session_mutation_attaches_replaces_and_removes_atomically() {
        fn custom_value(red: u8) -> CustomPaintNodeValue {
            CustomPaintNodeValue::new(
                BoundedText::try_from_str("charts.sparkline", sytui_protocol::MAX_TEXT_BYTES)
                    .expect("custom paint id"),
                CURRENT_CUSTOM_PAINT_REVISION,
                CustomPaintPayload::Solid { color: CustomPaintColor::rgba(red, 2, 3, 255) },
                ClipRect::new(0, 0, 4, 2),
                None,
                ClipRect::new(0, 0, 4, 2),
                CustomPaintSemantics {
                    role: CustomPaintSemanticRole::Graphic,
                    label: BoundedText::try_from_str("sparkline", sytui_protocol::MAX_TEXT_BYTES)
                        .expect("semantic label"),
                    value: None,
                    description: None,
                },
                Some(CustomPaintFallback::Cell(CustomPaintCellFallback::Solid {
                    color: CustomPaintColor::rgb(1, 2, 3),
                })),
            )
            .expect("custom paint value")
        }

        let session = NativeSession::with_event_limit_and_trusted_graphics(4);
        session.commit_handle(&root_batch(1)).expect("root commit");
        drain_ready_events(&session, 1);

        for (transaction, value) in [(2, Some(custom_value(1))), (3, Some(custom_value(4)))] {
            let acknowledgement = session
                .commit_custom_paint_handle(
                    NativeCustomPaintMutation {
                        handle: handle(1),
                        transaction: TransactionId::new(transaction).expect("transaction"),
                        value,
                    },
                    custom_paint_context(),
                )
                .expect("custom paint commit");
            assert_eq!(acknowledgement.transaction, transaction.to_string());
            assert_eq!(drain_ready_events(&session, 1).len(), 1);
        }

        let removal = session
            .commit_custom_paint_handle(
                NativeCustomPaintMutation {
                    handle: handle(1),
                    transaction: TransactionId::new(4).expect("transaction"),
                    value: None,
                },
                custom_paint_context(),
            )
            .expect("custom paint removal");
        assert_eq!(removal.transaction, "4");
        assert_eq!(drain_ready_events(&session, 1).len(), 1);
        session.dispose_handle().expect("dispose");
    }

    #[test]
    fn custom_paint_session_rejects_foreign_and_disposed_handles_before_admission() {
        let session = NativeSession::with_event_limit_and_trusted_graphics(2);
        session.commit_handle(&root_batch(1)).expect("root commit");
        drain_ready_events(&session, 1);
        let foreign = NativeCustomPaintMutation {
            handle: HostHandle::new(
                SessionId::new(2).expect("foreign session"),
                NodeId::new(1).expect("node"),
                NodeGeneration::new(1).expect("generation"),
            ),
            transaction: TransactionId::new(2).expect("transaction"),
            value: None,
        };
        let acknowledgement = session
            .commit_custom_paint_handle(foreign, custom_paint_context())
            .expect("foreign session admission remains ordered");
        assert_eq!(acknowledgement.transaction, "2");
        wait_for_ready_events(&session);
        let error =
            session.drain_events_handle(1).expect_err("foreign session must fail in the engine");
        assert_eq!(error.kind(), BindingErrorKind::InvalidInput);
        assert!(error.message().contains("another session"));

        session.dispose_handle().expect("dispose");
        let disposed = session
            .commit_custom_paint_handle(
                NativeCustomPaintMutation {
                    handle: handle(1),
                    transaction: TransactionId::new(3).expect("transaction"),
                    value: None,
                },
                custom_paint_context(),
            )
            .expect_err("disposed session must fail");
        assert_eq!(disposed.kind(), BindingErrorKind::InvalidState);
    }

    #[test]
    fn admission_ack_does_not_execute_engine_before_drain() {
        let session = NativeSession::with_event_limit(2);

        let acknowledgement = session.commit_handle(&root_batch(1)).expect("commit accepted");
        assert!(acknowledgement.accepted);
        assert_eq!(session.pending_events_handle().expect("pending"), 1);
        let events = drain_ready_events(&session, 1);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].transaction, "1");
        assert_eq!(events[0].node_count, 1);
        let applied = events[0].applied.as_ref().expect("applied frame witness");
        assert_eq!(applied.transaction, "1");
        assert_eq!(applied.session_generation, "1");
        assert_eq!(applied.scene_revision, "0");
        assert_eq!(applied.root_epoch, "0");
        assert_eq!(applied.columns, 80);
        assert_eq!(applied.rows, 24);
        assert!(!applied.geometry.geometry_hash.is_empty());
        assert_eq!(applied.geometry.placements.len(), 2);
        let root = applied
            .geometry
            .placements
            .iter()
            .find(|placement| placement.node == "1")
            .expect("native root geometry");
        assert_eq!(root.generation, "1");
        assert_eq!(root.owner, Some(String::from("18446744073709551615")));
        assert_eq!(root.rect.column, 0);
        assert_eq!(root.rect.row, 0);
        assert_eq!(root.rect.width, 0);
        assert_eq!(root.rect.height, 24);
        assert!(!root.visible);
        assert_eq!(root.source_order, 1);
        assert_eq!(applied.geometry.witness.transaction, "1");
        assert_eq!(applied.geometry.witness.scene_revision, "0");
        assert_eq!(applied.geometry.witness.root_epoch, "0");
        assert_eq!(applied.geometry.witness.columns, 80);
        assert_eq!(applied.geometry.witness.rows, 24);
        assert!(applied.geometry.hit_regions.is_empty());
        let viewport = applied
            .geometry
            .placements
            .iter()
            .find(|placement| placement.node == "18446744073709551615")
            .expect("synthetic native viewport geometry");
        assert_eq!(viewport.rect.width, 80);
        assert_eq!(viewport.rect.height, 24);
        assert!(viewport.visible);
    }

    #[test]
    fn event_preview_is_non_destructive_and_matches_the_next_drain() {
        let session = NativeSession::with_event_limit(2);
        session.commit_handle(&interactive_root_batch(1)).expect("commit accepted");
        wait_for_ready_events(&session);

        let preview = session.preview_events_handle(1).expect("event preview");
        assert_eq!(preview.len(), 1);
        assert_eq!(session.pending_ready_events_handle().expect("still pending"), 1);
        let drained = session.drain_events_handle(1).expect("event drain");
        assert_eq!(preview[0].transaction, drained[0].transaction);
        assert_eq!(preview[0].node_count, drained[0].node_count);
    }

    #[test]
    fn input_preview_is_non_destructive_and_matches_the_next_drain() {
        let session = NativeSession::with_event_limit(2);
        session.commit_handle(&root_batch(1)).expect("commit accepted");
        drain_ready_events(&session, 1);
        session.feed_input_handle(b"a").expect("input accepted");
        wait_for_ready_input_count(&session, 1);

        let preview =
            session.preview_input_events_with_provenance_handle(1).expect("input preview");
        assert_eq!(preview.events.len(), 1);
        assert_eq!(session.pending_ready_input_events_handle().expect("still pending"), 1);
        let drained = session.drain_input_events_with_provenance_handle(1).expect("input drain");
        assert_eq!(preview.bytes, drained.bytes);
        assert_eq!(preview.events[0].sequence, drained.events[0].sequence);
        assert_eq!(preview.admissions[0].sequence, drained.admissions[0].sequence);
    }

    #[test]
    fn output_preview_is_non_destructive_and_matches_the_next_drain() {
        let session = NativeSession::with_event_limit(2);
        session.commit_handle(&interactive_root_batch(1)).expect("commit accepted");
        wait_for_ready_events(&session);
        let pending = session.pending_output_handle().expect("pending output");
        assert!(pending > 0);

        let preview = session.preview_output_handle(u32::MAX).expect("output preview");
        assert_eq!(preview.len(), pending);
        assert_eq!(session.pending_output_handle().expect("still pending"), pending);
        let drained = session.drain_output_handle(u32::MAX).expect("output drain");
        assert_eq!(preview, drained);
    }

    #[test]
    fn draining_a_commit_assembles_one_bounded_frame_for_the_terminal_writer() {
        let session = NativeSession::with_event_limit(2);

        session.commit_handle(&root_batch(1)).expect("root commit accepted");
        session.commit_handle(&child_batch(2)).expect("text commit accepted");
        assert_eq!(session.pending_output_handle().expect("output query"), 0);

        wait_for_ready_events_count(&session, 2);
        let events = session.drain_events_handle(2).expect("frame drains");
        assert_eq!(events.len(), 2);
        let child_applied = events[1].applied.as_ref().expect("child applied frame witness");
        let child = child_applied
            .geometry
            .placements
            .iter()
            .find(|placement| placement.node == "2")
            .expect("native child geometry");
        assert_eq!(child.generation, "1");
        assert_eq!(child.owner, Some(String::from("1")));
        assert!(child.visible);
        assert_eq!(child.source_order, 2);
        assert_eq!(session.last_frame_revision_handle().expect("revision query"), Some(2));
        assert!(session.pending_output_handle().expect("output query") > 0);
        assert!(!session.drain_output_handle(u32::MAX).expect("output drains").is_empty());
    }

    #[test]
    fn public_context_cannot_enable_untrusted_terminal_graphics_output() {
        let session = NativeSession::with_event_limit(2);
        session
            .commit_with_context_handle(
                &interactive_root_batch(1),
                super::NativeCommitContext {
                    session_generation: String::from("7"),
                    scene_revision: String::from("1"),
                    root_epoch: String::from("1"),
                    columns: 10,
                    rows: 5,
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
                },
            )
            .expect("graphics commit accepted");
        let events = drain_ready_events(&session, 1);
        assert_eq!(events.len(), 1);
        let output = session.drain_output_handle(u32::MAX).expect("cell output");
        assert!(!output.windows(4).any(|window| window == b"a=t,"));
        assert!(!output.windows(4).any(|window| window == b"a=p,"));
    }

    #[test]
    fn applied_geometry_binds_public_targets_to_native_handles() {
        let session = NativeSession::with_event_limit(2);
        session
            .commit_with_context_handle(
                &root_batch(1),
                super::NativeCommitContext {
                    session_generation: String::from("9"),
                    scene_revision: String::from("4"),
                    root_epoch: String::from("2"),
                    columns: 80,
                    rows: 24,
                    frame: None,
                    unicode_profile: None,
                    style_states: None,
                    target_bindings: Some(vec![super::NativeTargetBinding {
                        public_node: String::from("9001"),
                        native_node: String::from("1"),
                        generation: String::from("1"),
                    }]),
                    overlays: None,
                    color_depth: None,
                    no_color: None,
                    profile: Some(super::NativeOutputProfile {
                        kind: String::from("ansi"),
                        name: None,
                        color_depth: None,
                        no_color: None,
                        osc8: None,
                    }),
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: Some(super::NativeTerminalModes {
                        alternate_screen: false,
                        bracketed_paste: false,
                        cursor: true,
                        mouse: false,
                    }),
                    full_frame: None,
                    recovery_of_transaction: None,
                    selection: None,
                },
            )
            .expect("contextual root accepted");
        let events = drain_ready_events(&session, 1);
        let applied = events[0].applied.as_ref().expect("applied frame witness");
        let root = applied
            .geometry
            .placements
            .iter()
            .find(|placement| placement.node == "9001")
            .expect("public root geometry");
        assert_eq!(root.native_node, "1");
        assert_eq!(root.native_owner, Some(String::from("18446744073709551615")));
        assert_eq!(root.generation, "1");
        assert_eq!(root.owner, Some(String::from("18446744073709551615")));
        assert_eq!(applied.geometry.witness.transaction, "1");
        assert_eq!(applied.geometry.witness.session_generation, "9");
        assert_eq!(applied.geometry.witness.scene_revision, "4");
        assert_eq!(applied.geometry.witness.root_epoch, "2");
        assert_eq!(applied.geometry.witness.columns, 80);
        assert_eq!(applied.geometry.witness.rows, 24);
        let hit = applied.geometry.hit_regions.first().expect("bound native hit geometry");
        assert_eq!(hit.target.node, "9001");
        assert_eq!(hit.target.native_node, "1");
        assert_eq!(hit.target.generation, "1");
        assert_eq!(hit.owner.node, "9001");
        assert_eq!(hit.rect.column, 0);
        assert_eq!(hit.rect.height, 24);
        assert!(!hit.visible);
    }

    #[test]
    fn applied_geometry_binds_modal_scope_to_native_hit_targets() {
        let session = NativeSession::with_event_limit(2);
        session
            .commit_with_context_handle(
                &interactive_root_batch(1),
                super::NativeCommitContext {
                    session_generation: String::from("9"),
                    scene_revision: String::from("4"),
                    root_epoch: String::from("2"),
                    columns: 80,
                    rows: 24,
                    frame: None,
                    unicode_profile: None,
                    style_states: None,
                    target_bindings: Some(vec![
                        super::NativeTargetBinding {
                            public_node: String::from("9001"),
                            native_node: String::from("1"),
                            generation: String::from("1"),
                        },
                        super::NativeTargetBinding {
                            public_node: String::from("9002"),
                            native_node: String::from("2"),
                            generation: String::from("1"),
                        },
                    ]),
                    overlays: Some(vec![
                        super::NativeOverlay {
                            id: String::from("100"),
                            owner: String::from("1"),
                            x: 0,
                            y: 0,
                            width: 8,
                            height: 4,
                            z_index: 2,
                            clip_to_owner: false,
                            backdrop: Some(false),
                        },
                        super::NativeOverlay {
                            id: String::from("101"),
                            owner: String::from("2"),
                            x: 0,
                            y: 0,
                            width: 8,
                            height: 4,
                            z_index: 2,
                            clip_to_owner: false,
                            backdrop: Some(true),
                        },
                    ]),
                    color_depth: None,
                    no_color: None,
                    profile: None,
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: None,
                    full_frame: None,
                    recovery_of_transaction: None,
                    selection: None,
                },
            )
            .expect("modal contextual commit accepted");
        let events = drain_ready_events(&session, 1);
        let applied = events[0].applied.as_ref().expect("applied modal witness");
        let retained = applied
            .geometry
            .placements
            .iter()
            .find(|placement| placement.node == "9001")
            .expect("retained modal placement");
        assert_eq!(retained.modal_scope.as_ref().map(|scope| scope.node.as_str()), Some("9001"));
        assert_eq!(
            retained.modal_scope.as_ref().map(|scope| scope.native_node.as_str()),
            Some("1")
        );
        let modal = applied
            .geometry
            .placements
            .iter()
            .find(|placement| placement.native_node == "100")
            .expect("modal placement");
        assert_eq!(modal.modal_scope.as_ref().map(|scope| scope.node.as_str()), Some("9001"));
        let backdrop = applied
            .geometry
            .hit_regions
            .iter()
            .find(|region| region.backdrop)
            .expect("modal backdrop hit region");
        assert_eq!(backdrop.target.node, "9002");
        assert_eq!(backdrop.modal_scope.as_ref().map(|scope| scope.node.as_str()), Some("9001"));
        assert_eq!(backdrop.modal_scope.as_ref().map(|scope| scope.generation.as_str()), Some("1"));
        assert_eq!(session.feed_input_handle(b"\x1b[<0;2;1M").expect("modal pointer input"), 1);
        let input = drain_ready_input(&session, 1);
        assert_eq!(input.events[0].target.as_ref().expect("modal native target").node, "9001");
        let input_batch = EventBatch::decode(&input.bytes).expect("modal pointer event batch");
        let SemanticEvent::Pointer { target, .. } = &input_batch.events()[0] else {
            panic!("expected modal pointer input event");
        };
        assert_eq!(target.as_ref().expect("modal pointer target").node().get(), 9001);
    }

    #[test]
    fn bound_native_hit_geometry_keeps_layout_scroll_translation_single() {
        let viewport = LayoutViewport { columns: 4, rows: 1 };
        let visible = Some(LayoutRect { x: 0, y: 0, width: 4, height: 1 });
        let layout = LayoutResult {
            viewport,
            placements: vec![
                LayoutPlacement {
                    id: 1,
                    generation: 1,
                    owner_id: None,
                    rect: LayoutRect { x: 0, y: 0, width: 4, height: 1 },
                    content_rect: LayoutRect { x: 0, y: 0, width: 4, height: 1 },
                    clipped_rect: visible,
                    scroll_extent: LayoutSize { width: 6, height: 1 },
                    scroll_offset: LayoutScroll { columns: 2, rows: 0 },
                    scroll_axes: sytui_engine::LayoutScrollAxes { columns: true, rows: false },
                    visible: true,
                    is_overlay: false,
                    z_index: 0,
                    source_order: 0,
                },
                LayoutPlacement {
                    id: 2,
                    generation: 1,
                    owner_id: Some(1),
                    rect: LayoutRect { x: -2, y: 0, width: 6, height: 1 },
                    content_rect: LayoutRect { x: -2, y: 0, width: 6, height: 1 },
                    clipped_rect: visible,
                    scroll_extent: LayoutSize { width: 6, height: 1 },
                    scroll_offset: LayoutScroll::default(),
                    scroll_axes: sytui_engine::LayoutScrollAxes::default(),
                    visible: true,
                    is_overlay: false,
                    z_index: 0,
                    source_order: 1,
                },
            ],
            active_conditions: Vec::new(),
        };
        let geometry =
            super::NativeInteractionGeometry::from_layout(&layout, 1, 1, 1, 1, &BTreeSet::new())
                .expect("layout geometry")
                .bind_targets(&[
                    super::TargetBinding { public_node: 1, native_node: 1, generation: 1 },
                    super::TargetBinding { public_node: 2, native_node: 2, generation: 1 },
                ])
                .expect("bound geometry");

        for hit in &geometry.hit_regions {
            assert_eq!(hit.scroll_offset.columns, 0);
            assert_eq!(hit.scroll_offset.rows, 0);
        }
        let root_hit = geometry
            .hit_regions
            .iter()
            .find(|hit| hit.target.node == "1")
            .expect("root hit geometry");
        assert_eq!(root_hit.rect.column, 0);
        assert_eq!(root_hit.clip_rect.as_ref().map(|rect| rect.column), Some(0));
        let child_hit = geometry
            .hit_regions
            .iter()
            .find(|hit| hit.target.node == "2")
            .expect("child hit geometry");
        assert_eq!(child_hit.rect.column, -2);
        assert_eq!(child_hit.clip_rect.as_ref().map(|rect| rect.column), Some(0));
    }

    #[test]
    fn applied_native_hit_geometry_drives_pointer_target_resolution() {
        let session = NativeSession::with_event_limit(2);
        session
            .commit_with_context_handle(
                &interactive_root_batch(1),
                super::NativeCommitContext {
                    session_generation: String::from("9"),
                    scene_revision: String::from("4"),
                    root_epoch: String::from("2"),
                    columns: 80,
                    rows: 24,
                    frame: None,
                    unicode_profile: None,
                    style_states: None,
                    target_bindings: Some(vec![
                        super::NativeTargetBinding {
                            public_node: String::from("9001"),
                            native_node: String::from("1"),
                            generation: String::from("1"),
                        },
                        super::NativeTargetBinding {
                            public_node: String::from("9002"),
                            native_node: String::from("2"),
                            generation: String::from("1"),
                        },
                    ]),
                    overlays: None,
                    color_depth: None,
                    no_color: None,
                    profile: Some(super::NativeOutputProfile {
                        kind: String::from("ansi"),
                        name: None,
                        color_depth: None,
                        no_color: None,
                        osc8: None,
                    }),
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: Some(super::NativeTerminalModes {
                        alternate_screen: false,
                        bracketed_paste: false,
                        cursor: true,
                        mouse: false,
                    }),
                    full_frame: None,
                    recovery_of_transaction: None,
                    selection: None,
                },
            )
            .expect("interactive root accepted");
        let events = drain_ready_events(&session, 1);
        let applied = events[0].applied.as_ref().expect("applied interactive witness");
        let child_hit = applied
            .geometry
            .hit_regions
            .iter()
            .find(|region| region.target.node == "9002")
            .expect("bound child hit geometry");
        assert!(child_hit.visible);
        assert_eq!(child_hit.target.native_node, "2");
        assert_eq!(child_hit.rect.width, 8);
        assert_eq!(child_hit.rect.height, 1);
        assert_eq!(session.feed_input_handle(b"\x1b[<0;2;1M").expect("pointer input"), 1);
        let input = drain_ready_input(&session, 1);
        assert_eq!(input.events[0].target.as_ref().expect("native target").node, "9002");
        let input_batch = EventBatch::decode(&input.bytes).expect("pointer event batch");
        let SemanticEvent::Pointer { target, .. } = &input_batch.events()[0] else {
            panic!("expected pointer input event");
        };
        assert_eq!(target.as_ref().expect("pointer target").node().get(), 9002);
    }

    #[test]
    fn session_hit_test_query_returns_the_rust_receipt() {
        let session = NativeSession::with_event_limit(2);
        session
            .commit_with_context_handle(
                &interactive_root_batch(1),
                super::NativeCommitContext {
                    session_generation: String::from("9"),
                    scene_revision: String::from("4"),
                    root_epoch: String::from("2"),
                    columns: 80,
                    rows: 24,
                    frame: None,
                    target_bindings: Some(vec![
                        super::NativeTargetBinding {
                            public_node: String::from("9001"),
                            native_node: String::from("1"),
                            generation: String::from("1"),
                        },
                        super::NativeTargetBinding {
                            public_node: String::from("9002"),
                            native_node: String::from("2"),
                            generation: String::from("1"),
                        },
                    ]),
                    overlays: None,
                    color_depth: None,
                    no_color: None,
                    profile: None,
                    unicode_profile: None,
                    capability_snapshot: None,
                    style_states: None,
                    reduced_motion: None,
                    modes: None,
                    full_frame: None,
                    recovery_of_transaction: None,
                    selection: None,
                },
            )
            .expect("interactive root accepted");
        drain_ready_events(&session, 1);

        let receipt = session
            .hit_test_handle(1, 0, None)
            .expect("hit-test query")
            .expect("child hit receipt");
        assert_eq!(receipt.target.node, "9002");
        assert_eq!(receipt.owner.node, "9001");
        assert_eq!(receipt.column, 1);
        assert_eq!(receipt.row, 0);
        assert_eq!(receipt.layer, "content");
        assert!(!receipt.captured);
    }

    #[test]
    fn native_pointer_miss_keeps_the_hit_authority_presence_witness() {
        let session = NativeSession::with_event_limit(2);
        session
            .commit_with_context_handle(
                &interactive_root_batch(1),
                super::NativeCommitContext {
                    session_generation: String::from("9"),
                    scene_revision: String::from("4"),
                    root_epoch: String::from("2"),
                    columns: 80,
                    rows: 24,
                    frame: None,
                    unicode_profile: None,
                    style_states: None,
                    target_bindings: Some(vec![
                        super::NativeTargetBinding {
                            public_node: String::from("9001"),
                            native_node: String::from("1"),
                            generation: String::from("1"),
                        },
                        super::NativeTargetBinding {
                            public_node: String::from("9002"),
                            native_node: String::from("2"),
                            generation: String::from("1"),
                        },
                    ]),
                    overlays: None,
                    color_depth: None,
                    no_color: None,
                    profile: None,
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: None,
                    full_frame: None,
                    recovery_of_transaction: None,
                    selection: None,
                },
            )
            .expect("interactive root accepted");
        drain_ready_events(&session, 1);

        assert_eq!(session.feed_input_handle(b"\x1b[<0;11;11M").expect("pointer input"), 1);
        let drain = drain_ready_input(&session, 1);
        assert!(drain.events[0].hit_test_present);
        assert!(drain.events[0].hit_test.is_none());
    }

    #[test]
    fn applied_geometry_tracks_replacement_generation() {
        let session = NativeSession::with_event_limit(2);
        let context = |generation: &str| super::NativeCommitContext {
            session_generation: String::from("9"),
            scene_revision: String::from("4"),
            root_epoch: String::from("2"),
            columns: 80,
            rows: 24,
            frame: None,
            unicode_profile: None,
            style_states: None,
            target_bindings: Some(vec![super::NativeTargetBinding {
                public_node: String::from("9001"),
                native_node: String::from("1"),
                generation: String::from(generation),
            }]),
            overlays: None,
            color_depth: None,
            no_color: None,
            profile: None,
            capability_snapshot: None,
            reduced_motion: None,
            modes: None,
            full_frame: None,
            recovery_of_transaction: None,
            selection: None,
        };
        session
            .commit_with_context_handle(&root_batch(1), context("1"))
            .expect("initial root accepted");
        drain_ready_events(&session, 1);
        session
            .commit_with_context_handle(&replacement_root_batch(2, 2), context("2"))
            .expect("replacement root accepted");
        let events = drain_ready_events(&session, 1);
        let applied = events[0].applied.as_ref().expect("replacement witness");
        let root = applied
            .geometry
            .placements
            .iter()
            .find(|placement| placement.node == "9001")
            .expect("replacement public root geometry");
        assert_eq!(root.native_node, "1");
        assert_eq!(root.generation, "2");
    }

    #[test]
    fn input_and_resize_share_the_bounded_native_event_boundary() {
        let session = NativeSession::with_event_limit(4);

        assert_eq!(session.feed_input_handle(b"\x1b[A").expect("arrow input"), 1);
        assert_eq!(session.feed_input_handle(b"\x1b[<0;2;3M").expect("mouse input"), 1);
        let resize = session.resize_handle(100, 30).expect("resize input");
        assert_eq!(resize.columns, 100);
        assert_eq!(resize.rows, 30);
        assert_eq!(session.pending_input_events_handle().expect("pending input"), 3);

        let encoded = drain_ready_input(&session, 3).bytes;
        let batch = EventBatch::decode(&encoded).expect("protocol event batch");
        assert_eq!(batch.events().len(), 3);
        assert!(matches!(batch.events()[0], SemanticEvent::Key { .. }));
        assert!(matches!(batch.events()[1], SemanticEvent::Pointer { target: None, .. }));
        assert!(matches!(batch.events()[2], SemanticEvent::Resize { columns: 100, rows: 30, .. }));
        assert_eq!(session.pending_input_events_handle().expect("empty input"), 0);
    }

    #[test]
    fn explicit_deadline_advance_flushes_a_lone_escape_without_fabricating_bytes() {
        let session = NativeSession::with_event_limit(4);

        assert_eq!(session.feed_input_handle(b"\x1b").expect("escape input"), 0);
        let deadline = session.pending_input_deadline_handle().expect("escape deadline");
        assert!(deadline.pending);
        assert_eq!(session.feed_input_handle(b"").expect("empty input"), 0);
        assert_eq!(session.advance_input_handle("0").expect("stale timeout").count, 0);
        assert_eq!(
            session
                .advance_input_handle(&deadline.generation.to_string())
                .expect("escape timeout")
                .count,
            1
        );

        let drain = drain_ready_input(&session, 1);
        let batch = EventBatch::decode(&drain.bytes).expect("escape event batch");
        assert_eq!(batch.events().len(), 1);
        assert!(matches!(batch.events()[0], SemanticEvent::Key { .. }));
    }

    #[test]
    fn mixed_input_provenance_tracks_native_event_sequences_across_bounded_drains() {
        let session = NativeSession::with_event_limit(8);
        session
            .commit_with_context_handle(
                &root_batch(1),
                super::NativeCommitContext {
                    session_generation: String::from("7"),
                    scene_revision: String::from("9"),
                    root_epoch: String::from("4"),
                    columns: 100,
                    rows: 30,
                    frame: None,
                    unicode_profile: None,
                    style_states: None,
                    target_bindings: None,
                    overlays: None,
                    color_depth: None,
                    no_color: None,
                    profile: None,
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: None,
                    full_frame: None,
                    recovery_of_transaction: None,
                    selection: None,
                },
            )
            .expect("contextual root accepted");
        drain_ready_events(&session, 1);
        let key_admission = session.feed_input_with_admission_handle(b"\x1b[A").expect("key input");
        assert_eq!(key_admission.count, 1);
        assert_eq!(key_admission.admission_id.as_deref(), Some("1"));
        session.resize_handle(100, 30).expect("resize input");
        let text_admission = session.feed_input_with_admission_handle(b"x").expect("text input");
        assert_eq!(text_admission.count, 1);
        assert_eq!(text_admission.admission_id.as_deref(), Some("3"));

        let first = drain_ready_input(&session, 2);
        let first_batch = EventBatch::decode(&first.bytes).expect("first event batch");
        assert_eq!(first_batch.events().len(), 2);
        assert_eq!(first.admissions.len(), 2);
        assert_eq!(
            first.admissions.iter().map(|admission| admission.sequence.clone()).collect::<Vec<_>>(),
            first_batch
                .events()
                .iter()
                .map(|event| event.sequence().get().to_string())
                .collect::<Vec<_>>()
        );
        assert_eq!(
            first
                .admissions
                .iter()
                .map(|admission| admission.admission_id.as_deref())
                .collect::<Vec<_>>(),
            [Some("1"), Some("2")]
        );
        assert!(first.admissions.iter().all(|admission| {
            admission.transaction == "1"
                && admission.scene_revision == "9"
                && admission.root_epoch == "4"
        }));

        wait_for_ready_input_count(&session, 1);
        let second =
            session.drain_input_events_with_provenance_handle(2).expect("second bounded drain");
        let second_batch = EventBatch::decode(&second.bytes).expect("second event batch");
        assert!(second_batch.events().is_empty());
        assert_eq!(second.admissions.len(), 1);
        assert_eq!(second.events.len(), 1);
        assert_eq!(second.events[0].sequence, second.admissions[0].sequence);
        assert_eq!(second.events[0].kind, "text");
        assert_eq!(second.admissions[0].admission_id.as_deref(), Some("3"));
        assert_eq!(session.pending_input_events_handle().expect("empty input"), 0);
    }

    #[test]
    fn native_provenance_drain_preserves_rich_terminal_records() {
        let session = NativeSession::with_event_limit(16);

        assert_eq!(session.feed_input_handle(b"x").expect("text input"), 1);
        assert_eq!(session.feed_input_handle(b"\x1b[200~draft\x1b[201~").expect("paste input"), 1);
        assert_eq!(session.feed_input_handle(b"\x1b[1;2R").expect("reply input"), 1);
        assert_eq!(session.feed_input_handle(b"\x1b[1;17A").expect("control input"), 1);
        assert_eq!(session.feed_input_handle(b"\xff").expect("parser error input"), 1);
        assert_eq!(session.signal_handle("suspend").expect("signal input").count, 1);
        assert_eq!(
            session
                .composition_handle("start", String::from("かな"), 2)
                .expect("composition input")
                .count,
            1
        );
        assert_eq!(session.eof_handle().expect("EOF input").count, 2);

        let drain = drain_ready_input(&session, 9);
        assert_eq!(drain.admissions.len(), 9);
        assert_eq!(
            drain.events.iter().map(|event| event.kind.as_str()).collect::<Vec<_>>(),
            [
                "text",
                "paste",
                "reply",
                "control",
                "error",
                "signal",
                "composition",
                "composition",
                "eof",
            ]
        );
        assert_eq!(drain.events[0].text.as_deref(), Some("x"));
        assert_eq!(drain.events[1].text.as_deref(), Some("draft"));
        assert_eq!(drain.events[2].reply_kind.as_deref(), Some("csi"));
        assert_eq!(drain.events[2].command.as_deref(), Some("R"));
        assert_eq!(drain.events[3].control_kind.as_deref(), Some("csi"));
        assert_eq!(drain.events[4].error_code.as_deref(), Some("SYTUI_INPUT_MALFORMED_UTF8"));
        assert_eq!(drain.events[5].signal.as_deref(), Some("suspend"));
        assert_eq!(drain.events[6].composition.as_deref(), Some("start"));
        assert_eq!(drain.events[7].composition.as_deref(), Some("cancel"));
        assert_eq!(drain.events[8].kind, "eof");
        assert_eq!(
            drain.events.iter().map(|event| event.sequence.as_str()).collect::<Vec<_>>(),
            ["1", "2", "3", "4", "5", "6", "7", "8", "9"]
        );
    }

    #[test]
    fn native_provenance_drain_preserves_protocol_key_pointer_focus_and_resize_metadata() {
        let session = NativeSession::with_event_limit(8);
        let bytes = b"\x1b[1;5A\x1b[97:65:99;6:2u\x1b[<0;2;1M\x1b[I\x1b[8;30;100t";
        assert_eq!(session.feed_input_handle(bytes).expect("rich protocol input"), 5);

        let drain = drain_ready_input(&session, 5);
        assert_eq!(
            drain.events.iter().map(|event| event.kind.as_str()).collect::<Vec<_>>(),
            ["key", "key", "mouse", "focus", "resize"]
        );
        assert_eq!(drain.events[0].key.as_deref(), Some("ArrowUp"));
        assert_eq!(drain.events[0].modifiers.as_deref(), Some([String::from("ctrl")].as_slice()));
        assert_eq!(drain.events[0].event_type.as_deref(), Some("press"));
        assert_eq!(drain.events[1].key.as_deref(), Some("a"));
        assert_eq!(
            drain.events[1].modifiers.as_deref(),
            Some([String::from("shift"), String::from("ctrl")].as_slice())
        );
        assert_eq!(drain.events[1].event_type.as_deref(), Some("repeat"));
        assert_eq!(drain.events[1].shifted_key.as_deref(), Some("A"));
        assert_eq!(drain.events[1].base_layout_key.as_deref(), Some("c"));
        assert_eq!(drain.events[2].action.as_deref(), Some("press"));
        assert_eq!(drain.events[2].button.as_deref(), Some("primary"));
        assert_eq!(drain.events[2].column, Some(1));
        assert_eq!(drain.events[2].row, Some(0));
        assert_eq!(drain.events[3].focused, Some(true));
        assert_eq!(drain.events[4].columns, Some(100));
        assert_eq!(drain.events[4].rows, Some(30));
    }

    #[test]
    fn native_signal_boundary_accepts_public_signals_and_rejects_continue() {
        let session = NativeSession::with_event_limit(8);
        for signal in ["interrupt", "terminate", "quit", "hangup", "suspend", "window-change"] {
            assert_eq!(session.signal_handle(signal).expect("supported signal").count, 1);
        }
        assert!(session.signal_handle("continue").is_err());

        let drain = drain_ready_input(&session, 6);
        assert_eq!(
            drain.events.iter().map(|event| event.signal.as_deref()).collect::<Vec<_>>(),
            [
                Some("interrupt"),
                Some("terminate"),
                Some("quit"),
                Some("hangup"),
                Some("suspend"),
                Some("window-change"),
            ]
        );
    }

    #[test]
    fn input_completion_error_is_consumed_once_before_later_records() {
        let session = NativeSession::with_event_limit(4);
        session
            .enqueue_input_error_for_test(BindingError::invalid_input("input completion failed"));
        session.feed_input_handle(b"x").expect("later input is admitted");
        wait_for_ready_input_count(&session, 2);

        let error = session
            .drain_input_events_with_provenance_handle(2)
            .expect_err("leading input completion error is reported");
        assert_eq!(error.message(), "input completion failed");
        assert_eq!(session.pending_ready_input_events_handle().expect("later input remains"), 1);

        let drain = drain_ready_input(&session, 1);
        assert_eq!(drain.events[0].kind, "text");
        assert_eq!(session.pending_ready_input_events_handle().expect("error consumed once"), 0);
    }

    #[test]
    fn disposal_reports_incomplete_while_worker_is_waiting_on_render() {
        let hook = super::RenderDelayHook::new();
        let session =
            Arc::new(NativeSession::with_event_limit_and_render_hook(2, Arc::clone(&hook)));
        session.commit_handle(&interactive_root_batch(1)).expect("commit accepted");
        hook.entered.wait();

        let (finished_sender, finished_receiver) = std::sync::mpsc::sync_channel(1);
        let dispose_session = Arc::clone(&session);
        let disposer = std::thread::spawn(move || {
            finished_sender.send(dispose_session.dispose_handle()).expect("disposal completion");
        });
        let error = finished_receiver
            .recv()
            .expect("bounded disposal result")
            .expect_err("disposal must report incomplete worker quiescence");
        assert_eq!(
            error.message(),
            "native session worker did not quiesce before the shutdown deadline"
        );
        assert!(!session.is_disposed_handle().expect("incomplete disposal state"));

        hook.release.wait();
        disposer.join().expect("disposal thread does not panic");
        session.dispose_handle().expect("retry after worker quiescence");
        assert!(session.is_disposed_handle().expect("disposed state"));
    }

    #[test]
    fn stalled_output_orders_restoration_and_replacement_without_late_output() {
        let _physical_terminal = NativeSession::lock_physical_terminal_test();
        let output_hook = super::OutputDelayHook::new();
        let restoration_hook = super::RestorationHook::new();
        let session = Arc::new(NativeSession::with_event_limit_and_stalled_output(
            2,
            Arc::clone(&output_hook),
            Arc::clone(&restoration_hook),
        ));
        session.commit_handle(&interactive_root_batch(1)).expect("commit accepted");
        output_hook.entered.wait();

        let (finished_sender, finished_receiver) = std::sync::mpsc::sync_channel(1);
        let dispose_session = Arc::clone(&session);
        let disposer = std::thread::spawn(move || {
            finished_sender.send(dispose_session.dispose_handle()).expect("disposal completion");
        });
        let error = finished_receiver
            .recv()
            .expect("bounded disposal result")
            .expect_err("stalled output must defer disposal completion");
        assert_eq!(
            error.message(),
            "native session worker did not quiesce before the shutdown deadline"
        );
        assert!(!session.is_disposed_handle().expect("incomplete disposal state"));
        assert!(
            restoration_hook.armed.load(Ordering::Acquire),
            "restoration must not begin while the output writer is stalled"
        );
        assert!(!restoration_hook.requested.load(Ordering::Acquire));
        let attempted_output = output_hook.transcript();
        assert!(!attempted_output.is_empty(), "the stalled frame should have a write attempt");
        assert!(!attempted_output[0].is_empty(), "the stalled frame should contain bytes");

        output_hook.release.wait();
        let (retry_sender, retry_receiver) = std::sync::mpsc::sync_channel(1);
        let retry_session = Arc::clone(&session);
        let retry = std::thread::spawn(move || {
            retry_sender.send(retry_session.dispose_handle()).expect("retry completion");
        });
        restoration_hook.entered.wait();
        assert!(restoration_hook.requested.load(Ordering::Acquire));
        assert!(!session.is_disposed_handle().expect("restoration is still pending"));
        let quiesced_output = output_hook.transcript();
        assert!(quiesced_output.len() >= attempted_output.len());
        let error = retry_receiver
            .recv()
            .expect("restoration timeout result")
            .expect_err("restoration timeout must remain observable");
        assert_eq!(
            error.message(),
            "native terminal restoration did not complete before the shutdown deadline"
        );
        restoration_hook.release.wait();
        retry.join().expect("retry thread does not panic");
        assert_eq!(output_hook.transcript(), quiesced_output);

        session.dispose_handle().expect("retry after restoration completion");
        assert!(session.is_disposed_handle().expect("disposed state"));
        let replacement = NativeSession::with_event_limit_and_physical_terminal(2);
        replacement
            .commit_handle(&root_batch(2))
            .expect("terminal ownership hands off after restoration");
        replacement.dispose_handle().expect("replacement disposal");
        assert_eq!(output_hook.transcript(), quiesced_output);
        disposer.join().expect("disposal thread does not panic");
    }

    #[test]
    fn partial_output_failure_requires_a_full_repaint_before_incremental_work() {
        let output_failure_hook =
            Arc::new(super::OutputFailureHook { armed: AtomicBool::new(false) });
        let session = NativeSession::with_event_limit_and_output_failure_hook(
            2,
            Arc::clone(&output_failure_hook),
        );
        session.commit_handle(&root_batch(1)).expect("root commit accepted");
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).expect("root output");

        output_failure_hook.armed.store(true, Ordering::Release);
        session.commit_handle(&child_batch(2)).expect("incremental commit accepted");
        wait_for_ready_events(&session);

        let error = session.drain_events_handle(1).expect_err("partial output must be reported");
        assert_eq!(error.kind(), BindingErrorKind::InvalidState);
        assert_eq!(
            session.failed_commit_transaction_handle().expect("failed transaction witness"),
            Some(String::from("2"))
        );
        assert_eq!(
            session
                .output_recovery_transaction_handle()
                .expect("live recovery transaction witness"),
            Some(String::from("2"))
        );
        assert_eq!(
            session
                .failed_commit_transaction_handle()
                .expect("failed transaction witness is one-shot"),
            None
        );
        assert!(session.output_desynchronized_for_test());
        assert_eq!(
            session.commit_handle(&batch(2)).expect_err("desynchronized session fails closed"),
            BindingError::invalid_state(
                "native terminal output is desynchronized; submit a full-frame recovery commit",
            )
        );
        assert!(session.drain_output_handle(1).is_err());

        session
            .commit_with_context_handle(
                &child_batch(3),
                super::NativeCommitContext {
                    session_generation: String::from("1"),
                    scene_revision: String::from("3"),
                    root_epoch: String::from("0"),
                    columns: 80,
                    rows: 24,
                    frame: None,
                    unicode_profile: None,
                    style_states: None,
                    target_bindings: None,
                    overlays: None,
                    color_depth: None,
                    no_color: None,
                    profile: Some(super::NativeOutputProfile {
                        kind: String::from("ansi"),
                        name: None,
                        color_depth: None,
                        no_color: None,
                        osc8: None,
                    }),
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: Some(super::NativeTerminalModes {
                        alternate_screen: false,
                        bracketed_paste: false,
                        cursor: true,
                        mouse: false,
                    }),
                    full_frame: Some(true),
                    recovery_of_transaction: Some(String::from("2")),
                    selection: None,
                },
            )
            .expect("full-frame recovery commit accepted");
        let recovered = drain_ready_events(&session, 1);
        assert_eq!(recovered[0].transaction, "3");
        assert_eq!(
            session
                .output_recovery_transaction_handle()
                .expect("recovery transaction clears after apply"),
            None
        );
        assert!(!session.output_desynchronized_for_test());
        assert!(
            session
                .drain_output_handle(u32::MAX)
                .expect("recovery output")
                .starts_with(b"\x1b[2J\x1b[H")
        );

        session.commit_handle(&update_child_batch(4)).expect("incremental work resumes");
        assert_eq!(drain_ready_events(&session, 1)[0].transaction, "4");
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "Recovery ordering assertions keep the terminal and completion transitions visible."
    )]
    fn recovery_is_linked_to_the_failed_transaction_and_skips_unlinked_queued_frames() {
        let render_delay_hook = super::RenderDelayHook::new();
        render_delay_hook.armed.store(false, Ordering::Release);
        let output_failure_hook =
            Arc::new(super::OutputFailureHook { armed: AtomicBool::new(false) });
        let session = NativeSession::with_event_limit_and_render_and_output_failure_hooks(
            8,
            Arc::clone(&render_delay_hook),
            Arc::clone(&output_failure_hook),
        );
        session.commit_handle(&root_batch(1)).expect("root commit accepted");
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).expect("root output");

        render_delay_hook.armed.store(true, Ordering::Release);
        output_failure_hook.armed.store(true, Ordering::Release);
        session.commit_handle(&child_batch(2)).expect("failing commit accepted");
        render_delay_hook.entered.wait();
        session
            .commit_with_context_handle(
                &update_child_batch(3),
                super::NativeCommitContext {
                    session_generation: String::from("1"),
                    scene_revision: String::from("3"),
                    root_epoch: String::from("0"),
                    columns: 80,
                    rows: 24,
                    frame: None,
                    unicode_profile: None,
                    style_states: None,
                    target_bindings: None,
                    overlays: None,
                    color_depth: None,
                    no_color: None,
                    profile: None,
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: None,
                    full_frame: Some(true),
                    recovery_of_transaction: None,
                    selection: None,
                },
            )
            .expect("queued full frame accepted before failure");
        render_delay_hook.release.wait();

        wait_for_ready_events(&session);
        session.drain_events_handle(1).expect_err("partial output failure");
        assert_eq!(session.pending_ready_events_handle().expect("ready events"), 0);
        assert_eq!(session.pending_events_handle().expect("queued frame"), 1);

        let wrong_recovery = session
            .commit_with_context_handle(
                &child_batch(4),
                super::NativeCommitContext {
                    session_generation: String::from("1"),
                    scene_revision: String::from("4"),
                    root_epoch: String::from("0"),
                    columns: 80,
                    rows: 24,
                    frame: None,
                    unicode_profile: None,
                    style_states: None,
                    target_bindings: None,
                    overlays: None,
                    color_depth: None,
                    no_color: None,
                    profile: None,
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: None,
                    full_frame: Some(true),
                    recovery_of_transaction: Some(String::from("999")),
                    selection: None,
                },
            )
            .expect_err("recovery must name the failed transaction");
        assert_eq!(
            wrong_recovery,
            BindingError::invalid_state(
                "native terminal output is desynchronized; submit a full-frame recovery commit",
            )
        );

        session
            .commit_with_context_handle(
                &child_batch(4),
                super::NativeCommitContext {
                    session_generation: String::from("1"),
                    scene_revision: String::from("4"),
                    root_epoch: String::from("0"),
                    columns: 80,
                    rows: 24,
                    frame: None,
                    unicode_profile: None,
                    style_states: None,
                    target_bindings: None,
                    overlays: None,
                    color_depth: None,
                    no_color: None,
                    profile: None,
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: None,
                    full_frame: Some(true),
                    recovery_of_transaction: Some(String::from("2")),
                    selection: None,
                },
            )
            .expect("linked recovery accepted");
        assert_eq!(drain_ready_events(&session, 1)[0].transaction, "4");
        session.drain_output_handle(u32::MAX).expect("recovery output");
        assert!(!session.output_desynchronized_for_test());

        wait_for_ready_events(&session);
        let stale_error =
            session.drain_events_handle(1).expect_err("stale queued frame is cancelled");
        assert_eq!(stale_error.kind(), BindingErrorKind::InvalidState);
        assert_eq!(
            session.failed_commit_transaction_handle().expect("stale transaction witness"),
            Some(String::from("3"))
        );
    }

    #[test]
    fn output_failure_keeps_queued_controls_behind_the_recovery_barrier() {
        let render_delay_hook = super::RenderDelayHook::new();
        let output_failure_hook =
            Arc::new(super::OutputFailureHook { armed: AtomicBool::new(false) });
        let session = NativeSession::with_event_limit_and_render_and_output_failure_hooks(
            4,
            Arc::clone(&render_delay_hook),
            Arc::clone(&output_failure_hook),
        );
        session.commit_handle(&root_batch(1)).expect("root commit accepted");
        render_delay_hook.entered.wait();
        render_delay_hook.release.wait();
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).expect("root output");

        render_delay_hook.armed.store(true, Ordering::Release);
        output_failure_hook.armed.store(true, Ordering::Release);
        session.commit_handle(&child_batch(2)).expect("failing commit accepted");
        render_delay_hook.entered.wait();

        session.feed_input_handle(b"x").expect("queued input accepted");
        session.resize_handle(40, 10).expect("queued resize accepted");
        session.commit_handle(&batch(3)).expect("queued commit accepted");
        render_delay_hook.release.wait();

        wait_for_ready_events(&session);
        assert_eq!(
            session.drain_events_handle(1).expect_err("output failure remains observable").kind(),
            BindingErrorKind::InvalidState
        );
        assert_eq!(session.pending_events_handle().expect("queued commit count"), 1);
        assert_eq!(session.pending_input_events_handle().expect("queued input count"), 2);
        assert_eq!(
            session.pending_ready_input_events_handle().expect("recovery hides input completions"),
            0
        );

        assert_recovery_rejects_input_and_controls(&session);

        session
            .commit_with_context_handle(&child_batch(4), full_frame_context("4", "1", 40, 10))
            .expect("full-frame recovery accepted");
        let recovery = drain_ready_events(&session, 1);
        assert_eq!(recovery[0].transaction, "4");
        assert_eq!(
            recovery[0].applied.as_ref().map(|applied| (
                applied.transaction.as_str(),
                applied.columns,
                applied.rows
            )),
            Some(("4", 40, 10))
        );
        assert!(!session.output_desynchronized_for_test());
        session.drain_output_handle(u32::MAX).expect("recovery output");

        wait_for_ready_events(&session);
        let queued_error =
            session.drain_events_handle(1).expect_err("stale queued commit is cancelled");
        assert_eq!(queued_error.kind(), BindingErrorKind::InvalidState);
        assert_eq!(
            session.failed_commit_transaction_handle().expect("queued failure transaction"),
            Some(String::from("3"))
        );
        let input = drain_ready_input(&session, 2);
        assert_eq!(
            input.events.iter().map(|event| event.kind.as_str()).collect::<Vec<_>>(),
            ["text", "resize"]
        );
        assert!(input.admissions.iter().all(|admission| {
            admission.transaction == "4"
                && admission.scene_revision == "4"
                && admission.root_epoch == "1"
        }));
        assert_eq!(session.feed_input_handle(b"y").expect("input resumes after recovery"), 1);
    }

    #[test]
    fn recovery_successor_batch_refreshes_later_input_provenance_and_targets() {
        let render_delay_hook = super::RenderDelayHook::new();
        render_delay_hook.armed.store(false, Ordering::Release);
        let output_failure_hook =
            Arc::new(super::OutputFailureHook { armed: AtomicBool::new(false) });
        let session = NativeSession::with_event_limit_and_render_and_output_failure_hooks(
            8,
            Arc::clone(&render_delay_hook),
            Arc::clone(&output_failure_hook),
        );
        session
            .commit_handle(&interactive_root_batch(1))
            .expect("initial interactive root accepted");
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).expect("initial output");

        render_delay_hook.armed.store(true, Ordering::Release);
        output_failure_hook.armed.store(true, Ordering::Release);
        session.commit_handle(&update_child_batch(2)).expect("failing commit accepted");
        render_delay_hook.entered.wait();

        let mut successor_context = full_frame_context("3", "1", 40, 10);
        successor_context.full_frame = None;
        successor_context.recovery_of_transaction = None;
        successor_context.target_bindings = Some(vec![super::NativeTargetBinding {
            public_node: String::from("9001"),
            native_node: String::from("2"),
            generation: String::from("2"),
        }]);
        session
            .commit_with_context_handle(&replacement_child_batch(3, 2), successor_context)
            .expect("successor commit accepted");
        session.feed_input_handle(b"\x1b[<0;2;1M").expect("queued pointer input accepted");
        session.resize_handle(40, 10).expect("queued resize accepted");
        render_delay_hook.release.wait();

        wait_for_ready_events(&session);
        session.drain_events_handle(1).expect_err("failing output remains observable");
        let mut recovery_context = full_frame_context("4", "1", 40, 10);
        recovery_context.target_bindings = Some(vec![super::NativeTargetBinding {
            public_node: String::from("9001"),
            native_node: String::from("2"),
            generation: String::from("1"),
        }]);
        session
            .commit_with_context_handle(&update_child_batch(4), recovery_context)
            .expect("recovery commit accepted");

        let recovery = drain_ready_events(&session, 1);
        assert_eq!(recovery[0].transaction, "4");
        wait_for_ready_events(&session);
        let stale_error = session.drain_events_handle(1).expect_err("stale successor is cancelled");
        assert_eq!(stale_error.kind(), BindingErrorKind::InvalidState);
        assert_eq!(
            session.failed_commit_transaction_handle().expect("stale transaction witness"),
            Some(String::from("3"))
        );

        let input = drain_ready_input(&session, 2);
        assert_eq!(
            input.events.iter().map(|event| event.kind.as_str()).collect::<Vec<_>>(),
            ["mouse", "resize"]
        );
        assert!(input.admissions.iter().all(|admission| {
            admission.transaction == "4"
                && admission.scene_revision == "4"
                && admission.root_epoch == "1"
        }));
        assert_eq!(
            input.events[0].target.as_ref().map(|target| target.generation.as_str()),
            Some("1")
        );
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "Stale successor assertions keep output, runtime, and recovery evidence together."
    )]
    fn stale_successor_is_cancelled_before_output_engine_or_input_target_mutation() {
        let render_delay_hook = super::RenderDelayHook::new();
        render_delay_hook.armed.store(false, Ordering::Release);
        let output_failure_hook =
            Arc::new(super::OutputFailureHook { armed: AtomicBool::new(false) });
        let session = NativeSession::with_event_limit_and_headless_render_and_output_failure_hooks(
            8,
            Arc::clone(&render_delay_hook),
            Arc::clone(&output_failure_hook),
        );
        session
            .commit_handle(&interactive_root_batch(1))
            .expect("initial interactive root accepted");
        drain_ready_events(&session, 1);
        assert!(
            !session.drain_output_handle(u32::MAX).expect("initial output").is_empty(),
            "initial commit should emit output"
        );

        render_delay_hook.armed.store(true, Ordering::Release);
        output_failure_hook.armed.store(true, Ordering::Release);
        session.commit_handle(&update_child_batch(2)).expect("failing commit accepted");
        render_delay_hook.entered.wait();

        let mut successor_context = full_frame_context("3", "1", 40, 10);
        successor_context.full_frame = None;
        successor_context.recovery_of_transaction = None;
        session
            .commit_with_context_handle(&replacement_child_batch(3, 2), successor_context)
            .expect("successor commit accepted");
        render_delay_hook.release.wait();

        wait_for_ready_events(&session);
        session.drain_events_handle(1).expect_err("failing output remains observable");
        assert_eq!(session.pending_output_handle().expect("failed output is drained"), 0);

        output_failure_hook.armed.store(false, Ordering::Release);
        let mut recovery_context = full_frame_context("4", "1", 40, 10);
        recovery_context.target_bindings = Some(vec![
            super::NativeTargetBinding {
                public_node: String::from("9001"),
                native_node: String::from("2"),
                generation: String::from("1"),
            },
            super::NativeTargetBinding {
                public_node: String::from("9003"),
                native_node: String::from("3"),
                generation: String::from("2"),
            },
        ]);
        session
            .commit_with_context_handle(&recovery_child_batch(4), recovery_context)
            .expect("linked recovery accepted");

        let recovery = drain_ready_events(&session, 1);
        assert_eq!(recovery[0].transaction, "4");
        let applied = session
            .last_applied_commit_handle()
            .expect("recovered commit witness")
            .expect("recovered commit");
        assert_eq!(applied.transaction, "4");
        assert_eq!(applied.scene_revision, "4");
        assert_eq!(applied.geometry.witness.transaction, "4");
        assert_eq!(applied.geometry.witness.scene_revision, "4");
        let recovered_target = applied
            .geometry
            .placements
            .iter()
            .find(|placement| placement.node == "9003")
            .expect("recovered target geometry");
        assert_eq!(recovered_target.generation, "2");
        assert_eq!(session.last_frame_revision_handle().expect("recovery revision"), Some(2));
        let recovery_output = session.drain_output_handle(u32::MAX).expect("recovery output");
        assert!(
            String::from_utf8_lossy(&recovery_output).contains("recover"),
            "recovery should emit the recovered frame"
        );

        wait_for_ready_events(&session);
        let stale_error = session.drain_events_handle(1).expect_err("stale successor is cancelled");
        assert_eq!(stale_error.kind(), BindingErrorKind::InvalidState);
        assert_eq!(
            stale_error.message(),
            "native commit is stale after a newer commit was applied; submit a new commit"
        );
        assert_eq!(
            session.failed_commit_transaction_handle().expect("stale transaction witness"),
            Some(String::from("3"))
        );
        assert_eq!(session.last_frame_revision_handle().expect("stale revision"), Some(2));
        assert_eq!(session.pending_output_handle().expect("stale output is absent"), 0);

        session
            .feed_input_handle(b"\x1b[<0;2;1M")
            .expect("input admitted after stale cancellation");
        let input = drain_ready_input(&session, 1);
        assert_eq!(input.events[0].kind, "mouse");
        let target = input.events[0].target.as_ref().expect("recovered runtime target");
        assert_eq!(target.node, "9001");
        assert_eq!(target.generation, "1");

        let mut next_context = full_frame_context("5", "1", 40, 10);
        next_context.full_frame = None;
        next_context.recovery_of_transaction = None;
        session
            .commit_with_context_handle(&update_child_batch(5), next_context)
            .expect("next commit uses the recovered engine");
        let next = drain_ready_events(&session, 1);
        assert_eq!(next[0].transaction, "5");
        let applied = session
            .last_applied_commit_handle()
            .expect("next commit witness")
            .expect("next commit applied");
        assert_eq!(applied.transaction, "5");
        assert_eq!(applied.scene_revision, "5");
        assert_eq!(session.last_frame_revision_handle().expect("next revision"), Some(3));
        let next_output = session.drain_output_handle(u32::MAX).expect("next output");
        assert!(String::from_utf8_lossy(&next_output).contains("updated"));
    }

    #[test]
    fn failed_full_repaint_keeps_the_native_session_failed_closed() {
        let output_failure_hook =
            Arc::new(super::OutputFailureHook { armed: AtomicBool::new(false) });
        let session = NativeSession::with_event_limit_and_output_failure_hook(
            2,
            Arc::clone(&output_failure_hook),
        );
        session.commit_handle(&root_batch(1)).expect("root commit accepted");
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).expect("root output");

        output_failure_hook.armed.store(true, Ordering::Release);
        session.commit_handle(&child_batch(2)).expect("incremental commit accepted");
        wait_for_ready_events(&session);
        session.drain_events_handle(1).expect_err("initial output failure");

        output_failure_hook.armed.store(true, Ordering::Release);
        session
            .commit_with_context_handle(
                &child_batch(3),
                super::NativeCommitContext {
                    session_generation: String::from("1"),
                    scene_revision: String::from("3"),
                    root_epoch: String::from("0"),
                    columns: 80,
                    rows: 24,
                    frame: None,
                    unicode_profile: None,
                    style_states: None,
                    target_bindings: None,
                    overlays: None,
                    color_depth: None,
                    no_color: None,
                    profile: Some(super::NativeOutputProfile {
                        kind: String::from("ansi"),
                        name: None,
                        color_depth: None,
                        no_color: None,
                        osc8: None,
                    }),
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: Some(super::NativeTerminalModes {
                        alternate_screen: false,
                        bracketed_paste: false,
                        cursor: true,
                        mouse: false,
                    }),
                    full_frame: Some(true),
                    recovery_of_transaction: Some(String::from("2")),
                    selection: None,
                },
            )
            .expect("full-frame recovery commit accepted");
        wait_for_ready_events(&session);
        let recovery_error =
            session.drain_events_handle(1).expect_err("failed recovery remains observable");
        assert_eq!(recovery_error.kind(), BindingErrorKind::InvalidState);
        assert!(
            !session
                .failed_commit_requires_recovery_handle()
                .expect("failed full-frame recovery state")
        );
        assert!(session.output_desynchronized_for_test());
        assert_eq!(session.pending_events_handle().expect("failed recovery clears queued work"), 0);
        assert_eq!(
            session
                .commit_with_context_handle(
                    &child_batch(4),
                    super::NativeCommitContext {
                        session_generation: String::from("1"),
                        scene_revision: String::from("4"),
                        root_epoch: String::from("0"),
                        columns: 80,
                        rows: 24,
                        frame: None,
                        unicode_profile: None,
                        style_states: None,
                        target_bindings: None,
                        overlays: None,
                        color_depth: None,
                        no_color: None,
                        profile: Some(super::NativeOutputProfile {
                            kind: String::from("ansi"),
                            name: None,
                            color_depth: None,
                            no_color: None,
                            osc8: None,
                        }),
                        capability_snapshot: None,
                        reduced_motion: None,
                        modes: Some(super::NativeTerminalModes {
                            alternate_screen: false,
                            bracketed_paste: false,
                            cursor: true,
                            mouse: false,
                        }),
                        full_frame: Some(true),
                        recovery_of_transaction: Some(String::from("2")),
                        selection: None,
                    },
                )
                .expect_err("failed recovery must fail closed"),
            recovery_error
        );
    }

    #[test]
    fn failed_full_repaint_reports_completed_input_as_unavailable() {
        let output_failure_hook =
            Arc::new(super::OutputFailureHook { armed: AtomicBool::new(false) });
        let session = NativeSession::with_event_limit_and_output_failure_hook(
            4,
            Arc::clone(&output_failure_hook),
        );
        let wake_count = Arc::new(AtomicU64::new(0));
        session.replace_test_wake_handler(Arc::clone(&wake_count)).expect("wake handler installs");
        session.commit_handle(&root_batch(1)).expect("root commit accepted");
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).expect("root output");
        session.feed_input_handle(b"x").expect("input accepted");
        wait_for_ready_input_count(&session, 1);
        assert_eq!(session.pending_ready_input_events_handle().expect("input ready"), 1);

        output_failure_hook.armed.store(true, Ordering::Release);
        session.commit_handle(&child_batch(2)).expect("incremental commit accepted");
        wait_for_ready_events(&session);
        session.drain_events_handle(1).expect_err("incremental output failure");

        output_failure_hook.armed.store(true, Ordering::Release);
        session
            .commit_with_context_handle(&child_batch(3), full_frame_context("3", "0", 80, 24))
            .expect("full-frame recovery accepted");
        wait_for_ready_events(&session);
        session.drain_events_handle(1).expect_err("full-frame output failure");
        assert_eq!(
            session.pending_ready_input_events_handle().expect("input outcome is retained"),
            1
        );
        assert!(session.drain_input_events_handle(1).is_err());
        let unavailable =
            session.drain_input_events_with_provenance_handle(1).expect("canceled input outcome");
        let protocol_batch = EventBatch::decode(&unavailable.bytes).expect("empty input batch");
        assert!(protocol_batch.is_empty());
        assert_eq!(unavailable.admissions.len(), 1);
        assert_eq!(unavailable.events.len(), 1);
        assert_eq!(unavailable.events[0].sequence, "1");
        assert_eq!(unavailable.events[0].kind, "error");
        assert!(unavailable.events[0].target.is_none());
        assert_eq!(unavailable.events[0].error_code.as_deref(), Some("SYTUI_INPUT_TRUNCATED"));
        assert_eq!(unavailable.events[0].error_class.as_deref(), Some("invalid-input"));
        assert_eq!(unavailable.events[0].terminal_outcome.as_deref(), Some("unavailable"));
        assert_eq!(unavailable.events[0].retryability.as_deref(), Some("never"));
        assert_eq!(session.pending_events_handle().expect("commit failure is consumed"), 0);
        assert_eq!(session.pending_ready_input_events_handle().expect("input outcome consumed"), 0);
        assert!(wake_count.load(Ordering::Acquire) >= 3);
    }

    #[test]
    fn failed_full_repaint_orders_completed_input_before_queued_cancellations() {
        let render_delay_hook = super::RenderDelayHook::new();
        render_delay_hook.armed.store(false, Ordering::Release);
        let output_failure_hook =
            Arc::new(super::OutputFailureHook { armed: AtomicBool::new(false) });
        let session = NativeSession::with_event_limit_and_render_and_output_failure_hooks(
            8,
            Arc::clone(&render_delay_hook),
            Arc::clone(&output_failure_hook),
        );
        session.commit_handle(&root_batch(1)).expect("root commit accepted");
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).expect("root output");

        session.feed_input_handle(b"x").expect("completed input accepted");
        wait_for_ready_input_count(&session, 1);

        render_delay_hook.armed.store(true, Ordering::Release);
        output_failure_hook.armed.store(true, Ordering::Release);
        session.commit_handle(&child_batch(2)).expect("failing commit accepted");
        render_delay_hook.entered.wait();
        session.feed_input_handle(b"y").expect("queued input accepted");
        render_delay_hook.release.wait();

        wait_for_ready_events(&session);
        session.drain_events_handle(1).expect_err("initial output failure");
        assert_eq!(session.pending_ready_input_events_handle().expect("input is hidden"), 0);
        assert_eq!(session.pending_input_events_handle().expect("queued input count"), 2);

        output_failure_hook.armed.store(true, Ordering::Release);
        session
            .commit_with_context_handle(&child_batch(3), full_frame_context("3", "0", 80, 24))
            .expect("full-frame recovery accepted");
        wait_for_ready_events(&session);
        session.drain_events_handle(1).expect_err("full-frame output failure");

        let unavailable = session
            .drain_input_events_with_provenance_handle(2)
            .expect("input cancellation outcomes");
        assert_eq!(
            unavailable
                .admissions
                .iter()
                .map(|admission| admission.admission_id.as_deref())
                .collect::<Vec<_>>(),
            [Some("1"), Some("2")]
        );
        assert_eq!(
            unavailable.events.iter().map(|event| event.sequence.as_str()).collect::<Vec<_>>(),
            ["1", "2"]
        );
        assert!(unavailable.events.iter().all(|event| {
            event.kind == "error"
                && event.error_code.as_deref() == Some("SYTUI_INPUT_TRUNCATED")
                && event.terminal_outcome.as_deref() == Some("unavailable")
        }));
        assert_eq!(session.pending_ready_input_events_handle().expect("outcomes consumed"), 0);
    }

    #[test]
    fn failed_full_repaint_reports_queued_admissions_without_wedging() {
        let render_delay_hook = super::RenderDelayHook::new();
        render_delay_hook.armed.store(false, Ordering::Release);
        let output_failure_hook =
            Arc::new(super::OutputFailureHook { armed: AtomicBool::new(false) });
        let session = NativeSession::with_event_limit_and_render_and_output_failure_hooks(
            16,
            Arc::clone(&render_delay_hook),
            Arc::clone(&output_failure_hook),
        );
        session.commit_handle(&root_batch(1)).expect("root commit accepted");
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).expect("root output");

        render_delay_hook.armed.store(true, Ordering::Release);
        output_failure_hook.armed.store(true, Ordering::Release);
        session.commit_handle(&child_batch(2)).expect("failing commit accepted");
        render_delay_hook.entered.wait();
        session.feed_input_handle(b"x").expect("queued input accepted");
        session.resize_handle(40, 10).expect("queued resize accepted");
        session.commit_handle(&batch(3)).expect("queued commit accepted");
        render_delay_hook.release.wait();

        wait_for_ready_events(&session);
        let initial_error =
            session.drain_events_handle(1).expect_err("initial output failure remains observable");
        assert_eq!(initial_error.kind(), BindingErrorKind::InvalidState);
        assert_eq!(session.pending_events_handle().expect("queued commit count"), 1);
        assert_eq!(session.pending_input_events_handle().expect("queued input count"), 2);
        assert_eq!(session.pending_ready_input_events_handle().expect("input remains queued"), 0);

        output_failure_hook.armed.store(true, Ordering::Release);
        session
            .commit_with_context_handle(&child_batch(4), full_frame_context("4", "0", 40, 10))
            .expect("full-frame recovery accepted");
        wait_for_ready_events(&session);
        let recovery_error =
            session.drain_events_handle(1).expect_err("failed recovery remains observable");
        assert_eq!(recovery_error, initial_error);
        let queued_error = session
            .drain_events_handle(1)
            .expect_err("queued commit cancellation remains observable");
        assert_eq!(queued_error, initial_error);
        assert_eq!(session.pending_events_handle().expect("commit outcomes consumed"), 0);

        assert_eq!(session.pending_ready_input_events_handle().expect("input outcomes ready"), 2);
        assert!(session.drain_input_events_handle(2).is_err());
        let unavailable = session
            .drain_input_events_with_provenance_handle(2)
            .expect("queued input cancellation outcomes");
        assert_eq!(unavailable.admissions.len(), 2);
        assert_eq!(unavailable.events.len(), 2);
        assert!(unavailable.events.iter().all(|event| {
            event.kind == "error"
                && event.error_code.as_deref() == Some("SYTUI_INPUT_TRUNCATED")
                && event.terminal_outcome.as_deref() == Some("unavailable")
                && event.retryability.as_deref() == Some("never")
        }));
        assert_eq!(
            session.pending_ready_input_events_handle().expect("input outcomes consumed"),
            0
        );
    }

    #[test]
    fn successful_recovery_allows_a_later_recovery_after_another_output_failure() {
        let output_failure_hook =
            Arc::new(super::OutputFailureHook { armed: AtomicBool::new(false) });
        let session = NativeSession::with_event_limit_and_output_failure_hook(
            2,
            Arc::clone(&output_failure_hook),
        );
        session.commit_handle(&root_batch(1)).expect("root commit accepted");
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).expect("root output");

        output_failure_hook.armed.store(true, Ordering::Release);
        session.commit_handle(&child_batch(2)).expect("first incremental commit accepted");
        wait_for_ready_events(&session);
        session.drain_events_handle(1).expect_err("first output failure");
        assert!(session.output_desynchronized_for_test());

        session
            .commit_with_context_handle(
                &child_batch(3),
                super::NativeCommitContext {
                    session_generation: String::from("1"),
                    scene_revision: String::from("3"),
                    root_epoch: String::from("0"),
                    columns: 80,
                    rows: 24,
                    frame: None,
                    unicode_profile: None,
                    style_states: None,
                    target_bindings: None,
                    overlays: None,
                    color_depth: None,
                    no_color: None,
                    profile: None,
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: None,
                    full_frame: Some(true),
                    recovery_of_transaction: Some(String::from("2")),
                    selection: None,
                },
            )
            .expect("first recovery accepted");
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).expect("first recovery output");
        assert!(!session.output_desynchronized_for_test());

        output_failure_hook.armed.store(true, Ordering::Release);
        session.commit_handle(&update_child_batch(4)).expect("second incremental commit accepted");
        wait_for_ready_events(&session);
        session.drain_events_handle(1).expect_err("second output failure");
        assert!(session.output_desynchronized_for_test());

        session
            .commit_with_context_handle(
                &update_child_batch(5),
                super::NativeCommitContext {
                    session_generation: String::from("1"),
                    scene_revision: String::from("5"),
                    root_epoch: String::from("0"),
                    columns: 80,
                    rows: 24,
                    frame: None,
                    unicode_profile: None,
                    style_states: None,
                    target_bindings: None,
                    overlays: None,
                    color_depth: None,
                    no_color: None,
                    profile: None,
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: None,
                    full_frame: Some(true),
                    recovery_of_transaction: Some(String::from("4")),
                    selection: None,
                },
            )
            .expect("second recovery accepted");
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).expect("second recovery output");
        assert!(!session.output_desynchronized_for_test());
    }

    #[test]
    fn full_frame_recovery_repaints_an_empty_native_screen() {
        let output_failure_hook =
            Arc::new(super::OutputFailureHook { armed: AtomicBool::new(true) });
        let session = NativeSession::with_event_limit_and_output_failure_hook(
            2,
            Arc::clone(&output_failure_hook),
        );
        session.commit_handle(&root_batch(1)).expect("empty root commit accepted");
        wait_for_ready_events(&session);
        session.drain_events_handle(1).expect_err("initial output failure");
        assert!(session.output_desynchronized_for_test());

        session
            .commit_with_context_handle(
                &root_batch(2),
                super::NativeCommitContext {
                    session_generation: String::from("1"),
                    scene_revision: String::from("2"),
                    root_epoch: String::from("0"),
                    columns: 80,
                    rows: 24,
                    frame: None,
                    unicode_profile: None,
                    style_states: None,
                    target_bindings: None,
                    overlays: None,
                    color_depth: None,
                    no_color: None,
                    profile: Some(super::NativeOutputProfile {
                        kind: String::from("ansi"),
                        name: None,
                        color_depth: None,
                        no_color: None,
                        osc8: None,
                    }),
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: Some(super::NativeTerminalModes {
                        alternate_screen: false,
                        bracketed_paste: false,
                        cursor: true,
                        mouse: false,
                    }),
                    full_frame: Some(true),
                    recovery_of_transaction: Some(String::from("1")),
                    selection: None,
                },
            )
            .expect("empty full-frame recovery accepted");
        let recovered = drain_ready_events(&session, 1);
        assert_eq!(recovered[0].transaction, "2");
        assert!(!session.output_desynchronized_for_test());
        assert!(
            session
                .drain_output_handle(u32::MAX)
                .expect("empty recovery output")
                .starts_with(b"\x1b[2J\x1b[H")
        );
    }

    #[test]
    fn disposal_cancels_input_output_and_rejects_late_native_work() {
        let session = NativeSession::with_event_limit(3);
        session.commit_handle(&root_batch(1)).expect("commit accepted");
        session.feed_input_handle(b"x").expect("input accepted");
        session.dispose_handle().expect("dispose");

        assert_eq!(session.wake_count_handle(), 0);
        assert!(session.commit_handle(&batch(2)).is_err());
        assert!(session.feed_input_handle(b"y").is_err());
        assert!(session.drain_output_handle(10).is_err());
    }

    #[test]
    fn deferred_execution_preserves_admission_order() {
        let session = NativeSession::with_event_limit(3);

        session.commit_handle(&root_batch(1)).expect("root accepted");
        session.commit_handle(&child_batch(2)).expect("child accepted");
        wait_for_ready_events_count(&session, 2);
        let events = session.drain_events_handle(2).expect("ordered drain");

        assert_eq!(
            events.iter().map(|event| event.transaction.as_str()).collect::<Vec<_>>(),
            ["1", "2"]
        );
        assert_eq!(events[0].node_count, 1);
        assert_eq!(events[1].node_count, 2);
    }

    #[test]
    fn failed_execution_keeps_later_admitted_work_draining() {
        let session = NativeSession::with_event_limit(2);

        session.commit_handle(&invalid_batch(1)).expect("invalid engine batch admitted");
        session.commit_handle(&root_batch(2)).expect("valid batch admitted");

        wait_for_ready_events(&session);
        let error =
            session.drain_events_handle(1).expect_err("invalid batch fails during execution");
        assert_eq!(error.kind(), BindingErrorKind::InvalidInput);
        assert!(
            !session
                .failed_commit_requires_recovery_handle()
                .expect("execution failure does not require output recovery")
        );
        assert_eq!(
            session
                .failed_commit_transaction_handle()
                .expect("failed execution transaction witness"),
            Some(String::from("1"))
        );
        assert_eq!(session.pending_events_handle().expect("remaining queue"), 1);

        let events = drain_ready_events(&session, 1);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].transaction, "2");
        assert_eq!(events[0].node_count, 1);
        assert_eq!(session.pending_events_handle().expect("empty queue"), 0);
    }

    #[test]
    fn multi_event_drain_preserves_completion_order_when_later_execution_fails() {
        let session = NativeSession::with_event_limit(2);

        session.commit_handle(&root_batch(1)).expect("valid batch admitted");
        session.commit_handle(&invalid_after_root_batch(2)).expect("invalid engine batch admitted");

        wait_for_ready_events_count(&session, 2);
        let events = session
            .drain_events_handle(2)
            .expect("successful completion drains before a later error");
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].transaction, "1");
        assert_eq!(session.pending_events_handle().expect("later error remains queued"), 1);
        assert_eq!(session.last_frame_revision_handle().expect("revision query"), Some(1));

        assert_eq!(
            session.drain_events_handle(1).expect_err("invalid batch still fails").kind(),
            BindingErrorKind::InvalidInput
        );
        assert_eq!(session.pending_ready_events_handle().expect("error is consumed once"), 0);
    }

    #[test]
    fn bounded_queue_rejects_before_engine_mutation() {
        let session = NativeSession::with_event_limit(1);

        session.commit_handle(&batch(1)).expect("first commit accepted");
        let error = session.commit_handle(&batch(2)).expect_err("full queue rejects");
        assert_eq!(error.kind(), BindingErrorKind::InvalidState);
        assert_eq!(drain_ready_events(&session, 1).len(), 1);
        assert!(session.commit_handle(&batch(2)).is_ok());
    }

    #[test]
    fn concurrent_admissions_are_serialized_and_bounded() {
        let render_hook = super::RenderDelayHook::new();
        let session =
            Arc::new(NativeSession::with_event_limit_and_render_hook(4, Arc::clone(&render_hook)));
        session.commit_handle(&batch(1)).expect("initial commit accepted");
        render_hook.entered.wait();

        let start = Arc::new(Barrier::new(9));
        let outcomes = Arc::new(Mutex::new(Vec::new()));
        let mut workers = Vec::new();
        for transaction in 2..=9 {
            let session = Arc::clone(&session);
            let start = Arc::clone(&start);
            let outcomes = Arc::clone(&outcomes);
            workers.push(std::thread::spawn(move || {
                start.wait();
                let outcome = session
                    .commit_handle(&batch(transaction))
                    .map(|acknowledgement| acknowledgement.transaction)
                    .map_err(|error| error.kind());
                outcomes.lock().expect("outcome lock").push((transaction, outcome));
            }));
        }
        start.wait();
        for worker in workers {
            worker.join().expect("admission worker does not panic");
        }

        let outcomes = outcomes.lock().expect("outcomes lock").clone();
        let accepted = outcomes
            .iter()
            .filter_map(|(_, result)| result.as_ref().ok())
            .cloned()
            .collect::<Vec<_>>();
        assert_eq!(accepted.len(), 3);
        assert!(outcomes.iter().filter(|(_, result)| result.is_err()).all(|(_, result)| {
            result.as_ref().expect_err("rejected admission").eq(&BindingErrorKind::InvalidState)
        }));

        render_hook.release.wait();
        wait_for_ready_events_count(&session, accepted.len() + 1);
        let mut events = Vec::new();
        let mut canceled = Vec::new();
        for _ in 0..=accepted.len() {
            wait_for_ready_events(&session);
            match session.drain_events_handle(1) {
                Ok(mut completed) => events.append(&mut completed),
                Err(error) => {
                    assert_eq!(error.kind(), BindingErrorKind::InvalidState);
                    canceled.push(
                        session
                            .failed_commit_transaction_handle()
                            .expect("canceled transaction witness")
                            .expect("canceled commit transaction"),
                    );
                }
            }
        }
        assert_eq!(events[0].transaction, "1");
        let mut completed =
            events.iter().skip(1).map(|event| event.transaction.clone()).collect::<Vec<_>>();
        completed.extend(canceled);
        let mut expected = accepted;
        expected.sort_unstable();
        completed.sort_unstable();
        assert_eq!(completed, expected);
    }

    #[test]
    fn default_queue_capacity_matches_protocol_limit() {
        let session = NativeSession::new_headless_handle();

        for transaction in 1..=u64::from(MAX_PENDING_COMMITS) {
            session.commit_handle(&batch(transaction)).expect("protocol limit is admitted");
        }
        let error = session
            .commit_handle(&batch(u64::from(MAX_PENDING_COMMITS) + 1))
            .expect_err("commits beyond the protocol limit are rejected");

        assert_eq!(error.kind(), BindingErrorKind::InvalidState);
        assert_eq!(
            session.pending_events_handle().expect("pending events"),
            usize::from(MAX_PENDING_COMMITS)
        );
    }

    #[test]
    fn pending_work_byte_budget_rejects_stalled_large_input_before_count_limit() {
        let render_hook = super::RenderDelayHook::new();
        let session = NativeSession::with_event_limit_and_render_hook(
            usize::from(MAX_PENDING_COMMITS),
            Arc::clone(&render_hook),
        );
        session.commit_handle(&batch(1)).expect("initial commit accepted");
        render_hook.entered.wait();

        let payload = vec![b'x'; 60_000];
        let mut input = Vec::with_capacity(payload.len() + 12);
        input.extend_from_slice(b"\x1b[200~");
        input.extend_from_slice(&payload);
        input.extend_from_slice(b"\x1b[201~");

        let mut accepted = 0usize;
        let error = loop {
            match session.feed_input_handle(&input) {
                Ok(count) => {
                    assert_eq!(count, 1);
                    accepted = accepted.saturating_add(1);
                    assert!(accepted < usize::from(MAX_PENDING_COMMITS));
                }
                Err(error) => break error,
            }
        };
        assert_eq!(error.kind(), BindingErrorKind::InvalidState);
        assert!(error.message().contains("pending work"));
        assert!(accepted > 0);
        assert!(accepted < usize::from(MAX_PENDING_COMMITS));
        assert_eq!(session.pending_input_events_handle().expect("pending input count"), accepted);

        render_hook.release.wait();
        let drained = drain_ready_input(
            &session,
            u32::try_from(accepted).expect("accepted input count fits Node-API range"),
        );
        assert_eq!(drained.events.len(), accepted);
        assert_eq!(session.pending_input_events_handle().expect("input budget released"), 0);
        assert_eq!(session.feed_input_handle(&input).expect("released input budget"), 1);
    }

    #[test]
    fn pending_work_byte_budget_rejects_oversized_commit_context_without_admission() {
        let session = NativeSession::new_headless_handle();
        let context = super::NativeCommitContext {
            session_generation: String::from("1"),
            scene_revision: String::from("0"),
            root_epoch: String::from("0"),
            columns: 80,
            rows: 24,
            frame: Some("x".repeat(super::session::DEFAULT_PENDING_WORK_BYTES + 1)),
            target_bindings: None,
            overlays: None,
            color_depth: None,
            no_color: None,
            profile: None,
            unicode_profile: None,
            capability_snapshot: None,
            style_states: None,
            selection: None,
            reduced_motion: None,
            modes: None,
            full_frame: None,
            recovery_of_transaction: None,
        };

        let error = session
            .commit_with_context_handle(&batch(1), context)
            .expect_err("oversized context must fail closed");
        assert_eq!(error.kind(), BindingErrorKind::InvalidState);
        assert!(error.message().contains("pending work"));
        assert_eq!(session.pending_events_handle().expect("no context admission"), 0);
    }

    #[test]
    fn pending_work_byte_budget_rejects_many_sparse_style_state_maps() {
        let session = NativeSession::new_headless_handle();
        let style_states = (1..=8_192)
            .map(|node| super::NativeStyleStateEvidence {
                node: node.to_string(),
                generation: String::from("1"),
                hover: None,
                focus: None,
                focus_visible: None,
                focus_within: None,
                active: None,
                selected: None,
                disabled: None,
                checked: None,
                expanded: None,
                data_states: Some(vec![super::NativeStyleDataState {
                    key: String::from("k"),
                    value: String::from("v"),
                }]),
            })
            .collect();
        let context = super::NativeCommitContext {
            session_generation: String::from("1"),
            scene_revision: String::from("0"),
            root_epoch: String::from("0"),
            columns: 80,
            rows: 24,
            frame: None,
            target_bindings: None,
            overlays: None,
            color_depth: None,
            no_color: None,
            profile: None,
            unicode_profile: None,
            capability_snapshot: None,
            style_states: Some(style_states),
            selection: None,
            reduced_motion: None,
            modes: None,
            full_frame: None,
            recovery_of_transaction: None,
        };

        let error = session
            .commit_with_context_handle(&batch(1), context)
            .expect_err("sparse style-state maps must fail closed before admission");
        assert_eq!(error.kind(), BindingErrorKind::InvalidState);
        assert!(error.message().contains("pending work"));
        assert_eq!(session.pending_events_handle().expect("no style-state admission"), 0);
    }

    #[test]
    fn pending_work_byte_budget_rejects_maximum_batches_before_count_limit() {
        let render_hook = super::RenderDelayHook::new();
        let session = NativeSession::with_event_limit_and_render_hook(
            usize::from(MAX_PENDING_COMMITS),
            Arc::clone(&render_hook),
        );
        session.commit_handle(&batch(1)).expect("initial commit accepted");
        render_hook.entered.wait();

        let large_batch = |transaction| {
            let source = BoundedText::try_from_str(&"x".repeat(60_000), MAX_TEXT_BYTES)
                .expect("bounded style class source");
            let mut operations = vec![Mutation::SetStyleClasses { handle: handle(1), source }];
            operations.extend((0..3_500).map(|_| Mutation::Delete { handle: handle(1) }));
            operations.push(Mutation::Commit {
                transaction: TransactionId::new(transaction).expect("transaction"),
            });
            MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
                .expect("large batch")
                .encode()
                .expect("large batch encoding")
        };

        let mut accepted = 0usize;
        let error = loop {
            match session.commit_handle(&large_batch(accepted as u64 + 2)) {
                Ok(_) => {
                    accepted = accepted.saturating_add(1);
                    assert!(accepted < usize::from(MAX_PENDING_COMMITS));
                }
                Err(error) => break error,
            }
        };
        assert_eq!(error.kind(), BindingErrorKind::InvalidState);
        assert!(error.message().contains("pending work"));
        assert!(accepted > 0);
        assert!(accepted < usize::from(MAX_PENDING_COMMITS));

        render_hook.release.wait();
    }

    #[test]
    fn disposal_rejects_commit_and_drain() {
        let session = NativeSession::with_event_limit(2);
        session.dispose_handle().expect("dispose");

        assert_eq!(
            session.commit_handle(&batch(1)).expect_err("commit rejected").kind(),
            BindingErrorKind::InvalidState
        );
        assert_eq!(
            session.drain_events_handle(1).expect_err("drain rejected").kind(),
            BindingErrorKind::InvalidState
        );
    }

    #[test]
    fn disposal_releases_queued_events_and_wake_state() {
        let session = NativeSession::with_event_limit(2);
        session.commit_handle(&batch(1)).expect("commit accepted");
        assert_eq!(session.pending_events_handle().expect("pending events"), 1);
        assert_eq!(session.wake_count_handle(), 1);

        session.dispose_handle().expect("dispose");
        assert_eq!(session.wake_count_handle(), 0);
        assert_eq!(
            session.pending_events_handle().expect_err("disposed pending query"),
            BindingError::invalid_state("native session is already disposed")
        );
    }

    #[test]
    fn disposal_retries_after_a_referenced_wake_handler_is_released() {
        let session = NativeSession::with_event_limit(2);
        session
            .replace_test_wake_handler(Arc::new(AtomicU64::new(0)))
            .expect("wake handler installs");
        let retained = session
            .wake_handler
            .lock()
            .expect("wake handler lock")
            .as_ref()
            .cloned()
            .expect("wake handler retained");

        let error = session
            .dispose_handle()
            .expect_err("referenced wake handler defers disposal completion");
        assert_eq!(error.kind(), BindingErrorKind::Internal);
        assert!(!session.is_disposed_handle().expect("cleanup is not complete"));

        drop(retained);
        session.dispose_handle().expect("disposal retries after the handler reference is released");
        assert!(session.wake_handler.lock().expect("wake handler lock").is_none());
        session.dispose_handle().expect("completed disposal is a no-op");
    }

    #[test]
    fn disposal_retries_after_final_pixel_cleanup_failure() {
        let session = NativeSession::with_event_limit(2);
        session.pixel_surfaces.fail_next_clear();

        let error = session.dispose_handle().expect_err("injected pixel cleanup failure");
        assert_eq!(error.kind(), BindingErrorKind::Internal);
        assert!(!session.is_disposed_handle().expect("failed cleanup remains active"));

        session.dispose_handle().expect("pixel cleanup retry succeeds");
        assert!(session.is_disposed_handle().expect("cleanup completed"));
        session.dispose_handle().expect("completed disposal is a no-op");
    }

    fn blocked_dispatch_hook() -> Arc<super::WakeDispatchHook> {
        Arc::new(super::WakeDispatchHook {
            armed: AtomicBool::new(true),
            entered: Arc::new(Barrier::new(2)),
            release: Arc::new(Barrier::new(2)),
        })
    }

    #[test]
    fn commit_admission_serializes_with_wake_handler_replacement() {
        let hook = blocked_dispatch_hook();
        let session = Arc::new(NativeSession::with_event_limit_and_wake_hook(2, Arc::clone(&hook)));
        let old_wake_count = Arc::new(AtomicU64::new(0));
        session
            .replace_test_wake_handler(Arc::clone(&old_wake_count))
            .expect("initial wake handler installs");
        drop(old_wake_count);

        let commit_session = Arc::clone(&session);
        let commit = std::thread::spawn(move || commit_session.commit_handle(&batch(1)));
        hook.entered.wait();

        let replacement_started = Arc::new(Barrier::new(2));
        let replacement_session = Arc::clone(&session);
        let replacement_wake_count = Arc::new(AtomicU64::new(0));
        let replacement_wake_count_for_thread = Arc::clone(&replacement_wake_count);
        let replacement_started_for_thread = Arc::clone(&replacement_started);
        let replacement = std::thread::spawn(move || {
            replacement_started_for_thread.wait();
            replacement_session.replace_test_wake_handler(replacement_wake_count_for_thread)
        });
        replacement_started.wait();

        hook.release.wait();
        let acknowledgement =
            commit.join().expect("commit thread does not panic").expect("commit succeeds");
        assert!(acknowledgement.accepted);
        assert!(acknowledgement.woke);
        replacement
            .join()
            .expect("replacement thread does not panic")
            .expect("replacement succeeds after admission");
        wait_for_wake_count(&replacement_wake_count, 1);
        assert_eq!(session.pending_events_handle().expect("pending event"), 1);
        assert_eq!(session.wake_count_handle(), 1);
        assert_eq!(replacement_wake_count.load(Ordering::Acquire), 1);

        drop(replacement_wake_count);
        session.dispose_handle().expect("cleanup succeeds");
        assert!(session.is_disposed_handle().expect("cleanup completed"));
        assert_eq!(session.wake_count_handle(), 0);
    }

    #[test]
    fn commit_admission_serializes_with_disposal_cleanup() {
        let hook = blocked_dispatch_hook();
        let session = Arc::new(NativeSession::with_event_limit_and_wake_hook(2, Arc::clone(&hook)));
        let wake_count = Arc::new(AtomicU64::new(0));
        session.replace_test_wake_handler(wake_count).expect("wake handler installs");

        let commit_session = Arc::clone(&session);
        let commit = std::thread::spawn(move || commit_session.commit_handle(&batch(1)));
        hook.entered.wait();

        let dispose_started = Arc::new(Barrier::new(2));
        let dispose_session = Arc::clone(&session);
        let dispose_started_for_thread = Arc::clone(&dispose_started);
        let dispose = std::thread::spawn(move || {
            dispose_started_for_thread.wait();
            dispose_session.dispose_handle()
        });
        dispose_started.wait();

        hook.release.wait();
        let acknowledgement =
            commit.join().expect("commit thread does not panic").expect("commit succeeds");
        assert!(acknowledgement.accepted);
        assert!(acknowledgement.woke);
        dispose
            .join()
            .expect("dispose thread does not panic")
            .expect("dispose succeeds after admission");
        assert!(session.is_disposed_handle().expect("cleanup completed"));
        assert_eq!(session.wake_count_handle(), 0);
        assert_eq!(
            session.pending_events_handle().expect_err("disposed queue is inaccessible").kind(),
            BindingErrorKind::InvalidState
        );
    }

    #[test]
    fn bounded_commit_close_corpus_has_no_late_wake_or_panic() {
        for transaction in 1..=32 {
            let session = Arc::new(NativeSession::with_event_limit(2));
            let barrier = Arc::new(Barrier::new(2));
            let writer = Arc::clone(&session);
            let ready = Arc::clone(&barrier);
            let bytes = batch(transaction);
            let join = std::thread::spawn(move || {
                ready.wait();
                let _ = writer.commit_handle(&bytes);
            });

            barrier.wait();
            session.dispose_handle().expect("close succeeds");
            join.join().expect("commit/close worker does not panic");
            assert!(session.is_disposed_handle().expect("disposed state"));
            assert_eq!(session.wake_count_handle(), 0);
        }
    }

    #[test]
    fn bounded_commit_drain_handler_replacement_dispose_corpus_has_no_panics() {
        for sequence in 0..3_125 {
            let result = catch_unwind(AssertUnwindSafe(|| run_bounded_interleaving(sequence)));
            assert!(result.is_ok(), "interleaving {sequence} panicked");
        }
    }
}
