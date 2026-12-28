use super::*;

#[test]
fn blocked_input_is_held_and_sent_before_later_records() {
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
    assert_eq!(child.write_input(b"blocked"), Err(ChildPtyError::Write(io::ErrorKind::WouldBlock)));
    assert_eq!(child.pending_input_bytes(), 7);
    blocked.store(false, Ordering::Release);
    assert_eq!(child.drain_input().expect("drain blocked input"), 7);
    assert_eq!(child.write_input(b"ok").expect("unblocked input"), 2);
    assert_eq!(bytes.lock().expect("recording writer").as_slice(), b"blockedok");
    child.cancel().expect("cancel input PTY");
    assert_eq!(killed.load(Ordering::Acquire), 1);
    assert_eq!(child.write_input(b"x"), Err(ChildPtyError::Closed));
}

#[test]
fn input_prefix_is_retained_until_drain_before_later_records() {
    let bytes = Arc::new(Mutex::new(Vec::new()));
    let actions = Arc::new(Mutex::new(VecDeque::from([
        ScriptedWrite::Accept(2),
        ScriptedWrite::Error(io::ErrorKind::WouldBlock),
        ScriptedWrite::Accept(2),
        ScriptedWrite::Accept(4),
    ])));
    let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
    let spawner =
        InputSpawner { writer: ScriptedWriter::new(Arc::clone(&bytes), actions, None), process };
    let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
    let mut child = ChildPty::spawn_with(options, &spawner).expect("input PTY spawn");
    assert_eq!(child.write_input(b"abcdef"), Err(ChildPtyError::Write(io::ErrorKind::WouldBlock)));
    assert_eq!(child.pending_input_bytes(), 4);
    assert_eq!(child.write_input(b"gh").expect("queued behind the suffix"), 2);
    assert_eq!(child.pending_input_bytes(), 6);
    assert_eq!(child.drain_input().expect("drain queued input"), 6);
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
    let spawner = InputSpawner {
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
    let spawner = InputSpawner {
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
        InputSpawner { writer: ScriptedWriter::new(Arc::clone(&bytes), actions, None), process };
    let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
    let mut child = ChildPty::spawn_with(options, &spawner).expect("input PTY spawn");
    assert_eq!(child.write_input(b"abc").expect("interrupted input"), 3);
    assert_eq!(bytes.lock().expect("scripted writer").as_slice(), b"abc");
    child.cancel().expect("cancel input PTY");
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

fn scheme_reply(light: Option<bool>) -> Vec<u8> {
    let bytes = Arc::new(Mutex::new(Vec::new()));
    let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
    let spawner =
        InputSpawner { writer: RecordingWriter::new(Arc::clone(&bytes), usize::MAX), process };
    let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
    let mut child = ChildPty::spawn_with(options, &spawner).expect("input PTY spawn");
    if let Some(light) = light {
        child.set_light_scheme(light);
    }
    let feed = child.parser.feed(b"\x1b[?996n");
    child.apply_feed_answering(&feed).expect("answer the scheme request");
    child.cancel().expect("cancel input PTY");
    let sent = bytes.lock().expect("recorded bytes").clone();
    sent
}

#[test]
fn a_child_is_told_the_colour_scheme_the_host_set() {
    assert_eq!(scheme_reply(None), b"\x1b[?997;1n");
    assert_eq!(scheme_reply(Some(false)), b"\x1b[?997;1n");
    assert_eq!(scheme_reply(Some(true)), b"\x1b[?997;2n");
}

#[test]
fn a_background_close_signals_at_once_and_does_not_wait_for_a_stuck_child() {
    let process =
        FakeProcess::waiting_without_release(ChildPtyExit { code: None, signal: Some(9) }, false);
    let spawner = InputSpawner {
        writer: RecordingWriter::new(Arc::new(Mutex::new(Vec::new())), usize::MAX),
        process: process.clone(),
    };
    let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
    let child = ChildPty::spawn_with(options, &spawner).expect("input PTY spawn");
    child.close_in_background();
    assert_eq!(process.kill_count(), 1);
    assert!(!process.reaped());
    process.release.store(true, Ordering::Release);
}
