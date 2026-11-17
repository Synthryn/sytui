use std::sync::{Arc, Condvar, Mutex};

#[cfg(test)]
use super::super::types::WorkerPanicPoint;
use super::super::types::{
    CommitContext, CommitFailure, CompletedCommit, CompletedInput, InFlightWork, PendingInput,
    PendingWork, SessionState, WorkerOperationKind,
};
use super::dispatch::WakeNotifier;
use super::witness::commit_order;
use crate::{BindingError, BindingResult};

pub(crate) fn release_reserved_completed_event(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    resident_bytes: usize,
) {
    {
        let mut guard = crate::lock::lock(state);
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

pub(crate) fn finish_host_route_binding(state: &mut SessionState, resident_bytes: usize) {
    state.in_flight = state.in_flight.saturating_sub(1);
    if !state.disposed {
        if let Err(error) = state.release_pending_work(resident_bytes) {
            state.worker_failure = Some(error);
        }
    }
}

pub(crate) fn finish_terminal_control(state: &mut SessionState, resident_bytes: usize) {
    state.in_flight = state.in_flight.saturating_sub(1);
    if !state.disposed {
        if let Err(error) = state.release_pending_work(resident_bytes) {
            state.worker_failure = Some(error);
        }
    }
}

pub(crate) fn fail_terminal_control_held(
    state: &Arc<Mutex<SessionState>>,
    notifier: &WakeNotifier,
    error: &BindingError,
    resident_bytes: usize,
) {
    let ready_edge = {
        let mut guard = crate::lock::lock(state);
        if guard.disposed {
            finish_terminal_control(&mut guard, resident_bytes);
            guard.in_flight_work = None;
            return;
        }
        let ready_edge = !guard.has_ready_work();
        finish_terminal_control(&mut guard, resident_bytes);
        guard.in_flight_work = None;
        guard.worker_failure.get_or_insert_with(|| error.clone());
        match take_terminal_failure_outcomes(&mut guard, error) {
            Ok((canceled_commits, canceled_input)) => {
                guard.completed.extend(canceled_commits);
                guard.completed_input.extend(canceled_input);
            }
            Err(accounting_error) => guard.worker_failure = Some(accounting_error),
        }
        ready_edge
    };
    if ready_edge {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "best-effort wake notification after the outcome is already recorded"
        )]
        let _ = notifier.dispatch_worker_held(WorkerOperationKind::MouseModeLease);
    }
}

pub(crate) fn mark_in_flight_published(state: &mut SessionState, retain_pending: bool) {
    match state.in_flight_work.as_mut() {
        Some(InFlightWork::Commit { published, .. }) => *published = true,
        Some(InFlightWork::Input { published, retain_pending: retained, .. }) => {
            *published = true;
            *retained = retain_pending;
        }
        Some(InFlightWork::HostRouteBinding { .. } | InFlightWork::TerminalControl { .. })
        | None => {}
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
    let rich_bytes = super::super::types::queued_rich_bytes(&state.work)?;
    let work = std::mem::take(&mut state.work);
    let canceled_commit_bytes = work
        .iter()
        .filter_map(|work| match work {
            PendingWork::Commit(pending) => Some(pending.resident_bytes),
            PendingWork::HostRouteBinding { resident_bytes, .. }
            | PendingWork::TerminalControl { resident_bytes, .. } => Some(*resident_bytes),
            PendingWork::Input(_) | PendingWork::Resize { .. } => None,
        })
        .try_fold(0usize, |total, resident_bytes| {
            total.checked_add(resident_bytes).ok_or_else(|| {
                BindingError::internal("native pending work resident-byte accounting overflowed")
            })
        })?;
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
            PendingWork::HostRouteBinding { .. } | PendingWork::TerminalControl { .. } => {}
        }
    }
    state.release_pending_work(canceled_commit_bytes)?;
    state.release_rich_queued(rich_bytes)?;
    Ok((canceled_commits, canceled_input))
}

