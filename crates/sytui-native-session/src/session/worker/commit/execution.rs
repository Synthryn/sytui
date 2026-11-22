//! The render, event-room, presentation and discard stages of one worker commit.

use std::sync::{Arc, Condvar, Mutex};
use sytui_engine::{CommittedFrame, Engine, FramePhase, FramePhaseTrace};

use super::super::super::apply_pending_commit;
use super::super::super::types::{CommitContext, PendingCommit, SessionState};
use super::super::super::{
    AuthoritySnapshot, CompactNativeAppliedCommit, CompactNativeEvent, HitTestIndex, HostHandle,
    NativeEvent, NativeInputDispatcher, NativeInteractionGeometry, PreviousReceipt,
    compact_native_applied_resident_bytes, compact_native_event_resident_bytes,
};
use super::super::dispatch::WakeNotifier;
use super::super::outcome::{WorkerOutcome, finish_in_flight, publish_worker_outcome};
use super::super::presentation::{
    PresentationDecision, await_presentation_decision, presentation_abandoned,
    publish_prepared_presentation,
};
use super::super::rich_budget::{RichCandidateCharge, RichExecutionBudget};
use super::super::runtime::WorkerRuntime;
use super::apply_inspection_selection;
use crate::BindingError;

/// What every failure outcome of one commit carries, plus the handles to publish it.
#[derive(Clone, Copy)]
pub(super) struct CommitReporter<'a> {
    pub(super) state: &'a Arc<Mutex<SessionState>>,
    pub(super) signal: &'a Arc<Condvar>,
    pub(super) notifier: &'a WakeNotifier,
    pub(super) transaction: u64,
    pub(super) full_frame: bool,
    pub(super) resident_bytes: usize,
}

impl CommitReporter<'_> {
    pub(super) fn fail(&self, error: BindingError) {
        publish_worker_outcome(
            self.state,
            self.signal,
            self.notifier,
            WorkerOutcome::Commit {
                error,
                transaction: self.transaction,
                full_frame: self.full_frame,
                resident_bytes: self.resident_bytes,
            },
        );
    }

    /// Publishes the failure and yields `None`, or yields the value.
    fn report<T>(&self, result: Result<T, BindingError>) -> Option<T> {
        match result {
            Ok(value) => Some(value),
            Err(error) => {
                self.fail(error);
                None
            }
        }
    }
}

/// How the host's presentation decision resolved for one frame.
pub(super) enum PresentationStep {
    /// The session ended or failed while waiting.
    Aborted,
    /// Presentation is not deferred: the frame is written at once.
    Immediate,
    Decided(PresentationDecision),
}

/// A commit applied to its candidate engine and waiting for room, a decision and a write.
pub(super) struct CommitExecution<'a> {
    pub(super) reporter: CommitReporter<'a>,
    pub(super) pending: PendingCommit,
    pub(super) rich_budget: RichExecutionBudget,
    pub(super) completion: Option<FramePhaseTrace>,
    pub(super) candidate: Engine,
    pub(super) candidate_charge: RichCandidateCharge,
    pub(super) event: Option<CompactNativeEvent>,
    pub(super) frame: CommittedFrame,
    pub(super) observables: AuthoritySnapshot,
    pub(super) authority: AuthoritySnapshot,
    pub(super) input_dispatcher: Option<NativeInputDispatcher>,
    pub(super) hit_test: HitTestIndex,
    pub(super) focused_node: Option<HostHandle>,
    pub(super) cursor_requires_physical_proof: bool,
    pub(super) applied_witness: Option<Arc<CompactNativeAppliedCommit>>,
    pub(super) applied_resident_bytes: usize,
    pub(super) completed_event_bytes: usize,
    pub(super) observable_text_bytes: usize,
}

