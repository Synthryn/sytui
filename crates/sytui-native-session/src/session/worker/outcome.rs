use std::sync::{Arc, Condvar, Mutex};

use super::super::types::{
    CommitContext, CommitFailure, CompletedCommit, CompletedInput, PendingInput, PendingWork,
    SessionState,
};
use super::dispatch::WakeNotifier;
use super::witness::commit_order;
use crate::{BindingError, BindingResult};

pub(crate) fn release_reserved_completed_event(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    resident_bytes: usize,
) {
    if let Ok(mut guard) = state.lock() {
        if guard.disposed {
            signal.notify_all();
            return;
        }
        if let Err(error) = guard.release_completed_event(resident_bytes) {
            guard.worker_failure = Some(error);
        }
        signal.notify_all();
    }
}

pub(crate) fn finish_in_flight(
    state: &mut SessionState,
    commit: bool,
    resident_bytes: usize,
    retain_pending: bool,
) {
    state.in_flight = state.in_flight.saturating_sub(1);
    if commit {
        state.in_flight_commits = state.in_flight_commits.saturating_sub(1);
    } else {
        state.in_flight_input = state.in_flight_input.saturating_sub(1);
    }
    if !retain_pending && !state.disposed {
        if let Err(error) = state.release_pending_work(resident_bytes) {
            state.worker_failure = Some(error);
        }
    }
}

pub(crate) fn take_terminal_failure_outcomes(
    state: &mut SessionState,
    error: &BindingError,
) -> BindingResult<(Vec<CompletedCommit>, Vec<CompletedInput>)> {
    let mut canceled_commits = Vec::new();
    let mut canceled_input = Vec::new();
    for completed in std::mem::take(&mut state.completed_input) {
        match completed {
            CompletedInput::Event(pending) => {
                canceled_input.push(CompletedInput::Unavailable(pending));
            }
            other => canceled_input.push(other),
        }
    }
    let work = std::mem::take(&mut state.work);
    let canceled_commit_bytes = work
        .iter()
        .filter_map(|work| match work {
            PendingWork::Commit(pending) => Some(pending.resident_bytes),
            PendingWork::Input(_) | PendingWork::Resize { .. } => None,
        })
        .try_fold(0usize, |total, resident_bytes| {
            total.checked_add(resident_bytes).ok_or_else(|| {
                BindingError::internal("native pending work resident-byte accounting overflowed")
            })
        })?;
    state.release_pending_work(canceled_commit_bytes)?;
    for work in work {
        match work {
            PendingWork::Commit(pending) => {
                canceled_commits.push(CompletedCommit::Error(CommitFailure {
                    error: error.clone(),
                    transaction: Some(pending.transaction),
                    recovery_required: false,
                }));
            }
            PendingWork::Input(pending) | PendingWork::Resize { pending, .. } => {
                canceled_input.push(CompletedInput::Unavailable(Box::new(pending)));
            }
        }
    }
    Ok((canceled_commits, canceled_input))
}

pub(crate) enum WorkerOutcome {
    Startup { error: BindingError },
    StartupCommit { error: BindingError, transaction: u64, full_frame: bool, resident_bytes: usize },
    Commit { error: BindingError, transaction: u64, full_frame: bool, resident_bytes: usize },
    Output { error: BindingError, transaction: u64, full_frame: bool, resident_bytes: usize },
    StaleCommit { transaction: u64, recovery: bool, resident_bytes: usize },
}

pub(crate) fn stale_commit_error() -> BindingError {
    BindingError::invalid_state(
        "native commit is stale after a newer commit was applied; submit a new commit",
    )
}

pub(crate) fn commit_is_stale(
    state: &Arc<Mutex<SessionState>>,
    transaction: u64,
    context: &CommitContext,
) -> bool {
    state.lock().ok().is_some_and(|guard| {
        guard.last_applied_commit.as_ref().is_some_and(|applied| {
            commit_is_stale_order(transaction, context, applied.transaction, &applied.context)
        })
    })
}

pub(crate) fn commit_is_stale_order(
    transaction: u64,
    context: &CommitContext,
    applied_transaction: u64,
    applied_context: &CommitContext,
) -> bool {
    if context.session_generation != applied_context.session_generation {
        return context.session_generation < applied_context.session_generation;
    }
    // Legacy `commit` admissions carry zero scene and root witnesses. Keep
    // those ordered by their transaction while retaining full witness order
    // for contextual admissions.
    if context.scene_revision == 0 && context.root_epoch == 0
        || applied_context.scene_revision == 0 && applied_context.root_epoch == 0
    {
        return transaction < applied_transaction;
    }
    commit_order(transaction, context) < commit_order(applied_transaction, applied_context)
}

pub(crate) fn publish_output_failure(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    error: BindingError,
    full_frame: bool,
    transaction: u64,
    resident_bytes: usize,
) {
    publish_worker_outcome(
        state,
        signal,
        notifier,
        WorkerOutcome::Output { error, transaction, full_frame, resident_bytes },
    );
}

