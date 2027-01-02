//! Process-stdio terminal adapters. A capability the adapter cannot prove stays disabled.

use core::fmt;
use std::io;
#[cfg(unix)]
use std::process::{Child, Command, Stdio};
#[cfg(any(unix, windows))]
use std::sync::Arc;
#[cfg(any(unix, windows))]
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
#[cfg(unix)]
use std::sync::mpsc;
#[cfg(unix)]
use std::sync::{Mutex, PoisonError};
#[cfg(unix)]
use std::thread;
#[cfg(unix)]
use std::time::{Duration, Instant};

#[cfg(unix)]
use crate::MonotonicClock;
#[cfg(any(unix, windows))]
use crate::config::ColorHost;
#[cfg(any(unix, windows))]
use crate::{CapabilityEvidence, TerminalColorDepth};
use crate::{TerminalCapabilities, TerminalSize};

#[cfg(unix)]
mod line_mode;
#[cfg(unix)]
mod posix;
#[cfg(unix)]
mod refused;
mod tmux;
#[cfg(not(any(unix, windows)))]
mod unsupported;
#[cfg(windows)]
mod windows;

#[cfg(unix)]
pub use line_mode::{reclaim_console, restore_console, set_console_raw};
#[cfg(unix)]
pub use posix::{
    PhysicalTerminal, PhysicalTerminalIo, PhysicalTerminalPlatform, take_unread_input,
};
#[cfg(unix)]
pub use refused::output_refused_bytes;
pub use tmux::{TmuxClientDiscards, tmux_discards, tmux_graphics};
#[cfg(not(any(unix, windows)))]
pub use unsupported::{PhysicalTerminal, PhysicalTerminalIo, PhysicalTerminalPlatform};
#[cfg(windows)]
pub(crate) use windows::process_is_alive;
#[cfg(windows)]
pub use windows::{
    PhysicalTerminal, PhysicalTerminalIo, PhysicalTerminalPlatform, restore_console,
};

/// Operating-system route selected by a physical adapter.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TerminalRoute {
    /// POSIX terminal descriptors and termios state.
    Posix,
    /// Windows console handles and console mode state.
    Windows,
    /// This target does not provide a supported process terminal adapter.
    Unsupported,
}

impl fmt::Display for TerminalRoute {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Posix => "posix",
            Self::Windows => "windows",
            Self::Unsupported => "unsupported",
        })
    }
}

#[cfg(any(unix, windows))]
static PROCESS_TERMINAL_OWNED: AtomicBool = AtomicBool::new(false);
#[cfg(any(unix, windows))]
static PROCESS_TERMINAL_OWNERSHIP_EPOCH: AtomicU64 = AtomicU64::new(0);

#[cfg(any(unix, windows))]
/// Exclusive process-stdio ownership retained by every physical adapter handle.
///
/// The lease is released only after the last adapter handle has restored every
/// mode it acquired. A failed restoration poisons the lease so a later session
/// cannot snapshot or overwrite an unknown terminal state.
#[derive(Debug)]
pub(crate) struct TerminalOwnershipLease {
    released: AtomicBool,
    poisoned: AtomicBool,
    epoch: u64,
}

#[cfg(any(unix, windows))]
impl TerminalOwnershipLease {
    pub(crate) fn acquire() -> Result<Arc<Self>, TerminalAdapterError> {
        if PROCESS_TERMINAL_OWNED
            .compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed)
            .is_err()
        {
            return Err(TerminalAdapterError::AlreadyOwned);
        }
        let epoch = if let Ok(previous) = PROCESS_TERMINAL_OWNERSHIP_EPOCH.try_update(
            Ordering::AcqRel,
            Ordering::Acquire,
            |current| current.checked_add(1),
        ) {
            previous + 1
        } else {
            PROCESS_TERMINAL_OWNED.store(false, Ordering::Release);
            return Err(TerminalAdapterError::OwnershipEpochExhausted);
        };
        Ok(Arc::new(Self {
            released: AtomicBool::new(false),
            poisoned: AtomicBool::new(false),
            epoch,
        }))
    }

    pub(crate) const fn epoch(&self) -> u64 {
        self.epoch
    }

    pub(crate) fn release(&self) {
        if !self.released.swap(true, Ordering::AcqRel) {
            PROCESS_TERMINAL_OWNED.store(false, Ordering::Release);
        }
    }

    pub(crate) fn poison(&self) {
        self.poisoned.store(true, Ordering::Release);
    }
}

