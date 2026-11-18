//! Opt-in frame diagnostics: phase timing and a bounded frame-producer record.
//!
//! Both facilities are disarmed by default. A disarmed engine performs one
//! `Option` check per boundary, reads no clock, and allocates nothing. Armed
//! records are fixed-size `Copy` values with no heap ownership, so they never
//! grow with the scene.

use std::time::Instant;

use crate::{
    AnsiFrame, CommittedFrame, FrameDiff, LayoutWorkStats, ScreenBuffer,
    render::{CompactStyleClass, compact_style_class},
};

/// Number of frame phases the trace splits a commit into.
pub const FRAME_PHASE_COUNT: usize = 8;

/// One non-overlapping phase of a committed frame.
///
/// A phase runs from the boundary that enters it until the next boundary, so
/// the phases partition the measured path: no interval is counted twice and
/// none is dropped between two boundaries.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum FramePhase {
    /// Style-state evidence and the accepted mutation batch.
    Apply,
    /// Resolving retained style into the frame's paint list.
    Style,
    /// Layout solve, interaction geometry, and hit regions.
    Layout,
    /// Graphics planning and lowering paint to the composed screen.
    Composition,
    /// Selection overlay and the screen diff against the previous frame.
    Damage,
    /// ANSI encoding and the terminal write.
    Output,
    /// Event, applied-frame, and observable assembly with resident accounting.
    Receipt,
    /// Output-queue waits, publication, and ready signaling.
    Scheduling,
}

impl FramePhase {
    /// Every phase in receipt order.
    pub const ALL: [Self; FRAME_PHASE_COUNT] = [
        Self::Apply,
        Self::Style,
        Self::Layout,
        Self::Composition,
        Self::Damage,
        Self::Output,
        Self::Receipt,
        Self::Scheduling,
    ];

    /// Stable lowercase code for reports.
    #[must_use]
    pub const fn code(self) -> &'static str {
        match self {
            Self::Apply => "apply",
            Self::Style => "style",
            Self::Layout => "layout",
            Self::Composition => "composition",
            Self::Damage => "damage",
            Self::Output => "output",
            Self::Receipt => "receipt",
            Self::Scheduling => "scheduling",
        }
    }

    const fn index(self) -> usize {
        self as usize
    }
}

/// Elapsed nanoseconds per phase for one commit.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct FramePhaseNanos([u64; FRAME_PHASE_COUNT]);

impl FramePhaseNanos {
    /// Return the time charged to `phase`.
    #[must_use]
    pub const fn get(&self, phase: FramePhase) -> u64 {
        self.0[phase.index()]
    }

    /// Return the sum of all phases.
    #[must_use]
    pub fn total(&self) -> u64 {
        self.0.iter().fold(0_u64, |total, nanos| total.saturating_add(*nanos))
    }
}

/// A running phase trace: one active phase and the time charged so far.
///
/// Exactly one phase is active at a time and a boundary reads the clock once,
/// so the charged intervals cannot overlap.
#[derive(Clone, Copy, Debug)]
pub struct FramePhaseTrace {
    nanos: FramePhaseNanos,
    active: FramePhase,
    since: Instant,
}

impl FramePhaseTrace {
    /// Begin a trace with `phase` active.
    #[must_use]
    pub fn start(phase: FramePhase) -> Self {
        Self::start_at(phase, now())
    }

    fn start_at(phase: FramePhase, now: Instant) -> Self {
        Self { nanos: FramePhaseNanos::default(), active: phase, since: now }
    }

    fn charge(&mut self, now: Instant) {
        let elapsed =
            u64::try_from(now.saturating_duration_since(self.since).as_nanos()).unwrap_or(u64::MAX);
        let slot = &mut self.nanos.0[self.active.index()];
        *slot = slot.saturating_add(elapsed);
        self.since = now;
    }

    /// Charge the active phase up to now and make `phase` active.
    pub fn enter(&mut self, phase: FramePhase) {
        self.enter_at(phase, now());
    }

    fn enter_at(&mut self, phase: FramePhase, now: Instant) {
        self.charge(now);
        self.active = phase;
    }

    /// Charge the active phase up to now and return the per-phase totals.
    #[must_use]
    pub fn finish(self) -> FramePhaseNanos {
        self.finish_at(now())
    }

    fn finish_at(mut self, now: Instant) -> FramePhaseNanos {
        self.charge(now);
        self.nanos
    }
}

#[expect(
    clippy::disallowed_methods,
    reason = "Phase tracing is an opt-in diagnostic clock that never feeds frame output."
)]
fn now() -> Instant {
    Instant::now()
}

