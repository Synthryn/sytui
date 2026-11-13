use super::types::*;
use super::worker::*;
use super::*;

impl NativeSession {
    /// Configure the standalone Escape window before the native session starts.
    ///
    /// # Errors
    ///
    /// Rejects a zero timeout or a poisoned session lock.
    pub fn set_standalone_escape_timeout_handle(&self, timeout_ms: u32) -> BindingResult<()> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        state
            .input_parser
            .set_standalone_escape_timeout_ms(u64::from(timeout_ms))
            .map_err(|_| BindingError::invalid_input("standalone Escape timeout must be positive"))
    }

    /// Admit bounded terminal bytes and turn complete records into protocol
    /// events. Parsing is performed against cloned parser/assembler state so a
    /// rejected queue admission does not consume an event sequence.
    pub fn feed_input_handle(&self, bytes: &[u8]) -> BindingResult<u32> {
        self.feed_input_with_admission_handle(bytes).map(|acknowledgement| acknowledgement.count)
    }

    /// Admits terminal bytes and returns the native id assigned to the
    /// resulting event group in the same critical section as its count.
    #[expect(
        clippy::too_many_lines,
        reason = "Input admission keeps parser cloning, byte accounting, and authority invalidation atomic."
    )]
    pub fn feed_input_with_admission_handle(&self, bytes: &[u8]) -> BindingResult<InputFeedAck> {
        if bytes.is_empty() {
            self.ensure_input_admission_available()?;
            return Ok(InputFeedAck { count: 0, admission_id: None });
        }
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
            let input_limit = state.input_parser.limits().max_input_bytes;
            if bytes.len() > input_limit {
                return Err(BindingError::invalid_input(
                    "terminal input exceeds the bounded parser feed size",
                ));
            }
            let mut parser = state.input_parser.clone();
            let mut assembler = state.assembler()?.clone();
            let timestamp = state.next_input_timestamp;
            let next_timestamp = timestamp.checked_add(1).ok_or_else(|| {
                BindingError::internal("native input timestamp sequence exhausted")
            })?;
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
            let events = assemble_input(parsed_events, offsets, &mut assembler)?;
            let terminal_input_invalidates_graphics = !events.is_empty();
            let next_deadline_generation =
                state.input_deadline_generation.checked_add(1).ok_or_else(|| {
                    BindingError::internal("native input deadline generation exhausted")
                })?;
            let event_count = events.len();
            if state.pending_work_len().saturating_add(events.len()) > state.event_limit {
                return Err(BindingError::invalid_state("native session event queue is full"));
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

    pub fn advance_input_handle(&self, generation: &str) -> BindingResult<InputFeedAck> {
        let expected = parse_binding_id(generation, "input deadline generation", true)?;
        self.admit_parser_operation_for_generation(Some(expected), false, |parser, timestamp| {
            let deadline = parser.pending_deadline_at_ms().unwrap_or(timestamp);
            parser.advance_with_offsets(deadline)
        })
    }

    #[expect(
        clippy::too_many_lines,
        reason = "Resize admission keeps parser cloning, byte accounting, and viewport publication atomic."
    )]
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
        let should_wake = {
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
                return Err(BindingError::invalid_state("native session event queue is full"));
            }
            let timestamp = state.next_input_timestamp;
            let next_timestamp = timestamp.checked_add(1).ok_or_else(|| {
                BindingError::internal("native input timestamp sequence exhausted")
            })?;
            let mut parser = state.input_parser.clone();
            let mut assembler = state.assembler()?.clone();
            let records = parser.resize(columns, rows, timestamp);
            let offsets = vec![None; records.len()];
            let mut events = assemble_input(records, offsets, &mut assembler)?;
            let next_deadline_generation =
                state.input_deadline_generation.checked_add(1).ok_or_else(|| {
                    BindingError::internal("native input deadline generation exhausted")
                })?;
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
            let next_admission = admission_id.checked_add(1).ok_or_else(|| {
                BindingError::internal("native input admission sequence exhausted")
            })?;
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
            state.native_graphics_evidence = None;
            state.input_parser = parser;
            state.assembler = Some(assembler);
            state.next_input_timestamp = next_timestamp;
            state.input_deadline_generation = next_deadline_generation;
            state.next_input_admission = next_admission;
            state.work.push_back(PendingWork::Resize { columns, rows, pending });
            state.pending_work_bytes = next_pending_work_bytes;
            (was_empty, sequence)
        };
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

    pub fn eof_handle(&self) -> BindingResult<InputFeedAck> {
        self.admit_parser_operation(InputParser::eof)
    }

    pub fn signal_handle(&self, signal: &str) -> BindingResult<InputFeedAck> {
        self.ensure_input_admission_available()?;
        let signal = match signal {
            "interrupt" => TerminalSignal::Interrupt,
            "terminate" => TerminalSignal::Terminate,
            "quit" => TerminalSignal::Quit,
            "hangup" => TerminalSignal::Hangup,
            "suspend" => TerminalSignal::Suspend,
            "window-change" => TerminalSignal::WindowChange,
            _ => {
                return Err(BindingError::invalid_input(
                    "native input signal is not a supported normalized signal",
                ));
            }
        };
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

    pub fn composition_handle(
        &self,
        phase: &str,
        preedit: String,
        cursor: u32,
    ) -> BindingResult<InputFeedAck> {
        self.ensure_input_admission_available()?;
        let phase = match phase {
            "start" => CompositionPhase::Start,
            "update" => CompositionPhase::Update,
            "end" => CompositionPhase::End,
            "cancel" => CompositionPhase::Cancel,
            _ => {
                return Err(BindingError::invalid_input(
                    "native composition phase is not supported",
                ));
            }
        };
        let cursor = usize::try_from(cursor).map_err(|_| {
            BindingError::invalid_input("native composition cursor is out of range")
        })?;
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
                return Err(BindingError::invalid_state("native session event queue is full"));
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

pub(crate) fn native_input_event(pending: &PendingInput) -> BindingResult<NativeInputEvent> {
    let mut native = empty_native_input_event(pending)?;
    populate_native_input_event(&mut native, &pending.record.event)?;
    Ok(native)
}

pub(crate) fn native_hit_test_witness(pending: &PendingInput) -> NativeHitTestWitness {
    NativeHitTestWitness {
        sequence: pending.sequence,
        admission_id: Some(pending.admission_id),
        transaction: pending.transaction,
        session_generation: pending.context.session_generation,
        scene_revision: pending.context.scene_revision,
        root_epoch: pending.context.root_epoch,
        pointer_id: match pending.protocol_event.as_ref() {
            Some(ProtocolSemanticEvent::Pointer { pointer, .. }) => pointer.get(),
            _ => 0,
        },
    }
}

pub(crate) fn native_hit_test_receipt(
    result: &HitTestResult,
    target_bindings: &[TargetBinding],
    witness: NativeHitTestWitness,
) -> BindingResult<NativeHitTestReceipt> {
    let target = public_hit_test_handle(result.target_handle(), target_bindings, "hit target")?;
    let owner = public_hit_test_handle(result.owner_handle(), target_bindings, "hit owner")?;
    let visible_rect = result.visible_rect();
    Ok(NativeHitTestReceipt {
        sequence: witness.sequence.to_string(),
        admission_id: witness.admission_id.map(|value| value.to_string()),
        transaction: witness.transaction.to_string(),
        session_generation: witness.session_generation.to_string(),
        scene_revision: witness.scene_revision.to_string(),
        root_epoch: witness.root_epoch.to_string(),
        pointer_id: witness.pointer_id.to_string(),
        target: native_input_target(target),
        owner: native_input_target(owner),
        column: u32::try_from(result.column())
            .map_err(|_| BindingError::internal("native hit-test column exceeds Node-API range"))?,
        row: u32::try_from(result.row())
            .map_err(|_| BindingError::internal("native hit-test row exceeds Node-API range"))?,
        visible_rect: crate::NativeGeometryRect {
            column: i32::try_from(visible_rect.column).map_err(|_| {
                BindingError::internal("native hit-test visible column exceeds Node-API range")
            })?,
            row: i32::try_from(visible_rect.row).map_err(|_| {
                BindingError::internal("native hit-test visible row exceeds Node-API range")
            })?,
            width: visible_rect.width,
            height: visible_rect.height,
        },
        layer: native_visual_layer(result.layer()),
        paint_order: u32::try_from(result.paint_order()).map_err(|_| {
            BindingError::internal("native hit-test paint order exceeds Node-API range")
        })?,
        captured: result.captured(),
        selection_start_allowed: result.selection_start_allowed(),
    })
}

pub(crate) fn public_hit_test_handle(
    handle: HostHandle,
    target_bindings: &[TargetBinding],
    label: &str,
) -> BindingResult<HostHandle> {
    if target_bindings.is_empty() {
        return Ok(handle);
    }
    bound_target_handle(handle, target_bindings).map_err(|error| {
        BindingError::invalid_input(format!("native {label} binding failed: {}", error.message()))
    })
}

pub(crate) fn native_input_target(target: HostHandle) -> NativeInputTarget {
    NativeInputTarget {
        session: target.session().get().to_string(),
        node: target.node().get().to_string(),
        generation: target.generation().get().to_string(),
    }
}

pub(crate) fn native_visual_layer(layer: VisualLayer) -> String {
    match layer {
        VisualLayer::Content => String::from("content"),
        VisualLayer::Chrome => String::from("chrome"),
        VisualLayer::Popover => String::from("popover"),
        VisualLayer::Modal => String::from("modal"),
        VisualLayer::System => String::from("system"),
    }
}

pub(crate) fn native_input_unavailable_event(
    pending: &PendingInput,
) -> BindingResult<NativeInputEvent> {
    let mut native = empty_native_input_event(pending)?;
    native.target = None;
    native.hit_test_present = false;
    native.kind = String::from("error");
    native.error_code = Some(error_code_name(InputErrorCode::Truncated));
    native.error_class = Some(error_class_name(InputErrorClass::InvalidInput));
    native.terminal_outcome = Some(String::from("unavailable"));
    native.retryability = Some(String::from("never"));
    native.expected = Some(vec![String::from("native input admission to complete")]);
    native.received = Some(vec![String::from("native output recovery failed")]);
    native.remedy = Some(String::from("restart the native session before retrying input"));
    Ok(native)
}

pub(crate) fn empty_native_input_event(pending: &PendingInput) -> BindingResult<NativeInputEvent> {
    let hit_test = pending
        .hit_test
        .as_ref()
        .map(|result| {
            native_hit_test_receipt(
                result,
                &pending.context.target_bindings,
                native_hit_test_witness(pending),
            )
        })
        .transpose()?;
    Ok(NativeInputEvent {
        sequence: pending.sequence.to_string(),
        route_generation: pending.record.route_generation.clone(),
        input_offset: pending.input_offset.map(|offset| offset.to_string()),
        kind: String::new(),
        target: pending.target.as_ref().map(|target| NativeInputTarget {
            session: target.session.to_string(),
            node: target.node.to_string(),
            generation: target.generation.to_string(),
        }),
        hit_test_present: matches!(
            pending.protocol_event.as_ref(),
            Some(ProtocolSemanticEvent::Pointer { .. })
        ),
        hit_test,
        pointer_id: match pending.protocol_event.as_ref() {
            Some(ProtocolSemanticEvent::Pointer { pointer, .. }) => Some(pointer.get().to_string()),
            _ => None,
        },
        key: None,
        modifiers: None,
        event_type: None,
        shifted_key: None,
        base_layout_key: None,
        text: None,
        action: None,
        button: None,
        column: None,
        row: None,
        delta: None,
        delta_column: None,
        focused: None,
        reply_kind: None,
        command: None,
        payload: None,
        control_kind: None,
        recognized: None,
        columns: None,
        rows: None,
        signal: None,
        composition: None,
        preedit: None,
        composition_cursor: None,
        error_code: None,
        error_class: None,
        terminal_outcome: None,
        retryability: None,
        expected: None,
        received: None,
        remedy: None,
    })
}

pub(crate) fn populate_native_input_event(
    native: &mut NativeInputEvent,
    event: &InputEvent,
) -> BindingResult<()> {
    match event {
        InputEvent::Text(text) => {
            native.kind = String::from("text");
            native.text = Some(text.clone());
        }
        InputEvent::Key(key) => {
            native.kind = String::from("key");
            let modifier_bits = match &key.key {
                Key::Control(_) => key.modifiers.bits() | sytui_protocol::Modifiers::CONTROL,
                _ => key.modifiers.bits(),
            };
            native.key = Some(match &key.key {
                Key::Control(value) => value.to_string(),
                key => key_name(key),
            });
            native.modifiers = Some(modifier_names(modifier_bits));
            native.event_type = Some(key_phase_name(key.phase));
            native.shifted_key = key.shifted_key.map(|value| value.to_string());
            native.base_layout_key = key.base_layout_key.map(|value| value.to_string());
            native.text.clone_from(&key.text);
        }
        InputEvent::Paste(text) => {
            native.kind = String::from("paste");
            native.text = Some(text.clone());
        }
        InputEvent::Mouse(mouse) => {
            native.kind = String::from("mouse");
            native.action = Some(match mouse.action {
                MouseAction::Press => String::from("press"),
                MouseAction::Release => String::from("release"),
                MouseAction::Motion => String::from("move"),
                MouseAction::Wheel { .. } => String::from("wheel"),
            });
            native.button = Some(match mouse.button {
                MouseButton::None => String::from("none"),
                MouseButton::Primary => String::from("primary"),
                MouseButton::Middle => String::from("middle"),
                MouseButton::Secondary => String::from("secondary"),
            });
            native.column = Some(u32::from(mouse.column));
            native.row = Some(u32::from(mouse.row));
            let (delta, delta_column) = match mouse.action {
                MouseAction::Wheel { delta, delta_column } => {
                    (i32::from(delta), i32::from(delta_column))
                }
                MouseAction::Press | MouseAction::Release | MouseAction::Motion => (0, 0),
            };
            native.delta = Some(delta);
            native.delta_column = Some(delta_column);
            native.modifiers = Some(modifier_names(mouse.modifiers.bits()));
        }
        InputEvent::Focus(focused) => {
            native.kind = String::from("focus");
            native.focused = Some(*focused);
        }
        InputEvent::Reply { kind, command, payload } => {
            native.kind = String::from("reply");
            native.reply_kind = Some(reply_kind_name(*kind));
            native.command = Some(command.clone());
            native.payload = Some(payload.clone());
        }
        InputEvent::Control { kind, command, recognized } => {
            native.kind = String::from("control");
            native.control_kind = Some(control_kind_name(*kind));
            native.command = Some(command.clone());
            native.recognized = Some(*recognized);
        }
        InputEvent::Resize(size) => {
            native.kind = String::from("resize");
            native.columns = Some(u32::from(size.columns));
            native.rows = Some(u32::from(size.rows));
        }
        InputEvent::Signal(signal) => {
            native.kind = String::from("signal");
            native.signal = Some(signal_name(*signal));
        }
        InputEvent::Composition { phase, preedit, cursor } => {
            native.kind = String::from("composition");
            native.composition = Some(composition_phase_name(*phase));
            native.preedit = Some(preedit.clone());
            native.composition_cursor = Some(u32::try_from(*cursor).map_err(|_| {
                BindingError::internal("native composition cursor exceeds Node-API range")
            })?);
        }
        InputEvent::Eof => native.kind = String::from("eof"),
        InputEvent::Error(error) => {
            native.kind = String::from("error");
            native.error_code = Some(error_code_name(error.code));
            native.error_class = Some(error_class_name(error.class));
            native.terminal_outcome = Some(String::from("rejected"));
            native.retryability = Some(String::from("after-correction"));
            native.expected = Some(vec![error.expected.clone()]);
            native.received = Some(vec![error.received.clone()]);
            native.remedy = Some(error.remedy.clone());
        }
    }
    Ok(())
}

pub(crate) fn key_name(key: &Key) -> String {
    match key {
        Key::Character(value) => value.to_string(),
        Key::Enter => String::from("Enter"),
        Key::Escape => String::from("Escape"),
        Key::Backspace => String::from("Backspace"),
        Key::Tab => String::from("Tab"),
        Key::Up => String::from("ArrowUp"),
        Key::Down => String::from("ArrowDown"),
        Key::Left => String::from("ArrowLeft"),
        Key::Right => String::from("ArrowRight"),
        Key::Home => String::from("Home"),
        Key::End => String::from("End"),
        Key::Insert => String::from("Insert"),
        Key::Delete => String::from("Delete"),
        Key::PageUp => String::from("PageUp"),
        Key::PageDown => String::from("PageDown"),
        Key::Previous => String::from("Previous"),
        Key::Function(number) => format!("F{number}"),
        Key::Control(value) => format!("Control-{value}"),
        Key::Named(value) => value.clone(),
    }
}

pub(crate) fn modifier_names(bits: u16) -> Vec<String> {
    let mut modifiers = Vec::new();
    if bits & sytui_protocol::Modifiers::SHIFT != 0 {
        modifiers.push(String::from("shift"));
    }
    if bits & sytui_protocol::Modifiers::ALT != 0 {
        modifiers.push(String::from("alt"));
    }
    if bits & sytui_protocol::Modifiers::CONTROL != 0 {
        modifiers.push(String::from("ctrl"));
    }
    if bits & sytui_protocol::Modifiers::META != 0 {
        modifiers.push(String::from("meta"));
    }
    if bits & sytui_protocol::Modifiers::SUPER != 0 {
        modifiers.push(String::from("super"));
    }
    if bits & sytui_protocol::Modifiers::HYPER != 0 {
        modifiers.push(String::from("hyper"));
    }
    modifiers
}

pub(crate) fn key_phase_name(phase: sytui_protocol::KeyPhase) -> String {
    match phase {
        sytui_protocol::KeyPhase::Press => String::from("press"),
        sytui_protocol::KeyPhase::Repeat => String::from("repeat"),
        sytui_protocol::KeyPhase::Release => String::from("release"),
    }
}

pub(crate) fn reply_kind_name(kind: InputReplyKind) -> String {
    match kind {
        InputReplyKind::Csi => String::from("csi"),
        InputReplyKind::Ss3 => String::from("ss3"),
        InputReplyKind::Osc => String::from("osc"),
        InputReplyKind::Dcs => String::from("dcs"),
        InputReplyKind::Apc => String::from("apc"),
    }
}

pub(crate) fn control_kind_name(kind: InputControlKind) -> String {
    match kind {
        InputControlKind::C0 => String::from("c0"),
        InputControlKind::Csi => String::from("csi"),
        InputControlKind::Ss3 => String::from("ss3"),
        InputControlKind::Osc => String::from("osc"),
        InputControlKind::Dcs => String::from("dcs"),
        InputControlKind::Apc => String::from("apc"),
    }
}

pub(crate) fn composition_phase_name(phase: CompositionPhase) -> String {
    match phase {
        CompositionPhase::Start => String::from("start"),
        CompositionPhase::Update => String::from("update"),
        CompositionPhase::End => String::from("end"),
        CompositionPhase::Cancel => String::from("cancel"),
    }
}

pub(crate) fn signal_name(signal: TerminalSignal) -> String {
    match signal {
        TerminalSignal::Interrupt => String::from("interrupt"),
        TerminalSignal::Terminate => String::from("terminate"),
        TerminalSignal::Quit => String::from("quit"),
        TerminalSignal::Hangup => String::from("hangup"),
        TerminalSignal::Suspend => String::from("suspend"),
        TerminalSignal::Continue => String::from("continue"),
        TerminalSignal::WindowChange => String::from("window-change"),
    }
}

pub(crate) fn error_code_name(code: InputErrorCode) -> String {
    match code {
        InputErrorCode::InvalidTimestamp => String::from("SYTUI_INPUT_INVALID_TIMESTAMP"),
        InputErrorCode::MalformedUtf8 => String::from("SYTUI_INPUT_MALFORMED_UTF8"),
        InputErrorCode::MalformedControl => String::from("SYTUI_INPUT_MALFORMED_CONTROL"),
        InputErrorCode::SequenceTimeout => String::from("SYTUI_INPUT_SEQUENCE_TIMEOUT"),
        InputErrorCode::LimitExceeded => String::from("SYTUI_INPUT_LIMIT_EXCEEDED"),
        InputErrorCode::RouteTailQuarantined => String::from("SYTUI_INPUT_ROUTE_TAIL_QUARANTINED"),
        InputErrorCode::Truncated => String::from("SYTUI_INPUT_TRUNCATED"),
    }
}

pub(crate) fn error_class_name(class: InputErrorClass) -> String {
    match class {
        InputErrorClass::InvalidInput => String::from("invalid-input"),
        InputErrorClass::ResourceLimit => String::from("resource-limit"),
        InputErrorClass::StaleGeneration => String::from("stale-generation"),
    }
}

#[cfg(test)]
mod timeout_tests {
    use super::*;

    #[test]
    fn native_deadline_reports_rust_selected_escape_and_sequence_windows() {
        let session = NativeSession::new_headless_handle();
        assert!(session.set_standalone_escape_timeout_handle(0).is_err());
        session.set_standalone_escape_timeout_handle(125).expect("configure timeout");
        {
            let mut state = session.state.lock().expect("state");
            assert!(state.input_parser.feed(b"\x1b", 100).events.is_empty());
        }
        let escape = session.pending_input_deadline_handle().expect("escape deadline");
        assert!(escape.pending);
        assert_eq!(escape.timeout_ms, 125);
        assert_eq!(escape.origin, 100);
        {
            let mut state = session.state.lock().expect("state");
            assert!(state.input_parser.feed(b"[", 200).events.is_empty());
        }
        let sequence = session.pending_input_deadline_handle().expect("sequence deadline");
        assert!(sequence.pending);
        assert_eq!(sequence.timeout_ms, 5_000);
        assert_eq!(sequence.origin, 200);
        {
            let mut state = session.state.lock().expect("state");
            let events = state.input_parser.feed(b"A\x1b", 1_000).events;
            assert_eq!(events.len(), 1);
        }
        let fresh = session.pending_input_deadline_handle().expect("fresh escape deadline");
        assert!(fresh.pending);
        assert_eq!(fresh.origin, 1_000);
        assert_eq!(fresh.timeout_ms, 125);
        {
            let mut state = session.state.lock().expect("state");
            let events = state.input_parser.feed(b"x", 1_050).events;
            assert_eq!(events.len(), 1);
            assert!(matches!(
                &events[0].event,
                InputEvent::Key(key) if key.key == sytui_terminal::Key::Character('x')
                    && key.modifiers.bits() == sytui_protocol::Modifiers::ALT
            ));
        }
        session.dispose_handle().expect("dispose");
    }
}
