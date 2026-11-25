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
use super::{
    KittyGraphicsCleanup, MAX_RUNTIME_KITTY_REPLIES, NativeTerminal,
    RUNTIME_KITTY_REPLY_DEADLINE_MS,
};
use crate::{BindingError, BindingResult};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum RuntimeKittyOperation {
    Upload,
    Placement,
    Delete,
}

impl RuntimeKittyOperation {
    pub(super) const fn name(self) -> &'static str {
        match self {
            Self::Upload => "upload",
            Self::Placement => "placement",
            Self::Delete => "delete",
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
    expectations: Vec<RuntimeKittyReplyExpectation>,
    source: KittyFrameBridge,
    candidate: KittyFrameBridge,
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
    crate::config::input_arrival_stamped()
        .then(|| u64::try_from(process_origin().elapsed().as_millis()).unwrap_or(u64::MAX))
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
            real_time: crate::config::test_variable("SYTUI_TEST_CURSOR_CHILD").is_some(),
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
    pub(crate) fn poll_runtime_kitty_replies(&mut self) -> BindingResult<Option<BindingError>> {
        let now = self.observed_now_ms();
        if self.runtime_kitty_frames.iter().any(|frame| frame.generation != self.probe_generation())
        {
            self.runtime_kitty_frames.clear();
        }
        let Some(index) = self.runtime_kitty_frames.iter().position(|frame| {
            frame.expectations.iter().any(|expectation| {
                expectation.requires_success
                    && now.saturating_sub(frame.submitted_at) >= RUNTIME_KITTY_REPLY_DEADLINE_MS
            })
        }) else {
            for frame in &mut self.runtime_kitty_frames {
                frame.expectations.retain(|expectation| {
                    expectation.requires_success
                        || now.saturating_sub(frame.submitted_at) < RUNTIME_KITTY_REPLY_DEADLINE_MS
                });
            }
            self.runtime_kitty_frames.retain(|frame| !frame.expectations.is_empty());
            return Ok(None);
        };
        let operation = self
            .runtime_kitty_frames
            .get(index)
            .and_then(|frame| {
                frame
                    .expectations
                    .iter()
                    .find(|expectation| expectation.requires_success)
                    .map(|expectation| expectation.operation)
            })
            .unwrap_or(RuntimeKittyOperation::Upload);
        let frames = self.runtime_kitty_frames.iter().skip(index).cloned().collect::<Vec<_>>();
        let error = BindingError::invalid_state(format!(
            "native Kitty {} reply timed out",
            operation.name()
        ));
        self.invalidate_graphics_after_runtime_failure(&frames)?;
        self.runtime_kitty_frames.clear();
        Ok(Some(error))
    }

    pub(crate) fn next_runtime_kitty_reply_deadline(&self) -> Option<Duration> {
        let now = self.runtime_kitty_clock.now_ms();
        let kitty = self
            .runtime_kitty_frames
            .iter()
            .flat_map(|frame| {
                frame.expectations.iter().map(|expectation| {
                    let due = frame.submitted_at.saturating_add(RUNTIME_KITTY_REPLY_DEADLINE_MS);
                    (expectation.requires_success, due)
                })
            })
            .min_by_key(|(_, due)| *due)
            .map(|(_, due)| Duration::from_millis(due.saturating_sub(now)));
        match (kitty, self.next_probe_deadline()) {
            (Some(kitty), Some(cursor)) => Some(kitty.min(cursor)),
            (kitty, cursor) => kitty.or(cursor),
        }
    }

    pub(crate) fn poll_runtime_kitty_replies_now(&mut self) -> BindingResult<()> {
        self.poll_overdue_probe_deadline();
        let _ = self.poll_runtime_kitty_replies()?;
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn set_runtime_kitty_time_for_test(&self, now_ms: u64) {
        self.runtime_kitty_clock.set_for_test(now_ms);
    }

    pub(crate) fn observe_runtime_kitty_reply(
        &mut self,
        record: &TerminalInputEvent,
    ) -> BindingResult<Option<BindingError>> {
        let InputEvent::Reply { kind: InputReplyKind::Apc, command, payload } = &record.event
        else {
            return Ok(None);
        };
        let Ok(generation) =
            ProbeGeneration::new(record.session_generation, record.route_generation.clone())
        else {
            return Ok(None);
        };
        if generation != self.probe_generation() {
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
        let placement = expectation.operation == RuntimeKittyOperation::Placement;
        if payload == "OK" {
            if placement {
                self.kitty_enoent_retried = false;
            }
            frame.expectations.remove(expectation_index);
            if frame.expectations.is_empty() {
                let _ = self.runtime_kitty_frames.remove(frame_index);
            }
            return Ok(None);
        }
        // The terminal freed an image we still track: forget it and upload
        // again with the next frame, once. A repeat rejection degrades to cells.
        if placement && payload.starts_with("ENOENT") && !self.kitty_enoent_retried {
            self.kitty_enoent_retried = true;
            self.graphics_reupload_generation += 1;
            let frames =
                self.runtime_kitty_frames.iter().skip(frame_index).cloned().collect::<Vec<_>>();
            let (trusted, committed) =
                (self.trusted_graphics.clone(), self.positioned_output_committed.clone());
            self.invalidate_graphics_after_runtime_failure(&frames)?;
            self.trusted_graphics = trusted;
            self.positioned_output_committed = committed;
            self.runtime_kitty_frames.clear();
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
        self.runtime_kitty_frames.clear();
        Ok(Some(error))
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

    pub(crate) fn retain_runtime_kitty_frame(
        &mut self,
        envelope: &KittyFrameEnvelope,
        source: KittyFrameBridge,
        candidate: KittyFrameBridge,
    ) -> BindingResult<()> {
        // tmux forwards passthrough output one way: no reply can come back.
        if self.behind_tmux {
            return Ok(());
        }
        let expectations = runtime_kitty_reply_expectations(envelope.as_bytes())?;
        if expectations.is_empty() {
            return Ok(());
        }
        let source = source.into_cleanup_snapshot();
        let candidate = candidate.into_cleanup_snapshot();
        let pending =
            self.runtime_kitty_frames.iter().map(|frame| frame.expectations.len()).sum::<usize>();
        let total = pending
            .checked_add(expectations.len())
            .ok_or_else(|| BindingError::invalid_state("native Kitty reply state overflowed"))?;
        if total > MAX_RUNTIME_KITTY_REPLIES {
            self.trusted_graphics = None;
            self.invalidate_graphics_after_runtime_failure(&[RuntimeKittyFrame {
                generation: self.probe_generation(),
                submitted_at: self.runtime_kitty_clock.now_ms(),
                expectations,
                source,
                candidate,
            }])?;
            return Err(BindingError::invalid_state("native Kitty runtime reply budget exhausted"));
        }
        let generation = self.probe_generation();
        self.runtime_kitty_frames.push_back(RuntimeKittyFrame {
            generation,
            submitted_at: self.runtime_kitty_clock.now_ms(),
            expectations,
            source,
            candidate,
        });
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
