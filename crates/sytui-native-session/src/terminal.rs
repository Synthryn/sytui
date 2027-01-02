//! Native terminal construction and ownership.
//!
//! Non-interactive consumers get an injected headless boundary, because a pipe supports no raw
//! mode, alternate screen or capability probing.

mod backend;
mod carry;
mod changes;
mod commit;
mod construction;
mod cursor;
mod graphics;
mod io;
mod loss;
mod margin;
mod output;
mod picture_limit;
mod restoration;
mod runtime;
mod runtime_protocol;
pub(crate) mod split_footer;
pub(crate) use split_footer::FooterChange;
pub use split_footer::SplitFooterSettings;
mod status_queries;
mod synchronized;
#[cfg(test)]
mod tests;
mod tmux;
mod tmux_losses;

use std::collections::VecDeque;
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};

/// The embedded child terminal, re-exported so the Node-API binding stays a thin layer over the
/// native session.
pub use sytui_terminal::{
    ChildPty, ChildPtyError, ChildPtyOptions, ChildPtyState, ChildScreenView, TerminalSize,
};
use sytui_terminal::{
    GeometryProbe, KittyFrameBridge, KittyGraphicsProbe, TransferRoute, WriteReceipt,
};

use crate::BindingError;
use crate::config::{self, PixelSettings, Renderer};

use backend::NativeTerminalBackend;
use graphics::{KittyGraphicsCleanup, TrustedGraphicsEvidence};
use runtime::{RuntimeKittyClock, RuntimeKittyFrame};
pub(crate) use runtime::{input_arrival_ms, monotonic_now_ms};
pub(crate) use status_queries::MotionHold;

/// Default viewport used before a headless host supplies a resize record.
pub(super) const DEFAULT_COLUMNS: u16 = 80;
pub(super) const DEFAULT_ROWS: u16 = 24;
/// Maximum bytes retained by a headless native output boundary by default.
pub(super) const DEFAULT_OUTPUT_BYTES: usize = 4 * 1024 * 1024;
/// A terminal that has answered nothing for this long is behind: it gets no new uploads.
const RUNTIME_KITTY_REPLY_DEADLINE_MS: u64 = 5_000;
/// A terminal that has answered nothing for this long, plus the time its unanswered bytes may
/// take, has stopped answering.
const RUNTIME_KITTY_GIVE_UP_MS: u64 = 30_000;
/// The slowest rate at which a working terminal is expected to take in graphics: 1 MB/s.
const SLOWEST_KITTY_BYTES_PER_MS: u64 = 1_000;
/// How long the input must have been seen empty before an overdue reply counts as missing. The
/// host takes bytes off the terminal before it hands them to the session, and a process that was
/// stopped or starved wakes the worker and the host at the same moment.
const REPLY_READ_GRACE_MS: u64 = 1_000;
/// A worker that wakes this much later than it asked to was not running, so no time was given.
const LATE_WAKE_MS: u64 = 250;
/// Replies waited for at once: one for the upload and one for the placement of each picture of the
/// largest page, so its first frame is not taken for a terminal that is behind.
const MAX_RUNTIME_KITTY_REPLIES: usize = 2 * sytui_terminal::MAX_TERMINAL_PLACEMENTS;
/// Maximum bytes retained while parsing one runtime Kitty reply command.
const MAX_RUNTIME_KITTY_COMMAND_BYTES: usize = 256;

