use super::*;

pub(super) fn native_motion_request(policy: Option<&str>) -> NativeMotionStartRequest {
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
pub(super) fn wait_for_ready_event(session: &NativeSession) {
    let completed = crate::test_wait::wait_until(|| {
        session.pending_ready_events_handle().assert_value("ready event query") > 0
    });
    assert!(completed, "native worker did not publish commit completion");
}

#[track_caller]
pub(super) fn drain_ready_events(session: &NativeSession, maximum: u32) -> Vec<crate::NativeEvent> {
    wait_for_ready_event(session);
    session.drain_events_handle(maximum).assert_value("ready event drain")
}

#[test]
pub(super) fn native_motion_commit_acceptance_controls_playback_and_rejection_cancels() {
    let session = NativeSession::with_event_limit(2);
    let start = session
        .start_motion_handle(&native_motion_request(None))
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
        .start_motion_handle(&native_motion_request(None))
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
pub(super) fn native_motion_reduced_policy_is_terminal_without_a_wake() {
    let session = NativeSession::with_event_limit(2);
    let start = session
        .start_motion_handle(&native_motion_request(Some("reduced")))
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
pub(super) fn oversized_completed_frame_fails_before_output_publication() {
    let session = NativeSession::with_event_limit(2);
    session.state.lock().expect("state lock").maximum_completed_event_bytes = 1;

    session
        .commit_with_context_handle(&root_batch(1), context(1))
        .expect("oversized frame admission");
    wait_for_ready_event(&session);
    let error = session.drain_events_handle(1).expect_err("oversized completed frame must fail");
    assert_eq!(error.kind(), BindingErrorKind::InvalidState);
    assert!(error.message().contains("completed frame payload"));
    assert_eq!(session.pending_output_handle().expect("output query"), 0);
    assert_eq!(session.state.lock().expect("state lock").completed_event_bytes, 0);
    session.dispose_handle().expect("dispose");
}

#[test]
pub(super) fn incompressible_completed_frame_rejects_before_publication() {
    let session = NativeSession::with_event_limit(2);
    // The dense frame exceeds the terminal-output scale, not the completed-event default.
    session.state.lock().expect("state lock").maximum_completed_event_bytes =
        super::super::DEFAULT_OUTPUT_BYTES;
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
pub(super) fn completed_frame_backpressure_releases_on_event_drain() {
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
    session.commit_with_context_handle(&root_batch(1), context(1)).expect("first frame admission");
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
    let overlap_limit = first_applied_bytes.checked_add(second_event_bytes).expect("overlap limit");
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
    assert_eq!(session.state.lock().expect("state lock").completed_event_bytes, first_event_bytes);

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
pub(super) fn completed_frame_accounting_releases_on_dispose() {
    let session = NativeSession::with_event_limit(2);
    session.commit_with_context_handle(&root_batch(1), context(1)).expect("frame admission");
    wait_for_ready_event(&session);
    assert!(session.state.lock().expect("state lock").completed_event_bytes > 0);

    session.dispose_handle().expect("dispose");

    assert_eq!(session.state.lock().expect("state lock").completed_event_bytes, 0);
}

#[test]
pub(super) fn authority_snapshot_accounting_replaces_and_releases_retained_text() {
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
pub(super) fn dense_completed_frame_respects_the_resident_limit() {
    let session = NativeSession::with_event_limit(2);
    let mut dense = context(1);
    dense.columns = 80;
    dense.rows = 512;
    session.commit_with_context_handle(&dense_text_batch(1), dense).expect("dense frame admission");
    assert!(session.wait_for_commit_handle("1").expect("dense frame wait"));

    let resident_bytes = session.state.lock().expect("state lock").completed_event_bytes;
    assert!(resident_bytes <= super::super::DEFAULT_OUTPUT_BYTES);
    let event = session.drain_events_handle(1).expect("dense frame drain").remove(0);
    let frame = event.applied.expect("dense applied frame").native_frame;
    assert_eq!(frame.cells.len(), 80 * 512);
    assert!(frame.spans.iter().any(|span| span.text == "🙂"));
    assert!(
        frame.cells.iter().any(|cell| cell.kind == "continuation" && cell.head_offset == Some(1))
    );
    session.dispose_handle().expect("dispose");
}

#[test]
pub(super) fn capped_component_like_frames_fit_and_preserve_the_public_event() {
    for (name, role) in [("List", "list"), ("Tree", "tree"), ("Table", "grid")] {
        let session = NativeSession::with_event_limit(2);
        let mut dense = context(1);
        dense.columns = 80;
        dense.rows = 512;
        session
            .commit_with_context_handle(&component_like_batch(1, role), dense)
            .unwrap_or_else(|error| panic!("{name} frame admission failed: {}", error.message()));
        assert!(session.wait_for_commit_handle("1").expect("component frame wait"));

        let resident_bytes = session.state.lock().expect("state lock").completed_event_bytes;
        assert!(
            resident_bytes <= super::super::DEFAULT_OUTPUT_BYTES,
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
pub(super) fn delayed_dense_replacement_keeps_the_old_and_new_frames_within_the_limit() {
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
    };
    hook.release.wait();
    assert!(session.wait_for_commit_handle("2").expect("second dense frame wait"));
    {
        let state = session.state.lock().expect("state lock");
        let second_event_bytes =
            state.completed.front().expect("second completion").resident_bytes();
        assert!(
            first_applied_bytes
                .checked_add(second_event_bytes)
                .is_some_and(|overlap| overlap <= super::super::DEFAULT_OUTPUT_BYTES),
            "dense applied-frame replacement exceeded the resident limit"
        );
        assert_eq!(state.completed_event_bytes, second_event_bytes);
        assert_eq!(
            state.last_applied_commit.as_ref().expect("replacement applied witness").transaction,
            2
        );
    };
    let second = session.drain_events_handle(1).expect("second dense frame drain").remove(0);
    assert_eq!(second.transaction, "2");
    let state = session.state.lock().expect("state lock");
    assert_eq!(
        state.completed_event_bytes,
        state.last_applied_commit.as_ref().expect("final applied witness").applied_resident_bytes
    );
    drop(state);
    session.dispose_handle().expect("dispose");
}

#[test]
pub(super) fn retained_applied_overlap_rejects_without_dropping_the_public_witness() {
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
    let error = session.drain_events_handle(1).expect_err("retained applied overlap must reject");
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
pub(super) fn geometry_heavy_completed_event_backpressure_releases_on_event_drain() {
    let heavy_batch = geometry_heavy_batch(2, 256);
    let control = NativeSession::with_event_limit(4);
    control.commit_with_context_handle(&root_batch(1), context(1)).expect("control root admission");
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

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
fn a_queued_suspend_releases_a_frame_waiting_for_event_room() {
    let session = NativeSession::with_event_limit(4);
    session.commit_with_context_handle(&root_batch(1), context(1)).expect("root admission");
    wait_for_ready_event(&session);
    {
        let mut state = session.state.lock().expect("state lock");
        state.maximum_completed_event_bytes = state.completed_event_bytes.saturating_mul(2);
    }
    session
        .commit_with_context_handle(&geometry_heavy_batch(2, 2), context(2))
        .expect("geometry admission");
    assert!(crate::test_wait::wait_until(
        || session.state.lock().expect("state lock").in_flight > 0
    ));
    mark_test_terminal_physical(&session);

    // The host blocks in the suspend call, so it drains nothing until the terminal is released.
    session
        .suspend_terminal_handle(true)
        .expect("suspend queued")
        .wait_handle()
        .expect("the frame does not hold the suspend");
    assert_eq!(session.pending_ready_events_handle().expect("ready event query"), 2);
    session.dispose_handle().expect("dispose");
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
fn the_host_may_still_decide_about_every_frame_a_suspend_wrote_ahead_of_itself() {
    for waiting in [1, 2, 6] {
        let session = NativeSession::with_event_limit(16);
        session.defer_presentation_handle().expect("defer");
        mark_test_terminal_physical(&session);
        let decide = |transaction: u64| {
            session
                .present_commit_handle(&transaction.to_string(), false)?
                .wait_handle()
                .map(|()| transaction)
        };
        let mut next = 1;
        // Suspended, resumed and suspended again: the second time nothing of the first is left.
        for round in 0..2 {
            let frames: Vec<u64> = (next..next + waiting).collect();
            next += waiting;
            for transaction in &frames {
                let batch = if *transaction == 1 {
                    root_batch(1)
                } else {
                    empty_commit_batch(*transaction)
                };
                // A new root each time: only those wait for the host.
                let mut context = context(*transaction);
                context.root_epoch = transaction.to_string();
                session.commit_with_context_handle(&batch, context).expect("admission");
            }
            let control = |suspended| {
                session
                    .suspend_terminal_handle(suspended)
                    .expect("control queued")
                    .wait_handle()
                    .expect("control ran");
            };
            control(true);
            let ready = session.pending_ready_events_handle().expect("ready events");
            assert_eq!(u64::try_from(ready).expect("count"), waiting, "round {round}");
            drain_ready_events(&session, 16);
            for transaction in &frames {
                assert_eq!(decide(*transaction).expect("already written"), *transaction);
                decide(*transaction).expect_err("decided once");
            }
            control(false);
        }
        session.dispose_handle().expect("dispose");
    }
}
