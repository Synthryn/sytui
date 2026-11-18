//! Commit admission on the session: framing a batch into chunks and keeping host frames readable.

use super::types::{
    CommitContext, CompletedCommit, DEFAULT_RESIDENT_WORK_BYTES, NativePresentationCompletion,
    PendingCommit, PendingWork, SessionState, ViewportSnapshot,
    native_interaction_geometry_resident_bytes, output_recovery_error, parse_binding_id,
    pending_commit_resident_bytes_for,
};
use super::{
    Arc, BindingError, BindingResult, CommitAck, CompactNativeAppliedCommit, MutationBatch,
    NativeCommitContext, NativeEvent, NativeFrameSnapshot, NativeSession, Ordering,
};
#[cfg(feature = "napi")]
use super::{CustomSurfaceRenderInput, CustomSurfaceRenderOutput, render_custom_surface};

/// Frames the host drain keeps readable after delivering their headers.
const MAX_HOST_FRAMES: usize = 8;

/// A frame the host drain delivered, with the resident bytes it was published at.
pub(crate) struct HostFrame {
    pub(crate) applied: Arc<CompactNativeAppliedCommit>,
    pub(crate) resident_bytes: usize,
    /// The part of `resident_bytes` that is the geometry, which other frames may share.
    geometry_bytes: usize,
}

impl SessionState {
    /// Whether the completed-event bytes already hold `applied`: it is the retained witness,
    /// or the prepared commit that becomes it.
    fn witness_charges(&self, applied: &Arc<CompactNativeAppliedCommit>) -> bool {
        self.last_applied_commit
            .as_ref()
            .is_some_and(|witness| Arc::ptr_eq(&witness.applied, applied))
            || self.prepared_presentation.as_ref().is_some_and(|prepared| {
                applied.transaction.parse::<u64>().ok() == Some(prepared.transaction)
            })
    }

    /// Whether the geometry of the host frame at `index` is already charged: the witness or
    /// another witness-charged frame holds it, or an older host frame does.
    fn geometry_charged_elsewhere(&self, index: usize, frame: &HostFrame) -> bool {
        let geometry = &frame.applied.geometry;
        self.last_applied_commit
            .as_ref()
            .is_some_and(|witness| Arc::ptr_eq(&witness.applied.geometry, geometry))
            || self.host_frames.iter().enumerate().any(|(other_index, other)| {
                other_index != index
                    && Arc::ptr_eq(&other.applied.geometry, geometry)
                    && (other_index < index || self.witness_charges(&other.applied))
            })
    }

    /// Resident bytes of the retained host frames beyond what the completed-event bytes hold.
    /// A geometry shared between frames is one allocation and is charged once.
    pub(crate) fn host_frame_resident_bytes(&self) -> usize {
        self.host_frames
            .iter()
            .enumerate()
            .filter(|(_, frame)| !self.witness_charges(&frame.applied))
            .fold(0, |total, (index, frame)| {
                let shared = if self.geometry_charged_elsewhere(index, frame) {
                    frame.geometry_bytes
                } else {
                    0
                };
                total.saturating_add(frame.resident_bytes.saturating_sub(shared))
            })
    }

    fn retain_host_frame(
        &mut self,
        applied: Arc<CompactNativeAppliedCommit>,
        resident_bytes: usize,
    ) {
        if self.host_frames.len() == MAX_HOST_FRAMES {
            self.host_frames.pop_front();
        }
        // A geometry that cannot be measured is never deducted, so it stays charged per frame.
        let geometry_bytes = self
            .host_frames
            .iter()
            .find(|frame| Arc::ptr_eq(&frame.applied.geometry, &applied.geometry))
            .map_or_else(
                || native_interaction_geometry_resident_bytes(&applied.geometry).unwrap_or(0),
                |frame| frame.geometry_bytes,
            );
        self.host_frames.push_back(HostFrame { applied, resident_bytes, geometry_bytes });
        self.share_witness_with_host_frame();
        self.yield_optional_residents_over_limit();
    }

