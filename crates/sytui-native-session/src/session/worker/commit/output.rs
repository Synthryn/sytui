//! Writing a committed frame to the terminal, with warnings and slow-frame logging.

use super::{
    Arc, AtomicBool, BindingError, CommittedFrameError, Condvar, DEFAULT_OUTPUT_BYTES,
    KittyFrameEnvelope, Mutex, NativeWorkerCompletionReceipt, SessionState, WakeNotifier,
    WorkerOutcome, WorkerRuntime, publish_output_failure, publish_worker_outcome,
    refresh_native_graphics_evidence,
};

pub(super) fn frame_warnings(
    frame: &sytui_engine::CommittedFrame,
) -> Vec<crate::NativeFrameWarning> {
    frame
        .warnings()
        .iter()
        .map(|warning| crate::NativeFrameWarning {
            code: warning.code().to_owned(),
            source_order: warning.source_order().to_string(),
            message: warning.message().to_owned(),
        })
        .collect()
}

#[derive(Clone, Copy)]
pub(crate) struct CommitOutputContext {
    pub(crate) full_frame: bool,
    pub(crate) transaction: u64,
    pub(crate) resident_bytes: usize,
    pub(crate) cursor_requires_physical_proof: bool,
}

/// Write the frame to the terminal; also returns the byte count a complete cell write must
/// report.
fn submit_frame(
    runtime: &mut WorkerRuntime,
    frame: &sytui_engine::CommittedFrame,
    cancel: &Arc<AtomicBool>,
    context: CommitOutputContext,
) -> (Result<sytui_terminal::WriteReceipt, CommittedFrameError>, Option<usize>) {
    #[cfg(test)]
    let force_failure = runtime.should_fail_output();
    #[cfg(not(test))]
    let force_failure = false;
    if force_failure {
        (
            Err(CommittedFrameError::Output(BindingError::invalid_state(
                "native terminal output made partial progress",
            ))),
            None,
        )
    } else if frame.graphics().is_empty() && !runtime.terminal.has_graphics_state() {
        let envelope = KittyFrameEnvelope::new(frame.ansi().bytes().to_vec());
        let maximum_writes = envelope.len().max(1);
        (
            runtime
                .terminal
                .write_frame_envelope(&envelope, None, maximum_writes, cancel)
                .map_err(CommittedFrameError::Output),
            Some(envelope.len()),
        )
    } else {
        (
            runtime.terminal.write_committed_graphics_frame_checked(
                frame.ansi().bytes(),
                Some(frame.graphics()),
                Some(frame.screen()),
                DEFAULT_OUTPUT_BYTES,
                cancel,
                context.cursor_requires_physical_proof,
            ),
            None,
        )
    }
}

pub(crate) fn write_commit_output(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    frame: &sytui_engine::CommittedFrame,
    cancel: &Arc<AtomicBool>,
    context: CommitOutputContext,
) -> Result<Vec<u8>, BindingError> {
    let (write_result, expected_bytes) = submit_frame(runtime, frame, cancel, context);
    refresh_native_graphics_evidence(state, runtime);
    let receipt = match write_result {
        Ok(receipt) => receipt,
        Err(CommittedFrameError::Preparation(error)) => {
            publish_worker_outcome(
                state,
                signal,
                notifier,
                WorkerOutcome::Commit {
                    error: error.clone(),
                    transaction: context.transaction,
                    full_frame: context.full_frame,
                    resident_bytes: context.resident_bytes,
                },
            );
            return Err(error);
        }
        Err(CommittedFrameError::Output(error)) => {
            #[expect(
                clippy::let_underscore_must_use,
                reason = "the outcome is asserted separately; this only drains pending state"
            )]
            let _ = runtime.terminal.take_output(usize::MAX);
            publish_output_failure(
                state,
                signal,
                notifier,
                error.clone(),
                context.full_frame,
                context.transaction,
                context.resident_bytes,
            );
            return Err(error);
        }
    };
    if expected_bytes.is_some_and(|expected| receipt.bytes != expected) {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "the outcome is asserted separately; this only drains pending state"
        )]
        let _ = runtime.terminal.take_output(usize::MAX);
        let error = BindingError::invalid_state("native terminal output made partial progress");
        publish_output_failure(
            state,
            signal,
            notifier,
            error.clone(),
            context.full_frame,
            context.transaction,
            context.resident_bytes,
        );
        return Err(error);
    }
    match runtime.terminal.take_output(usize::MAX) {
        Ok(output) => {
            super::super::caret_blink::arm_after_frame(
                runtime,
                frame.diff().cursor(),
                frame.ansi().bytes(),
            );
            if context.full_frame && runtime.terminal.needs_positioned_repaint() {
                runtime.terminal.mark_positioned_output_committed();
            }
            if expected_bytes.is_some() {
                runtime.terminal.commit_cell_bytes(frame.ansi().bytes());
            }
            Ok(output)
        }
        Err(error) => {
            publish_output_failure(
                state,
                signal,
                notifier,
                error.clone(),
                context.full_frame,
                context.transaction,
                context.resident_bytes,
            );
            Err(error)
        }
    }
}

/// A frame slower than this gets its own record, so slow frames can be found without reading
/// every commit: two refreshes of a 60 Hz display.
pub(super) const SLOW_FRAME_MICROS: u64 = 33_000;

/// One record per timed commit with its stage breakdown, and a second one when the stages the
/// worker spent on the frame add up to a slow frame. Durations only, no application content.
pub(super) fn log_frame_commit(transaction: u64, receipt: &NativeWorkerCompletionReceipt) {
    tracing::info!(
        event = "sytui.frame.commit",
        transaction,
        apply_micros = receipt.apply_micros,
        style_micros = receipt.style_micros,
        layout_micros = receipt.layout_micros,
        composition_micros = receipt.composition_micros,
        damage_micros = receipt.damage_micros,
        output_micros = receipt.output_micros,
        receipt_micros = receipt.receipt_micros,
        scheduling_micros = receipt.scheduling_micros,
    );
    let total_micros = [
        receipt.apply_micros,
        receipt.style_micros,
        receipt.layout_micros,
        receipt.composition_micros,
        receipt.damage_micros,
        receipt.output_micros,
        receipt.receipt_micros,
        receipt.scheduling_micros,
    ]
    .into_iter()
    .fold(0_u64, u64::saturating_add);
    if total_micros > SLOW_FRAME_MICROS {
        tracing::debug!(event = "sytui.frame.slow", transaction, total_micros);
    }
}
