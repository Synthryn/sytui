use super::{prelude::*, support::*};

#[test]
fn failed_full_repaint_keeps_the_native_session_failed_closed() {
    let output_failure_hook = Arc::new(crate::OutputFailureHook { armed: AtomicBool::new(false) });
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
            crate::NativeCommitContext {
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
                profile: Some(crate::NativeOutputProfile {
                    kind: String::from("ansi"),
                    name: None,
                    color_depth: None,
                    no_color: None,
                    osc8: None,
                }),
                capability_snapshot: None,
                reduced_motion: None,
                modes: Some(crate::NativeTerminalModes {
                    alternate_screen: false,
                    bracketed_paste: false,
                    cursor: true,
                    mouse: false,
                }),
                full_frame: Some(true),
                recovery_of_transaction: Some(String::from("2")),
                reveal_focus: None,
                scroll: None,
                dark: None,
                hover_capable: None,
                selection: None,
                delta: None,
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
                crate::NativeCommitContext {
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
                    profile: Some(crate::NativeOutputProfile {
                        kind: String::from("ansi"),
                        name: None,
                        color_depth: None,
                        no_color: None,
                        osc8: None,
                    }),
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: Some(crate::NativeTerminalModes {
                        alternate_screen: false,
                        bracketed_paste: false,
                        cursor: true,
                        mouse: false,
                    }),
                    full_frame: Some(true),
                    recovery_of_transaction: Some(String::from("2")),
                    reveal_focus: None,
                    scroll: None,
                    dark: None,
                    hover_capable: None,
                    selection: None,
                    delta: None,
                },
            )
            .expect_err("failed recovery must fail closed"),
        recovery_error
    );
}

#[test]
fn failed_full_repaint_reports_completed_input_as_unavailable() {
    let output_failure_hook = Arc::new(crate::OutputFailureHook { armed: AtomicBool::new(false) });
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
    assert_eq!(session.pending_ready_input_events_handle().expect("input outcome is retained"), 1);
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
    let render_delay_hook = crate::RenderDelayHook::new();
    render_delay_hook.armed.store(false, Ordering::Release);
    let output_failure_hook = Arc::new(crate::OutputFailureHook { armed: AtomicBool::new(false) });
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

    let unavailable =
        session.drain_input_events_with_provenance_handle(2).expect("input cancellation outcomes");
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
    let render_delay_hook = crate::RenderDelayHook::new();
    render_delay_hook.armed.store(false, Ordering::Release);
    let output_failure_hook = Arc::new(crate::OutputFailureHook { armed: AtomicBool::new(false) });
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
    let queued_error =
        session.drain_events_handle(1).expect_err("queued commit cancellation remains observable");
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
    assert_eq!(session.pending_ready_input_events_handle().expect("input outcomes consumed"), 0);
}

#[test]
fn successful_recovery_allows_a_later_recovery_after_another_output_failure() {
    let output_failure_hook = Arc::new(crate::OutputFailureHook { armed: AtomicBool::new(false) });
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
            crate::NativeCommitContext {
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
                reveal_focus: None,
                scroll: None,
                dark: None,
                hover_capable: None,
                selection: None,
                delta: None,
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
            crate::NativeCommitContext {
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
                reveal_focus: None,
                scroll: None,
                dark: None,
                hover_capable: None,
                selection: None,
                delta: None,
            },
        )
        .expect("second recovery accepted");
    drain_ready_events(&session, 1);
    session.drain_output_handle(u32::MAX).expect("second recovery output");
    assert!(!session.output_desynchronized_for_test());
}

#[test]
fn full_frame_recovery_repaints_an_empty_native_screen() {
    let output_failure_hook = Arc::new(crate::OutputFailureHook { armed: AtomicBool::new(true) });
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
            crate::NativeCommitContext {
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
                profile: Some(crate::NativeOutputProfile {
                    kind: String::from("ansi"),
                    name: None,
                    color_depth: None,
                    no_color: None,
                    osc8: None,
                }),
                capability_snapshot: None,
                reduced_motion: None,
                modes: Some(crate::NativeTerminalModes {
                    alternate_screen: false,
                    bracketed_paste: false,
                    cursor: true,
                    mouse: false,
                }),
                full_frame: Some(true),
                recovery_of_transaction: Some(String::from("1")),
                reveal_focus: None,
                scroll: None,
                dark: None,
                hover_capable: None,
                selection: None,
                delta: None,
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
