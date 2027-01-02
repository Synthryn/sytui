//! The output write and the guarded publication stage of one worker commit.

use std::sync::Arc;
use sytui_engine::{CommittedFrame, Engine, FramePhase, FramePhaseTrace};

use super::super::super::coordinator::FrameEncoding;
use super::super::super::inspection::InspectionWitness;
#[cfg(test)]
use super::super::super::types::WorkerPanicPoint;
use super::super::super::types::{
    AppliedCommit, CommitContext, CompletedCommit, CompletedInput, OutputRecord, PendingCommit,
    SessionState, WorkerCompletionReceiptState, WorkerOperationKind,
    commit_context_allocated_bytes,
};
use super::super::super::{
    AuthoritySnapshot, CompactNativeAppliedCommit, CompactNativeEvent, HostHandle,
    NativeFrameWarning, NativeInputDispatcher,
};
use super::super::clocks::{NativeReadyPublicationClock, NativeWorkerCompletionReceipt};
use super::super::deferred_uploads::DeferredUploads;
use super::super::outcome::{
    finish_in_flight, mark_in_flight_published, release_reserved_completed_event,
};
use super::super::pointer_shape::refresh_pointer_shape;
use super::super::presentation::PresentationDecision;
use super::super::runtime::WorkerRuntime;
use super::super::witness::{refresh_completed_input_witness, refresh_pending_input_witness};
use super::execution::{CommitExecution, CommitReporter};
use super::output::{CommitOutputContext, frame_warnings, log_frame_commit, write_commit_output};
use crate::{BindingError, BindingResult};
use std::sync::atomic::AtomicBool;

pub(super) struct WrittenFrame {
    output: Vec<u8>,
    /// Bytes sent to the terminal, also when they are not returned in `output`.
    written_bytes: usize,
    deferred_cells: usize,
    reserved_bytes: usize,
}

/// Resolved before the session lock is taken.
struct PublicationPlan {
    output_len: usize,
    record: Option<OutputRecord>,
    deferred_uploads: Option<DeferredUploads>,
    applied_context: Arc<CommitContext>,
    context_allocated_bytes: usize,
    warnings: Vec<NativeFrameWarning>,
    recovering: bool,
}

struct FrameOutcome {
    transaction: u64,
    record: Option<OutputRecord>,
    event: Option<CompactNativeEvent>,
    completed_event_bytes: usize,
    applied_resident_bytes: usize,
    revision: u64,
    warnings: Vec<NativeFrameWarning>,
    /// The part of the completion receipt that is not a duration.
    costs: NativeWorkerCompletionReceipt,
}

fn fail_publication(guard: &mut SessionState, reporter: CommitReporter<'_>, error: BindingError) {
    guard.worker_failure = Some(error);
    finish_in_flight(guard, true, reporter.resident_bytes, false);
    guard.in_flight_work = None;
    reporter.signal.notify_all();
}