#[cfg(any(unix, windows))]
impl Drop for TerminalOwnershipLease {
    fn drop(&mut self) {
        if !self.poisoned.load(Ordering::Acquire) {
            self.release();
        }
    }
}

#[cfg(any(unix, windows))]
#[derive(Debug)]
pub(crate) struct TerminalHandleCount(AtomicUsize);

#[cfg(any(unix, windows))]
impl TerminalHandleCount {
    pub(crate) fn new(count: usize) -> Arc<Self> {
        Arc::new(Self(AtomicUsize::new(count)))
    }

    pub(crate) fn clone_handle(&self) {
        self.0.fetch_add(1, Ordering::Relaxed);
    }

    pub(crate) fn release(&self) -> bool {
        self.0.fetch_sub(1, Ordering::AcqRel) == 1
    }
}

/// Reason a physical terminal could not be opened or restored.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum TerminalAdapterError {
    /// Standard input and output are not attached to an interactive terminal.
    NotTerminal,
    /// Another physical session currently owns process standard streams.
    AlreadyOwned,
    /// The process-wide physical ownership epoch cannot advance further.
    OwnershipEpochExhausted,
    /// The target has no native adapter implementation.
    UnsupportedPlatform,
    /// The terminal reported no usable dimensions.
    SizeUnavailable,
    /// A platform operation returned an operating-system error.
    Io {
        /// Short operation label suitable for diagnostics.
        operation: &'static str,
        /// Stable error category without leaking a platform-specific message.
        kind: io::ErrorKind,
    },
}

impl fmt::Display for TerminalAdapterError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotTerminal => f.write_str(
                "native terminal requires interactive standard input and output; provide an explicit injected terminal for headless use",
            ),
            Self::AlreadyOwned => f.write_str(
                "native terminal is already owned by another session; close it before opening another",
            ),
            Self::OwnershipEpochExhausted => {
                f.write_str("native terminal ownership epoch namespace is exhausted")
            }
            Self::UnsupportedPlatform => f.write_str("native terminal is unsupported on this platform"),
            Self::SizeUnavailable => f.write_str("native terminal size is unavailable"),
            Self::Io { operation, kind } => write!(f, "native terminal {operation} failed: {kind:?}"),
        }
    }
}

impl std::error::Error for TerminalAdapterError {}

/// Immutable facts observed before a physical session acquires terminal modes.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TerminalObservation {
    /// Operating-system route used by the adapter.
    pub route: TerminalRoute,
    /// Dimensions read from the controlling terminal.
    pub size: TerminalSize,
    /// Capability evidence resolved from platform queries and explicit ambient
    /// terminal declarations.
    pub capabilities: TerminalCapabilities,
    /// Whether standard input was identified as a terminal.
    pub input_is_terminal: bool,
    /// Whether standard output was identified as a terminal.
    pub output_is_terminal: bool,
}

impl TerminalObservation {
    /// Returns whether both byte directions are attached to a terminal.
    #[must_use]
    pub const fn is_interactive(self) -> bool {
        self.input_is_terminal && self.output_is_terminal
    }
}

/// Resolve capabilities from observations that do not require a probe reply.
///
/// Terminal identity can inform color declarations but cannot establish
/// optional control-sequence support. Features that cannot be proven remain
/// `Unknown` and therefore resolve to unsupported in
/// [`TerminalCapabilities::from_probe`].
#[cfg(any(unix, windows))]
pub(crate) fn capabilities_from_environment(
    input_is_terminal: bool,
    output_is_terminal: bool,
    raw_mode: CapabilityEvidence,
) -> TerminalCapabilities {
    let terminal_type = crate::config::term();
    let color_terminal = crate::config::color_terminal();
    let color_host = crate::config::color_host();
    #[cfg(unix)]
    let terminfo_truecolor = output_is_terminal
        && color_host == ColorHost::Other
        && !color_terminal.as_deref().is_some_and(is_truecolor_declaration)
        && !terminal_type.as_deref().map(str::trim).is_some_and(is_truecolor_terminal_name)
        && terminal_type.as_deref().map(str::trim).is_some_and(|term| {
            !term.eq_ignore_ascii_case("dumb")
                && !term.eq_ignore_ascii_case("unknown")
                && terminfo_declares_truecolor(term)
        });
    #[cfg(not(unix))]
    let terminfo_truecolor = false;
    let locale_available = crate::config::locale_shows_unicode();

    capabilities_from_environment_values(
        input_is_terminal,
        output_is_terminal,
        raw_mode,
        TerminalEnvironment {
            terminal_type: terminal_type.as_deref(),
            color_terminal: color_terminal.as_deref(),
            color_host,
            terminfo_truecolor,
            locale_available,
        },
    )
}

