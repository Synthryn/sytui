use std::time::Instant;

use sytui_engine::{FramePhase, FramePhaseNanos, PixelCacheStats};

#[cfg(feature = "napi")]
use super::super::MonotonicClock;

/// The session's engine motion clock: one monotonic origin, plus a test-only frozen reading
/// that only an explicit advance moves.
#[derive(Clone, Debug)]
pub(crate) struct SessionMotionClock {
    origin: Instant,
    frozen_micros: Option<u64>,
}

impl SessionMotionClock {
    #[expect(
        clippy::disallowed_methods,
        reason = "The engine motion clock needs one process-local monotonic origin."
    )]
    pub(crate) fn new() -> Self {
        Self { origin: Instant::now(), frozen_micros: None }
    }

    pub(crate) fn now_micros(&self) -> u64 {
        self.frozen_micros.unwrap_or_else(|| self.real_micros())
    }

    fn real_micros(&self) -> u64 {
        u64::try_from(self.origin.elapsed().as_micros()).unwrap_or(u64::MAX)
    }

    /// Freeze the clock at its current reading and move it forward by `delta_micros`.
    pub(crate) fn advance(&mut self, delta_micros: u64) {
        self.frozen_micros = Some(self.now_micros().saturating_add(delta_micros));
    }
}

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

/// Process-local monotonic clock used only by the standalone native test helper.
///
/// The same origin is shared by admission, worker publication, and
/// observation so reported intervals never subtract unrelated clocks.
#[derive(Clone, Debug)]
pub struct NativeReadyPublicationClock {
    pub(crate) origin: Instant,
}

impl NativeReadyPublicationClock {
    #[expect(
        clippy::disallowed_methods,
        reason = "The standalone readiness probe owns one process-monotonic timing origin."
    )]
    pub(crate) fn new() -> Self {
        Self { origin: Instant::now() }
    }

    /// Return elapsed microseconds from this probe's shared monotonic origin.
    #[must_use]
    pub fn now_micros(&self) -> u64 {
        u64::try_from(self.origin.elapsed().as_micros()).unwrap_or(u64::MAX)
    }
}

/// Fixed-size worker completion evidence: elapsed microseconds per commit phase, the bytes the
/// frame wrote and how the pixel caches were used.
///
/// The phases come from one engine frame-phase trace with a single active
/// phase at a time, so they partition the measured worker commit path: no
/// interval is counted twice. Each phase is truncated to whole microseconds.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct NativeWorkerCompletionReceipt {
    /// Style-state evidence and the accepted mutation batch.
    pub apply_micros: u64,
    /// Resolving retained style into the frame's paint list.
    pub style_micros: u64,
    /// Layout solve, interaction geometry, and hit regions.
    pub layout_micros: u64,
    /// Graphics planning and lowering paint to the composed screen.
    pub composition_micros: u64,
    /// Selection overlay and the screen diff against the previous frame.
    pub damage_micros: u64,
    /// ANSI encoding and the terminal write.
    pub output_micros: u64,
    /// Event, applied-frame, and observable assembly with resident accounting.
    pub receipt_micros: u64,
    /// Output-queue waits, publication, and ready signaling.
    pub scheduling_micros: u64,
    /// Bytes this commit's frame sent to the terminal.
    pub output_bytes: u64,
    /// Pixel cache counters since the session started, read after this frame.
    pub caches: PixelCacheStats,
}

impl NativeWorkerCompletionReceipt {
    /// The same frame with the phase durations of `nanos`.
    pub(crate) fn with_phases(self, nanos: FramePhaseNanos) -> Self {
        let micros = |phase| nanos.get(phase) / 1_000;
        Self {
            apply_micros: micros(FramePhase::Apply),
            style_micros: micros(FramePhase::Style),
            layout_micros: micros(FramePhase::Layout),
            composition_micros: micros(FramePhase::Composition),
            damage_micros: micros(FramePhase::Damage),
            output_micros: micros(FramePhase::Output),
            receipt_micros: micros(FramePhase::Receipt),
            scheduling_micros: micros(FramePhase::Scheduling),
            ..self
        }
    }

    /// Return the sum of the fixed, non-overlapping phase durations.
    #[must_use]
    pub fn total_micros(self) -> u64 {
        [
            self.apply_micros,
            self.style_micros,
            self.layout_micros,
            self.composition_micros,
            self.damage_micros,
            self.output_micros,
            self.receipt_micros,
            self.scheduling_micros,
        ]
        .into_iter()
        .fold(0_u64, u64::saturating_add)
    }
}
