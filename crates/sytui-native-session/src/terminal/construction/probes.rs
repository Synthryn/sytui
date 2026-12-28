//! Startup probe chain: the replies the native terminal waits for before it trusts a capability.

use std::sync::atomic::AtomicBool;

use super::ahead::AskedAhead;
use super::{
    Arc, BindingError, BindingResult, CapabilityEvidence, DEVICE_ATTRIBUTES_QUERY, GeometryProbe,
    GeometryProbeKind, GraphicsEncoding, KittyFrameEnvelope, KittyGraphicsProbe,
    MAX_TRACKED_DA1_PROBES, NativeHostRouteWitness, NativeTerminal, NativeTerminalBackend,
    ProbeEventSink, ProbeGeneration, ProbeStart, ProbeSubmission, TerminalInputEvent,
    TransferRouteEvidence, is_device_attributes,
};

/// How often a quiet static proof starts over before the route stays on cells.
const MAX_STATIC_PROBE_RETRIES: u8 = 2;

impl NativeTerminal {
    /// Whether this route can run the startup probe chain: the physical terminal,
    /// or an injected one a test opted in.
    pub(in super::super) fn runs_probe_chain(&self) -> bool {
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
        if !self.vt_controls_allowed {
            return Ok(());
        }
        // Every terminal is asked who it is, also the ones that stay on cells.
        self.ask_terminal_identity()?;
        let generation = self.probe_generation();
        self.arm_sync_probe(&generation);
        if !self.graphics_route.allows_graphics_probe() {
            // A forced cell route still has to prove cursor addressing for an unknown terminal.
            self.arm_cursor_probe(&generation);
            return self.start_next_graphics_probe();
        }
        let geometry = GeometryProbe::with_generation(self.session_size(), generation.clone())
            .map_err(|error| {
                BindingError::invalid_state(format!("native geometry probe setup failed: {error}"))
            })?;
        let route = self.graphics_route.evidence(generation.session());
        self.geometry_probe = Some(geometry);
        self.kitty_probe = self.first_graphics_question(route)?;
        self.arm_cursor_probe(&generation);
        self.release_static_probe();
        self.static_probe_retries = 0;
        self.start_next_graphics_probe()
    }

