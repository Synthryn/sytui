//! Native terminal construction and ownership.
//!
//! A native session first attempts to open the process terminal through the
//! operating-system adapter supplied by `sytui-terminal`. Non-interactive
//! consumers use an explicit headless injected boundary instead; this keeps
//! packed tests deterministic without pretending that a pipe supports raw
//! mode, alternate screen, or terminal capabilities.

mod backend;
mod commit;
mod construction;
mod graphics;
mod io;
mod output;
mod restoration;
mod runtime;
mod runtime_protocol;
#[cfg(test)]
mod tests;

use std::collections::VecDeque;
use std::sync::Arc;
#[cfg(test)]
use std::sync::atomic::AtomicBool;

#[cfg(test)]
use sytui_terminal::TerminalSize;
use sytui_terminal::{GeometryProbe, KittyFrameBridge, KittyGraphicsProbe};

use crate::BindingError;

use backend::NativeTerminalBackend;
use graphics::{KittyGraphicsCleanup, TrustedGraphicsEvidence};
use runtime::{RuntimeKittyClock, RuntimeKittyFrame};

/// Default viewport used before a headless host supplies a resize record.
pub(super) const DEFAULT_COLUMNS: u16 = 80;
pub(super) const DEFAULT_ROWS: u16 = 24;
/// Maximum bytes retained by a headless native output boundary by default.
pub(super) const DEFAULT_OUTPUT_BYTES: usize = 4 * 1024 * 1024;
/// Bounded retry window for nonblocking physical PTY output.
const PHYSICAL_WRITE_RETRY_DEADLINE_MS: u64 = 250;
/// Bounded reply window for runtime Kitty uploads and placements.
const RUNTIME_KITTY_REPLY_DEADLINE_MS: u64 = 5_000;
/// Maximum runtime Kitty replies retained across frames.
const MAX_RUNTIME_KITTY_REPLIES: usize = 4_096;
/// Maximum bytes retained while parsing one runtime Kitty reply command.
const MAX_RUNTIME_KITTY_COMMAND_BYTES: usize = 256;

#[derive(Clone, Copy, Debug)]
pub(super) enum NativeTerminalMode {
    Physical,
    Headless,
}

#[cfg(test)]
pub(super) use io::{OutputDelayHook, RestorationHook};
pub(super) use restoration::NativeTerminalRestorationOwner;

/// Concrete terminal owner used by one native session.
pub(super) struct NativeTerminal {
    backend: NativeTerminalBackend,
    restoration_owner: Arc<NativeTerminalRestorationOwner>,
    graphics: KittyFrameBridge,
    trusted_graphics: Option<TrustedGraphicsEvidence>,
    graphics_cleanup: Option<KittyGraphicsCleanup>,
    runtime_kitty_frames: VecDeque<RuntimeKittyFrame>,
    runtime_kitty_clock: RuntimeKittyClock,
    graphics_uploads_in_flight: usize,
    geometry_probe: Option<GeometryProbe>,
    kitty_probe: Option<KittyGraphicsProbe>,
    // Probe ids have their own monotonic namespace; runtime image ids remain
    // owned by the retained Kitty bridge and are never allocated here.
    resize_generation: u64,
    #[cfg(test)]
    test_graphics: bool,
    #[cfg(test)]
    cleanup_preparation_failure_hook: Option<Arc<AtomicBool>>,
}

/// Failure while assembling or publishing one committed cell/graphics frame.
///
/// Preparation only touches a cloned bridge and has not reached the terminal;
/// output failures may have left a partial protocol frame that needs recovery.
#[derive(Debug)]
pub(super) enum CommittedFrameError {
    Preparation(BindingError),
    Output(BindingError),
}

impl CommittedFrameError {
    #[cfg(test)]
    fn is_output_fenced(&self) -> bool {
        matches!(self, Self::Output(error) if error.is_output_fenced())
    }
}

impl Drop for NativeTerminal {
    fn drop(&mut self) {
        let _ = self.close();
    }
}