    /// Points the host frame of the witness commit at the witness snapshot. Replacing rounded
    /// masks copies the snapshot; the host frame kept beside the copy is the same frame, and
    /// held separately it would be charged a second time.
    pub(crate) fn share_witness_with_host_frame(&mut self) {
        let Some(witness) = self.last_applied_commit.as_ref() else { return };
        let Some(frame) = self.host_frames.iter_mut().find(|frame| {
            !Arc::ptr_eq(&frame.applied, &witness.applied)
                && frame.applied.transaction == witness.applied.transaction
                && frame.applied.frame_hash() == witness.applied.frame_hash()
        }) else {
            return;
        };
        frame.geometry_bytes =
            native_interaction_geometry_resident_bytes(&witness.applied.geometry).unwrap_or(0);
        frame.resident_bytes = witness.applied_resident_bytes;
        frame.applied = Arc::clone(&witness.applied);
    }

    /// Makes events, completion receipts, inspection records and host frames fit the
    /// completed-event limit together. The inspection records are optional and yield first;
    /// then the oldest host frames go. The receipts never yield: event visibility depends on
    /// them. The newest frame stays: the host reads it right after the drain that delivered it,
    /// and the limit already admitted it as an event.
    pub(crate) fn yield_optional_residents_over_limit(&mut self) {
        let over_limit = |state: &Self| {
            state
                .completed_event_bytes
                .saturating_add(state.retained_diagnostic_bytes())
                .saturating_add(state.host_frame_resident_bytes())
                > state.maximum_completed_event_bytes
        };
        if over_limit(self) {
            self.inspection.yield_to_mandatory();
            self.frame_inspection.yield_to_mandatory();
        }
        while self.host_frames.len() > 1 && over_limit(self) {
            self.host_frames.pop_front();
        }
    }
}

