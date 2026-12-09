//! Worker-side execution of a commit: apply the batch, render the frame and write its output.

use super::rich_budget::RichExecutionBudget;
use std::sync::{Arc, Condvar, Mutex, atomic::AtomicBool};
use sytui_engine::{AnsiColorDepth, Engine, FramePhase, FramePhaseTrace};

use super::super::coordinator::frame_color_depth;
use super::super::types::{PendingCommit, SessionState};
use super::super::{CommittedFrameError, DEFAULT_OUTPUT_BYTES, KittyFrameEnvelope};
use super::clocks::NativeWorkerCompletionReceipt;
use super::dispatch::WakeNotifier;
use super::input::refresh_native_graphics_evidence;
use super::outcome::{
    WorkerOutcome, commit_is_stale, publish_output_failure, publish_worker_outcome,
};
use super::presentation::PresentationDecision;
use super::runtime::WorkerRuntime;
use crate::BindingError;

mod execution;
mod output;
mod publish;
use execution::{CommitExecution, CommitReporter, PresentationStep};
#[cfg(test)]
use output::log_frame_commit;

pub(crate) fn execute_commit(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    pending: PendingCommit,
    cancel: &Arc<AtomicBool>,
) {
    let rich_budget = RichExecutionBudget::new(state, pending.rich_resident_bytes);
    let mut pending = pending;
    runtime.deferred_uploads = None;
    // A frame at another color depth than the last one written repaints everything: the cells
    // the earlier depth could not show (a monochrome route that later proves truecolor) do not
    // differ in the model, so a sparse diff would leave them unpainted. A drop to monochrome
    // keeps the colors on screen: a route that fails its color proof for a moment would
    // otherwise blank the screen until the proof returns.
    let depth = frame_color_depth(&runtime.terminal, &pending.context);
    let depth_changed = depth != AnsiColorDepth::Monochrome
        && runtime.encoded_color_depth.is_some_and(|encoded| encoded != depth);
    if runtime.terminal.needs_positioned_repaint()
        || runtime.terminal.split_footer_needs_repaint()
        || depth_changed
    {
        pending.context.full_frame = true;
    }
    let reporter = CommitReporter {
        state,
        signal,
        notifier,
        transaction: pending.transaction,
        full_frame: pending.context.full_frame,
        resident_bytes: pending.resident_bytes,
    };
    let receipts_armed = tracing::enabled!(tracing::Level::INFO) || {
        let clock = crate::lock::lock(&runtime.ready_publication_clock);
        clock.is_some()
    };
    if commit_is_stale(state, reporter.transaction, &pending.context) {
        publish_worker_outcome(
            state,
            signal,
            notifier,
            WorkerOutcome::StaleCommit {
                transaction: reporter.transaction,
                recovery: pending.recovery_for.is_some(),
                resident_bytes: reporter.resident_bytes,
            },
        );
        return;
    }

    runtime.detached_context = Some(pending.context.clone());

    #[cfg(test)]
    runtime.wait_for_render_release();

    let completion = receipts_armed.then(|| FramePhaseTrace::start(FramePhase::Apply));
    let Some(mut commit) =
        CommitExecution::render(reporter, runtime, pending, rich_budget, completion)
    else {
        return;
    };
    if !commit.reserve_event_room() {
        return;
    }
    let presentation = match commit.await_presentation(runtime) {
        PresentationStep::Aborted => return,
        PresentationStep::Immediate => None,
        PresentationStep::Decided(decision) => Some(decision),
    };
    if let Some(PresentationDecision { discard: true, completion }) = presentation {
        commit.discard(runtime, &completion);
        return;
    }
    let Some(written) = commit.write_output(runtime, cancel, presentation.as_ref()) else {
        return;
    };
    commit.publish(runtime, presentation.as_ref(), written);
}

/// Mirror the session's selection onto the candidate before its batch applies.
/// A selection the engine refuses (for example a node that is not committed
/// yet) leaves capture disabled for this commit; it never fails the commit.
fn apply_inspection_selection(state: &Arc<Mutex<SessionState>>, candidate: &mut Engine) {
    let desired = {
        let guard = crate::lock::lock(state);
        guard.inspection.native_target()
    };
    if candidate.style_class_capture_target() == desired {
        return;
    }
    #[expect(
        clippy::let_underscore_must_use,
        reason = "a rejected or redundant update leaves the owner state unchanged by contract"
    )]
    let _ = candidate.select_style_class_capture(None);
    if desired.is_some() {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "a rejected or redundant update leaves the owner state unchanged by contract"
        )]
        let _ = candidate.select_style_class_capture(desired);
    }
}

#[cfg(test)]
mod frame_log_tests;
