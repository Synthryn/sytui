//! Runtime Kitty graphics operations: frames, reply expectations and the clock that times them.

use std::collections::BTreeSet;
use std::sync::atomic::AtomicBool;
#[cfg(test)]
use std::sync::{
    Arc,
    atomic::{AtomicU64, Ordering},
};
use std::time::{Duration, Instant};

use sytui_terminal::{
    InputEvent, InputReplyKind, KittyFrameBridge, KittyFrameEnvelope, ProbeGeneration,
    TerminalInputEvent,
};

use super::runtime_protocol::{
    collect_runtime_kitty_cleanup_commands, runtime_kitty_reply_expectations,
};
use super::status_queries::StatusQueryOwner;
use super::{
    KittyGraphicsCleanup, LATE_WAKE_MS, MAX_RUNTIME_KITTY_REPLIES, NativeTerminal,
    NativeTerminalBackend, REPLY_READ_GRACE_MS, RUNTIME_KITTY_GIVE_UP_MS,
    RUNTIME_KITTY_REPLY_DEADLINE_MS, SLOWEST_KITTY_BYTES_PER_MS,
};
use crate::{BindingError, BindingResult};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum RuntimeKittyOperation {
    Upload,
    Placement,
    /// The answer to the query that follows placements, which ask for none of their own.
    SignOfLife,
}

impl RuntimeKittyOperation {
    pub(super) const fn name(self) -> &'static str {
        match self {
            Self::Upload => "upload",
            Self::Placement | Self::SignOfLife => "placement",
        }
    }
}

#[derive(Clone, Debug)]
pub(super) struct RuntimeKittyReplyExpectation {
    pub(super) command: String,
    pub(super) operation: RuntimeKittyOperation,
    pub(super) requires_success: bool,
}

#[derive(Clone, Debug)]
pub(super) struct RuntimeKittyFrame {
    generation: ProbeGeneration,
    submitted_at: u64,
    /// Size of the frame as sent, which the terminal has to read before it can answer.
    bytes: usize,
    expectations: Vec<RuntimeKittyReplyExpectation>,
    source: KittyFrameBridge,
    candidate: KittyFrameBridge,
}

impl RuntimeKittyFrame {
    fn requires_success(&self) -> bool {
        self.expectations.iter().any(|expectation| expectation.requires_success)
    }

    /// Whether an upload still waits for its answer, which every terminal that draws pictures sends.
    pub(super) fn awaits_upload(&self) -> bool {
        self.expectations.iter().any(|expectation| {
            expectation.requires_success && expectation.operation == RuntimeKittyOperation::Upload
        })
    }

    fn has_query(&self) -> bool {
        self.expectations
            .iter()
            .any(|expectation| expectation.operation == RuntimeKittyOperation::SignOfLife)
    }
}

#[expect(
    clippy::disallowed_methods,
    reason = "Native probe and Kitty deadlines use one monotonic origin; tests replace the elapsed value."
)]
fn process_origin() -> Instant {
    static ORIGIN: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();
    *ORIGIN.get_or_init(Instant::now)
}

/// When an input record reached the session, on the clock that times probes and Kitty replies.
///
/// A worker busy with earlier work handles the record later; a terminal reply must be judged by
/// when the terminal sent it, not by how long the queue held it. Tests inject their own clock, so
/// they stamp nothing and every record is observed at the injected time.
pub(crate) fn input_arrival_ms() -> Option<u64> {
    crate::config::input_arrival_stamped().then(monotonic_now_ms)
}

/// Now, on the clock that times probes and terminal replies.
pub(crate) fn monotonic_now_ms() -> u64 {
    u64::try_from(process_origin().elapsed().as_millis()).unwrap_or(u64::MAX)
}

/// How many bytes standard input holds that nobody has read.
#[cfg(unix)]
fn terminal_input_waiting() -> u64 {
    rustix::io::ioctl_fionread(rustix::stdio::stdin()).unwrap_or(0)
}

/// Console input is not counted on Windows yet; the late-wake rule still applies there.
#[cfg(not(unix))]
const fn terminal_input_waiting() -> u64 {
    0
}

