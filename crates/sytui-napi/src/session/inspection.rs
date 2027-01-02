//! Node-API entry points that inspect the session: hit tests, authority and input targets.

use super::{
    BindingError, Function, NativeAuthoritySnapshot, NativeHitTestReceipt, NativeInputTarget,
    NativeSession, napi,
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
    /// Resolves one terminal cell through the current Rust-owned hit-test map.
    ///
    /// `pointer_id` is optional for an uncaptured query and uses the native
    /// capture state when supplied.
    #[napi(catch_unwind)]
    pub fn hit_test(
        &self,
        column: u32,
        row: u32,
        pointer_id: Option<String>,
    ) -> napi::Result<Option<NativeHitTestReceipt>> {
        self.inner.hit_test_handle(column, row, pointer_id.as_deref()).map_err(Into::into)
    }

    /// Resolves a structural source-map caret candidate from a full hit receipt.
    #[napi(catch_unwind)]
    pub fn input_caret_at(
        &self,
        query: crate::NativeInputCaretQuery,
    ) -> napi::Result<Option<crate::NativeInputCaretCandidate>> {
        self.inner.input_caret_at_handle(&query).map_err(Into::into)
    }

    /// Paints a detached subtree at `columns` into styled rows, coloured like the live frame.
    ///
    /// # Errors
    ///
    /// Returns an error for malformed identifiers or columns, an unknown node, before the first
    /// committed frame, or after disposal.
    #[napi(catch_unwind)]
    pub fn paint_detached(
        &self,
        target: NativeInputTarget,
        columns: u32,
    ) -> napi::Result<Vec<String>> {
        self.inner.paint_detached_handle(&target, columns).map_err(Into::into)
    }

    /// Reads the computed style values of one node as the last frame left them, lengths as layout
    /// used them. A value the engine does not know on the node is absent.
    ///
    /// # Errors
    ///
    /// Returns an error for malformed identifiers, an unknown node, before the first committed
    /// frame, or after disposal.
    #[napi(catch_unwind)]
    pub fn read_computed_style(
        &self,
        target: NativeInputTarget,
    ) -> napi::Result<Vec<crate::NativeComputedStyleProperty>> {
        self.inner.read_computed_style_handle(&target).map_err(Into::into)
    }

    /// Selects the one node whose style producers are captured, or disables
    /// capture with `null`. Capture is opt-in, bounded, redacted, and starts at
    /// the node's next class lowering.
    ///
    /// # Errors
    ///
    /// Returns an error for malformed identifiers or after disposal.
    #[napi(catch_unwind)]
    pub fn select_style_inspection(&self, target: Option<NativeInputTarget>) -> napi::Result<()> {
        self.inner.select_style_inspection_handle(target.as_ref()).map_err(Into::into)
    }

    /// Reads the selected node's published style producer evidence for the
    /// exact publication named by the query. Stale, foreign, unselected,
    /// evicted, and closed requests return an explicit refusal.
    ///
    /// # Errors
    ///
    /// Returns an error for malformed identifiers.
    #[napi(catch_unwind)]
    pub fn read_style_inspection(
        &self,
        query: crate::NativeStyleInspectionQuery,
    ) -> napi::Result<crate::NativeStyleInspectionRead> {
        self.inner.read_style_inspection_handle(&query).map_err(Into::into)
    }

    /// Arms or disarms frame-producer inspection for commits admitted afterwards.
    /// Observation is opt-in, bounded, redacted, and never retroactive; a
    /// disarmed session reads no clock and scans no frame.
    ///
    /// # Errors
    ///
    /// Returns an error after disposal.
    #[napi(catch_unwind)]
    pub fn enable_frame_inspection(&self, enabled: bool) -> napi::Result<()> {
        self.inner.enable_frame_inspection_handle(enabled).map_err(Into::into)
    }

    /// Reads the frame-producer counts published for the exact commit named by
    /// the query. Stale, disabled, unpublished, evicted, and closed requests
    /// return an explicit refusal.
    ///
    /// # Errors
    ///
    /// Returns an error for malformed identifiers.
    #[napi(catch_unwind)]
    pub fn read_frame_inspection(
        &self,
        query: crate::NativeFrameInspectionQuery,
    ) -> napi::Result<crate::NativeFrameInspectionRead> {
        self.inner.read_frame_inspection_handle(&query).map_err(Into::into)
    }

    /// Returns the latest bounded Rust-owned retained-tree and interaction
    /// observables without exposing the mutable engine handle.
    ///
    /// # Errors
    ///
    /// Returns an error after disposal or when the native session state lock
    /// is poisoned.
    #[napi(catch_unwind)]
    pub fn snapshot(&self) -> napi::Result<Option<NativeAuthoritySnapshot>> {
        self.inner.authority_snapshot_handle().map_err(Into::into)
    }

    /// Returns the number of empty-to-nonempty queue wake transitions.
    #[napi(catch_unwind)]
    pub fn wake_count(&self) -> i64 {
        i64::try_from(self.inner.wake_count_handle()).unwrap_or(i64::MAX)
    }

    /// Reports the number of semantic events waiting for the host.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native queue state cannot be read.
    #[napi(catch_unwind)]
    pub fn pending_events(&self) -> napi::Result<u32> {
        self.inner
            .pending_events_handle()
            .and_then(|count| {
                u32::try_from(count).map_err(|cause| {
                    BindingError::internal("event queue length exceeds Node-API range")
                        .with_source(&cause)
                })
            })
            .map_err(Into::into)
    }

    /// Reports the number of commit completions ready for bounded draining.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read or
    /// the ready queue length exceeds the Node-API range.
    #[napi(catch_unwind)]
    pub fn pending_ready_events(&self) -> napi::Result<u32> {
        self.inner
            .pending_ready_events_handle()
            .and_then(|count| {
                u32::try_from(count).map_err(|cause| {
                    BindingError::internal("ready event queue length exceeds Node-API range")
                        .with_source(&cause)
                })
            })
            .map_err(Into::into)
    }

    /// Reports whether the worker still has work that no answer of the host would free.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read.
    #[napi(catch_unwind)]
    pub fn worker_has_work(&self) -> napi::Result<bool> {
        self.inner.worker_has_work_handle().map_err(Into::into)
    }

    /// Reports whether the next frame is held up while input goes on: a write waits for a terminal
    /// that has stopped reading, or the frame waits for its pictures.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read.
    #[napi(catch_unwind)]
    pub fn output_stopped(&self) -> napi::Result<bool> {
        self.inner.output_stopped_handle().map_err(Into::into)
    }

    /// Lets frames wait for their pictures, as they do at first, or ends such a wait and allows no
    /// other.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be changed.
    #[napi(catch_unwind)]
    pub fn allow_picture_wait(&self, allowed: bool) -> napi::Result<()> {
        self.inner.allow_picture_wait_handle(allowed).map_err(Into::into)
    }

    /// Waits for the exact commit transaction to become drainable, using the
    /// native worker condition variable and a bounded monotonic deadline.
    /// This method is intentionally synchronous (headless tests); production
    /// hosts use the wake-driven asynchronous scheduler instead.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the transaction is malformed or the native
    /// session state cannot be read.
    #[napi(catch_unwind)]
    pub fn wait_for_commit(&self, transaction: String) -> napi::Result<bool> {
        self.inner.wait_for_commit_handle(&transaction).map_err(Into::into)
    }

    /// Reports the number of input completions ready for bounded draining.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read or
    /// the ready queue length exceeds the Node-API range.
    #[napi(catch_unwind)]
    pub fn pending_ready_input_events(&self) -> napi::Result<u32> {
        self.inner
            .pending_ready_input_events_handle()
            .and_then(|count| {
                u32::try_from(count).map_err(|cause| {
                    BindingError::internal("ready input queue length exceeds Node-API range")
                        .with_source(&cause)
                })
            })
            .map_err(Into::into)
    }

    /// Installs or clears the payload-free event-loop wake handler.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the handler cannot be registered.
    #[napi(catch_unwind)]
    pub fn set_wake_handler(&self, function: Option<Function<'_, (), ()>>) -> napi::Result<()> {
        self.inner.set_wake_handler_handle(function)
    }
}
