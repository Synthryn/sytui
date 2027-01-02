//! The output side of a commit: the frame's warnings, its write to the terminal and its log.

use super::{
    Arc, AtomicBool, BindingError, CommittedFrameError, Condvar, DEFAULT_OUTPUT_BYTES,
    KittyFrameEnvelope, Mutex, NativeWorkerCompletionReceipt, SessionState, WakeNotifier,
    WorkerOutcome, WorkerRuntime, publish_output_failure, publish_terminal_observation,
    publish_worker_outcome, refresh_native_graphics_evidence,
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
    /// Whether the frame belongs to a playing transition or animation.
    pub(crate) animated: bool,
}

/// Also returns the byte count a complete cell write must report.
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
    runtime.terminal.give_up_graphics_for_frame_without_pictures();
    if force_failure {
        (
            Err(CommittedFrameError::Output(BindingError::invalid_state(
                "native terminal output made partial progress",
            ))),
            None,
        )
    } else if frame.graphics().is_empty()
        && !runtime.terminal.has_graphics_state()
        && !runtime.terminal.has_waiting_frame()
    {
        let mut length = 0;
        let written = runtime.terminal.write_footer_frame(|terminal| {
            let mut bytes = terminal
                .frame_cells_or_wait(frame.ansi().bytes())
                .unwrap_or_else(|| frame.ansi().bytes().to_vec());
            let asks = context.animated && !bytes.is_empty() && terminal.asks_after_cell_frames();
            if asks {
                bytes.extend_from_slice(sytui_terminal::KITTY_SIGN_OF_LIFE_QUERY);
            }
            let envelope = KittyFrameEnvelope::new(bytes);
            length = envelope.len();
            let written = terminal.write_envelope(&envelope, None, length.max(1), cancel);
            if asks && written.is_ok() {
                terminal.note_cell_status_query();
            }
            written.map_err(CommittedFrameError::Output)
        });
        (written, Some(length))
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

/// Returns the output the host has to drain and the number of bytes the terminal was sent.
pub(crate) fn write_commit_output(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    frame: &sytui_engine::CommittedFrame,
    cancel: &Arc<AtomicBool>,
    context: CommitOutputContext,
) -> Result<(Vec<u8>, usize), BindingError> {
    if runtime.terminal.is_holding_frame() {
        runtime.terminal.discard_prepared_uploads();
        return Ok((Vec::new(), 0));
    }
    let route = runtime.terminal.graphics_route();
    let (write_result, expected_bytes) = submit_frame(runtime, frame, cancel, context);
    // A failed margin write is cleaned up like a failed frame write, so it is reported as one.
    let write_result = write_result.and_then(|receipt| {
        runtime
            .terminal
            .follow_margin_colour(frame.screen(), cancel)
            .map_err(CommittedFrameError::Output)?;
        Ok(receipt)
    });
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
            // The first frame clears the screen without the host asking for a full frame. It can
            // be admitted by the host's route alone, before the cursor proof arrives.
            let positioned = frame.ansi().clears_screen();
            let complete = context.full_frame || positioned;
            if positioned || (complete && runtime.terminal.needs_positioned_repaint()) {
                runtime.terminal.mark_positioned_output_committed();
            }
            if expected_bytes.is_some() {
                runtime.terminal.commit_cell_bytes(frame.ansi().bytes());
            }
            // A route lost in this frame is told along with it: the host lays out the next one.
            let painted = runtime.terminal.note_painted_frame(route, complete);
            // A commit can land the pictures an earlier one left to the follow-up it dropped.
            let pending = runtime.terminal.pictures_pending();
            let outdated = crate::lock::lock(state)
                .terminal_observation
                .as_ref()
                .is_some_and(|observation| observation.pictures_pending != pending);
            if painted || outdated || runtime.terminal.graphics_route() != route {
                publish_terminal_observation(state, runtime);
            }
            Ok((output, receipt.bytes))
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

/// Two refreshes of a 60 Hz display.
pub(super) const SLOW_FRAME_MICROS: u64 = 33_000;

/// Durations only, never application content.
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
    let total_micros = receipt.total_micros();
    if total_micros > SLOW_FRAME_MICROS {
        tracing::debug!(event = "sytui.frame.slow", transaction, total_micros);
    }
}

#[cfg(test)]
mod tests {
    use super::super::super::deferred_uploads::tests::{
        draw_panels, host_sees_pending_pictures, two_panel_session,
    };
    use super::*;
    use crate::TestValueExt;

    #[test]
    fn a_commit_that_overtakes_the_follow_up_publishes_that_no_picture_is_pending() {
        let (mut runtime, state, context) = two_panel_session();
        let signal = Arc::new(Condvar::new());
        let notifier =
            WakeNotifier { handler: Arc::default(), dispatch: Arc::default(), hook: None };
        let cancel = Arc::new(AtomicBool::new(false));
        let commit = |runtime: &mut WorkerRuntime, full_frame| {
            let frame = draw_panels(runtime, &state, &context);
            let output = CommitOutputContext {
                full_frame,
                transaction: 1,
                resident_bytes: 0,
                cursor_requires_physical_proof: false,
                animated: false,
            };
            write_commit_output(&state, &signal, &notifier, runtime, &frame, &cancel, output)
                .assert_value("written");
        };
        commit(&mut runtime, true);
        assert!(host_sees_pending_pictures(&state), "the second panel waits");

        // The next commit drops the owed follow-up and uploads that panel itself.
        commit(&mut runtime, false);
        assert!(!host_sees_pending_pictures(&state), "the host still waits for the second panel");

        // A commit that changes neither the route nor what is pending publishes nothing.
        crate::lock::lock(&state)
            .terminal_observation
            .as_mut()
            .assert_value("observation")
            .columns = 1;
        commit(&mut runtime, false);
        let observed = crate::lock::lock(&state).terminal_observation.clone();
        assert_eq!(observed.assert_value("observation").columns, 1);
    }
}