impl<'a> CommitExecution<'a> {
    /// Applies the batch to a candidate engine and compacts its event; `None` after a failure
    /// outcome was published.
    pub(super) fn render(
        reporter: CommitReporter<'a>,
        runtime: &mut WorkerRuntime,
        pending: PendingCommit,
        mut rich_budget: RichExecutionBudget,
        mut completion: Option<FramePhaseTrace>,
    ) -> Option<Self> {
        let base = match runtime.pending_engine.as_mut() {
            Some(pending_engine) => pending_engine,
            None => &mut runtime.engine,
        };
        // The candidate replaces its base on success, so it takes the base's layout tree.
        let cloned = base
            .try_fork_rich_for_commit(&mut rich_budget)
            .map_err(|error| {
                BindingError::invalid_input(format!("native rich engine admission failed: {error}"))
            });
        let mut candidate = reporter.report(cloned)?;
        if reporter.full_frame {
            candidate.reset_frame_baseline();
        }
        apply_inspection_selection(reporter.state, &mut candidate);
        candidate.set_frame_inspection({
            let guard = crate::lock::lock(reporter.state);
            guard.frame_inspection.enabled()
        });
        let presented = runtime.pending_engine.is_none();
        let prior_geometry = prior_geometry(reporter.state, presented);
        let previous = PreviousReceipt {
            authority: if presented {
                runtime.authority.as_ref()
            } else {
                runtime.pending_authority.as_ref()
            },
            dispatcher: presented.then_some(&runtime.input_dispatcher),
            geometry: prior_geometry
                .as_ref()
                .map(|(context, geometry)| (context.as_ref(), geometry)),
        };
        {
            let guard = crate::lock::lock(reporter.state);
            candidate.set_motion_clock(guard.motion_clock.now_micros());
        };
        let applied = apply_pending_commit(
            &mut candidate,
            &pending,
            &runtime.terminal,
            runtime.focused_node,
            previous,
            &mut rich_budget,
            &mut completion,
        );
        let (
            event,
            frame,
            observables,
            input_dispatcher,
            hit_test,
            focused_node,
            cursor_requires_physical_proof,
            shared_geometry,
        ) = reporter.report(applied)?;
        let candidate_charge =
            reporter.report(prepare_candidate_charge(&rich_budget, reporter.state, &candidate))?;
        let observable_text_bytes = observables.text_bytes();
        let authority = observables.clone();
        let (event, applied_witness, applied_resident_bytes, completed_event_bytes) =
            reporter.report(compact_rendered_event(event, &frame, shared_geometry))?;
        Some(Self {
            reporter,
            pending,
            rich_budget,
            completion,
            candidate,
            candidate_charge,
            event: Some(event),
            frame,
            observables,
            authority,
            input_dispatcher,
            hit_test,
            focused_node,
            cursor_requires_physical_proof,
            applied_witness,
            applied_resident_bytes,
            completed_event_bytes,
            observable_text_bytes,
        })
    }

    /// Waits until the completed-event queue has room and reserves it; `false` when the commit
    /// was refused or the session ended.
    pub(super) fn reserve_event_room(&mut self) -> bool {
        let reporter = self.reporter;
        let bytes = self.completed_event_bytes;
        // Queue room and the host's presentation decision are waits on another thread, not
        // receipt work: charging them to the receipt hid where a frame's time went.
        if let Some(trace) = self.completion.as_mut() {
            trace.enter(FramePhase::Scheduling);
        }
        loop {
            let mut guard = crate::lock::lock(reporter.state);
            if guard.disposed {
                finish_in_flight(&mut guard, true, reporter.resident_bytes, false);
                reporter.signal.notify_all();
                return false;
            }
            if bytes > guard.maximum_completed_event_bytes {
                let error = BindingError::invalid_state(format!(
                    "native completed frame payload exceeds resident byte limit ({} > {})",
                    bytes, guard.maximum_completed_event_bytes
                ));
                drop(guard);
                reporter.fail(error);
                return false;
            }
            if bytes
                <= guard.maximum_completed_event_bytes.saturating_sub(guard.completed_event_bytes)
            {
                if let Err(error) = guard.reserve_completed_event(bytes) {
                    drop(guard);
                    reporter.fail(error);
                    return false;
                }
                return true;
            }
            if guard.completed.is_empty() {
                let error = retained_frame_refusal(&guard, bytes);
                drop(guard);
                reporter.fail(error);
                return false;
            }
            let Ok(guard) = reporter.signal.wait(guard) else {
                return false;
            };
            drop(guard);
        }
    }

