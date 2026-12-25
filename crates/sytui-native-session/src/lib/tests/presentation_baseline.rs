use super::{prelude::*, rich_residency::settled, support::*};

/// A cursor-addressable route, so an incremental frame is a sparse patch.
fn context(revision: u64) -> crate::NativeCommitContext {
    crate::NativeCommitContext {
        session_generation: String::from("1"),
        scene_revision: revision.to_string(),
        root_epoch: String::from("0"),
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
    session.commit_with_context_handle(bytes, context(transaction)).assert_value("admit");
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
