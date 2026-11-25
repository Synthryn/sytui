//! Input admission on the session: parser setup, feeds, coalescing and draining.

use super::input_coalesce::coalesce_pointer_motion;
use super::types::{
    CompletedInput, InputDeadlineMetadata, InputDrain, InputFeedAck, NativeHitTestWitness,
    PendingInput, PendingWork, input_drain_snapshot, parse_binding_id,
    pending_input_records_resident_bytes, pending_input_resident_bytes,
    pending_inputs_from_records,
};
use super::worker::bound_target_handle;
use super::{
    BindingError, BindingResult, CompositionPhase, HitTestResult, HostHandle, InputControlKind,
    InputErrorClass, InputErrorCode, InputEvent, InputParser, InputReplyKind, Key, MouseAction,
    MouseButton, NativeHitTestReceipt, NativeInputEvent, NativeInputTarget, NativeResizeAck,
    NativeSession, Ordering, ProtocolSemanticEvent, TargetBinding, TerminalInputEvent,
    TerminalSignal, VisualLayer, assemble_input,
};

mod names;
mod observation;
pub(crate) use names::{
    composition_phase_name, control_kind_name, error_class_name, error_code_name, key_name,
    key_phase_name, modifier_names, parse_composition_cursor, parse_composition_phase,
    parse_signal, reply_kind_name, signal_name,
};
pub(crate) use observation::{
    blank_native_input_event, native_hit_test_receipt, native_input_event,
    native_input_unavailable_event, populate_native_input_event,
};

