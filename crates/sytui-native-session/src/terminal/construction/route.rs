//! The drawing route: what the startup probes have proved so far, and the evidence it rests on.

use super::{
    CapabilityEvidence, CompositionFeature, GeometryProbeKind, GraphicsEncoding, NativeTerminal,
    TrustedGraphicsEvidence,
};

impl NativeTerminal {
    /// Whether a reply is still due that a resize to the same size must not fence off.
    pub(crate) fn startup_probe_in_flight(&self) -> bool {
        self.sync_probe.is_some() || self.graphics_probe_in_flight()
    }

    /// Whether startup can still prove the pixel route.
    pub(crate) fn graphics_probe_in_flight(&self) -> bool {
        !self.renders_kitty_graphics()
            && (self.awaits_tmux_name()
                || self.cursor_probe_in_flight()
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

    /// Whether the first frame may leave its cell fallbacks blank for the startup probes: only on a
    /// local terminal, where they answer within a frame. Over SSH the answer costs a round trip,
    /// so the fallbacks draw at once.
    pub(crate) fn graphics_hold_allowed(&self) -> bool {
        matches!(self.graphics_route, crate::terminal::NativeGraphicsRoute::Direct)
    }

    /// Whether the first commit still waits for the startup probes, so that the screen is painted
    /// once, also over SSH: at most [`Self::first_frame_hold_ms`] from the first time it asked.
    pub(crate) fn holds_first_frame(&self) -> bool {
        let waits = match self.graphics_route {
            crate::terminal::NativeGraphicsRoute::Direct
            | crate::terminal::NativeGraphicsRoute::Ssh => self.startup_probe_in_flight(),
            _ => self.awaits_tmux_name(),
        };
        if self.painted_route.is_some() || !waits {
            return false;
        }
        let now = self.runtime_kitty_clock.now_ms();
        let since = self.first_frame_held_ms.get().unwrap_or(now);
        self.first_frame_held_ms.set(Some(since));
        now.saturating_sub(since) < self.first_frame_hold_ms()
    }

    /// Four round trips of the slowest reply so far: the cursor, the batch and the proof's stages.
    fn first_frame_hold_ms(&self) -> u64 {
        let unmeasured = self.probe_round_trip_ms == 0
            && self.graphics_route == crate::terminal::NativeGraphicsRoute::Ssh;
        let base = if unmeasured {
            super::super::UNMEASURED_SSH_HOLD_MS
        } else {
            super::super::FIRST_FRAME_HOLD_MS
        };
        base.max(self.probe_round_trip_ms.saturating_mul(4))
            .min(super::super::MAX_FIRST_FRAME_HOLD_MS)
    }

    /// Whether the static proof's image sits on the terminal between its transmission and its
    /// cleanup; a screen clear in that window frees it before the proof's later stages use it.
    pub(crate) fn static_probe_image_resident(&self) -> bool {
        self.kitty_static_probe
            .as_ref()
            .is_some_and(|probe| probe.image_resident() && !probe.is_finished())
    }

    pub(crate) fn update_trusted_graphics(&mut self) {
        let was_trusted = self.trusted_graphics.is_some();
        if !self.trusts_carried_proof() {
            self.trusted_graphics = self.resolve_trusted_graphics();
        }
        // Losing graphics evidence only invalidates positioned output that graphics proved;
        // a cursor challenge proves absolute addressing independently, and this runs on every
        // input record, so clearing it here repainted the whole screen after every keystroke.
        // A frame the host's route admitted before any proof stays complete, so only losing
        // evidence clears it, not the lack of any.
        if was_trusted && self.trusted_graphics.is_none() && !self.has_current_cursor_proof() {
            self.positioned_output_committed = None;
        }
        self.log_route_change();
    }

    /// One record each time the drawing route changes: which route the session is on and how
    /// far the startup proof got. Environment and probe outcomes only, no application content.
    pub(in super::super) fn log_route_change(&mut self) {
        let evidence = |state| match state {
            CapabilityEvidence::Supported => "supported",
            CapabilityEvidence::Unsupported => "unsupported",
            CapabilityEvidence::Unknown => "unknown",
        };
        let graphics = if self.renders_kitty_graphics() { "kitty" } else { "cells" };
        let temp_file = self
            .kitty_static_probe
            .as_ref()
            .map_or("unknown", |probe| evidence(probe.temp_file().state));
        let frame_edit = self
            .kitty_static_probe
            .as_ref()
            .map_or("unknown", |probe| evidence(probe.frame_edit().state));
        let route = (graphics, temp_file, frame_edit);
        if self.logged_route == Some(route) {
            return;
        }
        self.logged_route = Some(route);
        tracing::info!(
            event = "sytui.terminal.route",
            graphics,
            environment = self.graphics_route.generation_name(),
            temp_file,
            frame_edit,
            resize_generation = self.resize_generation
        );
    }

    pub(super) fn resolve_trusted_graphics(&self) -> Option<TrustedGraphicsEvidence> {
        let geometry = self.geometry_probe.as_ref()?;
        let kitty = self.kitty_probe.as_ref()?;
        let graphics = kitty.status().capabilities().cloned()?;
        if !geometry.supports_compositing()
            || !graphics.supports_media()
            || !graphics.supports_rgba()
        {
            return None;
        }
        let mut graphics = match self.kitty_static_probe.as_ref() {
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
                graphics.frame_edit = probe.frame_edit();
                graphics
            }
            _ => graphics,
        };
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
}
