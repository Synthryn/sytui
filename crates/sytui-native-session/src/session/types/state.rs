//! Mutable state of one session, with the accounting of its pending work.

use std::collections::BTreeSet;
use std::sync::{Mutex, MutexGuard};

use super::super::{
    Arc, BTreeMap, BindingError, BindingResult, DEFAULT_COLUMNS, DEFAULT_OUTPUT_BYTES,
    DEFAULT_ROWS, InputParser, NativeEventObservation, NativeFrameWarning, NativeInputObservation,
    NativeTerminalObservation, SessionId, TerminalEventAssembler, VecDeque,
};
use super::{
    AppliedCommit, CommitContext, CompletedCommit, CompletedInput, DEFAULT_COMPLETED_EVENT_BYTES,
    DEFAULT_EVENT_LIMIT, DEFAULT_PENDING_WORK_BYTES, DEFAULT_RESIDENT_WORK_BYTES, EngineRead,
    InFlightWork, MAX_AUTHORITY_SNAPSHOT_TEXT_BYTES, MAX_COMPLETION_RECEIPTS,
    MAX_PENDING_OUTPUT_RECORDS, NativeHostRouteWitness, NativeTerminalControl,
    NativeVectorGraphicsEvidence, OutputRecord, PendingWork, PreparedPresentation,
    WorkerCompletionReceiptState, commit_context_allocated_bytes, output_recovery_error,
    oversized_commit_bytes, queued_rich_bytes,
};
use crate::messages::{QUEUE_FULL_REFUSAL, RESIDENT_LIMIT_REFUSAL};
use crate::types::KeptGeometry;
use sytui_engine::BTREE_NODE_ALLOCATION_FLOOR;

#[cfg(test)]
use sytui_engine::GraphicsFramePlan;
pub(crate) fn lock_state(
    state: &Mutex<SessionState>,
) -> BindingResult<MutexGuard<'_, SessionState>> {
    state.lock().map_err(|_| BindingError::internal("native session state lock is poisoned"))
}

