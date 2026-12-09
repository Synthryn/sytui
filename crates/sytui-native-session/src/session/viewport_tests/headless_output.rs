use super::*;

#[test]
fn failed_frame_lowering_does_not_publish_engine_or_output_state() {
    let session = NativeSession::with_event_limit_and_mode(4, NativeTerminalMode::Headless);
    let mut invalid = context(1);
    // Two nodes cannot both hold focus.
    invalid.style_states = Some(vec![style_state(1, 1, Some(true)), style_state(2, 1, Some(true))]);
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
    let error =
        session.drain_events_handle(1).expect_err("invalid target lowering must fail the frame");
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
    assert_ne!(session.drain_output_handle(u32::MAX).expect("recovered output"), [] as [u8; 0]);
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
    invalid.style_states = Some(vec![style_state(1, 1, Some(true)), style_state(2, 1, Some(true))]);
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
    session.drain_events_handle(1).expect_err("invalid lowering must fail without clearing output");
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
        text_sizing: None,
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
        text_sizing: None,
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
        text_sizing: None,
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
        text_sizing: None,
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
    control.commit_with_context_handle(&root_batch(1), context(1)).expect("control root accepted");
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

/// An ANSI frame at `depth` with the cursor controls a sparse repaint needs.
fn depth_context(transaction: u64, depth: &str) -> NativeCommitContext {
    let mut commit = context(transaction);
    commit.profile = Some(NativeOutputProfile {
        kind: String::from("ansi"),
        name: None,
        color_depth: None,
        no_color: None,
        osc8: None,
        text_sizing: None,
    });
    commit.color_depth = Some(depth.to_owned());
    commit.modes = Some(NativeTerminalModes {
        alternate_screen: false,
        bracketed_paste: false,
        cursor: true,
        mouse: false,
    });
    commit
}

/// The second commit of a session whose first frame was drawn at `first` and whose second, with
/// no change to the scene, is drawn at `second`.
fn output_after_depth_change(first: &str, second: &str) -> String {
    let session = NativeSession::with_event_limit_and_mode(4, NativeTerminalMode::Headless);
    session
        .commit_with_context_handle(&styled_root_batch(1), depth_context(1, first))
        .assert_value("first frame accepted");
    drain_ready_events(&session, 1);
    session.drain_output_handle(u32::MAX).assert_value("first frame output");
    let unchanged = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![Mutation::Commit { transaction: TransactionId::new(2).assert_value("transaction") }],
    )
    .assert_value("unchanged batch")
    .encode()
    .assert_value("encoded unchanged batch");
    session
        .commit_with_context_handle(&unchanged, depth_context(2, second))
        .assert_value("second frame accepted");
    drain_ready_events(&session, 1);
    String::from_utf8(session.drain_output_handle(u32::MAX).assert_value("second frame output"))
        .assert_value("ANSI output")
}

#[test]
fn a_frame_at_a_deeper_color_depth_repaints_every_cell() {
    // A remote route draws monochrome until the terminal proves truecolor. The scene does not
    // change then, so a sparse diff would leave the colors it could not write unpainted.
    let upgraded = output_after_depth_change("monochrome", "truecolor");
    assert!(upgraded.contains("\x1b[2J"), "{upgraded:?}");
    assert!(upgraded.contains("styled"), "{upgraded:?}");
    assert!(upgraded.contains("38;2;"), "{upgraded:?}");
}

#[test]
fn a_frame_at_the_same_color_depth_stays_sparse() {
    let unchanged = output_after_depth_change("truecolor", "truecolor");
    assert!(!unchanged.contains("styled"), "{unchanged:?}");
    assert!(!unchanged.contains("\x1b[2J"), "{unchanged:?}");
}

#[test]
fn a_frame_that_drops_to_monochrome_keeps_the_colors_on_screen() {
    // A route that fails its color proof for a moment must not blank the screen with a repaint
    // that has no colors; the repaint comes when the proof returns.
    let dropped = output_after_depth_change("truecolor", "monochrome");
    assert!(!dropped.contains("\x1b[2J"), "{dropped:?}");
}

#[test]
fn a_frame_after_the_terminal_resizes_and_back_repaints_every_cell() {
    // A terminal resized away and back may have clipped or reflowed what it showed. When the
    // frame at the other size is never drawn, the next frame at the old size must still repaint
    // instead of diffing against a screen the terminal no longer shows.
    let session = NativeSession::with_event_limit_and_mode(4, NativeTerminalMode::Headless);
    session
        .commit_with_context_handle(&styled_root_batch(1), depth_context(1, "truecolor"))
        .assert_value("first frame accepted");
    drain_ready_events(&session, 1);
    session.drain_output_handle(u32::MAX).assert_value("first frame output");
    session.resize_handle(40, 10).assert_value("resize away admitted");
    session.resize_handle(20, 4).assert_value("resize back admitted");
    let unchanged = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![Mutation::Commit { transaction: TransactionId::new(2).assert_value("transaction") }],
    )
    .assert_value("unchanged batch")
    .encode()
    .assert_value("encoded unchanged batch");
    let mut second = depth_context(2, "truecolor");
    second.session_generation = String::from("3");
    session.commit_with_context_handle(&unchanged, second).assert_value("second frame accepted");
    drain_ready_events(&session, 1);
    let output =
        String::from_utf8(session.drain_output_handle(u32::MAX).assert_value("second output"))
            .assert_value("ANSI output");
    assert!(output.contains("\x1b[2J"), "{output:?}");
    assert!(output.contains("styled"), "{output:?}");
}