/// Layout work done since the previous observed frame, in admitted nodes.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct FrameLayoutObservation {
    /// Layout solves accepted.
    pub solves: u64,
    /// Solves returned without traversing any placement.
    pub no_op_solves: u64,
    /// Placements visited while computing geometry.
    pub visited_nodes: u64,
    /// Placements emitted by fresh geometry.
    pub solved_nodes: u64,
    /// Placements copied from the previous retained result.
    pub reused_nodes: u64,
    /// Retained nodes lowered into the layout model.
    pub mapped_nodes: u64,
    /// Placement entries copied into returned or cached results.
    pub result_copy_nodes: u64,
    /// Placements in the layout the frame was built from.
    pub placements: u64,
}

/// How the composed screen's cells were styled, counted per cell.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct FrameCompactObservation {
    /// Cells on the composed screen.
    pub cells: u64,
    /// Cells with no style.
    pub default_cells: u64,
    /// Cells styled by a compact marker style.
    pub compact_cells: u64,
    /// Compact cells with a non-default foreground.
    pub compact_foreground_cells: u64,
    /// Compact cells with a non-default background.
    pub compact_background_cells: u64,
    /// Cells styled by a host style table entry rather than a compact style.
    pub table_cells: u64,
}

/// What the frame encoder produced for the committed diff.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct FrameEncoderObservation {
    /// Diff operations encoded.
    pub diff_operations: u64,
    /// ANSI bytes produced.
    pub ansi_bytes: u64,
    /// Display-text spans in the ANSI output.
    pub ansi_spans: u64,
    /// Whether the diff changed nothing.
    pub noop: bool,
}

/// Bounded, redacted producer observations for one committed frame.
///
/// Counts only: no text, style values, paths, or bytes of the frame.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct FrameProducerInspection {
    /// Retained revision the frame was built from.
    pub scene_revision: u64,
    /// Screen columns.
    pub columns: u32,
    /// Screen rows.
    pub rows: u32,
    /// Layout work since the previous observed frame.
    pub layout: FrameLayoutObservation,
    /// Compact style decisions across the composed screen.
    pub compact: FrameCompactObservation,
    /// Encoder output counts.
    pub encoder: FrameEncoderObservation,
}

/// Per-engine opt-in diagnostic state.
#[derive(Clone, Copy, Debug, Default)]
pub struct FrameDiagnostics {
    /// Phase timing recorder, when tracing is enabled.
    pub trace: Option<FramePhaseTrace>,
    inspection: Option<InspectionState>,
}

#[derive(Clone, Copy, Debug)]
struct InspectionState {
    layout_baseline: LayoutWorkStats,
    last: Option<FrameProducerInspection>,
}

impl FrameDiagnostics {
    /// Record entry into a frame phase when tracing is enabled.
    pub fn enter(&mut self, phase: FramePhase) {
        if let Some(trace) = self.trace.as_mut() {
            trace.enter(phase);
        }
    }

    /// Enable or disable inspection, baselining layout counters when enabling.
    pub fn set_inspection(&mut self, enabled: bool, layout: LayoutWorkStats) {
        match (enabled, self.inspection.is_some()) {
            (true, false) => {
                self.inspection = Some(InspectionState { layout_baseline: layout, last: None });
            }
            (false, true) => self.inspection = None,
            _ => {}
        }
    }

    /// Return whether inspection records are being produced.
    #[must_use]
    pub const fn inspection_enabled(&self) -> bool {
        self.inspection.is_some()
    }

    /// Return the most recent producer inspection, if any.
    #[must_use]
    pub fn last_inspection(&self) -> Option<FrameProducerInspection> {
        self.inspection.and_then(|state| state.last)
    }

    /// Record the observations for a frame that has just been committed.
    pub fn observe(&mut self, frame: &CommittedFrame, layout: LayoutWorkStats, placements: usize) {
        let Some(state) = self.inspection.as_mut() else { return };
        let observation = FrameProducerInspection {
            scene_revision: frame.revision(),
            columns: count32(frame.composite().screen().columns()),
            rows: count32(frame.composite().screen().rows()),
            layout: layout_observation(state.layout_baseline, layout, placements),
            compact: compact_observation(frame.composite().screen()),
            encoder: encoder_observation(frame.diff(), frame.ansi()),
        };
        state.layout_baseline = layout;
        state.last = Some(observation);
    }
}

fn count(value: usize) -> u64 {
    u64::try_from(value).unwrap_or(u64::MAX)
}

fn count32(value: usize) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}