impl CommitExecution<'_> {
    /// `None` after the failure was published to every waiter.
    pub(super) fn write_output(
        &mut self,
        runtime: &mut WorkerRuntime,
        cancel: &Arc<AtomicBool>,
        presentation: Option<&PresentationDecision>,
    ) -> Option<WrittenFrame> {
        let reporter = self.reporter;
        let reserved_bytes = if presentation.is_some() {
            self.applied_resident_bytes
        } else {
            self.completed_event_bytes
        };
        if let Some(trace) = self.completion.as_mut() {
            trace.enter(FramePhase::Output);
        }
        // The verdict the frame was composed under, read before the write records its uploads.
        let deferred_cells = runtime.terminal.deferred_upload_count(self.frame.graphics());
        let output_result = write_commit_output(
            reporter.state,
            reporter.signal,
            reporter.notifier,
            runtime,
            &self.frame,
            cancel,
            CommitOutputContext {
                full_frame: reporter.full_frame,
                transaction: reporter.transaction,
                resident_bytes: reporter.resident_bytes,
                cursor_requires_physical_proof: self.cursor_requires_physical_proof,
                animated: self
                    .applied_witness
                    .as_ref()
                    .is_some_and(|applied| applied.schedules_motion()),
            },
        );
        match output_result {
            Ok((output, written_bytes)) => {
                runtime.encoded_as =
                    Some(FrameEncoding::of(&runtime.terminal, &self.pending.context));
                let deferred_cells = runtime.terminal.owed_uploads(deferred_cells);
                Some(WrittenFrame { output, written_bytes, deferred_cells, reserved_bytes })
            }
            Err(error) => {
                release_reserved_completed_event(reporter.state, reporter.signal, reserved_bytes);
                // The commit failure is already published; tell the waiting
                // presentation too so it reports it rather than a disposal.
                settle_presentation(presentation, Err(error));
                None
            }
        }
    }

    pub(super) fn publish(
        mut self,
        runtime: &mut WorkerRuntime,
        presentation: Option<&PresentationDecision>,
        written: WrittenFrame,
    ) {
        let reporter = self.reporter;
        let transaction = reporter.transaction;
        if let Some(trace) = self.completion.as_mut() {
            trace.enter(FramePhase::Scheduling);
        }
        let reserved_bytes = written.reserved_bytes;
        let costs = NativeWorkerCompletionReceipt {
            output_bytes: written.written_bytes as u64,
            caches: self.candidate.pixel_cache_stats(),
            ..NativeWorkerCompletionReceipt::default()
        };
        let Some(plan) = PublicationPlan::new(
            reporter,
            self.pending,
            &self.frame,
            written,
            self.applied_witness.as_ref(),
            self.cursor_requires_physical_proof,
        ) else {
            return;
        };
        if !wait_for_output_capacity(reporter, plan.output_len, reserved_bytes) {
            return;
        }

        // Serialize publication of the ready edge with handler replacement.
        // The capacity check above may release the state lock while waiting;
        // reacquiring both locks in this order prevents a replacement from
        // rearming the same completion just before its worker wake.
        #[cfg(test)]
        reporter
            .notifier
            .panic_worker_at(WorkerOperationKind::Commit, WorkerPanicPoint::BeforePublication);
        let dispatch = crate::lock::lock(&reporter.notifier.dispatch);
        let mut guard = crate::lock::lock(reporter.state);
        if guard.disposed {
            finish_in_flight(&mut guard, true, reporter.resident_bytes, false);
            reporter.signal.notify_all();
            return;
        }
        let ready_edge = !guard.has_ready_work();
        FrameOutcome {
            transaction,
            record: plan.record,
            event: self.event.take(),
            completed_event_bytes: self.completed_event_bytes,
            applied_resident_bytes: self.applied_resident_bytes,
            revision: self.frame.revision(),
            warnings: plan.warnings,
            costs,
        }
        .record(&mut guard, self.completion.as_ref());
        let mut replaced_commit = None;
        if let Some(applied) = self.applied_witness {
            let next = AppliedCommit {
                transaction,
                context: Arc::clone(&plan.applied_context),
                context_allocated_bytes: plan.context_allocated_bytes,
                hit_test: self.hit_test,
                shown: self.frame.composite().clone(),
                applied,
                applied_resident_bytes: self.applied_resident_bytes,
                observable_text_bytes: self.observable_text_bytes,
                observables: self.observables,
            };
            let (context, frame) = (&plan.applied_context, &self.frame);
            replaced_commit =
                match install_applied_commit(&mut guard, next, &self.candidate, context, frame) {
                    Ok(replaced) => replaced,
                    Err(error) => return fail_publication(&mut guard, reporter, error),
                };
        }
        guard.motion_hold = runtime.terminal.motion_hold();
        refresh_input_witnesses(
            &mut guard,
            &self.candidate,
            transaction,
            &plan.applied_context,
            plan.context_allocated_bytes,
            self.focused_node,
            plan.recovering,
        );
        let replaced_engines = self.rich_budget.retain_candidate(
            &mut guard,
            runtime,
            self.candidate,
            self.candidate_charge,
            false,
        );
        runtime.deferred_uploads = plan.deferred_uploads;
        adopt_presented_state(runtime, self.input_dispatcher, self.authority, self.focused_node);
        finish_in_flight(&mut guard, true, reporter.resident_bytes, false);
        guard.in_flight_work = None;
        settle_presentation(presentation, Ok(()));
        drop(guard);
        notify_commit_published(reporter, runtime, self.completion.as_mut(), ready_edge);
        drop(dispatch);
        // The host reads and submits under both locks; it does not wait for what this frees.
        drop((replaced_commit, replaced_engines));
        #[cfg(test)]
        reporter
            .notifier
            .panic_worker_at(WorkerOperationKind::Commit, WorkerPanicPoint::AfterPublication);
    }
}

