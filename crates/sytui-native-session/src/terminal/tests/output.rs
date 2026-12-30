use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

use sytui_terminal::TerminalIoError;

use super::super::{
    NativeMouseModeRestoreStatus, NativeTerminal, OutputDelayHook, SplitFooterSettings,
    TerminalSize,
};
use super::support::*;

#[test]
fn injected_terminal_rejects_mouse_mode_lease_without_output() {
    let mut terminal = NativeTerminal::new_injected(80, 24, 1024).expect("injected terminal");

    assert!(terminal.set_mouse_mode_lease(true).is_err());
    assert_eq!(terminal.take_output(usize::MAX).expect("headless output"), [] as [u8; 0]);
    terminal.set_mouse_mode_lease(false).expect("headless release is a no-op");
    terminal.close().expect("headless close succeeds");
}

#[test]
fn split_footer_suspend_leaves_the_footer_and_resume_repaints_in_full() {
    let mut terminal = NativeTerminal::new_injected(80, 24, 1024).expect("injected terminal");
    terminal.enable_split_footer(SplitFooterSettings { rows: 3, ..SplitFooterSettings::default() });
    let _ = terminal.take_output(usize::MAX).expect("initial output");
    let cancel = AtomicBool::new(false);
    terminal.write_above(&["item".to_owned()], &cancel).expect("footer on screen");
    let _ = terminal.take_output(usize::MAX).expect("footer output");

    terminal.split_footer_frame(b"frame").expect("a painted footer");

    terminal.suspend(&cancel).expect("suspend");
    let output = terminal.take_output(usize::MAX).expect("suspend output");
    let below_footer = b"\x1b[2B\r\n";
    assert!(
        output.windows(below_footer.len()).any(|bytes| bytes == below_footer),
        "the footer is left with the cursor on a fresh row below it: {output:?}",
    );
    assert!(!terminal.split_footer_needs_repaint());
    terminal.resume().expect("resume");
    assert!(terminal.split_footer_needs_repaint());
}

/// A terminal showing one image and a footer, and a record of every byte it is sent.
fn image_and_a_footer() -> (NativeTerminal, Arc<OutputDelayHook>) {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    let plan = committed_graphics_fixture(0);
    terminal
        .write_committed_graphics_frame(b"", Some(&plan), 8, &AtomicBool::new(false))
        .expect("graphics frame");
    terminal.observe_probe_record(&kitty_reply(7, "kitty", "Gi=1", "OK")).expect("upload answer");
    terminal.observe_probe_record(&sign_of_life(7, "kitty")).expect("placement answer");
    assert!(terminal.runtime_kitty_frames.is_empty(), "the terminal confirmed the image");
    assert!(terminal.graphics.has_state(), "the terminal shows the image");
    terminal.enable_split_footer(SplitFooterSettings { rows: 3, ..SplitFooterSettings::default() });
    terminal.split_footer_frame(b"frame").expect("a painted footer");
    let written = OutputDelayHook::new();
    written.armed.store(false, Ordering::Release);
    terminal.set_output_delay_hook(Arc::clone(&written));
    (terminal, written)
}

#[test]
fn closing_a_suspended_terminal_writes_nothing_over_its_borrower() {
    let (mut terminal, written) = image_and_a_footer();
    terminal.suspend(&AtomicBool::new(false)).expect("suspend");
    let before = written.transcript();
    assert!(!before.is_empty(), "the suspend itself leaves the footer");
    assert!(!terminal.graphics.has_state(), "the image left with the app");

    terminal.close().expect("close while suspended");
    drop(terminal);
    assert_eq!(written.transcript(), before);
}

