use super::*;

#[test]
fn recovery_successor_batch_refreshes_later_input_provenance_and_targets() {
    let render_delay_hook = crate::RenderDelayHook::new();
    render_delay_hook.armed.store(false, Ordering::Release);
    let output_failure_hook = Arc::new(crate::OutputFailureHook { armed: AtomicBool::new(false) });
    let session = NativeSession::with_event_limit_and_render_and_output_failure_hooks(
        8,
        Arc::clone(&render_delay_hook),
        Arc::clone(&output_failure_hook),
    );
    session.commit_handle(&interactive_root_batch(1)).expect("initial interactive root accepted");
    drain_ready_events(&session, 1);
    session.drain_output_handle(u32::MAX).expect("initial output");

    render_delay_hook.armed.store(true, Ordering::Release);
    output_failure_hook.armed.store(true, Ordering::Release);
    session.commit_handle(&update_child_batch(2)).expect("failing commit accepted");
    render_delay_hook.entered.wait();

    let mut successor_context = full_frame_context("3", "1", 40, 10);
    successor_context.full_frame = None;
    successor_context.recovery_of_transaction = None;
    successor_context.target_bindings = Some(vec![crate::NativeTargetBinding {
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
    recovery_context.target_bindings = Some(vec![crate::NativeTargetBinding {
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
    assert_eq!(input.events[0].target.as_ref().map(|target| target.generation.as_str()), Some("1"));
}

#[test]
fn stale_successor_is_cancelled_before_output_engine_or_input_target_mutation() {
    let render_delay_hook = crate::RenderDelayHook::new();
    render_delay_hook.armed.store(false, Ordering::Release);
    let output_failure_hook = Arc::new(crate::OutputFailureHook { armed: AtomicBool::new(false) });
    let session = NativeSession::with_event_limit_and_headless_render_and_output_failure_hooks(
        8,
        Arc::clone(&render_delay_hook),
        Arc::clone(&output_failure_hook),
    );
    session.commit_handle(&interactive_root_batch(1)).expect("initial interactive root accepted");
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
    assert_linked_recovery_restores_targets(&session);
    assert_stale_successor_cancelled_after_recovery(&session);
    assert_next_commit_uses_recovered_engine(&session);
}

fn assert_linked_recovery_restores_targets(session: &NativeSession) {
    let mut recovery_context = full_frame_context("4", "1", 40, 10);
    recovery_context.target_bindings = Some(vec![
        crate::NativeTargetBinding {
            public_node: String::from("9001"),
            native_node: String::from("2"),
            generation: String::from("1"),
        },
        crate::NativeTargetBinding {
            public_node: String::from("9003"),
            native_node: String::from("3"),
            generation: String::from("2"),
        },
    ]);
    session
        .commit_with_context_handle(&recovery_child_batch(4), recovery_context)
        .assert_value("linked recovery accepted");

    let recovery = drain_ready_events(session, 1);
    assert_eq!(recovery[0].transaction, "4");
    let applied = session
        .last_applied_commit_handle()
        .assert_value("recovered commit witness")
        .assert_value("recovered commit");
    assert_eq!(applied.transaction, "4");
    assert_eq!(applied.scene_revision, "4");
    assert_eq!(applied.geometry.witness.transaction, "4");
    assert_eq!(applied.geometry.witness.scene_revision, "4");
    let recovered_target = applied
        .geometry
        .placements
        .iter()
        .find(|placement| placement.node == "9003")
        .assert_value("recovered target geometry");
    assert_eq!(recovered_target.generation, "2");
    assert_eq!(session.last_frame_revision_handle().assert_value("recovery revision"), Some(2));
    let recovery_output = session.drain_output_handle(u32::MAX).assert_value("recovery output");
    assert!(
        String::from_utf8_lossy(&recovery_output).contains("recover"),
        "recovery should emit the recovered frame"
    );
}

fn assert_stale_successor_cancelled_after_recovery(session: &NativeSession) {
    wait_for_ready_events(session);
    let stale_error = session.drain_events_handle(1).assert_error("stale successor is cancelled");
    assert_eq!(stale_error.kind(), BindingErrorKind::InvalidState);
    assert_eq!(
        stale_error.message(),
        "native commit is stale after a newer commit was applied; submit a new commit"
    );
    assert_eq!(
        session.failed_commit_transaction_handle().assert_value("stale transaction witness"),
        Some(String::from("3"))
    );
    assert_eq!(session.last_frame_revision_handle().assert_value("stale revision"), Some(2));
    assert_eq!(session.pending_output_handle().assert_value("stale output is absent"), 0);

    session
        .feed_input_handle(b"\x1b[<0;2;1M")
        .assert_value("input admitted after stale cancellation");
    let input = drain_ready_input(session, 1);
    assert_eq!(input.events[0].kind, "mouse");
    let target = input.events[0].target.as_ref().assert_value("recovered runtime target");
    assert_eq!(target.node, "9001");
    assert_eq!(target.generation, "1");
}

fn assert_next_commit_uses_recovered_engine(session: &NativeSession) {
    let mut next_context = full_frame_context("5", "1", 40, 10);
    next_context.full_frame = None;
    next_context.recovery_of_transaction = None;
    session
        .commit_with_context_handle(&update_child_batch(5), next_context)
        .assert_value("next commit uses the recovered engine");
    let next = drain_ready_events(session, 1);
    assert_eq!(next[0].transaction, "5");
    let applied = session
        .last_applied_commit_handle()
        .assert_value("next commit witness")
        .assert_value("next commit applied");
    assert_eq!(applied.transaction, "5");
    assert_eq!(applied.scene_revision, "5");
    assert_eq!(session.last_frame_revision_handle().assert_value("next revision"), Some(3));
    let next_output = session.drain_output_handle(u32::MAX).assert_value("next output");
    assert!(String::from_utf8_lossy(&next_output).contains("updated"));
}
