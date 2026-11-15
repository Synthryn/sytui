use super::input::*;
use super::types::*;
use super::*;

impl NativeSession {
    /// Return only positive media and compositing evidence for the current host route.
    ///
    /// Unbound, stale, headless, closed, or otherwise unproven state returns `None`.
    ///
    /// # Errors
    ///
    /// Returns a binding error when native session state cannot be read.
    pub fn native_vector_graphics_evidence_handle(
        &self,
    ) -> BindingResult<Option<NativeVectorGraphicsEvidence>> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        Ok(native_vector_graphics_evidence_snapshot(&state))
    }

    pub fn last_frame_revision_handle(&self) -> BindingResult<Option<u64>> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        Ok(state.last_frame_revision)
    }

    /// Return the non-fatal warnings of the most recently assembled frame.
    pub fn last_frame_warnings_handle(&self) -> BindingResult<Vec<NativeFrameWarning>> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        Ok(state.last_frame_warnings.clone())
    }

    pub fn last_applied_commit_handle(&self) -> BindingResult<Option<NativeAppliedCommit>> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        state.last_applied_commit.as_ref().map(|applied| applied.applied.to_native()).transpose()
    }

    /// Return the transaction of the retained applied commit without marshalling its frame.
    pub fn last_applied_commit_transaction_handle(&self) -> BindingResult<Option<String>> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        Ok(state.last_applied_commit.as_ref().map(|applied| applied.applied.transaction.clone()))
    }

    /// Return a counter that changes whenever the applied commit witness changes.
    pub fn last_applied_commit_epoch_handle(&self) -> BindingResult<u64> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        Ok(state.last_applied_commit_epoch)
    }

    pub fn terminal_observation_handle(&self) -> BindingResult<Option<NativeTerminalObservation>> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        Ok(state.terminal_observation.clone())
    }

    /// Resolves one cell through the Rust-owned retained hit-test index.
    pub fn hit_test_handle(
        &self,
        column: u32,
        row: u32,
        pointer_id: Option<&str>,
    ) -> BindingResult<Option<NativeHitTestReceipt>> {
        let pointer_id = pointer_id
            .map(|value| parse_binding_id(value, "hit-test pointer identifier", true))
            .transpose()?;
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        let Some(applied) = state.last_applied_commit.as_ref() else {
            return Ok(None);
        };
        let witness = NativeHitTestWitness {
            sequence: 0,
            admission_id: None,
            transaction: applied.transaction,
            session_generation: applied.context.session_generation,
            scene_revision: applied.context.scene_revision,
            root_epoch: applied.context.root_epoch,
            pointer_id: pointer_id.unwrap_or(0),
        };
        applied
            .hit_test
            .resolve_pointer_hit(pointer_id.unwrap_or(0), i64::from(column), i64::from(row))
            .map_err(|error| {
                BindingError::invalid_input(format!("native hit-test query failed: {error}"))
            })?
            .map(|result| {
                native_hit_test_receipt(&result, &applied.context.target_bindings, witness)
            })
            .transpose()
    }

    /// Replaces generation-bound rounded masks on the latest applied hit map.
    #[expect(
        clippy::too_many_lines,
        reason = "Mask replacement keeps witness, resident-byte, and hit-map updates atomic."
    )]
    pub fn set_hit_test_masks_handle(&self, masks: &[NativeHitTestMask]) -> BindingResult<bool> {
        if masks.len() > MAX_TARGET_BINDINGS {
            return Err(BindingError::invalid_input(
                "native rounded hit mask evidence exceeds the bounded node limit",
            ));
        }
        let total_bytes = masks.iter().try_fold(0usize, |total, mask| {
            total.checked_add(mask.mask.data.len()).ok_or_else(|| {
                BindingError::invalid_input("native rounded hit mask evidence size overflowed")
            })
        })?;
        if total_bytes > MAX_NATIVE_TEST_HIT_MASK_BYTES {
            return Err(BindingError::invalid_input(
                "native rounded hit mask evidence exceeds its byte limit",
            ));
        }
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        let completed_event_bytes = state.completed_event_bytes;
        let maximum_output = state.maximum_completed_event_bytes;
        let applied_shared_by_completion =
            state.last_applied_commit.as_ref().is_some_and(|applied| {
                state.completed.iter().any(|completion| {
                    completion
                        .applied()
                        .is_some_and(|candidate| Arc::ptr_eq(&applied.applied, candidate))
                })
            });
        let Some(applied) = state.last_applied_commit.as_mut() else {
            return Err(BindingError::invalid_state(
                "native rounded hit masks require an applied commit",
            ));
        };
        let geometry = &applied.applied.geometry;
        let mut parsed = Vec::with_capacity(masks.len());
        let mut updates = Vec::with_capacity(masks.len());
        for mask in masks {
            ensure_hit_witness(
                mask.transaction.as_str(),
                mask.session_generation.as_str(),
                mask.scene_revision.as_str(),
                mask.root_epoch.as_str(),
                mask.columns,
                mask.rows,
                mask.geometry_hash.as_str(),
                applied,
            )?;
            let index = geometry
                .hit_regions
                .iter()
                .position(|region| same_geometry_target(&region.target, &mask.region))
                .ok_or_else(|| {
                    BindingError::invalid_input("native rounded hit mask region is absent or stale")
                })?;
            let region = geometry.hit_regions.get(index).ok_or_else(|| {
                BindingError::internal("native rounded hit mask region index is stale")
            })?;
            if !same_geometry_target(&region.target, &mask.target) {
                return Err(BindingError::invalid_input(
                    "native rounded hit mask target is absent or stale",
                ));
            }
            let rounded = native_rounded_mask(&mask.mask, region.clip_rect.as_ref())?;
            parsed.push((index, rounded));
            updates.push((index, mask.mask.clone()));
        }
        let mut hit_test = applied.hit_test.clone();
        hit_test.replace_rounded_masks(&parsed).map_err(|error| {
            BindingError::invalid_input(format!(
                "native rounded hit mask replacement failed: {error}"
            ))
        })?;
        let mut next_geometry = NativeInteractionGeometry::clone(geometry);
        for (index, mask) in updates {
            let region = next_geometry.hit_regions.get_mut(index).ok_or_else(|| {
                BindingError::internal("native rounded hit mask region changed during update")
            })?;
            region.rounded_mask = Some(mask);
        }
        let previous_geometry_bytes = native_interaction_geometry_resident_bytes(geometry)?;
        let next_geometry_bytes = native_interaction_geometry_resident_bytes(&next_geometry)?;
        let next_applied_bytes = applied
            .applied_resident_bytes
            .checked_sub(previous_geometry_bytes)
            .and_then(|bytes| bytes.checked_add(next_geometry_bytes))
            .ok_or_else(|| {
                BindingError::internal("native applied resident-byte accounting overflowed")
            })?;
        // `Arc::make_mut` splits the retained snapshot from an undrained
        // completion. Keep the queued snapshot charged and add the new copy;
        // after the completion drains, `take_completed_front` leaves exactly
        // the new retained charge.
        let next_completed_bytes = if applied_shared_by_completion {
            completed_event_bytes.checked_add(next_applied_bytes).ok_or_else(|| {
                BindingError::internal("native completed event resident-byte accounting overflowed")
            })?
        } else {
            let without_previous = completed_event_bytes
                .checked_sub(applied.applied_resident_bytes)
                .ok_or_else(|| {
                    BindingError::internal("native applied resident-byte accounting underflowed")
                })?;
            without_previous.checked_add(next_applied_bytes).ok_or_else(|| {
                BindingError::internal("native completed event resident-byte accounting overflowed")
            })?
        };
        if next_completed_bytes > maximum_output {
            return Err(BindingError::invalid_state(
                "native rounded hit mask evidence exceeds the resident byte limit",
            ));
        }
        let applied_native = Arc::make_mut(&mut applied.applied);
        applied_native.geometry = Arc::new(next_geometry);
        applied.hit_test = hit_test;
        applied.applied_resident_bytes = next_applied_bytes;
        state.completed_event_bytes = next_completed_bytes;
        state.share_witness_with_host_frame();
        state.yield_optional_residents_over_limit();
        // The exported witness geometry changed in place, so cached host copies are stale.
        state.last_applied_commit_epoch = state.last_applied_commit_epoch.wrapping_add(1);
        Ok(true)
    }

    /// Captures a pointer against the current generation-bound hit map.
    pub fn capture_pointer_handle(
        &self,
        request: &NativeHitTestCaptureRequest,
    ) -> BindingResult<bool> {
        let pointer_id =
            parse_binding_id(&request.pointer_id, "pointer capture identifier", false)?;
        let target = native_geometry_handle(&request.target, "pointer capture target")?;
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        let Some(applied) = state.last_applied_commit.as_mut() else {
            return Err(BindingError::invalid_state("pointer capture requires an applied commit"));
        };
        ensure_hit_witness(
            &request.transaction,
            &request.session_generation,
            &request.scene_revision,
            &request.root_epoch,
            request.columns,
            request.rows,
            &request.geometry_hash,
            applied,
        )?;
        if !same_geometry_target(&request.placement, &request.target) {
            return Err(BindingError::invalid_input(
                "native pointer capture placement does not bind its target",
            ));
        }
        let placement_matches = applied.applied.geometry.placements.iter().any(|placement| {
            placement.node == request.placement.node
                && placement.generation == request.placement.generation
                && placement.native_node == request.placement.native_node
        });
        let target_matches = applied.applied.geometry.hit_regions.iter().any(|region| {
            same_geometry_target(&region.target, &request.target)
                || same_geometry_target(&region.owner, &request.target)
        });
        if !placement_matches || !target_matches {
            return Err(BindingError::invalid_input(
                "native pointer capture placement or target is absent or stale",
            ));
        }
        applied.hit_test.capture(pointer_id, target).map_err(|error| {
            BindingError::invalid_input(format!("native pointer capture was rejected: {error}"))
        })?;
        Ok(true)
    }

    /// Releases a pointer capture only when its current witness still matches.
    pub fn release_pointer_capture_handle(
        &self,
        request: &NativeHitTestReleaseRequest,
    ) -> BindingResult<bool> {
        let pointer_id =
            parse_binding_id(&request.pointer_id, "pointer capture identifier", false)?;
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        let Some(applied) = state.last_applied_commit.as_mut() else {
            return Err(BindingError::invalid_state(
                "pointer capture release requires an applied commit",
            ));
        };
        ensure_hit_witness(
            &request.transaction,
            &request.session_generation,
            &request.scene_revision,
            &request.root_epoch,
            request.columns,
            request.rows,
            &request.geometry_hash,
            applied,
        )?;
        if !same_geometry_target(&request.placement, &request.target) {
            return Err(BindingError::invalid_input(
                "native pointer capture release placement does not bind its target",
            ));
        }
        let expected = native_geometry_handle(&request.target, "pointer release target")?;
        if applied.hit_test.captured(pointer_id) != Some(expected) {
            return Err(BindingError::invalid_input(
                "pointer capture release target does not match the retained capture",
            ));
        }
        let placement_matches = applied.applied.geometry.placements.iter().any(|placement| {
            placement.node == request.placement.node
                && placement.generation == request.placement.generation
                && placement.native_node == request.placement.native_node
        });
        let target_matches = applied.applied.geometry.hit_regions.iter().any(|region| {
            same_geometry_target(&region.target, &request.target)
                || same_geometry_target(&region.owner, &request.target)
        });
        if !placement_matches || !target_matches {
            return Err(BindingError::invalid_input(
                "native pointer capture release placement or target is absent or stale",
            ));
        }
        Ok(applied.hit_test.release_capture(pointer_id).is_some())
    }

    /// Releases all pointer captures owned by one current generation-bound target.
    pub fn release_target_handle(&self, target: &NativeGeometryTarget) -> BindingResult<bool> {
        let target_handle = native_geometry_handle(target, "target release")?;
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        let Some(applied) = state.last_applied_commit.as_mut() else {
            return Err(BindingError::invalid_state("target release requires an applied commit"));
        };
        if !applied.applied.geometry.hit_regions.iter().any(|region| {
            same_geometry_target(&region.target, target)
                || same_geometry_target(&region.owner, target)
        }) {
            return Err(BindingError::invalid_input("target release target is absent or stale"));
        }
        applied.hit_test.release_target(target_handle);
        Ok(true)
    }

    /// Returns the latest Rust-owned retained-tree and interaction snapshot.
    pub fn authority_snapshot_handle(&self) -> BindingResult<Option<NativeAuthoritySnapshot>> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        Ok(state.last_applied_commit.as_ref().map(|applied| {
            let mut snapshot = applied.observables.to_native();
            snapshot.input.clone_from(&state.last_input_observation);
            snapshot.events.clone_from(&state.last_event_observations);
            snapshot
        }))
    }

    pub fn wake_count_handle(&self) -> u64 {
        self.wake_count.load(Ordering::Acquire)
    }

    pub fn pending_events_handle(&self) -> BindingResult<usize> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        Ok(state.pending_commit_len())
    }

    pub fn pending_ready_events_handle(&self) -> BindingResult<usize> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        Ok(state.completed_event_visible_len())
    }

    /// Wait for one exact commit completion without spinning on the state
    /// mutex. This is used only by the synchronous component-test compatibility
    /// boundary; production hosts use the wake-driven asynchronous scheduler.
    pub fn wait_for_commit_handle(&self, transaction: &str) -> BindingResult<bool> {
        self.wait_for_commit_until(transaction, COMPLETION_WAIT_TIMEOUT)
    }

    /// Wait for one exact commit completion with a bounded standalone-helper
    /// timeout. Production hosts use `wait_for_commit_handle` instead.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the transaction is malformed or session
    /// state cannot be read.
    #[cfg(feature = "standalone")]
    pub fn wait_for_commit_with_timeout_handle(
        &self,
        transaction: &str,
        timeout: Duration,
    ) -> BindingResult<bool> {
        self.wait_for_commit_until(transaction, timeout)
    }

    fn wait_for_commit_until(&self, transaction: &str, timeout: Duration) -> BindingResult<bool> {
        let transaction = parse_binding_id(transaction, "commit transaction", false)?;
        let transaction = transaction.to_string();
        let deadline = completion_deadline(timeout);
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        loop {
            match commit_wait_decision(&state, &transaction, false)? {
                CommitWaitDecision::Ready => return Ok(true),
                CommitWaitDecision::Pending => {}
                CommitWaitDecision::TimedOut => return Ok(false),
            }
            let remaining = remaining_completion_time(deadline);
            if remaining.is_zero() {
                return Ok(false);
            }
            let (next_state, wait_result) = self
                .worker
                .signal
                .wait_timeout(state, remaining)
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
            state = next_state;
            match commit_wait_decision(&state, &transaction, wait_result.timed_out())? {
                CommitWaitDecision::Ready => return Ok(true),
                CommitWaitDecision::Pending => {}
                CommitWaitDecision::TimedOut => return Ok(false),
            }
        }
    }

    pub fn pending_ready_input_events_handle(&self) -> BindingResult<usize> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        if state.output_desynchronized && state.worker_failure.is_none() {
            return Ok(0);
        }
        Ok(state.completed_input.len())
    }

    #[cfg(any(feature = "napi", test))]
    pub(super) fn replace_wake_handler(
        &self,
        wake_handler: Option<WakeHandler>,
    ) -> BindingResult<()> {
        let _dispatch = self
            .wake_dispatch
            .lock()
            .map_err(|_| BindingError::internal("native session wake dispatch lock is poisoned"))?;
        let should_rearm = {
            let state = self
                .state
                .lock()
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
            if state.disposed && wake_handler.is_some() {
                return Err(BindingError::invalid_state(
                    "cannot install a wake handler on a disposed native session",
                ));
            }
            if state.worker_failure.is_some() && wake_handler.is_some() {
                return Err(BindingError::invalid_state(
                    "cannot install a wake handler on a failed native session",
                ));
            }
            let mut handler = self
                .wake_handler
                .lock()
                .map_err(|_| BindingError::internal("native session wake lock is poisoned"))?;
            if let Some(previous) = handler.take() {
                match release_wake_handler(previous) {
                    Ok(()) => {}
                    Err(WakeHandlerReleaseError::StillReferenced { error, handler: previous }) => {
                        *handler = Some(previous);
                        return Err(error);
                    }
                }
            }
            *handler = wake_handler;
            state.has_ready_work() && handler.is_some()
        };
        if should_rearm {
            self.dispatch_wake_locked()?;
        }
        Ok(())
    }

    #[cfg(feature = "napi")]
    pub fn set_wake_handler_handle(
        &self,
        function: Option<Function<'_, (), ()>>,
    ) -> napi::Result<()> {
        let wake_handler: Option<WakeHandler> = function
            .map(|function| {
                function
                    .build_threadsafe_function::<()>()
                    .callee_handled::<true>()
                    .build_callback(|_| Ok(()))
            })
            .transpose()?
            .map(|wake_handler| Arc::new(WakeHandlerInner::Native(wake_handler)));
        self.replace_wake_handler(wake_handler).map_err(Into::into)
    }

    #[cfg(test)]
    pub(crate) fn replace_test_wake_handler(
        &self,
        wake_count: Arc<AtomicU64>,
    ) -> BindingResult<()> {
        self.replace_wake_handler(Some(Arc::new(WakeHandlerInner::Test(wake_count))))
    }

    #[cfg(test)]
    pub(crate) fn enqueue_input_error_for_test(&self, error: BindingError) {
        if let Ok(mut state) = self.state.lock() {
            state.completed_input.push_back(CompletedInput::Error(error));
        }
    }

    #[cfg(test)]
    pub(crate) fn output_desynchronized_for_test(&self) -> bool {
        self.state.lock().map_or(true, |state| state.output_desynchronized)
    }

    #[cfg(test)]
    pub(crate) fn last_graphics_plan_for_test(&self) -> BindingResult<Option<GraphicsFramePlan>> {
        self.state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))
            .map(|state| state.last_graphics.clone())
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum CommitWaitDecision {
    Ready,
    Pending,
    TimedOut,
}

