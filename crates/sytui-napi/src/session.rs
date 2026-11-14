//! Node-API wrapper for the shared native session core.

use napi::bindgen_prelude::{AsyncTask, Task};
use napi_derive::napi;

use super::{
    BindingError, Buffer, CommitAck, CoreNativeSession, Env, Function, NativeAppliedCommit,
    NativeAuthoritySnapshot, NativeCapabilitySnapshot, NativeCommitContext,
    NativeCommitContextDelta, NativeCustomSurfaceRenderOutput, NativeCustomSurfaceRenderRequest,
    NativeEvent, NativeHitTestReceipt, NativeInputAdmission, NativeInputDeadline, NativeInputDrain,
    NativeInputEvent, NativeInputFeedAck, NativeInputTarget, NativeMotionCommitAcknowledgement,
    NativeMotionFrame, NativeMotionStart, NativeMotionStartRequest, NativeOutputChunk,
    NativeOutputProfile, NativeOverlay, NativeResizeAck, NativeStyleStateEvidence,
    NativeTargetBinding, NativeTerminalModes, NativeTerminalObservation, NativeTextSelection, core,
    native_input_deadline, native_output_chunk,
};

/// Host-selected route identity bound to one native graphics probe.
#[derive(Clone, Debug, Eq, PartialEq)]
#[napi(object)]
pub struct NativeHostRouteWitness {
    /// Host-selected route name.
    pub route: String,
    /// Host-owned generation for the selected route.
    pub route_generation: String,
    /// Host-owned epoch for the selected route binding.
    pub epoch: String,
}

/// Native evidence about whether terminal mouse reporting was restored.
///
/// `Unknown` leaves any terminal recovery remedy to the caller; successful
/// disposal does not imply restoration.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[napi(string_enum)]
pub enum NativeMouseModeRestoreStatus {
    /// The native worker confirmed terminal mouse reporting was restored.
    ConfirmedRestored,
    /// The native worker could not confirm restoration; the caller owns recovery.
    Unknown,
}

impl From<core::NativeMouseModeRestoreStatus> for NativeMouseModeRestoreStatus {
    fn from(status: core::NativeMouseModeRestoreStatus) -> Self {
        match status {
            core::NativeMouseModeRestoreStatus::ConfirmedRestored => Self::ConfirmedRestored,
            core::NativeMouseModeRestoreStatus::Unknown => Self::Unknown,
        }
    }
}

/// Non-overlapping Rust worker phase durations for one accepted commit.
///
/// Durations are decimal microsecond strings measured on one Rust monotonic
/// clock; they carry no relation to any JavaScript clock.
#[derive(Clone, Debug, Eq, PartialEq)]
#[napi(object)]
pub struct NativeCompletionReceipt {
    /// Style-state evidence and the accepted mutation batch.
    pub apply_micros: String,
    /// Resolving retained style into the frame's paint list.
    pub style_micros: String,
    /// Layout solve, interaction geometry, and hit regions.
    pub layout_micros: String,
    /// Graphics planning and lowering paint to the composed screen.
    pub composition_micros: String,
    /// Selection overlay and the screen diff against the previous frame.
    pub damage_micros: String,
    /// ANSI encoding and the terminal write.
    pub output_micros: String,
    /// Event, applied-frame, and observable assembly with resident accounting.
    pub receipt_micros: String,
    /// Output-queue waits, publication, and ready signaling.
    pub scheduling_micros: String,
    /// Sum of the eight phases.
    pub total_micros: String,
}

impl From<core::NativeWorkerCompletionReceipt> for NativeCompletionReceipt {
    fn from(receipt: core::NativeWorkerCompletionReceipt) -> Self {
        Self {
            apply_micros: receipt.apply_micros.to_string(),
            style_micros: receipt.style_micros.to_string(),
            layout_micros: receipt.layout_micros.to_string(),
            composition_micros: receipt.composition_micros.to_string(),
            damage_micros: receipt.damage_micros.to_string(),
            output_micros: receipt.output_micros.to_string(),
            receipt_micros: receipt.receipt_micros.to_string(),
            scheduling_micros: receipt.scheduling_micros.to_string(),
            total_micros: receipt.total_micros().to_string(),
        }
    }
}

impl From<NativeHostRouteWitness> for core::NativeHostRouteWitness {
    fn from(witness: NativeHostRouteWitness) -> Self {
        Self {
            route: witness.route,
            route_generation: witness.route_generation,
            epoch: witness.epoch,
        }
    }
}

/// Positive native graphics evidence for the exact bound host route.
///
/// `None` from [`NativeSession::native_vector_graphics_evidence`] means
/// unknown, not an explicit negative proof.
#[derive(Clone, Debug, Eq, PartialEq)]
#[napi(object)]
pub struct NativeVectorGraphicsEvidence {
    /// Exact host-selected route name.
    pub route: String,
    /// Exact host-owned route generation.
    pub route_generation: String,
    /// Exact host-owned route epoch.
    pub epoch: String,
    /// Native probe session generation that produced this proof.
    pub native_session_generation: String,
    /// Native probe route generation that produced this proof.
    pub native_route_generation: String,
    /// Native terminal resize generation that produced this proof.
    pub resize_generation: String,
}

