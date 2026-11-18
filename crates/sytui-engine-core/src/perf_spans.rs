//! Per-stage frame timing used by `benches/frame_bench.rs`.
//!
//! Spans are exclusive wall-clock accumulators on the calling thread. Without
//! the `perf-spans` feature the guard is zero-sized and no clock is read.

/// Frame stages that are timed independently.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Stage {
    /// Mapping the retained tree and solving layout.
    Layout,
    /// Building the paint list from retained state and layout.
    PaintBuild,
    /// Deriving the graphics plan (raster promotion, resources, damage).
    GraphicsPlan,
    /// Lowering paint to the composed cell screen.
    CellBackend,
    /// Diffing the composed screen against the previous frame.
    Diff,
    /// Encoding the diff as ANSI bytes.
    Ansi,
}

#[cfg(feature = "perf-spans")]
mod enabled {
    use std::{cell::Cell, time::Instant};

    use super::Stage;

    /// Number of timed stages.
    pub const STAGES: usize = 6;

    thread_local! {
        static NANOS: Cell<[u64; STAGES]> = const { Cell::new([0; STAGES]) };
    }

    /// Accumulated stage nanoseconds in [`Stage`] declaration order.
    pub type Timings = [u64; STAGES];

    /// Guard that adds its lifetime to one stage.
    #[derive(Debug)]
    pub struct Span {
        stage: Stage,
        started: Instant,
    }

    impl Span {
        /// Start timing `stage`; the elapsed time is added to this thread's totals on drop.
        #[expect(
            clippy::disallowed_methods,
            reason = "Stage timing is a diagnostic wall clock that never feeds frame output."
        )]
        #[must_use]
        pub fn start(stage: Stage) -> Self {
            Self { stage, started: Instant::now() }
        }
    }

    impl Drop for Span {
        fn drop(&mut self) {
            let elapsed = u64::try_from(self.started.elapsed().as_nanos()).unwrap_or(u64::MAX);
            NANOS.with(|cell| {
                let mut values = cell.get();
                let slot = &mut values[self.stage as usize];
                *slot = slot.saturating_add(elapsed);
                cell.set(values);
            });
        }
    }

    /// Return and clear the stage nanoseconds accumulated on this thread.
    #[must_use]
    pub fn take() -> Timings {
        NANOS.with(|cell| cell.replace([0; STAGES]))
    }
}

#[cfg(feature = "perf-spans")]
pub use enabled::{STAGES, Span, Timings, take};

/// Zero-cost guard used when stage timing is compiled out.
#[cfg(not(feature = "perf-spans"))]
#[derive(Debug)]
pub struct Span;

#[cfg(not(feature = "perf-spans"))]
impl Span {
    /// A span that records nothing: the `perf-spans` feature is off.
    #[inline]
    #[must_use]
    pub const fn start(_stage: Stage) -> Self {
        Self
    }
}
