use super::{prelude::*, support::*};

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
fn a_frame_reports_the_text_under_later_paint_and_hashes_it() {
    fn frame(under: &str) -> crate::NativeFrameSnapshot {
        let surface = |text: &str, layer| {
            let run = sytui_engine::TextRun::new(text, sytui_engine::TextStyle::default())
                .expect("run")
                .with_selectable(true)
                .with_source_owner(41);
            let frame =
                sytui_engine::TextRunBuffer::new(&[run], sytui_engine::default_unicode_profile())
                    .expect("text buffer")
                    .layout(2, sytui_engine::TextLayoutOptions::default())
                    .expect("text frame");
            sytui_engine::PaintSurface::new(frame, layer, 0)
        };
        let mut composed = sytui_engine::compose(
            2,
            1,
            &[
                surface(under, sytui_engine::VisualLayer::Content),
                surface("x", sytui_engine::VisualLayer::Popover),
            ],
        )
        .expect("composed");
        composed.name_covers(|_| Some(7));
        crate::NativeFrameSnapshot::from_screen(composed.screen(), None).expect("native frame")
    }

    let first = frame("ab");
    let covered = first.covered.first().expect("covered text");
    assert_eq!((covered.row, covered.column, covered.width), (0, 0, 1));
    assert_eq!(
        (covered.text.as_str(), covered.source_start, covered.source_end),
        ("a", Some(0), Some(1))
    );
    assert_eq!((covered.source_node.as_deref(), covered.cover.as_deref()), (Some("41"), Some("7")));
    assert_ne!(first.frame_hash, frame("cb").frame_hash, "only the covered text differs");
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

    assert!(!session.is_disposed_handle().expect("state lock"));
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
