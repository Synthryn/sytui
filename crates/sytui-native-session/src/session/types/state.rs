use super::super::*;
use super::*;
use crate::messages::{QUEUE_FULL_REFUSAL, RESIDENT_LIMIT_REFUSAL};
use sytui_engine::BTREE_NODE_ALLOCATION_FLOOR;

#[expect(
    clippy::struct_excessive_bools,
    reason = "Session admission and lifecycle gates are independent state bits."
)]
pub(crate) struct SessionState {
    pub(crate) disposed: bool,
    pub(crate) deferred_presentation: bool,
    pub(crate) prepared_presentation: Option<PreparedPresentation>,
    pub(crate) worker_failure: Option<BindingError>,
    pub(crate) output_desynchronized: bool,
    pub(crate) full_frame_pending: bool,
    pub(crate) recovery_transaction: Option<u64>,
    pub(crate) work: VecDeque<PendingWork>,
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
    pub(crate) output: VecDeque<OutputRecord>,
    pub(crate) maximum_output: usize,
    /// Resident bound for completed events and the optional records beside them.
    pub(crate) maximum_completed_event_bytes: usize,
    pub(crate) maximum_output_records: usize,
    #[cfg(test)]
    pub(crate) output_capacity_waiting: bool,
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
            deferred_presentation: false,
            prepared_presentation: None,
            worker_failure: None,
            output_desynchronized: false,
            full_frame_pending: false,
            recovery_transaction: None,
            work: VecDeque::new(),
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
            next_input_timestamp: 1,
            input_deadline_generation: 0,
            next_input_admission: 1,
            last_frame_revision: None,
            last_frame_warnings: Vec::new(),
            last_applied_commit: None,
            last_applied_commit_epoch: 0,
            inspection: crate::session::inspection::InspectionState::default(),
            frame_inspection: crate::session::frame_inspection::FrameInspectionState::default(),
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
            output: VecDeque::new(),
            maximum_output: DEFAULT_OUTPUT_BYTES,
            maximum_completed_event_bytes: DEFAULT_COMPLETED_EVENT_BYTES,
            maximum_output_records: MAX_PENDING_OUTPUT_RECORDS,
            #[cfg(test)]
            output_capacity_waiting: false,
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
        {
            if let Ok(transaction) = event.transaction.parse::<u64>() {
                self.worker_completion_receipts.remove(&transaction);
            }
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
        // Optional diagnostic records yield to mandatory publication. The
        // bounded completion receipts count toward the same budget but are
        // never evicted: event visibility depends on them.
        if next
            .checked_add(self.completion_receipt_resident_bytes()?)
            .and_then(|total| total.checked_add(self.inspection.resident_bytes()))
            .and_then(|total| total.checked_add(self.frame_inspection.resident_bytes()))
            .is_none_or(|total| total > self.maximum_completed_event_bytes)
        {
            self.inspection.yield_to_mandatory();
            self.frame_inspection.yield_to_mandatory();
        }
        self.completed_event_bytes = next;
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
        self.checked_pending_work_with_rich(additional, 0).map(|(pending, _)| pending)
    }

    /// Control-plane admission (terminate, interrupt, hangup, quit): exempt from the queue
    /// byte bound so shutdown is never refused behind an oversized queued commit. The
    /// event-count bound and the shared resident limit still apply.
    pub(crate) fn checked_control_work_total(&self, additional: usize) -> BindingResult<usize> {
        let pending = self.pending_work_bytes.checked_add(additional).ok_or_else(|| {
            BindingError::internal("native pending work resident-byte accounting overflowed")
        })?;
        self.ensure_pending_residency(
            pending,
            self.rich_queued_bytes,
            self.rich_execution_bytes,
            true,
        )?;
        Ok(pending)
    }