fn commit_wait_decision(
    state: &SessionState,
    transaction: &str,
    timed_out: bool,
) -> BindingResult<CommitWaitDecision> {
    // A visible completion wins even when the wait outcome is timed out.
    if state.disposed {
        return Err(BindingError::invalid_state("native session is already disposed"));
    }
    if state.completed.iter().any(|completion| match completion {
        CompletedCommit::Event { event, .. } => {
            event.transaction == transaction
                && SessionState::completed_event_visible(state, completion)
        }
        // An error is always the next drainable completion. Let the caller
        // drain it so the original failure remains observable.
        CompletedCommit::Error(_) => true,
    }) {
        return Ok(CommitWaitDecision::Ready);
    }
    Ok(if timed_out { CommitWaitDecision::TimedOut } else { CommitWaitDecision::Pending })
}

#[cfg(test)]
mod completion_wait_tests {
    use std::sync::Mutex;

    use super::super::frame_conversion::CompactNativeEvent;
    use super::super::types::{CommitFailure, CompletedCommit, SessionState};
    use super::{CommitWaitDecision, commit_wait_decision};
    use crate::{BindingError, NativeEvent};

    fn state_with_event(transaction: &str) -> Mutex<SessionState> {
        let mut state = SessionState::default();
        let event = CompactNativeEvent::from_native(
            NativeEvent {
                kind: String::from("commit"),
                transaction: String::from(transaction),
                node_count: 0,
                applied: None,
                style_diagnostics: None,
            },
            None,
        )
        .expect("compact completion event");
        state.completed.push_back(CompletedCommit::Event {
            event: Box::new(event),
            resident_bytes: 0,
            applied_resident_bytes: 0,
        });
        Mutex::new(state)
    }

