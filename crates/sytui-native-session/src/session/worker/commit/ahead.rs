//! The pictures of a large change, sent before the frame that needs them is committed.
//!
//! The page on the screen stays the committed one meanwhile: what is clicked or typed is for what
//! the user sees. Only then the host is told of the new frame, and it is written.

use std::sync::{MutexGuard, atomic::AtomicBool, atomic::Ordering};
use std::time::{Duration, Instant};

use sytui_protocol::SemanticEvent;

use super::super::super::DEFAULT_OUTPUT_BYTES;
use super::super::super::types::{OutputRecord, PendingInput, PendingWork, SessionState};
use super::super::deferred_uploads::{DeferredUploads, compose_committed_scene};
use super::super::input::{
    execute_input, publish_terminal_observation, refresh_native_graphics_evidence,
};
use super::super::outcome::publish_output_failure;
use super::super::runtime::WorkerRuntime;
use super::super::scheduling::{register_in_flight, serve_engine_read};
use super::execution::CommitExecution;
use crate::terminal::{CommittedFrameError, PicturesAhead};
use crate::{BindingError, BindingResult};

/// How long the page stays for the pictures of a change. After that the change shows in cells.
const LONGEST_WAIT: Duration = Duration::from_secs(1);
/// Pause between two writes: about one display frame.
const PAUSE: Duration = Duration::from_millis(16);

/// What the worker does next while a frame waits for its pictures.
enum Next {
    Send,
    /// The wait ends, and the frame shows what is there.
    End,
}

/// The first input in the queue that is for the page on the screen. `Err`: something before it
/// needs the commit to be over, such as a new size or a title the app sets. No dialog, menu or
/// sheet of the components queues any of that when it opens.
fn take_input(state: &mut SessionState) -> Result<Option<PendingInput>, ()> {
    let Some(index) = state.work.iter().position(|work| !matches!(work, PendingWork::Commit(_)))
    else {
        return Ok(None);
    };
    match state.work.remove(index) {
        Some(PendingWork::Input(pending)) => Ok(Some(pending)),
        Some(other) => {
            state.work.insert(index, other);
            Err(())
        }
        None => Ok(None),
    }
}