#[derive(Clone, Debug)]
pub(super) struct RuntimeKittyClock {
    started: Instant,
    #[cfg(test)]
    injected_ms: Arc<AtomicU64>,
    /// A PTY child process measures real time; in-process tests inject it.
    #[cfg(test)]
    real_time: bool,
}

impl RuntimeKittyClock {
    pub(super) fn new() -> Self {
        Self {
            started: process_origin(),
            #[cfg(test)]
            injected_ms: Arc::new(AtomicU64::new(0)),
            #[cfg(test)]
            real_time: crate::config::test_variable("SYTUI_TEST_REAL_CLOCK").is_some(),
        }
    }

    #[cfg(test)]
    pub(crate) fn now_ms(&self) -> u64 {
        if self.real_time {
            return u64::try_from(self.started.elapsed().as_millis()).unwrap_or(u64::MAX);
        }
        self.injected_ms.load(Ordering::Acquire)
    }

    #[cfg(not(test))]
    pub(crate) fn now_ms(&self) -> u64 {
        u64::try_from(self.started.elapsed().as_millis()).unwrap_or(u64::MAX)
    }

    #[cfg(test)]
    pub(crate) fn set_for_test(&self, now_ms: u64) {
        self.injected_ms.store(now_ms, Ordering::Release);
    }
}

impl NativeTerminal {
    /// Takes off the books what no reply can settle any more: every frame of an older route, and
    /// past the deadline the commands that asked for errors only. Commits call this too, so that a
    /// session that never rests cannot fill the reply budget with them.
    pub(crate) fn forget_settled_kitty_replies(&mut self) {
        let now = self.observed_now_ms();
        if self.runtime_kitty_frames.iter().any(|frame| frame.generation != self.probe_generation())
        {
            self.clear_runtime_kitty_frames();
        }
        for frame in &mut self.runtime_kitty_frames {
            // While an answer is still owed, a refusal of an earlier command may yet arrive.
            if now.saturating_sub(frame.submitted_at) >= RUNTIME_KITTY_REPLY_DEADLINE_MS
                && !frame.requires_success()
            {
                frame.expectations.clear();
            }
        }
        self.runtime_kitty_frames.retain(|frame| !frame.expectations.is_empty());
    }

    /// Drops every pending reply, and with them the reason to hold uploads back.
    pub(super) fn clear_runtime_kitty_frames(&mut self) {
        self.runtime_kitty_frames.clear();
        self.status_queries.supersede_graphics();
        self.resume_uploads();
    }

    /// Ends the hold for the next frame too, which may take its images from a pending cleanup.
    fn resume_uploads(&mut self) {
        self.graphics.hold_uploads(false);
        if let Some(cleanup) = &mut self.graphics_cleanup {
            cleanup.candidate.hold_uploads(false);
        }
    }

    /// When the wait for this frame's answers runs out. An answer to any frame starts the wait
    /// again, since it shows that the terminal is working through what it was sent.
    fn kitty_reply_due_ms(&self, frame: &RuntimeKittyFrame) -> u64 {
        if !frame.requires_success() {
            return frame.submitted_at.saturating_add(RUNTIME_KITTY_REPLY_DEADLINE_MS);
        }
        let limit = if self.graphics.uploads_held() {
            let bytes = self.runtime_kitty_frames.iter().map(|frame| frame.bytes).sum::<usize>();
            let bytes = u64::try_from(bytes).unwrap_or(u64::MAX);
            RUNTIME_KITTY_GIVE_UP_MS.saturating_add(bytes / SLOWEST_KITTY_BYTES_PER_MS)
        } else {
            RUNTIME_KITTY_REPLY_DEADLINE_MS
        };
        frame.submitted_at.max(self.last_kitty_answer_ms).saturating_add(limit)
    }

