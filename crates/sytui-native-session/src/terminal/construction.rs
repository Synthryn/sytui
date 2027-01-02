//! Construction of the native terminal: capability queries, device attributes and VT controls.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex, atomic::AtomicBool};

use sytui_terminal::{
    CapabilityEvidence, CompositionFeature, GeometryProbe, GeometryProbeKind, GraphicsEncoding,
    KittyFrameBridge, KittyFrameEnvelope, KittyGraphicsProbe, PhysicalTerminal, ProbeEventSink,
    ProbeGeneration, ProbeStart, ProbeSubmission, TerminalCapabilities, TerminalInputEvent,
    TerminalSession, TerminalSize, TransferRouteEvidence, is_device_attributes,
};

use super::io::{
    DirectPhysicalIo, InjectedTerminalIo, InjectedTerminalPlatform, OutputWatch,
    PhysicalSessionPlatform,
};
#[cfg(test)]
use super::io::{OutputDelayHook, RestorationHook};
use super::{
    NativeGraphicsRoute, NativeTerminal, NativeTerminalBackend, NativeTerminalRestorationOwner,
    PendingFrame, RuntimeKittyClock, SplitFooterSettings, TrustedGraphicsEvidence,
};
use crate::config::{PixelSettings, Renderer};
use crate::{BindingError, BindingResult, NativeHostRouteWitness, NativeTerminalObservation};

mod ahead;
mod identity;
mod probes;
mod route;

pub(super) use ahead::AskedAhead;

/// DA1 request appended to cursor and geometry queries.
const DEVICE_ATTRIBUTES_QUERY: &[u8] = b"\x1b[c";
/// Startup issues a handful of probes; a terminal that never answers DA1 cannot grow the queue.
const MAX_TRACKED_DA1_PROBES: usize = 16;

fn vt_controls_allowed(term: Option<&str>) -> bool {
    term.is_some_and(|term| {
        let term = term.trim();
        !term.is_empty() && !term.eq_ignore_ascii_case("dumb")
    })
}

impl NativeTerminal {
    pub(crate) fn validate_configuration(
        columns: u16,
        rows: u16,
        maximum_output: usize,
    ) -> BindingResult<()> {
        if columns == 0 || rows == 0 {
            return Err(BindingError::invalid_input("native terminal dimensions must be non-zero"));
        }
        if maximum_output == 0 {
            return Err(BindingError::invalid_input(
                "native terminal output limit must be non-zero",
            ));
        }
        Ok(())
    }

    /// Construct the native terminal route. Process stdio is preferred when it
    /// is a proven interactive terminal and is held by one exclusive owner;
    /// pipes and test consumers use the explicitly mode-free injected route.
    pub(crate) fn new(
        columns: u16,
        rows: u16,
        maximum_output: usize,
        renderer: Renderer,
        split_footer: Option<SplitFooterSettings>,
        pixels: PixelSettings,
        cancel: &Arc<AtomicBool>,
    ) -> BindingResult<Self> {
        Self::validate_configuration(columns, rows, maximum_output)?;
        let graphics_route = NativeGraphicsRoute::from_process_environment(renderer);
        match PhysicalTerminal::open() {
            Ok(physical) => {
                let tmux_declared = graphics_route == NativeGraphicsRoute::TmuxKitty;
                let tmux_refusal = tmux_declared
                    .then(crate::config::tmux_graphics)
                    .flatten()
                    .and_then(Result::err);
                let graphics_route =
                    tmux_refusal.map_or(graphics_route, |_| NativeGraphicsRoute::Multiplexer);
                let mut terminal = Self::from_physical(
                    &physical,
                    maximum_output,
                    graphics_route,
                    split_footer,
                    Arc::clone(cancel),
                )?;
                terminal.note_route_outside_tmux(NativeGraphicsRoute::outside_tmux(renderer));
                terminal.pixels = pixels;
                terminal.kitty_opt_in =
                    renderer == Renderer::Kitty || crate::config::graphics_kitty_opt_in();
                terminal.expects_pictures =
                    terminal.kitty_opt_in || crate::config::names_picture_terminal();
                terminal.graphics = std::mem::take(&mut terminal.graphics)
                    .with_image_color_space(super::process_image_color_space())
                    // Behind tmux images already show through virtual placements.
                    .with_virtual_placements_on_upload(
                        terminal.behind_tmux
                            || crate::config::term().as_deref() == Some("xterm-kitty"),
                    );
                if tmux_declared {
                    terminal.declare_tmux_graphics();
                    terminal.watch_tmux_losses(crate::config::tmux_discards());
                }
                if let Some(reason) = tmux_refusal {
                    terminal.note_graphics_lost(reason);
                }
                Ok(terminal)
            }
            Err(sytui_terminal::TerminalAdapterError::NotTerminal) => {
                Self::new_injected(columns, rows, maximum_output)
            }
            Err(error) => Err(BindingError::internal(format!(
                "native physical terminal could not be opened: {error}"
            ))),
        }
    }

