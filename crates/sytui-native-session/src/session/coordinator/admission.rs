use super::super::types::{
    MAX_CAPABILITY_FIELD_BYTES, PendingWork, ensure_native_mouse_mode_platform_supported,
};
use super::super::{
    AssembledInput, AssembledInputRecord, BindingError, BindingResult, NativeHostRouteWitness,
    NativeMouseModeLeaseCommand, NativeMouseModeLeaseCompletion, NativePixelSurfaceAdmission,
    NativePixelSurfaceCapability, NativePixelSurfaceReceipt, NativePixelSurfaceRequest,
    NativePixelSurfaceSwapAcknowledgement, NativeSession, Ordering, TerminalEventAssembler,
    TerminalInputEvent,
};
#[cfg(feature = "napi")]
use super::super::{
    MotionHandle, MotionOwner, NativeMotionClock, NativeMotionCommitAcknowledgement,
    NativeMotionFrame, NativeMotionStart, NativeMotionStartRequest, motion_owner_error,
    motion_start_request, parse_motion_generation, parse_motion_identity, parse_motion_transaction,
    project_motion_commit, project_motion_frame, project_motion_start,
};
use std::sync::Arc;
use sytui_terminal::{InputParser, ProbeGeneration};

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
    ) -> BindingResult<NativeMouseModeLeaseCompletion> {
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
        command: NativeMouseModeLeaseCommand,
    ) -> BindingResult<NativeMouseModeLeaseCompletion> {
        self.submit_mouse_mode_lease_operation_handle(
            command.enabled(),
            Some(command.generation().clone()),
        )
    }

    fn submit_mouse_mode_lease_operation_handle(
        &self,
        enabled: bool,
        requested_generation: Option<ProbeGeneration>,
    ) -> BindingResult<NativeMouseModeLeaseCompletion> {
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
            .map_err(|_| {
                BindingError::invalid_state("native mouse mode command generation is invalid")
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
                return Err(BindingError::invalid_state("native session event queue is full"));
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
            state.work.push_back(PendingWork::MouseModeLease {
                command,
                completion: completion_sender,
                resident_bytes,
            });
            state.pending_work_bytes = pending_work_bytes;
        }
        self.worker.notify();
        Ok(NativeMouseModeLeaseCompletion::new(completion_receiver, Arc::clone(&self.state)))
    }

    /// Bind the host's selected route witness to a fresh native probe generation.
    ///
    /// Returns whether a changed witness was queued for the terminal worker.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the witness is malformed, the session or
    /// worker is unavailable, output recovery is pending, or the work queue is full.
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
                return Err(BindingError::invalid_state("native session event queue is full"));
            }

            let route_generation =
                format!("native-graphics-{}", state.next_native_route_generation);
            let generation =
                ProbeGeneration::new(state.input_parser.session_generation(), route_generation)
                    .map_err(|_| {
                        BindingError::invalid_state("native graphics probe generation is invalid")
                    })?;
            let mut parser = InputParser::with_generation(generation.session(), generation.route())
                .map_err(|_| {
                    BindingError::invalid_state("native input route generation is invalid")
                })?;
            parser.set_mouse_encoding(state.input_parser.mouse_encoding());
            let next_native_route_generation =
                state.next_native_route_generation.checked_add(1).ok_or_else(|| {
                    BindingError::invalid_state("native graphics route generation exhausted")
                })?;
            let resident_bytes = host_route_binding_resident_bytes(witness.as_ref(), &generation)?;
            let pending_work_bytes = state.checked_pending_work_total(resident_bytes)?;
            let pixel_authority_epoch = self.pixel_surfaces.invalidate_authority(1)?;
            let was_empty = !state.has_pending_work();
            state.host_route_witness = witness.clone();
            state.native_graphics_evidence = None;
            state.input_parser = parser;
            state.next_native_route_generation = next_native_route_generation;
            state.work.push_back(PendingWork::HostRouteBinding {
                witness,
                generation,
                pixel_authority_epoch,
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

    pub fn is_disposed_handle(&self) -> BindingResult<bool> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        Ok(state.disposed && self.wake_cleanup_complete.load(Ordering::Acquire))
    }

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

    pub fn pixel_surface_capability_handle(&self) -> BindingResult<NativePixelSurfaceCapability> {
        self.ensure_custom_paint_available_handle()?;
        self.pixel_surfaces.capability()
    }

    pub fn pixel_surface_max_resident_bytes_handle(&self) -> BindingResult<u32> {
        self.ensure_pixel_surface_available_handle()?;
        Ok(self.pixel_surfaces.max_resident_bytes())
    }

    pub fn admit_pixel_surface_handle(
        &self,
        request: NativePixelSurfaceRequest,
    ) -> BindingResult<NativePixelSurfaceAdmission> {
        self.ensure_custom_paint_available_handle()?;
        self.pixel_surfaces.admit(request)
    }

    pub fn prepare_replace_pixel_surface_handle(
        &self,
        current: &NativePixelSurfaceReceipt,
        request: NativePixelSurfaceRequest,
    ) -> BindingResult<NativePixelSurfaceAdmission> {
        self.ensure_custom_paint_available_handle()?;
        self.pixel_surfaces.prepare_replace(current, request)
    }

    pub fn commit_pixel_surface_replacement_handle(
        &self,
        current: &NativePixelSurfaceReceipt,
        replacement: &NativePixelSurfaceReceipt,
    ) -> BindingResult<NativePixelSurfaceSwapAcknowledgement> {
        self.ensure_custom_paint_available_handle()?;
        self.pixel_surfaces.commit_replace(current, replacement)
    }

    pub fn cleanup_pixel_surface_handle(
        &self,
        receipt: &NativePixelSurfaceReceipt,
    ) -> BindingResult<NativePixelSurfaceReceipt> {
        self.ensure_pixel_surface_available_handle()?;
        self.pixel_surfaces.cleanup(receipt)
    }

    pub fn abort_pixel_surface_handle(
        &self,
        receipt: &NativePixelSurfaceReceipt,
    ) -> BindingResult<()> {
        self.ensure_pixel_surface_available_handle()?;
        self.pixel_surfaces.abort(receipt)
    }

    fn ensure_pixel_surface_available_handle(&self) -> BindingResult<()> {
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
                .map_err(motion_owner_error)?,
            );
        }
        Ok(owner)
    }

    #[cfg(feature = "napi")]
    pub fn start_motion_handle(
        &self,
        request: NativeMotionStartRequest,
    ) -> BindingResult<Option<NativeMotionStart>> {
        self.ensure_motion_available_handle()?;
        let request = motion_start_request(&request)?;
        let mut owner = self.motion_owner_handle()?;
        owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?
            .start(request)
            .map_err(motion_owner_error)
            .map(|start| start.as_ref().map(project_motion_start))
    }

    #[cfg(feature = "napi")]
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
        Ok(frames.into_iter().map(|frame| project_motion_frame(&frame)).collect())
    }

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

    #[cfg(feature = "napi")]
    pub fn pending_motion_handle(&self) -> BindingResult<usize> {
        self.ensure_motion_available_handle()?;
        let mut owner = self.motion_owner_handle()?;
        Ok(owner
            .as_mut()
            .ok_or_else(|| BindingError::internal("native motion owner was not initialized"))?
            .len())
    }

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