    #[test]
    fn timed_out_wait_prefers_the_matching_event_in_reacquired_state() {
        let state = state_with_event("2");
        let state = state.lock().expect("state lock");

        assert_eq!(
            commit_wait_decision(&state, "2", true).expect("wait decision"),
            CommitWaitDecision::Ready,
        );
        assert_eq!(
            commit_wait_decision(&state, "3", true).expect("unmatched wait decision"),
            CommitWaitDecision::TimedOut,
        );
    }

    #[test]
    fn timed_out_wait_keeps_completion_errors_drainable() {
        let mut state = SessionState::default();
        state.completed.push_back(CompletedCommit::Error(CommitFailure {
            error: BindingError::invalid_state("worker commit failed"),
            transaction: Some(2),
            recovery_required: false,
        }));
        let state = Mutex::new(state);
        let state = state.lock().expect("state lock");

        assert_eq!(
            commit_wait_decision(&state, "2", true).expect("failed completion wait decision"),
            CommitWaitDecision::Ready,
        );
    }

    #[test]
    fn timed_out_wait_expires_when_no_completion_exists() {
        let state = Mutex::new(SessionState::default());
        let state = state.lock().expect("state lock");

        assert_eq!(
            commit_wait_decision(&state, "2", true).expect("wait decision"),
            CommitWaitDecision::TimedOut,
        );
        assert_eq!(
            commit_wait_decision(&state, "2", false).expect("pending wait decision"),
            CommitWaitDecision::Pending,
        );
    }
}

