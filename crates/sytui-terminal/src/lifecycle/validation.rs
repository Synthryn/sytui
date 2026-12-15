//! Bounded probes and input handling on a terminal session.

use super::model::{
    LifecycleState, MAX_PROBE_INPUT_BYTES, MAX_PROBE_INPUT_QUEUE, MAX_PROBE_INPUT_RECORD_BYTES,
    Operation, RETRY_CURSOR, RETRY_ENHANCED_KEYBOARD, RETRY_FOCUS_REPORTING, RETRY_MOUSE_TRACKING,
    RETRY_SGR_MOUSE, RETRY_SYNCHRONIZED_OUTPUT, RestoreIntent, SessionError, TerminalSession,
    WritePolicy, WriteReceipt,
};
use crate::{
    Key, ProbeEvent, ProbeLimitError, ProbeRequest, ProbeSpec, ProbeStart, ProbeToken, TerminalIo,
    TerminalIoError, TerminalPlatform, TerminalScreenGeometry, TerminalSize, parse_key,
};

impl<IO, PLATFORM> TerminalSession<IO, PLATFORM>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    /// Starts one bounded capability probe for this session.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::InvalidState`] when the session is inactive or
    /// [`SessionError::Probe`] when the request exceeds its resource policy.
    pub fn start_probe(
        &mut self,
        request: ProbeRequest,
        at_ms: u64,
    ) -> Result<ProbeToken, SessionError> {
        self.ensure_probe_active()?;
        self.probes.admit(request, at_ms).map_err(|error| self.probe_error(error))
    }

    /// Starts a correlated probe without waiting for its reply. The returned
    /// query can be written before the first cell frame and polled later.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::ProbeCoordination`] when admission or
    /// correlation fails.
    pub fn start_async_probe(
        &mut self,
        spec: ProbeSpec,
        query: &[u8],
        at_ms: u64,
    ) -> Result<ProbeStart, SessionError> {
        self.ensure_probe_active()?;
        self.probes.start(spec, query, at_ms).map_err(SessionError::ProbeCoordination)
    }

    /// Cancels one asynchronous probe that a terminal has shown it will not
    /// answer, releasing its slot, and returns the cancellation event for the
    /// probe's owner.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::ProbeCoordination`] when the token is not active.
    pub fn cancel_async_probe(&mut self, token: ProbeToken) -> Result<ProbeEvent, SessionError> {
        self.ensure_probe_active()?;
        self.probes.cancel(token).map_err(SessionError::ProbeCoordination)
    }

    /// Polls deadlines and consumes correlated reply records without waiting.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::ProbeCoordination`] for a stale timestamp,
    /// mismatched resize provenance, or inactive session.
    pub fn poll_async_probes(
        &mut self,
        records: impl IntoIterator<Item = crate::TerminalInputEvent>,
        at_ms: u64,
    ) -> Result<Vec<ProbeEvent>, SessionError> {
        self.ensure_probe_active()?;
        let mut events = self.probes.poll(at_ms).map_err(SessionError::ProbeCoordination)?;
        for record in records {
            if let crate::InputEvent::Resize(size) = &record.event {
                events.extend(self.admit_resize(*size, Some(&record), at_ms)?);
                continue;
            }
            events.extend(
                self.probes.receive(record, at_ms).map_err(SessionError::ProbeCoordination)?,
            );
        }
        Ok(events)
    }

    /// Queue one parsed input record for later probe polling.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::InputQueueFull`] when the bounded queue is at
    /// capacity or [`SessionError::InvalidState`] when the session is closed.
    pub fn queue_input_event(
        &mut self,
        record: crate::TerminalInputEvent,
    ) -> Result<(), SessionError> {
        self.ensure_probe_active()?;
        if self.probe_input.len() >= MAX_PROBE_INPUT_QUEUE {
            return Err(SessionError::InputQueueFull);
        }
        let bytes = terminal_input_bytes(&record);
        if bytes > MAX_PROBE_INPUT_RECORD_BYTES {
            return Err(SessionError::InputRecordTooLarge {
                bytes,
                maximum: MAX_PROBE_INPUT_RECORD_BYTES,
            });
        }
        let total =
            self.probe_input_bytes.checked_add(bytes).ok_or(SessionError::InputQueueBytesFull {
                bytes: usize::MAX,
                maximum: MAX_PROBE_INPUT_BYTES,
            })?;
        if total > MAX_PROBE_INPUT_BYTES {
            return Err(SessionError::InputQueueBytesFull {
                bytes: total,
                maximum: MAX_PROBE_INPUT_BYTES,
            });
        }
        self.probe_input.push_back(record);
        self.probe_input_bytes = total;
        Ok(())
    }

    /// Return and remove at most `maximum` queued input records.
    #[must_use]
    pub fn drain_input_events(&mut self, maximum: usize) -> Vec<crate::TerminalInputEvent> {
        if self.state != LifecycleState::Active {
            return Vec::new();
        }
        let mut events = Vec::with_capacity(maximum.min(self.probe_input.len()));
        for _ in 0..maximum {
            let Some(record) = self.probe_input.pop_front() else { break };
            self.probe_input_bytes =
                self.probe_input_bytes.saturating_sub(terminal_input_bytes(&record));
            events.push(record);
        }
        events
    }

    /// Poll the bounded session input queue for probe replies.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::ProbeCoordination`] when polling cannot advance
    /// the coordinator timestamp, resize provenance is stale, or the session
    /// is inactive.
    pub fn poll_queued_async_probes(
        &mut self,
        at_ms: u64,
    ) -> Result<Vec<ProbeEvent>, SessionError> {
        self.ensure_probe_active()?;
        let mut events = self.probes.poll(at_ms).map_err(SessionError::ProbeCoordination)?;
        while let Some(record) = self.probe_input.pop_front() {
            self.probe_input_bytes =
                self.probe_input_bytes.saturating_sub(terminal_input_bytes(&record));
            if let crate::InputEvent::Resize(size) = &record.event {
                events.extend(self.admit_resize(*size, Some(&record), at_ms)?);
                continue;
            }
            events.extend(
                self.probes.receive(record, at_ms).map_err(SessionError::ProbeCoordination)?,
            );
        }
        Ok(events)
    }

    /// Consumes one terminal reply record without waiting for any other probe.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::ProbeCoordination`] for a stale timestamp or
    /// inactive session.
    pub fn receive_probe_event(
        &mut self,
        record: crate::TerminalInputEvent,
        at_ms: u64,
    ) -> Result<Vec<ProbeEvent>, SessionError> {
        self.poll_async_probes([record], at_ms)
    }

    /// Retries one active correlated probe and returns its bounded query.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::ProbeCoordination`] when the token is stale or
    /// retry policy is exhausted.
    pub fn retry_async_probe(
        &mut self,
        token: ProbeToken,
        at_ms: u64,
    ) -> Result<ProbeStart, SessionError> {
        self.ensure_probe_active()?;
        self.probes.retry(token, at_ms).map_err(SessionError::ProbeCoordination)
    }

    /// Changes route/session generation, cancelling work from the old route.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::ProbeCoordination`] for a stale timestamp or
    /// closed session.
    pub fn reconnect_probes(
        &mut self,
        generation: crate::ProbeGeneration,
        at_ms: u64,
    ) -> Result<Vec<ProbeEvent>, SessionError> {
        self.ensure_probe_active()?;
        let result = self.probes.reconnect(generation, at_ms);
        if result.is_ok() {
            self.probe_input.clear();
            self.probe_input_bytes = 0;
        }
        result.map_err(SessionError::ProbeCoordination)
    }

    /// Validates a query for an active probe before encoding or writing it.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Probe`] when the token is stale or the query is
    /// too large.
    pub fn admit_probe_query(
        &mut self,
        token: ProbeToken,
        payload: &[u8],
    ) -> Result<(), SessionError> {
        self.ensure_probe_active()?;
        self.probes.admit_query(token, payload).map_err(|error| self.probe_error(error))
    }

    /// Validates an image query for an active probe before retaining or
    /// encoding its payload.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Probe`] when the token is stale or the payload
    /// is too large.
    pub fn admit_probe_image_query(
        &mut self,
        token: ProbeToken,
        payload: &[u8],
    ) -> Result<(), SessionError> {
        self.ensure_probe_active()?;
        self.probes.admit_image_query(token, payload).map_err(|error| self.probe_error(error))
    }

    /// Admits and writes one query for an active probe.
    ///
    /// The query is checked before the output adapter can copy or encode it.
    /// An output failure cancels the probe and leaves cell mode selected.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Probe`] when query admission fails or the
    /// corresponding output error when the terminal write fails.
    pub fn write_probe_query(
        &mut self,
        token: ProbeToken,
        payload: &[u8],
    ) -> Result<WriteReceipt, SessionError> {
        self.admit_probe_query(token, payload)?;
        let result = self.write_frame_with_policy(
            payload,
            WritePolicy::new(payload.len(), payload.len().max(1)),
        );
        if result.is_err() {
            #[expect(
                clippy::let_underscore_must_use,
                reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure"
            )]
            let _ = self.probes.cancel(token);
            self.probes.use_cell_mode();
        }
        result
    }

    /// Admits and writes one image query for an active probe.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Probe`] when image admission fails or the
    /// corresponding output error when the terminal write fails.
    pub fn write_probe_image_query(
        &mut self,
        token: ProbeToken,
        payload: &[u8],
    ) -> Result<WriteReceipt, SessionError> {
        self.admit_probe_image_query(token, payload)?;
        let result = self.write_frame_with_policy(
            payload,
            WritePolicy::new(payload.len(), payload.len().max(1)),
        );
        if result.is_err() {
            #[expect(
                clippy::let_underscore_must_use,
                reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure"
            )]
            let _ = self.probes.cancel(token);
            self.probes.use_cell_mode();
        }
        result
    }

    /// Accounts for one bounded parser reply before parsing or copying it.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Probe`] when the token, reply, fields, deadline,
    /// or startup budget is invalid.
    pub fn admit_probe_reply(
        &mut self,
        token: ProbeToken,
        reply_bytes: usize,
        reply_fields: usize,
        at_ms: u64,
    ) -> Result<(), SessionError> {
        self.ensure_probe_active()?;
        self.probes
            .admit_reply(token, reply_bytes, reply_fields, at_ms)
            .map_err(|error| self.probe_error(error))
    }

    /// Accounts for one parsed reply field before appending it to a reply.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Probe`] when the field or its probe token is
    /// outside the configured limits.
    pub fn admit_probe_reply_field(
        &mut self,
        token: ProbeToken,
        field_bytes: usize,
        at_ms: u64,
    ) -> Result<(), SessionError> {
        self.ensure_probe_active()?;
        self.probes
            .admit_reply_field(token, field_bytes, at_ms)
            .map_err(|error| self.probe_error(error))
    }

    /// Consumes one finite retry allowance for an active probe.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Probe`] when retry or startup limits are spent.
    pub fn retry_probe(&mut self, token: ProbeToken, at_ms: u64) -> Result<(), SessionError> {
        self.ensure_probe_active()?;
        self.probes.retry_bounded(token, at_ms).map_err(|error| self.probe_error(error))
    }

    /// Expires probes whose deadlines have passed.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Probe`] when time moves backwards or the probe
    /// coordinator is closed.
    pub fn expire_probes(&mut self, at_ms: u64) -> Result<Vec<ProbeToken>, SessionError> {
        self.ensure_probe_active()?;
        self.probes.expire_bounded(at_ms).map_err(|error| self.probe_error(error))
    }

    /// Completes one active probe and releases its slot.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Probe`] for a stale token.
    pub fn complete_probe(&mut self, token: ProbeToken) -> Result<(), SessionError> {
        self.ensure_probe_active()?;
        self.probes.complete_bounded(token).map_err(|error| self.probe_error(error))
    }

    /// Cancels one active probe and releases its slot.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Probe`] for a stale token.
    pub fn cancel_probe(&mut self, token: ProbeToken) -> Result<(), SessionError> {
        self.ensure_probe_active()?;
        self.probes.cancel_bounded(token).map_err(|error| self.probe_error(error))
    }

    /// Retains one bounded diagnostic from the probe parser.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError::Probe`] when diagnostic retention is full.
    pub fn retain_probe_diagnostic(&mut self, diagnostic: &[u8]) -> Result<(), SessionError> {
        self.ensure_probe_active()?;
        self.probes.retain_diagnostic(diagnostic).map_err(|error| self.probe_error(error))
    }

    /// Drains diagnostics retained by the probe parser.
    #[must_use]
    pub fn drain_probe_diagnostics(&mut self) -> Vec<Vec<u8>> {
        self.probes.drain_diagnostics()
    }

    /// Reads one bounded terminal record and maps it to a semantic key.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError`] when input is unavailable, the session is not
    /// active, or the record is not a supported key.
    pub fn read_key(&mut self) -> Result<Key, SessionError> {
        let mut bytes = [0; 8];
        let count = self.read(&mut bytes)?;
        parse_key(&bytes[..count]).map_err(SessionError::Input)
    }

    /// Flushes the injected output stream.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError`] when the session is not active or the injected
    /// output adapter fails.
    pub fn flush(&mut self) -> Result<(), SessionError> {
        self.ensure_output_ready(Operation::Flush)?;
        match self.io.flush() {
            Ok(()) => Ok(()),
            Err(error) => {
                self.abort_interrupted_output(true);
                Err(SessionError::Io(error))
            }
        }
    }

    /// Reads a bounded input record into owned bytes.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError`] when the session is not active or the injected
    /// input adapter fails.
    pub fn read_bytes(&mut self, maximum: usize) -> Result<crate::ByteInput, SessionError> {
        let mut bytes = vec![0; maximum];
        let read = self.read(&mut bytes)?;
        bytes.truncate(read);
        Ok(crate::ByteInput::new(bytes))
    }

    /// Queries and stores the current terminal size.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError`] when the session is not active, the platform
    /// size query fails, or resize admission rejects the size/generation.
    pub fn resize(&mut self) -> Result<TerminalSize, SessionError> {
        self.ensure_active(Operation::Resize)?;
        let size = self.platform.size().map_err(SessionError::Platform)?;
        let _ = self.admit_resize(size, None, self.probes.last_at_ms())?;
        Ok(size)
    }

    pub(super) fn ensure_active(&self, operation: Operation) -> Result<(), SessionError> {
        if self.state == LifecycleState::Active {
            Ok(())
        } else {
            Err(SessionError::InvalidState { operation, state: self.state })
        }
    }

    fn probe_error(&mut self, error: ProbeLimitError) -> SessionError {
        self.probes.use_cell_mode();
        SessionError::Probe(error)
    }

    fn ensure_probe_active(&mut self) -> Result<(), SessionError> {
        if self.state == LifecycleState::Active {
            Ok(())
        } else {
            self.probes.use_cell_mode();
            Err(SessionError::InvalidState { operation: Operation::Probe, state: self.state })
        }
    }

    fn admit_resize(
        &mut self,
        size: TerminalSize,
        record: Option<&crate::TerminalInputEvent>,
        at_ms: u64,
    ) -> Result<Vec<ProbeEvent>, SessionError> {
        self.ensure_probe_active()?;
        if !size.is_valid() {
            return Err(SessionError::InvalidSize(size));
        }
        let events = if let Some(record) = record {
            self.probes.resize_record(record, at_ms).map_err(SessionError::ProbeCoordination)?
        } else {
            self.probes.resize(at_ms).map_err(SessionError::ProbeCoordination)?
        };
        self.size = size;
        self.screen_geometry =
            TerminalScreenGeometry::new(self.screen_mode, size, self.screen_geometry.footer_height);
        Ok(events)
    }

    pub(super) fn ensure_output_ready(&mut self, operation: Operation) -> Result<(), SessionError> {
        self.ensure_active(operation)?;
        if self.output_fenced {
            return Err(SessionError::OutputFenced);
        }
        if self.output_recovery_pending() {
            self.cleanup_output().map_err(SessionError::Io)?;
            if self.output_recovery_pending() {
                return Err(SessionError::Io(TerminalIoError::Failed));
            }
        }
        Ok(())
    }

    pub(crate) fn fence_output(&mut self) {
        self.output_fenced = true;
    }

    /// Clear an output fence only after lifecycle-owned cleanup succeeds.
    ///
    /// A fenced session rejects every ordinary write because a caller may
    /// have completed only part of a multi-command frame. Recovery adapters
    /// must first close any owned control sequence and then explicitly clear
    /// the fence before sending their bounded Kitty cleanup envelope.
    ///
    /// # Errors
    ///
    /// Returns [`SessionError`] when the session is inactive or cleanup cannot
    /// be completed. In either case the fence remains set.
    pub fn clear_output_fence_after_cleanup(&mut self) -> Result<(), SessionError> {
        self.ensure_active(Operation::Write)?;
        if !self.output_fenced {
            return Ok(());
        }
        self.cleanup_output().map_err(SessionError::Io)?;
        if self.output_recovery_pending() {
            return Err(SessionError::Io(TerminalIoError::Failed));
        }
        self.output_fenced = false;
        Ok(())
    }

    /// Return whether a partial output frame currently fences this session.
    #[must_use]
    pub const fn output_is_fenced(&self) -> bool {
        self.output_fenced
    }

    pub(super) fn ensure_control_ready(
        &mut self,
        operation: Operation,
        own_retry: u8,
    ) -> Result<(), SessionError> {
        self.ensure_active(operation)?;
        if self.output_fenced {
            return Err(SessionError::OutputFenced);
        }
        let pending_control = self.output.pending_control().is_some();
        let retrying_mouse_modes = own_retry == (RETRY_MOUSE_TRACKING | RETRY_SGR_MOUSE)
            && self.control_retry & own_retry != 0
            && self.control_retry & !own_retry == 0
            && !self.output.cleanup_required();
        if pending_control && retrying_mouse_modes {
            self.cleanup_pending_control().map_err(SessionError::Io)?;
        } else if pending_control
            || self.output.cleanup_required()
            || self.control_retry & !own_retry != 0
        {
            self.cleanup_output().map_err(SessionError::Io)?;
        }
        Ok(())
    }

    pub(super) const fn output_recovery_pending(&self) -> bool {
        self.output.cleanup_required() || self.control_retry != 0
    }

    pub(super) const fn pending_restore_intent(&self) -> RestoreIntent {
        RestoreIntent {
            raw_mode: self.intent.raw_mode,
            alternate_screen: self.intent.alternate_screen,
            synchronized_output: self.intent.synchronized_output
                || self.output.synchronized_output()
                || self.control_retry & RETRY_SYNCHRONIZED_OUTPUT != 0,
            cursor_hidden: self.intent.cursor_hidden
                || self.output.cursor_hidden()
                || self.control_retry & RETRY_CURSOR != 0,
        }
    }

    pub(super) const fn pending_mouse_modes(&self) -> (bool, bool) {
        (
            self.mouse_tracking || self.control_retry & RETRY_MOUSE_TRACKING != 0,
            self.sgr_mouse || self.control_retry & RETRY_SGR_MOUSE != 0,
        )
    }

    pub(super) const fn pending_input_modes(&self) -> (bool, bool) {
        (
            self.focus_reporting || self.control_retry & RETRY_FOCUS_REPORTING != 0,
            self.enhanced_keyboard || self.control_retry & RETRY_ENHANCED_KEYBOARD != 0,
        )
    }
}

fn terminal_input_bytes(record: &crate::TerminalInputEvent) -> usize {
    let event_bytes = match &record.event {
        crate::InputEvent::Text(text) | crate::InputEvent::Paste(text) => text.len(),
        crate::InputEvent::Key(key) => {
            let name_bytes = match &key.key {
                Key::Named(name) => name.len(),
                _ => 0,
            };
            name_bytes.saturating_add(key.text.as_ref().map_or(0, String::len))
        }
        crate::InputEvent::Reply { command, payload, .. } => {
            command.len().saturating_add(payload.len())
        }
        crate::InputEvent::Control { command, .. } => command.len(),
        crate::InputEvent::Composition { preedit, .. } => preedit.len(),
        crate::InputEvent::Mouse(_)
        | crate::InputEvent::Focus(_)
        | crate::InputEvent::Resize(_)
        | crate::InputEvent::Signal(_)
        | crate::InputEvent::Eof => 0,
        crate::InputEvent::Error(error) => error
            .expected
            .len()
            .saturating_add(error.received.len())
            .saturating_add(error.remedy.len()),
    };
    record.route_generation.len().saturating_add(event_bytes)
}
