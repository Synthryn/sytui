//! Generation-fenced admission of input, resize and control work onto the session queues.

use super::super::types::{
    DetachedPaint, MAX_CAPABILITY_FIELD_BYTES, PendingWork, SplitFooterOp,
    ensure_native_mouse_mode_platform_supported, parse_binding_id,
};
use super::super::{
    AssembledInput, AssembledInputRecord, BindingError, BindingResult, NativeHostRouteWitness,
    NativeMouseModeLeaseCommand, NativeSession, NativeTerminalControl,
    NativeTerminalControlCompletion, NodeGeneration, NodeId, Ordering, SessionId,
    TerminalEventAssembler, TerminalInputEvent,
};
#[cfg(feature = "napi")]
use super::super::{
    MotionHandle, MotionOwner, NativeMotionClock, NativeMotionCommitAcknowledgement,
    NativeMotionFrame, NativeMotionStart, NativeMotionStartRequest, motion_owner_error,
    motion_start_request, parse_motion_generation, parse_motion_identity, parse_motion_transaction,
    project_motion_commit, project_motion_frame, project_motion_start,
};
use std::sync::Arc;
use sytui_protocol::HostHandle;
use sytui_terminal::{InputParser, ProbeGeneration};

/// Longest the host waits for the worker to paint one detached subtree.
const DETACHED_PAINT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

/// Largest control sequence one terminal write accepts: a 1 MiB clipboard text as base64, plus its envelope.
const MAX_TERMINAL_SEQUENCE_BYTES: usize = 2 * 1024 * 1024;

impl NativeSession {
    /// Queue one generation-fenced native mouse-mode lease command on the terminal worker.
    ///
    /// The native session captures its current input-parser generation while admitting the
    /// operation; callers cannot supply a stale host-side route snapshot.
    ///
    /// The returned completion acknowledges only after terminal bytes are written and flushed.
    ///
    /// # Errors
    ///
    /// Returns an error when the generation is invalid or the session, terminal, or worker cannot
    /// accept the command.
    pub fn set_mouse_mode_lease_handle(
        &self,
        enabled: bool,
    ) -> BindingResult<NativeTerminalControlCompletion> {
        self.submit_mouse_mode_lease_operation_handle(enabled, None)
    }

