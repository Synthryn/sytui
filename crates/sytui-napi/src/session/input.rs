//! Node-API methods that admit bounded terminal input without invoking JavaScript callbacks.

use super::{
    BindingError, Buffer, NativeInputAdmission, NativeInputDeadline, NativeInputDrain,
    NativeInputEvent, NativeInputFeedAck, NativeInputTarget, NativeResizeAck, NativeSession, napi,
    native_input_deadline,
};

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
    /// Admits bounded terminal input without invoking JavaScript callbacks.
    ///
    /// # Errors
    ///
    /// Returns a binding error when input exceeds the parser bound or the session is closed.
    #[napi(catch_unwind)]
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
    #[napi(catch_unwind)]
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
    #[napi(catch_unwind)]
    pub fn pending_input_deadline(&self) -> napi::Result<NativeInputDeadline> {
        self.inner.pending_input_deadline_handle().map(native_input_deadline).map_err(Into::into)
    }

    /// Advances one still-current pending parser deadline generation.
    #[napi(catch_unwind)]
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
    #[napi(catch_unwind)]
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
    #[napi(catch_unwind)]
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
    #[napi(catch_unwind)]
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
    #[napi(catch_unwind)]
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
    #[napi(catch_unwind)]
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
                        location: event.location,
                        text: event.text,
                        action: event.action,
                        button: event.button,
                        column: event.column,
                        text_column: event.text_column,
                        row: event.row,
                        delta: event.delta,
                        offset_column: event.offset_column,
                        offset_row: event.offset_row,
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
    #[napi(catch_unwind)]
    pub fn pending_input_events(&self) -> napi::Result<u32> {
        self.inner
            .pending_input_events_handle()
            .and_then(|count| {
                u32::try_from(count).map_err(|cause| {
                    BindingError::internal("input event queue length exceeds Node-API range")
                        .with_source(&cause)
                })
            })
            .map_err(Into::into)
    }

    /// Admits a bounded terminal resize and queues its semantic event.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the dimensions are invalid or the session is closed.
    #[napi(catch_unwind)]
    pub fn resize(&self, columns: u32, rows: u32) -> napi::Result<NativeResizeAck> {
        self.inner.resize_handle(columns, rows).map_err(Into::into)
    }
}
