//! Operating-system terminal adapters.
//!
//! The lifecycle crate keeps terminal operations injectable, while this module
//! supplies the concrete process-stdio implementation used by native hosts.
//! The adapter observes the controlling terminal before acquiring any modes;
//! unknown or unavailable capabilities remain disabled instead of being
//! inferred from a framework default.

use core::fmt;
use std::io;
#[cfg(unix)]
use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};

use crate::{CapabilityEvidence, TerminalCapabilities, TerminalColorDepth, TerminalSize};

#[cfg(unix)]
mod posix;
#[cfg(not(any(unix, windows)))]
mod unsupported;
#[cfg(windows)]
mod windows;

#[cfg(unix)]
pub use posix::{PhysicalTerminal, PhysicalTerminalIo, PhysicalTerminalPlatform};
#[cfg(not(any(unix, windows)))]
pub use unsupported::{PhysicalTerminal, PhysicalTerminalIo, PhysicalTerminalPlatform};
#[cfg(windows)]
pub use windows::{PhysicalTerminal, PhysicalTerminalIo, PhysicalTerminalPlatform};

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
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::Posix => "posix",
            Self::Windows => "windows",
            Self::Unsupported => "unsupported",
        })
    }
}

static PROCESS_TERMINAL_OWNED: AtomicBool = AtomicBool::new(false);
static PROCESS_TERMINAL_OWNERSHIP_EPOCH: AtomicU64 = AtomicU64::new(0);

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

impl TerminalOwnershipLease {
    pub(crate) fn acquire() -> Result<Arc<Self>, TerminalAdapterError> {
        if PROCESS_TERMINAL_OWNED
            .compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed)
            .is_err()
        {
            return Err(TerminalAdapterError::AlreadyOwned);
        }
        let epoch = match PROCESS_TERMINAL_OWNERSHIP_EPOCH.fetch_update(
            Ordering::AcqRel,
            Ordering::Acquire,
            |current| current.checked_add(1),
        ) {
            Ok(previous) => previous + 1,
            Err(_) => {
                PROCESS_TERMINAL_OWNED.store(false, Ordering::Release);
                return Err(TerminalAdapterError::OwnershipEpochExhausted);
            }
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

impl Drop for TerminalOwnershipLease {
    fn drop(&mut self) {
        if !self.poisoned.load(Ordering::Acquire) {
            self.release();
        }
    }
}

#[derive(Debug)]
pub(crate) struct TerminalHandleCount(AtomicUsize);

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
pub enum TerminalAdapterError {
    /// Standard input and output are not attached to an interactive terminal.
    NotTerminal,
    /// Another physical session currently owns process standard streams.
    AlreadyOwned,
    /// The process-wide physical ownership epoch cannot advance further.
    OwnershipEpochExhausted,
    /// The target has no native adapter implementation.
    UnsupportedPlatform,
    /// A required platform capability query failed.
    CapabilityProbe,
    /// The terminal reported no usable dimensions.
    SizeUnavailable,
    /// A platform operation returned an operating-system error.
    Io {
        /// Short operation label suitable for diagnostics.
        operation: &'static str,
        /// Stable error category without leaking a platform-specific message.
        kind: io::ErrorKind,
    },
    /// A requested mode cannot be acquired on this terminal.
    UnsupportedMode,
}

impl fmt::Display for TerminalAdapterError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotTerminal => formatter.write_str(
                "native terminal requires interactive standard input and output; provide an explicit injected terminal for headless use",
            ),
            Self::AlreadyOwned => formatter.write_str(
                "native terminal is already owned by another session; close it before opening another",
            ),
            Self::OwnershipEpochExhausted => {
                formatter.write_str("native terminal ownership epoch namespace is exhausted")
            }
            Self::UnsupportedPlatform => formatter.write_str("native terminal is unsupported on this platform"),
            Self::CapabilityProbe => formatter.write_str("native terminal capability probe failed"),
            Self::SizeUnavailable => formatter.write_str("native terminal size is unavailable"),
            Self::Io { operation, kind } => write!(formatter, "native terminal {operation} failed: {kind:?}"),
            Self::UnsupportedMode => formatter.write_str("native terminal mode is unsupported"),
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
#[expect(
    clippy::disallowed_methods,
    reason = "The terminal capability boundary is the sole owner of ambient process environment evidence."
)]
pub(crate) fn capabilities_from_environment(
    input_is_terminal: bool,
    output_is_terminal: bool,
    raw_mode: CapabilityEvidence,
) -> TerminalCapabilities {
    let terminal_type = std::env::var("TERM").ok();
    let color_terminal = std::env::var("COLORTERM").ok();
    let no_color = std::env::var_os("NO_COLOR").is_some_and(|value| !value.is_empty());
    #[cfg(unix)]
    let terminfo_truecolor = output_is_terminal
        && !no_color
        && !color_terminal.as_deref().is_some_and(is_truecolor_declaration)
        && terminal_type.as_deref().map(str::trim).is_some_and(|term| {
            !term.eq_ignore_ascii_case("dumb")
                && !term.eq_ignore_ascii_case("unknown")
                && terminfo_declares_truecolor(term)
        });
    #[cfg(not(unix))]
    let terminfo_truecolor = false;
    let locale_available = std::env::var_os("LC_ALL")
        .or_else(|| std::env::var_os("LC_CTYPE"))
        .or_else(|| std::env::var_os("LANG"))
        .is_some_and(|locale| !locale.is_empty());

    capabilities_from_environment_values(
        input_is_terminal,
        output_is_terminal,
        raw_mode,
        TerminalEnvironment {
            terminal_type: terminal_type.as_deref(),
            color_terminal: color_terminal.as_deref(),
            no_color,
            terminfo_truecolor,
            locale_available,
        },
    )
}