pub(crate) enum WorkerOutcome {
    Startup { error: BindingError },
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
    {
        let guard = crate::lock::lock(state);
        {
            guard.last_applied_commit.as_ref().is_some_and(|applied| {
                commit_is_stale_order(transaction, context, applied.transaction, &applied.context)
            })
        }
    }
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
/// Where a worker outcome that carries an error came from.
#[derive(Clone, Copy)]
enum FailureStage {
    Startup,
    Commit,
    Output,
    Superseded,
}

/// One log record per failed worker outcome. Metadata only: the error message can quote
/// application text, so only its stable code is written.
fn log_worker_failure(stage: FailureStage, error: &BindingError, transaction: Option<u64>) {
    let stage_name = match stage {
        FailureStage::Startup => "startup",
        FailureStage::Commit => "commit",
        FailureStage::Output => "output",
        FailureStage::Superseded => {
            // A commit overtaken by a newer one is routine, not a failure to act on.
            tracing::debug!(event = "sytui.commit.superseded", transaction);
            return;
        }
    };
    tracing::warn!(
        event = "sytui.commit.failed",
        stage = stage_name,
        code = error.code(),
        transaction
    );
}

pub(crate) fn publish_worker_outcome(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    outcome: WorkerOutcome,
) {
    let stage = match &outcome {
        WorkerOutcome::Startup { .. } => FailureStage::Startup,
        WorkerOutcome::Commit { .. } => FailureStage::Commit,
        WorkerOutcome::Output { .. } => FailureStage::Output,
        WorkerOutcome::StaleCommit { .. } => FailureStage::Superseded,
    };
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
    log_worker_failure(stage, &error, transaction);
    if work_kind.is_some() {
        #[cfg(test)]
        notifier.panic_worker_at(WorkerOperationKind::Commit, WorkerPanicPoint::BeforePublication);
    }
    let _dispatch = crate::lock::lock(&notifier.dispatch);
    let ready_edge = {
        let mut guard = crate::lock::lock(state);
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
        if output_desynchronized && preserve_work {
            if let Err(accounting_error) = cancel_queued_mouse_mode_leases(&mut guard) {
                guard.worker_failure = Some(accounting_error);
            }
        }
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
        if work_kind.is_some() {
            mark_in_flight_published(&mut guard, false);
            if let Some(resident_bytes) = resident_bytes {
                finish_in_flight(&mut guard, true, resident_bytes, false);
            }
            guard.in_flight_work = None;
        }
        guard.completed.extend(canceled_commits);
        guard.completed_input.extend(canceled_input);
        ready_edge
    };
    if work_kind.is_some() {
        #[cfg(test)]
        notifier.panic_worker_at(WorkerOperationKind::Commit, WorkerPanicPoint::AfterPublication);
    }
    signal.notify_all();
    if ready_edge {
        if work_kind.is_some() {
            #[expect(
                clippy::let_underscore_must_use,
                reason = "best-effort wake notification after the outcome is already recorded"
            )]
            let _ = notifier.dispatch_worker_held(WorkerOperationKind::Commit);
        } else {
            #[expect(
                clippy::let_underscore_must_use,
                reason = "best-effort wake notification after the outcome is already recorded"
            )]
            let _ = notifier.dispatch_held();
        }
    }
}

pub(crate) fn publish_worker_panic(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    error: BindingError,
) {
    let _dispatch = crate::lock::lock(&notifier.dispatch);
    {
        let mut guard = crate::lock::lock(state);
        if guard.disposed {
            signal.notify_all();
            return;
        }
        let active_commit = match guard.in_flight_work.take() {
            Some(InFlightWork::Commit { transaction, resident_bytes, published }) => {
                finish_in_flight(&mut guard, true, resident_bytes, false);
                (!published).then_some(transaction)
            }
            Some(InFlightWork::Input { identity, published, retain_pending }) => {
                finish_in_flight(&mut guard, false, 0, !published || retain_pending);
                if !published {
                    guard.completed_input.push_back(CompletedInput::Unavailable(Box::new(
                        identity.into_unavailable_pending(),
                    )));
                }
                None
            }
            Some(InFlightWork::HostRouteBinding { resident_bytes }) => {
                finish_host_route_binding(&mut guard, resident_bytes);
                None
            }
            Some(InFlightWork::TerminalControl { completion, resident_bytes }) => {
                finish_terminal_control(&mut guard, resident_bytes);
                #[expect(
                    clippy::let_underscore_must_use,
                    reason = "the receiver may already be gone; its side owns the outcome"
                )]
                let _ = completion.send(Err(error.clone()));
                None
            }
            None => None,
        };
        guard.worker_failure = Some(error.clone());
        let (canceled_commits, canceled_input) =
            take_queued_worker_panic_outcomes(&mut guard, &error).unwrap_or_default();
        if let Some(transaction) = active_commit {
            guard.completed.push_back(CompletedCommit::Error(CommitFailure {
                error,
                transaction: Some(transaction),
                recovery_required: false,
            }));
        }
        for receipt in guard.worker_completion_receipts.values_mut() {
            receipt.ready_signaled = true;
        }
        guard.completed.extend(canceled_commits);
        guard.completed_input.extend(canceled_input);
    };
    signal.notify_all();
    // A panic can interrupt the original ready-edge notification after the
    // completion was published. Retry the wake so ready work remains observable.
    #[expect(
        clippy::let_underscore_must_use,
        reason = "best-effort wake notification after the outcome is already recorded"
    )]
    let _ = notifier.dispatch_held();
}