    /// Construct a mode-free native terminal for a host that owns process
    /// stdio and terminal modes separately.
    pub(crate) fn new_headless(
        columns: u16,
        rows: u16,
        maximum_output: usize,
    ) -> BindingResult<Self> {
        Self::validate_configuration(columns, rows, maximum_output)?;
        Self::new_injected(columns, rows, maximum_output)
    }

    /// Lay every frame out for pictures, though none is drawn.
    pub(crate) const fn preview_picture_layout(&mut self) {
        self.previews_pictures = true;
    }

    pub(crate) fn from_physical(
        physical: &PhysicalTerminal,
        maximum_output: usize,
        graphics_route: NativeGraphicsRoute,
        split_footer: Option<SplitFooterSettings>,
        cancel: Arc<AtomicBool>,
    ) -> BindingResult<Self> {
        let runtime_kitty_clock = RuntimeKittyClock::new();
        let (_, platform) = physical.split();
        let vt_controls_allowed = vt_controls_allowed(crate::config::term().as_deref());
        let session_platform = PhysicalSessionPlatform::new(platform.clone(), vt_controls_allowed);
        let restoration_owner =
            NativeTerminalRestorationOwner::physical(platform, session_platform.clone());
        let io = DirectPhysicalIo::new().map_err(|error| {
            BindingError::internal(format!(
                "native physical terminal output could not open: {error}"
            ))
        })?;
        let mut session =
            open_session(io, session_platform, split_footer.map(|footer| footer.rows), &cancel)?;
        // The terminal cursor shows only where a frame places a caret. Left visible, it rests
        // wherever the last write ended and follows every repaint.
        if vt_controls_allowed {
            session.hide_owned_cursor().map_err(|error| {
                BindingError::internal(format!(
                    "native physical terminal could not hide its cursor: {error}"
                ))
            })?;
            // No mode query: a terminal without focus reports ignores this and stays "focused".
            session.acquire_focus_reporting().map_err(|error| {
                BindingError::invalid_state(format!("native focus reporting failed: {error}"))
            })?;
            // Pasted text arrives delimited whether or not the mouse is ever tracked.
            session.acquire_input_lease().map_err(|error| {
                BindingError::invalid_state(format!("native input setup failed: {error}"))
            })?;
        }
        // PhysicalTerminal owns the process-monotonic epoch. Share it with
        // the probe coordinator before any reply can be trusted.
        let generation =
            ProbeGeneration::new(physical.ownership_epoch(), graphics_route.generation_name())
                .map_err(|cause| {
                    BindingError::invalid_state("native physical probe generation invalid")
                        .with_source(&cause)
                })?;
        session.reconnect_probes(generation, runtime_kitty_clock.now_ms()).map_err(|error| {
            BindingError::invalid_state(format!("native physical probe generation failed: {error}"))
        })?;
        let mut terminal = Self::assemble(
            NativeTerminalBackend::Physical { session, maximum_output },
            graphics_route,
            vt_controls_allowed,
            restoration_owner,
            runtime_kitty_clock,
            cancel,
        );
        terminal.paces_motion = super::is_high_latency_route(crate::config::is_present);
        let (program, term) = (crate::config::terminal_program(), crate::config::term());
        terminal.prints_apc = identity::prints_apc(program.as_deref(), term.as_deref());
        terminal.named = identity::names_a_terminal(program.as_deref(), term.as_deref());
        terminal.behind_tmux = super::process_behind_tmux();
        terminal.dcs_passes_through = crate::config::is_present("STY");
        terminal.rex_variables =
            ["REX_BLOCK", "REX_SESSION", "REX_SERVER"].into_iter().any(crate::config::is_present);
        terminal.draws_own_screen = split_footer.is_none();
        terminal.hides_words = crate::config::hidden_text_opt_in();
        terminal.inside_pane = terminal.dcs_passes_through || crate::config::is_present("ZELLIJ");
        terminal.note_input_before_questions();
        if let Err(error) = terminal.start_real_graphics_probes() {
            terminal.disable_graphics_probes_after(&error);
        }
        terminal.install_declared_graphics();
        if let Some(settings) = split_footer {
            terminal.enable_split_footer(settings);
        }
        Ok(terminal)
    }

