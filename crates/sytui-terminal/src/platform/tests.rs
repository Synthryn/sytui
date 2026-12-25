#[cfg(unix)]
use std::cell::Cell;
#[cfg(unix)]
use std::process::{Child, Command, Stdio};
#[cfg(unix)]
use std::sync::atomic::Ordering;
#[cfg(unix)]
use std::sync::mpsc;
use std::sync::{Arc, Barrier, Mutex};
use std::thread;
#[cfg(unix)]
use std::time::{Duration, Instant};

#[cfg(unix)]
use super::{
    TERMINFO_QUERY_REAP_TIMEOUT_MICROS, TERMINFO_REAPER_OWNER, prepare_terminfo_reaper,
    prepare_terminfo_reaper_with, release_terminfo_reaper_slot, terminfo_query_with,
};
use super::{
    TerminalAdapterError, TerminalEnvironment, TerminalObservation, TerminalOwnershipLease,
    TerminalRoute, capabilities_from_environment, capabilities_from_environment_values,
};
#[cfg(unix)]
use crate::MonotonicClock;
use crate::config::ColorHost;
use crate::{CapabilityEvidence, TerminalCapabilities, TerminalColorDepth, TerminalSize};
#[cfg(unix)]
use rustix::process::{Pid, WaitOptions, waitpid};

static OWNERSHIP_TEST_LOCK: Mutex<()> = Mutex::new(());
#[cfg(unix)]
static TERMINFO_TEST_LOCK: Mutex<()> = Mutex::new(());

#[cfg(unix)]
#[derive(Default)]
struct FakeClock(Cell<u64>);

#[cfg(unix)]
impl FakeClock {
    fn advance(&self, micros: u64) {
        self.0.set(self.0.get().saturating_add(micros));
    }
}

#[cfg(unix)]
impl MonotonicClock for FakeClock {
    fn now_micros(&self) -> u64 {
        self.0.get()
    }
}

#[cfg(unix)]
fn shell_child(script: &str) -> Option<Child> {
    Command::new("/bin/sh")
        .args(["-c", script])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .ok()
}

#[cfg(unix)]
fn completed_shell_child(script: &str) -> Option<Child> {
    let mut child = shell_child(script)?;
    child.wait().ok()?;
    Some(child)
}

#[cfg(unix)]
fn fake_clock_query(
    terminal_type: &str,
    timeout_micros: u64,
    spawn: impl FnOnce(&str) -> Option<Child>,
) -> (bool, u64) {
    let clock = FakeClock::default();
    let result = terminfo_query_with(
        terminal_type,
        &clock,
        timeout_micros,
        |micros| clock.advance(micros),
        Child::try_wait,
        prepare_terminfo_reaper,
        spawn,
    );
    (result, clock.now_micros())
}

#[cfg(unix)]
#[expect(clippy::disallowed_methods, reason = "The test bounds background reaper completion.")]
fn wait_for_reaper_slot() {
    let deadline = Instant::now() + Duration::from_secs(2);
    while TERMINFO_REAPER_OWNER.load(Ordering::Acquire) != 0 {
        assert!(Instant::now() < deadline, "terminfo reaper did not finish");
        thread::yield_now();
    }
}

#[cfg(unix)]
#[test]
fn terminfo_query_is_bounded_and_fails_closed() {
    let _guard = TERMINFO_TEST_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let mut invalid_name_spawned = false;
    let clock = FakeClock::default();
    assert!(!terminfo_query_with(
        "xterm-kitty;false",
        &clock,
        1_000_000,
        |_| {},
        Child::try_wait,
        prepare_terminfo_reaper,
        |_| {
            invalid_name_spawned = true;
            None
        },
    ));
    assert!(!invalid_name_spawned);
    assert!(!fake_clock_query("xterm-kitty", 1_000_000, |_| None).0);

    assert!(fake_clock_query("xterm-kitty", 1_000_000, |_| { completed_shell_child("exit 0") }).0);
    assert!(!fake_clock_query("xterm-kitty", 1_000_000, |_| { completed_shell_child("exit 1") }).0);

    let (timed_out, elapsed) =
        fake_clock_query("xterm-kitty", 20_000, |_| shell_child("while :; do printf x; done"));
    assert!(!timed_out);
    assert!(elapsed >= 20_000);
    assert!(elapsed <= 20_000 + TERMINFO_QUERY_REAP_TIMEOUT_MICROS);
    wait_for_reaper_slot();
}

