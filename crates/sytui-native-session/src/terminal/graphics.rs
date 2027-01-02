//! Trusted graphics evidence, cell pixel size and Kitty cleanup for the native terminal.

#[cfg(test)]
use sytui_terminal::TerminalSize;
use sytui_terminal::{
    GraphicsEncoding, KittyFrameBridge, KittyFrameGeometry, KittyProbeCapabilities,
    KittyStaticFeature, MAX_KITTY_IN_FLIGHT_UPLOADS, TerminalTextGeometryCapabilities,
};

use super::NativeGraphicsRoute;
use super::{
    GraphicsRoute, NativeTerminal, NativeTerminalBackend, PENDING_FRAME_WINDOW_MS, PendingFrame,
};
use crate::{BindingError, BindingResult, NativeVectorGraphicsEvidence};
use std::time::Duration;

#[derive(Clone, Debug)]
pub(super) struct TrustedGraphicsEvidence {
    pub(super) geometry: TerminalTextGeometryCapabilities,
    pub(super) graphics: KittyProbeCapabilities,
    pub(super) resize_generation: u64,
    pub(super) host_route_witness: Option<crate::NativeHostRouteWitness>,
}

#[derive(Clone, Debug)]
pub(super) struct KittyGraphicsCleanup {
    pub(super) source_route_generation: String,
    pub(super) candidate: KittyFrameBridge,
    pub(super) envelope: sytui_terminal::KittyFrameEnvelope,
}

/// Cell size assumed when the terminal reports no pixel size.
const FALLBACK_CELL_PIXELS: (u32, u32) = (8, 16);

/// Cell pixels from the terminal's size report (`TIOCGWINSZ` pixel fields),
/// else [`FALLBACK_CELL_PIXELS`]. Placeholder placements are sized in cells, so
/// the fallback only affects upload resolution.
fn declared_cell_dimensions(size: sytui_terminal::TerminalSize) -> sytui_terminal::CellDimensions {
    #[cfg(unix)]
    if let Ok(report) = rustix::termios::tcgetwinsize(rustix::stdio::stdout()) {
        let width = u32::from(report.ws_xpixel).checked_div(u32::from(size.columns));
        let height = u32::from(report.ws_ypixel).checked_div(u32::from(size.rows));
        if let (Some(width @ 1..), Some(height @ 1..)) = (width, height) {
            return sytui_terminal::CellDimensions::new(width, height);
        }
    }
    let _ = size;
    sytui_terminal::CellDimensions::new(FALLBACK_CELL_PIXELS.0, FALLBACK_CELL_PIXELS.1)
}

impl NativeTerminal {
    pub(crate) fn needs_positioned_repaint(&self) -> bool {
        self.has_current_physical_cursor_proof()
            && !self.capabilities().cursor
            && self.positioned_output_committed.as_ref().is_none_or(|(generation, resize)| {
                *generation != self.probe_generation() || *resize != self.resize_generation
            })
    }

    pub(crate) fn mark_positioned_output_committed(&mut self) {
        self.positioned_output_committed = Some((self.probe_generation(), self.resize_generation));
    }

    /// Return graphics evidence captured by the native terminal probe path.
    ///
    /// The host context may carry advisory capability metadata, but it never
    /// populates this record. Only the terminal owner can install evidence
    /// after a correlated probe and current-session geometry observation.
    pub(super) fn trusted_graphics_evidence(&self) -> Option<&TrustedGraphicsEvidence> {
        let evidence = self.trusted_graphics.as_ref()?;
        let generation = self.probe_generation();
        if generation.session() == 0 {
            return None;
        }
        let route = self.graphics_route.evidence(generation.session());
        if evidence.graphics.transfer.route != route.route
            || evidence.graphics.transfer.route_evidence != route.evidence
        {
            return None;
        }
        let size = self.session_size();
        let cell = evidence.geometry.observed.cell_dimensions?;
        let window = evidence.geometry.observed.window_pixels?;
        let expected_window = (
            u32::from(size.columns).checked_mul(cell.width)?,
            u32::from(size.rows).checked_mul(cell.height)?,
        );
        if evidence.graphics.generation != generation
            || evidence.geometry.session_generation() != generation.session()
            || evidence.resize_generation != self.resize_generation
            || !evidence.geometry.supports_compositing()
            || !evidence.graphics.supports_media()
            || window.width != expected_window.0
            || window.height != expected_window.1
        {
            return None;
        }
        Some(evidence)
    }