    /// Queue a generation-fenced native mouse-mode command on the terminal worker.
    ///
    /// The returned completion acknowledges only after terminal bytes are written and flushed.
    ///
    /// # Errors
    ///
    /// Returns an error when the session or worker is unavailable, the terminal is not physical,
    /// the command generation is stale, output recovery is pending, or the work queue is full.
    pub fn submit_mouse_mode_lease_command_handle(
        &self,
        command: &NativeMouseModeLeaseCommand,
    ) -> BindingResult<NativeTerminalControlCompletion> {
        self.submit_mouse_mode_lease_operation_handle(
            command.enabled(),
            Some(command.generation().clone()),
        )
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn submit_mouse_mode_lease_operation_handle(
        &self,
        enabled: bool,
        requested_generation: Option<ProbeGeneration>,
    ) -> BindingResult<NativeTerminalControlCompletion> {
        let (completion_sender, completion_receiver) = std::sync::mpsc::sync_channel(1);
        let _dispatch = self
            .wake_dispatch
            .lock()
            .map_err(|_| BindingError::internal("native session wake dispatch lock is poisoned"))?;
        {
            let mut state = self
                .state
                .lock()
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
            if state.disposed {
                return Err(BindingError::invalid_state("native session is already disposed"));
            }
            state.ensure_worker_available()?;
            state.ensure_output_synchronized()?;
            let observation = state.terminal_observation.as_ref().ok_or_else(|| {
                BindingError::invalid_state("native terminal observation is unavailable")
            })?;
            if observation.headless
                || !observation.input_is_terminal
                || !observation.output_is_terminal
            {
                return Err(BindingError::invalid_state(
                    "native mouse mode lease requires a physical terminal",
                ));
            }
            let current_generation = ProbeGeneration::new(
                state.input_parser.session_generation(),
                state.input_parser.route_generation().to_owned(),
            )
            .map_err(|cause| {
                BindingError::invalid_state("native mouse mode command generation is invalid")
                    .with_source(&cause)
            })?;
            if requested_generation
                .as_ref()
                .is_some_and(|generation| generation != &current_generation)
            {
                return Err(BindingError::invalid_state(
                    "native mouse mode command generation is stale",
                ));
            }
            let generation = requested_generation.unwrap_or(current_generation);
            ensure_native_mouse_mode_platform_supported()?;
            if state.pending_work_len() >= state.event_limit {
                return Err(BindingError::invalid_state(crate::messages::QUEUE_FULL_REFUSAL));
            }
            let resident_bytes = core::mem::size_of::<PendingWork>()
                .checked_add(generation.route().len())
                .ok_or_else(|| {
                    BindingError::invalid_input("native mouse mode command size overflowed")
                })?;
            let pending_work_bytes = state.checked_pending_work_total(resident_bytes)?;
            let command = if enabled {
                NativeMouseModeLeaseCommand::Acquire(generation)
            } else {
                NativeMouseModeLeaseCommand::Release(generation)
            };
            state.work.push_back(PendingWork::TerminalControl {
                command: NativeTerminalControl::MouseModeLease(command),
                completion: completion_sender,
                resident_bytes,
            });
            state.pending_work_bytes = pending_work_bytes;
        };
        self.worker.notify();
        Ok(NativeTerminalControlCompletion::new(completion_receiver, Arc::clone(&self.state)))
    }

    /// Queue one complete terminal control sequence (a clipboard write or a
    /// notification, already wrapped for the route by the host) on the terminal
    /// worker, serialized with frames for the current terminal generation.
    ///
    /// The completion acknowledges after the sequence is written. These
    /// sequences have no reply, so the terminal's acceptance stays unconfirmed.
    ///
    /// # Errors
    ///
    /// Returns an error when the sequence is empty or too large, the session or
    /// worker is unavailable, the terminal is not physical, output recovery is
    /// pending, or the work queue is full.
    pub fn write_terminal_sequence_handle(
        &self,
        sequence: &[u8],
    ) -> BindingResult<NativeTerminalControlCompletion> {
        self.queue_sequence_control(sequence.len(), |generation| {
            NativeTerminalControl::SequenceWrite { generation, payload: sequence.to_vec() }
        })
    }

    /// Queue a split-footer operation behind the frames and writes already admitted.
    ///
    /// # Errors
    ///
    /// Fails like [`Self::write_terminal_sequence_handle`].
    pub fn split_footer_handle(
        &self,
        operation: SplitFooterOp,
    ) -> BindingResult<NativeTerminalControlCompletion> {
        self.queue_sequence_control(operation.len(), |generation| {
            NativeTerminalControl::SplitFooter { generation, operation }
        })
    }

    /// Queue the release (`suspended`) or reacquisition of the terminal for job control.
    ///
    /// The worker runs it behind the frames already admitted; the completion acknowledges once
    /// the terminal modes are restored or taken again.
    ///
    /// # Errors
    ///
    /// Returns an error when the session or worker is unavailable, the terminal is not physical,
    /// output recovery is pending, or the work queue is full.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn suspend_terminal_handle(
        &self,
        suspended: bool,
    ) -> BindingResult<NativeTerminalControlCompletion> {
        let (completion_sender, completion_receiver) = std::sync::mpsc::sync_channel(1);
        let _dispatch = self
            .wake_dispatch
            .lock()
            .map_err(|_| BindingError::internal("native session wake dispatch lock is poisoned"))?;
        {
            let mut state = self
                .state
                .lock()
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
            if state.disposed {
                return Err(BindingError::invalid_state("native session is already disposed"));
            }
            state.ensure_worker_available()?;
            state.ensure_output_synchronized()?;
            let observation = state.terminal_observation.as_ref().ok_or_else(|| {
                BindingError::invalid_state("native terminal observation is unavailable")
            })?;
            if observation.headless || !observation.output_is_terminal {
                return Err(BindingError::invalid_state(
                    "native terminal suspend requires a physical terminal",
                ));
            }
            let generation = ProbeGeneration::new(
                state.input_parser.session_generation(),
                state.input_parser.route_generation().to_owned(),
            )
            .map_err(|cause| {
                BindingError::invalid_state("native suspend generation is invalid")
                    .with_source(&cause)
            })?;
            if state.pending_work_len() >= state.event_limit {
                return Err(BindingError::invalid_state(crate::messages::QUEUE_FULL_REFUSAL));
            }
            let resident_bytes = core::mem::size_of::<PendingWork>()
                .checked_add(generation.route().len())
                .ok_or_else(|| BindingError::invalid_input("native suspend size overflowed"))?;
            let pending_work_bytes = state.checked_pending_work_total(resident_bytes)?;
            state.work.push_back(PendingWork::TerminalControl {
                command: NativeTerminalControl::Suspend { generation, suspended },
                completion: completion_sender,
                resident_bytes,
            });
            state.pending_work_bytes = pending_work_bytes;
        };
        self.worker.notify();
        Ok(NativeTerminalControlCompletion::new(completion_receiver, Arc::clone(&self.state)))
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn queue_sequence_control(
        &self,
        payload_len: usize,
        control: impl FnOnce(ProbeGeneration) -> NativeTerminalControl,
    ) -> BindingResult<NativeTerminalControlCompletion> {
        let (completion_sender, completion_receiver) = std::sync::mpsc::sync_channel(1);
        let _dispatch = self
            .wake_dispatch
            .lock()
            .map_err(|_| BindingError::internal("native session wake dispatch lock is poisoned"))?;
        {
            let mut state = self
                .state
                .lock()
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
            if state.disposed {
                return Err(BindingError::invalid_state("native session is already disposed"));
            }
            state.ensure_worker_available()?;
            state.ensure_output_synchronized()?;
            let observation = state.terminal_observation.as_ref().ok_or_else(|| {
                BindingError::invalid_state("native terminal observation is unavailable")
            })?;
            if observation.headless || !observation.output_is_terminal {
                return Err(BindingError::invalid_state(
                    "native terminal sequence write requires a physical terminal",
                ));
            }
            if payload_len == 0 || payload_len > MAX_TERMINAL_SEQUENCE_BYTES {
                return Err(BindingError::invalid_input(
                    "native terminal sequence is empty or exceeds the write bound",
                ));
            }
            let generation = ProbeGeneration::new(
                state.input_parser.session_generation(),
                state.input_parser.route_generation().to_owned(),
            )
            .map_err(|cause| {
                BindingError::invalid_state("native clipboard write generation is invalid")
                    .with_source(&cause)
            })?;
            if state.pending_work_len() >= state.event_limit {
                return Err(BindingError::invalid_state(crate::messages::QUEUE_FULL_REFUSAL));
            }
            let resident_bytes = core::mem::size_of::<PendingWork>()
                .checked_add(generation.route().len())
                .and_then(|bytes| bytes.checked_add(payload_len))
                .ok_or_else(|| {
                    BindingError::invalid_input("native clipboard write size overflowed")
                })?;
            let pending_work_bytes = state.checked_pending_work_total(resident_bytes)?;
            state.work.push_back(PendingWork::TerminalControl {
                command: control(generation),
                completion: completion_sender,
                resident_bytes,
            });
            state.pending_work_bytes = pending_work_bytes;
        };
        self.worker.notify();
        Ok(NativeTerminalControlCompletion::new(completion_receiver, Arc::clone(&self.state)))
    }

    /// Paint a detached subtree at `columns` as styled rows, coloured like the live frame.
    ///
    /// The worker owns the engine, so the paint runs there between units of work.
    ///
    /// # Errors
    ///
    /// Returns an error when the session is disposed, no frame was committed yet, the node is
    /// unknown, or the worker does not answer.
    pub fn paint_detached_handle(
        &self,
        target: &crate::NativeInputTarget,
        columns: u32,
    ) -> BindingResult<Vec<String>> {
        let columns = u16::try_from(columns)
            .ok()
            .filter(|columns| *columns > 0)
            .ok_or_else(|| BindingError::invalid_input("detached paint columns are invalid"))?;
        let parse = |value: &str, label: &str| parse_binding_id(value, label, false);
        let session =
            SessionId::new(parse(&target.session, "detached paint session")?).map_err(|cause| {
                BindingError::invalid_input("detached paint session is invalid").with_source(&cause)
            })?;
        let node = NodeId::new(parse(&target.node, "detached paint node")?).map_err(|cause| {
            BindingError::invalid_input("detached paint node is invalid").with_source(&cause)
        })?;
        let generation = NodeGeneration::new(parse(
            &target.generation,
            "detached paint generation",
        )?)
        .map_err(|cause| {
            BindingError::invalid_input("detached paint generation is invalid").with_source(&cause)
        })?;
        let (reply, receiver) = std::sync::mpsc::sync_channel(1);
        {
            let mut state = crate::lock::lock(&self.state);
            if state.disposed {
                return Err(BindingError::invalid_state("native session is disposed"));
            }
            state.detached_paints.push_back(DetachedPaint {
                handle: HostHandle::new(session, node, generation),
                columns,
                reply,
            });
        }
        self.worker.notify();
        receiver.recv_timeout(DETACHED_PAINT_TIMEOUT).map_err(|cause| {
            BindingError::internal("native detached paint did not complete").with_source(&cause)
        })?
    }

    /// Bind the host's selected route witness to a fresh native probe generation.
    ///
    /// Returns whether a changed witness was queued for the terminal worker.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the witness is malformed, the session or
    /// worker is unavailable, output recovery is pending, or the work queue is full.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn bind_host_route_witness_handle(
        &self,
        witness: Option<NativeHostRouteWitness>,
    ) -> BindingResult<bool> {
        if let Some(witness) = witness.as_ref() {
            validate_host_route_witness(witness)?;
        }
        let _dispatch = self
            .wake_dispatch
            .lock()
            .map_err(|_| BindingError::internal("native session wake dispatch lock is poisoned"))?;
        let should_wake = {
            let mut state = self
                .state
                .lock()
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
            if state.disposed {
                return Err(BindingError::invalid_state("native session is already disposed"));
            }
            state.ensure_worker_available()?;
            state.ensure_output_synchronized()?;
            if state.host_route_witness == witness {
                return Ok(false);
            }
            if state.pending_work_len() >= state.event_limit {
                return Err(BindingError::invalid_state(crate::messages::QUEUE_FULL_REFUSAL));
            }

            let route_generation =
                format!("native-graphics-{}", state.next_native_route_generation);
            let generation =
                ProbeGeneration::new(state.input_parser.session_generation(), route_generation)
                    .map_err(|cause| {
                        BindingError::invalid_state("native graphics probe generation is invalid")
                            .with_source(&cause)
                    })?;
            let mut parser = InputParser::with_generation(generation.session(), generation.route())
                .map_err(|cause| {
                    BindingError::invalid_state("native input route generation is invalid")
                        .with_source(&cause)
                })?;
            parser
                .set_standalone_escape_timeout_ms(
                    state.input_parser.limits().standalone_escape_timeout_ms,
                )
                .map_err(|cause| {
                    BindingError::internal("native input timeout configuration is invalid")
                        .with_source(&cause)
                })?;
            parser.set_mouse_encoding(state.input_parser.mouse_encoding());
            let next_native_route_generation =
                state.next_native_route_generation.checked_add(1).ok_or_else(|| {
                    BindingError::invalid_state("native graphics route generation exhausted")
                })?;
            let resident_bytes = host_route_binding_resident_bytes(witness.as_ref(), &generation)?;
            let pending_work_bytes = state.checked_pending_work_total(resident_bytes)?;
            let was_empty = !state.has_pending_work();
            state.host_route_witness.clone_from(&witness);
            state.native_graphics_evidence = None;
            state.input_parser = parser;
            state.next_native_route_generation = next_native_route_generation;
            state.work.push_back(PendingWork::HostRouteBinding {
                witness,
                generation,
                resident_bytes,
            });
            state.pending_work_bytes = pending_work_bytes;
            was_empty
        };
        self.worker.notify();
        if should_wake {
            self.wake_count.fetch_add(1, Ordering::AcqRel);
            self.dispatch_wake_locked()?;
        }
        Ok(true)
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub(in crate::session) fn ensure_input_admission_available(&self) -> BindingResult<()> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        state.ensure_worker_available()?;
        state.ensure_output_synchronized()
    }