impl PublicationPlan {
    /// `None` after the reserved event bytes were released and the failure published.
    fn new(
        reporter: CommitReporter<'_>,
        pending: PendingCommit,
        frame: &CommittedFrame,
        written: WrittenFrame,
        applied_witness: Option<&Arc<CompactNativeAppliedCommit>>,
        cursor_requires_physical_proof: bool,
    ) -> Option<Self> {
        let transaction = reporter.transaction;
        let warnings = frame_warnings(frame);
        let output_len = written.output.len();
        let output_frame = pending.context.frame.clone().unwrap_or_else(|| {
            applied_witness.map_or_else(
                || format!("native-{transaction}"),
                |applied| applied.frame_hash().to_owned(),
            )
        });
        let root_epoch = pending.context.root_epoch;
        let deferred_uploads = DeferredUploads::after_commit(
            written.deferred_cells,
            &pending,
            &output_frame,
            cursor_requires_physical_proof,
        );
        let recovering = pending.recovery_for.is_some();
        let mut applied_context = pending.context;
        applied_context.shrink_to_fit();
        let applied_context = Arc::new(applied_context);
        let context_allocated_bytes = match commit_context_allocated_bytes(&applied_context) {
            Ok(bytes) => bytes,
            Err(error) => {
                release_reserved_completed_event(
                    reporter.state,
                    reporter.signal,
                    written.reserved_bytes,
                );
                reporter.fail(error);
                return None;
            }
        };
        let record = (!written.output.is_empty()).then_some(OutputRecord {
            transaction,
            frame: output_frame,
            root_epoch,
            bytes: written.output,
            offset: 0,
        });
        Some(Self {
            output_len,
            record,
            deferred_uploads,
            applied_context,
            context_allocated_bytes,
            warnings,
            recovering,
        })
    }
}

impl FrameOutcome {
    fn record(self, guard: &mut SessionState, completion: Option<&FramePhaseTrace>) {
        if let Some(record) = self.record {
            guard.output.push_back(record);
        }
        if let Some(trace) = completion {
            guard.record_completion_receipt(
                self.transaction,
                WorkerCompletionReceiptState {
                    receipt: self.costs.with_phases(trace.finish()),
                    ready_signaled: false,
                    ready_publication_micros: None,
                },
            );
        }
        if let Some(event) = self.event {
            guard.completed.push_back(CompletedCommit::Event {
                event: Box::new(event),
                resident_bytes: self.completed_event_bytes,
                applied_resident_bytes: self.applied_resident_bytes,
            });
        }
        mark_in_flight_published(guard, false);
        guard.last_frame_revision = Some(self.revision);
        guard.last_frame_warnings = self.warnings;
    }
}

/// Waits for room in the output queue; `false` when the session was disposed meanwhile.
fn wait_for_output_capacity(
    reporter: CommitReporter<'_>,
    output_len: usize,
    reserved_bytes: usize,
) -> bool {
    loop {
        let mut guard = crate::lock::lock(reporter.state);
        if guard.disposed {
            finish_in_flight(&mut guard, true, reporter.resident_bytes, false);
            reporter.signal.notify_all();
            return false;
        }
        if output_len <= guard.maximum_output.saturating_sub(guard.pending_output_bytes())
            && !(output_len > 0 && guard.output.len() >= guard.maximum_output_records)
        {
            return true;
        }
        #[cfg(test)]
        let Ok(mut guard) = reporter.signal.wait({
            guard.output_capacity_waiting = true;
            guard
        }) else {
            release_reserved_completed_event(reporter.state, reporter.signal, reserved_bytes);
            return false;
        };
        #[cfg(not(test))]
        let Ok(guard) = reporter.signal.wait(guard) else {
            release_reserved_completed_event(reporter.state, reporter.signal, reserved_bytes);
            return false;
        };
        #[cfg(test)]
        {
            guard.output_capacity_waiting = false;
        };
        drop(guard);
    }
}