#[test]
fn closing_a_resumed_terminal_leaves_its_footer_again() {
    let (mut terminal, written) = image_and_a_footer();
    terminal.suspend(&AtomicBool::new(false)).expect("suspend");
    terminal.resume().expect("resume");
    terminal.split_footer_frame(b"frame").expect("the footer painted again");
    let before = written.transcript().len();

    terminal.close().expect("close after the resume");
    let output = written.transcript().split_off(before).concat();
    let footer_exit = b"\x1b[2B\r\n";
    assert!(output.windows(footer_exit.len()).any(|window| window == footer_exit), "{output:?}");
}

#[test]
fn native_close_completes_session_restore_after_mouse_release_failure() {
    let mut terminal = NativeTerminal::new_injected(80, 24, 1024).expect("injected terminal");
    terminal.fail_next_mouse_mode_release();

    terminal.close().expect("session restoration recovers the failed pre-release");
    assert_eq!(
        terminal.restoration_owner.mouse_mode_restore_status(),
        NativeMouseModeRestoreStatus::ConfirmedRestored,
    );
    terminal.take_output(usize::MAX).unwrap_err();
}

#[test]
fn injected_resize_updates_the_session_platform() {
    let mut terminal = NativeTerminal::new_injected(80, 24, 1024).expect("injected terminal");

    assert_eq!(terminal.resize(100, 30).expect("resize"), TerminalSize::new(100, 30));
    assert_eq!(terminal.resize(120, 40).expect("second resize"), TerminalSize::new(120, 40));
}

#[test]
fn committed_graphics_resize_abandons_stale_placements_before_cells() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    let plan = committed_graphics_fixture(0);
    terminal
        .write_committed_graphics_frame(b"", Some(&plan), 8, &AtomicBool::new(false))
        .expect("initial graphics frame");
    let _ = terminal.take_output(usize::MAX).expect("initial output");

    assert_eq!(terminal.resize(12, 6).expect("resize"), TerminalSize::new(12, 6));
    terminal
        .write_committed_graphics_frame(b"cells", None, 8, &AtomicBool::new(false))
        .expect("resize cleanup frame");
    assert_eq!(
        terminal.take_output(usize::MAX).expect("resize cleanup output"),
        b"\x1b_Ga=d,i=1,p=1,d=i\x1b\\\x1b_Ga=d,i=1,d=I\x1b\\cells"
    );
    assert!(!terminal.has_graphics_state());
}

#[test]
fn committed_near_graphics_warms_without_emitting_a_hidden_placement() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    let plan = committed_graphics_fixture_at(0, sytui_engine::PaintRect::new(80, 0, 8, 16), None);
    terminal
        .write_committed_graphics_frame(b"cells", Some(&plan), 8, &AtomicBool::new(false))
        .expect("near graphics frame");
    let output = terminal.take_output(usize::MAX).expect("output");
    assert!(output.windows(4).any(|window| window == b"a=t,"));
    assert!(!output.windows(4).any(|window| window == b"a=p,"));
    assert!(output.ends_with(b"cells"));
    assert_eq!(terminal.graphics.residency_count(), 1);
    assert_eq!(terminal.graphics.placement_count(), 0);
}

#[test]
fn injected_frame_cancellation_cleans_every_partial_control() {
    for (frame, prefix_len, cleanup) in interrupted_frames() {
        let mut terminal = NativeTerminal::new_injected(80, 24, 4096).expect("terminal");
        queue_write_results(&terminal, [Ok(prefix_len)]);
        let hook = OutputDelayHook::new();
        terminal.set_output_delay_hook(Arc::clone(&hook));
        let cancel = Arc::new(AtomicBool::new(false));
        let worker_cancel = Arc::clone(&cancel);
        let worker = std::thread::spawn(move || {
            let result = terminal.write_frame(frame, frame.len(), &worker_cancel);
            (terminal, result)
        });

        hook.entered.wait();
        cancel.store(true, Ordering::Release);
        hook.release.wait();
        let (terminal, result) = worker.join().expect("frame worker");
        assert!(result.is_err(), "cancellation must stop the frame");
        let mut expected = frame[..prefix_len].to_vec();
        expected.extend_from_slice(cleanup);
        assert_eq!(terminal.take_output(usize::MAX).expect("output"), expected);
    }
}