    /// A late reply first holds new uploads back and leaves the images on the screen: the
    /// terminal may only be slow, and sending everything again would slow it further. The
    /// returned error reports a terminal that has stopped answering.
    pub(crate) fn poll_runtime_kitty_replies(&mut self) -> BindingResult<Option<BindingError>> {
        self.forget_settled_kitty_replies();
        let now = self.observed_now_ms();
        let overdue = self.runtime_kitty_frames.iter().enumerate().find_map(|(index, frame)| {
            if now < self.kitty_reply_due_ms(frame) {
                return None;
            }
            frame.expectations.first().map(|expectation| (index, expectation.operation))
        });
        let Some((index, operation)) = overdue else {
            return Ok(None);
        };
        if self.stop_waiting_for_status_answers() {
            return Ok(None);
        }
        if !self.graphics.uploads_held() {
            self.graphics.hold_uploads(true);
            tracing::info!(
                event = "sytui.terminal.graphics-uploads-held",
                awaiting = operation.name()
            );
            return Ok(None);
        }
        let frames = self.runtime_kitty_frames.iter().skip(index).cloned().collect::<Vec<_>>();
        let error = BindingError::invalid_state(format!(
            "native Kitty {} reply timed out",
            operation.name()
        ));
        self.invalidate_graphics_after_runtime_failure(&frames)?;
        self.clear_runtime_kitty_frames();
        self.status_queries.give_up();
        self.give_up_graphics_for_now(error.message());
        Ok(Some(error))
    }

    pub(crate) fn next_runtime_kitty_reply_deadline(&self) -> Option<Duration> {
        let now = self.runtime_kitty_clock.now_ms();
        let kitty = self
            .runtime_kitty_frames
            .iter()
            .filter(|frame| !frame.expectations.is_empty())
            .map(|frame| self.kitty_reply_due_ms(frame))
            .min()
            .map(|due| {
                Duration::from_millis(due.max(self.reply_grace_until_ms).saturating_sub(now))
            });
        let retry = self.graphics_retry_wait_ms().map(Duration::from_millis);
        [
            kitty,
            retry,
            self.next_probe_deadline(),
            self.pending_frame_deadline(),
            self.colors_again_ms.map(|due| Duration::from_millis(due.saturating_sub(now))),
            self.tmux_clients_due_ms().map(|due| Duration::from_millis(due.saturating_sub(now))),
            self.footer_check_due_ms().map(|due| Duration::from_millis(due.saturating_sub(now))),
            self.held_frame_due_ms().map(|due| Duration::from_millis(due.saturating_sub(now))),
            self.held_lines_due_ms().map(|due| Duration::from_millis(due.saturating_sub(now))),
            self.tmux_losses_due_ms().map(|due| Duration::from_millis(due.saturating_sub(now))),
        ]
        .into_iter()
        .flatten()
        .min()
    }

    /// The one place that gives up on a missing reply: the worker calls it when no admitted work
    /// is left, so every reply the session already holds has been matched.
    pub(crate) fn poll_runtime_kitty_replies_now(&mut self) -> BindingResult<()> {
        self.poll_overdue_probe_deadline();
        self.ask_due_default_colors()?;
        self.check_due_tmux_clients();
        self.check_due_footer_size();
        self.check_due_tmux_losses()?;
        self.retry_lost_graphics();
        if self.reply_may_be_unread() {
            return Ok(());
        }
        self.poll_runtime_kitty_replies()?;
        Ok(())
    }

    /// Whether an overdue reply may have been sent but not read: bytes wait on the terminal, or
    /// did so less than a grace period ago. A terminal that stopped answering sends none.
    pub(super) fn reply_may_be_unread(&mut self) -> bool {
        let now = self.runtime_kitty_clock.now_ms();
        if self.input_waiting() || self.limit_passed_unwatched(now) {
            self.reply_grace_until_ms = now.saturating_add(REPLY_READ_GRACE_MS);
        }
        now < self.reply_grace_until_ms
    }

    /// Whether a limit ran out long ago with no grace given since: nobody looked in time, because
    /// the worker was in a commit when the process stopped, and the host may not have handed the
    /// answers over yet. The grace given now ends after the limit, so it is given once.
    fn limit_passed_unwatched(&self, now: u64) -> bool {
        self.runtime_kitty_frames
            .iter()
            .filter(|frame| frame.requires_success())
            .map(|frame| self.kitty_reply_due_ms(frame))
            .min()
            .is_some_and(|due| {
                self.reply_grace_until_ms < due && now.saturating_sub(due) > LATE_WAKE_MS
            })
    }