impl NativeSession {
    /// Configure the standalone Escape window before the native session starts.
    ///
    /// # Errors
    ///
    /// Rejects a zero timeout or a poisoned session lock.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn set_standalone_escape_timeout_handle(&self, timeout_ms: u32) -> BindingResult<()> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        state.input_parser.set_standalone_escape_timeout_ms(u64::from(timeout_ms)).map_err(
            |cause| {
                BindingError::invalid_input("standalone Escape timeout must be positive")
                    .with_source(&cause)
            },
        )
    }

    /// Admit bounded terminal bytes and turn complete records into protocol
    /// events. Parsing is performed against cloned parser/assembler state so a
    /// rejected queue admission does not consume an event sequence.
    ///
    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    pub fn feed_input_handle(&self, bytes: &[u8]) -> BindingResult<u32> {
        self.feed_input_with_admission_handle(bytes).map(|acknowledgement| acknowledgement.count)
    }

    /// Admits terminal bytes and returns the native id assigned to the
    /// resulting event group in the same critical section as its count.
    ///
    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn feed_input_with_admission_handle(&self, bytes: &[u8]) -> BindingResult<InputFeedAck> {
        if bytes.is_empty() {
            self.ensure_input_admission_available()?;
            return Ok(InputFeedAck { count: 0, admission_id: None });
        }
        let _dispatch = self
            .wake_dispatch
            .lock()
            .map_err(|_| BindingError::internal("native session wake dispatch lock is poisoned"))?;
        let (event_count, should_wake, admission_id) = self.admit_input_bytes(bytes)?;
        self.worker.notify();
        if should_wake {
            self.wake_count.fetch_add(1, Ordering::AcqRel);
            self.dispatch_wake_locked()?;
        }
        let count = u32::try_from(event_count).map_err(|_| {
            BindingError::internal("native input queue length exceeds Node-API range")
        })?;
        Ok(InputFeedAck {
            count,
            admission_id: admission_id.map(|admission_id| admission_id.to_string()),
        })
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn pending_input_deadline_handle(&self) -> BindingResult<InputDeadlineMetadata> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        state.ensure_worker_available()?;
        state.ensure_output_synchronized()?;
        Ok(InputDeadlineMetadata {
            pending: state.input_parser.pending_deadline_at_ms().is_some(),
            generation: state.input_deadline_generation,
            origin: state.input_parser.pending_deadline_at_ms().map_or(0, |deadline| {
                deadline.saturating_sub(state.input_parser.pending_timeout_ms())
            }),
            timeout_ms: u32::try_from(state.input_parser.pending_timeout_ms())
                .map_err(|_| BindingError::internal("native input timeout exceeds uint32"))?,
        })
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    pub fn advance_input_handle(&self, generation: &str) -> BindingResult<InputFeedAck> {
        let expected = parse_binding_id(generation, "input deadline generation", true)?;
        self.admit_parser_operation_for_generation(Some(expected), false, |parser, timestamp| {
            let deadline = parser.pending_deadline_at_ms().unwrap_or(timestamp);
            parser.advance_with_offsets(deadline)
        })
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn resize_handle(&self, columns: u32, rows: u32) -> BindingResult<NativeResizeAck> {
        let columns = u16::try_from(columns)
            .map_err(|_| BindingError::invalid_input("terminal columns are out of range"))?;
        let rows = u16::try_from(rows)
            .map_err(|_| BindingError::invalid_input("terminal rows are out of range"))?;
        if columns == 0 || rows == 0 {
            return Err(BindingError::invalid_input("terminal dimensions must be non-zero"));
        }
        let _dispatch = self
            .wake_dispatch
            .lock()
            .map_err(|_| BindingError::internal("native session wake dispatch lock is poisoned"))?;
        let should_wake = self.admit_resize(columns, rows)?;
        self.worker.notify();
        if should_wake.0 {
            self.wake_count.fetch_add(1, Ordering::AcqRel);
            self.dispatch_wake_locked()?;
        }
        Ok(NativeResizeAck {
            columns: u32::from(columns),
            rows: u32::from(rows),
            sequence: should_wake.1.to_string(),
            woke: should_wake.0,
        })
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn admit_input_bytes(&self, bytes: &[u8]) -> BindingResult<(usize, bool, Option<u64>)> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        state.ensure_worker_available()?;
        state.ensure_output_synchronized()?;
        let input_limit = state.input_parser.limits().max_input_bytes;
        if bytes.len() > input_limit {
            return Err(BindingError::invalid_input(
                "terminal input exceeds the bounded parser feed size",
            ));
        }
        let mut parser = state.input_parser.clone();
        let mut assembler = state.assembler()?.clone();
        let timestamp = state.next_input_timestamp;
        let next_timestamp = timestamp
            .checked_add(1)
            .ok_or_else(|| BindingError::internal("native input timestamp sequence exhausted"))?;
        let session_generation = parser.session_generation();
        let route_generation = parser.route_generation().to_owned();
        // The parser stops early when one chunk fills its event budget or it discards a
        // malformed sequence, and hands back what it did not read: keep feeding that.
        let mut parsed_events = Vec::new();
        let mut offsets = Vec::new();
        let mut unread = bytes;
        while !unread.is_empty() {
            let (parsed, chunk_offsets) = parser.feed_with_generation_and_offsets(
                unread,
                timestamp,
                session_generation,
                &route_generation,
            );
            parsed_events.extend(parsed.events);
            offsets.extend(chunk_offsets);
            if parsed.accepted_bytes == 0 || parsed.accepted_bytes > unread.len() {
                return Err(BindingError::invalid_input(
                    "terminal input was refused by the bounded parser",
                ));
            }
            unread = &unread[parsed.accepted_bytes..];
        }
        coalesce_pointer_motion(&mut parsed_events, &mut offsets);
        let events = assemble_input(parsed_events, offsets, &mut assembler)?;
        let terminal_input_invalidates_graphics = !events.is_empty();
        let next_deadline_generation = state
            .input_deadline_generation
            .checked_add(1)
            .ok_or_else(|| BindingError::internal("native input deadline generation exhausted"))?;
        let event_count = events.len();
        if state.pending_work_len().saturating_add(events.len()) > state.event_limit {
            return Err(BindingError::invalid_state(crate::messages::QUEUE_FULL_REFUSAL));
        }
        let (applied_transaction, applied_context, context_allocated_bytes) =
            state.applied_input_context()?;
        let pending_bytes = pending_input_records_resident_bytes(&events)?;
        let next_pending_work_bytes = state.checked_pending_input_total(
            pending_bytes,
            &applied_context,
            context_allocated_bytes,
        )?;
        let (admission_id, next_admission) = if events.is_empty() {
            (None, None)
        } else {
            let admission_id = state.next_input_admission;
            let next_admission = admission_id.checked_add(1).ok_or_else(|| {
                BindingError::internal("native input admission sequence exhausted")
            })?;
            (Some(admission_id), Some(next_admission))
        };
        let mut pending_inputs = pending_inputs_from_records(
            events,
            admission_id.unwrap_or(0),
            applied_transaction,
            &applied_context,
            context_allocated_bytes,
        )?;
        let was_empty = !state.has_pending_work();
        state.input_parser = parser;
        state.assembler = Some(assembler);
        state.next_input_timestamp = next_timestamp;
        state.input_deadline_generation = next_deadline_generation;
        if terminal_input_invalidates_graphics {
            // Input may carry a correlated negative probe reply; republish after worker correlation.
            state.native_graphics_evidence = None;
        }
        if let Some(admission_id) = admission_id {
            for pending in &mut pending_inputs {
                pending.admission_id = admission_id;
            }
            state.work.extend(pending_inputs.into_iter().map(PendingWork::Input));
            state.pending_work_bytes = next_pending_work_bytes;
            state.next_input_admission = next_admission.ok_or_else(|| {
                BindingError::internal("native input admission sequence was missing")
            })?;
        }
        Ok((event_count, was_empty && event_count > 0, admission_id))
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn admit_resize(&self, columns: u16, rows: u16) -> BindingResult<(bool, u64)> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        state.ensure_worker_available()?;
        state.ensure_output_synchronized()?;
        if state.pending_work_len() >= state.event_limit {
            return Err(BindingError::invalid_state(crate::messages::QUEUE_FULL_REFUSAL));
        }
        let timestamp = state.next_input_timestamp;
        let next_timestamp = timestamp
            .checked_add(1)
            .ok_or_else(|| BindingError::internal("native input timestamp sequence exhausted"))?;
        let mut parser = state.input_parser.clone();
        let mut assembler = state.assembler()?.clone();
        // The worker publishes the size its probes were armed with. While they wait for replies,
        // a resize to that size (with no other resize admitted since) changes nothing a reply in
        // flight depends on, so it must not fence those replies. Once they settle, a resize
        // always re-probes: the terminal's pixel geometry can change under the same cell grid.
        let unchanged = state.startup_probes_in_flight
            && state.last_resize.is_none_or(|last| last == (columns, rows))
            && state.terminal_observation.as_ref().is_some_and(|observation| {
                observation.columns == u32::from(columns) && observation.rows == u32::from(rows)
            });
        let records = if unchanged {
            parser.resize_unchanged(columns, rows, timestamp)
        } else {
            parser.resize(columns, rows, timestamp)
        };
        let offsets = vec![None; records.len()];
        let mut events = assemble_input(records, offsets, &mut assembler)?;
        let next_deadline_generation = state
            .input_deadline_generation
            .checked_add(1)
            .ok_or_else(|| BindingError::internal("native input deadline generation exhausted"))?;
        let Some(event) = events.pop() else {
            return Err(BindingError::internal(
                "native resize parser did not produce one protocol event",
            ));
        };
        if !events.is_empty() {
            return Err(BindingError::internal(
                "native resize parser produced multiple protocol events",
            ));
        }
        let sequence = match event.protocol_event.as_ref() {
            Some(ProtocolSemanticEvent::Resize { sequence, .. }) => sequence.get(),
            _ => {
                return Err(BindingError::internal(
                    "native resize parser produced a non-resize event",
                ));
            }
        };
        let (applied_transaction, applied_context, context_allocated_bytes) =
            state.applied_input_context()?;
        let admission_id = state.next_input_admission;
        let next_admission = admission_id
            .checked_add(1)
            .ok_or_else(|| BindingError::internal("native input admission sequence exhausted"))?;
        let resident_bytes =
            pending_input_resident_bytes(event.protocol_event.as_ref(), &event.record)?;
        let next_pending_work_bytes = state.checked_pending_input_total(
            resident_bytes,
            &applied_context,
            context_allocated_bytes,
        )?;
        let pending = PendingInput {
            protocol_event: event.protocol_event,
            record: event.record,
            arrived_at_ms: crate::terminal::input_arrival_ms(),
            input_offset: event.input_offset,
            sequence: event.sequence,
            target: None,
            hit_test: None,
            admission_id,
            transaction: applied_transaction,
            context: applied_context,
            context_bytes: context_allocated_bytes,
            resident_bytes,
        };
        let was_empty = !state.has_pending_work();
        state.frame_columns = columns;
        state.frame_rows = rows;
        state.last_resize = Some((columns, rows));
        state.native_graphics_evidence = None;
        state.input_parser = parser;
        state.assembler = Some(assembler);
        state.next_input_timestamp = next_timestamp;
        state.input_deadline_generation = next_deadline_generation;
        state.next_input_admission = next_admission;
        state.work.push_back(PendingWork::Resize { columns, rows, pending, unchanged });
        state.pending_work_bytes = next_pending_work_bytes;
        Ok((was_empty, sequence))
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    pub fn eof_handle(&self) -> BindingResult<InputFeedAck> {
        self.admit_parser_operation(InputParser::eof)
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    pub fn signal_handle(&self, signal: &str) -> BindingResult<InputFeedAck> {
        self.ensure_input_admission_available()?;
        let signal = parse_signal(signal)?;
        self.admit_parser_operation_with(
            matches!(
                signal,
                TerminalSignal::Interrupt
                    | TerminalSignal::Terminate
                    | TerminalSignal::Quit
                    | TerminalSignal::Hangup
            ),
            move |parser, timestamp| parser.signal(signal, timestamp),
        )
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    pub fn composition_handle(
        &self,
        phase: &str,
        preedit: String,
        cursor: u32,
    ) -> BindingResult<InputFeedAck> {
        self.ensure_input_admission_available()?;
        let phase = parse_composition_phase(phase)?;
        let cursor = parse_composition_cursor(cursor)?;
        self.admit_parser_operation(move |parser, timestamp| {
            parser.composition(phase, &preedit, cursor, timestamp)
        })
    }

    fn admit_parser_operation<Operation>(&self, operation: Operation) -> BindingResult<InputFeedAck>
    where
        Operation: FnOnce(&mut InputParser, u64) -> Vec<TerminalInputEvent>,
    {
        self.admit_parser_operation_with(false, operation)
    }

    fn admit_parser_operation_with<Operation>(
        &self,
        control_plane: bool,
        operation: Operation,
    ) -> BindingResult<InputFeedAck>
    where
        Operation: FnOnce(&mut InputParser, u64) -> Vec<TerminalInputEvent>,
    {
        self.admit_parser_operation_for_generation(None, control_plane, |parser, timestamp| {
            let records = operation(parser, timestamp);
            let offsets = vec![None; records.len()];
            (records, offsets)
        })
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn admit_parser_operation_for_generation<Operation>(
        &self,
        expected_generation: Option<u64>,
        control_plane: bool,
        operation: Operation,
    ) -> BindingResult<InputFeedAck>
    where
        Operation: FnOnce(&mut InputParser, u64) -> (Vec<TerminalInputEvent>, Vec<Option<u64>>),
    {
        let _dispatch = self
            .wake_dispatch
            .lock()
            .map_err(|_| BindingError::internal("native session wake dispatch lock is poisoned"))?;
        let (event_count, should_wake, admission_id) = {
            let mut state = self
                .state
                .lock()
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
            if state.disposed {
                return Err(BindingError::invalid_state("native session is already disposed"));
            }
            state.ensure_worker_available()?;
            state.ensure_output_synchronized()?;
            if expected_generation
                .is_some_and(|expected| expected != state.input_deadline_generation)
            {
                return Ok(InputFeedAck { count: 0, admission_id: None });
            }
            let timestamp = state.next_input_timestamp;
            let mut parser = state.input_parser.clone();
            let mut assembler = state.assembler()?.clone();
            let (records, offsets) = operation(&mut parser, timestamp);
            let next_timestamp = parser.last_timestamp().checked_add(1).ok_or_else(|| {
                BindingError::internal("native input timestamp sequence exhausted")
            })?;
            let next_deadline_generation =
                state.input_deadline_generation.checked_add(1).ok_or_else(|| {
                    BindingError::internal("native input deadline generation exhausted")
                })?;
            let events = assemble_input(records, offsets, &mut assembler)?;
            let event_count = events.len();
            if state.pending_work_len().saturating_add(event_count) > state.event_limit {
                return Err(BindingError::invalid_state(crate::messages::QUEUE_FULL_REFUSAL));
            }
            let (applied_transaction, applied_context, context_allocated_bytes) =
                state.applied_input_context()?;
            let pending_bytes = pending_input_records_resident_bytes(&events)?;
            let next_pending_work_bytes = if control_plane {
                state.checked_control_input_total(
                    pending_bytes,
                    &applied_context,
                    context_allocated_bytes,
                )?
            } else {
                state.checked_pending_input_total(
                    pending_bytes,
                    &applied_context,
                    context_allocated_bytes,
                )?
            };
            let (admission_id, next_admission) = if events.is_empty() {
                (None, None)
            } else {
                let admission_id = state.next_input_admission;
                let next_admission = admission_id.checked_add(1).ok_or_else(|| {
                    BindingError::internal("native input admission sequence exhausted")
                })?;
                (Some(admission_id), Some(next_admission))
            };
            let mut pending_inputs = pending_inputs_from_records(
                events,
                admission_id.unwrap_or(0),
                applied_transaction,
                &applied_context,
                context_allocated_bytes,
            )?;
            let was_empty = !state.has_pending_work();
            state.input_parser = parser;
            state.assembler = Some(assembler);
            state.next_input_timestamp = next_timestamp;
            state.input_deadline_generation = next_deadline_generation;
            if let Some(admission_id) = admission_id {
                state.native_graphics_evidence = None;
                for pending in &mut pending_inputs {
                    pending.admission_id = admission_id;
                }
                state.work.extend(pending_inputs.into_iter().map(PendingWork::Input));
                state.pending_work_bytes = next_pending_work_bytes;
                state.next_input_admission = next_admission.ok_or_else(|| {
                    BindingError::internal("native input admission sequence was missing")
                })?;
            }
            (event_count, was_empty && event_count > 0, admission_id)
        };
        self.worker.notify();
        if should_wake {
            self.wake_count.fetch_add(1, Ordering::AcqRel);
            self.dispatch_wake_locked()?;
        }
        let count = u32::try_from(event_count).map_err(|_| {
            BindingError::internal("native input queue length exceeds Node-API range")
        })?;
        Ok(InputFeedAck {
            count,
            admission_id: admission_id.map(|admission_id| admission_id.to_string()),
        })
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn drain_input_events_handle(&self, maximum: u32) -> BindingResult<Vec<u8>> {
        let requested = maximum;
        let maximum = usize::try_from(maximum)
            .map_err(|_| BindingError::invalid_input("input drain count is out of range"))?;
        {
            let state = self
                .state
                .lock()
                .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
            if state.disposed {
                return Err(BindingError::invalid_state("native session is already disposed"));
            }
            state.ensure_input_drain_available()?;
            let count = maximum.min(state.completed_input.len());
            if state.completed_input.iter().take(count).any(|result| {
                matches!(
                    result,
                    CompletedInput::Event(pending) if pending.protocol_event.is_none()
                ) || matches!(result, CompletedInput::Unavailable(_))
            }) {
                return Err(BindingError::invalid_state(
                    "rich native input requires the provenance drain",
                ));
            }
        }
        Ok(self.drain_input_events_with_provenance_handle(requested)?.bytes)
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn drain_input_events_with_provenance_handle(
        &self,
        maximum: u32,
    ) -> BindingResult<InputDrain> {
        let maximum = usize::try_from(maximum)
            .map_err(|_| BindingError::invalid_input("input drain count is out of range"))?;
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        if let Some(CompletedInput::Error(error)) =
            state.completed_input.front().filter(|_| maximum > 0)
        {
            let error = error.clone();
            let _ = state.completed_input.pop_front();
            return Err(error);
        }
        let drain = input_drain_snapshot(&state, maximum)?;
        let count = drain.events.len();
        for _ in 0..count {
            let completed = state.completed_input.pop_front().ok_or_else(|| {
                BindingError::internal("native input completion queue changed while draining")
            })?;
            let resident_bytes = match completed {
                CompletedInput::Event(pending) | CompletedInput::Unavailable(pending) => {
                    pending.resident_bytes
                }
                CompletedInput::Error(_) => {
                    return Err(BindingError::internal(
                        "native input completion queue changed while draining",
                    ));
                }
            };
            state.release_pending_work(resident_bytes)?;
        }
        Ok(drain)
    }

    /// Clones the next bounded provenance drain without consuming it.
    ///
    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn preview_input_events_with_provenance_handle(
        &self,
        maximum: u32,
    ) -> BindingResult<InputDrain> {
        let maximum = usize::try_from(maximum)
            .map_err(|_| BindingError::invalid_input("input preview count is out of range"))?;
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        input_drain_snapshot(&state, maximum)
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub fn pending_input_events_handle(&self) -> BindingResult<usize> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        Ok(state.pending_input_len())
    }
}

#[cfg(test)]
mod timeout_tests;
