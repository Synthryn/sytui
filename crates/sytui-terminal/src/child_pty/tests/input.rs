use super::*;

#[test]
fn input_bridge_forwards_ordered_text_and_bracketed_paste() {
    let bytes = Arc::new(Mutex::new(Vec::new()));
    let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
    let spawner = InputSpawner {
        writer: RecordingWriter::new(Arc::clone(&bytes), 2),
        process: process.clone(),
    };
    let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
    let mut child = ChildPty::spawn_with(options, &spawner).expect("input PTY spawn");
    let mut bridge = crate::ChildPtyInputBridge::new();
    bridge.mount(&child).expect("mount input PTY");
    bridge.set_focus(true);
    assert_eq!(
        bridge
            .forward_event(&mut child, &crate::InputEvent::Text(String::from("ab")))
            .expect("text input"),
        2
    );
    child
        .model
        .apply(ChildVtOperation::Mode(ChildVtMode { private: true, mode: 2004, enabled: true }))
        .expect("bracketed paste mode");
    assert_eq!(
        bridge
            .forward_event(&mut child, &crate::InputEvent::Paste(String::from("cd")))
            .expect("paste input"),
        14
    );
    assert_eq!(bytes.lock().expect("recording writer").as_slice(), b"ab\x1b[200~cd\x1b[201~");
    child.cancel().expect("cancel input PTY");
    assert_eq!(process.kill_count(), 1);
}

#[test]
fn input_backpressure_is_bounded_and_does_not_reorder_a_partial_record() {
    let bytes = Arc::new(Mutex::new(Vec::new()));
    let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
    let killed = Arc::clone(&process.killed);
    let blocked = Arc::new(AtomicBool::new(true));
    let spawner = InputSpawner {
        writer: RecordingWriter::blocked(Arc::clone(&bytes), Arc::clone(&blocked)),
        process,
    };
    let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
    let mut child = ChildPty::spawn_with(options, &spawner).expect("input PTY spawn");
    let mut bridge = crate::ChildPtyInputBridge::new();
    bridge.mount(&child).expect("mount input PTY");
    bridge.set_focus(true);
    assert_eq!(
        bridge.forward_event(&mut child, &crate::InputEvent::Text(String::from("blocked"))),
        Err(crate::ChildPtyInputError::Child(ChildPtyError::Write(io::ErrorKind::WouldBlock)))
    );
    assert_eq!(child.pending_input_bytes(), 7);
    blocked.store(false, Ordering::Release);
    assert_eq!(child.drain_input().expect("drain blocked input"), 7);
    assert_eq!(bytes.lock().expect("recording writer").as_slice(), b"blocked");
    assert_eq!(
        bridge
            .forward_event(&mut child, &crate::InputEvent::Text(String::from("ok")))
            .expect("unblocked input"),
        2
    );
    assert_eq!(bytes.lock().expect("recording writer").as_slice(), b"blockedok");
    child.cancel().expect("cancel input PTY");
    assert_eq!(killed.load(Ordering::Acquire), 1);
}

#[test]
fn input_prefix_is_retained_until_drain_before_later_records() {
    let bytes = Arc::new(Mutex::new(Vec::new()));
    let actions = Arc::new(Mutex::new(VecDeque::from([
        ScriptedWrite::Accept(2),
        ScriptedWrite::Error(io::ErrorKind::WouldBlock),
        ScriptedWrite::Accept(2),
        ScriptedWrite::Accept(2),
    ])));
    let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
    let spawner =
        ScriptedSpawner { writer: ScriptedWriter::new(Arc::clone(&bytes), actions, None), process };
    let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
    let mut child = ChildPty::spawn_with(options, &spawner).expect("input PTY spawn");
    assert_eq!(child.write_input(b"abcdef"), Err(ChildPtyError::Write(io::ErrorKind::WouldBlock)));
    assert_eq!(child.pending_input_bytes(), 4);
    assert_eq!(child.write_input(b"gh"), Err(ChildPtyError::InputBackpressure { pending: 4 }));
    assert_eq!(child.drain_input().expect("drain input prefix"), 4);
    assert_eq!(child.write_input(b"gh").expect("later input"), 2);
    assert_eq!(bytes.lock().expect("scripted writer").as_slice(), b"abcdefgh");
    child.cancel().expect("cancel input PTY");
}