#[expect(
    clippy::struct_excessive_bools,
    reason = "Session admission and lifecycle gates are independent state bits."
)]
pub(crate) struct SessionState {
    pub(crate) disposed: bool,
    /// Which writes above a split footer reached the terminal.
    pub(crate) written_above: super::completion::WrittenTickets,
    /// The app is closing: prints wait for no answer of the terminal.
    pub(crate) footer_answers_ended: bool,
    pub(crate) deferred_presentation: bool,
    pub(crate) prepared_presentation: Option<PreparedPresentation>,
    /// Transactions written for a terminal control before the host decided them. A suspend writes
    /// every frame queued ahead of it, and the host decides about each only afterwards.
    pub(crate) released_presentations: BTreeSet<u64>,
    pub(crate) worker_failure: Option<BindingError>,
    pub(crate) output_desynchronized: bool,
    pub(crate) full_frame_pending: bool,
    pub(crate) recovery_transaction: Option<u64>,
    pub(crate) work: VecDeque<PendingWork>,
    /// Reads the worker serves between units of work; they never queue behind input.
    pub(crate) engine_reads: VecDeque<EngineRead>,
    pub(crate) completed: VecDeque<CompletedCommit>,
    pub(crate) worker_completion_receipts: BTreeMap<u64, WorkerCompletionReceiptState>,
    pub(crate) worker_completion_probe_enabled: bool,
    pub(crate) completed_input: VecDeque<CompletedInput>,
    pub(crate) in_flight: usize,
    pub(crate) in_flight_commits: usize,
    pub(crate) in_flight_input: usize,
    pub(crate) in_flight_work: Option<InFlightWork>,
    pub(crate) event_limit: usize,
    pub(crate) input_parser: InputParser,
    pub(crate) assembler: Option<TerminalEventAssembler>,
    pub(crate) frame_columns: u16,
    pub(crate) frame_rows: u16,
    /// Size of the newest admitted resize, which the worker may not have executed yet.
    pub(crate) last_resize: Option<(u16, u16)>,
    pub(crate) startup_probes_in_flight: bool,
    /// A write waits for a terminal that has stopped reading.
    pub(crate) output_stopped: bool,
    /// Screen rows above the view, `None` while unknown.
    pub(crate) pointer_rows_above: Option<u16>,
    pub(crate) motion_hold: Option<crate::terminal::MotionHold>,
    pub(crate) next_input_timestamp: u64,
    pub(crate) input_deadline_generation: u64,
    pub(crate) next_input_admission: u64,
    pub(crate) last_frame_revision: Option<u64>,
    pub(crate) last_frame_warnings: Vec<NativeFrameWarning>,
    pub(crate) last_applied_commit: Option<AppliedCommit>,
    /// Advances whenever `last_applied_commit` is replaced or cleared, so hosts can cache the witness.
    pub(crate) last_applied_commit_epoch: u64,
    pub(crate) inspection: crate::session::inspection::InspectionState,
    pub(crate) frame_inspection: crate::session::frame_inspection::FrameInspectionState,
    /// Evaluation time of transitions and animations; advanced only by tests.
    pub(crate) motion_clock: crate::session::SessionMotionClock,
    pub(crate) retained_observable_text_bytes: usize,
    pub(crate) last_input_observation: Option<NativeInputObservation>,
    pub(crate) last_event_observations: Vec<NativeEventObservation>,
    pub(crate) terminal_observation: Option<NativeTerminalObservation>,
    pub(crate) host_route_witness: Option<NativeHostRouteWitness>,
    pub(crate) native_graphics_evidence: Option<NativeVectorGraphicsEvidence>,
    pub(crate) next_native_route_generation: u64,
    #[cfg(test)]
    pub(crate) last_graphics: Option<GraphicsFramePlan>,
    pub(crate) last_failed_commit_transaction: Option<u64>,
    pub(crate) last_failed_commit_requires_recovery: bool,
    /// Geometry the host last received through the delta drain; later drains send only changes.
    pub(crate) host_geometry: Option<Arc<KeptGeometry>>,
    /// The newest frames the host drain delivered as headers; the host reads their tables on
    /// demand. Their bytes count toward `maximum_completed_event_bytes` beside the events.
    pub(crate) host_frames: VecDeque<crate::session::commit::HostFrame>,
    pub(crate) output: VecDeque<OutputRecord>,
    pub(crate) maximum_output: usize,
    /// Resident bound for completed events and the optional records beside them.
    pub(crate) maximum_completed_event_bytes: usize,
    pub(crate) maximum_output_records: usize,
    #[cfg(test)]
    pub(crate) output_capacity_waiting: bool,
    /// How long a frame waits for its pictures, in place of the real bound.
    #[cfg(test)]
    pub(crate) longest_picture_wait: Option<std::time::Duration>,
    /// Rich reservations the worker has requested, and the one call to refuse once.
    #[cfg(test)]
    pub(crate) rich_reserve_calls: usize,
    #[cfg(test)]
    pub(crate) refuse_rich_reserve_call: Option<usize>,
    pub(crate) completed_event_bytes: usize,
    pub(crate) maximum_pending_work_bytes: usize,
    pub(crate) maximum_resident_work_bytes: usize,
    pub(crate) pending_work_bytes: usize,
    pub(crate) rich_queued_bytes: usize,
    pub(crate) rich_presented_bytes: usize,
    pub(crate) rich_discarded_bytes: usize,
    pub(crate) rich_execution_bytes: usize,
}

impl Default for SessionState {
    fn default() -> Self {
        Self::with_event_limit(DEFAULT_EVENT_LIMIT)
    }
}