#[test]
fn injected_frame_budget_cleanup_covers_every_partial_control() {
    for (frame, prefix_len, cleanup) in interrupted_frames() {
        let mut terminal = NativeTerminal::new_injected(80, 24, 4096).expect("terminal");
        queue_write_results(&terminal, [Ok(prefix_len)]);

        let result = terminal.write_frame(frame, 1, &AtomicBool::new(false));
        assert!(result.is_err(), "the write budget must stop the frame");
        let mut expected = frame[..prefix_len].to_vec();
        expected.extend_from_slice(cleanup);
        assert_eq!(terminal.take_output(usize::MAX).expect("output"), expected);
    }
}

#[test]
fn injected_frame_zero_progress_cleanup_covers_every_partial_control() {
    for (frame, prefix_len, cleanup) in interrupted_frames() {
        let mut terminal = NativeTerminal::new_injected(80, 24, 4096).expect("terminal");
        queue_write_results(&terminal, [Ok(prefix_len), Ok(0)]);

        let result = terminal.write_frame(frame, frame.len(), &AtomicBool::new(false));
        assert!(result.is_err(), "zero progress must stop the frame");
        let mut expected = frame[..prefix_len].to_vec();
        expected.extend_from_slice(cleanup);
        assert_eq!(terminal.take_output(usize::MAX).expect("output"), expected);
    }
}

#[test]
fn output_fenced_graphics_frame_recovers_before_the_next_cell_frame() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    without_zlib_proof(&mut terminal, 7);
    let plan = committed_graphics_fixture(0);
    queue_write_results(&terminal, [Ok(10_000), Err(TerminalIoError::Failed)]);
    let result =
        terminal.write_committed_graphics_frame(b"", Some(&plan), 8, &AtomicBool::new(false));
    let error = result.expect_err("partial transfer must fail");
    assert!(error.is_output_fenced());
    let _ = terminal.take_output(usize::MAX).expect("partial output");

    terminal
        .write_committed_graphics_frame(b"cells", None, 8, &AtomicBool::new(false))
        .expect("recovery cleanup and cell frame");
    let output = terminal.take_output(usize::MAX).expect("recovered output");
    assert!(output.windows(4).any(|window| window == b"a=d,"));
    assert!(output.ends_with(b"cells"));
}

#[test]
fn output_fence_clears_when_failed_graphics_route_is_replaced() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    without_zlib_proof(&mut terminal, 7);
    queue_write_results(&terminal, [Ok(10_000), Err(TerminalIoError::Failed)]);
    let failure = terminal
        .write_committed_graphics_frame(
            b"",
            Some(&committed_graphics_fixture(0)),
            8,
            &AtomicBool::new(false),
        )
        .expect_err("partial transfer must fail");
    assert!(failure.is_output_fenced());
    let _ = terminal.take_output(usize::MAX).expect("partial output");

    terminal
        .install_trusted_graphics_for_test(8, "replacement", 10, 5, 8, 16, 80, 80)
        .expect("replacement test evidence");
    terminal
        .write_committed_graphics_frame(b"cells", None, 8, &AtomicBool::new(false))
        .expect("replacement route recovery");
    let output = terminal.take_output(usize::MAX).expect("recovered output");
    assert_eq!(output, b"cells");
    assert!(!output.windows(4).any(|window| window == b"a=d,"));
    assert!(terminal.graphics_cleanup.is_none());
    assert!(!terminal.graphics.has_state());
}