    fn input_waiting(&self) -> bool {
        #[cfg(test)]
        if self.test_input_waiting {
            return true;
        }
        matches!(self.backend, NativeTerminalBackend::Physical { .. })
            && terminal_input_waiting() > 0
    }

    /// Notes what waits on the terminal before this run's first question goes out: a reply in it
    /// answers another program.
    pub(super) fn note_input_before_questions(&mut self) {
        if matches!(self.backend, NativeTerminalBackend::Physical { .. }) {
            self.input_before_questions = terminal_input_waiting();
            self.questions_from_ms = self.runtime_now_ms();
        }
    }

    /// How many bytes of input came before the questions of this opening or resume.
    pub(crate) const fn input_before_questions(&self) -> u64 {
        self.input_before_questions
    }

    /// The worker slept from `asked_at_ms` and wanted to sleep for `wait`. Waking much later means
    /// that the process did not run, so the host had no chance to read replies either.
    pub(crate) fn note_worker_wake(&mut self, asked_at_ms: u64, wait: Duration) {
        let now = self.runtime_kitty_clock.now_ms();
        let wait = u64::try_from(wait.as_millis()).unwrap_or(u64::MAX);
        if now.saturating_sub(asked_at_ms) > wait.saturating_add(LATE_WAKE_MS) {
            self.reply_grace_until_ms = now.saturating_add(REPLY_READ_GRACE_MS);
        }
    }

    pub(crate) fn runtime_now_ms(&self) -> u64 {
        self.runtime_kitty_clock.now_ms()
    }

    #[cfg(test)]
    pub(crate) fn set_runtime_kitty_time_for_test(&self, now_ms: u64) {
        self.runtime_kitty_clock.set_for_test(now_ms);
    }

    pub(crate) fn observe_runtime_kitty_reply(
        &mut self,
        record: &TerminalInputEvent,
    ) -> BindingResult<Option<BindingError>> {
        let InputEvent::Reply { kind, command, payload } = &record.event else {
            return Ok(None);
        };
        let Ok(generation) =
            ProbeGeneration::new(record.session_generation, record.route_generation.clone())
        else {
            return Ok(None);
        };
        if *kind == InputReplyKind::Csi && command == "n" && payload.starts_with('0') {
            self.observe_status_answer(&generation);
            return Ok(None);
        }
        if generation != self.probe_generation() || *kind != InputReplyKind::Apc {
            return Ok(None);
        }
        let Some((frame_index, expectation_index)) =
            self.runtime_kitty_frames.iter().enumerate().find_map(|(frame_index, frame)| {
                frame
                    .expectations
                    .iter()
                    .position(|expectation| expectation.command == *command)
                    .map(|expectation_index| (frame_index, expectation_index))
            })
        else {
            return Ok(None);
        };
        let frame = self
            .runtime_kitty_frames
            .get_mut(frame_index)
            .ok_or_else(|| BindingError::internal("native Kitty reply frame changed"))?;
        let expectation = frame
            .expectations
            .get(expectation_index)
            .cloned()
            .ok_or_else(|| BindingError::internal("native Kitty reply expectation changed"))?;
        if payload == "OK" {
            let (bytes, submitted_at) = (frame.bytes, frame.submitted_at);
            frame.expectations.remove(expectation_index);
            if frame.expectations.is_empty() {
                let _ = self.runtime_kitty_frames.remove(frame_index);
            }
            self.pace.answered(bytes, self.observed_now_ms().saturating_sub(submitted_at));
            self.note_kitty_answer();
            return Ok(None);
        }
        // The terminal freed an image we still track: forget it and upload
        // again with the next frame, once. A repeat rejection degrades to cells.
        if payload.starts_with("ENOENT") && !self.kitty_enoent_retried {
            self.kitty_enoent_retried = true;
            self.send_images_again(frame_index)?;
            tracing::info!(
                event = "sytui.terminal.graphics-reupload",
                refused = expectation.command,
                reply = payload
            );
            return Ok(None);
        }
        let frames =
            self.runtime_kitty_frames.iter().skip(frame_index).cloned().collect::<Vec<_>>();
        let detail = if payload.is_empty() { "malformed reply" } else { payload.as_str() };
        let error = BindingError::invalid_state(format!(
            "native Kitty {} reply rejected for {}: {detail}",
            expectation.operation.name(),
            expectation.command
        ));
        self.invalidate_graphics_after_runtime_failure(&frames)?;
        self.clear_runtime_kitty_frames();
        self.give_up_graphics_for_now(error.message());
        Ok(Some(error))
    }

