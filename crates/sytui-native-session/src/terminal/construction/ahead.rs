//! Questions written together before their turn, so a start over a slow link takes one round trip.

use std::collections::VecDeque;

use sytui_terminal::{KittyProbeRequest, KittyProbeStatus, SynchronizedOutputProbe};

use super::{
    Arc, BindingError, BindingResult, DEVICE_ATTRIBUTES_QUERY, GeometryProbeKind, GraphicsEncoding,
    KittyFrameEnvelope, NativeTerminal, ProbeGeneration,
};

/// The questions already on the wire whose probes have not started. The coordinator still runs one
/// probe at a time: answers come in order, so each probe starts before its answer is read.
#[derive(Debug, Default)]
pub(in crate::terminal) struct AskedAhead {
    queries: VecDeque<Vec<u8>>,
    /// The prepared request of the current graphics probe, which can be prepared only once.
    kitty: Option<KittyProbeRequest>,
}

impl AskedAhead {
    /// An answer went missing, so the later ones may have passed unheard: ask those again.
    pub(super) fn ask_again(&mut self) {
        self.queries.clear();
    }

    pub(super) fn take_kitty_request(&mut self) -> Option<KittyProbeRequest> {
        self.kitty.take()
    }

    /// Whether `query` is the next one on the wire, so that it must not be written again.
    pub(super) fn holds(&mut self, query: &[u8]) -> bool {
        if self.queries.front().is_some_and(|asked| asked == query) {
            self.queries.pop_front();
            return true;
        }
        self.queries.clear();
        false
    }
}

impl NativeTerminal {
    /// Write every question that is left once the cursor is proven, in the order the probes start.
    /// Only for a terminal that answers each of them. The closing device-attributes request makes
    /// an exit wait for the answers and marks the size reports a resize makes stale.
    pub(super) fn ask_ahead(&mut self) -> BindingResult<()> {
        if !self.answers_every_question()
            || self.sync_probe.as_ref().is_some_and(SynchronizedOutputProbe::is_active)
        {
            return Ok(());
        }
        let unasked = self.geometry_probe.as_ref().filter(|probe| {
            probe.token(GeometryProbeKind::CellDimensions).is_none()
                && probe.token(GeometryProbeKind::WindowPixels).is_none()
        });
        let Some(submissions) = unasked.and_then(|probe| probe.submissions().ok()) else {
            return Ok(());
        };
        if self.asked_ahead.kitty.is_some()
            || !self.kitty_probe.as_ref().is_some_and(|probe| {
                probe.token().is_none() && matches!(probe.status(), KittyProbeStatus::Pending)
            })
        {
            return Ok(());
        }
        let mut queries = VecDeque::new();
        if self.sync_probe.is_some() {
            queries.push_back(SynchronizedOutputProbe::query().to_vec());
        }
        queries.extend(submissions.into_iter().map(|submission| submission.query));
        let current = self.probe_generation();
        let generation = ProbeGeneration::new(current.session(), current.route().to_owned())
            .map_err(|cause| {
                BindingError::invalid_state("native graphics probe generation is invalid")
                    .with_source(&cause)
            })?;
        // Frames carry RGBA, so its answer alone decides the route.
        let route = self.graphics_route.evidence(current.session());
        let mut kitty = Self::new_kitty_probe(route, GraphicsEncoding::RawRgba)?;
        let request = kitty.start(generation.clone()).map_err(|error| {
            BindingError::invalid_state(format!("native Kitty probe setup failed: {error}"))
        })?;
        queries.push_back(request.query.clone());
        self.kitty_probe = Some(kitty);
        self.release_static_probe();
        let mut proof = self.new_static_probe(generation)?;
        queries.extend(proof.queries_ahead());
        self.kitty_static_probe = Some(proof);

        let mut bytes = Vec::new();
        for query in &queries {
            bytes.extend_from_slice(query.strip_suffix(DEVICE_ATTRIBUTES_QUERY).unwrap_or(query));
        }
        bytes.extend_from_slice(DEVICE_ATTRIBUTES_QUERY);
        self.asked_ahead = AskedAhead { queries, kitty: Some(request) };
        let envelope = KittyFrameEnvelope::new(bytes);
        let cancel = Arc::clone(&self.cancel);
        self.write_envelope(&envelope, None, envelope.len().max(1), &cancel)?;
        self.track_da1(None);
        Ok(())
    }
}