    /// Whether frames are drawn with pictures: graphics are proven, the screen admits them, the row
    /// they start at is known, and the page does not ask for too many.
    pub(crate) fn draws_pictures(&self) -> bool {
        self.places_pictures()
            && self.top_row().is_some()
            && !self.is_over_picture_limit()
            && self.renders_kitty_graphics()
    }

    /// Whether right-to-left text has to be sent in the order it is to be seen: the terminal draws
    /// it itself, turns none of it, and nothing in between has an order of its own.
    pub(crate) fn shows_text_as_written(&self) -> bool {
        self.identity.never_turns_text()
            && !self.behind_tmux
            && !self.inside_pane
            && !self.draws_pictures()
    }

    /// Whether the terminal fits text into a stated number of cells, and gets it as it is sent.
    pub(crate) fn fits_text_into_cells(&self) -> bool {
        !self.behind_tmux && !self.inside_pane && self.identity.fits_text_into_cells()
    }

    /// How the text of the cells is sent to this terminal.
    pub(crate) fn sent_text(&self) -> sytui_engine::SentText {
        if self.shows_text_as_written() {
            sytui_engine::SentText::AsSeen
        } else if self.hides_words && self.fits_text_into_cells() && self.draws_pixel_text() {
            sytui_engine::SentText::UnderPictures
        } else {
            sytui_engine::SentText::AsRead
        }
    }

    /// Whether the terminal has proven that it shows Kitty graphics.
    ///
    /// Mirrors the frame bridge's minimum static proof so the reported backend
    /// never claims graphics the bridge would lower to cells.
    pub(crate) fn renders_kitty_graphics(&self) -> bool {
        let Some(evidence) = self.trusted_graphics_evidence() else { return false };
        let graphics = &evidence.graphics;
        let profile = &graphics.static_profile;
        graphics.encoding.supports_encoding(GraphicsEncoding::RawRgba)
            && profile.supports_base(&graphics.generation)
            && profile.supports(KittyStaticFeature::Cleanup, &graphics.generation)
            && profile.supports(KittyStaticFeature::TextCoexistence, &graphics.generation)
    }

    /// Whether glyphs may be drawn as pixels: frames are drawn with pictures and the host has not
    /// asked for the terminal's own font everywhere.
    pub(crate) fn draws_pixel_text(&self) -> bool {
        !self.pixels.terminal_text && self.draws_pictures()
    }

    /// Whether the host asked for layout in fractions of a device pixel where pixels draw text.
    pub(crate) const fn lays_out_in_pixels(&self) -> bool {
        self.pixels.pixel_layout
    }

    pub(crate) fn draws_scaled_text(&self) -> bool {
        self.identity.draws_scaled_text()
    }

    /// Whether the terminal draws an underline in the style `text-decoration-style` asks for.
    pub(crate) fn fills_margin_from_edge_cells(&self) -> bool {
        self.identity.fills_margin_from_edge_cells()
    }

    pub(crate) fn draws_styled_underlines(&self) -> bool {
        self.identity.draws_styled_underlines()
    }

    pub(crate) fn graphics_route(&self) -> GraphicsRoute {
        GraphicsRoute {
            renders_kitty: self.draws_pictures(),
            reuploads: self.graphics_reupload_generation,
        }
    }

    /// Records a written frame that was drawn for `route`. A partial frame on another route leaves
    /// a mixed screen, which no route has painted. Returns whether the observation changed.
    pub(crate) fn note_painted_frame(&mut self, route: GraphicsRoute, full_frame: bool) -> bool {
        if matches!(self.pending_frame.get(), PendingFrame::Drawing) {
            let since_ms = self.runtime_kitty_clock.now_ms();
            self.pending_frame.set(PendingFrame::Open { since_ms });
        }
        let painted = (full_frame || self.painted_route == Some(route)).then_some(route);
        std::mem::replace(&mut self.painted_route, painted) != painted
    }