#[cfg(any(unix, windows))]
#[derive(Clone, Copy)]
struct TerminalEnvironment<'a> {
    terminal_type: Option<&'a str>,
    color_terminal: Option<&'a str>,
    color_host: ColorHost,
    terminfo_truecolor: bool,
    locale_available: bool,
}

#[cfg(any(unix, windows))]
fn is_truecolor_declaration(value: &str) -> bool {
    value.eq_ignore_ascii_case("truecolor") || value.eq_ignore_ascii_case("24bit")
}

/// Terminals that draw 24-bit colour and may lack a terminfo entry on a remote host.
#[cfg(any(unix, windows))]
fn is_truecolor_terminal_name(term: &str) -> bool {
    term.eq_ignore_ascii_case("xterm-kitty") || term.eq_ignore_ascii_case("xterm-ghostty")
}

#[cfg(unix)]
const TERMINFO_QUERY_TIMEOUT_MICROS: u64 = 100_000;
#[cfg(unix)]
const TERMINFO_QUERY_POLL_INTERVAL_MICROS: u64 = 5_000;
#[cfg(unix)]
const TERMINFO_QUERY_REAP_TIMEOUT_MICROS: u64 = 100_000;
// Use the system binary directly; terminal-controlled PATH entries are not trusted.
#[cfg(unix)]
const SYSTEM_TPUT_PATH: &str = "/usr/bin/tput";
#[cfg(unix)]
static TERMINFO_REAPER_OWNER: AtomicU64 = AtomicU64::new(0);
#[cfg(unix)]
static TERMINFO_REAPER_EPOCH: AtomicU64 = AtomicU64::new(0);

#[cfg(unix)]
struct TerminfoReaper {
    sender: mpsc::SyncSender<Child>,
    token: u64,
    transferred: bool,
}

#[cfg(unix)]
impl TerminfoReaper {
    fn transfer(mut self, child: Child) {
        match self.sender.send(child) {
            Ok(()) => self.transferred = true,
            Err(mpsc::SendError(mut child)) => {
                // A reaper that unexpectedly vanished cannot safely abandon its child.
                #[expect(
                    clippy::let_underscore_must_use,
                    reason = "the child may already have exited; cleanup is best effort"
                )]
                let _ = child.kill();
                reap_terminfo_child(child);
            }
        }
    }
}

#[cfg(unix)]
impl Drop for TerminfoReaper {
    fn drop(&mut self) {
        if !self.transferred {
            release_terminfo_reaper_slot(self.token);
        }
    }
}

#[cfg(unix)]
fn release_terminfo_reaper_slot(token: u64) {
    #[expect(
        clippy::let_underscore_must_use,
        reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure"
    )]
    let _ = TERMINFO_REAPER_OWNER.compare_exchange(token, 0, Ordering::AcqRel, Ordering::Acquire);
}

#[cfg(unix)]
fn prepare_terminfo_reaper() -> Option<TerminfoReaper> {
    prepare_terminfo_reaper_with(|| {})
}

#[cfg(unix)]
fn prepare_terminfo_reaper_with(
    before_reaper: impl FnOnce() + Send + 'static,
) -> Option<TerminfoReaper> {
    // One outstanding probe bounds stalled children and waiter threads.
    let token = TERMINFO_REAPER_EPOCH
        .try_update(Ordering::AcqRel, Ordering::Acquire, |epoch| epoch.checked_add(1))
        .ok()?
        .checked_add(1)?;
    if TERMINFO_REAPER_OWNER
        .compare_exchange(0, token, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return None;
    }
    let (sender, receiver) = mpsc::sync_channel::<Child>(1);
    if thread::Builder::new()
        .name("sytui-terminfo-reaper".into())
        .spawn(move || {
            let handoff = receiver.recv();
            before_reaper();
            if let Ok(child) = handoff {
                reap_terminfo_child(child);
            }
            release_terminfo_reaper_slot(token);
        })
        .is_err()
    {
        release_terminfo_reaper_slot(token);
        return None;
    }
    Some(TerminfoReaper { sender, token, transferred: false })
}