#[expect(
    clippy::too_many_lines,
    reason = "Worker failure settlement keeps queue cancellation and wake publication atomic."
)]
pub(crate) fn publish_worker_outcome(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    outcome: WorkerOutcome,
) {
    let (
        error,
        output_desynchronized,
        work_kind,
        fail_closed,
        preserve_work,
        transaction,
        full_frame,
        clear_output,
        resident_bytes,
    ) = match outcome {
        WorkerOutcome::Startup { error } => {
            (error, false, None, true, false, None, false, true, None)
        }
        WorkerOutcome::StartupCommit { error, transaction, full_frame, resident_bytes } => (
            error,
            false,
            Some(true),
            true,
            false,
            Some(transaction),
            full_frame,
            true,
            Some(resident_bytes),
        ),
        WorkerOutcome::Commit { error, transaction, full_frame, resident_bytes } => {
            // A preparation/lowering failure never reached the terminal. Keep
            // earlier accepted output records available to the headless host.
            (
                error,
                false,
                Some(true),
                full_frame,
                !full_frame,
                Some(transaction),
                full_frame,
                false,
                Some(resident_bytes),
            )
        }
        WorkerOutcome::Output { error, transaction, full_frame, resident_bytes } => (
            error,
            true,
            Some(true),
            full_frame,
            !full_frame,
            Some(transaction),
            full_frame,
            true,
            Some(resident_bytes),
        ),
        WorkerOutcome::StaleCommit { transaction, recovery, resident_bytes } => (
            stale_commit_error(),
            false,
            Some(true),
            false,
            true,
            Some(transaction),
            recovery,
            false,
            Some(resident_bytes),
        ),
    };
    let Ok(_dispatch) = notifier.dispatch.lock() else { return };
    let ready_edge = {
        let Ok(mut guard) = state.lock() else { return };
        if let Some(commit) = work_kind {
            if let Some(resident_bytes) = resident_bytes {
                finish_in_flight(&mut guard, commit, resident_bytes, false);
            }
        }
        if guard.disposed {
            signal.notify_all();
            return;
        }
        if guard.worker_failure.is_some() {
            signal.notify_all();
            return;
        }
        if fail_closed {
            guard.worker_failure = Some(error.clone());
        }
        guard.output_desynchronized |= output_desynchronized;
        if output_desynchronized {
            if let Some(transaction) = transaction {
                guard.recovery_transaction.get_or_insert(transaction);
            }
        }
        if full_frame {
            guard.full_frame_pending = false;
        }
        if clear_output {
            guard.output.clear();
        }
        let ready_edge = !guard.has_ready_work();
        let (canceled_commits, canceled_input) = if preserve_work {
            (Vec::new(), Vec::new())
        } else {
            match take_terminal_failure_outcomes(&mut guard, &error) {
                Ok(outcomes) => outcomes,
                Err(accounting_error) => {
                    guard.worker_failure = Some(accounting_error);
                    (Vec::new(), Vec::new())
                }
            }
        };
        guard.completed.push_back(CompletedCommit::Error(CommitFailure {
            error,
            transaction,
            recovery_required: output_desynchronized && !full_frame,
        }));
        guard.completed.extend(canceled_commits);
        guard.completed_input.extend(canceled_input);
        ready_edge
    };
    signal.notify_all();
    if ready_edge {
        let _ = notifier.dispatch_held();
    }
}

pub(crate) fn publish_input_event(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    pending: PendingInput,
) {
    let Ok(_dispatch) = notifier.dispatch.lock() else { return };
    let ready_edge = {
        let Ok(mut guard) = state.lock() else { return };
        if guard.disposed {
            finish_in_flight(&mut guard, false, pending.resident_bytes, false);
            signal.notify_all();
            return;
        }
        let ready_edge = !guard.has_ready_work();
        guard.completed_input.push_back(CompletedInput::Event(Box::new(pending)));
        finish_in_flight(&mut guard, false, 0, true);
        ready_edge
    };
    signal.notify_all();
    if ready_edge {
        let _ = notifier.dispatch_held();
    }
}

pub(crate) fn publish_input_error(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    error: BindingError,
    resident_bytes: usize,
) {
    let Ok(_dispatch) = notifier.dispatch.lock() else { return };
    let ready_edge = {
        let Ok(mut guard) = state.lock() else { return };
        if guard.disposed {
            finish_in_flight(&mut guard, false, resident_bytes, false);
            signal.notify_all();
            return;
        }
        let ready_edge = !guard.has_ready_work();
        guard.completed_input.push_back(CompletedInput::Error(error));
        finish_in_flight(&mut guard, false, resident_bytes, false);
        ready_edge
    };
    signal.notify_all();
    if ready_edge {
        let _ = notifier.dispatch_held();
    }
}

pub(crate) fn publish_input_worker_failure(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    error: BindingError,
    resident_bytes: usize,
) {
    let Ok(_dispatch) = notifier.dispatch.lock() else { return };
    let ready_edge = {
        let Ok(mut guard) = state.lock() else { return };
        if guard.disposed {
            finish_in_flight(&mut guard, false, resident_bytes, false);
            signal.notify_all();
            return;
        }
        finish_in_flight(&mut guard, false, resident_bytes, false);
        if guard.worker_failure.is_some() {
            signal.notify_all();
            return;
        }
        guard.worker_failure = Some(error.clone());
        let ready_edge = !guard.has_ready_work();
        let (canceled_commits, canceled_input) =
            match take_terminal_failure_outcomes(&mut guard, &error) {
                Ok(outcomes) => outcomes,
                Err(accounting_error) => {
                    guard.worker_failure = Some(accounting_error);
                    (Vec::new(), Vec::new())
                }
            };
        guard.completed_input.push_back(CompletedInput::Error(error));
        guard.completed.extend(canceled_commits);
        guard.completed_input.extend(canceled_input);
        ready_edge
    };
    signal.notify_all();
    if ready_edge {
        let _ = notifier.dispatch_held();
    }
}