fn native_vector_graphics_evidence_snapshot(
    state: &SessionState,
) -> Option<NativeVectorGraphicsEvidence> {
    if state.terminal_observation.as_ref()?.headless {
        return None;
    }
    let evidence = state.native_graphics_evidence.as_ref()?;
    native_vector_graphics_evidence_is_current(state, evidence).then(|| evidence.clone())
}

pub(crate) fn native_vector_graphics_evidence_is_current(
    state: &SessionState,
    evidence: &NativeVectorGraphicsEvidence,
) -> bool {
    if state.disposed
        || state.worker_failure.is_some()
        || state.output_desynchronized
        || state
            .work
            .iter()
            .any(|work| matches!(work, PendingWork::Input(_) | PendingWork::Resize { .. }))
    {
        return false;
    }
    let Some(witness) = state.host_route_witness.as_ref() else { return false };
    evidence.route == witness.route
        && evidence.route_generation == witness.route_generation
        && evidence.epoch == witness.epoch
        && evidence.native_session_generation == state.input_parser.session_generation().to_string()
        && evidence.native_route_generation == state.input_parser.route_generation()
}

#[cfg(test)]
mod graphics_evidence_tests {
    use super::super::types::{CommitContext, PendingInput, PendingWork, SessionState};
    use super::{
        native_vector_graphics_evidence_is_current, native_vector_graphics_evidence_snapshot,
    };
    use crate::{NativeHostRouteWitness, NativeTerminalObservation, NativeVectorGraphicsEvidence};
    use sytui_terminal::{InputEvent, InputParser, InputReplyKind, TerminalInputEvent};

