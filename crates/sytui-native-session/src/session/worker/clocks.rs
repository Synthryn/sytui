use std::time::Instant;

#[cfg(feature = "napi")]
use super::super::MonotonicClock;

#[derive(Clone, Debug)]
#[cfg(feature = "napi")]
pub(crate) struct NativeMotionClock {
    pub(crate) origin: Instant,
}

#[cfg(feature = "napi")]
impl NativeMotionClock {
    #[expect(
        clippy::disallowed_methods,
        reason = "The native motion owner needs one process-local monotonic origin."
    )]
    pub(crate) fn new() -> Self {
        Self { origin: Instant::now() }
    }
}

#[cfg(feature = "napi")]
impl MonotonicClock for NativeMotionClock {
    fn now_micros(&self) -> u64 {
        u64::try_from(self.origin.elapsed().as_micros()).unwrap_or(u64::MAX)
    }
}

/// Process-local monotonic clock used only by the standalone native test
/// helper. The same origin is shared by admission, worker publication, and
/// observation so reported intervals never subtract unrelated clocks.
#[cfg(feature = "standalone")]
#[derive(Clone, Debug)]
pub struct NativeReadyPublicationClock {
    pub(crate) origin: Instant,
}

#[cfg(feature = "standalone")]
impl NativeReadyPublicationClock {
    #[expect(
        clippy::disallowed_methods,
        reason = "The standalone readiness probe owns one process-monotonic timing origin."
    )]
    pub(crate) fn new() -> Self {
        Self { origin: Instant::now() }
    }

    /// Return elapsed microseconds from this probe's shared monotonic origin.
    pub fn now_micros(&self) -> u64 {
        u64::try_from(self.origin.elapsed().as_micros()).unwrap_or(u64::MAX)
    }
}

/// Fixed-size worker completion evidence used only by the standalone helper.
///
/// Every duration is measured from the readiness probe's shared monotonic
/// clock. The phases are recorded sequentially, so their sum is a bounded
/// non-overlapping witness for the worker's accepted-completion path.
#[cfg(feature = "standalone")]
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct NativeWorkerCompletionReceipt {
    /// Accepted mutation processing before style and layout work.
    pub accepted_mutation_micros: u64,
    /// Style-state resolution, layout, and interaction geometry work.
    pub style_layout_micros: u64,
    /// Frame composition, damage calculation, and terminal output work.
    pub composition_damage_output_micros: u64,
    /// Completion/output queue capacity waits and publication.
    pub queue_publication_micros: u64,
    /// Ready-edge calculation and wake signaling.
    pub ready_signaling_micros: u64,
}

#[cfg(feature = "standalone")]
impl NativeWorkerCompletionReceipt {
    /// Return the sum of the fixed, non-overlapping phase durations.
    #[must_use]
    pub fn total_micros(self) -> u64 {
        self.accepted_mutation_micros
            .saturating_add(self.style_layout_micros)
            .saturating_add(self.composition_damage_output_micros)
            .saturating_add(self.queue_publication_micros)
            .saturating_add(self.ready_signaling_micros)
    }
}

#[cfg(feature = "standalone")]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum NativeWorkerCompletionPhase {
    AcceptedMutation,
    StyleLayout,
    CompositionDamageOutput,
    QueuePublication,
    ReadySignaling,
}

#[cfg(feature = "standalone")]
#[derive(Clone, Debug)]
pub(crate) struct NativeWorkerCompletionRecorder {
    pub(crate) clock: NativeReadyPublicationClock,
    pub(crate) receipt: NativeWorkerCompletionReceipt,
    pub(crate) active: Option<(NativeWorkerCompletionPhase, u64)>,
}

#[cfg(feature = "standalone")]
impl NativeWorkerCompletionRecorder {
    pub(crate) fn new(clock: NativeReadyPublicationClock) -> Self {
        Self { clock, receipt: NativeWorkerCompletionReceipt::default(), active: None }
    }

    pub(crate) fn start(&mut self, phase: NativeWorkerCompletionPhase) {
        if self.active.is_none() {
            self.active = Some((phase, self.clock.now_micros()));
        }
    }

    pub(crate) fn snapshot(&self) -> NativeWorkerCompletionReceipt {
        self.receipt
    }

    pub(crate) fn finish(&mut self, phase: NativeWorkerCompletionPhase) {
        let Some((active, started)) = self.active else { return };
        if active != phase {
            return;
        }
        self.active = None;
        let elapsed = self.clock.now_micros().saturating_sub(started);
        let duration = self.duration_mut(phase);
        *duration = duration.saturating_add(elapsed);
    }

    pub(crate) fn duration_mut(&mut self, phase: NativeWorkerCompletionPhase) -> &mut u64 {
        match phase {
            NativeWorkerCompletionPhase::AcceptedMutation => {
                &mut self.receipt.accepted_mutation_micros
            }
            NativeWorkerCompletionPhase::StyleLayout => &mut self.receipt.style_layout_micros,
            NativeWorkerCompletionPhase::CompositionDamageOutput => {
                &mut self.receipt.composition_damage_output_micros
            }
            NativeWorkerCompletionPhase::QueuePublication => {
                &mut self.receipt.queue_publication_micros
            }
            NativeWorkerCompletionPhase::ReadySignaling => &mut self.receipt.ready_signaling_micros,
        }
    }
}
