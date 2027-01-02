//! The line mode of the process's terminal: what it was before raw mode, and the way back. Every
//! change is made at once: `TCSADRAIN` and `TCSAFLUSH` wait for queued output, which never drains
//! on a terminal that has stopped reading.

#![expect(
    clippy::disallowed_methods,
    reason = "The POSIX terminal adapter owns process stdio acquisition at the native boundary."
)]

use std::io;
use std::sync::{Mutex, PoisonError};

use rustix::fs::{OFlags, fcntl_getfl, fcntl_setfl};
use rustix::io::{Errno, retry_on_intr};
use rustix::termios::{
    LocalModes, OptionalActions, QueueSelector, Termios, tcflush, tcgetattr, tcsetattr,
};

/// What raw mode replaced, and what it set.
#[derive(Clone)]
pub(super) struct KeptMode {
    pub(super) original: Termios,
    pub(super) raw: Termios,
    pub(super) flags: OFlags,
}

/// Held while raw mode is on. Apart from a session's state, which stays locked while a write waits
/// for the terminal.
static KEPT: Mutex<Option<KeptMode>> = Mutex::new(None);

pub(super) fn keep_mode(mode: Option<KeptMode>) {
    *KEPT.lock().unwrap_or_else(PoisonError::into_inner) = mode;
}

/// Put back what a session kept, and forget it.
pub(super) fn leave_kept_mode(
    input: &io::Stdin,
    original: &Termios,
    flags: OFlags,
) -> Result<(), Errno> {
    let mut kept = KEPT.lock().unwrap_or_else(PoisonError::into_inner);
    restore_termios(input, original)?;
    fcntl_setfl(input, flags)?;
    *kept = None;
    drop(kept);
    Ok(())
}

/// Turn raw mode on or off for input that no session draws for, as a linear app reads it.
///
/// Output stays processed, and neither way waits for queued output or drops typed input. Tells
/// whether raw mode is this function's to hold; `false` when it is already held.
///
/// # Errors
///
/// Returns the operating-system error when the terminal refuses.
pub fn set_console_raw(raw: bool) -> io::Result<bool> {
    let mut kept = KEPT.lock().unwrap_or_else(PoisonError::into_inner);
    let input = io::stdin();
    if raw {
        if kept.is_some() {
            return Ok(false);
        }
        let original = tcgetattr(&input)?;
        let flags = fcntl_getfl(&input)?;
        let mut mode = original.clone();
        mode.make_raw();
        mode.output_modes = original.output_modes;
        set_mode(&input, &mode)?;
        *kept = Some(KeptMode { original, raw: mode, flags });
    } else if let Some(mode) = kept.as_ref() {
        set_mode(&input, &mode.original)?;
        *kept = None;
    }
    drop(kept);
    Ok(true)
}

/// Put back the line mode and input flags from before raw mode, for a process that ends at once.
///
/// Its session stays open. Does nothing when raw mode is off. Writes nothing, and is safe to call
/// while a write is blocked.
///
/// # Errors
///
/// Returns the operating-system error when the terminal refuses them.
pub fn restore_console() -> io::Result<()> {
    let kept = KEPT.lock().unwrap_or_else(PoisonError::into_inner).clone();
    let Some(KeptMode { original, flags, .. }) = kept else { return Ok(()) };
    let input = io::stdin();
    restore_termios(&input, &original)?;
    fcntl_setfl(&input, flags)?;
    Ok(())
}

/// Turn raw mode on again if it is held and someone else turned it off, and tell whether.
///
/// A shell does that to a process it did not see stop by itself (`kill -STOP`, then `fg`). Writes
/// nothing, and is safe to call while a write is blocked.
///
/// # Errors
///
/// Returns the operating-system error when the terminal refuses.
pub fn reclaim_console() -> io::Result<bool> {
    // Held throughout: a session that leaves raw mode meanwhile must come last.
    let kept = KEPT.lock().unwrap_or_else(PoisonError::into_inner);
    let Some(KeptMode { raw, flags, .. }) = kept.as_ref() else { return Ok(false) };
    let input = io::stdin();
    if !tcgetattr(&input)?.local_modes.contains(LocalModes::ICANON) {
        return Ok(false);
    }
    set_mode(&input, raw)?;
    fcntl_setfl(&input, *flags | OFlags::NONBLOCK)?;
    drop(kept);
    Ok(true)
}

/// Set the line mode at once.
///
/// A process that a shell continued in the background is stopped here until it is in the
/// foreground again, and the call then reports an interruption.
pub(super) fn set_mode(input: &io::Stdin, mode: &Termios) -> Result<(), Errno> {
    retry_on_intr(|| tcsetattr(input, OptionalActions::Now, mode))
}

/// Restore the saved terminal mode and discard unread input.
///
/// `TCSAFLUSH` also waits for queued output to drain, so the mode is applied immediately and the
/// input queue is flushed afterwards. The order matters: the line discipline sets `PENDIN` when
/// canonical mode returns and clears it when the input queue is flushed, so flushing first would
/// leave the restored mode differing from the saved one.
fn restore_termios(input: &io::Stdin, original: &Termios) -> Result<(), Errno> {
    set_mode(input, original)?;
    // Best effort: leftover typeahead is not worth failing restoration for.
    #[expect(
        clippy::let_underscore_must_use,
        reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure"
    )]
    let _ = tcflush(input, QueueSelector::IFlush);
    Ok(())
}