#[cfg(unix)]
#[test]
fn terminfo_rapid_reopen_keeps_new_slot_when_old_reaper_exits() {
    let _guard = TERMINFO_TEST_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    wait_for_reaper_slot();
    let clock = FakeClock::default();
    let (ready_sender, ready_receiver) = mpsc::channel();
    let (release_sender, release_receiver) = mpsc::channel();
    let old_token = Cell::new(0);
    assert!(terminfo_query_with(
        "xterm-kitty",
        &clock,
        20_000,
        |_| {},
        Child::try_wait,
        || {
            let reaper = prepare_terminfo_reaper_with(move || {
                ready_sender.send(()).expect("old reaper ready");
                release_receiver.recv().expect("old reaper released");
            })?;
            old_token.set(reaper.token);
            Some(reaper)
        },
        |_| completed_shell_child("exit 0"),
    ));
    ready_receiver.recv().expect("old reaper waiting");

    assert!(fake_clock_query("xterm-kitty", 20_000, |_| completed_shell_child("exit 0")).0);
    let current = prepare_terminfo_reaper().expect("new slot after synchronous reap");
    release_terminfo_reaper_slot(old_token.get());
    assert_eq!(TERMINFO_REAPER_OWNER.load(Ordering::Acquire), current.token);
    release_sender.send(()).expect("release old reaper");
    drop(current);
    wait_for_reaper_slot();
}

#[cfg(unix)]
#[test]
fn terminfo_reaped_after_bounded_kill_reopens_without_wait() {
    let _guard = TERMINFO_TEST_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    wait_for_reaper_slot();
    let clock = FakeClock::default();
    let mut polls = 0;
    assert!(!terminfo_query_with(
        "xterm-kitty",
        &clock,
        0,
        |_| {},
        |child| {
            polls += 1;
            if polls == 1 { Ok(None) } else { child.try_wait() }
        },
        prepare_terminfo_reaper,
        |_| completed_shell_child("exit 0"),
    ));
    assert_eq!(polls, 2);
    assert!(fake_clock_query("xterm-kitty", 20_000, |_| completed_shell_child("exit 0")).0);
}

#[cfg(unix)]
#[test]
fn terminfo_reaper_setup_failure_never_spawns_child() {
    let clock = FakeClock::default();
    let mut child_spawned = false;
    assert!(!terminfo_query_with(
        "xterm-kitty",
        &clock,
        20_000,
        |_| {},
        Child::try_wait,
        || None,
        |_| {
            child_spawned = true;
            None
        },
    ));
    assert!(!child_spawned);
}

#[cfg(unix)]
#[test]
fn terminfo_timeout_hands_delayed_child_to_background_reaper() {
    let _guard = TERMINFO_TEST_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    wait_for_reaper_slot();
    let clock = FakeClock::default();
    let (received_sender, received_receiver) = mpsc::channel();
    let (release_sender, release_receiver) = mpsc::channel();
    let child_pid = Cell::new(None);
    let result = terminfo_query_with(
        "xterm-kitty",
        &clock,
        20_000,
        |micros| clock.advance(micros),
        |_| Ok(None),
        || {
            prepare_terminfo_reaper_with(move || {
                #[expect(
                    clippy::let_underscore_must_use,
                    reason = "the peer may already have exited; the outcome is asserted elsewhere"
                )]
                let _ = received_sender.send(());
                #[expect(
                    clippy::let_underscore_must_use,
                    reason = "the peer may already have exited; the outcome is asserted elsewhere"
                )]
                let _ = release_receiver.recv();
            })
        },
        |_| {
            let child = Command::new("/bin/sleep")
                .arg("30")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .ok()?;
            child_pid.set(Some(Pid::from_child(&child)));
            Some(child)
        },
    );
    assert!(!result);
    assert_eq!(clock.now_micros(), 20_000 + TERMINFO_QUERY_REAP_TIMEOUT_MICROS);
    received_receiver.recv().expect("background child ownership");
    let mut second_child_spawned = false;
    assert!(!terminfo_query_with(
        "xterm-kitty",
        &clock,
        20_000,
        |_| {},
        Child::try_wait,
        prepare_terminfo_reaper,
        |_| {
            second_child_spawned = true;
            None
        },
    ));
    assert!(!second_child_spawned);
    release_sender.send(()).expect("release background reap");
    wait_for_reaper_slot();
    let pid = child_pid.get().expect("child PID");
    assert!(matches!(waitpid(Some(pid), WaitOptions::NOHANG), Err(rustix::io::Errno::CHILD)));
}