    /// Hands the frame to the host for its decision.
    pub(super) fn await_presentation(&mut self, runtime: &mut WorkerRuntime) -> PresentationStep {
        let reporter = self.reporter;
        let Ok(deferred) = publish_prepared_presentation(
            reporter.state,
            reporter.signal,
            reporter.notifier,
            &mut self.event,
            reporter.transaction,
            self.completed_event_bytes,
            self.applied_resident_bytes,
        ) else {
            return PresentationStep::Aborted;
        };
        if !deferred {
            return PresentationStep::Immediate;
        }
        // The host takes about a frame's worth of work to decide, so the part of the write that
        // needs no decision is done in that wait instead of after it. A frame already decided
        // has no wait to fill, and one that will not be written is dropped within a stride.
        if presentation_abandoned(reporter.state).is_none() {
            if let Some(trace) = self.completion.as_mut() {
                trace.enter(FramePhase::Output);
            }
            runtime.terminal.prepare_graphics_uploads(self.frame.graphics(), &mut || {
                presentation_abandoned(reporter.state) == Some(true)
            });
        }
        if let Some(trace) = self.completion.as_mut() {
            trace.enter(FramePhase::Scheduling);
        }
        let Ok(decision) = await_presentation_decision(
            reporter.state,
            reporter.signal,
            reporter.resident_bytes,
            self.applied_resident_bytes,
        ) else {
            return PresentationStep::Aborted;
        };
        PresentationStep::Decided(decision)
    }

    /// Keeps the candidate as the pending engine after the host declined to present the frame.
    pub(super) fn discard(
        self,
        runtime: &mut WorkerRuntime,
        reply: &std::sync::mpsc::Sender<crate::BindingResult<()>>,
    ) {
        let Self { reporter, mut rich_budget, mut candidate, candidate_charge, authority, .. } =
            self;
        // The probe was never written: the terminal still shows the presented frame.
        runtime.terminal.discard_prepared_uploads();
        candidate.restore_frame_baseline(
            runtime.pending_engine.as_ref().unwrap_or(&runtime.engine).frame_baseline(),
        );
        let result = match reporter.state.lock() {
            Ok(mut guard) if !guard.disposed => {
                rich_budget.retain_candidate(
                    &mut guard,
                    runtime,
                    candidate,
                    candidate_charge,
                    true,
                );
                runtime.pending_authority = Some(authority);
                Ok(())
            }
            Ok(_) => Err(BindingError::invalid_state("native session is already disposed")),
            Err(_) => Err(BindingError::internal("native session state lock is poisoned")),
        };
        #[expect(
            clippy::let_underscore_must_use,
            reason = "the receiver may already be gone; its side owns the outcome"
        )]
        let _ = reply.send(result);
    }
}

/// The presented engine's last commit is the one whose geometry a text-only commit can share.
fn prior_geometry(
    state: &Arc<Mutex<SessionState>>,
    presented: bool,
) -> Option<(Arc<CommitContext>, Arc<NativeInteractionGeometry>)> {
    presented
        .then(|| {
            let guard = crate::lock::lock(state);
            guard.last_applied_commit.as_ref().map(|applied| {
                (Arc::clone(&applied.context), Arc::clone(&applied.applied.geometry))
            })
        })
        .flatten()
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
fn prepare_candidate_charge(
    rich_budget: &RichExecutionBudget,
    state: &Arc<Mutex<SessionState>>,
    candidate: &Engine,
) -> Result<RichCandidateCharge, BindingError> {
    state
        .lock()
        .map_err(|_| BindingError::internal("native session state lock is poisoned"))
        .and_then(|guard| rich_budget.prepare_candidate(&guard, candidate))
}

type CompactedEvent = (CompactNativeEvent, Option<Arc<CompactNativeAppliedCommit>>, usize, usize);

fn compact_rendered_event(
    event: NativeEvent,
    frame: &CommittedFrame,
    shared_geometry: Option<Arc<NativeInteractionGeometry>>,
) -> Result<CompactedEvent, BindingError> {
    let mut event = CompactNativeEvent::from_native(event, Some(frame.screen()))?;
    if let Some(shared) = shared_geometry {
        event.share_geometry(shared);
    }
    let applied_witness = event.applied.clone();
    let applied_resident_bytes = event
        .applied
        .as_ref()
        .map(|applied| compact_native_applied_resident_bytes(applied))
        .transpose()
        .map(|bytes| bytes.unwrap_or(0))?;
    let completed_event_bytes = compact_native_event_resident_bytes(&event)?;
    Ok((event, applied_witness, applied_resident_bytes, completed_event_bytes))
}

fn retained_frame_refusal(guard: &SessionState, bytes: usize) -> BindingError {
    guard.completed_event_bytes.checked_add(bytes).map_or_else(
        || BindingError::internal("native completed event resident-byte accounting overflowed"),
        |required| {
            BindingError::invalid_state(format!(
                "native completed frame payload plus retained applied frame exceeds resident byte limit ({} > {})",
                required, guard.maximum_completed_event_bytes
            ))
        },
    )
}