#[test]
fn committed_promotion_fallback_suppresses_the_graphics_placement() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    let text = sytui_engine::PaintNode::native_text_with_source(
        sytui_engine::PaintResourceRef::native_text(7, 1).expect("text resource"),
        sytui_engine::PaintRect::new(0, 0, 4, 2),
        sytui_engine::NativeTextSource::new("text").expect("source"),
    );
    let paint = sytui_engine::PaintIR::from_nodes(vec![sytui_engine::PaintNode::transform(
        sytui_engine::PaintRect::new(0, 0, 4, 2),
        sytui_engine::PaintTransform::translation(1, 0),
        vec![text],
    )])
    .expect("paint");
    let plan = committed_graphics_fixture(1)
        .with_paint_profile(paint, sytui_engine::RasterPromotionProfile::unsupported())
        .expect("promotion analysis");
    terminal
        .write_committed_graphics_frame(b"cells", Some(&plan), 8, &AtomicBool::new(false))
        .expect("cell fallback");
    let output = terminal.take_output(usize::MAX).expect("output");
    assert_eq!(output, b"cells");
}

#[test]
fn cleanup_failure_retains_old_graphics_ownership_for_retry() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    let plan = committed_graphics_fixture(0);
    terminal
        .write_committed_graphics_frame(b"", Some(&plan), 8, &AtomicBool::new(false))
        .expect("initial graphics frame");
    let _ = terminal.take_output(usize::MAX).expect("initial output");

    queue_write_results(&terminal, [Err(TerminalIoError::Failed)]);
    terminal.write_committed_graphics_frame(b"", None, 8, &AtomicBool::new(false)).unwrap_err();
    assert!(terminal.graphics.has_state());

    terminal
        .write_committed_graphics_frame(b"", None, 8, &AtomicBool::new(false))
        .expect("cleanup retry");
    assert!(!terminal.graphics.has_state());
    let output = terminal.take_output(usize::MAX).expect("cleanup output");
    assert!(output.windows(4).any(|window| window == b"a=d,"));
}

#[test]
fn unchanged_committed_graphics_plan_emits_only_changed_cell_bytes() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    let plan = committed_graphics_fixture(0);
    terminal
        .write_committed_graphics_frame(b"cells", Some(&plan), 8, &AtomicBool::new(false))
        .expect("initial frame");
    let _ = terminal.take_output(usize::MAX).expect("initial output");
    terminal
        .write_committed_graphics_frame(b"cells", Some(&plan), 8, &AtomicBool::new(false))
        .expect("unchanged frame");
    assert_eq!(terminal.take_output(usize::MAX).expect("unchanged output"), [] as [u8; 0]);
}

#[test]
fn proven_interactive_movement_reuses_resource_and_placement() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    allow_static_composition(&mut terminal, 7);

    let initial = committed_graphics_fixture(0);
    terminal
        .write_committed_graphics_frame(b"cells", Some(&initial), 8, &AtomicBool::new(false))
        .expect("initial frame");
    let _ = terminal.take_output(usize::MAX).expect("initial output");

    let moved = committed_graphics_fixture_at(
        0,
        sytui_engine::PaintRect::new(8, 0, 8, 16),
        Some(sytui_engine::PaintRect::new(8, 0, 8, 16)),
    );
    terminal
        .write_committed_graphics_frame(b"cells", Some(&moved), 8, &AtomicBool::new(false))
        .expect("movement frame");
    assert_eq!(
        terminal.take_output(usize::MAX).expect("movement output"),
        b"\x1b7\x1b[1;2H\x1b_Ga=p,q=1,i=1,p=1,x=0,y=0,w=64,h=64,c=1,r=1,C=1,z=-1024\x1b\\\x1b8\x1b[5n"
    );
    assert_eq!(terminal.graphics.resource_count(), 1);
    assert_eq!(terminal.graphics.residency_count(), 1);
    assert_eq!(terminal.graphics.placement_count(), 1);
}