impl NativeSession {
    /// Require a decision after layout and before physical terminal output.
    ///
    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn defer_presentation_handle(&self) -> BindingResult<()> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        // Only a commit reads this choice. Input, a resize or a terminal reply that reached the
        // session first leaves it open; refusing on those failed startup whenever the terminal
        // answered before the host had chosen.
        if state.disposed || state.pending_commit_len() > 0 || state.last_applied_commit.is_some() {
            return Err(BindingError::invalid_state(
                "native deferred presentation must be selected before the first commit",
            ));
        }
        state.deferred_presentation = true;
        Ok(())
    }

    /// Decide whether one exact prepared transaction may write terminal bytes.
    ///
    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn present_commit_handle(
        &self,
        transaction: &str,
        discard: bool,
    ) -> BindingResult<NativePresentationCompletion> {
        let transaction = parse_binding_id(transaction, "presentation transaction", false)?;
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        if state.completed.iter().any(|event| {
            event
                .applied()
                .is_some_and(|applied| applied.transaction.parse::<u64>().ok() == Some(transaction))
        }) {
            return Err(BindingError::invalid_state("drain prepared layout before presentation"));
        }
        let prepared = state.prepared_presentation.as_mut().ok_or_else(|| {
            BindingError::invalid_state("native commit has no prepared presentation")
        })?;
        if prepared.transaction != transaction || prepared.decision.is_some() {
            return Err(BindingError::invalid_state("native presentation transaction is stale"));
        }
        let (sender, receiver) = std::sync::mpsc::channel();
        prepared.decision = Some((discard, sender));
        drop(state);
        self.worker.notify();
        Ok(NativePresentationCompletion { receiver })
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn commit_handle(&self, bytes: &[u8]) -> BindingResult<CommitAck> {
        let viewport = {
            let state = self
                .state
                .lock()
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
            if state.disposed {
                return Err(BindingError::invalid_state("native session is already disposed"));
            }
            state.ensure_worker_available()?;
            ViewportSnapshot { columns: state.frame_columns, rows: state.frame_rows }
        };
        self.commit_with_context_handle(
            bytes,
            NativeCommitContext {
                session_generation: String::from("1"),
                scene_revision: String::from("0"),
                root_epoch: String::from("0"),
                columns: u32::from(viewport.columns),
                rows: u32::from(viewport.rows),
                frame: None,
                style_states: None,
                target_bindings: None,
                overlays: None,
                color_depth: None,
                no_color: None,
                profile: None,
                unicode_profile: None,
                capability_snapshot: None,
                reduced_motion: None,
                modes: None,
                full_frame: None,
                recovery_of_transaction: None,
                reveal_focus: None,
                scroll: None,
                dark: None,
                hover_capable: None,
                selection: None,
                delta: None,
            },
        )
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn commit_with_context_handle(
        &self,
        bytes: &[u8],
        context: NativeCommitContext,
    ) -> BindingResult<CommitAck> {
        let chunks = commit_chunks(bytes)?;
        let scans = chunks
            .iter()
            .map(|chunk| {
                MutationBatch::scan_with_limits(chunk, sytui_protocol::Limits::default()).map_err(
                    |error| BindingError::invalid_input(format!("invalid mutation batch: {error}")),
                )
            })
            .collect::<BindingResult<Vec<_>>>()?;
        let transaction = scans
            .first()
            .ok_or_else(|| BindingError::invalid_input("commit has no batches"))?
            .transaction()
            .get();
        if scans.iter().any(|scan| scan.transaction().get() != transaction) {
            return Err(BindingError::invalid_input("commit batch transactions differ"));
        }
        let mut base = self
            .context_base
            .lock()
            .map_err(|_| BindingError::internal("native session context base lock is poisoned"))?;
        let (context, next_base) = CommitContext::from_context(context, &base)?;
        let mut rich_resident_bytes = 0_usize;
        let mut legacy_bytes = 0_usize;
        for scan in &scans {
            rich_resident_bytes = rich_resident_bytes
                .checked_add(scan.rich_queue_bytes())
                .ok_or_else(|| BindingError::invalid_input("commit rich bytes overflow"))?;
            legacy_bytes = legacy_bytes
                .checked_add(scan.legacy_queue_bytes())
                .ok_or_else(|| BindingError::invalid_input("commit bytes overflow"))?;
        }
        let resident_bytes = pending_commit_resident_bytes_for(legacy_bytes, &context)?;
        self.commit_admitted_with_context_handle(
            transaction,
            resident_bytes,
            rich_resident_bytes,
            context,
            || {
                // Join bounded wire batches into one candidate transaction; layout and presentation run once.
                let batches = scans
                    .into_iter()
                    .map(|scan| {
                        scan.decode().map_err(|error| {
                            BindingError::invalid_input(format!("invalid mutation batch: {error}"))
                        })
                    })
                    .collect::<BindingResult<Vec<_>>>()?;
                MutationBatch::join(batches)
                    .map_err(|error| BindingError::invalid_input(error.to_string()))
            },
        )
        .inspect(|_| *base = next_base)
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn commit_admitted_with_context_handle(
        &self,
        transaction: u64,
        resident_bytes: usize,
        rich_resident_bytes: usize,
        context: CommitContext,
        decode: impl FnOnce() -> BindingResult<MutationBatch>,
    ) -> BindingResult<CommitAck> {
        let _dispatch = self
            .wake_dispatch
            .lock()
            .map_err(|_| BindingError::internal("native session wake dispatch lock is poisoned"))?;
        let (queued, should_wake) = {
            let mut state = self
                .state
                .lock()
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
            if state.disposed {
                return Err(BindingError::invalid_state("native session is already disposed"));
            }
            state.ensure_worker_available()?;
            let recovery_transaction = state.recovery_transaction;
            let recovery = if state.output_desynchronized {
                if !context.full_frame
                    || context.recovery_of_transaction != recovery_transaction
                    || recovery_transaction.is_none()
                {
                    return Err(output_recovery_error());
                }
                if context.recovery_of_transaction == Some(transaction) {
                    return Err(BindingError::invalid_input(
                        "native recovery commit must use a new transaction",
                    ));
                }
                true
            } else {
                if context.recovery_of_transaction.is_some() {
                    return Err(BindingError::invalid_state(
                        "native recovery commit has no desynchronized output to recover",
                    ));
                }
                false
            };
            if recovery && state.full_frame_pending {
                return Err(output_recovery_error());
            }
            // Keep one bounded slot available for the recovery witness. Work
            // admitted before the failure may already fill the ordinary
            // queue, but recovery must still be able to cross the barrier.
            let queue_limit =
                if recovery { state.event_limit.saturating_add(1) } else { state.event_limit };
            if state.pending_work_len() >= queue_limit {
                return Err(BindingError::invalid_state("native session event queue is full"));
            }
            let (next_pending_work_bytes, next_rich_queued_bytes) =
                state.checked_pending_work_with_rich(resident_bytes, rich_resident_bytes, 0)?;
            // The state lock excludes competing admissions until ownership is enqueued.
            let batch = decode()?;
            let was_empty = !state.has_pending_work();
            let viewport = context.viewport();
            if recovery {
                state.full_frame_pending = true;
            }
            state.work.push_back(PendingWork::Commit(PendingCommit {
                batch,
                context,
                viewport,
                transaction,
                recovery_for: recovery_transaction.filter(|_| recovery),
                resident_bytes,
                rich_resident_bytes,
            }));
            state.pending_work_bytes = next_pending_work_bytes;
            state.rich_queued_bytes = next_rich_queued_bytes;
            // A recovery commit is the only work that can run while output is
            // desynchronized. It must publish a fresh wake edge even though
            // the failed completion or queued work keeps the session non-empty.
            (state.pending_commit_len(), was_empty || recovery)
        };
        self.worker.notify();
        if should_wake {
            self.wake_count.fetch_add(1, Ordering::AcqRel);
            self.dispatch_wake_locked()?;
        }

        Ok(CommitAck {
            accepted: true,
            transaction: transaction.to_string(),
            queued: u32::try_from(queued).unwrap_or(u32::MAX),
            woke: should_wake,
        })
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[cfg(feature = "napi")]
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn render_custom_surface_handle(
        &self,
        input: CustomSurfaceRenderInput,
    ) -> BindingResult<CustomSurfaceRenderOutput> {
        {
            let state = self
                .state
                .lock()
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
            if state.disposed {
                return Err(BindingError::invalid_state("native session is already disposed"));
            }
            state.ensure_worker_available()?;
        };
        render_custom_surface(input)
            .map_err(|error| BindingError::cell_surface(error.kind(), error.message()))
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    pub fn drain_events_handle(&self, maximum: u32) -> BindingResult<Vec<NativeEvent>> {
        self.drain_events_with(maximum, false)
    }

    /// Drains like [`Self::drain_events_handle`], but each applied witness carries
    /// only the geometry that changed since the previous drained witness. The
    /// host must apply every drained event in order, or call
    /// [`Self::reset_host_geometry_handle`] after dropping one.
    ///
    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    pub fn drain_events_delta_handle(&self, maximum: u32) -> BindingResult<Vec<NativeEvent>> {
        self.drain_events_with(maximum, true)
    }

    /// Forgets the geometry delivered to the host so the next delta drain is a full snapshot.
    ///
    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn reset_host_geometry_handle(&self) -> BindingResult<()> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        state.host_geometry = None;
        Ok(())
    }

    /// The full frame whose header a delta drain delivered, if it is still retained.
    ///
    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn frame_snapshot_handle(
        &self,
        frame_hash: &str,
    ) -> BindingResult<Option<NativeFrameSnapshot>> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        state
            .host_frames
            .iter()
            .rev()
            .find(|frame| frame.applied.frame_hash() == frame_hash)
            .map(|frame| frame.applied.frame_snapshot())
            .transpose()
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn drain_events_with(&self, maximum: u32, delta: bool) -> BindingResult<Vec<NativeEvent>> {
        let maximum = usize::try_from(maximum)
            .map_err(|_| BindingError::invalid_input("event drain count is out of range"))?;
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        state.last_failed_commit_transaction = None;
        state.last_failed_commit_requires_recovery = false;
        let count = maximum.min(state.completed_event_visible_len());
        if count == 0 {
            return Ok(Vec::new());
        }
        if let Some(CompletedCommit::Error(failure)) = state.completed.front() {
            let failure = failure.clone();
            state.take_completed_front()?;
            state.last_failed_commit_transaction = failure.transaction;
            state.last_failed_commit_requires_recovery = failure.recovery_required;
            drop(state);
            self.worker.notify();
            return Err(failure.error);
        }
        let mut baseline = state.host_geometry.take();
        let mut events = Vec::with_capacity(count);
        while events.len() < count {
            let Some(CompletedCommit::Event { event, .. }) = state.completed.front() else {
                break;
            };
            // Converted while still queued: a failed conversion must not lose the event.
            let applied = if delta {
                event.applied_native_delta(&mut baseline)
            } else {
                event.applied_native()
            };
            let applied = match applied {
                Ok(applied) => applied,
                // The events already taken are delivered; the next drain reports this failure.
                Err(_) if !events.is_empty() => break,
                // The build fails the same way on every attempt, so the event leaves the
                // queue and is reported once as a failed commit.
                Err(error) => {
                    let transaction = event.transaction.parse::<u64>().ok();
                    state.host_geometry = baseline;
                    state.take_completed_front()?;
                    state.last_failed_commit_transaction = transaction;
                    drop(state);
                    self.worker.notify();
                    return Err(error);
                }
            };
            let Some(CompletedCommit::Event { event, applied_resident_bytes, .. }) =
                state.take_completed_front()?
            else {
                state.host_geometry = baseline;
                return Err(BindingError::internal("native commit completion queue changed"));
            };
            if let (true, Some(frame)) = (delta, event.applied.as_ref()) {
                state.retain_host_frame(Arc::clone(frame), applied_resident_bytes);
            }
            events.push(event.into_native_with(applied));
        }
        state.host_geometry = baseline;
        drop(state);
        self.worker.notify();
        Ok(events)
    }

    /// Clones the next bounded commit-event drain without consuming it.
    ///
    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn preview_events_handle(&self, maximum: u32) -> BindingResult<Vec<NativeEvent>> {
        let maximum = usize::try_from(maximum)
            .map_err(|_| BindingError::invalid_input("event preview count is out of range"))?;
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        if let Some(CompletedCommit::Error(failure)) = state.completed.front() {
            return Err(failure.error.clone());
        }
        let mut events = Vec::with_capacity(maximum.min(state.completed_event_visible_len()));
        for completed in state.completed.iter().take(maximum) {
            if !SessionState::completed_event_visible(&state, completed) {
                break;
            }
            match completed {
                CompletedCommit::Event { event, .. } => events.push(event.to_native()?),
                CompletedCommit::Error(_) => break,
            }
        }
        Ok(events)
    }

    /// Returns the transaction associated with the most recently drained
    /// commit failure, if the failure came from an admitted mutation batch.
    /// The value is consumed so a later drain error cannot be mistaken for the
    /// same failed admission.
    ///
    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn failed_commit_transaction_handle(&self) -> BindingResult<Option<String>> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        let transaction = state.last_failed_commit_transaction.take();
        state.last_failed_commit_requires_recovery = false;
        Ok(transaction.map(|transaction| transaction.to_string()))
    }

    /// Returns whether the most recently drained commit failure needs a full
    /// frame before native output can resume. The witness is consumed by
    /// `failed_commit_transaction_handle` after the host reads this flag.
    ///
    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn failed_commit_requires_recovery_handle(&self) -> BindingResult<bool> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        Ok(state.last_failed_commit_requires_recovery)
    }

    /// Returns the transaction whose output requires a full-frame recovery,
    /// without consuming the failure witness. Hosts use this live barrier
    /// witness to queue work admitted between native failure and its wake.
    ///
    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn output_recovery_transaction_handle(&self) -> BindingResult<Option<String>> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        Ok(state.recovery_transaction.map(|transaction| transaction.to_string()))
    }
}