#[cfg(unix)]
fn reap_terminfo_child(mut child: Child) {
    loop {
        match child.wait() {
            Ok(_) => break,
            Err(error) if error.raw_os_error() == Some(rustix::io::Errno::CHILD.raw_os_error()) => {
                break;
            }
            Err(_) => {
                #[expect(
                    clippy::let_underscore_must_use,
                    reason = "the child may already have exited; cleanup is best effort"
                )]
                let _ = child.kill();
                thread::park_timeout(Duration::from_millis(100));
            }
        }
    }
}

#[cfg(unix)]
#[derive(Debug)]
struct TerminfoClock(Instant);

#[cfg(unix)]
impl MonotonicClock for TerminfoClock {
    fn now_micros(&self) -> u64 {
        u64::try_from(self.0.elapsed().as_micros()).unwrap_or(u64::MAX)
    }
}

#[cfg(unix)]
#[expect(
    clippy::disallowed_methods,
    reason = "The physical adapter needs a monotonic deadline before a session clock exists."
)]
fn terminfo_clock() -> TerminfoClock {
    TerminfoClock(Instant::now())
}

#[cfg(unix)]
#[expect(
    clippy::disallowed_methods,
    reason = "The bounded child probe must yield while polling instead of busy-spinning."
)]
fn wait_for_terminfo_query(duration_micros: u64) {
    thread::sleep(Duration::from_micros(duration_micros));
}

#[cfg(unix)]
fn terminfo_declares_truecolor(terminal_type: &str) -> bool {
    /// The last answer: a run that follows another one must not wait for the same program again,
    /// as the terminal echoes what is typed until it is taken.
    static ANSWERED: Mutex<Option<(String, bool)>> = Mutex::new(None);

    let mut answered = ANSWERED.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some((known, truecolor)) = answered.as_ref()
        && known == terminal_type
    {
        return *truecolor;
    }
    let truecolor = ask_terminfo_for_truecolor(terminal_type);
    *answered = Some((terminal_type.to_owned(), truecolor));
    drop(answered);
    truecolor
}

#[cfg(unix)]
fn ask_terminfo_for_truecolor(terminal_type: &str) -> bool {
    let clock = terminfo_clock();
    let mut second_capability = Some("RGB");
    terminfo_query_with(
        terminal_type,
        &clock,
        TERMINFO_QUERY_TIMEOUT_MICROS,
        wait_for_terminfo_query,
        |child| {
            let status = child.try_wait()?;
            // A killed query has no exit code and must not start another one.
            if status.is_some_and(|status| !status.success() && status.code().is_some())
                && let Some(capability) = second_capability.take()
            {
                *child = spawn_terminfo_query(terminal_type, capability)?;
                return Ok(None);
            }
            Ok(status)
        },
        prepare_terminfo_reaper,
        |terminal_type| spawn_terminfo_query(terminal_type, "Tc").ok(),
    )
}

#[cfg(unix)]
fn spawn_terminfo_query(terminal_type: &str, capability: &str) -> io::Result<Child> {
    Command::new(SYSTEM_TPUT_PATH)
        .args(["-T", terminal_type, capability])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
}

#[cfg(unix)]
fn terminfo_query_with(
    terminal_type: &str,
    clock: &impl MonotonicClock,
    timeout_micros: u64,
    wait: impl FnMut(u64),
    poll: impl FnMut(&mut Child) -> io::Result<Option<std::process::ExitStatus>>,
    prepare_reaper: impl FnOnce() -> Option<TerminfoReaper>,
    spawn: impl FnOnce(&str) -> Option<Child>,
) -> bool {
    if terminal_type.is_empty()
        || terminal_type.len() > 256
        || !terminal_type
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._+-@".contains(&byte))
    {
        return false;
    }
    bounded_query_with(clock, timeout_micros, wait, poll, prepare_reaper, || spawn(terminal_type))
}