#[test]
fn changed_cells_update_the_idle_cache_before_later_graphics_movement() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    allow_static_composition(&mut terminal, 7);

    let initial = committed_graphics_fixture(0);
    terminal
        .write_committed_graphics_frame(b"cells", Some(&initial), 8, &AtomicBool::new(false))
        .expect("initial frame");
    let _ = terminal.take_output(usize::MAX).expect("initial output");

    terminal
        .write_committed_graphics_frame(b"changed", Some(&initial), 8, &AtomicBool::new(false))
        .expect("changed cells");
    assert_eq!(terminal.take_output(usize::MAX).expect("changed output"), b"changed");

    let moved = committed_graphics_fixture_at(
        0,
        sytui_engine::PaintRect::new(8, 0, 8, 16),
        Some(sytui_engine::PaintRect::new(8, 0, 8, 16)),
    );
    terminal
        .write_committed_graphics_frame(b"changed", Some(&moved), 8, &AtomicBool::new(false))
        .expect("movement frame");
    assert_eq!(
        terminal.take_output(usize::MAX).expect("movement output"),
        b"\x1b7\x1b[1;2H\x1b_Ga=p,q=1,i=1,p=1,x=0,y=0,w=64,h=64,c=1,r=1,C=1,z=-1024\x1b\\\x1b8\x1b[5n"
    );
}

#[test]
fn committed_reference_scene_has_exact_initial_reconnect_and_cleanup_frames() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    allow_static_composition(&mut terminal, 7);
    let initial = reference_graphics_plan(7);
    assert_eq!(initial.paint().map(sytui_engine::PaintIR::node_count), Some(4));
    assert_eq!(initial.resources().len(), 1);
    assert_eq!(initial.resources()[0].byte_len(), 16 * 8 * 4);
    let transfer = expected_transfer();
    let placements = [
        b"\x1b[1;1H\x1b_Ga=p,q=1,i=1,p=1,x=4,y=2,w=7,h=4,c=2,r=1,C=1,z=-1024\x1b\\".as_slice(),
        b"\x1b[2;3H\x1b_Ga=p,q=1,i=1,p=2,x=4,y=2,w=7,h=4,c=2,r=1,C=1,z=-1024\x1b\\".as_slice(),
    ];
    terminal
        .write_committed_graphics_frame(b"cells", Some(&initial), 8, &AtomicBool::new(false))
        .expect("initial graphics frame");
    let initial_output = terminal.take_output(usize::MAX).expect("initial output");
    assert_eq!(
        initial_output,
        [transfer.as_slice(), b"cells\x1b7", placements[0], placements[1], b"\x1b8\x1b[5n"]
            .concat()
    );
    assert_eq!(terminal.graphics.resource_count(), 1);
    assert_eq!(terminal.graphics.residency_count(), 1);
    assert_eq!(terminal.graphics.placement_count(), 2);

    terminal
        .install_trusted_graphics_for_test(8, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("reconnected test evidence");
    allow_static_composition(&mut terminal, 8);
    let reconnect = reference_graphics_plan(8);
    terminal
        .write_committed_graphics_frame(b"cells", Some(&reconnect), 8, &AtomicBool::new(false))
        .expect("reconnect graphics frame");
    let reconnect_output = terminal.take_output(usize::MAX).expect("reconnect output");
    let stale = [
        b"\x1b_Ga=d,i=1,p=1,d=i\x1b\\".as_slice(),
        b"\x1b_Ga=d,i=1,p=2,d=i\x1b\\",
        b"\x1b_Ga=d,i=1,d=I\x1b\\",
    ]
    .concat();
    assert_eq!(
        reconnect_output,
        [&stale, transfer.as_slice(), b"cells\x1b7", placements[0], placements[1], b"\x1b8\x1b[5n"]
            .concat()
    );
    assert_eq!(terminal.graphics.residency_count(), 1);
    assert_eq!(terminal.graphics.placement_count(), 2);

    terminal
        .write_committed_graphics_frame(b"cells", None, 8, &AtomicBool::new(false))
        .expect("graphics cleanup");
    let cleanup_output = terminal.take_output(usize::MAX).expect("cleanup output");
    assert_eq!(
        apc_frames(&cleanup_output),
        vec![
            b"\x1b_Ga=d,i=1,p=1,d=i\x1b\\".as_slice(),
            b"\x1b_Ga=d,i=1,p=2,d=i\x1b\\".as_slice(),
            b"\x1b_Ga=d,i=1,d=I\x1b\\".as_slice(),
        ]
    );
    assert_eq!(terminal.graphics.resource_count(), 0);
    assert_eq!(terminal.graphics.residency_count(), 0);
    assert_eq!(terminal.graphics.placement_count(), 0);
    assert!(!terminal.graphics.has_state());

    terminal
        .write_committed_graphics_frame(b"forced-cells", None, 8, &AtomicBool::new(false))
        .expect("forced-cell frame");
    assert_eq!(terminal.take_output(usize::MAX).expect("forced-cell output"), b"forced-cells");
}

