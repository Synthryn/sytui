use super::{prelude::*, rich_residency::settled, support::*};

/// A cursor-addressable route, so an incremental frame is a sparse patch.
fn context(revision: u64, root_epoch: u64) -> crate::NativeCommitContext {
    crate::NativeCommitContext {
        session_generation: String::from("1"),
        scene_revision: revision.to_string(),
        root_epoch: root_epoch.to_string(),
        columns: 20,
        rows: 6,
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
            text_sizing: None,
        }),
        capability_snapshot: None,
        reduced_motion: None,
        contrast: None,
        modes: Some(crate::NativeTerminalModes {
            alternate_screen: false,
            bracketed_paste: false,
            cursor: true,
            mouse: false,
        }),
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

/// Prepare `bytes`, then present or discard it and return what reached the terminal.
fn prepared(session: &NativeSession, bytes: &[u8], transaction: u64, discard: bool) -> String {
    session
        .commit_with_context_handle(bytes, context(transaction, transaction))
        .assert_value("admit");
    assert_eq!(drain_ready_events(session, 1)[0].transaction, transaction.to_string());
    session
        .present_commit_handle(&transaction.to_string(), discard)
        .assert_value("decide")
        .wait_handle()
        .assert_value("decided");
    settled(session);
    let output = session.drain_output_handle(u32::MAX).assert_value("output");
    String::from_utf8_lossy(&output).into_owned()
}

#[test]
fn a_discarded_probe_leaves_the_presented_frame_as_the_diff_baseline() {
    let session = NativeSession::with_event_limit(4);
    session.defer_presentation_handle().assert_value("defer");
    prepared(&session, &root_batch(1), 1, false);
    let scene = prepared(&session, &child_batch(2), 2, false);
    assert!(scene.contains("ready"), "the presented scene is painted: {scene:?}");

    // The overlay layout probe: laid out and rendered, never written.
    let probe = prepared(&session, &set_child_text_batch(3, "probe!"), 3, true);
    assert!(probe.is_empty(), "a discarded probe writes nothing");

    let next = prepared(&session, &set_child_text_batch(4, "ready!"), 4, false);
    assert!(!next.contains("\x1b[2J"), "an overlay-only change never clears the screen: {next:?}");
    assert!(next.contains('!'), "the changed cell is painted: {next:?}");
    assert!(!next.contains("ready"), "unchanged cells are not repainted: {next:?}");
    session.dispose_handle().assert_value("dispose");
}

/// What a commit without mutations under root `root_epoch` reports and writes, undecided.
fn undecided(session: &NativeSession, transaction: u64, root_epoch: u64) -> (bool, Vec<u8>) {
    let mut context = context(transaction, root_epoch);
    context.full_frame = None;
    session
        .commit_with_context_handle(&wire(transaction, Vec::new()), context)
        .assert_value("admit");
    let event = drain_ready_events(session, 1).remove(0);
    let presented = event.applied.assert_value("applied").presented;
    let output = session.drain_output_handle(u32::MAX).assert_value("output");
    (presented, Vec::clone(&output))
}

#[test]
fn only_a_frame_the_host_can_refuse_waits_for_its_decision() {
    let session = NativeSession::with_event_limit(4);
    session.defer_presentation_handle().assert_value("defer");
    prepared(&session, &root_batch(1), 1, false);
    prepared(&session, &child_batch(2), 2, false);

    // The accepted root again: written unasked, and the next commit is not held up either.
    assert!(undecided(&session, 3, 2).0);
    assert!(undecided(&session, 4, 2).0);
    let refused = session.present_commit_handle("4", false).expect_err("nothing left to decide");
    assert!(refused.to_string().contains("no prepared presentation"), "{refused}");

    // A new root waits, and so does the frame after a refused one.
    assert_eq!(undecided(&session, 5, 3), (false, Vec::new()));
    session
        .present_commit_handle("5", true)
        .assert_value("decide")
        .wait_handle()
        .assert_value("decided");
    settled(&session);
    assert_eq!(undecided(&session, 6, 2), (false, Vec::new()));
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn an_engine_read_does_not_wait_for_a_frame_the_host_has_yet_to_decide() {
    let session = NativeSession::with_event_limit(4);
    session.defer_presentation_handle().assert_value("defer");
    prepared(&session, &root_batch(1), 1, false);
    assert_eq!(undecided(&session, 2, 2), (false, Vec::new()));
    let target = crate::NativeInputTarget {
        session: String::from("1"),
        node: String::from("1"),
        generation: String::from("1"),
    };
    // A worker that stands still does not answer within the read's deadline.
    session.paint_detached_handle(&target, 20).assert_value("paint");
    session.read_computed_style_handle(&target).assert_value("read");
}
