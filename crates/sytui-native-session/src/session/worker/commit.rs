use super::rich_budget::RichExecutionBudget;
use std::sync::{Arc, Condvar, Mutex, atomic::AtomicBool};
use sytui_engine::{Engine, FramePhase, FramePhaseTrace};

use super::super::types::{PendingCommit, SessionState};
use super::super::{CommittedFrameError, DEFAULT_OUTPUT_BYTES, KittyFrameEnvelope};
use super::clocks::NativeWorkerCompletionReceipt;
use super::dispatch::WakeNotifier;
use super::hand_over::mounts_lines;
use super::input::{publish_terminal_observation, refresh_native_graphics_evidence};
use super::outcome::{
    WorkerOutcome, commit_is_stale, publish_output_failure, publish_worker_outcome,
};
use super::presentation::PresentationDecision;
use super::runtime::WorkerRuntime;
use crate::BindingError;

mod ahead;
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
    let owed = runtime.deferred_uploads.take();
    if !draw_commit(state, signal, notifier, runtime, pending, cancel) {
        // The screen is as it was, and what it waits for still has to come.
        runtime.deferred_uploads = owed;
    }
}

/// Returns whether anything was written for the commit.
fn draw_commit(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    pending: PendingCommit,
    cancel: &Arc<AtomicBool>,
) -> bool {
    let rich_budget = RichExecutionBudget::new(state, pending.rich_resident_bytes);
    let mut pending = pending;
    let hands_over = runtime.terminal.footer_region().is_some() && mounts_lines(&pending.batch);
    let held = runtime.terminal.holds_frame(pending.transaction, hands_over);
    let written_otherwise = runtime.last_frame_needs_rewriting(&pending.context);
    if runtime.terminal.needs_positioned_repaint()
        || runtime.terminal.split_footer_needs_repaint()
        || runtime.terminal.route_needs_repaint()
        || written_otherwise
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
        return false;
    }

    // Before the frame is composed: it uploads again what this deletes.
    if !held {
        runtime.terminal.retire_moved_footer_graphics(cancel);
    }
    runtime.detached_context = Some(pending.context.clone());
    runtime.committed_viewport = Some(pending.viewport);
    runtime.committed_transaction = pending.transaction;

    #[cfg(test)]
    runtime.wait_for_render_release();

    let completion = receipts_armed.then(|| FramePhaseTrace::start(FramePhase::Apply));
    runtime.terminal.let_frames_wait(true);
    let Some(mut commit) =
        CommitExecution::render(reporter, runtime, pending, rich_budget, completion)
    else {
        return false;
    };
    if !commit.send_pictures_first(runtime, cancel) {
        commit.abandon(runtime);
        return false;
    }
    if !commit.reserve_event_room() {
        commit.abandon(runtime);
        return false;
    }
    let presentation = match commit.await_presentation(runtime) {
        PresentationStep::Aborted => return false,
        PresentationStep::Immediate => None,
        PresentationStep::Decided(decision) => Some(decision),
    };
    if let Some(PresentationDecision { discard: true, completion }) = presentation {
        commit.discard(runtime, &completion);
        return false;
    }
    let Some(written) = commit.write_output(runtime, cancel, presentation.as_ref()) else {
        commit.abandon(runtime);
        return true;
    };
    commit.publish(runtime, presentation.as_ref(), written);
    true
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