#[derive(Clone, Copy)]
struct TerminalEnvironment<'a> {
    terminal_type: Option<&'a str>,
    color_terminal: Option<&'a str>,
    no_color: bool,
    terminfo_truecolor: bool,
    locale_available: bool,
}

fn is_truecolor_declaration(value: &str) -> bool {
    value.eq_ignore_ascii_case("truecolor") || value.eq_ignore_ascii_case("24bit")
}

#[cfg(unix)]
fn terminfo_declares_truecolor(terminal_type: &str) -> bool {
    if terminal_type.is_empty()
        || terminal_type.len() > 256
        || !terminal_type
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._+-@".contains(&byte))
    {
        return false;
    }

    // `Tc` is a positive terminfo truecolor declaration; the name alone is not evidence.
    Command::new("tput")
        .args(["-T", terminal_type, "Tc"])
        .output()
        .is_ok_and(|output| output.status.success())
}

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
    let color_depth = if !vt_output || environment.no_color {
        None
    } else if environment.color_terminal.is_some_and(is_truecolor_declaration)
        || environment.terminfo_truecolor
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
mod tests {
    use std::sync::{Arc, Barrier, Mutex};
    use std::thread;

    use super::{
        TerminalAdapterError, TerminalEnvironment, TerminalObservation, TerminalOwnershipLease,
        TerminalRoute, capabilities_from_environment, capabilities_from_environment_values,
    };
    use crate::{CapabilityEvidence, TerminalCapabilities, TerminalColorDepth, TerminalSize};

    static OWNERSHIP_TEST_LOCK: Mutex<()> = Mutex::new(());

    #[test]
    fn physical_terminal_ownership_admits_only_one_concurrent_session() {
        let _test_lock =
            OWNERSHIP_TEST_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);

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
        assert!(TerminalOwnershipLease::acquire().is_ok());
    }

    #[test]
    fn physical_terminal_ownership_releases_after_each_handle_close_order() {
        let _test_lock =
            OWNERSHIP_TEST_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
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

            assert!(TerminalOwnershipLease::acquire().is_ok());
        }
    }

    #[test]
    fn physical_terminal_ownership_epoch_is_process_monotonic() {
        let _test_lock =
            OWNERSHIP_TEST_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let first = TerminalOwnershipLease::acquire().expect("initial owner");
        let first_epoch = first.epoch();
        drop(first);

        let second = TerminalOwnershipLease::acquire().expect("replacement owner");
        assert!(second.epoch() > first_epoch);
    }

    #[test]
    fn non_terminal_observations_fail_closed_even_with_raw_evidence() {
        let capabilities =
            capabilities_from_environment(false, false, CapabilityEvidence::Supported);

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
                terminfo_truecolor: true,
                locale_available: true,
            },
        );
        assert_eq!(no_color.color_depth, TerminalColorDepth::Monochrome);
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
}