    /// Forgets the images of this frame and of every later one, so that the next frame uploads
    /// them again on the same route.
    fn send_images_again(&mut self, frame_index: usize) -> BindingResult<()> {
        self.graphics_reupload_generation += 1;
        let frames =
            self.runtime_kitty_frames.iter().skip(frame_index).cloned().collect::<Vec<_>>();
        let (trusted, committed) =
            (self.trusted_graphics.clone(), self.positioned_output_committed.clone());
        self.invalidate_graphics_after_runtime_failure(&frames)?;
        self.trusted_graphics = trusted;
        self.positioned_output_committed = committed;
        self.clear_runtime_kitty_frames();
        Ok(())
    }

    /// Suspending discarded every answer on the way, a refusal among them: none is awaited
    /// after it, and images the terminal had yet to confirm are sent again.
    pub(super) fn forget_discarded_answers(&mut self) -> BindingResult<()> {
        self.forget_settled_kitty_replies();
        let sent_again =
            if self.runtime_kitty_frames.iter().any(RuntimeKittyFrame::requires_success) {
                self.send_images_again(0)
            } else {
                Ok(())
            };
        self.clear_runtime_kitty_frames();
        self.status_queries.answers_discarded();
        self.forget_footer_questions();
        sent_again
    }

    /// `CSI 0 n` answers the oldest status query, whichever kind of frame it followed.
    fn observe_status_answer(&mut self, answer: &ProbeGeneration) {
        let (current, now) = (self.probe_generation(), self.observed_now_ms());
        match self.status_queries.answered(answer, &current, now) {
            Some(StatusQueryOwner::Graphics) => self.observe_kitty_sign_of_life(),
            // Sent before a re-upload: it says nothing about the images sent since.
            Some(StatusQueryOwner::Superseded) => self.note_kitty_answer(),
            Some(StatusQueryOwner::Cells) | None => {}
        }
    }

    /// The terminal reached the oldest query, so it took every placement sent before it and
    /// would have refused one by now.
    fn observe_kitty_sign_of_life(&mut self) {
        let Some(answered) =
            self.runtime_kitty_frames.iter().position(RuntimeKittyFrame::has_query)
        else {
            return;
        };
        if let Some(frame) = self.runtime_kitty_frames.get(answered) {
            let (bytes, submitted_at) = (frame.bytes, frame.submitted_at);
            self.pace.answered(bytes, self.observed_now_ms().saturating_sub(submitted_at));
        }
        for frame in self.runtime_kitty_frames.iter_mut().take(answered + 1) {
            frame
                .expectations
                .retain(|expectation| expectation.operation == RuntimeKittyOperation::Upload);
        }
        self.runtime_kitty_frames.retain(|frame| !frame.expectations.is_empty());
        self.kitty_enoent_retried = false;
        self.note_kitty_answer();
    }

    fn note_kitty_answer(&mut self) {
        self.last_kitty_answer_ms = self.observed_now_ms();
        // What was left to cells meanwhile follows in the deferred-upload frames. A repaint
        // would clear the screen, and with it the images the terminal already has.
        self.resume_uploads();
        // An answer to a query says nothing about an upload still waiting for its own.
        let upload_waits = self.runtime_kitty_frames.iter().any(|frame| {
            frame
                .expectations
                .iter()
                .any(|expectation| expectation.operation == RuntimeKittyOperation::Upload)
        });
        if !upload_waits {
            self.forget_graphics_loss();
        }
    }

    /// Whether new uploads wait for a terminal that is behind with its answers.
    pub(crate) fn graphics_uploads_held(&self) -> bool {
        self.graphics.uploads_held()
    }