    pub(crate) fn checked_pending_work_with_rich(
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
        self.ensure_queue_residency(pending, queued)?;
        // Queued and executing work drains and releases its bytes, so only an otherwise
        // idle session reports the limit as permanent.
        let drainable = self
            .pending_work_bytes
            .saturating_add(self.rich_queued_bytes)
            .saturating_add(self.rich_execution_bytes)
            > 0;
        self.ensure_pending_residency(pending, queued, self.rich_execution_bytes, drainable)?;
        Ok((pending, queued))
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
            .checked_add(queued)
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

    /// The bound applies to admission only: a lone item larger than the bound is
    /// admitted once the queue is empty (it cannot wait for room that never
    /// comes), and the shared resident limit still caps it. Callers retry a
    /// refusal once the worker has drained.
    fn ensure_queue_residency(&self, pending: usize, queued: usize) -> BindingResult<()> {
        let queue = pending.checked_add(queued).ok_or_else(|| {
            BindingError::internal("native shared resident-byte accounting overflowed")
        })?;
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

    pub(crate) fn release_pending_work(&mut self, resident_bytes: usize) -> BindingResult<()> {
        self.pending_work_bytes =
            self.pending_work_bytes.checked_sub(resident_bytes).ok_or_else(|| {
                BindingError::internal("native pending work resident-byte accounting underflowed")
            })?;
        Ok(())
    }

    pub(crate) fn replace_pending_work_resident(
        &mut self,
        previous_bytes: usize,
        next_bytes: usize,
    ) -> BindingResult<()> {
        let without_previous =
            self.pending_work_bytes.checked_sub(previous_bytes).ok_or_else(|| {
                BindingError::internal("native pending work resident-byte accounting underflowed")
            })?;
        let next = without_previous.checked_add(next_bytes).ok_or_else(|| {
            BindingError::internal("native pending work resident-byte accounting overflowed")
        })?;
        // Already admitted work is re-witnessed against a newer commit context;
        // only the shared resident limit applies, never the admission bound.
        self.ensure_pending_residency(
            next,
            self.rich_queued_bytes,
            self.rich_execution_bytes,
            false,
        )?;
        self.pending_work_bytes = next;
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

    pub(crate) fn replace_last_applied_commit(&mut self, next: AppliedCommit) -> BindingResult<()> {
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
        self.last_applied_commit = Some(next);
        self.last_applied_commit_epoch = self.last_applied_commit_epoch.wrapping_add(1);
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

    /// Resident bytes of the retained completion receipts: each entry's map node
    /// plus its key and fixed-size value. The receipts own no other heap, and a
    /// transaction occupies exactly one entry however often it is updated.
    pub(crate) fn completion_receipt_resident_bytes(&self) -> BindingResult<usize> {
        let entry = BTREE_NODE_ALLOCATION_FLOOR
            .checked_add(size_of::<(u64, WorkerCompletionReceiptState)>())
            .ok_or_else(|| BindingError::internal("native completion receipt size overflowed"))?;
        self.worker_completion_receipts.len().checked_mul(entry).ok_or_else(|| {
            BindingError::internal("native completion receipt resident-byte accounting overflowed")
        })
    }

    /// Resident bytes of every retained optional diagnostic, saturating.
    pub(crate) fn retained_diagnostic_bytes(&self) -> usize {
        self.completion_receipt_resident_bytes()
            .unwrap_or(usize::MAX)
            .saturating_add(self.inspection.resident_bytes())
            .saturating_add(self.frame_inspection.resident_bytes())
    }

    /// Retain one transaction's completion receipt, evicting the oldest
    /// transactions so the opt-in diagnostic never grows without bound.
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
                event.transaction.parse::<u64>().ok().is_some_and(|transaction| {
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
mod pending_work_accounting_tests {
    use super::super::super::worker::replace_pending_input_context;
    use super::{
        CommitContext, DEFAULT_PENDING_WORK_BYTES, InputEvent, PendingInput, QUEUE_FULL_REFUSAL,
        RESIDENT_LIMIT_REFUSAL, SessionState, TerminalInputEvent, pending_input_resident_bytes,
    };

    fn pending_input(context: CommitContext) -> PendingInput {
        let mut pending = PendingInput {
            protocol_event: None,
            record: TerminalInputEvent {
                session_generation: 1,
                route_generation: String::from("1"),
                event: InputEvent::Eof,
            },
            input_offset: None,
            sequence: 1,
            target: None,
            hit_test: None,
            admission_id: 1,
            transaction: 0,
            context: std::sync::Arc::new(context),
            resident_bytes: 0,
        };
        pending.resident_bytes = pending_input_resident_bytes(&pending).expect("resident bytes");
        pending
    }

    fn replace_with(
        state: &mut SessionState,
        pending: &mut PendingInput,
        context: &CommitContext,
    ) -> crate::BindingResult<()> {
        let bytes = super::super::accounting::commit_context_allocated_bytes(context)?;
        replace_pending_input_context(state, pending, &std::sync::Arc::new(context.clone()), bytes)
    }
    #[test]
    fn replacement_budget_rejects_before_context_installation() {
        let mut state = SessionState::with_event_limit(2);
        let mut pending = pending_input(CommitContext::default());
        let previous_bytes = pending.resident_bytes;
        let previous_context = pending.context.clone();
        state.pending_work_bytes = previous_bytes;
        let oversized = CommitContext {
            frame: Some("x".repeat(DEFAULT_PENDING_WORK_BYTES + 1)),
            ..CommitContext::default()
        };
        // Re-witnessing admitted work is bounded by the shared resident limit.
        state.maximum_resident_work_bytes = DEFAULT_PENDING_WORK_BYTES;

        let error = replace_with(&mut state, &mut pending, &oversized)
            .expect_err("replacement must fail before admission");

        assert!(error.message().contains(RESIDENT_LIMIT_REFUSAL));
        assert!(!error.message().contains(QUEUE_FULL_REFUSAL), "the resident limit never drains");
        assert_eq!(state.pending_work_bytes, previous_bytes);
        assert_eq!(pending.resident_bytes, previous_bytes);
        assert_eq!(pending.context.frame, previous_context.frame);

        // Under the default resident limit the same replacement is not refused
        // for exceeding the admission bound: the input was already admitted.
        state.maximum_resident_work_bytes = super::DEFAULT_RESIDENT_WORK_BYTES;
        replace_with(&mut state, &mut pending, &oversized)
            .expect("an admitted input follows a larger commit context");
        assert_eq!(pending.context.frame, oversized.frame);
        assert_eq!(state.pending_work_bytes, pending.resident_bytes);
        // The re-witnessed charge is the one the drain releases: the queue empties to zero.
        state.release_pending_work(pending.resident_bytes).expect("drain releases the charge");
        assert_eq!(state.pending_work_bytes, 0);

        // Re-witnessing against a smaller context shrinks the charge by the same amount.
        let mut shrinking = pending_input(oversized.clone());
        state.pending_work_bytes = shrinking.resident_bytes;
        replace_with(&mut state, &mut shrinking, &CommitContext::default())
            .expect("shrinking re-witness");
        state.release_pending_work(shrinking.resident_bytes).expect("drain releases the charge");
        assert_eq!(state.pending_work_bytes, 0);
    }
    #[test]
    fn rich_owners_share_the_resident_ceiling_and_the_queue_keeps_its_own_bound() {
        let mut state = SessionState::default();
        let quarter = 1024 * 1024;
        assert_eq!(state.maximum_resident_work_bytes, 16 * state.maximum_pending_work_bytes);
        state.maximum_resident_work_bytes = 4 * quarter;
        state.pending_work_bytes = quarter - 1;
        state.rich_queued_bytes = quarter;
        state.rich_presented_bytes = quarter;
        state.rich_discarded_bytes = quarter;
        state.reserve_rich_execution(1).expect("exact shared limit");
        assert!(state.reserve_rich_execution(1).is_err());
        assert_eq!(state.rich_execution_bytes, 1);
        assert!(state.checked_pending_work_total(1).is_err());
        assert!(state.checked_pending_work_with_rich(0, 1).is_err());
        assert!(state.replace_pending_work_resident(0, 1).is_err());
        assert_eq!(state.pending_work_bytes, quarter - 1);
        state.release_rich_execution(1).expect("dropped execution");
        assert_eq!(state.checked_pending_work_total(1).expect("reusable capacity"), quarter);

        // Presented engines above the queue bound do not refuse admission, but queued
        // work above it still does.
        let mut state = SessionState::default();
        state.rich_presented_bytes = 2 * state.maximum_pending_work_bytes;
        state.checked_pending_work_total(1).expect("presented state is not queue growth");
        state.pending_work_bytes = state.maximum_pending_work_bytes;
        assert!(state.checked_pending_work_total(1).is_err());

        // A lone item above the bound is admitted when nothing is queued, since
        // no drain could ever make room, but not beside other queued work.
        let mut state = SessionState::default();
        let oversized = state.maximum_pending_work_bytes + 1;
        state.checked_pending_work_total(oversized).expect("lone oversized item");
        state.pending_work_bytes = 1;
        assert!(state.checked_pending_work_total(oversized).is_err());
    }

    #[test]
    fn queue_full_and_resident_limit_refusals_are_distinguishable() {
        // Drainable: the queue holds work and the new item does not fit beside it.
        let mut state = SessionState::default();
        state.pending_work_bytes = state.maximum_pending_work_bytes;
        let queue_full = state.checked_pending_work_total(1).expect_err("queue is full");
        assert!(queue_full.message().contains(QUEUE_FULL_REFUSAL));
        assert!(!queue_full.message().contains(RESIDENT_LIMIT_REFUSAL));

        // Permanent: an empty queue, but the presented engines already fill the resident
        // limit, so no drain frees room. A lone item is admitted only inside that limit.
        let mut state = SessionState::default();
        state.rich_presented_bytes = state.maximum_resident_work_bytes;
        let resident = state.checked_pending_work_total(1).expect_err("resident limit");
        assert!(resident.message().contains(RESIDENT_LIMIT_REFUSAL));
        assert!(!resident.message().contains(QUEUE_FULL_REFUSAL));
        let reserve = state.reserve_rich_execution(1).expect_err("resident limit");
        assert!(reserve.message().contains(RESIDENT_LIMIT_REFUSAL));

        // Drainable: executing or queued rich bytes release room, so the same overflow is
        // reported as queue-full, never as the permanent limit.
        let mut state = SessionState::default();
        state.rich_presented_bytes = state.maximum_resident_work_bytes;
        state.rich_execution_bytes = 1;
        let executing = state.checked_pending_work_total(1).expect_err("executing rich bytes");
        assert!(executing.message().contains(QUEUE_FULL_REFUSAL));
        assert!(!executing.message().contains(RESIDENT_LIMIT_REFUSAL));
        let mut state = SessionState::default();
        state.rich_presented_bytes = state.maximum_resident_work_bytes;
        state.rich_queued_bytes = 1;
        let queued = state.checked_pending_work_with_rich(1, 0).expect_err("queued rich bytes");
        assert!(queued.message().contains(QUEUE_FULL_REFUSAL));
        assert!(!queued.message().contains(RESIDENT_LIMIT_REFUSAL));
    }
}