fn install_applied_commit(
    guard: &mut SessionState,
    next: AppliedCommit,
    candidate: &Engine,
    applied_context: &CommitContext,
    frame: &CommittedFrame,
) -> Result<Option<AppliedCommit>, BindingError> {
    let witness = InspectionWitness {
        transaction: next.transaction,
        session_generation: applied_context.session_generation,
        scene_revision: applied_context.scene_revision,
        root_epoch: applied_context.root_epoch,
    };
    let replaced = guard.replace_last_applied_commit(next)?;
    guard.install_style_inspection(candidate, witness);
    guard.install_frame_inspection(candidate, witness);
    guard.last_input_observation = None;
    guard.last_event_observations.clear();
    #[cfg(test)]
    {
        guard.last_graphics = Some(frame.graphics().clone());
    }
    #[cfg(not(test))]
    let _ = frame;
    Ok(replaced)
}
fn refresh_input_witnesses(
    guard: &mut SessionState,
    candidate: &Engine,
    transaction: u64,
    context: &Arc<CommitContext>,
    context_allocated_bytes: usize,
    focused_node: Option<HostHandle>,
    recovering: bool,
) {
    if recovering {
        guard.output_desynchronized = false;
        guard.full_frame_pending = false;
        guard.recovery_transaction = None;
    }
    if let Err(error) = refresh_pending_input_witness(
        guard,
        candidate,
        transaction,
        context,
        context_allocated_bytes,
        focused_node,
    ) {
        guard.completed_input.push_back(CompletedInput::Error(error));
    }
    // Recovery retags input admitted while the output edge was uncertain, including
    // completions that were already published to native state.
    if recovering
        && let Err(error) = refresh_completed_input_witness(
            guard,
            candidate,
            transaction,
            context,
            context_allocated_bytes,
            focused_node,
        )
    {
        guard.completed_input.push_back(CompletedInput::Error(error));
    }
}

fn dispatch_commit_wake(notifier: &super::super::dispatch::WakeNotifier) {
    #[expect(
        clippy::let_underscore_must_use,
        reason = "best-effort wake notification after the outcome is already recorded"
    )]
    let _ = notifier.dispatch_worker_held(WorkerOperationKind::Commit);
}

fn notify_commit_published(
    reporter: CommitReporter<'_>,
    runtime: &WorkerRuntime,
    completion: Option<&mut FramePhaseTrace>,
    ready_edge: bool,
) {
    let (state, signal, notifier) = (reporter.state, reporter.signal, reporter.notifier);
    if let Some(trace) = completion {
        // A timed commit dispatches the wake before the final notify so
        // the ready-signaling phase covers the whole wake path.
        if ready_edge {
            dispatch_commit_wake(notifier);
        }
        let ready_publication_micros = {
            let clock = crate::lock::lock(&runtime.ready_publication_clock);
            clock.as_ref().map(NativeReadyPublicationClock::now_micros)
        };
        {
            let mut guard = crate::lock::lock(state);
            let recorded = guard.worker_completion_receipts.get(&reporter.transaction);
            let receipt = recorded
                .map_or_else(Default::default, |state| state.receipt)
                .with_phases(trace.finish());
            log_frame_commit(reporter.transaction, &receipt);
            if let Some(state) = guard.worker_completion_receipts.get_mut(&reporter.transaction) {
                state.receipt = receipt;
                state.ready_signaled = true;
                state.ready_publication_micros = ready_publication_micros;
            }
        }
        signal.notify_all();
    } else if cfg!(feature = "standalone") {
        if ready_edge {
            dispatch_commit_wake(notifier);
        }
        signal.notify_all();
    } else {
        signal.notify_all();
        if ready_edge {
            dispatch_commit_wake(notifier);
        }
    }
}

fn adopt_presented_state(
    runtime: &mut WorkerRuntime,
    input_dispatcher: Option<NativeInputDispatcher>,
    authority: AuthoritySnapshot,
    focused_node: Option<HostHandle>,
) {
    if let Some(input_dispatcher) = input_dispatcher {
        runtime.input_dispatcher = input_dispatcher;
    }
    runtime.authority = Some(authority);
    runtime.pending_authority = None;
    runtime.focused_node = focused_node;
    refresh_pointer_shape(runtime);
}

fn settle_presentation(presentation: Option<&PresentationDecision>, result: BindingResult<()>) {
    if let Some(PresentationDecision { completion, .. }) = presentation {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "the receiver may already be gone; its side owns the outcome"
        )]
        let _ = completion.send(result);
    }
}
