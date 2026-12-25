use super::*;

#[test]
pub(super) fn input_that_arrives_before_the_presentation_choice_does_not_refuse_it() {
    // A terminal reply or an early key can reach the session before the host has chosen how
    // frames are presented. Only a commit makes that choice too late.
    let failure = Arc::new(super::super::OutputFailureHook { armed: AtomicBool::new(false) });
    let session =
        NativeSession::with_event_limit_and_trusted_graphics_and_output_failure_hook(4, failure);
    session.feed_input_handle(b"a").expect("early input");

    session.defer_presentation_handle().expect("presentation chosen after early input");
}

#[test]
pub(super) fn a_commit_before_the_presentation_choice_refuses_it() {
    let failure = Arc::new(super::super::OutputFailureHook { armed: AtomicBool::new(false) });
    let session =
        NativeSession::with_event_limit_and_trusted_graphics_and_output_failure_hook(4, failure);
    session.commit_with_context_handle(&dense_text_batch(1), context(1)).expect("commit");

    let refused = session.defer_presentation_handle().expect_err("too late to defer");
    assert_eq!(refused.kind(), BindingErrorKind::InvalidState);
}

#[test]
pub(super) fn prepared_commit_discard_never_enters_native_output() {
    let failure = Arc::new(super::super::OutputFailureHook { armed: AtomicBool::new(true) });
    let session = NativeSession::with_event_limit_and_trusted_graphics_and_output_failure_hook(
        4,
        Arc::clone(&failure),
    );
    session.defer_presentation_handle().expect("defer presentation");
    session.commit_with_context_handle(&dense_text_batch(1), context(1)).expect("prepare");
    assert!(session.wait_for_commit_handle("1").expect("prepared layout"));
    let events = session.drain_events_handle(1).expect("prepared witness");
    assert_eq!(events[0].transaction, "1");
    assert!(failure.armed.load(Ordering::Acquire), "preparation must not attempt native output");
    assert_eq!(session.pending_output_handle().expect("pending output"), 0);
    assert!(session.last_applied_commit_handle().expect("applied state").is_none());
    session.present_commit_handle("1", true).expect("discard").wait_handle().expect("discarded");
    assert!(failure.armed.load(Ordering::Acquire), "discard must not attempt native output");
    assert!(session.last_applied_commit_handle().expect("applied state").is_none());
    session.commit_with_context_handle(&update_child_batch(2), context(2)).expect("replacement");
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
pub(super) fn discarded_layout_retains_mutations_for_successor_delta_without_publishing_authority()
{
    let session = NativeSession::with_event_limit(4);
    session.defer_presentation_handle().expect("defer presentation");
    session.commit_with_context_handle(&dense_text_batch(1), context(1)).expect("prepare");
    assert!(session.wait_for_commit_handle("1").expect("prepared"));
    session.drain_events_handle(1).expect("prepared witness");
    session.present_commit_handle("1", true).expect("discard").wait_handle().expect("discarded");
    assert!(session.last_applied_commit_handle().expect("authority").is_none());
    assert_eq!(session.pending_output_handle().expect("output"), 0);
    session.commit_with_context_handle(&update_child_batch(2), context(2)).expect("delta");
    assert!(session.wait_for_commit_handle("2").expect("delta prepared"));
    let events = session.drain_events_handle(1).expect("delta witness");
    assert_eq!(events[0].transaction, "2");
    session.present_commit_handle("2", false).expect("present").wait_handle().expect("presented");
    assert!(session.pending_output_handle().expect("output") > 0);
    assert_eq!(
        session.last_applied_commit_handle().expect("authority").expect("presented").transaction,
        "2"
    );
    session.dispose_handle().expect("dispose");
}

#[test]
pub(super) fn prepared_commit_installs_engine_only_after_presentation() {
    let session = NativeSession::with_event_limit(4);
    session.defer_presentation_handle().expect("defer presentation");
    session.commit_with_context_handle(&dense_text_batch(1), context(1)).expect("prepare");
    assert!(session.wait_for_commit_handle("1").expect("prepared"));
    session.drain_events_handle(1).expect("prepared witness");
    session.present_commit_handle("1", false).expect("present").wait_handle().expect("presented");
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
        session.last_applied_commit_handle().expect("applied").expect("retained frame").transaction,
        "1"
    );
    session.dispose_handle().expect("dispose");
}