/// Whether a child process succeeds within the time limit; one that does not is killed and reaped.
#[cfg(unix)]
fn bounded_query_with(
    clock: &impl MonotonicClock,
    timeout_micros: u64,
    mut wait: impl FnMut(u64),
    mut poll: impl FnMut(&mut Child) -> io::Result<Option<std::process::ExitStatus>>,
    prepare_reaper: impl FnOnce() -> Option<TerminfoReaper>,
    spawn: impl FnOnce() -> Option<Child>,
) -> bool {
    let Some(reaper) = prepare_reaper() else { return false };
    let Some(mut child) = spawn() else { return false };
    let started = clock.now_micros();
    loop {
        match poll(&mut child) {
            Ok(Some(status)) => return status.success(),
            Ok(None) => {}
            Err(_) => break,
        }

        let elapsed = clock.now_micros().saturating_sub(started);
        let remaining = timeout_micros.saturating_sub(elapsed);
        if remaining == 0 {
            break;
        }
        wait(remaining.min(TERMINFO_QUERY_POLL_INTERVAL_MICROS));
    }

    #[expect(
        clippy::let_underscore_must_use,
        reason = "the child may already have exited; cleanup is best effort"
    )]
    let _ = child.kill();
    let kill_started = clock.now_micros();
    let mut child_reaped = false;
    loop {
        match poll(&mut child) {
            Ok(Some(_)) => {
                child_reaped = true;
                break;
            }
            Err(_) => break,
            Ok(None) => {}
        }

        let elapsed = clock.now_micros().saturating_sub(kill_started);
        let remaining = TERMINFO_QUERY_REAP_TIMEOUT_MICROS.saturating_sub(elapsed);
        if remaining == 0 {
            break;
        }
        wait(remaining.min(TERMINFO_QUERY_POLL_INTERVAL_MICROS));
    }
    if !child_reaped {
        reaper.transfer(child);
    }
    false
}

#[cfg(any(unix, windows))]
fn capabilities_from_environment_values(
    input_is_terminal: bool,
    output_is_terminal: bool,
    raw_mode: CapabilityEvidence,
    environment: TerminalEnvironment<'_>,
) -> TerminalCapabilities {
    let terminal_type = environment
        .terminal_type
        .map(str::trim)
        .filter(|term| !term.is_empty())
        .map(str::to_ascii_lowercase);
    let vt_output = output_is_terminal
        && terminal_type.as_deref().is_some_and(|term| term != "dumb" && term != "unknown");
    let color_depth = if !vt_output {
        None
    } else if environment.color_host == ColorHost::ForcedTrueColor
        || (environment.color_host != ColorHost::GnuScreen
            && (environment.color_terminal.is_some_and(is_truecolor_declaration)
                || environment.color_host == ColorHost::WindowsTerminal
                || terminal_type.as_deref().is_some_and(is_truecolor_terminal_name)
                || environment.terminfo_truecolor))
    {
        Some(TerminalColorDepth::TrueColor)
    } else if terminal_type.as_deref().is_some_and(|term| term.contains("256color")) {
        Some(TerminalColorDepth::Ansi256)
    } else {
        Some(TerminalColorDepth::Ansi16)
    };
    let unicode = output_is_terminal && environment.locale_available;
    TerminalCapabilities::from_probe(crate::TerminalCapabilityProbe {
        color_depth,
        unicode: if unicode { CapabilityEvidence::Supported } else { CapabilityEvidence::Unknown },
        keyboard: if input_is_terminal {
            CapabilityEvidence::Supported
        } else {
            CapabilityEvidence::Unknown
        },
        cursor: CapabilityEvidence::Unknown,
        mouse: CapabilityEvidence::Unknown,
        bracketed_paste: CapabilityEvidence::Unknown,
        synchronized_output: CapabilityEvidence::Unknown,
        alternate_screen: CapabilityEvidence::Unknown,
        raw_mode: if input_is_terminal { raw_mode } else { CapabilityEvidence::Unknown },
    })
}

#[cfg(windows)]
pub(crate) fn adapter_io_error(operation: &'static str, error: &io::Error) -> TerminalAdapterError {
    TerminalAdapterError::Io { operation, kind: error.kind() }
}

#[cfg(test)]
mod tests;
