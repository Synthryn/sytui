use super::{prelude::*, support::*};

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
    fn frame(owner: u64) -> crate::NativeFrameSnapshot {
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
        engine.layout(sytui_engine::LayoutViewport { columns: 1, rows: 1 }).expect("layout");
        let committed = engine.commit_frame(1).expect("frame");
        let screen = committed.screen();
        crate::NativeFrameSnapshot::from_screen(screen, None).expect("native frame")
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
    assert_eq!(session.pending_ready_events_handle().expect("startup failure consumed once"), 0);
    assert!(session.drain_events_handle(1).expect("empty failed queue is nonblocking").is_empty());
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
