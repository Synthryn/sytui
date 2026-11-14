use std::collections::VecDeque;
use std::sync::{Arc, Mutex, atomic::AtomicBool};

use sytui_terminal::{
    CapabilityEvidence, CompositionFeature, GeometryProbe, GeometryProbeKind, GraphicsEncoding,
    KittyFrameBridge, KittyFrameEnvelope, KittyGraphicsProbe, PhysicalTerminal, ProbeEventSink,
    ProbeGeneration, ProbeStart, ProbeSubmission, TerminalCapabilities, TerminalInputEvent,
    TerminalSession, TerminalSize, TransferRouteEvidence, is_device_attributes,
};

use super::io::{
    DirectPhysicalIo, InjectedTerminalIo, InjectedTerminalPlatform, PhysicalSessionPlatform,
};
#[cfg(test)]
use super::io::{OutputDelayHook, RestorationHook};
use super::{
    NativeGraphicsRoute, NativeTerminal, NativeTerminalBackend, NativeTerminalRestorationOwner,
    RuntimeKittyClock, TrustedGraphicsEvidence,
};
use crate::{BindingError, BindingResult, NativeHostRouteWitness, NativeTerminalObservation};

/// DA1 request appended to cursor and geometry queries.
const DEVICE_ATTRIBUTES_QUERY: &[u8] = b"\x1b[c";
/// Startup issues a handful of probes; a terminal that never answers DA1 cannot grow the queue.
const MAX_TRACKED_DA1_PROBES: usize = 16;