#[test]
pub(super) fn completion_receipts_are_opt_in_per_transaction_and_outlive_the_event_drain() {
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
pub(super) fn a_failed_commit_publishes_no_completion_receipt() {
    let failure = Arc::new(OutputFailureHook { armed: AtomicBool::new(true) });
    let session = NativeSession::with_event_limit_and_trusted_graphics_and_output_failure_hook(
        4,
        Arc::clone(&failure),
    );
    session.enable_completion_receipts_handle().expect("arm receipts");
    session.commit_with_context_handle(&dense_text_batch(1), context(1)).expect("admission");
    #[expect(
        clippy::let_underscore_must_use,
        reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure"
    )]
    let _ = session.wait_for_commit_handle("1");
    assert!(!failure.armed.load(Ordering::Acquire), "the output failure was exercised");
    assert_eq!(session.completion_receipt_handle("1").expect("lookup"), None);
    session.dispose_handle().expect("dispose");
}

#[test]
pub(super) fn completion_receipt_residency_is_charged_once_per_transaction_and_stays_bounded() {
    let receipt = || super::super::WorkerCompletionReceiptState {
        receipt: crate::NativeWorkerCompletionReceipt::default(),
        ready_signaled: true,
        ready_publication_micros: None,
    };
    let mut state = super::super::SessionState::default();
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
    for transaction in 3..=(super::super::types::MAX_COMPLETION_RECEIPTS as u64 + 5) {
        state.record_completion_receipt(transaction, receipt());
    }
    assert_eq!(
        state.completion_receipt_resident_bytes().expect("saturated"),
        one * super::super::types::MAX_COMPLETION_RECEIPTS,
        "eviction keeps the residency at the bounded set"
    );
}

#[test]
pub(super) fn completion_receipts_keep_only_the_newest_bounded_set() {
    let mut state = super::super::SessionState::default();
    let newest = (super::super::types::MAX_COMPLETION_RECEIPTS as u64) + 3;
    for transaction in 1..=newest {
        state.record_completion_receipt(
            transaction,
            super::super::WorkerCompletionReceiptState {
                receipt: crate::NativeWorkerCompletionReceipt::default(),
                ready_signaled: true,
                ready_publication_micros: None,
            },
        );
    }
    assert_eq!(
        state.worker_completion_receipts.len(),
        super::super::types::MAX_COMPLETION_RECEIPTS
    );
    assert!(!state.worker_completion_receipts.contains_key(&1));
    assert!(!state.worker_completion_receipts.contains_key(&3));
    assert!(state.worker_completion_receipts.contains_key(&4));
    assert!(state.worker_completion_receipts.contains_key(&newest));
}

pub(super) fn context(transaction: u64) -> NativeCommitContext {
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
        contrast: None,
        modes: None,
        full_frame: None,
        recovery_of_transaction: None,
        reveal_focus: None,
        scroll: None,
        dark: None,
        hover_capable: None,
        selection: None,
        delta: None,
    }
}

#[test]
pub(super) fn effective_color_depth_clamps_context_and_profile_once() {
    let mut context = CommitContext {
        color_depth: Some(sytui_engine::AnsiColorDepth::TrueColor),
        profile: Some(ParsedOutputProfile {
            kind: OutputProfileKind::Terminfo,
            name: Some(String::from("xterm-256color")),
            color_depth: Some(sytui_engine::AnsiColorDepth::Ansi16),
            no_color: false,
            osc8: false,
            text_sizing: false,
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
pub(super) fn headless_style_depth_stays_unknown_without_explicit_profile() {
    let terminal = crate::terminal::NativeTerminal::new_headless(
        super::super::DEFAULT_COLUMNS,
        super::super::DEFAULT_ROWS,
        super::super::DEFAULT_OUTPUT_BYTES,
    )
    .expect("headless terminal");
    assert_eq!(
        super::super::style_cache_color_depth(&terminal, &CommitContext::default()),
        sytui_engine::StyleColorDepth::Unknown
    );

    let context = CommitContext {
        profile: Some(ParsedOutputProfile {
            kind: OutputProfileKind::Ansi,
            name: None,
            color_depth: None,
            no_color: false,
            osc8: false,
            text_sizing: false,
        }),
        ..CommitContext::default()
    };
    assert_eq!(
        super::super::style_cache_color_depth(&terminal, &context),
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
            text_sizing: false,
        }),
        ..CommitContext::default()
    };
    assert_eq!(
        super::super::style_cache_color_depth(&terminal, &conflicting),
        sytui_engine::StyleColorDepth::Ansi16
    );
}