    pub(crate) fn new_injected(
        columns: u16,
        rows: u16,
        maximum_output: usize,
    ) -> BindingResult<Self> {
        let io = InjectedTerminalIo::new(maximum_output);
        let platform = InjectedTerminalPlatform::new(columns, rows);
        let restoration_owner = NativeTerminalRestorationOwner::injected(platform.clone());
        let session =
            TerminalSession::open_headless(io.clone(), platform.clone()).map_err(|error| {
                BindingError::internal(format!("injected native terminal failed to open: {error}"))
            })?;
        Ok(Self::assemble(
            NativeTerminalBackend::Injected { session, io, platform },
            NativeGraphicsRoute::Unknown,
            false,
            restoration_owner,
            RuntimeKittyClock::new(),
            Arc::default(),
        ))
    }

    fn assemble(
        backend: NativeTerminalBackend,
        graphics_route: NativeGraphicsRoute,
        vt_controls_allowed: bool,
        restoration_owner: Arc<NativeTerminalRestorationOwner>,
        runtime_kitty_clock: RuntimeKittyClock,
        cancel: Arc<AtomicBool>,
    ) -> Self {
        Self {
            backend,
            graphics_route,
            behind_tmux: false,
            pixels: PixelSettings::default(),
            previews_pictures: false,
            vt_controls_allowed,
            host_route_witness: None,
            restoration_owner,
            graphics: KittyFrameBridge::new(),
            lowered_graphics: Mutex::new(None),
            picture_facts: Mutex::default(),
            prepared_uploads: None,
            trusted_graphics: None,
            positioned_output_committed: None,
            graphics_cleanup: None,
            kitty_enoent_retried: false,
            status_queries: super::status_queries::StatusQueries::default(),
            paces_motion: false,
            cancel,
            runtime_kitty_frames: VecDeque::new(),
            last_kitty_answer_ms: 0,
            runtime_kitty_clock,
            write_until_ms: None,
            reply_grace_until_ms: 0,
            observed_at_ms: None,
            declared_tmux: super::tmux::DeclaredTmux::default(),
            tmux_losses: super::tmux_losses::TmuxLosses::default(),
            input_before_questions: 0,
            questions_from_ms: 0,
            probe_time_floor_ms: 0,
            graphics_uploads_in_flight: 0,
            geometry_probe: None,
            cursor_probe: None,
            cursor_proof: None,
            sync_probe: None,
            sync_late: None,
            sync_answer: None,
            probe_due_ms: None,
            unanswered_da1_probes: VecDeque::new(),
            da1_requests_before_resize: 0,
            da1_requests_sent: 0,
            asked_ahead: AskedAhead::default(),
            ask_again_on_resume: false,
            identity: sytui_terminal::TerminalIdentity::default(),
            identity_asked: false,
            colors_again_ms: None,
            prints_apc: false,
            named: false,
            margin_colour: None,
            background_origin: super::margin::BackgroundOrigin::default(),
            app_asked_background: false,
            noted_changes: Vec::new(),
            draws_own_screen: false,
            hides_words: false,
            inside_pane: false,
            dcs_passes_through: false,
            kitty_opt_in: false,
            rex_variables: false,
            expects_pictures: false,
            kitty_probe: None,
            kitty_static_probe: None,
            static_probe_retries: 0,
            probe_started_ms: None,
            probe_round_trip_ms: 0,
            logged_route: None,
            resize_generation: 0,
            split_footer: None,
            cut_output: None,
            released: false,
            graphics_reupload_generation: 0,
            painted_route: None,
            pictures_pending: false,
            first_frame_held_ms: std::cell::Cell::new(None),
            graphics_loss: super::loss::GraphicsLoss::default(),
            picture_limit: super::picture_limit::PictureLimit::default(),
            pending_frame: std::cell::Cell::new(PendingFrame::Unclaimed),
            pending_hid_fallbacks: std::cell::Cell::new(false),
            frame_clears: std::cell::Cell::new(false),
            waiting_frame: None,
            pace: super::commit::Pace::default(),
            frame_without_pictures: std::cell::Cell::new(None),
            graphics_evidence_closed: false,
            #[cfg(test)]
            test_graphics: false,
            #[cfg(test)]
            cleanup_preparation_failure_hook: None,
            #[cfg(test)]
            fail_mouse_mode_release_once: false,
            #[cfg(test)]
            test_probe_session: false,
            #[cfg(test)]
            test_window_report: None,
            #[cfg(test)]
            test_input_waiting: false,
        }
    }