    pub(super) fn invalidate_graphics_after_runtime_failure(
        &mut self,
        frames: &[RuntimeKittyFrame],
    ) -> BindingResult<()> {
        self.trusted_graphics = None;
        self.positioned_output_committed = None;
        let generation = self.probe_generation();
        let maximum_output = self.maximum_output()?;
        let (candidate, current_envelope) = self
            .graphics
            .prepare_cleanup_for_generation(&[], maximum_output, &generation)
            .map_err(|error| {
                BindingError::invalid_state(format!(
                    "native Kitty runtime cleanup could not be retained: {error}"
                ))
            })?;
        let mut seen = BTreeSet::new();
        let mut placement_commands = Vec::new();
        let mut image_commands = Vec::new();
        for frame in frames {
            let (_, frame_envelope) = frame
                .source
                .prepare_cleanup_after_failure(&frame.candidate, &[], maximum_output, &generation)
                .map_err(|error| {
                    BindingError::invalid_state(format!(
                        "native Kitty runtime cleanup could not be retained: {error}"
                    ))
                })?;
            collect_runtime_kitty_cleanup_commands(
                &frame_envelope,
                &mut seen,
                &mut placement_commands,
                &mut image_commands,
            )?;
        }
        if let Some(pending) = self.graphics_cleanup.as_ref() {
            collect_runtime_kitty_cleanup_commands(
                &pending.envelope,
                &mut seen,
                &mut placement_commands,
                &mut image_commands,
            )?;
        }
        collect_runtime_kitty_cleanup_commands(
            &current_envelope,
            &mut seen,
            &mut placement_commands,
            &mut image_commands,
        )?;
        let mut envelope = KittyFrameEnvelope::new(Vec::new());
        for command in placement_commands.into_iter().chain(image_commands) {
            envelope.push_graphics(command);
        }
        if envelope.len() > maximum_output {
            return Err(BindingError::invalid_state(
                "native Kitty runtime cleanup exceeds the terminal output budget",
            ));
        }
        if envelope.is_empty() {
            self.graphics_cleanup = None;
        } else {
            self.graphics_cleanup = Some(KittyGraphicsCleanup {
                source_route_generation: generation.route().to_owned(),
                candidate,
                envelope,
            });
        }
        Ok(())
    }

    /// The bytes of a frame that cannot be tracked are out, so the answer to its query still comes.
    fn note_untracked_query(&mut self, envelope: &KittyFrameEnvelope) {
        let query = sytui_terminal::KITTY_SIGN_OF_LIFE_QUERY;
        if self.expects_status_answers()
            && envelope.as_bytes().windows(query.len()).any(|window| window == query)
        {
            let (generation, now) = (self.probe_generation(), self.runtime_now_ms());
            self.status_queries.sent(StatusQueryOwner::Superseded, generation, now);
        }
    }

    pub(crate) fn retain_runtime_kitty_frame(
        &mut self,
        envelope: &KittyFrameEnvelope,
        source: KittyFrameBridge,
        candidate: KittyFrameBridge,
    ) -> BindingResult<()> {
        // Behind tmux every command asks for no reply, because tmux types one into the focused pane.
        if self.behind_tmux {
            self.note_pictures_through_tmux(envelope);
            return Ok(());
        }
        let mut expectations = runtime_kitty_reply_expectations(envelope.as_bytes())
            .inspect_err(|_| self.note_untracked_query(envelope))?;
        if !self.expects_status_answers() {
            expectations
                .retain(|expectation| expectation.operation != RuntimeKittyOperation::SignOfLife);
        }
        if expectations.is_empty() {
            return Ok(());
        }
        let source = source.into_cleanup_snapshot();
        let candidate = candidate.into_cleanup_snapshot();
        let pending =
            self.runtime_kitty_frames.iter().map(|frame| frame.expectations.len()).sum::<usize>();
        let mut total = pending
            .checked_add(expectations.len())
            .ok_or_else(|| BindingError::invalid_state("native Kitty reply state overflowed"))?;
        // A terminal that is behind with its answers keeps many frames open. The oldest give up
        // the replies that only a refusal would bring; the answers they must get still count.
        for frame in &mut self.runtime_kitty_frames {
            if total <= MAX_RUNTIME_KITTY_REPLIES {
                break;
            }
            let before = frame.expectations.len();
            frame.expectations.retain(|expectation| expectation.requires_success);
            total -= before - frame.expectations.len();
        }
        self.runtime_kitty_frames.retain(|frame| !frame.expectations.is_empty());
        if total > MAX_RUNTIME_KITTY_REPLIES {
            self.note_untracked_query(envelope);
            self.invalidate_graphics_after_runtime_failure(&[RuntimeKittyFrame {
                generation: self.probe_generation(),
                submitted_at: self.runtime_kitty_clock.now_ms(),
                bytes: envelope.len(),
                expectations,
                source,
                candidate,
            }])?;
            let error = BindingError::invalid_state("native Kitty runtime reply budget exhausted");
            self.give_up_graphics_for_now(error.message());
            return Err(error);
        }
        let generation = self.probe_generation();
        let frame = RuntimeKittyFrame {
            generation,
            submitted_at: self.runtime_kitty_clock.now_ms(),
            bytes: envelope.len(),
            expectations,
            source,
            candidate,
        };
        if frame.has_query() {
            self.status_queries.sent(
                StatusQueryOwner::Graphics,
                frame.generation.clone(),
                frame.submitted_at,
            );
        }
        self.runtime_kitty_frames.push_back(frame);
        Ok(())
    }