#[derive(Clone, Copy, Debug)]
pub(super) enum NativeTerminalMode {
    Physical(Renderer, PixelSettings),
    /// A physical terminal whose frames render in a footer of this many rows on the main screen.
    PhysicalSplitFooter(Renderer, SplitFooterSettings, PixelSettings),
    Headless,
    /// Headless, laid out as for pictures: frames stay text. For the test harness.
    HeadlessPictureLayout,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum NativeGraphicsRoute {
    Direct,
    Ssh,
    Multiplexer,
    Mosh,
    /// The user chose the cell renderer.
    CellOverride,
    /// tmux with the Kitty opt-in (`SYTUI_GRAPHICS=kitty` or `SYTUI_RENDERER=kitty`):
    /// placeholder placements through DCS passthrough on declared, never probed, evidence.
    TmuxKitty,
    /// The terminal's own version answer rules pictures out.
    TerminalLimit,
    Unknown,
}

/// Whether the terminal sits behind tmux, which forwards graphics only inside a
/// DCS passthrough. Mosh drops the sequence either way, so it is never wrapped.
pub(super) fn behind_tmux(mut present: impl FnMut(&str) -> bool) -> bool {
    !["MOSH_CONNECTION", "MOSH_IP", "MOSH_PORT"].into_iter().any(&mut present) && present("TMUX")
}

pub(super) fn process_behind_tmux() -> bool {
    behind_tmux(config::is_present)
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
    term: Option<&str>,
    macos: bool,
) -> sytui_terminal::KittyImageColorSpace {
    match declared {
        Some("display-p3") => sytui_terminal::KittyImageColorSpace::DisplayP3,
        Some("srgb") => sytui_terminal::KittyImageColorSpace::Srgb,
        // Kitty blends images in linear light; Ghostty blends as a browser does. TERM names
        // Kitty also in a window started from Ghostty, which inherits its TERM_PROGRAM.
        None if term == Some("xterm-kitty") => {
            sytui_terminal::KittyImageColorSpace::SrgbLinearBlend
        }
        _ if macos && terminal_program == Some("ghostty") => {
            sytui_terminal::KittyImageColorSpace::DisplayP3
        }
        _ => sytui_terminal::KittyImageColorSpace::Srgb,
    }
}

pub(super) fn process_image_color_space() -> sytui_terminal::KittyImageColorSpace {
    image_color_space(
        config::image_color_space_setting().as_deref(),
        config::terminal_program().as_deref(),
        config::term().as_deref(),
        cfg!(target_os = "macos"),
    )
}

/// Whether every frame crosses a link slow enough to feel (SSH or Mosh, even behind a multiplexer).
pub(crate) fn is_high_latency_route(present: impl FnMut(&str) -> bool) -> bool {
    ["MOSH_CONNECTION", "MOSH_IP", "MOSH_PORT", "SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"]
        .into_iter()
        .any(present)
}

/// Milliseconds between the frames of a playing transition or animation on this route: the
/// display cadence, or the slow-link one when the route is SSH or Mosh.
pub(crate) fn motion_frame_interval_ms(present: impl FnMut(&str) -> bool) -> u64 {
    if is_high_latency_route(present) {
        sytui_terminal::HIGH_LATENCY_MOTION_FRAME_INTERVAL_MS
    } else {
        sytui_terminal::MOTION_FRAME_INTERVAL_MS
    }
}

impl NativeGraphicsRoute {
    pub(super) fn from_process_environment(renderer: Renderer) -> Self {
        Self::from_process(renderer, config::is_present)
    }

    /// The route of a terminal that is not tmux itself and has only inherited `TMUX`.
    pub(super) fn outside_tmux(renderer: Renderer) -> Self {
        Self::from_process(renderer, |name| name != "TMUX" && config::is_present(name))
    }

    fn from_process(renderer: Renderer, present: impl Fn(&str) -> bool) -> Self {
        // Mosh drops the questions as well, so it stays its own route with the cell look forced.
        let mosh = ["MOSH_CONNECTION", "MOSH_IP", "MOSH_PORT"].into_iter().any(&present);
        if renderer == Renderer::Cell && !mosh {
            return Self::CellOverride;
        }
        let kitty_opt_in = renderer == Renderer::Kitty || config::graphics_kitty_opt_in();
        Self::from_environment(present, kitty_opt_in)
    }

