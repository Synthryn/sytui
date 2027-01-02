//! Node-API wrapper for the shared native session core.

use std::time::Duration;

use napi::bindgen_prelude::Object;
use napi_derive::napi;

use super::{
    BindingError, Buffer, CommitAck, CoreNativeSession, Env, Function, NativeAppliedCommit,
    NativeAuthoritySnapshot, NativeCapabilitySnapshot, NativeCommitContext,
    NativeCommitContextDelta, NativeCustomSurfaceRenderOutput, NativeCustomSurfaceRenderRequest,
    NativeEvent, NativeHitTestReceipt, NativeInputAdmission, NativeInputDeadline, NativeInputDrain,
    NativeInputEvent, NativeInputFeedAck, NativeInputTarget, NativeMotionCommitAcknowledgement,
    NativeMotionFrame, NativeMotionStart, NativeMotionStartRequest, NativeOutputChunk,
    NativeOutputProfile, NativeOverlay, NativeResizeAck, NativeScrollInput,
    NativeStyleStateEvidence, NativeTargetBinding, NativeTerminalModes, NativeTerminalObservation,
    NativeTextSelection, core, native_input_deadline, native_output_chunk,
};

mod evidence;
mod input;
mod inspection;
mod motion;
mod output;
mod waiter;
pub use evidence::*;

/// One native session: the retained engine, its terminal and its worker.
#[napi]
#[expect(
    missing_debug_implementations,
    reason = "a field holds a trait object or foreign handle without Debug"
)]
pub struct NativeSession {
    pub(super) inner: CoreNativeSession,
    presentations: waiter::Waiter,
    controls: waiter::Waiter,
}

impl NativeSession {
    pub(crate) fn wrap(inner: CoreNativeSession) -> Self {
        Self {
            inner,
            presentations: waiter::Waiter::default(),
            controls: waiter::Waiter::default(),
        }
    }
}

struct NativeTerminalControlTask {
    completion: core::BindingResult<core::NativeTerminalControlCompletion>,
}

impl NativeTerminalControlTask {
    fn admit_mode_replay(session: &CoreNativeSession, resized: bool) -> Self {
        Self { completion: session.replay_terminal_modes_handle(resized) }
    }

    fn admit_split_footer(session: &CoreNativeSession, operation: core::SplitFooterOp) -> Self {
        Self { completion: session.split_footer_handle(operation) }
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

impl NativeTerminalControlTask {
    fn wait(&self) -> napi::Result<()> {
        match &self.completion {
            Ok(completion) => completion.wait_until_complete_handle().map_err(Into::into),
            Err(error) => Err(error.clone().into()),
        }
    }
}

#[derive(Debug)]
struct NativePresentationTask {
    completion: core::BindingResult<core::NativePresentationCompletion>,
}

impl NativePresentationTask {
    fn wait(&self) -> napi::Result<()> {
        match &self.completion {
            Ok(completion) => completion.wait_handle().map_err(Into::into),
            Err(error) => Err(error.clone().into()),
        }
    }
}

impl Default for NativeSession {
    fn default() -> Self {
        Self::wrap(CoreNativeSession::new_handle())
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
#[expect(
    clippy::too_many_arguments,
    reason = "The Node-API positional commit signature carries the bounded context and target map."
)]
impl NativeSession {
    /// Creates an empty native session handle.
    #[napi(constructor, catch_unwind)]
    #[must_use]
    pub fn new() -> Self {
        Self::wrap(CoreNativeSession::new_handle())
    }

    /// Releases the native session after its worker, terminal, lease, and wake
    /// cleanup all complete.
    ///
    /// # Errors
    ///
    /// Returns a binding error when bounded worker or terminal cleanup is not
    /// complete; retry disposal after the reported prerequisite settles. With
    /// `wait_ms` it says so after about that long.
    #[napi(catch_unwind)]
    pub fn dispose(&self, wait_ms: Option<u32>) -> napi::Result<()> {
        match wait_ms {
            Some(wait) => self.inner.dispose_within_handle(Duration::from_millis(wait.into())),
            None => self.inner.dispose_handle(),
        }
        .map_err(Into::into)
    }

    /// Reports whether this handle has completed all native disposal cleanup.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read.
    #[napi(catch_unwind)]
    pub fn is_disposed(&self) -> napi::Result<bool> {
        self.inner.is_disposed_handle().map_err(Into::into)
    }

    /// Reads the native worker's terminal mouse-restoration evidence.
    #[napi(catch_unwind)]
    pub fn mouse_mode_restore_status(&self) -> NativeMouseModeRestoreStatus {
        self.inner.mouse_mode_restore_status_handle().into()
    }

    /// Arms opt-in completion-phase receipts for commits admitted afterwards.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the session is disposed or its worker is
    /// unavailable.
    #[napi(catch_unwind)]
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
    #[napi(catch_unwind)]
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
    #[napi(catch_unwind)]
    pub fn defer_presentation(&self) -> napi::Result<()> {
        self.inner.defer_presentation_handle().map_err(Into::into)
    }

    /// Present or discard an exact prepared commit on the native worker.
    #[napi(catch_unwind)]
    pub fn present_commit<'env>(
        &self,
        env: &'env Env,
        transaction: String,
        discard: bool,
    ) -> napi::Result<Object<'env>> {
        let task = NativePresentationTask {
            completion: self.inner.present_commit_handle(&transaction, discard),
        };
        self.presentations.promise(env, move || task.wait())
    }

