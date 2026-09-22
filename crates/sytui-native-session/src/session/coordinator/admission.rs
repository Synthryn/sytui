use super::super::{
    AssembledInput, AssembledInputRecord, BindingError, BindingResult, NativePixelSurfaceAdmission,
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

impl NativeSession {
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

pub(in crate::session) fn assemble_input(
    records: Vec<TerminalInputEvent>,
    assembler: &mut TerminalEventAssembler,
) -> BindingResult<Vec<AssembledInputRecord>> {
    let mut events = Vec::new();
    for record in records {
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
                    });
                }
            }
            AssembledInput::Terminal { sequence, event: terminal } => {
                events.push(AssembledInputRecord {
                    sequence: sequence.get(),
                    protocol_event: None,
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