    /// `kitty_opt_in` declares that the terminal behind tmux shows Kitty graphics.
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
            Self::TerminalLimit => "terminal-limit",
            Self::TmuxKitty => "tmux-kitty",
            Self::Unknown => "unknown",
        }
    }

    pub(super) const fn transfer_route(self) -> TransferRoute {
        match self {
            Self::Direct => TransferRoute::Local,
            Self::Ssh => TransferRoute::Ssh,
            Self::Mosh | Self::CellOverride | Self::TerminalLimit => TransferRoute::Unsupported,
            Self::Multiplexer | Self::TmuxKitty => TransferRoute::Multiplexer,
            Self::Unknown => TransferRoute::Unknown,
        }
    }

    /// Graphics are probed only where positioned Kitty placements are known to
    /// land: a direct terminal or one reached over SSH. Multiplexers re-render
    /// the screen and Mosh drops escape sequences, so they stay on cells. Rex is
    /// asked: it passes its viewers what it is sent, and a later viewer every image.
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
            Self::Mosh | Self::Multiplexer | Self::TerminalLimit => CapabilityEvidenceRecord::new(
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

pub(crate) use io::OutputWatch;
#[cfg(test)]
pub(super) use io::{OutputDelayHook, RestorationHook};
pub use restoration::NativeMouseModeRestoreStatus;
pub(super) use restoration::NativeTerminalRestorationOwner;

/// How frames are drawn, and how often the terminal lost its images: a host repaints on a change.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct GraphicsRoute {
    pub(crate) renders_kitty: bool,
    pub(crate) reuploads: u64,
}

impl GraphicsRoute {
    fn backend(self) -> &'static str {
        if self.renders_kitty { "kitty" } else { "cell" }
    }
}

/// The startup window in which a cell frame leaves its fallbacks blank.
#[derive(Clone, Copy, Debug)]
pub(super) enum PendingFrame {
    /// No frame was painted yet.
    Unclaimed,
    /// The first frame is being drawn and is not written yet.
    Drawing,
    /// The first frame was written at this runtime clock time.
    Open { since_ms: u64 },
    /// The window ended: later frames draw their fallbacks.
    Settled,
}

/// How long after the first frame was written the proof may still arrive before the fallbacks draw.
const PENDING_FRAME_WINDOW_MS: u64 = 100;

/// The longest the first commit waits for the startup probes, so that the screen is painted once,
/// on what they prove and between frame marks.
/// Once a reply has shown the round trip, the hold covers the few that a proof takes.
const FIRST_FRAME_HOLD_MS: u64 = 150;
/// The hold over SSH while no reply has shown how long the link takes.
const UNMEASURED_SSH_HOLD_MS: u64 = 600;
/// A page never waits longer than this for the probes.
const MAX_FIRST_FRAME_HOLD_MS: u64 = 1_500;

/// A plan, the screen row it was lowered for, and what Kitty gets for it.
type LoweredGraphics = (sytui_engine::GraphicsFramePlan, u16, Arc<sytui_terminal::KittyFramePlan>);

