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
mod cursor;
mod graphics;
mod io;
mod output;
mod restoration;
mod runtime;
mod runtime_protocol;
mod synchronized;
#[cfg(test)]
mod tests;

use std::collections::VecDeque;
#[cfg(test)]
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

#[cfg(test)]
use sytui_terminal::TerminalSize;
use sytui_terminal::{GeometryProbe, KittyFrameBridge, KittyGraphicsProbe, TransferRoute};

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

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum NativeGraphicsRoute {
    Direct,
    Ssh,
    Multiplexer,
    Mosh,
    /// `SYTUI_RENDERER=cell`: the user chose the cell renderer.
    CellOverride,
    /// tmux with the Kitty opt-in (`SYTUI_GRAPHICS=kitty` or `SYTUI_RENDERER=kitty`, D-42):
    /// placeholder placements through DCS passthrough on declared, never probed, evidence.
    TmuxKitty,
    Unknown,
}

/// Whether the terminal sits behind tmux, which forwards OSC 52 only inside a
/// DCS passthrough. Mosh drops the sequence either way, so it is never wrapped.
pub(super) fn behind_tmux(mut present: impl FnMut(&str) -> bool) -> bool {
    !["MOSH_CONNECTION", "MOSH_IP", "MOSH_PORT"].into_iter().any(&mut present) && present("TMUX")
}

#[expect(
    clippy::disallowed_methods,
    reason = "The native terminal owner snapshots route markers once at construction."
)]
pub(super) fn process_behind_tmux() -> bool {
    behind_tmux(|name| std::env::var_os(name).is_some_and(|value| !value.is_empty()))
}

/// How the terminal reads uploaded image samples, from its identity.
///
/// `SYTUI_IMAGE_COLOR_SPACE` (`srgb` or `display-p3`) decides when set. Otherwise
/// Ghostty on macOS counts as Display P3: it shows image samples in that space
/// while its cells are sRGB by default, so unencoded image colors would not
/// match the cells beside them.
pub(super) fn image_color_space(
    declared: Option<&str>,
    terminal_program: Option<&str>,
    macos: bool,
) -> sytui_terminal::KittyImageColorSpace {
    match declared {
        Some("display-p3") => sytui_terminal::KittyImageColorSpace::DisplayP3,
        Some("srgb") => sytui_terminal::KittyImageColorSpace::Srgb,
        _ if macos && terminal_program == Some("ghostty") => {
            sytui_terminal::KittyImageColorSpace::DisplayP3
        }
        _ => sytui_terminal::KittyImageColorSpace::Srgb,
    }
}

#[expect(
    clippy::disallowed_methods,
    reason = "The native terminal owner snapshots route markers once at construction."
)]
pub(super) fn process_image_color_space() -> sytui_terminal::KittyImageColorSpace {
    image_color_space(
        std::env::var("SYTUI_IMAGE_COLOR_SPACE").ok().as_deref(),
        std::env::var("TERM_PROGRAM").ok().as_deref(),
        cfg!(target_os = "macos"),
    )
}

impl NativeGraphicsRoute {
    #[expect(
        clippy::disallowed_methods,
        reason = "The native terminal owner snapshots route markers; a positive graphics probe is still required."
    )]
    pub(super) fn from_process_environment() -> Self {
        let renderer = std::env::var_os("SYTUI_RENDERER");
        if renderer.as_ref().is_some_and(|value| value == "cell") {
            return Self::CellOverride;
        }
        let kitty_opt_in = renderer.is_some_and(|value| value == "kitty")
            || std::env::var_os("SYTUI_GRAPHICS").is_some_and(|value| value == "kitty");
        Self::from_environment(
            |name| std::env::var_os(name).is_some_and(|value| !value.is_empty()),
            kitty_opt_in,
        )
    }

    /// `kitty_opt_in` is the user's declaration that the terminal behind tmux shows Kitty graphics.
    pub(super) fn from_environment(
        mut present: impl FnMut(&str) -> bool,
        kitty_opt_in: bool,
    ) -> Self {
        if ["MOSH_CONNECTION", "MOSH_IP", "MOSH_PORT"].into_iter().any(&mut present) {
            Self::Mosh
        } else if present("TMUX") && kitty_opt_in {
            Self::TmuxKitty
        } else if ["TMUX", "ZELLIJ", "STY"].into_iter().any(&mut present) {
            Self::Multiplexer
        } else if ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"].into_iter().any(present) {
            Self::Ssh
        } else {
            Self::Direct
        }
    }

    pub(super) const fn generation_name(self) -> &'static str {
        match self {
            Self::Direct => "direct",
            Self::Ssh => "ssh",
            Self::Multiplexer => "multiplexer",
            Self::Mosh => "mosh",
            Self::CellOverride => "cell-override",
            Self::TmuxKitty => "tmux-kitty",
            Self::Unknown => "unknown",
        }
    }

    pub(super) const fn transfer_route(self) -> TransferRoute {
        match self {
            Self::Direct => TransferRoute::Local,
            Self::Ssh => TransferRoute::Ssh,
            Self::Mosh | Self::CellOverride => TransferRoute::Unsupported,
            Self::Multiplexer | Self::TmuxKitty => TransferRoute::Multiplexer,
            Self::Unknown => TransferRoute::Unknown,
        }
    }

    /// Graphics are probed only where positioned Kitty placements are known to
    /// land: a direct terminal or one reached over SSH. Multiplexers re-render
    /// the screen and Mosh drops escape sequences, so they stay on cells.
    pub(super) const fn allows_graphics_probe(self) -> bool {
        matches!(self, Self::Direct | Self::Ssh)
    }

    pub(super) fn evidence(self, session_generation: u64) -> sytui_terminal::TransferRouteEvidence {
        use sytui_terminal::{
            CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord,
            CapabilityEvidenceSource,
        };

        let route = self.transfer_route();
        let evidence = match self {
            Self::Unknown => CapabilityEvidenceRecord::unknown(session_generation),
            Self::Mosh | Self::Multiplexer => CapabilityEvidenceRecord::new(
                CapabilityEvidence::Unsupported,
                CapabilityEvidenceSource::RouteObservation,
                CapabilityConfidence::Confirmed,
                session_generation,
                1,
            ),
            Self::CellOverride => CapabilityEvidenceRecord::new(
                CapabilityEvidence::Unsupported,
                CapabilityEvidenceSource::Configuration,
                CapabilityConfidence::Confirmed,
                session_generation,
                1,
            ),
            Self::TmuxKitty => CapabilityEvidenceRecord::new(
                CapabilityEvidence::Supported,
                CapabilityEvidenceSource::Configuration,
                CapabilityConfidence::Confirmed,
                session_generation,
                1,
            ),
            Self::Direct | Self::Ssh => CapabilityEvidenceRecord::new(
                CapabilityEvidence::Supported,
                CapabilityEvidenceSource::RouteObservation,
                CapabilityConfidence::Confirmed,
                session_generation,
                1,
            ),
        };
        sytui_terminal::TransferRouteEvidence::new(route, evidence)
    }
}