#[test]
fn physical_terminal_ownership_admits_only_one_concurrent_session() {
    let _test_lock = OWNERSHIP_TEST_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);

    let barrier = Arc::new(Barrier::new(2));
    let outcomes = thread::scope(|scope| {
        let first = Arc::clone(&barrier);
        let second = Arc::clone(&barrier);
        let handles = [
            scope.spawn(move || {
                first.wait();
                let lease = TerminalOwnershipLease::acquire();
                second.wait();
                lease.is_ok()
            }),
            scope.spawn(move || {
                barrier.wait();
                let lease = TerminalOwnershipLease::acquire();
                barrier.wait();
                lease.is_ok()
            }),
        ];
        handles
            .into_iter()
            .map(|handle| handle.join().expect("admission worker"))
            .collect::<Vec<_>>()
    });

    assert_eq!(outcomes.iter().filter(|admitted| **admitted).count(), 1);
    TerminalOwnershipLease::acquire().unwrap();
}

#[test]
fn physical_terminal_ownership_releases_after_each_handle_close_order() {
    let _test_lock = OWNERSHIP_TEST_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    for io_first in [true, false] {
        let owner = TerminalOwnershipLease::acquire().expect("initial owner");
        let io_handle = Arc::clone(&owner);
        let platform_handle = Arc::clone(&owner);
        drop(owner);

        if io_first {
            drop(io_handle);
            assert!(matches!(
                TerminalOwnershipLease::acquire(),
                Err(TerminalAdapterError::AlreadyOwned)
            ));
            drop(platform_handle);
        } else {
            drop(platform_handle);
            assert!(matches!(
                TerminalOwnershipLease::acquire(),
                Err(TerminalAdapterError::AlreadyOwned)
            ));
            drop(io_handle);
        }

        TerminalOwnershipLease::acquire().unwrap();
    }
}

#[test]
fn physical_terminal_ownership_epoch_is_process_monotonic() {
    let _test_lock = OWNERSHIP_TEST_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let first = TerminalOwnershipLease::acquire().expect("initial owner");
    let first_epoch = first.epoch();
    drop(first);

    let second = TerminalOwnershipLease::acquire().expect("replacement owner");
    assert!(second.epoch() > first_epoch);
}

#[test]
fn non_terminal_observations_fail_closed_even_with_raw_evidence() {
    let capabilities = capabilities_from_environment(false, false, CapabilityEvidence::Supported);

    assert_eq!(capabilities, TerminalCapabilities::unavailable());
}

#[test]
fn terminal_name_normalization_does_not_enable_optional_modes() {
    let capabilities = capabilities_from_environment_values(
        true,
        true,
        CapabilityEvidence::Supported,
        TerminalEnvironment {
            terminal_type: Some("  VT100  "),
            color_terminal: None,
            no_color: false,
            color_host: ColorHost::Other,
            terminfo_truecolor: false,
            locale_available: true,
        },
    );

    assert_eq!(capabilities.color_depth, TerminalColorDepth::Ansi16);
    assert!(capabilities.raw_mode);
    assert!(capabilities.keyboard);
    assert!(capabilities.unicode);
    assert!(!capabilities.cursor);
    assert!(!capabilities.mouse);
    assert!(!capabilities.bracketed_paste);
    assert!(!capabilities.synchronized_output);
    assert!(!capabilities.alternate_screen);
}