    fn witness() -> NativeHostRouteWitness {
        NativeHostRouteWitness {
            route: String::from("host-route"),
            route_generation: String::from("2"),
            epoch: String::from("9"),
        }
    }

    fn evidence(witness: &NativeHostRouteWitness) -> NativeVectorGraphicsEvidence {
        NativeVectorGraphicsEvidence {
            route: witness.route.clone(),
            route_generation: witness.route_generation.clone(),
            epoch: witness.epoch.clone(),
            native_session_generation: String::from("4"),
            native_route_generation: String::from("native-graphics-1"),
            resize_generation: String::from("3"),
        }
    }

    fn state(headless: bool) -> SessionState {
        let mut state = SessionState::with_event_limit(2);
        state.input_parser =
            InputParser::with_generation(4, "native-graphics-1").expect("parser generation");
        state.terminal_observation = Some(NativeTerminalObservation {
            route: String::from("physical"),
            columns: 80,
            rows: 24,
            color_depth: None,
            input_is_terminal: true,
            output_is_terminal: true,
            headless,
            host_route: None,
            host_route_generation: None,
            host_route_epoch: None,
            native_session_generation: String::from("4"),
            native_route_generation: String::from("native-graphics-1"),
            resize_generation: String::from("3"),
            graphics_reupload_generation: String::from("0"),
            render_backend: String::from("cell"),
        });
        state
    }