#[test]
fn unrecoverable_mid_record_and_flush_failures_poison_input() {
    let mid_record_bytes = Arc::new(Mutex::new(Vec::new()));
    let mid_record_actions = Arc::new(Mutex::new(VecDeque::from([
        ScriptedWrite::Accept(2),
        ScriptedWrite::Error(io::ErrorKind::BrokenPipe),
    ])));
    let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
    let spawner = ScriptedSpawner {
        writer: ScriptedWriter::new(Arc::clone(&mid_record_bytes), mid_record_actions, None),
        process,
    };
    let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
    let mut child = ChildPty::spawn_with(options, &spawner).expect("input PTY spawn");
    assert_eq!(child.write_input(b"abcdef"), Err(ChildPtyError::Write(io::ErrorKind::BrokenPipe)));
    assert_eq!(child.pending_input_bytes(), 4);
    assert!(child.input_poisoned());
    assert_eq!(child.drain_input(), Err(ChildPtyError::InputPoisoned));
    assert_eq!(child.write_input(b"next"), Err(ChildPtyError::InputPoisoned));
    assert_eq!(mid_record_bytes.lock().expect("scripted writer").as_slice(), b"ab");
    child.cancel().expect("cancel input PTY");

    let flush_bytes = Arc::new(Mutex::new(Vec::new()));
    let flush_actions = Arc::new(Mutex::new(VecDeque::from([ScriptedWrite::Accept(3)])));
    let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
    let spawner = ScriptedSpawner {
        writer: ScriptedWriter::new(
            Arc::clone(&flush_bytes),
            flush_actions,
            Some(io::ErrorKind::BrokenPipe),
        ),
        process,
    };
    let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
    let mut child = ChildPty::spawn_with(options, &spawner).expect("flush PTY spawn");
    assert_eq!(child.write_input(b"abc"), Err(ChildPtyError::Write(io::ErrorKind::BrokenPipe)));
    assert_eq!(child.pending_input_bytes(), 0);
    assert!(child.input_poisoned());
    assert_eq!(child.write_input(b"next"), Err(ChildPtyError::InputPoisoned));
    assert_eq!(flush_bytes.lock().expect("scripted writer").as_slice(), b"abc");
    child.cancel().expect("cancel input PTY");
}

#[test]
fn interrupted_input_writes_are_retried_before_admission() {
    let bytes = Arc::new(Mutex::new(Vec::new()));
    let actions = Arc::new(Mutex::new(VecDeque::from([
        ScriptedWrite::Error(io::ErrorKind::Interrupted),
        ScriptedWrite::Error(io::ErrorKind::Interrupted),
        ScriptedWrite::Accept(3),
    ])));
    let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
    let spawner =
        ScriptedSpawner { writer: ScriptedWriter::new(Arc::clone(&bytes), actions, None), process };
    let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
    let mut child = ChildPty::spawn_with(options, &spawner).expect("input PTY spawn");
    assert_eq!(child.write_input(b"abc").expect("interrupted input"), 3);
    assert_eq!(bytes.lock().expect("scripted writer").as_slice(), b"abc");
    child.cancel().expect("cancel input PTY");
}

#[test]
fn input_bridge_rejects_unfocused_and_closed_children() {
    let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
    let spawner =
        InputSpawner { writer: RecordingWriter::new(Arc::new(Mutex::new(Vec::new())), 4), process };
    let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
    let mut child = ChildPty::spawn_with(options, &spawner).expect("input PTY spawn");
    let mut bridge = crate::ChildPtyInputBridge::new();
    bridge.mount(&child).expect("mount input PTY");
    assert_eq!(
        bridge.forward_event(&mut child, &crate::InputEvent::Text(String::from("x"))),
        Err(crate::ChildPtyInputError::Unfocused)
    );
    bridge.set_focus(true);
    child.cancel().expect("cancel input PTY");
    assert_eq!(
        bridge.forward_event(&mut child, &crate::InputEvent::Text(String::from("x"))),
        Err(crate::ChildPtyInputError::Child(ChildPtyError::Closed))
    );
}

