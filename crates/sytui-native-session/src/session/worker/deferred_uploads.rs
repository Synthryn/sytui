//! Follow-up frames for graphics uploads the per-frame budget deferred.
//!
//! A commit uploads only as many image bytes as one frame admits and paints the
//! deferred surfaces with cells. Nothing else wakes a static screen, so the
//! worker re-renders the committed scene on its own until every image is
//! resident. The follow-up is bounded, yields to any queued work, waits for the
//! host to drain the previous frame, and ends with the session.

use std::sync::{Arc, Condvar, Mutex, atomic::AtomicBool};
use std::time::{Duration, Instant};

use super::super::types::{OutputRecord, PendingCommit, SessionState, ViewportSnapshot};
use super::super::{
    CommitContext, CommittedFrameError, DEFAULT_OUTPUT_BYTES, commit_frame_for, solve_layout,
};
use super::dispatch::WakeNotifier;
use super::input::refresh_native_graphics_evidence;
use super::rich_budget::RichExecutionBudget;
use super::runtime::WorkerRuntime;
use crate::BindingError;

/// Pause between follow-up frames: about one display frame.
const DEFERRED_UPLOAD_DELAY: Duration = Duration::from_millis(16);
/// Every follow-up admits at least one more image, so this bounds a scene to
/// far more resident surfaces than the terminal budget can hold.
const MAX_DEFERRED_UPLOAD_FRAMES: u32 = 64;

/// What the next follow-up frame continues: the last presented commit.
pub(crate) struct DeferredUploads {
    context: CommitContext,
    viewport: ViewportSnapshot,
    transaction: u64,
    frame: String,
    root_epoch: u64,
    cursor_requires_physical_proof: bool,
    deferred: usize,
    remaining: u32,
    due: Instant,
}

impl DeferredUploads {
    /// `Some` when the frame just presented painted `deferred` visible surfaces with cells for want of upload budget.
    pub(crate) fn after_commit(
        deferred: usize,
        pending: &PendingCommit,
        output_frame: &str,
        cursor_requires_physical_proof: bool,
    ) -> Option<Self> {
        (deferred > 0).then(|| {
            let mut context = pending.context.clone();
            context.full_frame = false;
            context.recovery_of_transaction = None;
            context.reveal_focus = false;
            Self {
                context,
                viewport: pending.viewport,
                transaction: pending.transaction,
                frame: output_frame.to_owned(),
                root_epoch: pending.context.root_epoch,
                cursor_requires_physical_proof,
                deferred,
                remaining: MAX_DEFERRED_UPLOAD_FRAMES,
                due: Instant::now() + DEFERRED_UPLOAD_DELAY,
            }
        })
    }

    /// Time left before the follow-up is due.
    pub(crate) fn wait(&self) -> Duration {
        self.due.saturating_duration_since(Instant::now())
    }
}

/// Render and publish one follow-up frame of the presented scene.
///
/// A frame that cannot be assembled or prepared wrote nothing, so the cell
/// layer already on screen stays correct and the follow-up ends. A frame that
/// fails while writing leaves the terminal uncertain and fails the session.
pub(crate) fn execute_deferred_uploads(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    cancel: &Arc<AtomicBool>,
) {
    let Some(mut deferred) = runtime.deferred_uploads.take() else { return };
    if runtime.pending_engine.is_some() || runtime.terminal.needs_positioned_repaint() {
        return;
    }
    match state.lock() {
        Ok(guard) if guard.output_desynchronized || guard.disposed => return,
        // The host has not drained the previous frame: look again a frame later.
        Ok(guard) if !guard.output.is_empty() => {
            deferred.due = Instant::now() + DEFERRED_UPLOAD_DELAY;
            runtime.deferred_uploads = Some(deferred);
            return;
        }
        Ok(_) => {}
        Err(_) => return,
    }
    let mut rich_budget = RichExecutionBudget::new(state, 0);
    let Ok(mut candidate) = runtime.engine.try_clone_rich(&mut rich_budget) else { return };
    let Ok(layout) = solve_layout(&mut candidate, deferred.viewport, &deferred.context) else {
        return;
    };
    let Ok((frame, _)) = commit_frame_for(
        &mut candidate,
        &runtime.terminal,
        deferred.viewport.columns,
        &deferred.context,
        &layout,
        &mut rich_budget,
    ) else {
        return;
    };
    let Ok(charge) = state
        .lock()
        .map_err(|_| BindingError::internal("native session state lock is poisoned"))
        .and_then(|guard| rich_budget.prepare_candidate(&guard, &candidate))
    else {
        return;
    };
    // The verdict this frame was composed under: surfaces still on cells need another frame.
    let composed_deferred = runtime.terminal.deferred_upload_count(frame.graphics());
    let written = runtime.terminal.write_committed_graphics_frame_checked(
        frame.ansi().bytes(),
        Some(frame.graphics()),
        DEFAULT_OUTPUT_BYTES,
        cancel,
        deferred.cursor_requires_physical_proof,
    );
    refresh_native_graphics_evidence(state, runtime);
    match written {
        Ok(_) => {}
        Err(CommittedFrameError::Preparation(_)) => return,
        Err(CommittedFrameError::Output(error)) => {
            let _ = runtime.terminal.take_output(usize::MAX);
            fail_closed(state, signal, notifier, error);
            return;
        }
    }
    let output = match runtime.terminal.take_output(usize::MAX) {
        Ok(output) => output,
        Err(error) => {
            fail_closed(state, signal, notifier, error);
            return;
        }
    };

    let Ok(_dispatch) = notifier.dispatch.lock() else { return };
    let Ok(mut guard) = state.lock() else { return };
    if guard.disposed {
        return;
    }
    if output.len() > guard.maximum_output {
        drop(guard);
        let error = BindingError::invalid_state(
            "native deferred upload frame exceeds the resident output byte limit",
        );
        fail_closed_held(state, signal, notifier, error);
        return;
    }
    if !output.is_empty() {
        guard.output.push_back(OutputRecord {
            transaction: deferred.transaction,
            frame: deferred.frame.clone(),
            root_epoch: deferred.root_epoch,
            bytes: output,
            offset: 0,
        });
    }
    guard.last_frame_revision = Some(frame.revision());
    #[cfg(test)]
    {
        guard.last_graphics = Some(frame.graphics().clone());
    }
    rich_budget.retain_candidate(&mut guard, runtime, candidate, charge, false);
    // Stop when a frame admitted nothing new: what remains cannot fit this terminal.
    if composed_deferred > 0 && composed_deferred < deferred.deferred && deferred.remaining > 1 {
        deferred.deferred = composed_deferred;
        deferred.remaining -= 1;
        deferred.due = Instant::now() + DEFERRED_UPLOAD_DELAY;
        runtime.deferred_uploads = Some(deferred);
    }
    drop(guard);
    signal.notify_all();
    let _ = notifier.dispatch_held();
}

fn fail_closed(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    error: BindingError,
) {
    let Ok(_dispatch) = notifier.dispatch.lock() else { return };
    fail_closed_held(state, signal, notifier, error);
}

fn fail_closed_held(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    error: BindingError,
) {
    if let Ok(mut guard) = state.lock() {
        if !guard.disposed {
            guard.worker_failure.get_or_insert(error);
        }
    }
    signal.notify_all();
    let _ = notifier.dispatch_held();
}