impl From<core::NativeVectorGraphicsEvidence> for NativeVectorGraphicsEvidence {
    fn from(evidence: core::NativeVectorGraphicsEvidence) -> Self {
        Self {
            route: evidence.route,
            route_generation: evidence.route_generation,
            epoch: evidence.epoch,
            native_session_generation: evidence.native_session_generation,
            native_route_generation: evidence.native_route_generation,
            resize_generation: evidence.resize_generation,
        }
    }
}

#[napi]
pub struct NativeSession {
    pub(super) inner: CoreNativeSession,
}

#[doc(hidden)]
pub struct NativeTerminalControlTask {
    completion: core::BindingResult<core::NativeTerminalControlCompletion>,
}

impl NativeTerminalControlTask {
    fn admit_clipboard_write(session: &CoreNativeSession, text: &str) -> Self {
        Self { completion: session.write_clipboard_text_handle(text) }
    }

    fn admit_mouse_mode(session: &CoreNativeSession, operation: &str) -> Self {
        let completion = (|| {
            let enabled = match operation {
                "acquire" => true,
                "release" => false,
                _ => {
                    return Err(core::BindingError::invalid_input(
                        "native mouse mode lease operation is invalid",
                    ));
                }
            };
            session.set_mouse_mode_lease_handle(enabled)
        })();
        Self { completion }
    }
}

impl Task for NativeTerminalControlTask {
    type Output = ();
    type JsValue = ();

    fn compute(&mut self) -> napi::Result<Self::Output> {
        match &self.completion {
            Ok(completion) => completion.wait_until_complete_handle().map_err(Into::into),
            Err(error) => Err(error.clone().into()),
        }
    }

    fn resolve(&mut self, _env: Env, _output: Self::Output) -> napi::Result<Self::JsValue> {
        Ok(())
    }
}

#[doc(hidden)]
pub struct NativePresentationTask {
    completion: core::BindingResult<core::NativePresentationCompletion>,
}

impl Task for NativePresentationTask {
    type Output = ();
    type JsValue = ();

    fn compute(&mut self) -> napi::Result<Self::Output> {
        match &self.completion {
            Ok(completion) => completion.wait_handle().map_err(Into::into),
            Err(error) => Err(error.clone().into()),
        }
    }

    fn resolve(&mut self, _env: Env, _output: Self::Output) -> napi::Result<Self::JsValue> {
        Ok(())
    }
}

impl Default for NativeSession {
    fn default() -> Self {
        Self { inner: CoreNativeSession::new_handle() }
    }
}

#[napi]
#[expect(
    clippy::missing_errors_doc,
    reason = "Node-API adapter methods expose generated napi::Result errors."
)]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Node-API methods own generated Buffer arguments at the host boundary."
)]
impl NativeSession {
    /// Creates an empty native session handle.
    #[napi(constructor)]
    pub fn new() -> Self {
        Self { inner: CoreNativeSession::new_handle() }
    }

    /// Releases the native session after its worker, terminal, lease, and wake
    /// cleanup all complete.
    ///
    /// # Errors
    ///
    /// Returns a binding error when bounded worker or terminal cleanup is not
    /// complete; retry disposal after the reported prerequisite settles.
    #[napi]
    pub fn dispose(&self) -> napi::Result<()> {
        self.inner.dispose_handle().map_err(Into::into)
    }

    /// Reports whether this handle has completed all native disposal cleanup.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read.
    #[napi]
    pub fn is_disposed(&self) -> napi::Result<bool> {
        self.inner.is_disposed_handle().map_err(Into::into)
    }

    /// Reads the native worker's terminal mouse-restoration evidence.
    #[napi]
    pub fn mouse_mode_restore_status(&self) -> NativeMouseModeRestoreStatus {
        self.inner.mouse_mode_restore_status_handle().into()
    }

    /// Arms opt-in completion-phase receipts for commits admitted afterwards.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the session is disposed or its worker is
    /// unavailable.
    #[napi]
    pub fn enable_completion_receipts(&self) -> napi::Result<()> {
        self.inner.enable_completion_receipts_handle().map_err(Into::into)
    }

    /// Reads the retained Rust phase receipt for one completed commit.
    ///
    /// Returns `null` when no receipt is retained for the transaction.
    ///
    /// # Errors
    ///
    /// Returns a binding error when receipts were never armed, the transaction
    /// is malformed, or the session is disposed.
    #[napi]
    pub fn completion_receipt(
        &self,
        transaction: String,
    ) -> napi::Result<Option<NativeCompletionReceipt>> {
        self.inner
            .completion_receipt_handle(&transaction)
            .map(|receipt| receipt.map(Into::into))
            .map_err(Into::into)
    }

    /// Hold semantic commit output until its exact Rust layout is accepted.
    #[napi]
    pub fn defer_presentation(&self) -> napi::Result<()> {
        self.inner.defer_presentation_handle().map_err(Into::into)
    }

    /// Present or discard an exact prepared commit on the native worker.
    #[napi]
    pub fn present_commit(
        &self,
        transaction: String,
        discard: bool,
    ) -> AsyncTask<NativePresentationTask> {
        AsyncTask::new(NativePresentationTask {
            completion: self.inner.present_commit_handle(&transaction, discard),
        })
    }