fn take_queued_worker_panic_outcomes(
    state: &mut SessionState,
    error: &BindingError,
) -> BindingResult<(Vec<CompletedCommit>, Vec<CompletedInput>)> {
    let rich_bytes = super::super::types::queued_rich_bytes(&state.work)?;
    let work = std::mem::take(&mut state.work);
    let canceled_commit_bytes = work
        .iter()
        .filter_map(|work| match work {
            PendingWork::Commit(pending) => Some(pending.resident_bytes),
            PendingWork::HostRouteBinding { resident_bytes, .. }
            | PendingWork::TerminalControl { resident_bytes, .. } => Some(*resident_bytes),
            PendingWork::Input(_) | PendingWork::Resize { .. } => None,
        })
        .try_fold(0usize, |total, resident_bytes| {
            total.checked_add(resident_bytes).ok_or_else(|| {
                BindingError::internal("native pending work resident-byte accounting overflowed")
            })
        })?;
    let mut canceled_commits = Vec::new();
    let mut canceled_input = Vec::new();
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
            PendingWork::HostRouteBinding { .. } | PendingWork::TerminalControl { .. } => {}
        }
    }
    state.release_pending_work(canceled_commit_bytes)?;
    state.release_rich_queued(rich_bytes)?;
    Ok((canceled_commits, canceled_input))
}

fn cancel_queued_mouse_mode_leases(state: &mut SessionState) -> BindingResult<()> {
    let resident_bytes = state
        .work
        .iter()
        .filter_map(|work| match work {
            PendingWork::TerminalControl { resident_bytes, .. } => Some(*resident_bytes),
            PendingWork::Commit(_)
            | PendingWork::Input(_)
            | PendingWork::Resize { .. }
            | PendingWork::HostRouteBinding { .. } => None,
        })
        .try_fold(0usize, |total, bytes| {
            total.checked_add(bytes).ok_or_else(|| {
                BindingError::internal("native pending work resident-byte accounting overflowed")
            })
        })?;
    state.work.retain(|work| !matches!(work, PendingWork::TerminalControl { .. }));
    state.release_pending_work(resident_bytes)
}

pub(crate) fn publish_input_event(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    pending: PendingInput,
    operation: WorkerOperationKind,
) {
    #[cfg(test)]
    notifier.panic_worker_at(operation, WorkerPanicPoint::BeforePublication);
    let _dispatch = crate::lock::lock(&notifier.dispatch);
    let ready_edge = {
        let mut guard = crate::lock::lock(state);
        if guard.disposed {
            finish_in_flight(&mut guard, false, pending.resident_bytes, false);
            signal.notify_all();
            return;
        }
        let ready_edge = !guard.has_ready_work();
        guard.completed_input.push_back(CompletedInput::Event(Box::new(pending)));
        mark_in_flight_published(&mut guard, true);
        finish_in_flight(&mut guard, false, 0, true);
        guard.in_flight_work = None;
        ready_edge
    };
    #[cfg(test)]
    notifier.panic_worker_at(operation, WorkerPanicPoint::AfterPublication);
    signal.notify_all();
    if ready_edge {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "best-effort wake notification after the outcome is already recorded"
        )]
        let _ = notifier.dispatch_worker_held(operation);
    }
}

pub(crate) fn publish_input_error(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    error: BindingError,
    resident_bytes: usize,
    operation: WorkerOperationKind,
) {
    #[cfg(test)]
    notifier.panic_worker_at(operation, WorkerPanicPoint::BeforePublication);
    let _dispatch = crate::lock::lock(&notifier.dispatch);
    let ready_edge = {
        let mut guard = crate::lock::lock(state);
        if guard.disposed {
            finish_in_flight(&mut guard, false, resident_bytes, false);
            signal.notify_all();
            return;
        }
        let ready_edge = !guard.has_ready_work();
        guard.completed_input.push_back(CompletedInput::Error(error));
        mark_in_flight_published(&mut guard, false);
        finish_in_flight(&mut guard, false, resident_bytes, false);
        guard.in_flight_work = None;
        ready_edge
    };
    #[cfg(test)]
    notifier.panic_worker_at(operation, WorkerPanicPoint::AfterPublication);
    signal.notify_all();
    if ready_edge {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "best-effort wake notification after the outcome is already recorded"
        )]
        let _ = notifier.dispatch_worker_held(operation);
    }
}

#[cfg(test)]
mod tests {
    use super::{FailureStage, log_worker_failure};
    use crate::BindingError;
    use crate::test_log::records;

    #[test]
    fn a_failed_commit_logs_one_warning_with_its_transaction_and_code_only() -> std::io::Result<()>
    {
        let error = BindingError::invalid_input("rejected: secret application text");
        let lines = records(|| log_worker_failure(FailureStage::Commit, &error, Some(42)))?;
        assert_eq!(lines.len(), 1, "{lines:?}");
        let line = &lines[0];
        assert!(line.contains("\"level\":\"WARN\""), "{line}");
        assert!(line.contains("\"event\":\"sytui.commit.failed\""), "{line}");
        assert!(line.contains("\"stage\":\"commit\""), "{line}");
        assert!(line.contains("\"transaction\":42"), "{line}");
        assert!(line.contains(&format!("\"code\":\"{}\"", error.code())), "{line}");
        assert!(!line.contains("secret application text"), "{line}");
        Ok(())
    }

    #[test]
    fn a_superseded_commit_is_not_a_warning() -> std::io::Result<()> {
        let error = BindingError::invalid_state("stale");
        let lines = records(|| log_worker_failure(FailureStage::Superseded, &error, Some(7)))?;
        assert!(lines.is_empty(), "{lines:?}");
        Ok(())
    }
}