    /// Whether the screen was painted for another route than the next frame uses. That frame has
    /// to be complete: a partial one uploads its images, and the repaint after it uploads them
    /// a second time.
    pub(crate) fn route_needs_repaint(&self) -> bool {
        self.painted_route.is_some_and(|painted| painted != self.graphics_route())
    }

    /// Has the host paint the whole page again, for a screen the last frame was written to in
    /// another way than the terminal takes it.
    pub(crate) fn ask_for_repaint(&mut self) {
        self.graphics_reupload_generation += 1;
    }

    /// Whether a frame with cell fallbacks painted now should leave them blank: the first frames
    /// of a local terminal whose startup can still prove graphics, which would replace them.
    /// The window opens with the first frame and is bounded from when that frame is written, so a
    /// terminal that never answers shows its fallbacks soon after. A long page takes longer to
    /// draw than the window lasts, and the host reads no answer meanwhile.
    pub(crate) fn graphics_pending_window(&self) -> bool {
        match self.pending_frame.get() {
            PendingFrame::Settled => false,
            PendingFrame::Unclaimed => {
                let open = self.graphics_hold_allowed() && self.graphics_probe_in_flight();
                self.pending_frame.set(if open {
                    PendingFrame::Drawing
                } else {
                    PendingFrame::Settled
                });
                open
            }
            PendingFrame::Drawing => self.graphics_probe_in_flight(),
            PendingFrame::Open { since_ms } => {
                let now = self.runtime_kitty_clock.now_ms();
                now.saturating_sub(since_ms) < PENDING_FRAME_WINDOW_MS
                    && !self.renders_kitty_graphics()
            }
        }
    }

    /// Whether the next frame is laid out for pictures: they are drawn, or a terminal known to
    /// draw them is still proving it, so that its page is laid out once. Any other terminal keeps
    /// the cell layout until the proof. Opens the pending window with the first frame. This
    /// decides `pixel:` and `cell:`, and matches the route the host is told.
    pub(crate) fn lays_out_for_pictures(&self) -> bool {
        self.previews_pictures
            || self.draws_pictures()
            || (self.places_pictures() && self.graphics_pending_window() && self.expects_pictures)
    }

    /// Records that a frame left its fallbacks blank: the host repaints when the window ends.
    pub(crate) fn note_pending_fallbacks_hidden(&self) {
        self.pending_hid_fallbacks.set(true);
    }