#[test]
fn public_input_path_checks_generation_and_focus_target() {
    let target = sytui_protocol::HostHandle::new(
        sytui_protocol::SessionId::new(1).expect("session"),
        sytui_protocol::NodeId::new(2).expect("node"),
        sytui_protocol::NodeGeneration::new(1).expect("generation"),
    );
    let other = sytui_protocol::HostHandle::new(
        sytui_protocol::SessionId::new(1).expect("session"),
        sytui_protocol::NodeId::new(3).expect("node"),
        sytui_protocol::NodeGeneration::new(1).expect("generation"),
    );
    let bytes = Arc::new(Mutex::new(Vec::new()));
    let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
    let spawner = InputSpawner { writer: RecordingWriter::new(Arc::clone(&bytes), 4), process };
    let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
    let mut child = ChildPty::spawn_with(options, &spawner).expect("input PTY spawn");
    let mut bridge = crate::ChildPtyInputBridge::for_target(7, "route", target);
    bridge.mount(&child).expect("mount input PTY");
    assert_eq!(
        bridge.focus_target(&child, 7, "route", other, true),
        Err(crate::ChildPtyInputError::TargetMismatch {
            expected: Some(target),
            actual: Some(other),
        })
    );
    bridge.focus_target(&child, 7, "route", target, true).expect("focus target");
    let wrong_target = crate::ChildPtyInputRecord::new(
        7,
        "route",
        Some(other),
        crate::InputEvent::Text(String::from("x")),
    );
    assert!(matches!(
        bridge.forward(&mut child, &wrong_target),
        Err(crate::ChildPtyInputError::TargetMismatch { .. })
    ));
    let stale_route = crate::ChildPtyInputRecord::new(
        7,
        "old-route",
        Some(target),
        crate::InputEvent::Text(String::from("x")),
    );
    assert!(matches!(
        bridge.forward(&mut child, &stale_route),
        Err(crate::ChildPtyInputError::StaleRoute { .. })
    ));
    let current = crate::ChildPtyInputRecord::new(
        7,
        "route",
        Some(target),
        crate::InputEvent::Text(String::from("ok")),
    );
    assert_eq!(bridge.forward(&mut child, &current).expect("targeted input"), 2);
    assert_eq!(bytes.lock().expect("recording writer").as_slice(), b"ok");
    bridge.cancel(&mut child).expect("cancel targeted child");
}

#[cfg(unix)]
#[test]
fn native_resize_updates_pty_and_nested_model_dimensions() {
    let mut options = ChildPtyOptions::new("sh", TerminalSize::new(12, 3));
    options.command.args = vec![String::from("-c"), String::from("sleep 60")];
    let mut child = ChildPty::spawn(options).expect("POSIX PTY spawn");
    assert_eq!(
        child.resize(TerminalSize::new(20, 5)).expect("resize child"),
        TerminalSize::new(20, 5)
    );
    assert_eq!(child.size(), TerminalSize::new(20, 5));
    assert_eq!(child.model().columns(), 20);
    assert_eq!(child.model().rows(), 5);
    child.cancel().expect("cancel resized child");
}