#[cfg(test)]
pub(super) use io::{OutputDelayHook, RestorationHook};
pub use restoration::NativeMouseModeRestoreStatus;
pub(super) use restoration::NativeTerminalRestorationOwner;

/// Concrete terminal owner used by one native session.
pub(super) struct NativeTerminal {
    backend: NativeTerminalBackend,
    graphics_route: NativeGraphicsRoute,
    /// Clipboard writes are wrapped for tmux (see [`behind_tmux`]).
    behind_tmux: bool,
    vt_controls_allowed: bool,
    host_route_witness: Option<crate::NativeHostRouteWitness>,
    restoration_owner: Arc<NativeTerminalRestorationOwner>,
    graphics: KittyFrameBridge,
    /// The plan last lowered for Kitty and what it was lowered from. One commit asks for the
    /// same lowering three times (the deferral verdict it is composed under, the deferred
    /// count, the write), and each lowering copies every resident image.
    lowered_graphics:
        Mutex<Option<(sytui_engine::GraphicsFramePlan, Arc<sytui_terminal::KittyFramePlan>)>>,
    /// What [`Self::prepare_graphics_uploads`] computed for the plan it was given, until the
    /// next write takes it or a discarded frame drops it.
    prepared_uploads: Option<sytui_terminal::KittyPreparedUploads>,
    trusted_graphics: Option<TrustedGraphicsEvidence>,
    positioned_output_committed: Option<(sytui_terminal::ProbeGeneration, u64)>,
    graphics_cleanup: Option<KittyGraphicsCleanup>,
    kitty_enoent_retried: bool,
    runtime_kitty_frames: VecDeque<RuntimeKittyFrame>,
    runtime_kitty_clock: RuntimeKittyClock,
    graphics_uploads_in_flight: usize,
    geometry_probe: Option<GeometryProbe>,
    cursor_probe: Option<sytui_terminal::CursorPositionProbe>,
    cursor_proof: Option<sytui_terminal::ProbeGeneration>,
    sync_probe: Option<sytui_terminal::SynchronizedOutputProbe>,
    sync_proof: Option<sytui_terminal::ProbeGeneration>,
    probe_due_ms: Option<u64>,
    /// Probes whose query was followed by a DA1, oldest first: terminals answer in order,
    /// so a DA1 reply for one of these proves its probe will get no answer.
    unanswered_da1_probes: VecDeque<sytui_terminal::ProbeToken>,
    kitty_probe: Option<KittyGraphicsProbe>,
    kitty_static_probe: Option<sytui_terminal::KittyStaticProbe>,
    /// The route last written to the log, so a change is recorded once.
    logged_route: Option<(&'static str, &'static str)>,
    resize_generation: u64,
    graphics_reupload_generation: u64,
    graphics_evidence_closed: bool,
    #[cfg(test)]
    test_graphics: bool,
    #[cfg(test)]
    cleanup_preparation_failure_hook: Option<Arc<AtomicBool>>,
    #[cfg(test)]
    fail_mouse_mode_release_once: bool,
    /// Lets the injected route run the startup probe chain.
    #[cfg(test)]
    test_probe_session: bool,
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