impl SessionState {
    pub(crate) fn with_event_limit(event_limit: usize) -> Self {
        let assembler =
            SessionId::new(1).ok().and_then(|session| TerminalEventAssembler::new(session).ok());
        Self {
            disposed: false,
            written_above: super::completion::WrittenTickets::default(),
            footer_answers_ended: false,
            deferred_presentation: false,
            prepared_presentation: None,
            released_presentations: BTreeSet::new(),
            worker_failure: None,
            output_desynchronized: false,
            full_frame_pending: false,
            recovery_transaction: None,
            work: VecDeque::new(),
            engine_reads: VecDeque::new(),
            completed: VecDeque::new(),
            worker_completion_receipts: BTreeMap::new(),
            worker_completion_probe_enabled: false,
            completed_input: VecDeque::new(),
            in_flight: 0,
            in_flight_commits: 0,
            in_flight_input: 0,
            in_flight_work: None,
            event_limit: event_limit.max(1),
            input_parser: InputParser::new(),
            assembler,
            frame_columns: DEFAULT_COLUMNS,
            frame_rows: DEFAULT_ROWS,
            last_resize: None,
            startup_probes_in_flight: false,
            output_stopped: false,
            pointer_rows_above: None,
            motion_hold: None,
            next_input_timestamp: 1,
            input_deadline_generation: 0,
            next_input_admission: 1,
            last_frame_revision: None,
            last_frame_warnings: Vec::new(),
            last_applied_commit: None,
            last_applied_commit_epoch: 0,
            inspection: crate::session::inspection::InspectionState::default(),
            frame_inspection: crate::session::frame_inspection::FrameInspectionState::default(),
            motion_clock: crate::session::SessionMotionClock::new(),
            retained_observable_text_bytes: 0,
            last_input_observation: None,
            last_event_observations: Vec::new(),
            terminal_observation: None,
            host_route_witness: None,
            native_graphics_evidence: None,
            next_native_route_generation: 1,
            #[cfg(test)]
            last_graphics: None,
            last_failed_commit_transaction: None,
            last_failed_commit_requires_recovery: false,
            host_geometry: None,
            host_frames: VecDeque::new(),
            output: VecDeque::new(),
            maximum_output: DEFAULT_OUTPUT_BYTES,
            maximum_completed_event_bytes: DEFAULT_COMPLETED_EVENT_BYTES,
            maximum_output_records: MAX_PENDING_OUTPUT_RECORDS,
            #[cfg(test)]
            output_capacity_waiting: false,
            #[cfg(test)]
            longest_picture_wait: None,
            #[cfg(test)]
            rich_reserve_calls: 0,
            #[cfg(test)]
            refuse_rich_reserve_call: None,
            completed_event_bytes: 0,
            maximum_pending_work_bytes: DEFAULT_PENDING_WORK_BYTES,
            maximum_resident_work_bytes: DEFAULT_RESIDENT_WORK_BYTES,
            pending_work_bytes: 0,
            rich_queued_bytes: 0,
            rich_presented_bytes: 0,
            rich_discarded_bytes: 0,
            rich_execution_bytes: 0,
        }
    }
}

impl SessionState {
    pub(crate) fn clear_queued_work(&mut self) -> BindingResult<()> {
        let rich = queued_rich_bytes(&self.work)?;
        self.work.clear();
        self.release_rich_queued(rich)
    }

    pub(crate) fn dispose(&mut self) -> BindingResult<()> {
        if self.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }

        self.disposed = true;
        self.clear_queued_work()?;
        self.prepared_presentation = None;
        self.released_presentations.clear();
        self.last_applied_commit = None;
        self.last_applied_commit_epoch = self.last_applied_commit_epoch.wrapping_add(1);
        self.inspection.dispose();
        self.frame_inspection.dispose();
        self.retained_observable_text_bytes = 0;
        self.clear_completed();
        self.completed_input.clear();
        self.pending_work_bytes = 0;
        self.in_flight = 0;
        self.in_flight_commits = 0;
        self.in_flight_input = 0;
        self.in_flight_work = None;
        self.input_parser.clear();
        self.assembler = None;
        self.last_frame_revision = None;
        self.last_frame_warnings.clear();
        self.last_input_observation = None;
        self.last_event_observations.clear();
        self.terminal_observation = None;
        self.host_route_witness = None;
        self.native_graphics_evidence = None;
        #[cfg(test)]
        {
            self.last_graphics = None;
        }
        self.next_input_timestamp = 1;
        self.input_deadline_generation = 0;
        self.next_input_admission = 1;
        self.output.clear();
        self.host_frames.clear();
        self.full_frame_pending = false;
        self.recovery_transaction = None;
        self.last_failed_commit_transaction = None;
        self.last_failed_commit_requires_recovery = false;
        Ok(())
    }

    pub(crate) fn clear_completed(&mut self) {
        self.completed.clear();
        self.worker_completion_receipts.clear();
        self.worker_completion_probe_enabled = false;
        self.completed_event_bytes =
            self.last_applied_commit.as_ref().map_or(0, |applied| applied.applied_resident_bytes);
    }

    pub(crate) fn take_completed_front(&mut self) -> BindingResult<Option<CompletedCommit>> {
        let Some(completed) = self.completed.front() else { return Ok(None) };
        let resident_bytes = completed.resident_bytes();
        let retained_applied_bytes = match completed {
            CompletedCommit::Event { event, applied_resident_bytes, .. }
                if self.last_applied_commit.as_ref().is_some_and(|applied| {
                    event
                        .applied
                        .as_ref()
                        .is_some_and(|candidate| Arc::ptr_eq(&applied.applied, candidate))
                }) || self.prepared_presentation.as_ref().is_some_and(|prepared| {
                    event.transaction.parse::<u64>().ok() == Some(prepared.transaction)
                }) =>
            {
                *applied_resident_bytes
            }
            CompletedCommit::Event { .. } | CompletedCommit::Error(_) => 0,
        };
        let released_bytes =
            resident_bytes.checked_sub(retained_applied_bytes).ok_or_else(|| {
                BindingError::internal(
                    "native completed event resident-byte accounting underflowed",
                )
            })?;
        let remaining =
            self.completed_event_bytes.checked_sub(released_bytes).ok_or_else(|| {
                BindingError::internal(
                    "native completed event resident-byte accounting underflowed",
                )
            })?;
        let completed = self.completed.pop_front().ok_or_else(|| {
            BindingError::internal("native completion queue changed while draining")
        })?;
        // The standalone probe consumes a receipt with its event. Opt-in host
        // receipts stay readable after the drain and are bounded by
        // `record_completion_receipt` instead.
        if let (true, CompletedCommit::Event { event, .. }) =
            (self.worker_completion_probe_enabled, &completed)
            && let Ok(transaction) = event.transaction.parse::<u64>()
        {
            self.worker_completion_receipts.remove(&transaction);
        }
        self.completed_event_bytes = remaining;
        Ok(Some(completed))
    }

    pub(crate) fn reserve_completed_event(&mut self, resident_bytes: usize) -> BindingResult<()> {
        let next = self.completed_event_bytes.checked_add(resident_bytes).ok_or_else(|| {
            BindingError::internal("native completed event resident-byte accounting overflowed")
        })?;
        if next > self.maximum_completed_event_bytes {
            return Err(BindingError::invalid_state(format!(
                "native completed frame payload exceeds resident byte limit ({} > {})",
                next, self.maximum_completed_event_bytes
            )));
        }
        self.completed_event_bytes = next;
        self.yield_optional_residents_over_limit();
        Ok(())
    }

    pub(crate) fn release_completed_event(&mut self, resident_bytes: usize) -> BindingResult<()> {
        self.completed_event_bytes =
            self.completed_event_bytes.checked_sub(resident_bytes).ok_or_else(|| {
                BindingError::internal(
                    "native completed event resident-byte accounting underflowed",
                )
            })?;
        Ok(())
    }

    pub(crate) fn checked_pending_work_total(&self, additional: usize) -> BindingResult<usize> {
        self.checked_pending_work_with_rich(additional, 0, 0).map(|(pending, _)| pending)
    }

    /// Like [`Self::checked_pending_work_total`] for new input that binds to `context`: the
    /// context is charged to the limits unless a queued input already shares it. Input has the
    /// queue bound to itself beside a commit that exceeds it alone: that commit may be the first
    /// one, which waits for the terminal's answers to know what it is laid out for.
    pub(crate) fn checked_pending_input_total(
        &self,
        additional: usize,
        context: &Arc<CommitContext>,
        context_bytes: usize,
    ) -> BindingResult<usize> {
        if self.output_stopped {
            return self.checked_control_input_total(additional, context, context_bytes);
        }
        let beside = oversized_commit_bytes(
            &self.work,
            self.in_flight_work.as_ref(),
            self.maximum_pending_work_bytes,
        );
        let context_extra = self.unshared_context_bytes(context, context_bytes);
        self.checked_work_beside(additional, 0, context_extra, beside).map(|(pending, _)| pending)
    }

    /// Control-plane admission (terminate, interrupt, hangup, quit): exempt from the queue
    /// byte bound so shutdown is never refused behind an oversized queued commit. The
    /// event-count bound and the shared resident limit still apply.
    pub(crate) fn checked_control_input_total(
        &self,
        additional: usize,
        context: &Arc<CommitContext>,
        context_bytes: usize,
    ) -> BindingResult<usize> {
        let pending = self.pending_work_bytes.checked_add(additional).ok_or_else(|| {
            BindingError::internal("native pending work resident-byte accounting overflowed")
        })?;
        let charged = pending
            .checked_add(self.unshared_context_bytes(context, context_bytes))
            .ok_or_else(|| {
                BindingError::internal("native pending work resident-byte accounting overflowed")
            })?;
        self.ensure_pending_residency(
            charged,
            self.rich_queued_bytes,
            self.rich_execution_bytes,
            true,
        )?;
        Ok(pending)
    }

    /// `context_extra` is resident context not yet referenced by queued work; it counts
    /// toward the limits but not toward `pending_work_bytes`.
    pub(crate) fn checked_pending_work_with_rich(
        &self,
        additional: usize,
        rich: usize,
        context_extra: usize,
    ) -> BindingResult<(usize, usize)> {
        self.checked_work_beside(additional, rich, context_extra, 0)
    }

    /// [`Self::checked_pending_work_with_rich`] with `beside` bytes left out of the queue bound.
    fn checked_work_beside(
        &self,
        additional: usize,
        rich: usize,
        context_extra: usize,
        beside: usize,
    ) -> BindingResult<(usize, usize)> {
        let pending = self.pending_work_bytes.checked_add(additional).ok_or_else(|| {
            BindingError::internal("native pending work resident-byte accounting overflowed")
        })?;
        let charged = pending.checked_add(context_extra).ok_or_else(|| {
            BindingError::internal("native pending work resident-byte accounting overflowed")
        })?;
        let queued = self.rich_queued_bytes.checked_add(rich).ok_or_else(|| {
            BindingError::internal("native rich queued-byte accounting overflowed")
        })?;
        self.ensure_queue_residency(charged, queued, beside)?;
        // Queued and executing work drains and releases its bytes, so only an otherwise
        // idle session reports the limit as permanent.
        let drainable = self
            .pending_work_bytes
            .saturating_add(self.rich_queued_bytes)
            .saturating_add(self.rich_execution_bytes)
            > 0;
        self.ensure_pending_residency(charged, queued, self.rich_execution_bytes, drainable)?;
        Ok((pending, queued))
    }

    /// Like [`Self::checked_pending_work_with_rich`] for work the queue byte bound must not refuse:
    /// the one commit that recovers the output, which the queue drains behind, a suspend or resume,
    /// whose caller waits for it, and the route that the next frame names. The resident limit still
    /// applies.
    pub(crate) fn checked_exempt_work(
        &self,
        additional: usize,
        rich: usize,
    ) -> BindingResult<(usize, usize)> {
        let pending = self.pending_work_bytes.checked_add(additional).ok_or_else(|| {
            BindingError::internal("native pending work resident-byte accounting overflowed")
        })?;
        let queued = self.rich_queued_bytes.checked_add(rich).ok_or_else(|| {
            BindingError::internal("native rich queued-byte accounting overflowed")
        })?;
        self.ensure_pending_residency(pending, queued, self.rich_execution_bytes, true)?;
        Ok((pending, queued))
    }

    /// Visits each distinct context shared by queued, in-flight and completed input.
    fn for_each_input_context(&self, mut visit: impl FnMut(&Arc<CommitContext>, usize)) {
        let mut seen: Vec<*const CommitContext> = Vec::new();
        let mut once = |context: &Arc<CommitContext>, bytes: usize| {
            let identity = Arc::as_ptr(context);
            if !seen.contains(&identity) {
                seen.push(identity);
                visit(context, bytes);
            }
        };
        for work in &self.work {
            if let PendingWork::Input(pending) | PendingWork::Resize { pending, .. } = work {
                once(&pending.context, pending.context_bytes);
            }
        }
        if let Some(InFlightWork::Input { identity, .. }) = self.in_flight_work.as_ref() {
            once(&identity.context, identity.context_bytes);
        }
        for completed in &self.completed_input {
            if let CompletedInput::Event(pending) | CompletedInput::Unavailable(pending) = completed
            {
                once(&pending.context, pending.context_bytes);
            }
        }
    }

    /// Each context is charged once however many inputs share it, without the bindings and states
    /// of the applied one: those are there without the input.
    pub(crate) fn shared_context_bytes(&self) -> usize {
        let mut total = 0_usize;
        self.for_each_input_context(|context, bytes| {
            total = total.saturating_add(self.bytes_beside_applied(context, bytes));
        });
        total
    }

    fn bytes_beside_applied(&self, context: &CommitContext, bytes: usize) -> usize {
        self.last_applied_commit.as_ref().map_or(bytes, |applied| {
            bytes.saturating_sub(context.evidence_bytes_shared_with(&applied.context))
        })
    }

    fn unshared_context_bytes(&self, context: &Arc<CommitContext>, bytes: usize) -> usize {
        let mut shared = false;
        self.for_each_input_context(|known, _| shared |= Arc::ptr_eq(known, context));
        if shared { 0 } else { self.bytes_beside_applied(context, bytes) }
    }

    /// The queue stays within `maximum_pending_work_bytes`; the engines the
    /// worker keeps beside it share the larger `maximum_resident_work_bytes`.
    fn ensure_pending_residency(
        &self,
        pending: usize,
        queued: usize,
        execution: usize,
        drainable: bool,
    ) -> BindingResult<()> {
        let overflow =
            || BindingError::internal("native shared resident-byte accounting overflowed");
        let total = pending
            .checked_add(self.shared_context_bytes())
            .and_then(|bytes| bytes.checked_add(queued))
            .and_then(|bytes| bytes.checked_add(self.rich_presented_bytes))
            .and_then(|bytes| bytes.checked_add(self.rich_discarded_bytes))
            .and_then(|bytes| bytes.checked_add(execution))
            .ok_or_else(overflow)?;
        if total > self.maximum_resident_work_bytes {
            let refusal = if drainable { QUEUE_FULL_REFUSAL } else { RESIDENT_LIMIT_REFUSAL };
            return Err(BindingError::invalid_state(format!(
                "{refusal} ({total} > {})",
                self.maximum_resident_work_bytes
            )));
        }
        Ok(())
    }

    /// A lone item above the bound is admitted into an empty queue, since no drain could make
    /// room for it; the resident limit still caps it.
    fn ensure_queue_residency(
        &self,
        pending: usize,
        queued: usize,
        beside: usize,
    ) -> BindingResult<()> {
        let queue = pending
            .checked_add(self.shared_context_bytes())
            .and_then(|bytes| bytes.checked_add(queued))
            .ok_or_else(|| {
                BindingError::internal("native shared resident-byte accounting overflowed")
            })?
            .saturating_sub(beside);
        let admitted = self.pending_work_bytes.saturating_add(self.rich_queued_bytes);
        if queue > self.maximum_pending_work_bytes && admitted > 0 {
            return Err(BindingError::invalid_state(format!(
                "{QUEUE_FULL_REFUSAL} ({queue} > {})",
                self.maximum_pending_work_bytes
            )));
        }
        Ok(())
    }

    pub(crate) fn reserve_rich_execution(&mut self, bytes: usize) -> BindingResult<()> {
        #[cfg(test)]
        {
            let call = self.rich_reserve_calls;
            self.rich_reserve_calls += 1;
            if self.refuse_rich_reserve_call == Some(call) {
                return Err(BindingError::invalid_state(format!(
                    "{RESIDENT_LIMIT_REFUSAL} (injected at reservation {call})"
                )));
            }
        }
        let execution = self.rich_execution_bytes.checked_add(bytes).ok_or_else(|| {
            BindingError::internal("native rich execution-byte accounting overflowed")
        })?;
        self.ensure_pending_residency(
            self.pending_work_bytes,
            self.rich_queued_bytes,
            execution,
            false,
        )?;
        self.rich_execution_bytes = execution;
        Ok(())
    }

    pub(crate) fn release_rich_execution(&mut self, bytes: usize) -> BindingResult<()> {
        self.rich_execution_bytes =
            self.rich_execution_bytes.checked_sub(bytes).ok_or_else(|| {
                BindingError::internal("native rich execution-byte accounting underflowed")
            })?;
        Ok(())
    }

    pub(crate) fn release_rich_queued(&mut self, bytes: usize) -> BindingResult<()> {
        self.rich_queued_bytes = self.rich_queued_bytes.checked_sub(bytes).ok_or_else(|| {
            BindingError::internal("native rich queued-byte accounting underflowed")
        })?;
        Ok(())
    }

    /// Whether a suspend is queued. Its caller is the host thread, blocked until it has run.
    pub(crate) fn suspend_queued(&self) -> bool {
        self.work.iter().any(|queued| {
            matches!(
                queued,
                PendingWork::TerminalControl { command: NativeTerminalControl::Suspend { .. }, .. }
            )
        })
    }

    pub(crate) fn release_pending_work(&mut self, resident_bytes: usize) -> BindingResult<()> {
        self.pending_work_bytes =
            self.pending_work_bytes.checked_sub(resident_bytes).ok_or_else(|| {
                BindingError::internal("native pending work resident-byte accounting underflowed")
            })?;
        Ok(())
    }

    /// The transaction, shared context and per-input context charge that new input binds to.
    pub(crate) fn applied_input_context(&self) -> BindingResult<(u64, Arc<CommitContext>, usize)> {
        if let Some(applied) = self.last_applied_commit.as_ref() {
            return Ok((
                applied.transaction,
                Arc::clone(&applied.context),
                applied.context_allocated_bytes,
            ));
        }
        let context = CommitContext::default();
        let bytes = commit_context_allocated_bytes(&context)?;
        Ok((0, Arc::new(context), bytes))
    }

    /// Keeps `next` as the witness and gives back the one it replaces. That holds lists as long as
    /// the page: the caller frees them once it has released the session.
    pub(crate) fn replace_last_applied_commit(
        &mut self,
        next: AppliedCommit,
    ) -> BindingResult<Option<AppliedCommit>> {
        let previous_observable_bytes =
            self.last_applied_commit.as_ref().map_or(0, |previous| previous.observable_text_bytes);
        let retained_without_previous = self
            .retained_observable_text_bytes
            .checked_sub(previous_observable_bytes)
            .ok_or_else(|| {
                BindingError::internal(
                    "native authority snapshot resident-byte accounting underflowed",
                )
            })?;
        if retained_without_previous != 0 {
            return Err(BindingError::internal(
                "native authority snapshot resident-byte accounting was inconsistent",
            ));
        }
        if next.observable_text_bytes > MAX_AUTHORITY_SNAPSHOT_TEXT_BYTES {
            return Err(BindingError::invalid_state(format!(
                "native authority snapshot text exceeds resident byte limit ({} > {})",
                next.observable_text_bytes, MAX_AUTHORITY_SNAPSHOT_TEXT_BYTES
            )));
        }
        let previous_bytes = self.last_applied_commit.as_ref().and_then(|previous| {
            let retained_by_completion = self.completed.iter().any(|completion| {
                completion.applied().is_some_and(|applied| Arc::ptr_eq(&previous.applied, applied))
            });
            (!retained_by_completion).then_some(previous.applied_resident_bytes)
        });
        if let Some(previous_bytes) = previous_bytes {
            self.release_completed_event(previous_bytes)?;
        }
        self.retained_observable_text_bytes = next.observable_text_bytes;
        self.last_applied_commit_epoch = self.last_applied_commit_epoch.wrapping_add(1);
        Ok(self.last_applied_commit.replace(next))
    }

    /// Refuses `additional` inputs that the queue has no place for. While a write waits for a
    /// stopped terminal nothing leaves the queue, so input then has places of its own: it may be
    /// what ends the app.
    pub(crate) fn ensure_input_room(&self, additional: usize) -> BindingResult<()> {
        let queued =
            if self.output_stopped { self.pending_input_len() } else { self.pending_work_len() };
        if queued.saturating_add(additional) > self.event_limit {
            return Err(BindingError::invalid_state(QUEUE_FULL_REFUSAL));
        }
        Ok(())
    }

    pub(crate) fn has_pending_work(&self) -> bool {
        self.pending_work_len() > 0
    }

    pub(crate) fn pending_work_len(&self) -> usize {
        self.work
            .len()
            .saturating_add(self.in_flight)
            .saturating_add(self.completed.len())
            .saturating_add(self.completed_input.len())
    }

    pub(crate) fn pending_commit_len(&self) -> usize {
        self.work
            .iter()
            .filter(|work| matches!(work, PendingWork::Commit(_)))
            .count()
            .saturating_add(self.in_flight_commits)
            .saturating_add(self.completed.len())
    }

    pub(crate) fn completion_receipt_resident_bytes(&self) -> BindingResult<usize> {
        let entry = BTREE_NODE_ALLOCATION_FLOOR
            .checked_add(size_of::<(u64, WorkerCompletionReceiptState)>())
            .ok_or_else(|| BindingError::internal("native completion receipt size overflowed"))?;
        self.worker_completion_receipts.len().checked_mul(entry).ok_or_else(|| {
            BindingError::internal("native completion receipt resident-byte accounting overflowed")
        })
    }

    pub(crate) fn retained_diagnostic_bytes(&self) -> usize {
        self.completion_receipt_resident_bytes()
            .unwrap_or(usize::MAX)
            .saturating_add(self.inspection.resident_bytes())
            .saturating_add(self.frame_inspection.resident_bytes())
    }

    /// Evicts the oldest transactions past the bound.
    pub(crate) fn record_completion_receipt(
        &mut self,
        transaction: u64,
        receipt: WorkerCompletionReceiptState,
    ) {
        self.worker_completion_receipts.insert(transaction, receipt);
        while self.worker_completion_receipts.len() > MAX_COMPLETION_RECEIPTS {
            self.worker_completion_receipts.pop_first();
        }
    }

    pub(crate) fn completed_event_visible(&self, completion: &CompletedCommit) -> bool {
        match completion {
            CompletedCommit::Error(_) => true,
            CompletedCommit::Event { event, .. } => {
                if !self.worker_completion_probe_enabled {
                    return true;
                }
                event.transaction.parse::<u64>().is_ok_and(|transaction| {
                    self.worker_completion_receipts
                        .get(&transaction)
                        .is_some_and(|state| state.ready_signaled)
                })
            }
        }
    }

    pub(crate) fn completed_event_visible_len(&self) -> usize {
        self.completed
            .iter()
            .take_while(|completion| Self::completed_event_visible(self, completion))
            .count()
    }

    pub(crate) fn pending_input_len(&self) -> usize {
        self.work
            .iter()
            .filter(|work| matches!(work, PendingWork::Input(_) | PendingWork::Resize { .. }))
            .count()
            .saturating_add(self.in_flight_input)
            .saturating_add(self.completed_input.len())
    }

    pub(crate) fn pending_output_bytes(&self) -> usize {
        self.output.iter().fold(0usize, |total, record| {
            total.saturating_add(record.bytes.len().saturating_sub(record.offset))
        })
    }

    pub(crate) fn assembler(&self) -> BindingResult<&TerminalEventAssembler> {
        self.assembler
            .as_ref()
            .ok_or_else(|| BindingError::internal("native event assembler is unavailable"))
    }

    pub(crate) fn has_ready_work(&self) -> bool {
        !self.completed.is_empty() || !self.completed_input.is_empty()
    }

    pub(crate) fn ensure_worker_available(&self) -> BindingResult<()> {
        self.worker_failure.clone().map_or(Ok(()), Err)
    }

    pub(crate) fn ensure_output_synchronized(&self) -> BindingResult<()> {
        if self.output_desynchronized { Err(output_recovery_error()) } else { Ok(()) }
    }

    pub(crate) fn ensure_input_drain_available(&self) -> BindingResult<()> {
        if self.output_desynchronized
            && (self.worker_failure.is_none()
                || self
                    .completed_input
                    .iter()
                    .any(|result| matches!(result, CompletedInput::Event(_))))
        {
            return Err(output_recovery_error());
        }
        Ok(())
    }
}

#[cfg(test)]
mod pending_work_accounting_tests;