    /// An injected terminal that runs the startup probe chain on a direct route.
    #[cfg(test)]
    pub(crate) fn new_probing_for_test() -> Self {
        Self::new_probing_on_route_for_test(NativeGraphicsRoute::Direct)
    }

    #[cfg(test)]
    pub(crate) fn new_probing_on_route_for_test(route: NativeGraphicsRoute) -> Self {
        let mut terminal = Self::new_injected(80, 24, 4 * 1024 * 1024).expect("injected terminal");
        terminal.test_probe_session = true;
        terminal.vt_controls_allowed = true;
        terminal.graphics_route = route;
        terminal.start_real_graphics_probes().expect("startup probes");
        // As if the identity question's device-attributes reply had already arrived.
        terminal.unanswered_da1_probes.pop_front();
        terminal
    }

    #[cfg(test)]
    pub(crate) fn hide_words_for_test(&mut self, asked: bool, behind_tmux: bool) {
        (self.hides_words, self.behind_tmux) = (asked, behind_tmux);
    }

    /// A terminal whose whole screen the app draws, after it sent `answers`.
    #[cfg(test)]
    pub(crate) fn owning_screen_for_test(answers: &[u8]) -> Self {
        let mut terminal = Self::new_probing_for_test();
        terminal.draws_own_screen = true;
        terminal.receive_for_test(answers);
        terminal
    }

    #[cfg(test)]
    pub(crate) fn receive_for_test(&mut self, bytes: &[u8]) {
        let generation = self.probe_generation();
        for mut record in sytui_terminal::InputParser::new().feed(bytes, 1).events {
            record.session_generation = generation.session();
            generation.route().clone_into(&mut record.route_generation);
            self.observe_probe_record(&record).expect("reply");
        }
    }

    pub(crate) fn restoration_owner(&self) -> Arc<NativeTerminalRestorationOwner> {
        Arc::clone(&self.restoration_owner)
    }

    #[cfg(test)]
    pub(crate) fn set_restoration_hook(&self, hook: Arc<RestorationHook>) {
        self.restoration_owner.set_hook(hook);
    }

    /// The host has the session, so from now on writes may wait for the terminal.
    pub(crate) fn finish_opening(&self, watch: OutputWatch) {
        if let NativeTerminalBackend::Physical { session, .. } = &self.backend {
            session.io().finish_opening(watch);
        }
    }

