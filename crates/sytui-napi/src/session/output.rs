use super::{BindingError, Buffer, NativeOutputChunk, NativeSession, napi, native_output_chunk};

#[napi]
impl NativeSession {
    /// Drains at most the requested number of encoded terminal bytes.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native output state cannot be read.
    #[napi(catch_unwind)]
    pub fn drain_output(&self, maximum: u32) -> napi::Result<Buffer> {
        self.inner.drain_output_handle(maximum).map(Buffer::from).map_err(Into::into)
    }

    /// Peeks at the next commit-framed output record without consuming it.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session is disposed, its
    /// output is desynchronized, or the record metadata cannot be represented
    /// by the Node-API integer range.
    #[napi(catch_unwind)]
    pub fn peek_output_with_provenance(&self) -> napi::Result<Option<NativeOutputChunk>> {
        self.inner
            .peek_output_with_provenance_handle()
            .map(|chunk| chunk.map(native_output_chunk))
            .map_err(Into::into)
    }

    /// Drains bytes only from the next commit-framed output record.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session is disposed, its
    /// output is desynchronized, or the requested range is invalid.
    #[napi(catch_unwind)]
    pub fn drain_output_with_provenance(
        &self,
        maximum: u32,
    ) -> napi::Result<Option<NativeOutputChunk>> {
        self.inner
            .drain_output_with_provenance_handle(maximum)
            .map(|chunk| chunk.map(native_output_chunk))
            .map_err(Into::into)
    }

    /// Reports encoded output waiting for the terminal adapter.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native queue state cannot be read.
    #[napi(catch_unwind)]
    pub fn pending_output(&self) -> napi::Result<u32> {
        self.inner
            .pending_output_handle()
            .and_then(|count| {
                u32::try_from(count).map_err(|cause| {
                    BindingError::internal("terminal output queue length exceeds Node-API range")
                        .with_source(&cause)
                })
            })
            .map_err(Into::into)
    }
}