#[cfg(unix)]
#[test]
fn resize_generations_reject_stale_and_conflicting_dimensions() {
    let mut options = ChildPtyOptions::new("sh", TerminalSize::new(12, 3));
    options.command.args = vec![String::from("-c"), String::from("sleep 60")];
    let mut child = ChildPty::spawn(options).expect("POSIX PTY spawn");
    let mut bridge = crate::ChildPtyInputBridge::new();
    bridge.mount(&child).expect("mount input PTY");
    let missing_generation = crate::ChildPtyInputRecord::new(
        0,
        "0",
        None,
        crate::InputEvent::Resize(TerminalSize::new(20, 5)),
    );
    assert_eq!(
        bridge.forward(&mut child, &missing_generation),
        Err(crate::ChildPtyInputError::MissingResizeGeneration)
    );
    let first_generation = missing_generation.with_resize_generation(1);
    assert_eq!(bridge.forward(&mut child, &first_generation).expect("resize record"), 0);
    assert_eq!(
        bridge.resize_at(&mut child, TerminalSize::new(20, 5), 1).expect("first generation"),
        TerminalSize::new(20, 5)
    );
    assert_eq!(bridge.resize_generation(), 1);
    assert_eq!(
        bridge.resize_at(&mut child, TerminalSize::new(20, 5), 1).expect("idempotent generation"),
        TerminalSize::new(20, 5)
    );
    assert_eq!(
        bridge.resize_at(&mut child, TerminalSize::new(21, 5), 1),
        Err(crate::ChildPtyInputError::ResizeConflict {
            generation: 1,
            expected: TerminalSize::new(20, 5),
            actual: TerminalSize::new(21, 5),
        })
    );
    assert_eq!(
        bridge.resize_at(&mut child, TerminalSize::new(19, 5), 0),
        Err(crate::ChildPtyInputError::StaleResize { expected: 1, actual: 0 })
    );
    bridge.resize_at(&mut child, TerminalSize::new(22, 5), u64::MAX).expect("maximum generation");
    assert_eq!(
        bridge.resize(&mut child, TerminalSize::new(22, 5)),
        Err(crate::ChildPtyInputError::ResizeGenerationExhausted)
    );
    child.cancel().expect("cancel resized child");
}

#[test]
fn missing_resize_backend_fails_closed_without_model_drift() {
    let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
    let spawner =
        InputSpawner { writer: RecordingWriter::new(Arc::new(Mutex::new(Vec::new())), 4), process };
    let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
    let mut child = ChildPty::spawn_with(options, &spawner).expect("input PTY spawn");
    assert_eq!(
        child.resize(TerminalSize::new(20, 5)),
        Err(ChildPtyError::Resize(io::ErrorKind::Unsupported))
    );
    assert_eq!(child.size(), TerminalSize::new(12, 3));
    assert_eq!(child.model().columns(), 12);
    assert_eq!(child.model().rows(), 3);
    child.cancel().expect("cancel input PTY");
}

#[test]
fn unmount_and_eof_close_the_child_and_release_captures() {
    let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
    let killed = Arc::clone(&process.killed);
    let spawner =
        InputSpawner { writer: RecordingWriter::new(Arc::new(Mutex::new(Vec::new())), 4), process };
    let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
    let mut child = ChildPty::spawn_with(options, &spawner).expect("input PTY spawn");
    let mut bridge = crate::ChildPtyInputBridge::new();
    bridge.mount(&child).expect("mount input PTY");
    bridge.set_focus(true);
    bridge.capture(1).expect("capture pointer");
    let snapshot = bridge.unmount(&mut child).expect("unmount child");
    assert_eq!(snapshot.state, ChildPtyState::Closed);
    assert_eq!(bridge.capture_count(), 0);
    assert_eq!(killed.load(Ordering::Acquire), 1);

    let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
    let killed = Arc::clone(&process.killed);
    let spawner =
        InputSpawner { writer: RecordingWriter::new(Arc::new(Mutex::new(Vec::new())), 4), process };
    let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
    let mut child = ChildPty::spawn_with(options, &spawner).expect("input PTY spawn");
    let mut bridge = crate::ChildPtyInputBridge::new();
    bridge.mount(&child).expect("mount input PTY");
    bridge.set_focus(true);
    bridge.capture(1).expect("capture pointer");
    let record = crate::ChildPtyInputRecord::new(0, "0", None, crate::InputEvent::Eof);
    assert_eq!(bridge.forward(&mut child, &record).expect("EOF close"), 0);
    assert_eq!(child.snapshot().state, ChildPtyState::Closed);
    assert_eq!(bridge.capture_count(), 0);
    assert_eq!(killed.load(Ordering::Acquire), 1);
}