fn commit_chunks(bytes: &[u8]) -> BindingResult<Vec<&[u8]>> {
    const MAX_COMMIT_BYTES: usize = DEFAULT_RESIDENT_WORK_BYTES;
    if !bytes.starts_with(b"SYC1") {
        return Ok(vec![bytes]);
    }
    if bytes.len() > MAX_COMMIT_BYTES {
        return Err(BindingError::invalid_input(format!(
            "commit bytes {} exceed limit {MAX_COMMIT_BYTES}",
            bytes.len()
        )));
    }
    let mut chunks = Vec::new();
    let mut remaining = &bytes[4..];
    while !remaining.is_empty() {
        let prefix = remaining
            .get(..4)
            .ok_or_else(|| BindingError::invalid_input("commit batch length missing"))?;
        let length = u32::from_le_bytes([prefix[0], prefix[1], prefix[2], prefix[3]]) as usize;
        remaining = &remaining[4..];
        let chunk = remaining
            .get(..length)
            .ok_or_else(|| BindingError::invalid_input("commit batch incomplete"))?;
        // Empty chunks cannot be valid protocol batches.
        if length < 10 {
            return Err(BindingError::invalid_input("commit batch header incomplete"));
        }
        chunks.push(chunk);
        remaining = &remaining[length..];
    }
    Ok(chunks)
}