#[test]
fn term_256_color_matching_uses_normalized_name() {
    let capabilities = capabilities_from_environment_values(
        true,
        true,
        CapabilityEvidence::Supported,
        TerminalEnvironment {
            terminal_type: Some(" XTERM-256COLOR "),
            color_terminal: None,
            no_color: false,
            color_host: ColorHost::Other,
            terminfo_truecolor: false,
            locale_available: false,
        },
    );

    assert_eq!(capabilities.color_depth, TerminalColorDepth::Ansi256);
    assert!(!capabilities.alternate_screen);
}

#[test]
fn terminfo_truecolor_requires_positive_evidence_and_respects_no_color() {
    let terminfo_truecolor = capabilities_from_environment_values(
        true,
        true,
        CapabilityEvidence::Supported,
        TerminalEnvironment {
            terminal_type: Some("xterm-kitty"),
            color_terminal: None,
            no_color: false,
            color_host: ColorHost::Other,
            terminfo_truecolor: true,
            locale_available: true,
        },
    );
    assert_eq!(terminfo_truecolor.color_depth, TerminalColorDepth::TrueColor);

    let unknown_terminal = capabilities_from_environment_values(
        true,
        true,
        CapabilityEvidence::Supported,
        TerminalEnvironment {
            terminal_type: Some("unknown"),
            color_terminal: None,
            no_color: false,
            color_host: ColorHost::Other,
            terminfo_truecolor: false,
            locale_available: true,
        },
    );
    assert_eq!(unknown_terminal.color_depth, TerminalColorDepth::Monochrome);

    let no_color = capabilities_from_environment_values(
        true,
        true,
        CapabilityEvidence::Supported,
        TerminalEnvironment {
            terminal_type: Some("xterm-kitty"),
            color_terminal: None,
            no_color: true,
            color_host: ColorHost::Other,
            terminfo_truecolor: true,
            locale_available: true,
        },
    );
    assert_eq!(no_color.color_depth, TerminalColorDepth::Monochrome);
}

#[test]
fn color_depth_follows_the_terminal_that_draws() {
    let bare = TerminalEnvironment {
        terminal_type: Some("xterm-256color"),
        color_terminal: None,
        no_color: false,
        color_host: ColorHost::Other,
        terminfo_truecolor: false,
        locale_available: true,
    };
    let depth = |environment| {
        capabilities_from_environment_values(true, true, CapabilityEvidence::Supported, environment)
            .color_depth
    };
    let named = |name| TerminalEnvironment { terminal_type: Some(name), ..bare };

    assert_eq!(depth(named("xterm-kitty")), TerminalColorDepth::TrueColor);
    assert_eq!(depth(named("xterm-ghostty")), TerminalColorDepth::TrueColor);
    let windows = TerminalEnvironment { color_host: ColorHost::WindowsTerminal, ..bare };
    assert_eq!(depth(windows), TerminalColorDepth::TrueColor);
    assert_eq!(
        depth(TerminalEnvironment { no_color: true, ..windows }),
        TerminalColorDepth::Monochrome
    );
    assert_eq!(
        depth(TerminalEnvironment { terminal_type: Some("dumb"), ..windows }),
        TerminalColorDepth::Monochrome
    );

    let screen = TerminalEnvironment {
        color_terminal: Some("truecolor"),
        color_host: ColorHost::GnuScreen,
        ..named("screen.xterm-256color")
    };
    assert_eq!(depth(screen), TerminalColorDepth::Ansi256);
    assert_eq!(
        depth(TerminalEnvironment { terminal_type: Some("screen"), ..screen }),
        TerminalColorDepth::Ansi16
    );
}

#[test]
fn observation_interactivity_requires_both_streams() {
    let base = TerminalObservation {
        route: TerminalRoute::Posix,
        size: TerminalSize::new(80, 24),
        capabilities: TerminalCapabilities::unavailable(),
        input_is_terminal: true,
        output_is_terminal: true,
    };
    assert!(base.is_interactive());
    assert!(!TerminalObservation { input_is_terminal: false, ..base }.is_interactive());
    assert!(!TerminalObservation { output_is_terminal: false, ..base }.is_interactive());
}