    /// What the host is told about the proof, and with it how the next frame is laid out:
    /// `pending` while frames are laid out for graphics ahead of it (a picture terminal only), `holding` before the first
    /// frame while the graphics questions are out, `cells` once it settled on cells, else `open`.
    pub(crate) fn graphics_proof(&self) -> &'static str {
        // Where no picture can be placed, frames are cells whatever a proof says.
        if !self.places_pictures() {
            return "cells";
        }
        if !self.renders_kitty_graphics() {
            match self.pending_frame.get() {
                PendingFrame::Drawing | PendingFrame::Open { .. } if self.expects_pictures => {
                    return "pending";
                }
                PendingFrame::Unclaimed
                    if self.painted_route.is_none() && self.graphics_probe_in_flight() =>
                {
                    return "holding";
                }
                _ => {}
            }
        }
        if self.settled_on_cells() { "cells" } else { "open" }
    }

    /// Time until the pending window ends, once the first frame is written.
    pub(crate) fn pending_frame_deadline(&self) -> Option<Duration> {
        let PendingFrame::Open { since_ms } = self.pending_frame.get() else { return None };
        let due = since_ms.saturating_add(PENDING_FRAME_WINDOW_MS);
        Some(Duration::from_millis(due.saturating_sub(self.runtime_kitty_clock.now_ms())))
    }

    /// Ends the pending window once graphics are proven or the window passed. After a window
    /// that hid fallbacks without a proof, the generation moves so the host repaints them; a
    /// proof moves the render backend instead. Returns whether the window ended, which changes
    /// the observation.
    pub(crate) fn settle_pending_frame(&mut self) -> bool {
        let proven = self.renders_kitty_graphics();
        let ended = match self.pending_frame.get() {
            PendingFrame::Unclaimed | PendingFrame::Settled => return false,
            PendingFrame::Drawing => !self.graphics_probe_in_flight(),
            PendingFrame::Open { since_ms } => {
                let elapsed = self.runtime_kitty_clock.now_ms().saturating_sub(since_ms);
                elapsed >= PENDING_FRAME_WINDOW_MS
            }
        };
        if !proven && !ended {
            return false;
        }
        self.pending_frame.set(PendingFrame::Settled);
        if self.pending_hid_fallbacks.replace(false) && !proven {
            self.graphics_reupload_generation += 1;
        }
        true
    }

    /// The default foreground and background the terminal reported.
    pub(crate) const fn default_colors(&self) -> (Option<[u8; 3]>, Option<[u8; 3]>) {
        (self.identity.default_foreground(), self.identity.default_background())
    }

    /// The cell size the terminal answered to the XTWINOPS geometry probe, independent of Kitty
    /// admission, else the one its window size report implies, so layout without graphics has the
    /// same proportions as layout with them. `None` until one of them has been observed.
    pub(crate) fn observed_cell_pixels(&self) -> Option<sytui_engine::PixelDimensions> {
        let answered = match self.geometry_probe.as_ref() {
            Some(probe) => probe.cell_dimensions(),
            None => self
                .trusted_graphics_evidence()
                .and_then(|evidence| evidence.geometry.observed.cell_dimensions),
        };
        let (width, height) = if let Some(cell) = answered {
            (cell.width, cell.height)
        } else {
            let report = self.window_report()?;
            (
                u32::from(report.width.checked_div(report.columns)?),
                u32::from(report.height.checked_div(report.rows)?),
            )
        };
        sytui_engine::PixelDimensions::try_new(width, height).ok()
    }

    pub(crate) fn trusted_graphics_geometry(&self) -> Option<KittyFrameGeometry> {
        let evidence = self.trusted_graphics_evidence()?;
        let generation = self.probe_generation();
        let size = self.session_size();
        let cell = evidence.geometry.observed.cell_dimensions?;
        let window = evidence.geometry.observed.window_pixels?;
        Some(KittyFrameGeometry {
            session_generation: generation.session(),
            route_generation: generation.route().to_owned(),
            resize_generation: evidence.resize_generation,
            columns: size.columns,
            rows: size.rows,
            cell_width: cell.width,
            cell_height: cell.height,
            window_width: window.width,
            window_height: window.height,
        })
    }

    /// Geometry of the layout viewport: the terminal, or the split footer's region of it.
    pub(crate) fn layout_graphics_geometry(&self) -> Option<KittyFrameGeometry> {
        if !self.places_pictures() || self.top_row().is_none() {
            return None;
        }
        let mut geometry = self.trusted_graphics_geometry()?;
        if let Some((rows, _)) = self.footer_region() {
            geometry.rows = rows;
            geometry.window_height = u32::from(rows).checked_mul(geometry.cell_height)?;
        }
        Some(geometry)
    }

    pub(crate) fn vector_graphics_evidence(&self) -> Option<NativeVectorGraphicsEvidence> {
        if self.graphics_evidence_closed {
            return None;
        }
        #[cfg(test)]
        if self.is_headless() && !self.test_graphics {
            return None;
        }
        #[cfg(not(test))]
        if self.is_headless() {
            return None;
        }

        // A terminal that draws cells gives the host no pixel geometry to lay out for.
        if !self.draws_pictures() {
            return None;
        }

        let witness = self.host_route_witness.as_ref()?;
        let evidence = self.trusted_graphics_evidence()?;
        if evidence.host_route_witness.as_ref() != Some(witness) {
            return None;
        }
        let generation = self.probe_generation();
        Some(NativeVectorGraphicsEvidence {
            route: witness.route.clone(),
            route_generation: witness.route_generation.clone(),
            epoch: witness.epoch.clone(),
            native_session_generation: generation.session().to_string(),
            native_route_generation: generation.route().to_owned(),
            resize_generation: evidence.resize_generation.to_string(),
        })
    }

    #[cfg(test)]
    #[expect(
        clippy::too_many_arguments,
        reason = "The test-only evidence fixture spells out the complete trusted geometry witness."
    )]
    pub(crate) fn install_trusted_graphics_for_test(
        &mut self,
        session_generation: u64,
        route_generation: &str,
        columns: u16,
        rows: u16,
        cell_width: u32,
        cell_height: u32,
        window_width: u32,
        window_height: u32,
    ) -> BindingResult<()> {
        self.graphics_route = NativeGraphicsRoute::Direct;
        let generation =
            sytui_terminal::ProbeGeneration::new(session_generation, route_generation.to_owned())
                .map_err(|cause| {
                BindingError::invalid_input("test graphics generation is invalid")
                    .with_source(&cause)
            })?;
        self.reconnect_test_probes(generation.clone())?;
        let mut geometry = TerminalTextGeometryCapabilities::new(session_generation);
        geometry
            .observe_cell_dimensions(sytui_terminal::CellDimensions::new(cell_width, cell_height));
        geometry
            .observe_window_pixels(sytui_terminal::WindowPixels::new(window_width, window_height));
        #[expect(
            clippy::let_underscore_must_use,
            reason = "a rejected or redundant update leaves the owner state unchanged by contract"
        )]
        let _ = geometry.reconcile_with_size(TerminalSize::new(columns, rows));
        let evidence = sytui_terminal::CapabilityEvidenceRecord::new(
            sytui_terminal::CapabilityEvidence::Supported,
            sytui_terminal::CapabilityEvidenceSource::ProbeReply,
            sytui_terminal::CapabilityConfidence::Confirmed,
            session_generation,
            1,
        );
        let route = self.graphics_route.evidence(session_generation);
        let mut graphics = KittyProbeCapabilities::supported(generation.clone(), route);
        graphics.encoding =
            sytui_terminal::GraphicsCapabilityProfile::partial(generation.session());
        graphics.static_profile = KittyStaticFeature::ALL
            .into_iter()
            .fold(sytui_terminal::KittyStaticProfile::unknown(generation), |profile, feature| {
                profile.with_evidence(feature, evidence)
            });
        // Test plans use resize generation one.
        self.resize_generation = 1;
        self.trusted_graphics = Some(TrustedGraphicsEvidence {
            geometry,
            graphics,
            resize_generation: 1,
            host_route_witness: self.host_route_witness.clone(),
        });
        Ok(())
    }

    #[cfg(test)]
    pub(crate) const fn set_pixels_for_test(&mut self, pixels: crate::config::PixelSettings) {
        self.pixels = pixels;
    }

    /// A terminal whose capability queries were answered but whose placement was never proven.
    #[cfg(test)]
    pub(crate) fn drop_static_proof_for_test(&mut self) {
        if let Some(evidence) = &mut self.trusted_graphics {
            evidence.graphics.static_profile =
                sytui_terminal::KittyStaticProfile::unknown(evidence.graphics.generation.clone());
        }
    }

    #[cfg(test)]
    pub(crate) fn enable_trusted_graphics_for_worker(&mut self) -> BindingResult<()> {
        self.test_graphics = true;
        let generation = sytui_terminal::ProbeGeneration::new(7, "kitty").map_err(|cause| {
            BindingError::invalid_input("test graphics generation is invalid").with_source(&cause)
        })?;
        self.reconnect_test_probes(generation)?;
        self.refresh_trusted_graphics_for_worker()
    }

    #[cfg(test)]
    pub(crate) fn refresh_trusted_graphics_for_worker(&mut self) -> BindingResult<()> {
        self.graphics_route = NativeGraphicsRoute::Direct;
        self.reconnect_test_probes(self.probe_generation())?;
        self.install_graphics_evidence(
            sytui_terminal::CellDimensions::new(8, 16),
            sytui_terminal::CapabilityEvidenceSource::ProbeReply,
        );
        Ok(())
    }

    #[cfg(test)]
    fn reconnect_test_probes(
        &mut self,
        generation: sytui_terminal::ProbeGeneration,
    ) -> BindingResult<()> {
        let at_ms = self.runtime_kitty_clock.now_ms();
        let reconnected = match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => {
                session.reconnect_probes(generation, at_ms)
            }
            NativeTerminalBackend::Injected { session, .. } => {
                session.reconnect_probes(generation, at_ms)
            }
        };
        reconnected.map(|_| ()).map_err(|error| {
            BindingError::invalid_state(format!("test graphics generation failed: {error}"))
        })
    }

    /// Install Kitty evidence for the tmux opt-in route from the user's
    /// declaration and the terminal's size report, without any probe: tmux
    /// types a reply into the focused pane, which may be another program's.
    pub(super) fn install_declared_graphics(&mut self) {
        if self.graphics_route != NativeGraphicsRoute::TmuxKitty || self.graphics_evidence_closed {
            return;
        }
        if self.await_tmux_name() {
            return;
        }
        let cell = declared_cell_dimensions(self.session_size());
        self.install_graphics_evidence(
            cell,
            sytui_terminal::CapabilityEvidenceSource::Configuration,
        );
    }

    /// Trust Kitty graphics and the cell geometry for the current generation.
    pub(super) fn install_graphics_evidence(
        &mut self,
        cell: sytui_terminal::CellDimensions,
        source: sytui_terminal::CapabilityEvidenceSource,
    ) {
        let generation = self.probe_generation();
        let size = self.session_size();
        let mut geometry = TerminalTextGeometryCapabilities::new(generation.session());
        geometry.observe_cell_dimensions(cell);
        geometry.observe_window_pixels(sytui_terminal::WindowPixels::new(
            u32::from(size.columns).saturating_mul(cell.width),
            u32::from(size.rows).saturating_mul(cell.height),
        ));
        #[expect(
            clippy::let_underscore_must_use,
            reason = "a rejected or redundant update leaves the owner state unchanged by contract"
        )]
        let _ = geometry.reconcile_with_size(size);
        let evidence = sytui_terminal::CapabilityEvidenceRecord::new(
            sytui_terminal::CapabilityEvidence::Supported,
            source,
            sytui_terminal::CapabilityConfidence::Confirmed,
            generation.session(),
            1,
        );
        let route = self.graphics_route.evidence(generation.session());
        let mut graphics = KittyProbeCapabilities::supported(generation.clone(), route);
        graphics.static_profile = KittyStaticFeature::ALL.into_iter().fold(
            sytui_terminal::KittyStaticProfile::unknown(generation.clone()),
            |profile, feature| profile.with_evidence(feature, evidence),
        );
        graphics.encoding =
            sytui_terminal::GraphicsCapabilityProfile::partial(generation.session());
        graphics.composition =
            sytui_terminal::CompositionCapabilities::supported(generation.session());
        self.trusted_graphics = Some(TrustedGraphicsEvidence {
            geometry,
            graphics,
            resize_generation: self.resize_generation,
            host_route_witness: self.host_route_witness.clone(),
        });
    }

    pub(crate) fn is_headless(&self) -> bool {
        matches!(&self.backend, NativeTerminalBackend::Injected { .. })
    }

    pub(crate) fn has_graphics_state(&self) -> bool {
        self.graphics.has_state() || self.graphics_cleanup.is_some()
    }

    pub(super) fn reserve_graphics_upload(&mut self) -> BindingResult<()> {
        let next = self.graphics_uploads_in_flight.checked_add(1).ok_or_else(|| {
            BindingError::invalid_state("native graphics upload count overflowed")
        })?;
        if next > MAX_KITTY_IN_FLIGHT_UPLOADS {
            return Err(BindingError::invalid_state(
                "native graphics in-flight upload budget exceeded",
            ));
        }
        self.graphics_uploads_in_flight = next;
        Ok(())
    }

    pub(super) fn release_graphics_upload(&mut self) {
        self.graphics_uploads_in_flight = self.graphics_uploads_in_flight.saturating_sub(1);
    }

    pub(crate) fn commit_cell_bytes(&mut self, cell_bytes: &[u8]) {
        self.graphics.commit_cell_bytes(cell_bytes);
    }
}