#[cfg(test)]
mod admission_tests {
    use super::*;
    use std::cell::Cell;
    use sytui_protocol::{CURRENT_PROTOCOL_REVISION, Limits, Mutation};

    #[test]
    fn byte_refusal_precedes_owned_decode_and_exact_limit_admits() {
        let session = NativeSession::with_event_limit(2);
        let bytes = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![Mutation::Commit {
                transaction: sytui_protocol::TransactionId::new(1).expect("transaction"),
            }],
        )
        .expect("batch")
        .encode()
        .expect("wire");
        let charge = size_of::<PendingCommit>() + size_of::<Mutation>() + 19;
        {
            // A lone oversized item is admitted, so refusal needs other queued work.
            let mut state = session.state.lock().expect("state");
            state.maximum_pending_work_bytes = charge - 1;
            state.pending_work_bytes = 1;
        };
        let decoded = Cell::new(false);
        let scan = MutationBatch::scan_with_limits(&bytes, Limits::default()).expect("scan");
        let error = session
            .commit_admitted_with_context_handle(1, charge, 0, CommitContext::default(), || {
                decoded.set(true);
                scan.decode().map_err(|error| BindingError::invalid_input(error.to_string()))
            })
            .expect_err("one byte over must refuse");
        assert_eq!(error.kind(), crate::BindingErrorKind::InvalidState);
        assert!(!decoded.get(), "denied storage must not be constructed");
        {
            let mut state = session.state.lock().expect("state");
            assert_eq!(state.pending_work_bytes, 1);
            assert!(!state.has_pending_work());
            state.pending_work_bytes = 0;
            state.maximum_pending_work_bytes = charge;
        };
        let scan = MutationBatch::scan_with_limits(&bytes, Limits::default()).expect("scan");
        let receipt = session
            .commit_admitted_with_context_handle(1, charge, 0, CommitContext::default(), || {
                decoded.set(true);
                scan.decode().map_err(|error| BindingError::invalid_input(error.to_string()))
            })
            .expect("exact limit admits");
        assert!(decoded.get());
        assert_eq!(receipt.transaction, "1");
        session.dispose_handle().expect("dispose");
    }
}