#[test]
fn committed_below_text_threshold_z_values_emit_safe_ordered_bytes() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    allow_static_composition(&mut terminal, 7);
    let initial = reference_graphics_plan_with_z(
        7,
        [i32::MIN, sytui_terminal::KITTY_Z_INDEX_CELL_BACKGROUND_THRESHOLD],
    );
    terminal
        .write_committed_graphics_frame(b"cells", Some(&initial), 8, &AtomicBool::new(false))
        .expect("initial graphics frame");
    let output = terminal.take_output(usize::MAX).expect("initial output");
    let transfer = expected_transfer();
    assert_eq!(
        output,
        [
            transfer.as_slice(),
            b"cells\x1b7",
            b"\x1b[1;1H\x1b_Ga=p,q=1,i=1,p=1,x=4,y=2,w=7,h=4,c=2,r=1,C=1,z=-1024\x1b\\".as_slice(),
            b"\x1b[2;3H\x1b_Ga=p,q=1,i=1,p=2,x=4,y=2,w=7,h=4,c=2,r=1,C=1,z=-1024\x1b\\".as_slice(),
            b"\x1b8\x1b[5n",
        ]
        .concat()
    );
}

#[test]
fn resize_invalidates_cell_cache_before_replaying_same_graphics_frame() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    allow_static_composition(&mut terminal, 7);
    let initial = reference_graphics_plan(7);
    terminal
        .write_committed_graphics_frame(b"cells", Some(&initial), 8, &AtomicBool::new(false))
        .expect("initial graphics frame");
    let _ = terminal.take_output(usize::MAX).expect("initial output");

    assert_eq!(terminal.resize(10, 5).expect("resize"), TerminalSize::new(10, 5));
    assert!(terminal.graphics.has_state());
    terminal
        .install_trusted_graphics_for_test(8, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("resized trusted test evidence");
    allow_static_composition(&mut terminal, 8);
    let resized = reference_graphics_plan(8);
    terminal
        .write_committed_graphics_frame(b"cells", Some(&resized), 8, &AtomicBool::new(false))
        .expect("resized graphics frame");
    let output = terminal.take_output(usize::MAX).expect("resized output");
    assert!(output.windows(5).any(|window| window == b"cells"));
    assert!(output.windows(4).any(|window| window == b"a=d,"));
    assert!(output.windows(4).any(|window| window == b"a=t,"));
    assert_eq!(terminal.graphics.resource_count(), 1);
    assert_eq!(terminal.graphics.residency_count(), 1);
    assert_eq!(terminal.graphics.placement_count(), 2);
}