    /// Accepts a bounded mutation batch without waiting for rendering.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the batch is malformed, over budget, or the session is closed.
    #[napi]
    pub fn commit(&self, bytes: Buffer) -> napi::Result<CommitAck> {
        self.inner.commit_handle(bytes.as_ref()).map_err(Into::into)
    }

    /// Accepts a mutation batch together with its public scene witness.
    /// Execution and output admission happen on the native worker; completed
    /// evidence is returned by `drain_events`.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the batch or scene witness is malformed,
    /// the queue is full, or the session is closed.
    #[expect(
        clippy::allow_attributes,
        reason = "The generated Node-API method needs this compatibility exception."
    )]
    #[allow(
        clippy::too_many_arguments,
        reason = "The Node-API positional signature carries the bounded context and target map."
    )]
    #[napi]
    pub fn commit_with_context(
        &self,
        bytes: Buffer,
        session_generation: String,
        scene_revision: String,
        root_epoch: String,
        columns: u32,
        rows: u32,
        target_bindings: Option<Vec<NativeTargetBinding>>,
        frame: Option<String>,
        overlays: Option<Vec<NativeOverlay>>,
        color_depth: Option<String>,
        no_color: Option<bool>,
        profile: Option<NativeOutputProfile>,
        unicode_profile: Option<String>,
        capability_snapshot: Option<NativeCapabilitySnapshot>,
        style_states: Option<Vec<NativeStyleStateEvidence>>,
        selection: Option<NativeTextSelection>,
        reduced_motion: Option<bool>,
        modes: Option<NativeTerminalModes>,
        full_frame: Option<bool>,
        recovery_of_transaction: Option<String>,
        reveal_focus: Option<bool>,
        dark: Option<bool>,
        hover_capable: Option<bool>,
        delta: Option<NativeCommitContextDelta>,
    ) -> napi::Result<CommitAck> {
        self.inner
            .commit_with_context_handle(
                bytes.as_ref(),
                NativeCommitContext {
                    session_generation,
                    scene_revision,
                    root_epoch,
                    columns,
                    rows,
                    frame,
                    target_bindings,
                    overlays,
                    color_depth,
                    no_color,
                    profile,
                    unicode_profile,
                    capability_snapshot,
                    style_states,
                    selection,
                    reduced_motion,
                    modes,
                    full_frame,
                    recovery_of_transaction,
                    reveal_focus,
                    dark,
                    hover_capable,
                    delta,
                },
            )
            .map_err(Into::into)
    }

    /// Admits one typed style transition and returns its initial frame.
    ///
    /// The returned frame is not active until its owning mutation batch is
    /// accepted by [`Self::commit_motion_frame`]. Reduced or disabled motion
    /// never leaves a deadline behind.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the transition values, timing, or session
    /// owner cannot admit the request.
    #[napi]
    pub fn start_motion(
        &self,
        request: NativeMotionStartRequest,
    ) -> napi::Result<Option<NativeMotionStart>> {
        self.inner.start_motion_handle(request).map_err(Into::into)
    }

    /// Drains due Rust-sampled transition frames.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the session is disposed or a sampled value
    /// violates its compiled property contract.
    #[napi]
    pub fn poll_motion(&self, maximum: u32) -> napi::Result<Vec<NativeMotionFrame>> {
        self.inner.poll_motion_handle(maximum).map_err(Into::into)
    }

    /// Returns the absolute monotonic deadline for the next motion frame.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the session is disposed or unavailable.
    #[napi]
    pub fn next_motion_wake(&self) -> napi::Result<Option<String>> {
        self.inner.next_motion_wake_handle().map_err(Into::into)
    }

    /// Returns the relative delay to the next motion frame deadline.
    #[napi]
    pub fn motion_wake_delay_micros(&self) -> napi::Result<Option<String>> {
        self.inner.motion_wake_delay_micros_handle().map_err(Into::into)
    }

    /// Test-only: advances the frozen engine motion clock by `millis`.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the session state is unavailable.
    #[napi]
    pub fn test_advance_motion_clock(&self, millis: u32) -> napi::Result<()> {
        self.inner.test_advance_motion_clock_handle(millis).map_err(Into::into)
    }

    /// Returns the number of native transitions retained by this session.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the session is disposed or unavailable.
    #[napi]
    pub fn pending_motion(&self) -> napi::Result<u32> {
        self.inner
            .pending_motion_handle()
            .and_then(|count| {
                u32::try_from(count).map_err(|_| {
                    BindingError::internal("native motion owner length exceeds Node-API range")
                })
            })
            .map_err(Into::into)
    }

    /// Settles the exact native commit carrying one sampled frame.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the frame or commit witness is malformed,
    /// stale, or belongs to another session.
    #[napi]
    pub fn commit_motion_frame(
        &self,
        identity: String,
        generation: String,
        sequence: String,
        transaction: String,
        accepted: bool,
    ) -> napi::Result<NativeMotionCommitAcknowledgement> {
        self.inner
            .commit_motion_frame_handle(&identity, &generation, &sequence, &transaction, accepted)
            .map_err(Into::into)
    }

    /// Cancels one transition issue and its pending native wake.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the frame identity or generation is
    /// malformed or stale.
    #[napi]
    pub fn cancel_motion(&self, identity: String, generation: String) -> napi::Result<bool> {
        self.inner.cancel_motion_handle(&identity, &generation).map_err(Into::into)
    }

    /// Measures, wraps, clips, and admits one custom surface through the
    /// native Unicode engine.
    ///
    /// The request contains semantic content only. The returned record is a
    /// native receipt and is intentionally separate from the public scene
    /// snapshot assembled by the host.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the request is malformed, over budget, or
    /// the session is closed.
    #[napi]
    pub fn render_custom_surface(
        &self,
        request: NativeCustomSurfaceRenderRequest,
    ) -> napi::Result<NativeCustomSurfaceRenderOutput> {
        let input = request.into_engine().map_err(napi::Error::from)?;
        self.inner.render_custom_surface_handle(input).map_err(napi::Error::from).and_then(
            |output| {
                core::custom_surface::native_custom_surface_output(output)
                    .map_err(napi::Error::from)
            },
        )
    }

    /// Binds or clears the host-selected route identity for native graphics probes.
    ///
    /// Passing `None` clears the binding. Route fields are validated by the
    /// native session before its probe generation changes.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the witness is malformed or the native
    /// session cannot accept the binding.
    #[napi]
    pub fn bind_host_route_witness(
        &self,
        witness: Option<NativeHostRouteWitness>,
    ) -> napi::Result<bool> {
        self.inner.bind_host_route_witness_handle(witness.map(Into::into)).map_err(Into::into)
    }

    /// Returns current positive native graphics evidence for the bound route.
    ///
    /// Unbound, stale, headless, resized, closed, or otherwise unproven state
    /// returns `None`; native code does not publish a correlated negative proof.
    ///
    /// # Errors
    ///
    /// Returns a binding error when native session state cannot be read.
    #[napi]
    pub fn native_vector_graphics_evidence(
        &self,
    ) -> napi::Result<Option<NativeVectorGraphicsEvidence>> {
        self.inner
            .native_vector_graphics_evidence_handle()
            .map(|evidence| evidence.map(Into::into))
            .map_err(Into::into)
    }

    /// Drains at most the requested number of completed semantic events.
    ///
    /// Each applied witness carries its geometry entries as packed records
    /// (`geometry.packed`): only those that changed since the previously
    /// drained witness (`delta` set), or a full snapshot after a reset or a
    /// viewport, session or epoch change. Hosts apply every drained event in
    /// order.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read.
    #[napi]
    pub fn drain_events(&self, maximum: u32) -> napi::Result<Vec<NativeEvent>> {
        self.inner.drain_events_delta_handle(maximum).map_err(Into::into)
    }

    /// Returns the full frame whose header an event drain delivered, or `None`
    /// once newer drained frames have replaced it.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read.
    #[napi]
    pub fn frame_snapshot(
        &self,
        frame_hash: String,
    ) -> napi::Result<Option<core::NativeFrameSnapshot>> {
        self.inner.frame_snapshot_handle(&frame_hash).map_err(Into::into)
    }

    /// Makes the next event drain carry full geometry snapshots.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read.
    #[napi]
    pub fn reset_host_geometry(&self) -> napi::Result<()> {
        self.inner.reset_host_geometry_handle().map_err(Into::into)
    }

    /// Returns the transaction for the most recently drained commit failure.
    ///
    /// The host uses this one-shot witness to settle the admission that
    /// failed before it could produce a semantic event while preserving later
    /// queued work for recovery.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read or
    /// the session is closed.
    #[napi]
    pub fn failed_commit_transaction(&self) -> napi::Result<Option<String>> {
        self.inner.failed_commit_transaction_handle().map_err(Into::into)
    }

    /// Reports whether the most recently drained commit failure requires a
    /// full-frame recovery before native output can resume.
    ///
    /// The transaction witness returned by `failed_commit_transaction` also
    /// consumes this failure record.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read or
    /// the session is closed.
    #[napi]
    pub fn failed_commit_requires_recovery(&self) -> napi::Result<bool> {
        self.inner.failed_commit_requires_recovery_handle().map_err(Into::into)
    }

    /// Returns the live transaction barrier while native output is
    /// desynchronized without consuming the completed failure witness. Hosts
    /// use this to retain work admitted between the failure wake and recovery.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read or
    /// the session is closed.
    #[napi]
    pub fn output_recovery_transaction(&self) -> napi::Result<Option<String>> {
        self.inner.output_recovery_transaction_handle().map_err(Into::into)
    }

    /// Admits bounded terminal input without invoking JavaScript callbacks.
    ///
    /// # Errors
    ///
    /// Returns a binding error when input exceeds the parser bound or the session is closed.
    #[napi]
    pub fn feed_input(&self, bytes: Buffer) -> napi::Result<u32> {
        self.inner.feed_input_handle(bytes.as_ref()).map_err(Into::into)
    }

    /// Admits bounded terminal input and returns its native admission id with
    /// the event count, so a wake cannot race publication of commit evidence.
    ///
    /// # Errors
    ///
    /// Returns a binding error when input exceeds the parser bound or the
    /// session is closed.
    #[napi]
    pub fn feed_input_with_admission(&self, bytes: Buffer) -> napi::Result<NativeInputFeedAck> {
        self.inner
            .feed_input_with_admission_handle(bytes.as_ref())
            .map(|acknowledgement| NativeInputFeedAck {
                count: acknowledgement.count,
                admission_id: acknowledgement.admission_id,
            })
            .map_err(Into::into)
    }

    /// Returns the Rust-owned pending parser deadline generation.
    #[napi]
    pub fn pending_input_deadline(&self) -> napi::Result<NativeInputDeadline> {
        self.inner.pending_input_deadline_handle().map(native_input_deadline).map_err(Into::into)
    }

    /// Advances one still-current pending parser deadline generation.
    #[napi]
    pub fn advance_input(&self, generation: String) -> napi::Result<NativeInputFeedAck> {
        self.inner
            .advance_input_handle(&generation)
            .map(|acknowledgement| NativeInputFeedAck {
                count: acknowledgement.count,
                admission_id: acknowledgement.admission_id,
            })
            .map_err(Into::into)
    }

    /// Admits one native end-of-input record without invoking JavaScript callbacks.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the session is closed or the native queue is full.
    #[napi]
    pub fn eof(&self) -> napi::Result<NativeInputFeedAck> {
        self.inner
            .eof_handle()
            .map(|acknowledgement| NativeInputFeedAck {
                count: acknowledgement.count,
                admission_id: acknowledgement.admission_id,
            })
            .map_err(Into::into)
    }

    /// Admits one normalized process signal without fabricating terminal bytes.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the signal is unsupported, the session is closed, or the
    /// native queue is full.
    #[napi]
    pub fn signal(&self, signal: String) -> napi::Result<NativeInputFeedAck> {
        self.inner
            .signal_handle(&signal)
            .map(|acknowledgement| NativeInputFeedAck {
                count: acknowledgement.count,
                admission_id: acknowledgement.admission_id,
            })
            .map_err(Into::into)
    }

    /// Admits one bounded host-native IME composition phase.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the phase, cursor, or text is invalid, the session is closed,
    /// or the native queue is full.
    #[napi]
    pub fn composition(
        &self,
        phase: String,
        preedit: String,
        cursor: u32,
    ) -> napi::Result<NativeInputFeedAck> {
        self.inner
            .composition_handle(&phase, preedit, cursor)
            .map(|acknowledgement| NativeInputFeedAck {
                count: acknowledgement.count,
                admission_id: acknowledgement.admission_id,
            })
            .map_err(Into::into)
    }

    /// Drains protocol-encoded terminal events in sequence order.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read.
    #[napi]
    pub fn drain_input_events(&self, maximum: u32) -> napi::Result<Buffer> {
        self.inner.drain_input_events_handle(maximum).map(Buffer::from).map_err(Into::into)
    }

    /// Drains input bytes together with the native admission watermark for
    /// every event, preserving mixed input and resize order.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the drain limit is invalid or the session
    /// is closed.
    #[napi]
    pub fn drain_input_events_with_provenance(
        &self,
        maximum: u32,
    ) -> napi::Result<NativeInputDrain> {
        self.inner
            .drain_input_events_with_provenance_handle(maximum)
            .map(|drain| NativeInputDrain {
                bytes: Buffer::from(drain.bytes),
                admissions: drain
                    .admissions
                    .into_iter()
                    .map(|admission| NativeInputAdmission {
                        sequence: admission.sequence,
                        admission_id: admission.admission_id,
                        transaction: admission.transaction,
                        scene_revision: admission.scene_revision,
                        root_epoch: admission.root_epoch,
                    })
                    .collect(),
                events: drain
                    .events
                    .into_iter()
                    .map(|event| NativeInputEvent {
                        sequence: event.sequence,
                        route_generation: event.route_generation,
                        input_offset: event.input_offset,
                        kind: event.kind,
                        target: event.target.map(|target| NativeInputTarget {
                            session: target.session,
                            node: target.node,
                            generation: target.generation,
                        }),
                        hit_test_present: event.hit_test_present,
                        hit_test: event.hit_test,
                        pointer_id: event.pointer_id,
                        key: event.key,
                        modifiers: event.modifiers,
                        event_type: event.event_type,
                        shifted_key: event.shifted_key,
                        base_layout_key: event.base_layout_key,
                        text: event.text,
                        action: event.action,
                        button: event.button,
                        column: event.column,
                        row: event.row,
                        delta: event.delta,
                        delta_column: event.delta_column,
                        focused: event.focused,
                        reply_kind: event.reply_kind,
                        command: event.command,
                        payload: event.payload,
                        control_kind: event.control_kind,
                        recognized: event.recognized,
                        columns: event.columns,
                        rows: event.rows,
                        signal: event.signal,
                        composition: event.composition,
                        preedit: event.preedit,
                        composition_cursor: event.composition_cursor,
                        error_code: event.error_code,
                        error_class: event.error_class,
                        terminal_outcome: event.terminal_outcome,
                        retryability: event.retryability,
                        expected: event.expected,
                        received: event.received,
                        remedy: event.remedy,
                    })
                    .collect(),
            })
            .map_err(Into::into)
    }

    /// Returns the number of terminal events waiting for the host.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native queue state cannot be read.
    #[napi]
    pub fn pending_input_events(&self) -> napi::Result<u32> {
        self.inner
            .pending_input_events_handle()
            .and_then(|count| {
                u32::try_from(count).map_err(|_| {
                    BindingError::internal("input event queue length exceeds Node-API range")
                })
            })
            .map_err(Into::into)
    }

    /// Admits a bounded terminal resize and queues its semantic event.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the dimensions are invalid or the session is closed.
    #[napi]
    pub fn resize(&self, columns: u32, rows: u32) -> napi::Result<NativeResizeAck> {
        self.inner.resize_handle(columns, rows).map_err(Into::into)
    }

    /// Drains at most the requested number of encoded terminal bytes.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native output state cannot be read.
    #[napi]
    pub fn drain_output(&self, maximum: u32) -> napi::Result<Buffer> {
        self.inner.drain_output_handle(maximum).map(Buffer::from).map_err(Into::into)
    }

    /// Peeks at the next commit-framed output record without consuming it.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session is disposed, its
    /// output is desynchronized, or the record metadata cannot be represented
    /// by the Node-API integer range.
    #[napi]
    pub fn peek_output_with_provenance(&self) -> napi::Result<Option<NativeOutputChunk>> {
        self.inner
            .peek_output_with_provenance_handle()
            .map(|chunk| chunk.map(native_output_chunk))
            .map_err(Into::into)
    }

    /// Drains bytes only from the next commit-framed output record.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session is disposed, its
    /// output is desynchronized, or the requested range is invalid.
    #[napi]
    pub fn drain_output_with_provenance(
        &self,
        maximum: u32,
    ) -> napi::Result<Option<NativeOutputChunk>> {
        self.inner
            .drain_output_with_provenance_handle(maximum)
            .map(|chunk| chunk.map(native_output_chunk))
            .map_err(Into::into)
    }

    /// Reports encoded output waiting for the terminal adapter.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native queue state cannot be read.
    #[napi]
    pub fn pending_output(&self) -> napi::Result<u32> {
        self.inner
            .pending_output_handle()
            .and_then(|count| {
                u32::try_from(count).map_err(|_| {
                    BindingError::internal("terminal output queue length exceeds Node-API range")
                })
            })
            .map_err(Into::into)
    }

    /// Returns the most recently assembled frame revision, if any.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read.
    #[napi]
    pub fn last_frame_revision(&self) -> napi::Result<Option<String>> {
        self.inner
            .last_frame_revision_handle()
            .map(|revision| revision.map(|value| value.to_string()))
            .map_err(Into::into)
    }

    /// Returns the non-fatal warnings of the most recently assembled frame.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read.
    #[napi]
    pub fn last_frame_warnings(&self) -> napi::Result<Vec<core::NativeFrameWarning>> {
        self.inner.last_frame_warnings_handle().map_err(Into::into)
    }

    /// Returns the most recently applied commit witness, if any.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read.
    #[napi]
    pub fn last_applied_commit(&self) -> napi::Result<Option<NativeAppliedCommit>> {
        self.inner.last_applied_commit_handle().map_err(Into::into)
    }

    /// Returns the transaction of the retained applied commit without marshalling its frame.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read.
    #[napi]
    pub fn last_applied_commit_transaction(&self) -> napi::Result<Option<String>> {
        self.inner.last_applied_commit_transaction_handle().map_err(Into::into)
    }

    /// Returns a counter that changes whenever the applied commit witness changes.
    ///
    /// Hosts compare it to skip re-reading an unchanged (and large) witness.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read.
    #[napi]
    pub fn last_applied_commit_epoch(&self) -> napi::Result<i64> {
        self.inner
            .last_applied_commit_epoch_handle()
            .map(|epoch| i64::try_from(epoch).unwrap_or(i64::MAX))
            .map_err(Into::into)
    }

    /// Returns one terminal sample stamped with its current native session, route and resize generations.
    ///
    /// Headless sessions return a headless observation without color proof;
    /// physical sessions return the platform-owned color depth instead of an ambient host hint.
    #[napi]
    pub fn terminal_observation(&self) -> napi::Result<Option<NativeTerminalObservation>> {
        self.inner.terminal_observation_handle().map_err(Into::into)
    }

    /// Acquires or releases the worker-owned mouse reporting lease. Native admission captures
    /// the current input-parser generation atomically with queueing. The returned promise resolves
    /// only after the worker writes and flushes the terminal command, and rejects on admission or
    /// write failure.
    #[napi]
    pub fn set_mouse_mode_lease(&self, operation: String) -> AsyncTask<NativeTerminalControlTask> {
        AsyncTask::new(NativeTerminalControlTask::admit_mouse_mode(&self.inner, &operation))
    }

    /// Writes `text` to the system clipboard with OSC 52 on the worker that
    /// writes frames, so it never interleaves with one. The promise resolves after
    /// the sequence is written; terminals send no acceptance reply.
    #[napi]
    pub fn write_clipboard_text(&self, text: String) -> AsyncTask<NativeTerminalControlTask> {
        AsyncTask::new(NativeTerminalControlTask::admit_clipboard_write(&self.inner, &text))
    }

    /// Resolves one terminal cell through the current Rust-owned hit-test map.
    ///
    /// `pointer_id` is optional for an uncaptured query and uses the native
    /// capture state when supplied.
    #[napi]
    pub fn hit_test(
        &self,
        column: u32,
        row: u32,
        pointer_id: Option<String>,
    ) -> napi::Result<Option<NativeHitTestReceipt>> {
        self.inner.hit_test_handle(column, row, pointer_id.as_deref()).map_err(Into::into)
    }

    /// Resolves a structural source-map caret candidate from a full hit receipt.
    #[napi]
    pub fn input_caret_at(
        &self,
        query: crate::NativeInputCaretQuery,
    ) -> napi::Result<Option<crate::NativeInputCaretCandidate>> {
        self.inner.input_caret_at_handle(&query).map_err(Into::into)
    }

    /// Selects the one node whose style producers are captured, or disables
    /// capture with `null`. Capture is opt-in, bounded, redacted, and starts at
    /// the node's next class lowering.
    ///
    /// # Errors
    ///
    /// Returns an error for malformed identifiers or after disposal.
    #[napi]
    pub fn select_style_inspection(&self, target: Option<NativeInputTarget>) -> napi::Result<()> {
        self.inner.select_style_inspection_handle(target.as_ref()).map_err(Into::into)
    }

    /// Reads the selected node's published style producer evidence for the
    /// exact publication named by the query. Stale, foreign, unselected,
    /// evicted, and closed requests return an explicit refusal.
    ///
    /// # Errors
    ///
    /// Returns an error for malformed identifiers.
    #[napi]
    pub fn read_style_inspection(
        &self,
        query: crate::NativeStyleInspectionQuery,
    ) -> napi::Result<crate::NativeStyleInspectionRead> {
        self.inner.read_style_inspection_handle(&query).map_err(Into::into)
    }

    /// Arms or disarms frame-producer inspection for commits admitted afterwards.
    /// Observation is opt-in, bounded, redacted, and never retroactive; a
    /// disarmed session reads no clock and scans no frame.
    ///
    /// # Errors
    ///
    /// Returns an error after disposal.
    #[napi]
    pub fn enable_frame_inspection(&self, enabled: bool) -> napi::Result<()> {
        self.inner.enable_frame_inspection_handle(enabled).map_err(Into::into)
    }

    /// Reads the frame-producer counts published for the exact commit named by
    /// the query. Stale, disabled, unpublished, evicted, and closed requests
    /// return an explicit refusal.
    ///
    /// # Errors
    ///
    /// Returns an error for malformed identifiers.
    #[napi]
    pub fn read_frame_inspection(
        &self,
        query: crate::NativeFrameInspectionQuery,
    ) -> napi::Result<crate::NativeFrameInspectionRead> {
        self.inner.read_frame_inspection_handle(&query).map_err(Into::into)
    }

    /// Returns the latest bounded Rust-owned retained-tree and interaction
    /// observables without exposing the mutable engine handle.
    ///
    /// # Errors
    ///
    /// Returns an error after disposal or when the native session state lock
    /// is poisoned.
    #[napi]
    pub fn snapshot(&self) -> napi::Result<Option<NativeAuthoritySnapshot>> {
        self.inner.authority_snapshot_handle().map_err(Into::into)
    }

    /// Returns the number of empty-to-nonempty queue wake transitions.
    #[napi]
    pub fn wake_count(&self) -> i64 {
        i64::try_from(self.inner.wake_count_handle()).unwrap_or(i64::MAX)
    }

    /// Reports the number of semantic events waiting for the host.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native queue state cannot be read.
    #[napi]
    pub fn pending_events(&self) -> napi::Result<u32> {
        self.inner
            .pending_events_handle()
            .and_then(|count| {
                u32::try_from(count).map_err(|_| {
                    BindingError::internal("event queue length exceeds Node-API range")
                })
            })
            .map_err(Into::into)
    }

    /// Reports the number of commit completions ready for bounded draining.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read or
    /// the ready queue length exceeds the Node-API range.
    #[napi]
    pub fn pending_ready_events(&self) -> napi::Result<u32> {
        self.inner
            .pending_ready_events_handle()
            .and_then(|count| {
                u32::try_from(count).map_err(|_| {
                    BindingError::internal("ready event queue length exceeds Node-API range")
                })
            })
            .map_err(Into::into)
    }

    /// Waits for the exact commit transaction to become drainable, using the
    /// native worker condition variable and a bounded monotonic deadline.
    /// This compatibility method is intentionally synchronous; production
    /// hosts use the wake-driven asynchronous scheduler instead.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the transaction is malformed or the native
    /// session state cannot be read.
    #[napi]
    pub fn wait_for_commit(&self, transaction: String) -> napi::Result<bool> {
        self.inner.wait_for_commit_handle(&transaction).map_err(Into::into)
    }

    /// Reports the number of input completions ready for bounded draining.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read or
    /// the ready queue length exceeds the Node-API range.
    #[napi]
    pub fn pending_ready_input_events(&self) -> napi::Result<u32> {
        self.inner
            .pending_ready_input_events_handle()
            .and_then(|count| {
                u32::try_from(count).map_err(|_| {
                    BindingError::internal("ready input queue length exceeds Node-API range")
                })
            })
            .map_err(Into::into)
    }

    /// Installs or clears the payload-free event-loop wake handler.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the handler cannot be registered.
    #[napi]
    pub fn set_wake_handler(&self, function: Option<Function<'_, (), ()>>) -> napi::Result<()> {
        self.inner.set_wake_handler_handle(function)
    }
}

