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
    /// Set when each question went out with its own DA1 request: the number of the request
    /// behind the front question.
    fence: Option<u64>,
}

fn setup_failed(error: impl std::fmt::Display) -> BindingError {
    BindingError::invalid_state(format!("native Kitty probe setup failed: {error}"))
}

/// A question already written.
pub(super) struct OnTheWire {
    /// The number of the DA1 request that went out behind it, when it got its own.
    fence: Option<u64>,
}

impl AskedAhead {
    /// An answer went missing, so the later ones may have passed unheard: ask those again.
    pub(super) fn ask_again(&mut self) {
        self.queries.clear();
    }

    /// Whether a DA1 request stands behind each question, so that one left unanswered says
    /// nothing about the later ones.
    pub(super) fn is_fenced(&self) -> bool {
        self.fence.is_some()
    }

    pub(super) fn take_kitty_request(&mut self) -> Option<KittyProbeRequest> {
        self.kitty.take()
    }

    /// Whether `query` is the next one on the wire, so that it must not be written again.
    pub(super) fn take(&mut self, query: &[u8]) -> Option<OnTheWire> {
        if self.queries.front().is_some_and(|asked| asked == query) {
            self.queries.pop_front();
            let fence = self.fence;
            self.fence = fence.map(|number| number + 1);
            return Some(OnTheWire { fence });
        }
        self.queries.clear();
        None
    }
}

impl NativeTerminal {
    /// Whether `query` is already on the wire. The DA1 request written behind it then settles
    /// `settles`, as one written now would.
    pub(super) fn was_asked_ahead(
        &mut self,
        query: &[u8],
        settles: Option<sytui_terminal::ProbeToken>,
    ) -> bool {
        let Some(OnTheWire { fence }) = self.asked_ahead.take(query) else { return false };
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

    /// Write every question that is left once the cursor is proven, in the order the probes start.
    /// A terminal that answers every question gets a single device-attributes request at the end,
    /// which makes an exit wait for the answers and marks the size reports a resize makes stale;
    /// any other gets one behind each question.
    pub(super) fn ask_ahead(&mut self) -> BindingResult<()> {
        let every = self.answers_every_question();
        let graphics = every || self.identity.speaks_graphics();
        // tmux and the Windows console host answer DA1 themselves, ahead of the terminal. Any
        // other that draws no pictures must have answered one before its questions go together.
        let fenced = !every
            && !self.behind_tmux
            && !cfg!(windows)
            && (graphics || self.identity.device_attributes().is_some());
        if !(every || fenced)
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
        let request = if graphics {
            // Frames carry RGBA, so its answer alone decides the route.
            let route = self.graphics_route.evidence(current.session());
            let mut kitty = Self::new_kitty_probe(route, GraphicsEncoding::RawRgba)?;
            let request = kitty.start(generation.clone()).map_err(setup_failed)?;
            queries.push_back(request.query.clone());
            self.kitty_probe = Some(kitty);
            self.release_static_probe();
            let mut proof = self.new_static_probe(generation)?;
            queries.extend(proof.queries_ahead());
            self.kitty_static_probe = Some(proof);
            request
        } else {
            // It gets the one graphics question it would be asked in turn.
            let Some(kitty) = self.kitty_probe.as_mut() else { return Ok(()) };
            let request = kitty.start(generation).map_err(setup_failed)?;
            queries.push_back(request.query.clone());
            request
        };

        let mut bytes = Vec::new();
        for query in &queries {
            bytes.extend_from_slice(query.strip_suffix(DEVICE_ATTRIBUTES_QUERY).unwrap_or(query));
            if fenced {
                bytes.extend_from_slice(DEVICE_ATTRIBUTES_QUERY);
            }
        }
        if !fenced {
            bytes.extend_from_slice(DEVICE_ATTRIBUTES_QUERY);
        }
        let requests = if fenced { queries.len() } else { 1 };
        let fence = fenced.then_some(self.da1_requests_sent);
        self.asked_ahead = AskedAhead { queries, kitty: Some(request), fence };
        let envelope = KittyFrameEnvelope::new(bytes);
        let cancel = Arc::clone(&self.cancel);
        self.write_envelope(&envelope, None, envelope.len().max(1), &cancel)?;
        for _ in 0..requests {
            self.track_da1(None);
        }
        Ok(())
    }
}
