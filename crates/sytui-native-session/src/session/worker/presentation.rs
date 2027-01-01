use std::sync::{Arc, Condvar, Mutex, TryLockError};

use super::super::CompactNativeEvent;
use super::super::types::{
    CompletedCommit, DetachedPaint, PreparedPresentation, SessionState, WorkerOperationKind,
};
use super::dispatch::WakeNotifier;
use super::outcome::{finish_in_flight, mark_in_flight_published};

pub(super) struct PresentationDecision {
    pub(super) discard: bool,
    pub(super) completion: std::sync::mpsc::Sender<crate::BindingResult<()>>,
}

/// Hand the laid-out frame to the host for its decision.
pub(super) fn publish_prepared_presentation(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    event: &mut Option<CompactNativeEvent>,
    transaction: u64,
    event_bytes: usize,
    applied_bytes: usize,
) -> Result<(), ()> {
    let dispatch = notifier.dispatch.lock().map_err(|_| ())?;
    let mut guard = state.lock().map_err(|_| ())?;
    if guard.disposed {
        return Err(());
    }
    let prepared = event.take().ok_or(())?;
    let ready_edge = !guard.has_ready_work();
    // A frame laid out again under the same transaction is decided on its own.
    guard.released_presentations.remove(&transaction);
    guard.prepared_presentation = Some(PreparedPresentation { transaction, decision: None });
    guard.completed.push_back(CompletedCommit::Event {
        event: Box::new(prepared),
        resident_bytes: event_bytes,
        applied_resident_bytes: applied_bytes,
    });
    mark_in_flight_published(&mut guard, false);
    drop(guard);
    signal.notify_all();
    if ready_edge {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "best-effort wake notification after the outcome is already recorded"
        )]
        let _ = notifier.dispatch_worker_held(WorkerOperationKind::Commit);
    }
    drop(dispatch);
    Ok(())
}

/// Whether the frame awaiting its decision will not be written, read without waiting for the
/// state lock: `None` while the host has not decided or holds the lock.
pub(super) fn presentation_abandoned(state: &Mutex<SessionState>) -> Option<bool> {
    match state.try_lock() {
        Ok(guard) if guard.disposed => Some(true),
        Ok(guard) => match guard.prepared_presentation.as_ref() {
            Some(prepared) => prepared.decision.as_ref().map(|(discard, _)| *discard),
            None => Some(true),
        },
        Err(TryLockError::WouldBlock) => None,
        Err(TryLockError::Poisoned(_)) => Some(true),
    }
}

/// Wait for the host's decision. `None` when a suspend or resume is queued: its caller blocks
/// until the control has run and so cannot decide, and the frame is written ahead of it.
/// A detached paint blocks its caller the same way, so `paint` serves those meanwhile.
pub(super) fn await_presentation_decision(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    pending_bytes: usize,
    applied_bytes: usize,
    mut paint: impl FnMut(&DetachedPaint),
) -> Result<Option<PresentationDecision>, ()> {
    let mut guard = state.lock().map_err(|_| ())?;
    loop {
        if guard.disposed {
            return Err(());
        }
        if !guard.detached_paints.is_empty() {
            let requests = std::mem::take(&mut guard.detached_paints);
            drop(guard);
            requests.iter().for_each(&mut paint);
            guard = state.lock().map_err(|_| ())?;
            continue;
        }
        let control_queued = guard.suspend_queued();
        let prepared = guard.prepared_presentation.as_mut().ok_or(())?;
        if let Some((discard, completion)) = prepared.decision.take() {
            guard.prepared_presentation = None;
            if discard {
                if let Err(error) = guard.release_completed_event(applied_bytes) {
                    guard.worker_failure = Some(error.clone());
                    #[expect(
                        clippy::let_underscore_must_use,
                        reason = "the receiver may already be gone; its side owns the outcome"
                    )]
                    let _ = completion.send(Err(error));
                    return Err(());
                }
                finish_in_flight(&mut guard, true, pending_bytes, false);
                guard.in_flight_work = None;
                signal.notify_all();
            }
            return Ok(Some(PresentationDecision { discard, completion }));
        }
        if control_queued {
            let transaction = prepared.transaction;
            guard.released_presentations.insert(transaction);
            guard.prepared_presentation = None;
            return Ok(None);
        }
        guard = signal.wait(guard).map_err(|_| ())?;
    }
}