    /// Test-only: freeze the engine motion clock and move it forward, so transitions and
    /// animations advance only when a test says so.
    ///
    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn test_advance_motion_clock_handle(&self, millis: u32) -> BindingResult<()> {
        self.state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?
            .motion_clock
            .advance(u64::from(millis) * 1_000);
        Ok(())
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn is_disposed_handle(&self) -> BindingResult<bool> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        Ok(state.disposed && self.wake_cleanup_complete.load(Ordering::Acquire))
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn ensure_custom_paint_available_handle(&self) -> BindingResult<()> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        state.ensure_worker_available()?;
        state.ensure_output_synchronized()
    }

    #[cfg(feature = "napi")]
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn ensure_motion_available_handle(&self) -> BindingResult<()> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        state.ensure_worker_available()
    }

    #[cfg(feature = "napi")]
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn motion_owner_handle(
        &self,
    ) -> BindingResult<std::sync::MutexGuard<'_, Option<MotionOwner<NativeMotionClock>>>> {
        let mut owner = self
            .motion_owner
            .lock()
            .map_err(|_| BindingError::internal("native motion owner lock is poisoned"))?;
        if owner.is_none() {
            *owner = Some(
                MotionOwner::new(
                    NativeMotionClock::new(),
                    sytui_terminal::DEFAULT_MOTION_DEADLINE_ENTRIES,
                    1,
                )
                .map_err(motion_owner_error)?
                .with_frame_interval_ms(crate::terminal::motion_frame_interval_ms(
                    crate::config::is_present,
                )),
            );
        }
        Ok(owner)
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[cfg(feature = "napi")]
    pub fn start_motion_handle(
        &self,
        request: &NativeMotionStartRequest,
    ) -> BindingResult<Option<NativeMotionStart>> {
        self.start_motion_handle_with(request, || {})
    }

    #[cfg(feature = "napi")]
    fn start_motion_handle_with<F>(
        &self,
        request: &NativeMotionStartRequest,
        before_admission: F,
    ) -> BindingResult<Option<NativeMotionStart>>
    where
        F: FnOnce(),
    {
        self.ensure_motion_available_handle()?;
        let request = motion_start_request(request)?;
        before_admission();
        // MotionOwner::start is synchronous and callback-free. Keep admission
        // locked until its state mutation completes so disposal cannot win
        // between the availability check and transition creation.
        let _admission = self.dispose_gate.lock_open()?;
        self.ensure_motion_available_handle()?;
        let mut owner = self.motion_owner_handle()?;
        owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?
            .start(request)
            .map_err(motion_owner_error)
            .and_then(|start| start.as_ref().map(project_motion_start).transpose())
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[cfg(feature = "napi")]
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn poll_motion_handle(&self, maximum: u32) -> BindingResult<Vec<NativeMotionFrame>> {
        self.ensure_motion_available_handle()?;
        let maximum = usize::try_from(maximum).map_err(|_| {
            BindingError::invalid_input("native motion drain count is out of range")
        })?;
        if maximum == 0 {
            return Ok(Vec::new());
        }
        let mut owner = self.motion_owner_handle()?;
        let frames = owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?
            .poll_with_limit(maximum)
            .map_err(motion_owner_error)?;
        frames.into_iter().map(|frame| project_motion_frame(&frame)).collect()
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[cfg(feature = "napi")]
    pub fn next_motion_wake_handle(&self) -> BindingResult<Option<String>> {
        self.ensure_motion_available_handle()?;
        let mut owner = self.motion_owner_handle()?;
        Ok(owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?
            .next_wake_micros()
            .map(|value| value.to_string()))
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[cfg(feature = "napi")]
    pub fn motion_wake_delay_micros_handle(&self) -> BindingResult<Option<String>> {
        self.ensure_motion_available_handle()?;
        let mut owner = self.motion_owner_handle()?;
        let owner = owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?;
        Ok(owner
            .next_wake_micros()
            .map(|deadline| deadline.saturating_sub(owner.now_micros()).to_string()))
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[cfg(feature = "napi")]
    pub fn pending_motion_handle(&self) -> BindingResult<usize> {
        self.ensure_motion_available_handle()?;
        let mut owner = self.motion_owner_handle()?;
        Ok(owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?
            .len())
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[cfg(feature = "napi")]
    pub fn commit_motion_frame_handle(
        &self,
        identity: &str,
        generation: &str,
        sequence: &str,
        transaction: &str,
        accepted: bool,
    ) -> BindingResult<NativeMotionCommitAcknowledgement> {
        self.ensure_motion_available_handle()?;
        let identity = parse_motion_identity(identity)?;
        let generation = parse_motion_generation(generation, "native motion generation")?;
        let sequence = parse_motion_transaction(sequence)?;
        let transaction = parse_motion_transaction(transaction)?;
        let mut owner = self.motion_owner_handle()?;
        let owner = owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?;
        let handle = MotionHandle::from_parts(identity, generation, owner.session_epoch())
            .ok_or_else(|| BindingError::invalid_input("native motion handle is invalid"))?;
        owner
            .commit_frame(handle, sequence, transaction, accepted)
            .map(|result| project_motion_commit(result, transaction))
            .map_err(motion_owner_error)
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[cfg(feature = "napi")]
    pub fn cancel_motion_handle(&self, identity: &str, generation: &str) -> BindingResult<bool> {
        self.ensure_motion_available_handle()?;
        let identity = parse_motion_identity(identity)?;
        let generation = parse_motion_generation(generation, "native motion generation")?;
        let mut owner = self.motion_owner_handle()?;
        let owner = owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?;
        let handle = MotionHandle::from_parts(identity, generation, owner.session_epoch())
            .ok_or_else(|| BindingError::invalid_input("native motion handle is invalid"))?;
        owner.cancel(handle).map_err(motion_owner_error)
    }
}

#[cfg(all(test, feature = "napi"))]
mod motion_disposal_tests {
    use std::sync::{Arc, Barrier};

    use super::NativeSession;
    use crate::{
        BindingErrorKind, NativeMotionProperty, NativeMotionStartRequest, NativeMotionTiming,
        NativeMotionTransitionTrack, NativeMotionValue,
    };

    fn request() -> NativeMotionStartRequest {
        let property = NativeMotionProperty {
            id: 140,
            name: String::from("opacity"),
            mode: String::from("interpolated"),
            value_kind: String::from("fixed-point"),
            invalidation: String::from("paint"),
        };
        let value = |raw: &str| NativeMotionValue {
            property: property.clone(),
            kind: String::from("fixed-point"),
            boolean: None,
            integer: None,
            raw: Some(raw.to_owned()),
            scale: Some(3),
            numerator: None,
            denominator: None,
            length: None,
            color: None,
            semantic_color: None,
            text: None,
            bytes: None,
            enumeration: None,
        };
        NativeMotionStartRequest {
            identity: String::from("2"),
            tracks: vec![NativeMotionTransitionTrack {
                property: property.clone(),
                from: value("0"),
                to: value("1000"),
            }],
            timing: NativeMotionTiming {
                duration_ms: 100,
                delay_ms: 0,
                easing: String::from("linear"),
                cubic_bezier: None,
                steps: None,
                repeat: Some(1),
                infinite: false,
                fill: String::from("none"),
                direction: String::from("normal"),
                play_state: String::from("running"),
            },
            policy: None,
        }
    }

    #[test]
    fn direct_rust_motion_start_that_loses_to_disposal_is_rejected() {
        let session = Arc::new(NativeSession::with_event_limit(2));
        let entered = Arc::new(Barrier::new(2));
        let release = Arc::new(Barrier::new(2));
        let starting_session = Arc::clone(&session);
        let start_entered = Arc::clone(&entered);
        let start_release = Arc::clone(&release);
        let start = std::thread::spawn(move || {
            starting_session.start_motion_handle_with(&request(), move || {
                start_entered.wait();
                start_release.wait();
            })
        });

        entered.wait();
        let dispatch = session.wake_dispatch.lock().expect("wake dispatch lock");
        let disposing_session = Arc::clone(&session);
        let disposal = std::thread::spawn(move || disposing_session.dispose_handle());
        let disposal_won = crate::test_wait::wait_until(|| {
            matches!(
                session.dispose_gate.state.lock().expect("disposal gate lock").phase,
                crate::session::types::DisposalPhase::Closing { .. }
            )
        });
        assert!(disposal_won, "disposal must close admission before cleanup");
        release.wait();

        let error = start
            .join()
            .expect("direct Rust start thread does not panic")
            .expect_err("start after disposal must fail");
        assert_eq!(error.kind(), BindingErrorKind::InvalidState);
        assert_eq!(error.message(), "native session is already disposed");
        drop(dispatch);
        disposal.join().expect("disposal thread does not panic").expect("disposal succeeds");
        assert!(session.motion_owner.lock().expect("motion owner lock").is_none());
        session.dispose_handle().expect("repeated disposal is a no-op");
    }

    #[test]
    fn disposal_cancels_admitted_motion_and_is_idempotent() {
        let session = NativeSession::with_event_limit(2);
        session
            .start_motion_handle(&request())
            .expect("Rust motion admission")
            .expect("transition is admitted");
        assert_eq!(
            session
                .motion_owner
                .lock()
                .expect("motion owner lock")
                .as_ref()
                .map(super::MotionOwner::len),
            Some(1)
        );

        session.dispose_handle().expect("disposal succeeds");

        assert_eq!(
            session
                .motion_owner
                .lock()
                .expect("motion owner lock")
                .as_ref()
                .map(super::MotionOwner::len),
            Some(0)
        );
        session.dispose_handle().expect("repeated disposal is a no-op");
    }
}

fn validate_host_route_witness(witness: &NativeHostRouteWitness) -> BindingResult<()> {
    for (name, value) in [
        ("route", witness.route.as_str()),
        ("route generation", witness.route_generation.as_str()),
        ("epoch", witness.epoch.as_str()),
    ] {
        if value.is_empty()
            || value.len() > MAX_CAPABILITY_FIELD_BYTES
            || value.bytes().any(|byte| byte.is_ascii_control())
        {
            return Err(BindingError::invalid_input(format!(
                "host route witness {name} is invalid"
            )));
        }
    }
    Ok(())
}

fn host_route_binding_resident_bytes(
    witness: Option<&NativeHostRouteWitness>,
    generation: &ProbeGeneration,
) -> BindingResult<usize> {
    let witness_bytes = witness.map_or(0, |witness| {
        witness
            .route
            .len()
            .saturating_add(witness.route_generation.len())
            .saturating_add(witness.epoch.len())
    });
    core::mem::size_of::<PendingWork>()
        .checked_add(witness_bytes)
        .and_then(|bytes| bytes.checked_add(generation.route().len()))
        .ok_or_else(|| BindingError::invalid_input("host route witness size overflowed"))
}

pub(in crate::session) fn assemble_input(
    records: Vec<TerminalInputEvent>,
    offsets: Vec<Option<u64>>,
    assembler: &mut TerminalEventAssembler,
) -> BindingResult<Vec<AssembledInputRecord>> {
    if records.len() != offsets.len() {
        return Err(BindingError::internal(
            "native input parser offset count did not match semantic records",
        ));
    }
    let mut events = Vec::new();
    for (record, input_offset) in records.into_iter().zip(offsets) {
        let expects_offset = matches!(
            &record.event,
            sytui_terminal::InputEvent::Key(_)
                | sytui_terminal::InputEvent::Mouse(_)
                | sytui_terminal::InputEvent::Focus(_)
        );
        if expects_offset != input_offset.is_some() {
            return Err(BindingError::internal(
                "native input parser returned a missing or unexpected sequence-start offset",
            ));
        }
        let source = record.clone();
        match assembler.assemble(record).map_err(|error| {
            BindingError::invalid_input(format!("terminal input event assembly failed: {error}"))
        })? {
            AssembledInput::Protocol(protocol_events) => {
                for protocol_event in protocol_events {
                    events.push(AssembledInputRecord {
                        sequence: protocol_event.sequence().get(),
                        protocol_event: Some(protocol_event),
                        record: source.clone(),
                        input_offset,
                    });
                }
            }
            AssembledInput::Terminal { sequence, event: terminal } => {
                events.push(AssembledInputRecord {
                    sequence: sequence.get(),
                    protocol_event: None,
                    input_offset,
                    record: TerminalInputEvent {
                        session_generation: source.session_generation,
                        route_generation: source.route_generation,
                        event: terminal,
                    },
                });
            }
        }
    }
    Ok(events)
}