#[expect(
    clippy::disallowed_methods,
    reason = "The physical terminal owner snapshots the explicit TERM=dumb control prohibition."
)]
fn process_vt_controls_allowed() -> bool {
    let term = std::env::var("TERM").ok();
    vt_controls_allowed(term.as_deref())
}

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
    pub(crate) fn new(columns: u16, rows: u16, maximum_output: usize) -> BindingResult<Self> {
        Self::validate_configuration(columns, rows, maximum_output)?;
        let graphics_route = NativeGraphicsRoute::from_process_environment();
        match PhysicalTerminal::open() {
            Ok(physical) => {
                let mut terminal = Self::from_physical(&physical, maximum_output, graphics_route)?;
                terminal.behind_tmux = super::process_behind_tmux();
                terminal.graphics = std::mem::take(&mut terminal.graphics)
                    .with_image_color_space(super::process_image_color_space());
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

    pub(crate) fn from_physical(
        physical: &PhysicalTerminal,
        maximum_output: usize,
        graphics_route: NativeGraphicsRoute,
    ) -> BindingResult<Self> {
        let runtime_kitty_clock = RuntimeKittyClock::new();
        let (_, platform) = physical.split();
        let vt_controls_allowed = process_vt_controls_allowed();
        let session_platform = PhysicalSessionPlatform::new(platform.clone(), vt_controls_allowed);
        let restoration_owner =
            NativeTerminalRestorationOwner::physical(platform, session_platform.clone());
        let io = DirectPhysicalIo::new().map_err(|error| {
            BindingError::internal(format!(
                "native physical terminal output could not open: {error}"
            ))
        })?;
        let mut session = TerminalSession::open(io, session_platform).map_err(|error| {
            BindingError::internal(format!("native physical terminal failed to open: {error}"))
        })?;
        // The terminal cursor shows only where a frame places a caret. Left visible, it rests
        // wherever the last write ended and follows every repaint.
        if vt_controls_allowed {
            session.hide_owned_cursor().map_err(|error| {
                BindingError::internal(format!(
                    "native physical terminal could not hide its cursor: {error}"
                ))
            })?;
        }
        // PhysicalTerminal owns the process-monotonic epoch. Share it with
        // the probe coordinator before any reply can be trusted.
        let generation =
            ProbeGeneration::new(physical.ownership_epoch(), graphics_route.generation_name())
                .map_err(|_| {
                    BindingError::invalid_state("native physical probe generation invalid")
                })?;
        session.reconnect_probes(generation, runtime_kitty_clock.now_ms()).map_err(|error| {
            BindingError::invalid_state(format!("native physical probe generation failed: {error}"))
        })?;
        let mut terminal = Self {
            backend: NativeTerminalBackend::Physical { session, maximum_output },
            graphics_route,
            behind_tmux: false,
            vt_controls_allowed,
            host_route_witness: None,
            restoration_owner,
            graphics: KittyFrameBridge::new(),
            lowered_graphics: Mutex::new(None),
            prepared_uploads: None,
            trusted_graphics: None,
            positioned_output_committed: None,
            graphics_cleanup: None,
            kitty_enoent_retried: false,
            runtime_kitty_frames: VecDeque::new(),
            runtime_kitty_clock,
            graphics_uploads_in_flight: 0,
            geometry_probe: None,
            cursor_probe: None,
            cursor_proof: None,
            sync_probe: None,
            sync_proof: None,
            probe_due_ms: None,
            unanswered_da1_probes: VecDeque::new(),
            kitty_probe: None,
            kitty_static_probe: None,
            logged_route: None,
            resize_generation: 0,
            graphics_reupload_generation: 0,
            graphics_evidence_closed: false,
            #[cfg(test)]
            test_graphics: false,
            #[cfg(test)]
            cleanup_preparation_failure_hook: None,
            #[cfg(test)]
            fail_mouse_mode_release_once: false,
            #[cfg(test)]
            test_probe_session: false,
        };
        if terminal.start_real_graphics_probes().is_err() {
            terminal.disable_graphics_probes();
        }
        terminal.install_declared_graphics();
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
        Ok(Self {
            backend: NativeTerminalBackend::Injected { session, io, platform },
            graphics_route: NativeGraphicsRoute::Unknown,
            behind_tmux: false,
            vt_controls_allowed: false,
            host_route_witness: None,
            restoration_owner,
            graphics: KittyFrameBridge::new(),
            lowered_graphics: Mutex::new(None),
            prepared_uploads: None,
            trusted_graphics: None,
            positioned_output_committed: None,
            graphics_cleanup: None,
            kitty_enoent_retried: false,
            runtime_kitty_frames: VecDeque::new(),
            runtime_kitty_clock: RuntimeKittyClock::new(),
            graphics_uploads_in_flight: 0,
            geometry_probe: None,
            cursor_probe: None,
            cursor_proof: None,
            sync_probe: None,
            sync_proof: None,
            probe_due_ms: None,
            unanswered_da1_probes: VecDeque::new(),
            kitty_probe: None,
            kitty_static_probe: None,
            logged_route: None,
            resize_generation: 0,
            graphics_reupload_generation: 0,
            graphics_evidence_closed: false,
            #[cfg(test)]
            test_graphics: false,
            #[cfg(test)]
            cleanup_preparation_failure_hook: None,
            #[cfg(test)]
            fail_mouse_mode_release_once: false,
            #[cfg(test)]
            test_probe_session: false,
        })
    }

    /// An injected terminal that runs the startup probe chain on a direct route.
    #[cfg(test)]
    pub(crate) fn new_probing_for_test() -> Self {
        let mut terminal = Self::new_injected(80, 24, 4 * 1024 * 1024).expect("injected terminal");
        terminal.test_probe_session = true;
        terminal.vt_controls_allowed = true;
        terminal.graphics_route = NativeGraphicsRoute::Direct;
        terminal.start_real_graphics_probes().expect("startup probes");
        terminal
    }

    /// Whether this route can run the startup probe chain: the physical terminal,
    /// or an injected one a test opted in.
    pub(super) fn runs_probe_chain(&self) -> bool {
        #[cfg(test)]
        if self.test_probe_session {
            return true;
        }
        matches!(self.backend, NativeTerminalBackend::Physical { .. })
    }

    pub(crate) fn start_real_graphics_probes(&mut self) -> BindingResult<()> {
        if !self.runs_probe_chain() {
            return Ok(());
        }
        if !self.vt_controls_allowed || !self.graphics_route.allows_graphics_probe() {
            return Ok(());
        }
        let generation = self.probe_generation();
        let geometry = GeometryProbe::with_generation(self.session_size(), generation.clone())
            .map_err(|error| {
                BindingError::invalid_state(format!("native geometry probe setup failed: {error}"))
            })?;
        let route = self.graphics_route.evidence(generation.session());
        self.geometry_probe = Some(geometry);
        self.kitty_probe = Some(Self::new_kitty_probe(route, GraphicsEncoding::RawRgb)?);
        self.arm_cursor_probe(&generation);
        self.arm_sync_probe(&generation);
        self.release_static_probe();
        self.start_next_graphics_probe()
    }

    /// Replace host route identity and restart probes under a native-only generation.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native terminal cannot reconnect probes.
    pub(crate) fn bind_host_route_witness(
        &mut self,
        witness: Option<NativeHostRouteWitness>,
        generation: &ProbeGeneration,
    ) -> BindingResult<()> {
        if self.host_route_witness == witness && self.probe_generation() == *generation {
            return Ok(());
        }
        self.host_route_witness = witness;
        self.trusted_graphics = None;
        self.positioned_output_committed = None;
        self.geometry_probe = None;
        self.kitty_probe = None;
        self.clear_cursor_probe();
        self.release_static_probe();
        self.runtime_kitty_frames.clear();
        if self.graphics_evidence_closed {
            return Ok(());
        }

        let at_ms = self.runtime_kitty_clock.now_ms();
        let reconnect = match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => {
                session.reconnect_probes(generation.clone(), at_ms)
            }
            NativeTerminalBackend::Injected { session, .. } => {
                session.reconnect_probes(generation.clone(), at_ms)
            }
        };
        reconnect.map_err(|error| {
            BindingError::invalid_state(format!("native graphics route binding failed: {error}"))
        })?;

        #[cfg(test)]
        if self.is_headless() && self.test_graphics {
            return self.refresh_trusted_graphics_for_worker();
        }
        if self.is_headless()
            || !self.vt_controls_allowed
            || !self.graphics_route.allows_graphics_probe()
        {
            self.geometry_probe = None;
            self.kitty_probe = None;
            self.release_static_probe();
            self.install_declared_graphics();
            return Ok(());
        }

        let Ok(geometry) = GeometryProbe::with_generation(self.session_size(), generation.clone())
        else {
            self.disable_graphics_probes();
            return Ok(());
        };
        let route = self.graphics_route.evidence(generation.session());
        let Ok(kitty) = Self::new_kitty_probe(route, GraphicsEncoding::RawRgb) else {
            self.disable_graphics_probes();
            return Ok(());
        };
        self.geometry_probe = Some(geometry);
        self.kitty_probe = Some(kitty);
        self.arm_cursor_probe(generation);
        self.arm_sync_probe(generation);
        self.release_static_probe();
        if self.start_next_graphics_probe().is_err() {
            self.disable_graphics_probes();
        }
        Ok(())
    }

    pub(crate) fn new_kitty_probe(
        route: TransferRouteEvidence,
        encoding: GraphicsEncoding,
    ) -> BindingResult<KittyGraphicsProbe> {
        KittyGraphicsProbe::with_process_unique_id_and_encoding(route, encoding).map_err(|error| {
            BindingError::invalid_state(format!("native Kitty probe setup failed: {error}"))
        })
    }

    pub(crate) fn start_next_graphics_probe(&mut self) -> BindingResult<()> {
        let at_ms = self.runtime_kitty_clock.now_ms();
        // Cursor addressing is proved first and alone: the coordinator admits
        // one probe at a time, and the proof needs no graphics support.
        if self.start_cursor_probe(at_ms)? {
            return Ok(());
        }
        if self.start_sync_probe(at_ms)? {
            return Ok(());
        }
        // A deadline poll can run while a geometry query awaits its reply; that
        // reply, not the poll, admits the next query.
        if self.geometry_probe.as_ref().is_some_and(|probe| {
            probe.is_active(GeometryProbeKind::CellDimensions)
                || probe.is_active(GeometryProbeKind::WindowPixels)
        }) {
            return Ok(());
        }
        if let Some(submission) = self
            .geometry_probe
            .as_ref()
            .filter(|probe| probe.token(GeometryProbeKind::CellDimensions).is_none())
            .and_then(|probe| probe.submissions().ok())
            .and_then(|submissions| submissions.into_iter().next())
        {
            let start = self.start_probe_submission(submission, at_ms)?;
            if let Some(probe) = self.geometry_probe.as_mut() {
                probe.probe_started(&start);
            }
            return self.write_probe_query_with_da1(&start);
        }
        let geometry_pending = self.geometry_probe.as_ref().is_some_and(|probe| {
            probe.is_active(GeometryProbeKind::CellDimensions)
                || probe.is_active(GeometryProbeKind::WindowPixels)
                || probe.has_pending_queries()
        });
        if geometry_pending {
            return Ok(());
        }
        let current_generation = self.probe_generation();
        let generation = ProbeGeneration::new(
            current_generation.session(),
            current_generation.route().to_owned(),
        )
        .map_err(|_| BindingError::invalid_state("native graphics probe generation is invalid"))?;
        let switch_to_rgba = self.kitty_probe.as_ref().is_some_and(|probe| {
            probe.encoding() == GraphicsEncoding::RawRgb
                && !matches!(probe.status(), sytui_terminal::KittyProbeStatus::Pending)
        });
        if switch_to_rgba {
            let route =
                self.kitty_probe.as_ref().map(KittyGraphicsProbe::route).ok_or_else(|| {
                    BindingError::internal("native Kitty RGB probe disappeared before RGBA probe")
                })?;
            self.kitty_probe = Some(Self::new_kitty_probe(route, GraphicsEncoding::RawRgba)?);
        }
        let Some(probe) = self.kitty_probe.as_mut() else { return Ok(()) };
        if probe.token().is_some() {
            return Ok(());
        }
        if !matches!(probe.status(), sytui_terminal::KittyProbeStatus::Pending) {
            return self.start_next_static_probe(generation, at_ms);
        }
        let request = probe.start(generation).map_err(|error| {
            BindingError::invalid_state(format!("native Kitty probe setup failed: {error}"))
        })?;
        let start =
            self.start_probe_submission(ProbeSubmission::new(request.spec, request.query), at_ms)?;
        if let Some(probe) = self.kitty_probe.as_mut() {
            probe.probe_started(&start);
        }
        self.write_probe_query(&start)
    }

    /// After the RGBA query succeeds, prove the static operations that retained
    /// pixel placements use, one correlated stage at a time.
    fn start_next_static_probe(
        &mut self,
        generation: ProbeGeneration,
        at_ms: u64,
    ) -> BindingResult<()> {
        let rgba_supported = self.kitty_probe.as_ref().is_some_and(|probe| {
            probe.encoding() == GraphicsEncoding::RawRgba && probe.status().is_supported()
        });
        if !rgba_supported {
            return Ok(());
        }
        if self.kitty_static_probe.as_ref().is_some_and(|probe| *probe.generation() != generation) {
            self.release_static_probe();
        }
        if self.kitty_static_probe.is_none() {
            let mut probe = sytui_terminal::KittyStaticProbe::new(generation).map_err(|error| {
                BindingError::invalid_state(format!(
                    "native Kitty static probe setup failed: {error}"
                ))
            })?;
            // A temporary file only works when the terminal shares this host's filesystem.
            if self.graphics_route.transfer_route() == sytui_terminal::TransferRoute::Local {
                probe = probe.with_temp_file();
            }
            self.kitty_static_probe = Some(probe);
        }
        let Some(probe) = self.kitty_static_probe.as_mut() else { return Ok(()) };
        if probe.is_finished() {
            if let Some(bytes) = probe.cleanup_bytes() {
                probe.cleanup_written();
                return self.write_probe_bytes(bytes);
            }
            return Ok(());
        }
        let Some(request) = probe.next_request().map_err(|error| {
            BindingError::invalid_state(format!("native Kitty static probe failed: {error}"))
        })?
        else {
            return Ok(());
        };
        // A refused admission (for example an exhausted startup budget) only
        // forgoes the pixel route; query and geometry evidence stay intact.
        let start = match self
            .start_probe_submission(ProbeSubmission::new(request.spec, request.query), at_ms)
        {
            Ok(start) => start,
            Err(error) => {
                // The refusal text names probe limits only, never application content.
                tracing::debug!(event = "sytui.terminal.probe-refused", reason = error.message());
                return self.abandon_static_probe();
            }
        };
        if let Some(probe) = self.kitty_static_probe.as_mut() {
            probe.bind(&start).map_err(|error| {
                BindingError::invalid_state(format!("native Kitty static probe failed: {error}"))
            })?;
        }
        self.write_probe_query(&start)
    }

    /// Stop the static proof early, deleting its image first when one may remain.
    fn abandon_static_probe(&mut self) -> BindingResult<()> {
        if let Some(probe) = self.kitty_static_probe.as_mut() {
            probe.abandon();
            if let Some(bytes) = probe.cleanup_bytes() {
                probe.cleanup_written();
                return self.write_probe_bytes(bytes);
            }
        }
        Ok(())
    }

    /// Drop the static proof, deleting its image first when one may remain.
    pub(crate) fn release_static_probe(&mut self) {
        let Some(probe) = self.kitty_static_probe.take() else { return };
        if let Some(bytes) = probe.cleanup_bytes() {
            // Best effort: the route may already be gone, and Kitty never replies to q=2.
            let _ = self.write_probe_bytes(bytes);
        }
    }

    fn write_probe_bytes(&mut self, bytes: Vec<u8>) -> BindingResult<()> {
        if !matches!(self.backend, NativeTerminalBackend::Physical { .. }) {
            return Ok(());
        }
        let envelope = KittyFrameEnvelope::new(bytes);
        let maximum_writes = envelope.len().max(1);
        self.write_frame_envelope(&envelope, None, maximum_writes, &AtomicBool::new(false))
            .map(|_| ())
    }

    pub(crate) fn start_probe_submission(
        &mut self,
        submission: ProbeSubmission,
        at_ms: u64,
    ) -> BindingResult<ProbeStart> {
        let deadline_ms = submission.spec.request.deadline_ms;
        let result = match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => {
                session.start_async_probe(submission.spec, &submission.query, at_ms)
            }
            #[cfg(test)]
            NativeTerminalBackend::Injected { session, .. } if self.test_probe_session => {
                session.start_async_probe(submission.spec, &submission.query, at_ms)
            }
            NativeTerminalBackend::Injected { .. } => {
                return Err(BindingError::invalid_state(
                    "native graphics probes require the physical terminal route",
                ));
            }
        };
        let start = result.map_err(|error| {
            BindingError::invalid_state(format!("native graphics probe admission failed: {error}"))
        })?;
        // One probe is in flight at a time; its deadline wakes an otherwise silent worker.
        // The coordinator expires a probe strictly after its deadline, so wake on the next tick.
        self.probe_due_ms = Some(at_ms.saturating_add(deadline_ms).saturating_add(1));
        Ok(start)
    }

    /// Write a probe query followed by a DA1 request. Terminals answer in order, so a DA1
    /// reply that arrives before the probe's own reply proves the probe will go unanswered
    /// and the startup chain can move on without waiting out its deadline.
    pub(crate) fn write_probe_query_with_da1(&mut self, start: &ProbeStart) -> BindingResult<()> {
        let mut query = start.query.clone();
        query.extend_from_slice(DEVICE_ATTRIBUTES_QUERY);
        let envelope = KittyFrameEnvelope::new(query);
        let maximum_writes = envelope.len().max(1);
        let receipt =
            self.write_frame_envelope(&envelope, None, maximum_writes, &AtomicBool::new(false))?;
        if receipt.bytes != envelope.len() {
            return Err(BindingError::invalid_state(
                "native graphics probe query made partial progress",
            ));
        }
        if self.unanswered_da1_probes.len() >= MAX_TRACKED_DA1_PROBES {
            self.unanswered_da1_probes.pop_front();
        }
        self.unanswered_da1_probes.push_back(start.token);
        Ok(())
    }

    /// A DA1 reply arrived: it answers the oldest DA1-tracked query. When that query's
    /// probe is still unanswered it never will be, so cancel it.
    fn settle_probe_before_da1(&mut self, token: sytui_terminal::ProbeToken) {
        let cancelled = match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => session.cancel_async_probe(token),
            #[cfg(test)]
            NativeTerminalBackend::Injected { session, .. } if self.test_probe_session => {
                session.cancel_async_probe(token)
            }
            NativeTerminalBackend::Injected { .. } => return,
        };
        if let Ok(event) = cancelled {
            self.apply_probe_event(&event);
        }
    }

    pub(crate) fn write_probe_query(&mut self, start: &ProbeStart) -> BindingResult<()> {
        let envelope = KittyFrameEnvelope::new(start.query.clone());
        let maximum_writes = envelope.len().max(1);
        self.write_frame_envelope(&envelope, None, maximum_writes, &AtomicBool::new(false))
            .and_then(|receipt| {
                if receipt.bytes == envelope.len() {
                    Ok(())
                } else {
                    Err(BindingError::invalid_state(
                        "native graphics probe query made partial progress",
                    ))
                }
            })
    }

    pub(crate) fn observe_probe_record(
        &mut self,
        record: &TerminalInputEvent,
    ) -> BindingResult<()> {
        let at_ms = self.runtime_kitty_clock.now_ms();
        let timeout_error = self.poll_runtime_kitty_replies()?;
        let reply_error = self.observe_runtime_kitty_reply(record)?;
        // A DA1 reply to a cursor or geometry query is not the Kitty query's DA1.
        let da1_for = if is_device_attributes(record) {
            self.unanswered_da1_probes.pop_front()
        } else {
            None
        };
        let runtime_error = reply_error.or(timeout_error);
        if self.geometry_probe.is_none()
            && self.cursor_probe.is_none()
            && self.sync_probe.is_none()
            && self.kitty_probe.is_none()
            && self.kitty_static_probe.is_none()
        {
            return runtime_error.map_or(Ok(()), Err);
        }
        // Kitty answers the graphics query before the trailing DA1, so a DA1 with no
        // graphics reply is a negative answer, not a slow one.
        if da1_for.is_none() {
            if let Some(probe) = self.kitty_probe.as_mut() {
                let _ = probe.observe_record(record);
            }
        }
        let events = match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => {
                session.poll_async_probes([record.clone()], at_ms)
            }
            #[cfg(test)]
            NativeTerminalBackend::Injected { session, .. } if self.test_probe_session => {
                session.poll_async_probes([record.clone()], at_ms)
            }
            NativeTerminalBackend::Injected { .. } => return Ok(()),
        }
        .map_err(|error| {
            BindingError::invalid_state(format!("native graphics probe polling failed: {error}"))
        })?;
        for event in &events {
            self.apply_probe_event(event);
        }
        if let Some(token) = da1_for {
            self.settle_probe_before_da1(token);
        }
        if matches!(record.event, sytui_terminal::InputEvent::Resize(_)) {
            self.reset_graphics_probes_after_resize()?;
        } else {
            self.update_trusted_graphics();
            self.start_next_graphics_probe()?;
        }
        runtime_error.map_or(Ok(()), Err)
    }

    pub(super) fn apply_probe_event(&mut self, event: &sytui_terminal::ProbeEvent) {
        if matches!(
            event,
            sytui_terminal::ProbeEvent::Completed { .. }
                | sytui_terminal::ProbeEvent::TimedOut { .. }
                | sytui_terminal::ProbeEvent::Cancelled { .. }
                | sytui_terminal::ProbeEvent::Closed { .. }
        ) {
            self.probe_due_ms = None;
        }
        self.apply_cursor_probe_event(event);
        self.apply_sync_probe_event(event);
        if let Some(probe) = self.geometry_probe.as_mut() {
            probe.probe_event(event);
        }
        if let Some(probe) = self.kitty_probe.as_mut() {
            probe.apply_event(event);
        }
        if let Some(probe) = self.kitty_static_probe.as_mut() {
            probe.apply_event(event);
        }
    }

    pub(crate) fn disable_graphics_probes(&mut self) {
        self.geometry_probe = None;
        self.kitty_probe = None;
        self.clear_cursor_probe();
        self.release_static_probe();
        self.trusted_graphics = None;
        self.positioned_output_committed = None;
    }

    pub(crate) fn reset_graphics_probes_after_resize(&mut self) -> BindingResult<()> {
        self.trusted_graphics = None;
        self.positioned_output_committed = None;
        if !self.vt_controls_allowed || !self.graphics_route.allows_graphics_probe() {
            self.geometry_probe = None;
            self.kitty_probe = None;
            self.clear_cursor_probe();
            self.release_static_probe();
            return Ok(());
        }
        let generation = self.probe_generation();
        let geometry = GeometryProbe::with_generation(self.session_size(), generation.clone())
            .map_err(|error| {
                BindingError::invalid_state(format!("native geometry probe reset failed: {error}"))
            })?;
        let route = self.graphics_route.evidence(generation.session());
        self.geometry_probe = Some(geometry);
        self.kitty_probe = Some(Self::new_kitty_probe(route, GraphicsEncoding::RawRgb)?);
        self.arm_cursor_probe(&generation);
        self.arm_sync_probe(&generation);
        self.release_static_probe();
        self.start_next_graphics_probe()
    }

    /// Keep the first layout on hold while startup can still prove the pixel route.
    pub(crate) fn graphics_probe_in_flight(&self) -> bool {
        !self.renders_kitty_graphics()
            && (self.cursor_probe_in_flight()
                || self.geometry_probe.as_ref().is_some_and(|probe| {
                    probe.has_pending_queries()
                        || probe.is_active(GeometryProbeKind::CellDimensions)
                        || probe.is_active(GeometryProbeKind::WindowPixels)
                })
                || self.kitty_probe.as_ref().is_some_and(|probe| {
                    matches!(probe.status(), sytui_terminal::KittyProbeStatus::Pending)
                        // Only the first query: a late DA1 for it must not settle the RGBA one.
                        && !(probe.encoding() == GraphicsEncoding::RawRgb
                            && probe.saw_device_attributes())
                })
                || self.kitty_static_probe.as_ref().is_some_and(|probe| !probe.is_finished()))
    }

    pub(crate) fn update_trusted_graphics(&mut self) {
        self.trusted_graphics = self.resolve_trusted_graphics();
        if self.trusted_graphics.is_none() {
            self.positioned_output_committed = None;
        }
        self.log_route_change();
    }

    /// One record each time the drawing route changes: which route the session is on and how
    /// far the startup proof got. Environment and probe outcomes only, no application content.
    fn log_route_change(&mut self) {
        let evidence = |state| match state {
            CapabilityEvidence::Supported => "supported",
            CapabilityEvidence::Unsupported => "unsupported",
            CapabilityEvidence::Unknown => "unknown",
        };
        let graphics = if self.trusted_graphics.is_some() { "kitty" } else { "cells" };
        let temp_file = self
            .kitty_static_probe
            .as_ref()
            .map_or("unknown", |probe| evidence(probe.temp_file().state));
        let route = (graphics, temp_file);
        if self.logged_route == Some(route) {
            return;
        }
        self.logged_route = Some(route);
        tracing::info!(
            event = "sytui.terminal.route",
            graphics,
            environment = self.graphics_route.generation_name(),
            temp_file,
            resize_generation = self.resize_generation
        );
    }

    fn resolve_trusted_graphics(&self) -> Option<TrustedGraphicsEvidence> {
        let geometry = self.geometry_probe.as_ref()?;
        let kitty = self.kitty_probe.as_ref()?;
        let graphics = kitty.status().capabilities().cloned()?;
        if !geometry.supports_compositing()
            || !graphics.supports_media()
            || !graphics.supports_rgba()
        {
            return None;
        }
        let graphics = match self.kitty_static_probe.as_ref() {
            Some(probe) if probe.is_complete() && *probe.generation() == graphics.generation => {
                let mut graphics = graphics.with_static_profile(probe.profile().clone());
                let composition = probe.static_composition();
                let _ = graphics.composition.record(
                    CompositionFeature::StaticComposition,
                    composition.state,
                    composition.source,
                    composition.confidence,
                );
                graphics.transfer = graphics.transfer.with_temp_file(probe.temp_file());
                graphics
            }
            _ => graphics,
        };
        let mut graphics = graphics;
        // Placing an image again under an id it already has moves that placement; the protocol
        // has no separate capability for it. A terminal that shows images therefore moves a
        // placement in one command instead of deleting it and placing it anew.
        let media = graphics.composition.evidence(CompositionFeature::StaticMedia);
        let _ = graphics.composition.record(
            CompositionFeature::InteractivePlacement,
            media.state,
            media.source,
            media.confidence,
        );
        Some(TrustedGraphicsEvidence {
            geometry: geometry.capabilities().clone(),
            graphics,
            resize_generation: self.resize_generation,
            host_route_witness: self.host_route_witness.clone(),
        })
    }

    pub(crate) fn restoration_owner(&self) -> Arc<NativeTerminalRestorationOwner> {
        Arc::clone(&self.restoration_owner)
    }

    #[cfg(test)]
    pub(crate) fn set_restoration_hook(&self, hook: Arc<RestorationHook>) {
        self.restoration_owner.set_hook(hook);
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
            render_backend: String::from(if self.renders_kitty_graphics() {
                "kitty"
            } else {
                "cell"
            }),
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
mod vt_tests {
    use super::vt_controls_allowed;

    #[test]
    fn dumb_or_missing_term_never_admits_vt_controls() {
        assert!(!vt_controls_allowed(None));
        assert!(!vt_controls_allowed(Some("dumb")));
        assert!(!vt_controls_allowed(Some(" DUMB ")));
        assert!(vt_controls_allowed(Some("xterm-kitty")));
    }
}