#[cfg(test)]
mod tests {
    use super::{
        NativeHostRouteWitness, NativeMouseModeRestoreStatus, NativeSession,
        NativeTerminalControlTask, NativeVectorGraphicsEvidence, Task, core,
    };

    #[test]
    fn graphics_evidence_projection_preserves_route_and_native_generations() {
        let evidence = NativeVectorGraphicsEvidence::from(core::NativeVectorGraphicsEvidence {
            route: String::from("kitty"),
            route_generation: String::from("host-generation-7"),
            epoch: String::from("host-epoch-4"),
            native_session_generation: String::from("12"),
            native_route_generation: String::from("native-graphics-3"),
            resize_generation: String::from("5"),
        });

        assert_eq!(
            evidence,
            NativeVectorGraphicsEvidence {
                route: String::from("kitty"),
                route_generation: String::from("host-generation-7"),
                epoch: String::from("host-epoch-4"),
                native_session_generation: String::from("12"),
                native_route_generation: String::from("native-graphics-3"),
                resize_generation: String::from("5"),
            }
        );
    }

    #[test]
    fn host_route_witness_projection_preserves_exact_host_fields() {
        let witness = core::NativeHostRouteWitness::from(NativeHostRouteWitness {
            route: String::from("kitty"),
            route_generation: String::from("host-generation-a"),
            epoch: String::from("host-epoch-a"),
        });

        assert_eq!(
            witness,
            core::NativeHostRouteWitness {
                route: String::from("kitty"),
                route_generation: String::from("host-generation-a"),
                epoch: String::from("host-epoch-a"),
            }
        );
    }