    #[cfg(test)]
    pub(crate) fn set_output_delay_hook(&self, hook: Arc<OutputDelayHook>) {
        match &self.backend {
            NativeTerminalBackend::Physical { session, .. } => {
                session.io().set_output_delay_hook(hook);
            }
            NativeTerminalBackend::Injected { io, .. } => {
                io.set_output_delay_hook(hook);
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn set_cleanup_preparation_failure_hook(&mut self, hook: Arc<AtomicBool>) {
        self.cleanup_preparation_failure_hook = Some(hook);
    }

    /// Whether the terminal holds the keyboard flags that make Escape a sequence of its own.
    pub(crate) fn keys_disambiguated(&self) -> bool {
        match &self.backend {
            NativeTerminalBackend::Physical { session, .. } => session.keys_disambiguated(),
            NativeTerminalBackend::Injected { session, .. } => session.keys_disambiguated(),
        }
    }

    pub(crate) fn capabilities(&self) -> TerminalCapabilities {
        match &self.backend {
            NativeTerminalBackend::Physical { session, .. } => session.capabilities(),
            NativeTerminalBackend::Injected { session, .. } => session.capabilities(),
        }
    }

    pub(crate) fn observation(&self) -> NativeTerminalObservation {
        let size = self.session_size();
        let generation = self.probe_generation();
        let (color_depth, input_is_terminal, output_is_terminal, route) = match &self.backend {
            NativeTerminalBackend::Physical { .. } => (
                Some(match self.capabilities().color_depth {
                    sytui_terminal::TerminalColorDepth::Monochrome => "monochrome",
                    sytui_terminal::TerminalColorDepth::Ansi16 => "ansi16",
                    sytui_terminal::TerminalColorDepth::Ansi256 => "ansi256",
                    sytui_terminal::TerminalColorDepth::TrueColor => "truecolor",
                }),
                true,
                true,
                if cfg!(windows) { "windows" } else { "posix" },
            ),
            NativeTerminalBackend::Injected { .. } => (None, false, false, "headless"),
        };
        NativeTerminalObservation {
            route: String::from(route),
            columns: u32::from(size.columns),
            rows: u32::from(size.rows),
            color_depth: color_depth.map(String::from),
            input_is_terminal,
            output_is_terminal,
            headless: self.is_headless(),
            terminal_version: self.identity.version().map(String::from),
            keyboard_protocol: self.identity.keyboard_flags().is_some(),
            device_attributes: self.identity.device_attributes().map(String::from),
            secondary_attributes: self.identity.secondary_attributes().map(String::from),
            graphics_attributes: self.identity.graphics_attributes().map(String::from),
            color_scheme: self
                .identity
                .dark_background()
                .map(|dark| String::from(if dark { "dark" } else { "light" })),
            host_route: self.host_route_witness.as_ref().map(|witness| witness.route.clone()),
            host_route_generation: self
                .host_route_witness
                .as_ref()
                .map(|witness| witness.route_generation.clone()),
            host_route_epoch: self.host_route_witness.as_ref().map(|witness| witness.epoch.clone()),
            native_session_generation: generation.session().to_string(),
            native_route_generation: generation.route().to_owned(),
            resize_generation: self.resize_generation.to_string(),
            graphics_reupload_generation: self.graphics_reupload_generation.to_string(),
            graphics_loss_reason: self.graphics_loss_field(),
            graphics_proof: self.graphics_proof().to_owned(),
            render_backend: String::from(self.graphics_route().backend()),
            painted_backend: self.painted_route.map(|route| String::from(route.backend())),
            painted_reupload_generation: self
                .painted_route
                .map(|route| route.reuploads.to_string()),
            pictures_pending: self.pictures_pending,
        }
    }

    pub(crate) fn matches_host_route(&self, route: &str, route_generation: &str) -> bool {
        self.host_route_witness.as_ref().is_some_and(|witness| {
            witness.route == route && witness.route_generation == route_generation
        })
    }

    pub(crate) fn probe_generation(&self) -> sytui_terminal::ProbeGeneration {
        match &self.backend {
            NativeTerminalBackend::Physical { session, .. } => session.probe_generation().clone(),
            NativeTerminalBackend::Injected { session, .. } => session.probe_generation().clone(),
        }
    }

    pub(crate) fn physical_probe_generation(&self) -> Option<sytui_terminal::ProbeGeneration> {
        match &self.backend {
            NativeTerminalBackend::Physical { session, .. } => {
                Some(session.probe_generation().clone())
            }
            NativeTerminalBackend::Injected { .. } => None,
        }
    }

    pub(crate) fn session_size(&self) -> TerminalSize {
        match &self.backend {
            NativeTerminalBackend::Physical { session, .. } => session.size(),
            NativeTerminalBackend::Injected { session, .. } => session.size(),
        }
    }
}

#[cfg(test)]
mod vt_tests;

/// Opens the terminal session with its write deadlines and cancellation.
fn open_session(
    io: DirectPhysicalIo,
    session_platform: PhysicalSessionPlatform,
    split_footer_rows: Option<u16>,
    cancel: &Arc<AtomicBool>,
) -> BindingResult<TerminalSession<DirectPhysicalIo, PhysicalSessionPlatform>> {
    let opened = match split_footer_rows {
        Some(rows) => TerminalSession::open_with_screen_mode_and_footer_height(
            io,
            session_platform,
            sytui_terminal::TerminalScreenMode::SplitFooter,
            rows,
        ),
        None => TerminalSession::open(io, session_platform),
    };
    let mut session = opened.map_err(|error| {
        BindingError::internal(format!("native physical terminal failed to open: {error}"))
    })?;
    // A slow or stopped terminal delays setup writes like frames.
    session.set_control_retry_deadline_ms(crate::config::frame_write_deadline_ms());
    session.set_control_cancel(Arc::clone(cancel));
    // A normal exit restores a slow terminal however long it takes to drain; a terminal that
    // stopped draining is reported by the write that found it so, and restores briefly.
    session.set_cleanup_retry_deadline_ms(crate::config::write_retry_deadline_ms());
    Ok(session)
}