#[test]
fn the_first_frame_in_a_smaller_window_takes_the_old_pictures_away_in_its_own_update() {
    let mut terminal =
        NativeTerminal::new_injected(10, 8, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 8, 8, 16, 80, 128)
        .expect("trusted test evidence");
    let low = sytui_engine::PaintRect::new(0, 96, 8, 16);
    let tall = committed_graphics_fixture_rows(0, 8, low, Some(low));
    terminal
        .write_committed_graphics_frame(b"tall", Some(&tall), 8, &AtomicBool::new(false))
        .expect("frame before the resize");
    let _ = terminal.take_output(usize::MAX).expect("output before the resize");

    terminal.resize(10, 5).expect("resize");
    terminal
        .install_trusted_graphics_for_test(8, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("evidence at the new size");
    terminal.prove_synchronized_output(terminal.probe_generation());
    allow_static_composition(&mut terminal, 8);
    let cells = b"\x1b[?2026h\x1b[2J\x1b[Hsmall\x1b[?2026l";
    let plan = reference_graphics_plan(8);
    terminal
        .write_committed_graphics_frame(cells, Some(&plan), 8, &AtomicBool::new(false))
        .expect("first frame at the new size");
    let output = terminal.take_output(usize::MAX).expect("output after the resize");
    let output = String::from_utf8(output).expect("text");

    // Nothing but the one update: whatever the terminal shows changes from the old page to the
    // new one at once.
    let update = output
        .strip_prefix("\x1b[?2026h")
        .and_then(|rest| rest.strip_suffix("\x1b[?2026l"))
        .unwrap_or_else(|| panic!("{output:?} is one update"));
    assert!(!update.contains("\x1b[?2026"), "{update:?}");
    let place = |part: &str| update.find(part).unwrap_or_else(|| panic!("{part} in {update:?}"));
    assert!(place("a=d,i=1,p=1,d=i") < place("small") && place("small") < place("a=p,"));
}

#[test]
fn committed_graphics_scroll_uses_translated_origin_once_and_retires_exactly() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");

    let nested = committed_graphics_fixture_at(
        0,
        sytui_engine::PaintRect::new(-24, -16, 32, 32),
        Some(sytui_engine::PaintRect::new(0, 0, 8, 16)),
    );
    terminal
        .write_committed_graphics_frame(b"", Some(&nested), 8, &AtomicBool::new(false))
        .expect("nested graphics frame");
    let initial = terminal.take_output(usize::MAX).expect("initial output");
    assert!(initial.ends_with(
        b"\x1b7\x1b[1;1H\x1b_Ga=p,q=1,i=1,p=1,x=48,y=32,w=16,h=32,c=1,r=1,C=1,z=-1024\x1b\\\x1b8\x1b[5n"
    ));

    let moved = committed_graphics_fixture_at(
        0,
        sytui_engine::PaintRect::new(8, 0, 8, 16),
        Some(sytui_engine::PaintRect::new(8, 0, 8, 16)),
    );
    terminal
        .write_committed_graphics_frame(b"", Some(&moved), 8, &AtomicBool::new(false))
        .expect("moved graphics frame");
    assert_eq!(
        terminal.take_output(usize::MAX).expect("movement output"),
        b"\x1b7\x1b[1;2H\x1b_Ga=p,q=1,i=1,p=2,x=0,y=0,w=64,h=64,c=1,r=1,C=1,z=-1024\x1b\\\x1b8\x1b[5n\x1b_Ga=d,i=1,p=1,d=i\x1b\\"
    );

    let retired = committed_graphics_fixture_at(0, sytui_engine::PaintRect::new(8, 0, 8, 16), None);
    terminal
        .write_committed_graphics_frame(b"", Some(&retired), 8, &AtomicBool::new(false))
        .expect("retired graphics frame");
    assert_eq!(
        terminal.take_output(usize::MAX).expect("retirement output"),
        b"\x1b_Ga=d,i=1,p=2,d=i\x1b\\\x1b_Ga=d,i=1,d=I\x1b\\"
    );
    assert!(!terminal.has_graphics_state());
}