    pub(crate) fn recover_graphics_cleanup(
        &mut self,
        maximum_writes: usize,
        cancel: &AtomicBool,
    ) -> BindingResult<()> {
        let Some(cleanup) = self.graphics_cleanup.take() else {
            return Ok(());
        };
        let generation = self.probe_generation();
        if cleanup.source_route_generation != generation.route() {
            let maximum_output = match self.maximum_output() {
                Ok(maximum_output) => maximum_output,
                Err(error) => {
                    self.graphics_cleanup = Some(cleanup);
                    return Err(error);
                }
            };
            let (candidate, _) = match self.graphics.prepare_cleanup_for_generation(
                &[],
                maximum_output,
                &generation,
            ) {
                Ok(result) => result,
                Err(error) => {
                    self.graphics_cleanup = Some(cleanup);
                    return Err(BindingError::invalid_input(format!(
                        "native graphics cleanup generation reset failed: {error}"
                    )));
                }
            };
            // A failed multi-chunk frame fences the session even when its
            // graphics belong to a route that is no longer current. The
            // replacement endpoint must close any partial control sequence,
            // then clear that fence without sending stale Kitty deletes.
            if let Err(error) = self.clear_output_fence_after_cleanup() {
                self.graphics_cleanup = Some(cleanup);
                return Err(error);
            }
            self.graphics = candidate;
            return Ok(());
        }
        if let Err(error) = self.clear_output_fence_after_cleanup() {
            self.graphics_cleanup = Some(cleanup);
            return Err(error);
        }
        let source = self.graphics.clone();
        let result = self.write_envelope(&cleanup.envelope, None, maximum_writes, cancel);
        match result {
            Ok(_) => {
                self.graphics = cleanup.candidate;
                self.retain_runtime_kitty_frame(&cleanup.envelope, source, self.graphics.clone())?;
                Ok(())
            }
            Err(error) => {
                self.graphics_cleanup = Some(cleanup);
                Err(error)
            }
        }
    }

    pub(super) fn prepare_graphics_failure_cleanup(
        &mut self,
        candidate: &KittyFrameBridge,
        maximum_output: usize,
    ) -> BindingResult<Option<KittyGraphicsCleanup>> {
        if !candidate.has_state() && !self.graphics.has_state() {
            return Ok(None);
        }
        #[cfg(test)]
        if self
            .cleanup_preparation_failure_hook
            .as_ref()
            .is_some_and(|hook| hook.swap(false, Ordering::AcqRel))
        {
            return Err(BindingError::invalid_state(
                "injected native graphics cleanup preparation failure",
            ));
        }
        let generation = self.probe_generation();
        let (cleanup_candidate, envelope) = self
            .graphics
            .prepare_cleanup_after_failure(candidate, &[], maximum_output, &generation)
            .map_err(|error| {
                BindingError::invalid_state(format!(
                    "native graphics failure cleanup could not be retained: {error}"
                ))
            })?;
        Ok(Some(KittyGraphicsCleanup {
            source_route_generation: generation.route().to_owned(),
            candidate: cleanup_candidate,
            envelope,
        }))
    }
}
