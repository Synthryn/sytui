use super::*;

#[test]
fn oversized_graphics_upload_writes_cells_without_bridge_state() {
    // An upload over the encoded-byte limit must not fail the commit: the
    // frame's cells are written and no graphics state is published.
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    let mut budget = GraphicsBudget::default_budget();
    budget.max_encoded_bytes = 1;
    let plan = committed_graphics_fixture(0)
        .with_budget(budget)
        .expect("small graphics budget remains a valid plan");

    assert!(terminal.renders_kitty_graphics());
    terminal
        .write_committed_graphics_frame(b"cells", Some(&plan), 8, &AtomicBool::new(false))
        .expect("cells are written without graphics");
    assert_eq!(terminal.graphics.resource_count(), 0);
    assert_eq!(terminal.graphics.residency_count(), 0);
    assert_eq!(terminal.graphics.placement_count(), 0);
    assert_eq!(terminal.graphics_uploads_in_flight, 0);
    assert!(!terminal.has_graphics_state());
    // The cells were composed under graphics; the change to cells makes the host
    // repaint a complete cell frame.
    assert_eq!(terminal.observation().render_backend, "cell");
    let output = terminal.take_output(usize::MAX).expect("output");
    assert!(output.windows(5).any(|window| window == b"cells"));
    assert!(!output.windows(3).any(|window| window == b"\x1b_G"));
}

#[test]
fn cleanup_preparation_failure_emits_no_graphics_bytes() {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    let hook = Arc::new(AtomicBool::new(true));
    terminal.set_cleanup_preparation_failure_hook(Arc::clone(&hook));
    let failure = terminal
        .write_committed_graphics_frame(
            b"cells",
            Some(&committed_graphics_fixture(0)),
            8,
            &AtomicBool::new(false),
        )
        .expect_err("cleanup preparation failure");
    assert!(matches!(failure, CommittedFrameError::Preparation(_)));
    assert!(!hook.load(Ordering::Acquire));
    assert_eq!(terminal.take_output(usize::MAX).expect("output"), [] as [u8; 0]);
    assert_eq!(terminal.graphics.resource_count(), 0);
    assert_eq!(terminal.graphics.residency_count(), 0);
    assert_eq!(terminal.graphics.placement_count(), 0);
    assert!(!terminal.has_graphics_state());
}

#[test]
fn injected_frame_failure_matrix_preserves_atomic_planes_and_recovers() {
    let plan = committed_graphics_fixture(0);
    let mut baseline =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    baseline
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    baseline
        .write_committed_graphics_frame(b"cells", Some(&plan), 8, &AtomicBool::new(false))
        .expect("baseline frame");
    let baseline_output = baseline.take_output(usize::MAX).expect("baseline output");
    let graphics_prefixes =
        [0, 1, baseline_output.len() / 2, baseline_output.len().saturating_sub(1)];

    for prefix in graphics_prefixes {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");
        if prefix == 0 {
            queue_write_results(&terminal, [Ok(0)]);
        } else {
            queue_write_results(&terminal, [Ok(prefix), Err(TerminalIoError::Failed)]);
        }
        let failure = terminal
            .write_committed_graphics_frame(b"cells", Some(&plan), 8, &AtomicBool::new(false))
            .expect_err("graphics write failure");
        assert!(matches!(failure, CommittedFrameError::Output(_)));
        assert_eq!(terminal.graphics.resource_count(), 0);
        assert_eq!(terminal.graphics.residency_count(), 0);
        assert_eq!(terminal.graphics.placement_count(), 0);
        assert!(terminal.graphics_cleanup.is_some());
        let _ = terminal.take_output(usize::MAX).expect("partial graphics output");

        terminal
            .write_committed_graphics_frame(b"recovered", None, 8, &AtomicBool::new(false))
            .expect("recovery frame");
        let output = terminal.take_output(usize::MAX).expect("recovery output");
        assert!(output.ends_with(b"recovered"));
        assert_eq!(terminal.graphics.resource_count(), 0);
        assert_eq!(terminal.graphics.residency_count(), 0);
        assert_eq!(terminal.graphics.placement_count(), 0);
        assert!(terminal.graphics_cleanup.is_none());
    }

    for prefix in [0, 1, 3, 4] {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        if prefix == 0 {
            queue_write_results(&terminal, [Ok(0)]);
        } else {
            queue_write_results(&terminal, [Ok(prefix), Err(TerminalIoError::Failed)]);
        }
        let failure = terminal
            .write_committed_graphics_frame(b"cells", None, 8, &AtomicBool::new(false))
            .expect_err("cell write failure");
        assert!(matches!(failure, CommittedFrameError::Output(_)));
        assert_eq!(terminal.graphics.resource_count(), 0);
        assert_eq!(terminal.graphics.residency_count(), 0);
        assert!(terminal.graphics_cleanup.is_some());
        let _ = terminal.take_output(usize::MAX).expect("partial cell output");

        terminal
            .write_committed_graphics_frame(b"recovered", None, 8, &AtomicBool::new(false))
            .expect("cell recovery frame");
        let output = terminal.take_output(usize::MAX).expect("cell recovery output");
        assert!(output.ends_with(b"recovered"));
        assert!(!output.windows(b"cells".len()).any(|window| window == b"cells"));
        assert!(terminal.graphics_cleanup.is_none());
    }
}