    #[test]
    fn publishes_only_positive_evidence_matching_the_current_witness() {
        let witness_a = witness();
        let mut state = state(false);
        state.host_route_witness = Some(witness_a.clone());
        state.native_graphics_evidence = Some(evidence(&witness_a));
        assert_eq!(native_vector_graphics_evidence_snapshot(&state), Some(evidence(&witness_a)));

        state.host_route_witness =
            Some(NativeHostRouteWitness { route_generation: String::from("3"), ..witness_a });
        assert!(native_vector_graphics_evidence_snapshot(&state).is_none());

        let witness_b = witness();
        state.host_route_witness = Some(witness_b.clone());
        let outdated_proof = NativeVectorGraphicsEvidence {
            native_route_generation: String::from("native-graphics-0"),
            ..evidence(&witness_b)
        };
        assert!(!native_vector_graphics_evidence_is_current(&state, &outdated_proof));
    }

    #[test]
    fn missing_headless_closed_or_desynchronized_state_is_unknown() {
        let witness = witness();
        let mut state = state(false);
        state.host_route_witness = Some(witness.clone());
        state.native_graphics_evidence = Some(evidence(&witness));

        state.terminal_observation.as_mut().expect("observation").headless = true;
        assert!(native_vector_graphics_evidence_snapshot(&state).is_none());
        state.terminal_observation.as_mut().expect("observation").headless = false;

        state.disposed = true;
        assert!(native_vector_graphics_evidence_snapshot(&state).is_none());
        state.disposed = false;
        state.output_desynchronized = true;
        assert!(native_vector_graphics_evidence_snapshot(&state).is_none());
    }