fn layout_observation(
    before: LayoutWorkStats,
    after: LayoutWorkStats,
    placements: usize,
) -> FrameLayoutObservation {
    let delta = |after: usize, before: usize| count(after.saturating_sub(before));
    FrameLayoutObservation {
        solves: delta(after.solves, before.solves),
        no_op_solves: delta(after.no_op_solves, before.no_op_solves),
        visited_nodes: delta(after.visited_nodes, before.visited_nodes),
        solved_nodes: delta(after.solved_nodes, before.solved_nodes),
        reused_nodes: delta(after.reused_nodes, before.reused_nodes),
        mapped_nodes: delta(after.mapped_nodes, before.mapped_nodes),
        result_copy_nodes: delta(after.result_copy_nodes, before.result_copy_nodes),
        placements: count(placements),
    }
}

fn compact_observation(screen: &ScreenBuffer) -> FrameCompactObservation {
    let mut observation = FrameCompactObservation {
        cells: count(screen.cell_count()),
        ..FrameCompactObservation::default()
    };
    for cell in screen.cells() {
        match compact_style_class(cell.style()) {
            CompactStyleClass::Default => observation.default_cells += 1,
            CompactStyleClass::Table => observation.table_cells += 1,
            CompactStyleClass::Compact { foreground, background } => {
                observation.compact_cells += 1;
                observation.compact_foreground_cells += u64::from(foreground);
                observation.compact_background_cells += u64::from(background);
            }
        }
    }
    observation
}

fn encoder_observation(diff: &FrameDiff, ansi: &AnsiFrame) -> FrameEncoderObservation {
    FrameEncoderObservation {
        diff_operations: count(diff.operation_count()),
        ansi_bytes: count(ansi.bytes().len()),
        ansi_spans: count(ansi.spans().len()),
        noop: diff.is_noop(),
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    fn at(origin: Instant, millis: u64) -> Instant {
        origin + Duration::from_millis(millis)
    }

    #[test]
    fn a_phase_is_charged_only_while_active() {
        let origin = now();
        let mut trace = FramePhaseTrace::start_at(FramePhase::Apply, origin);
        trace.enter_at(FramePhase::Layout, at(origin, 5));
        trace.enter_at(FramePhase::Output, at(origin, 12));
        let nanos = trace.finish_at(at(origin, 14));
        assert_eq!(nanos.get(FramePhase::Apply), 5_000_000);
        assert_eq!(nanos.get(FramePhase::Layout), 7_000_000);
        assert_eq!(nanos.get(FramePhase::Output), 2_000_000);
        for phase in [
            FramePhase::Style,
            FramePhase::Composition,
            FramePhase::Damage,
            FramePhase::Receipt,
            FramePhase::Scheduling,
        ] {
            assert_eq!(nanos.get(phase), 0, "{} was never entered", phase.code());
        }
        assert_eq!(nanos.total(), 14_000_000, "the phases partition the whole interval");
    }

    #[test]
    fn re_entering_a_phase_accumulates_instead_of_resetting() {
        let origin = now();
        let mut trace = FramePhaseTrace::start_at(FramePhase::Output, origin);
        trace.enter_at(FramePhase::Receipt, at(origin, 3));
        trace.enter_at(FramePhase::Output, at(origin, 4));
        let nanos = trace.finish_at(at(origin, 10));
        assert_eq!(nanos.get(FramePhase::Output), 9_000_000);
        assert_eq!(nanos.get(FramePhase::Receipt), 1_000_000);
    }

    #[test]
    fn disarmed_diagnostics_hold_no_trace_and_no_inspection() {
        let mut diagnostics = FrameDiagnostics::default();
        diagnostics.enter(FramePhase::Style);
        assert!(diagnostics.trace.is_none());
        assert!(!diagnostics.inspection_enabled());
        assert!(diagnostics.last_inspection().is_none());
    }

    #[test]
    fn layout_observation_reports_only_work_since_the_baseline() {
        let before = LayoutWorkStats { solves: 2, solved_nodes: 10, ..LayoutWorkStats::default() };
        let after = LayoutWorkStats {
            solves: 3,
            solved_nodes: 12,
            reused_nodes: 8,
            ..LayoutWorkStats::default()
        };
        let observation = layout_observation(before, after, 20);
        assert_eq!(observation.solves, 1);
        assert_eq!(observation.solved_nodes, 2);
        assert_eq!(observation.reused_nodes, 8);
        assert_eq!(observation.placements, 20);
        let reset = layout_observation(after, before, 0);
        assert_eq!(reset.solves, 0, "a cache reset never produces a negative or wrapped delta");
    }
}