#[test]
fn a_frame_without_images_keeps_a_closed_overlay_for_reopening() {
    let holds = |bytes: &[u8], needle: &[u8]| bytes.windows(needle.len()).any(|w| w == needle);
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    terminal.graphics =
        std::mem::take(&mut terminal.graphics).with_virtual_placements_on_upload(true);
    let open = committed_graphics_fixture(0);
    let mut write = |graphics: &sytui_engine::GraphicsFramePlan| {
        terminal
            .write_committed_graphics_frame(b"cells", Some(graphics), 8, &AtomicBool::new(false))
            .expect("graphics frame");
        let output = terminal.take_output(usize::MAX).expect("output");
        if holds(&output, b"a=t,") {
            terminal.observe_probe_record(&kitty_reply(7, "kitty", "Gi=1", "OK")).expect("answer");
        }
        output
    };
    assert!(holds(&write(&open), b"a=t,"), "the first opening uploads");

    let empty = empty_graphics_fixture(5);
    assert!(empty.is_noop() && empty.resources().is_empty());
    let closed = write(&empty);
    assert!(holds(&closed, b"a=d"), "closing removes the placement");
    assert!(!holds(&closed, b"d=I"), "closing keeps the pixels");

    let reopened = write(&open);
    assert!(holds(&reopened, b"a=p,"), "reopening places the image");
    assert!(!holds(&reopened, b"a=t,"), "reopening does not upload it again");
}

#[test]
fn one_commit_lowers_its_graphics_once_and_the_write_releases_the_plan() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    let graphics = committed_graphics_fixture(0);

    let verdict = terminal.lower_committed_graphics(&graphics).expect("plan for the verdict");
    let count = terminal.lower_committed_graphics(&graphics).expect("plan for the count");
    assert!(Arc::ptr_eq(&verdict, &count), "the same graphics lower to one shared plan");
    let rasterized = graphics.resources()[0].pixels();
    assert!(verdict.resources[0].rgba.is_same_buffer(rasterized), "the plan copied the pixels");
    drop(count);

    terminal
        .write_committed_graphics_frame(b"", Some(&graphics), 8, &AtomicBool::new(false))
        .expect("graphics frame");
    assert_eq!(Arc::strong_count(&verdict), 1, "the write keeps no copy of the pixels");
    let output = terminal.take_output(usize::MAX).expect("output");
    assert!(output.windows(4).any(|window| window == b"a=t,"), "the shared plan uploads");
}

#[test]
fn changed_graphics_or_evidence_lower_again() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    let first = committed_graphics_fixture(0);
    let moved = committed_graphics_fixture_at(
        0,
        sytui_engine::PaintRect::new(8, 0, 8, 16),
        Some(sytui_engine::PaintRect::new(8, 0, 8, 16)),
    );

    let lowered = terminal.lower_committed_graphics(&first).expect("first plan");
    let relowered = terminal.lower_committed_graphics(&moved).expect("moved plan");
    assert_eq!(lowered.placements[0].destination.x, 0);
    assert_eq!(relowered.placements[0].destination.x, 8, "a moved placement is not served stale");

    terminal
        .install_trusted_graphics_for_test(8, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("reconnected test evidence");
    assert!(
        terminal.lower_committed_graphics(&moved).is_none(),
        "a plan lowered under evidence that no longer holds is not reused"
    );
}

#[test]
fn resume_sends_an_unchanged_picture_frame_once() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    let plan = committed_graphics_fixture(0);
    let cancel = AtomicBool::new(false);
    let paint = |terminal: &mut NativeTerminal| {
        terminal.write_committed_graphics_frame(b"cells", Some(&plan), 8, &cancel).expect("frame");
        String::from_utf8_lossy(&terminal.take_output(usize::MAX).expect("output")).into_owned()
    };
    paint(&mut terminal);
    terminal.suspend(&cancel).expect("suspend");
    terminal.resume().expect("resume");
    let _ = terminal.take_output(usize::MAX).expect("resume output");

    let first = paint(&mut terminal);
    let second = paint(&mut terminal);
    assert!(first.contains("cells"), "{first:?}");
    assert_eq!(first.matches("a=p,").count(), 1, "{first:?}");
    assert!(first.matches("a=t,").count() <= 1, "{first:?}");
    assert!(!second.contains("cells") && !second.contains("a=t,"), "{second:?}");
}