    #[test]
    fn batch_with_later_negative_probe_reply_hides_earlier_positive_evidence() {
        let witness = witness();
        let mut state = state(false);
        state.host_route_witness = Some(witness.clone());
        state.native_graphics_evidence = Some(evidence(&witness));
        assert_eq!(native_vector_graphics_evidence_snapshot(&state), Some(evidence(&witness)));

        for (sequence, payload) in [(1, "OK"), (2, "ERR")] {
            state.work.push_back(PendingWork::Input(PendingInput {
                protocol_event: None,
                record: TerminalInputEvent {
                    session_generation: 4,
                    route_generation: String::from("native-graphics-1"),
                    event: InputEvent::Reply {
                        kind: InputReplyKind::Apc,
                        command: String::from("i=17"),
                        payload: String::from(payload),
                    },
                },
                input_offset: None,
                sequence,
                target: None,
                hit_test: None,
                admission_id: 1,
                transaction: 0,
                context: std::sync::Arc::new(CommitContext::default()),
                context_bytes: 0,
                resident_bytes: 0,
            }));
        }
        assert!(native_vector_graphics_evidence_snapshot(&state).is_none());

        let _ = state.work.pop_front();
        assert!(native_vector_graphics_evidence_snapshot(&state).is_none());
        state.native_graphics_evidence = None;
        let _ = state.work.pop_front();
        assert!(native_vector_graphics_evidence_snapshot(&state).is_none());
    }
}