#[expect(
    clippy::struct_excessive_bools,
    reason = "the flags vary independently; an enum would add states that cannot occur"
)]
pub(super) struct NativeTerminal {
    backend: NativeTerminalBackend,
    graphics_route: NativeGraphicsRoute,
    /// Kitty placements are wrapped for tmux (see [`behind_tmux`]).
    behind_tmux: bool,
    /// What the host lets pixels draw, whatever graphics the route shows.
    pixels: PixelSettings,
    /// Lay frames out for pictures that are never drawn; see `NativeTerminalMode`.
    previews_pictures: bool,
    vt_controls_allowed: bool,
    host_route_witness: Option<crate::NativeHostRouteWitness>,
    restoration_owner: Arc<NativeTerminalRestorationOwner>,
    graphics: KittyFrameBridge,
    /// The plan last lowered for Kitty and what it was lowered from. One commit asks for the
    /// same lowering three times: the deferral verdict it is composed under, the deferred
    /// count and the write.
    lowered_graphics: Mutex<Option<LoweredGraphics>>,
    /// What the last lowering read from its large pictures, for the next one to split them by.
    picture_facts: Mutex<sytui_terminal::KittyPictureFacts>,
    /// What [`Self::prepare_graphics_uploads`] computed for the plan it was given, until the
    /// next write takes it or a discarded frame drops it.
    prepared_uploads: Option<sytui_terminal::KittyPreparedUploads>,
    trusted_graphics: Option<TrustedGraphicsEvidence>,
    positioned_output_committed: Option<(sytui_terminal::ProbeGeneration, u64)>,
    graphics_cleanup: Option<KittyGraphicsCleanup>,
    kitty_enoent_retried: bool,
    status_queries: status_queries::StatusQueries,
    /// Whether animation frames wait for a terminal behind a slow link.
    paces_motion: bool,
    /// Raised when the session is disposed: ends writes that wait for a stalled terminal.
    cancel: Arc<AtomicBool>,
    runtime_kitty_frames: VecDeque<RuntimeKittyFrame>,
    runtime_kitty_clock: RuntimeKittyClock,
    /// When writes are given up, however steadily the terminal takes them.
    write_until_ms: Option<u64>,
    /// When the terminal last accepted a graphics command.
    last_kitty_answer_ms: u64,
    /// Until when an overdue reply may still be on its way through the host.
    reply_grace_until_ms: u64,
    /// When the record being observed reached the session; `None` outside an observation.
    observed_at_ms: Option<u64>,
    declared_tmux: tmux::DeclaredTmux,
    tmux_losses: tmux_losses::TmuxLosses,
    /// Bytes that waited on the terminal when it was last opened or taken back.
    input_before_questions: u64,
    /// When the first questions of this opening or resume were asked.
    questions_from_ms: u64,
    /// The latest instant given to the probe coordinator, which refuses time that moves back.
    probe_time_floor_ms: u64,
    graphics_uploads_in_flight: usize,
    geometry_probe: Option<GeometryProbe>,
    cursor_probe: Option<sytui_terminal::CursorPositionProbe>,
    cursor_proof: Option<sytui_terminal::ProbeGeneration>,
    sync_probe: Option<sytui_terminal::SynchronizedOutputProbe>,
    /// A timed-out probe whose reply may still arrive.
    sync_late: Option<sytui_terminal::SynchronizedOutputProbe>,
    /// The route's answer about mode 2026: `false` once it has said no.
    sync_answer: Option<(sytui_terminal::ProbeGeneration, bool)>,
    probe_due_ms: Option<u64>,
    /// One entry for each DA1 request written, oldest first. Terminals answer in order, so a DA1
    /// reply for a probe proves that it will get no answer. `None` stands for a graphics query, whose
    /// own DA1 is judged by the Kitty probe itself.
    unanswered_da1_probes: VecDeque<Option<sytui_terminal::ProbeToken>>,
    /// How many of those requests, from the oldest on, were written before the last resize.
    da1_requests_before_resize: usize,
    /// DA1 requests ever counted: numbers the open ones.
    da1_requests_sent: u64,
    asked_ahead: construction::AskedAhead,
    /// Suspending discarded the answers to open probes, so resuming asks again.
    ask_again_on_resume: bool,
    /// What the terminal said about itself, asked once at start-up.
    identity: sytui_terminal::TerminalIdentity,
    identity_asked: bool,
    /// When to ask the default colours again: tmux answers the first question before it has
    /// heard from the terminal around it.
    colors_again_ms: Option<u64>,
    /// The terminal prints APC commands as text, so no graphics question is written to it.
    prints_apc: bool,
    /// The environment names a terminal that does not, so no answer has to rule that out.
    named: bool,
    /// The background set around the grid, `None` while the terminal shows its own.
    margin_colour: Option<[u8; 3]>,
    background_origin: margin::BackgroundOrigin,
    /// The app has asked for the background itself and has no answer yet.
    app_asked_background: bool,
    /// What was last left for the watcher to write should the process die.
    noted_changes: Vec<u8>,
    /// Zellij or GNU screen is in between, where a background colours a pane and not the margin.
    inside_pane: bool,
    /// The user asked for the words of pictures of text in the cells under them.
    hides_words: bool,
    /// The app draws on the alternate screen, which it paints over whole.
    draws_own_screen: bool,
    /// GNU screen hands DCS queries to the terminal around it, whose answer is not screen's own.
    dcs_passes_through: bool,
    /// The user declared that pictures show behind tmux or in a Rex not known to draw them.
    kitty_opt_in: bool,
    /// Rex set its variables: the terminal is Rex, or was started from one.
    rex_variables: bool,
    /// The environment names a terminal that draws pictures, so frames ahead of its proof are
    /// laid out for them.
    expects_pictures: bool,
    kitty_probe: Option<KittyGraphicsProbe>,
    kitty_static_probe: Option<sytui_terminal::KittyStaticProbe>,
    /// Quiet static proofs already started over in this resize generation.
    static_probe_retries: u8,
    /// When the probe in flight was sent, and the slowest round trip a probe reply has shown.
    probe_started_ms: Option<u64>,
    probe_round_trip_ms: u64,
    /// The route last written to the log, so a change is recorded once.
    logged_route: Option<(&'static str, &'static str, &'static str)>,
    resize_generation: u64,
    split_footer: Option<split_footer::SplitFooter>,
    /// What the last write was, with a split footer, when the terminal took only part of it.
    cut_output: Option<sytui_terminal::CutOutput>,
    /// The terminal was given back and something else may be drawing on it.
    released: bool,
    graphics_reupload_generation: u64,
    /// The route the whole screen was last painted for; the host repaints when it is another one.
    painted_route: Option<GraphicsRoute>,
    /// The last graphics frame waits for pictures or left surfaces on cells for want of them.
    pictures_pending: bool,
    /// When the first commit was first held for the startup probes.
    first_frame_held_ms: std::cell::Cell<Option<u64>>,
    graphics_loss: loss::GraphicsLoss,
    picture_limit: picture_limit::PictureLimit,
    /// The window in which the first frame may leave its cell fallbacks blank.
    pending_frame: std::cell::Cell<PendingFrame>,
    /// A frame of the window did leave fallbacks blank, so the host owes a repaint.
    pending_hid_fallbacks: std::cell::Cell<bool>,
    /// The frame being composed clears the screen first, so nothing on it can stay.
    frame_clears: std::cell::Cell<bool>,
    /// The frame whose pictures are still on their way.
    waiting_frame: Option<commit::WaitingFrame>,
    /// The frame last composed left every picture out (see `picture_limit.rs`).
    frame_without_pictures: std::cell::Cell<Option<&'static str>>,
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
    /// Stands in for the size report of an injected terminal.
    #[cfg(test)]
    test_window_report: Option<carry::WindowReport>,
    /// Stands in for bytes waiting on the terminal of an injected route.
    #[cfg(test)]
    test_input_waiting: bool,
}

/// Failure while assembling or publishing one committed cell/graphics frame.
///
/// Preparation only touches a cloned bridge and has not reached the terminal;
/// output failures may have left a partial protocol frame that needs recovery. One that is written
/// is on the terminal as a whole, and what that answers to it cannot be followed.
#[derive(Debug)]
pub(super) enum CommittedFrameError {
    Preparation(BindingError),
    Output(BindingError),
    Written(WriteReceipt, BindingError),
}

impl CommittedFrameError {
    #[cfg(test)]
    fn is_output_fenced(&self) -> bool {
        matches!(self, Self::Output(error) if error.is_output_fenced())
    }
}

impl Drop for NativeTerminal {
    fn drop(&mut self) {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure"
        )]
        let _ = self.close();
    }
}