impl CommitExecution<'_> {
    /// Send the pictures the frame is not shown without, as far as they need writes of their own.
    /// `false` after a failure was published.
    pub(super) fn send_pictures_first(
        &mut self,
        runtime: &mut WorkerRuntime,
        cancel: &AtomicBool,
    ) -> bool {
        let sent = self.send_until_ready(runtime, cancel);
        crate::lock::lock(self.reporter.state).frame_waits = false;
        sent
    }

    #[expect(
        clippy::disallowed_methods,
        reason = "How long the screen may stand still is real time."
    )]
    fn send_until_ready(&mut self, runtime: &mut WorkerRuntime, cancel: &AtomicBool) -> bool {
        let longest = LONGEST_WAIT;
        #[cfg(test)]
        let longest =
            crate::lock::lock(self.reporter.state).longest_picture_wait.unwrap_or(longest);
        let until = Instant::now() + longest;
        let mut waited = false;
        loop {
            let sent = runtime.terminal.send_pictures_ahead(
                self.frame.graphics(),
                DEFAULT_OUTPUT_BYTES,
                cancel,
            );
            let queued = match sent {
                Ok(PicturesAhead::NotAwaited) if !waited => return true,
                Ok(PicturesAhead::Ready) => return true,
                Ok(PicturesAhead::Sent) => self.queue_pictures(runtime),
                Ok(PicturesAhead::NotAwaited | PicturesAhead::NoRoom)
                | Err(CommittedFrameError::Preparation(_)) => {
                    return self.compose_with_cells(runtime);
                }
                Err(
                    CommittedFrameError::Output(error) | CommittedFrameError::Written(_, error),
                ) => {
                    #[expect(
                        clippy::let_underscore_must_use,
                        reason = "the failure is published below; this only drains pending state"
                    )]
                    let _ = runtime.terminal.take_output(usize::MAX);
                    Err(error)
                }
            };
            if let Err(error) = queued {
                let reporter = self.reporter;
                publish_output_failure(
                    reporter.state,
                    reporter.signal,
                    reporter.notifier,
                    error,
                    reporter.full_frame,
                    reporter.transaction,
                    reporter.resident_bytes,
                );
                return false;
            }
            waited = true;
            if matches!(self.serve_page(runtime, cancel, until), Next::End) {
                return self.compose_with_cells(runtime);
            }
        }
    }

    /// Hand the host what was written. It belongs to the commit whose frame is on the screen.
    fn queue_pictures(&self, runtime: &mut WorkerRuntime) -> BindingResult<()> {
        let reporter = self.reporter;
        refresh_native_graphics_evidence(reporter.state, runtime);
        publish_terminal_observation(reporter.state, runtime);
        let bytes = runtime.terminal.take_output(usize::MAX)?;
        let _dispatch = crate::lock::lock(&reporter.notifier.dispatch);
        let mut guard = crate::lock::lock(reporter.state);
        if bytes.is_empty() || guard.disposed {
            return Ok(());
        }
        let record = guard.last_applied_commit.as_ref().map_or_else(
            || (reporter.transaction, format!("native-{}", reporter.transaction), 0),
            |shown| {
                let frame = shown.context.frame.clone();
                let frame = frame.unwrap_or_else(|| shown.applied.frame_hash().to_owned());
                (shown.transaction, frame, shown.context.root_epoch)
            },
        );
        let (transaction, frame, root_epoch) = record;
        guard.output.push_back(OutputRecord { transaction, frame, root_epoch, bytes, offset: 0 });
        // Told with the wake below: the host reads on, so that no click is left for the next frame.
        guard.frame_waits = true;
        drop(guard);
        reporter.signal.notify_all();
        #[expect(
            clippy::let_underscore_must_use,
            reason = "best-effort wake notification after the output is queued"
        )]
        let _ = reporter.notifier.dispatch_held();
        Ok(())
    }

    /// Run what the page on the screen is asked until the host has taken the last write.
    #[expect(
        clippy::disallowed_methods,
        reason = "How long the screen may stand still is real time."
    )]
    fn serve_page(
        &mut self,
        runtime: &mut WorkerRuntime,
        cancel: &AtomicBool,
        until: Instant,
    ) -> Next {
        let reporter = self.reporter;
        let due = Instant::now() + PAUSE;
        let mut guard = crate::lock::lock(reporter.state);
        loop {
            if guard.disposed
                || guard.picture_wait_refused
                || guard.worker_failure.is_some()
                || guard.output_desynchronized
                || cancel.load(Ordering::Acquire)
            {
                return Next::End;
            }
            if !guard.engine_reads.is_empty() {
                let requests = std::mem::take(&mut guard.engine_reads);
                drop(guard);
                for request in requests {
                    serve_engine_read(runtime, &request);
                }
                guard = crate::lock::lock(reporter.state);
                continue;
            }
            match take_input(&mut guard) {
                Ok(Some(pending)) => {
                    guard = self.run_input(guard, runtime, pending);
                    continue;
                }
                Ok(None) => {}
                Err(()) => return Next::End,
            }
            let now = Instant::now();
            let taken = guard.output.is_empty() && !runtime.terminal.graphics_uploads_held();
            if taken && now >= due {
                return Next::Send;
            }
            if now >= until {
                return Next::End;
            }
            let wake = if taken { due.min(until) } else { until };
            let Ok((next, _)) =
                reporter.signal.wait_timeout(guard, wake.saturating_duration_since(now))
            else {
                return Next::End;
            };
            guard = next;
        }
    }

    /// Run `pending` for the page on the screen. The commit stays the work in flight.
    fn run_input<'g>(
        &mut self,
        mut guard: MutexGuard<'g, SessionState>,
        runtime: &mut WorkerRuntime,
        pending: PendingInput,
    ) -> MutexGuard<'g, SessionState>
    where
        Self: 'g,
    {
        let reporter = self.reporter;
        // A terminal that lost the keyboard gives it to no node of the next frame either.
        if let Some(SemanticEvent::Focus { focused: false, .. }) = pending.protocol_event {
            self.focused_node = None;
            self.observables.set_focus(None);
            self.authority.set_focus(None);
        }
        let commit = guard.in_flight_work.take();
        let work = PendingWork::Input(pending);
        register_in_flight(&mut guard, &work);
        drop(guard);
        if let PendingWork::Input(pending) = work {
            execute_input(reporter.state, reporter.signal, reporter.notifier, runtime, pending);
        }
        let mut guard = crate::lock::lock(reporter.state);
        guard.in_flight_work = commit;
        guard
    }

    /// Compose the frame again with cells for the pictures that are not there.
    fn compose_with_cells(&mut self, runtime: &WorkerRuntime) -> bool {
        let reporter = self.reporter;
        if crate::lock::lock(reporter.state).disposed {
            return true;
        }
        runtime.terminal.let_frames_wait(false);
        let Some(again) = DeferredUploads::after_commit(1, &self.pending, "", false) else {
            return true;
        };
        let shown = runtime.pending_engine.as_ref().unwrap_or(&runtime.engine);
        self.candidate.restore_frame_baseline(shown.frame_baseline());
        let composed = compose_committed_scene(
            &mut self.candidate,
            runtime,
            again.context(),
            self.pending.viewport,
            &mut self.rich_budget,
        )
        .ok_or_else(|| BindingError::internal("a frame could not be composed with cells"))
        .and_then(|frame| {
            let guard = crate::lock::lock(reporter.state);
            Ok((frame, self.rich_budget.prepare_candidate(&guard, &self.candidate)?))
        });
        match composed {
            Ok((frame, charge)) => {
                self.frame = frame;
                self.candidate_charge = charge;
                true
            }
            Err(error) => {
                reporter.fail(error);
                false
            }
        }
    }
}