    #[test]
    fn headless_graphics_evidence_remains_unknown_before_and_after_close() {
        let session = NativeSession { inner: core::NativeSession::new_headless_handle() };

        assert_eq!(session.native_vector_graphics_evidence().expect("unknown evidence"), None);
        session.dispose().expect("dispose headless session");
        assert_eq!(session.native_vector_graphics_evidence().expect("closed evidence"), None);
    }

    #[test]
    fn mouse_mode_task_rejects_headless_and_invalid_operations_asynchronously() {
        let session = core::NativeSession::new_headless_handle();
        let mut physical_guard = NativeTerminalControlTask::admit_mouse_mode(&session, "acquire");
        let error = Task::compute(&mut physical_guard).expect_err("headless lease rejects");
        assert!(error.to_string().contains("requires a physical terminal"));
        assert_eq!(
            NativeMouseModeRestoreStatus::from(session.mouse_mode_restore_status_handle()),
            NativeMouseModeRestoreStatus::Unknown,
        );

        let mut invalid_operation = NativeTerminalControlTask::admit_mouse_mode(&session, "toggle");
        let error = Task::compute(&mut invalid_operation).expect_err("unknown operation rejects");
        assert!(error.to_string().contains("operation is invalid"));
        session.dispose_handle().expect("dispose headless session");
    }