    /// Accepts a bounded mutation batch without waiting for rendering.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the batch is malformed, over budget, or the session is closed.
    #[napi(catch_unwind)]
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
    #[napi(catch_unwind)]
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
        scroll: Option<NativeScrollInput>,
        dark: Option<bool>,
        hover_capable: Option<bool>,
        delta: Option<NativeCommitContextDelta>,
        contrast: Option<String>,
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
                    contrast,
                    modes,
                    full_frame,
                    recovery_of_transaction,
                    reveal_focus,
                    scroll,
                    dark,
                    hover_capable,
                    delta,
                },
            )
            .map_err(Into::into)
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
    #[napi(catch_unwind)]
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
    #[napi(catch_unwind)]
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
    #[napi(catch_unwind)]
    pub fn drain_events(&self, maximum: u32) -> napi::Result<Vec<NativeEvent>> {
        self.inner.drain_events_delta_handle(maximum).map_err(Into::into)
    }

    /// Returns the full frame whose header an event drain delivered, or `None`
    /// once newer drained frames have replaced it.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read.
    #[napi(catch_unwind)]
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
    #[napi(catch_unwind)]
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
    #[napi(catch_unwind)]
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
    #[napi(catch_unwind)]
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
    #[napi(catch_unwind)]
    pub fn output_recovery_transaction(&self) -> napi::Result<Option<String>> {
        self.inner.output_recovery_transaction_handle().map_err(Into::into)
    }

    /// Returns the most recently assembled frame revision, if any.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read.
    #[napi(catch_unwind)]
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
    #[napi(catch_unwind)]
    pub fn last_frame_warnings(&self) -> napi::Result<Vec<core::NativeFrameWarning>> {
        self.inner.last_frame_warnings_handle().map_err(Into::into)
    }

    /// Returns the most recently applied commit witness, if any.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read.
    #[napi(catch_unwind)]
    pub fn last_applied_commit(&self) -> napi::Result<Option<NativeAppliedCommit>> {
        self.inner.last_applied_commit_handle().map_err(Into::into)
    }

    /// Returns which commit was applied last without marshalling its frame.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read.
    #[napi(catch_unwind)]
    pub fn last_applied_commit_witness(
        &self,
    ) -> napi::Result<Option<core::NativeStyleInspectionWitness>> {
        self.inner.last_applied_commit_witness_handle().map_err(Into::into)
    }

    /// Returns a counter that changes whenever the applied commit witness changes.
    ///
    /// Hosts compare it to skip re-reading an unchanged (and large) witness.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read.
    #[napi(catch_unwind)]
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
    #[napi(catch_unwind)]
    pub fn terminal_observation(&self) -> napi::Result<Option<NativeTerminalObservation>> {
        self.inner.terminal_observation_handle().map_err(Into::into)
    }

    /// Acquires or releases the worker-owned mouse reporting lease. Native admission captures
    /// the current input-parser generation atomically with queueing. The returned promise resolves
    /// only after the worker writes and flushes the terminal command, and rejects on admission or
    /// write failure.
    #[napi(catch_unwind)]
    pub fn set_mouse_mode_lease<'env>(
        &self,
        env: &'env Env,
        operation: String,
    ) -> napi::Result<Object<'env>> {
        self.settle(env, NativeTerminalControlTask::admit_mouse_mode(&self.inner, &operation))
    }

    /// Writes one complete control sequence, such as an OSC 52 clipboard write or a
    /// notification already wrapped for the terminal's route, on the worker that
    /// writes frames, so it never interleaves with one. The promise resolves after
    /// the sequence is written; terminals send no acceptance reply.
    ///
    /// # Errors
    ///
    /// Throws when the session does not take the sequence, so the caller knows at once whether
    /// what it writes next would overtake it.
    #[napi(catch_unwind)]
    pub fn write_terminal_sequence<'env>(
        &self,
        env: &'env Env,
        sequence: Buffer,
    ) -> napi::Result<Object<'env>> {
        let completion = self.inner.write_terminal_sequence_handle(&sequence)?;
        self.settle(env, NativeTerminalControlTask { completion: Ok(completion) })
    }

    /// Restores the terminal modes this session owns for job-control suspend and returns once
    /// they are restored. It blocks: a SIGTSTP handler must finish before the process stops. Once
    /// the worker has taken the command, the wait lasts until the terminal reads again or closes.
    ///
    /// # Errors
    ///
    /// Fails when the terminal cannot be restored or the session cannot accept the command. A
    /// suspend still queued at the deadline is taken back, so the caller keeps running and calls
    /// `resume_terminal`.
    #[napi(catch_unwind)]
    pub fn suspend_terminal(&self) -> napi::Result<()> {
        let completion = self.inner.suspend_terminal_handle(true)?;
        completion
            .wait_handle()
            .or_else(|error| {
                if self.inner.withdraw_suspend_handle()? {
                    Err(error)
                } else {
                    // The worker already has it: the terminal is being given back.
                    completion.wait_until_complete_handle()
                }
            })
            .map_err(Into::into)
    }

    /// Takes the terminal modes back after job-control suspend and returns once they are held.
    ///
    /// # Errors
    ///
    /// Fails when the terminal modes cannot be reacquired.
    #[napi(catch_unwind)]
    pub fn resume_terminal(&self) -> napi::Result<()> {
        self.inner.suspend_terminal_handle(false)?.wait_until_complete_handle().map_err(Into::into)
    }

    /// Says every held terminal mode again and forgets what the screen shows; the promise resolves
    /// once the bytes are written. The caller sends a complete frame next. A terminal that was only
    /// `resized`, to a size it had before, still has the split footer.
    #[napi(catch_unwind)]
    pub fn replay_terminal_modes<'env>(
        &self,
        env: &'env Env,
        resized: bool,
    ) -> napi::Result<Object<'env>> {
        self.settle(env, NativeTerminalControlTask::admit_mode_replay(&self.inner, resized))
    }

    /// Set the split-footer height; the promise resolves once the terminal bytes are written.
    #[napi(catch_unwind)]
    pub fn set_footer_rows<'env>(&self, env: &'env Env, rows: u32) -> napi::Result<Object<'env>> {
        let rows = u16::try_from(rows).unwrap_or(u16::MAX);
        self.split_footer(env, core::SplitFooterOp::SetRows(rows))
    }

    /// Append rows above the split footer. `ticket`, higher than those before, is what
    /// `wrote_above` is asked with. `footer_rows` and `transaction` go with the rows of views held out
    /// of a frame, the last one with that transaction: the footer gets that height and is drawn in the
    /// same write.
    #[napi(catch_unwind)]
    pub fn write_above<'env>(
        &self,
        env: &'env Env,
        rows: Vec<String>,
        ticket: Option<u32>,
        footer_rows: Option<u32>,
        transaction: Option<String>,
    ) -> napi::Result<Object<'env>> {
        let hand_over = footer_rows
            .zip(transaction)
            .map(|(rows, transaction)| {
                let transaction = transaction.parse().map_err(|_| {
                    napi::Error::new(napi::Status::InvalidArg, "the transaction is not a number")
                })?;
                let footer_rows = u16::try_from(rows).unwrap_or(u16::MAX);
                Ok::<_, napi::Error>(core::HandOver { footer_rows, transaction })
            })
            .transpose()?;
        self.split_footer(env, core::SplitFooterOp::WriteAbove { rows, ticket, hand_over })
    }

    /// Whether the terminal took the rows of the `write_above` that was given `ticket`, also after
    /// the session was disposed: a process that exits hears no promise any more.
    #[napi(catch_unwind)]
    pub fn wrote_above(&self, ticket: u32) -> bool {
        self.inner.wrote_above_handle(ticket)
    }

    /// The app is closing: rows still to be written above the split footer go out without the
    /// answers of the terminal they wait for.
    #[napi(catch_unwind)]
    pub fn end_footer_answers(&self) {
        self.inner.end_footer_answers_handle();
    }

    /// Lay the rows above the split footer out again, such as after a width change: `replaced`
    /// rows are swapped for `rows` from `kept` on, or everything is written again when they no
    /// longer fit on screen.
    #[napi(catch_unwind)]
    pub fn rewrite_above<'env>(
        &self,
        env: &'env Env,
        replaced: Option<Vec<String>>,
        rows: Vec<String>,
        kept: u32,
    ) -> napi::Result<Object<'env>> {
        let kept = kept as usize;
        self.split_footer(env, core::SplitFooterOp::RewriteAbove { replaced, rows, kept })
    }

    /// Clear the screen and scrollback of a split-footer terminal.
    #[napi(catch_unwind)]
    pub fn clear_scrollback<'env>(&self, env: &'env Env) -> napi::Result<Object<'env>> {
        self.split_footer(env, core::SplitFooterOp::ClearScrollback)
    }
}

impl NativeSession {
    fn settle<'env>(
        &self,
        env: &'env Env,
        task: NativeTerminalControlTask,
    ) -> napi::Result<Object<'env>> {
        self.controls.promise(env, move || task.wait())
    }

    fn split_footer<'env>(
        &self,
        env: &'env Env,
        operation: core::SplitFooterOp,
    ) -> napi::Result<Object<'env>> {
        self.settle(env, NativeTerminalControlTask::admit_split_footer(&self.inner, operation))
    }
}

#[cfg(test)]
mod tests;