    /// Replace host route identity and restart probes under a native-only generation.
    ///
    /// The restart cannot be skipped when the probe inputs look unchanged: the cursor
    /// challenge is derived from the route generation and trusted evidence carries it, so
    /// a reply asked under the old generation proves nothing about the new one.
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
        self.asked_ahead = AskedAhead::default();
        self.trusted_graphics = None;
        self.positioned_output_committed = None;
        self.geometry_probe = None;
        self.kitty_probe = None;
        self.clear_cursor_probe();
        self.drop_open_sync_probe();
        self.release_static_probe();
        self.clear_runtime_kitty_frames();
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
            self.install_declared_graphics();
            let cells_only = !self.graphics_route.allows_graphics_probe();
            if !self.is_headless() {
                self.arm_cursor_probe(generation);
            }
            // Frame marks do not need pictures.
            if cells_only {
                self.arm_sync_probe(generation);
            }
            if (cells_only || !self.is_headless())
                && let Err(error) = self.start_next_graphics_probe()
            {
                self.disable_graphics_probes_after(&error);
            }
            return Ok(());
        }

        let Ok(geometry) = GeometryProbe::with_generation(self.session_size(), generation.clone())
        else {
            self.disable_graphics_probes();
            return Ok(());
        };
        let route = self.graphics_route.evidence(generation.session());
        let Ok(kitty) = self.first_graphics_question(route) else {
            self.disable_graphics_probes();
            return Ok(());
        };
        self.geometry_probe = Some(geometry);
        self.kitty_probe = kitty;
        if let Err(error) = self.ask_terminal_identity() {
            self.disable_graphics_probes_after(&error);
            return Ok(());
        }
        self.arm_cursor_probe(generation);
        self.arm_sync_probe(generation);
        if let Err(error) = self.start_next_graphics_probe() {
            self.disable_graphics_probes_after(&error);
        }
        Ok(())
    }

    /// The first graphics question; none for a terminal that would print it.
    fn first_graphics_question(
        &self,
        route: sytui_terminal::TransferRouteEvidence,
    ) -> BindingResult<Option<KittyGraphicsProbe>> {
        (!self.prints_apc)
            .then(|| Self::new_kitty_probe(route, GraphicsEncoding::RawRgb))
            .transpose()
    }

    pub(crate) fn new_kitty_probe(
        route: TransferRouteEvidence,
        encoding: GraphicsEncoding,
    ) -> BindingResult<KittyGraphicsProbe> {
        KittyGraphicsProbe::with_process_unique_id_and_encoding(route, encoding).map_err(|error| {
            BindingError::invalid_state(format!("native Kitty probe setup failed: {error}"))
        })
    }

    /// The instant probes are judged at: when the record being observed arrived, otherwise now.
    /// Never earlier than an instant already given to the coordinator.
    pub(in crate::terminal) fn probe_now_ms(&mut self) -> u64 {
        let at_ms = self.observed_now_ms().max(self.probe_time_floor_ms);
        self.probe_time_floor_ms = at_ms;
        at_ms
    }

    /// The instant a reply is judged at: when the observed record arrived, otherwise now.
    pub(in crate::terminal) fn observed_now_ms(&self) -> u64 {
        self.observed_at_ms.unwrap_or_else(|| self.runtime_kitty_clock.now_ms())
    }

    pub(crate) fn start_next_graphics_probe(&mut self) -> BindingResult<()> {
        let at_ms = self.probe_now_ms();
        // Cursor addressing is proved first and alone: the coordinator admits
        // one probe at a time, and the proof needs no graphics support.
        if self.start_cursor_probe(at_ms)? {
            return Ok(());
        }
        self.ask_ahead()?;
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
        .map_err(|cause| {
            BindingError::invalid_state("native graphics probe generation is invalid")
                .with_source(&cause)
        })?;
        // A terminal that answered DA1 without answering the RGB query does not draw Kitty
        // graphics at all: the RGBA query would only wait out its own deadline.
        let switch_to_rgba = self.kitty_probe.as_ref().is_some_and(|probe| {
            probe.encoding() == GraphicsEncoding::RawRgb
                && !matches!(probe.status(), sytui_terminal::KittyProbeStatus::Pending)
                && !(probe.saw_device_attributes()
                    && matches!(probe.status(), sytui_terminal::KittyProbeStatus::Quiet(_)))
        });
        if switch_to_rgba {
            let route = self.graphics_route.evidence(current_generation.session());
            self.kitty_probe = Some(Self::new_kitty_probe(route, GraphicsEncoding::RawRgba)?);
        }
        let Some(probe) = self.kitty_probe.as_mut() else { return Ok(()) };
        if probe.token().is_some() {
            return Ok(());
        }
        if !matches!(probe.status(), sytui_terminal::KittyProbeStatus::Pending) {
            return self.start_next_static_probe(generation, at_ms);
        }
        let request = match self.asked_ahead.take_kitty_request() {
            Some(request) => request,
            None => probe.start(generation).map_err(|error| {
                BindingError::invalid_state(format!("native Kitty probe setup failed: {error}"))
            })?,
        };
        let start =
            self.start_probe_submission(ProbeSubmission::new(request.spec, request.query), at_ms)?;
        if let Some(probe) = self.kitty_probe.as_mut() {
            probe.probe_started(&start);
        }
        // The Windows console host answers DA1 itself before the terminal behind it has
        // spoken, so there a DA1 ends nothing until a graphics question was answered.
        self.write_probe_query(&start, !cfg!(windows))
    }

    /// After the RGBA query succeeds, prove the static operations that retained
    /// pixel placements use, one correlated stage at a time.
    pub(super) fn start_next_static_probe(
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
        // The RGBA query proved this terminal answers, so a proof that went quiet at its first
        // stage lost a reply more often than it met a refusal. A fresh proof (its own image id,
        // so a late reply cannot answer it) keeps one lost reply from leaving the whole screen on
        // cells until the next resize.
        if self.kitty_static_probe.as_ref().is_some_and(|probe| {
            probe.is_finished()
                && !probe.is_complete()
                && probe.profile().evidence(sytui_terminal::KittyStaticFeature::Placement).state
                    == CapabilityEvidence::Unknown
        }) && self.static_probe_retries < MAX_STATIC_PROBE_RETRIES
        {
            self.static_probe_retries += 1;
            self.release_static_probe();
        }
        if self.kitty_static_probe.is_none() {
            self.kitty_static_probe = Some(self.new_static_probe(generation)?);
        }
        let Some(probe) = self.kitty_static_probe.as_mut() else { return Ok(()) };
        if probe.is_finished() {
            if let Some(bytes) = probe.cleanup_bytes() {
                probe.cleanup_written();
                return self.write_probe_bytes(bytes);
            }
            return Ok(());
        }
        let Some(mut request) = probe.next_request().map_err(|error| {
            BindingError::invalid_state(format!("native Kitty static probe failed: {error}"))
        })?
        else {
            return Ok(());
        };
        request.spec.request.deadline_ms =
            sytui_terminal::kitty_static_probe_deadline_ms(self.probe_round_trip_ms);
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
        self.write_probe_query(&start, true)
    }

    pub(super) fn new_static_probe(
        &self,
        generation: ProbeGeneration,
    ) -> BindingResult<sytui_terminal::KittyStaticProbe> {
        let probe = sytui_terminal::KittyStaticProbe::new(generation)
            .map_err(|error| {
                BindingError::invalid_state(format!(
                    "native Kitty static probe setup failed: {error}"
                ))
            })?
            .with_feature_answer(self.identity.kitty_features());
        // A temporary file only works when the terminal shares this host's filesystem.
        let local = self.graphics_route.transfer_route() == sytui_terminal::TransferRoute::Local;
        Ok(if local { probe.with_temp_file() } else { probe })
    }

    /// Stop the static proof early, deleting its image first when one may remain.
    pub(super) fn abandon_static_probe(&mut self) -> BindingResult<()> {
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
        let cancel = Arc::clone(&self.cancel);
        self.release_static_probe_unless(&cancel);
    }

    /// [`Self::release_static_probe`] whose delete is cancelled by `cancel` rather than by the
    /// session's own flag, which closing has already raised: a Ctrl-C during the proof must still
    /// free the 1x1 image it left on screen.
    pub(crate) fn release_static_probe_unless(&mut self, cancel: &AtomicBool) {
        let Some(probe) = self.kitty_static_probe.take() else { return };
        if let Some(bytes) = probe.cleanup_bytes() {
            // Best effort: the route may already be gone, and Kitty never replies to q=2.
            #[expect(
                clippy::let_underscore_must_use,
                reason = "a rejected or redundant update leaves the owner state unchanged by contract"
            )]
            let _ = self.write_probe_bytes_unless(bytes, cancel);
        }
    }

    pub(super) fn write_probe_bytes(&mut self, bytes: Vec<u8>) -> BindingResult<()> {
        let cancel = Arc::clone(&self.cancel);
        self.write_probe_bytes_unless(bytes, &cancel)
    }

    fn write_probe_bytes_unless(
        &mut self,
        bytes: Vec<u8>,
        cancel: &AtomicBool,
    ) -> BindingResult<()> {
        if !matches!(self.backend, NativeTerminalBackend::Physical { .. }) {
            return Ok(());
        }
        let envelope = KittyFrameEnvelope::new(bytes);
        let maximum_writes = envelope.len().max(1);
        self.write_envelope(&envelope, None, maximum_writes, cancel).map(|_| ())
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
        self.probe_started_ms = Some(at_ms);
        Ok(start)
    }

    /// Write a probe query followed by a DA1 request. Terminals answer in order, so a DA1
    /// reply that arrives before the probe's own reply proves the probe will go unanswered
    /// and the startup chain can move on without waiting out its deadline. A terminal known to
    /// answer every question gets the query alone.
    pub(crate) fn write_probe_query_with_da1(&mut self, start: &ProbeStart) -> BindingResult<()> {
        if self.was_asked_ahead(&start.query, Some(start.token)) {
            return Ok(());
        }
        let mut query = start.query.clone();
        let fenced = !self.answers_every_question();
        if fenced {
            query.extend_from_slice(DEVICE_ATTRIBUTES_QUERY);
        }
        let envelope = KittyFrameEnvelope::new(query);
        let maximum_writes = envelope.len().max(1);
        let cancel = Arc::clone(&self.cancel);
        self.write_envelope(&envelope, None, maximum_writes, &cancel)?;
        if fenced {
            self.track_da1(Some(start.token));
        }
        Ok(())
    }

    /// Whether `query` is already on the wire. The DA1 request written behind it then settles
    /// `settles`, as one written now would.
    fn was_asked_ahead(
        &mut self,
        query: &[u8],
        settles: Option<sytui_terminal::ProbeToken>,
    ) -> bool {
        let Some(fence) = self.asked_ahead.take(query) else { return false };
        let oldest = self.da1_requests_sent - self.unanswered_da1_probes.len() as u64;
        if let Some(open) = fence
            .and_then(|number| number.checked_sub(oldest))
            .and_then(|index| usize::try_from(index).ok())
            .and_then(|index| self.unanswered_da1_probes.get_mut(index))
        {
            *open = settles;
        }
        true
    }

    /// Size reports carry no id, so a resize over an open size query written without its DA1
    /// request marks the end of the old answers itself.
    fn fence_open_size_queries(&mut self) -> BindingResult<()> {
        let open = self.geometry_probe.as_ref().is_some_and(|probe| {
            probe.is_active(GeometryProbeKind::CellDimensions)
                || probe.is_active(GeometryProbeKind::WindowPixels)
        });
        if !open || !self.answers_every_question() {
            return Ok(());
        }
        let envelope = KittyFrameEnvelope::new(DEVICE_ATTRIBUTES_QUERY.to_vec());
        let cancel = Arc::clone(&self.cancel);
        self.write_envelope(&envelope, None, envelope.len().max(1), &cancel)?;
        self.track_da1(None);
        Ok(())
    }

    fn take_da1(&mut self) -> Option<sytui_terminal::ProbeToken> {
        self.da1_requests_before_resize = self.da1_requests_before_resize.saturating_sub(1);
        self.unanswered_da1_probes.pop_front().flatten()
    }

    /// Terminals answer DA1 requests in order, so every request is counted, also the one that ends a
    /// graphics query. An uncounted answer would settle the next probe before its own answer came.
    pub(super) fn track_da1(&mut self, settles: Option<sytui_terminal::ProbeToken>) {
        if self.unanswered_da1_probes.len() >= MAX_TRACKED_DA1_PROBES {
            let _ = self.take_da1();
        }
        self.unanswered_da1_probes.push_back(settles);
        self.da1_requests_sent += 1;
    }

    /// A DA1 reply arrived: it answers the oldest DA1-tracked query. When that query's
    /// probe is still unanswered it never will be, so cancel it.
    pub(super) fn settle_probe_before_da1(&mut self, token: sytui_terminal::ProbeToken) {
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
            self.note_sync_unanswered(&event);
        }
    }

    /// Write a graphics query. With `da1_ends_it`, the answer to the DA1 request in its bytes
    /// cancels the probe when no graphics reply came first.
    pub(crate) fn write_probe_query(
        &mut self,
        start: &ProbeStart,
        da1_ends_it: bool,
    ) -> BindingResult<()> {
        if self.was_asked_ahead(&start.query, da1_ends_it.then_some(start.token)) {
            return Ok(());
        }
        let mut query = start.query.clone();
        let mut fenced = query.ends_with(DEVICE_ATTRIBUTES_QUERY);
        if fenced && self.answers_every_question() {
            query.truncate(query.len() - DEVICE_ATTRIBUTES_QUERY.len());
            fenced = false;
        }
        let envelope = KittyFrameEnvelope::new(query);
        let maximum_writes = envelope.len().max(1);
        let cancel = Arc::clone(&self.cancel);
        self.write_envelope(&envelope, None, maximum_writes, &cancel)?;
        if fenced {
            self.track_da1(da1_ends_it.then_some(start.token));
        }
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn observe_probe_record(
        &mut self,
        record: &TerminalInputEvent,
    ) -> BindingResult<()> {
        self.observe_probe_record_arrived(record, None)
    }

    /// Observe `record` as of `arrived_at_ms`, when it reached the session. A reply the terminal
    /// sent in time is on time however long the worker's queue held it.
    pub(crate) fn observe_probe_record_arrived(
        &mut self,
        record: &TerminalInputEvent,
        arrived_at_ms: Option<u64>,
    ) -> BindingResult<()> {
        self.observed_at_ms =
            arrived_at_ms.map(|arrived| arrived.min(self.runtime_kitty_clock.now_ms()));
        let result = self.observe_probe_record_now(record);
        self.observed_at_ms = None;
        result
    }

    /// Size reports carry no id. While a DA1 request from before the last resize is open, a report
    /// answers a query from before it and holds the size of that moment.
    fn is_earlier_size_report(&self, record: &TerminalInputEvent) -> bool {
        self.da1_requests_before_resize > 0
            && matches!(&record.event, sytui_terminal::InputEvent::Reply {
                kind: sytui_terminal::InputReplyKind::Csi, command, payload,
            } if command == "t" && (payload.starts_with("4;") || payload.starts_with("6;")))
    }

    fn observe_probe_record_now(&mut self, record: &TerminalInputEvent) -> BindingResult<()> {
        // An answer to a probe nobody has given up on yet is on time, however late the host read it.
        let due = self.probe_due_ms.map_or(u64::MAX, |due| due.saturating_sub(1));
        let at_ms = self.observed_now_ms().min(due).max(self.probe_time_floor_ms);
        self.probe_time_floor_ms = at_ms;
        // No deadline check here: later replies of the same read are still queued behind this one.
        let runtime_error = self.observe_runtime_kitty_reply(record)?;
        if self.is_earlier_size_report(record) {
            return runtime_error.map_or(Ok(()), Err);
        }
        // A DA1 reply to a cursor or geometry query is not the Kitty query's DA1.
        let da1_for = if is_device_attributes(record) { self.take_da1() } else { None };
        if self.may_change_default_colors(record) {
            self.ask_default_colors()?;
        }
        let scaled = self.identity.draws_scaled_text();
        if self.identity.observe(record) {
            // A host repaints on this count: the frames so far asked for text sizing.
            if scaled != self.identity.draws_scaled_text() {
                self.graphics_reupload_generation += 1;
            }
            self.apply_terminal_identity()?;
            return runtime_error.map_or(Ok(()), Err);
        }
        if self.geometry_probe.is_none()
            && self.cursor_probe.is_none()
            && self.sync_probe.is_none()
            // A route without pictures has nothing else left to hear a late 2026 reply with.
            && !(self.sync_late.is_some()
                && matches!(record.event, sytui_terminal::InputEvent::Reply { .. }))
            && self.kitty_probe.is_none()
            && self.kitty_static_probe.is_none()
        {
            return runtime_error.map_or(Ok(()), Err);
        }
        // The Kitty probe keeps its own DA1, which tells a "no" from a lost reply.
        if da1_for.is_some()
            && let Some(probe) = self.kitty_probe.as_mut()
            && probe.token() == da1_for
        {
            let _seen = probe.observe_record(record);
        }
        let resized = matches!(record.event, sytui_terminal::InputEvent::Resize(_));
        // A resize record moves the generation as it is polled, so the proof is read before.
        let proven = if resized { self.proven_kitty() } else { None };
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
        if resized {
            if proven.is_some_and(|proven| self.carry_kitty_proof(proven)) {
                self.ask_open_questions_after_resize()?;
            } else {
                self.restart_graphics_probes()?;
            }
        } else {
            self.update_trusted_graphics();
            self.start_next_graphics_probe()?;
        }
        runtime_error.map_or(Ok(()), Err)
    }

    pub(in super::super) fn apply_probe_event(&mut self, event: &sytui_terminal::ProbeEvent) {
        if matches!(
            event,
            sytui_terminal::ProbeEvent::Completed { .. }
                | sytui_terminal::ProbeEvent::TimedOut { .. }
                | sytui_terminal::ProbeEvent::Cancelled { .. }
                | sytui_terminal::ProbeEvent::Closed { .. }
        ) {
            self.probe_due_ms = None;
            // A DA1 request cancels exactly the question in front of it.
            let passed = matches!(event, sytui_terminal::ProbeEvent::Completed { .. })
                || (self.asked_ahead.is_fenced()
                    && matches!(event, sytui_terminal::ProbeEvent::Cancelled { .. }));
            if !passed {
                self.asked_ahead.ask_again();
            }
        }
        if matches!(event, sytui_terminal::ProbeEvent::Completed { .. })
            && let Some(started) = self.probe_started_ms.take()
        {
            let round_trip = self.observed_now_ms().saturating_sub(started);
            self.probe_round_trip_ms = self.probe_round_trip_ms.max(round_trip);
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

    /// Give up probing after `error`, recording its stable message.
    pub(crate) fn disable_graphics_probes_after(&mut self, error: &BindingError) {
        // Probe and write failures name limits and terminal states only, never application content.
        let drawn = self.renders_kitty_graphics();
        self.disable_graphics_probes();
        if drawn {
            self.note_graphics_lost(error.message());
        } else {
            tracing::warn!(event = "sytui.terminal.probes-disabled", reason = error.message());
        }
    }

    pub(crate) fn disable_graphics_probes(&mut self) {
        self.asked_ahead = AskedAhead::default();
        self.geometry_probe = None;
        self.kitty_probe = None;
        self.clear_cursor_probe();
        self.release_static_probe();
        self.trusted_graphics = None;
        self.positioned_output_committed = None;
    }

    pub(crate) fn restart_graphics_probes(&mut self) -> BindingResult<()> {
        self.cancel_graphics_retry();
        self.fence_open_size_queries()?;
        self.asked_ahead = AskedAhead::default();
        self.da1_requests_before_resize = self.unanswered_da1_probes.len();
        self.trusted_graphics = None;
        self.positioned_output_committed = None;
        if !self.vt_controls_allowed || !self.graphics_route.allows_graphics_probe() {
            self.geometry_probe = None;
            self.kitty_probe = None;
            self.release_static_probe();
            self.install_declared_graphics();
            let generation = self.probe_generation();
            self.arm_cursor_probe(&generation);
            self.arm_sync_probe(&generation);
            return self.start_next_graphics_probe();
        }
        let generation = self.probe_generation();
        let geometry = GeometryProbe::with_generation(self.session_size(), generation.clone())
            .map_err(|error| {
                BindingError::invalid_state(format!("native geometry probe reset failed: {error}"))
            })?;
        let route = self.graphics_route.evidence(generation.session());
        self.geometry_probe = Some(geometry);
        // A terminal that already said it draws no pictures is not asked again; an OK that
        // arrives late still turns this "no" into a yes, and a new host starts over.
        let settled_no = self.kitty_probe.as_ref().is_some_and(|probe| {
            probe.encoding() == GraphicsEncoding::RawRgb
                && probe.saw_device_attributes()
                && matches!(probe.status(), sytui_terminal::KittyProbeStatus::Quiet(_))
        });
        if !settled_no {
            self.kitty_probe = self.first_graphics_question(route)?;
        }
        self.arm_cursor_probe(&generation);
        self.arm_sync_probe(&generation);
        self.release_static_probe();
        self.static_probe_retries = 0;
        self.start_next_graphics_probe()
    }

    /// Suspending discards the terminal's unread input. Drop the questions it would have answered:
    /// one still counted as open would shift every later answer by one, and one that expired while
    /// suspended would send the next query to the shell.
    pub(in super::super) fn drop_open_probes_for_suspend(&mut self) {
        self.colors_again_ms = None;
        if self.probe_due_ms.is_none() && self.unanswered_da1_probes.is_empty() {
            return;
        }
        self.disable_graphics_probes();
        self.drop_open_sync_probe();
        self.ask_again_on_resume = true;
    }

    pub(in super::super) fn ask_dropped_probes_after_resume(&mut self) {
        self.arm_colors_again();
        if !core::mem::take(&mut self.ask_again_on_resume) {
            return;
        }
        self.unanswered_da1_probes.clear();
        let at_ms = self.probe_now_ms();
        let restarted = match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => session.restart_probes(at_ms),
            NativeTerminalBackend::Injected { session, .. } => session.restart_probes(at_ms),
        };
        let asked = restarted
            .map_err(|error| {
                BindingError::invalid_state(format!(
                    "native graphics probe restart failed: {error}"
                ))
            })
            .and_then(|_| {
                // Its device-attributes reply comes last, so without one the answers were lost too.
                if self.identity.device_attributes().is_none() {
                    self.identity_asked = false;
                    self.ask_terminal_identity()?;
                }
                self.restart_graphics_probes()
            });
        if let Err(error) = asked {
            self.disable_graphics_probes_after(&error);
        }
    }
}

/// Apple Terminal prints APC commands as text, the graphics question included.
/// Kitty and Ghostty draw pictures; one started from Apple Terminal can inherit `TERM_PROGRAM`.
pub(super) fn prints_apc(terminal_program: Option<&str>, term: Option<&str>) -> bool {
    terminal_program == Some("Apple_Terminal")
        && !matches!(term, Some("xterm-kitty" | "xterm-ghostty"))
}