    #[test]
    fn mouse_restore_status_projection_preserves_native_variants() {
        assert_eq!(
            NativeMouseModeRestoreStatus::from(
                core::NativeMouseModeRestoreStatus::ConfirmedRestored
            ),
            NativeMouseModeRestoreStatus::ConfirmedRestored,
        );
        assert_eq!(
            NativeMouseModeRestoreStatus::from(core::NativeMouseModeRestoreStatus::Unknown),
            NativeMouseModeRestoreStatus::Unknown,
        );
    }

    #[test]
    fn native_mouse_restore_status_remains_queryable_after_disposal() {
        let session = NativeSession { inner: core::NativeSession::new_headless_handle() };

        assert_eq!(session.mouse_mode_restore_status(), NativeMouseModeRestoreStatus::Unknown);
        session.dispose().expect("dispose headless session");
        assert_eq!(
            session.mouse_mode_restore_status(),
            NativeMouseModeRestoreStatus::from(session.inner.mouse_mode_restore_status_handle()),
        );
    }

    #[test]
    fn host_route_witness_binding_rebinds_unbinds_and_rejects_malformed_values() {
        let session = NativeSession { inner: core::NativeSession::new_headless_handle() };
        let route_a = NativeHostRouteWitness {
            route: String::from("kitty"),
            route_generation: String::from("host-generation-a"),
            epoch: String::from("host-epoch-a"),
        };
        let route_b = NativeHostRouteWitness {
            route: String::from("kitty"),
            route_generation: String::from("host-generation-b"),
            epoch: String::from("host-epoch-b"),
        };

        assert!(session.bind_host_route_witness(Some(route_a.clone())).expect("bind route A"));
        assert!(
            !session.bind_host_route_witness(Some(route_a)).expect("repeated route A is unchanged")
        );
        assert!(session.bind_host_route_witness(Some(route_b)).expect("rebind route B"));
        assert!(session.bind_host_route_witness(None).expect("unbind route"));

        let malformed = NativeHostRouteWitness {
            route: String::new(),
            route_generation: String::from("host-generation-c"),
            epoch: String::from("host-epoch-c"),
        };
        assert!(session.bind_host_route_witness(Some(malformed)).is_err());
        assert_eq!(session.native_vector_graphics_evidence().expect("unknown evidence"), None);
        session.dispose().expect("dispose headless session");
    }
}
