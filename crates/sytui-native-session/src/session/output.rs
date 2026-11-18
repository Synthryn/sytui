use super::types::*;
use super::*;

impl NativeSession {
    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub fn drain_output_handle(&self, maximum: u32) -> BindingResult<Vec<u8>> {
        let maximum = usize::try_from(maximum)
            .map_err(|_| BindingError::invalid_input("output drain count is out of range"))?;
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        if state.output_desynchronized {
            return Err(BindingError::invalid_state(
                "native terminal output is desynchronized; full repaint recovery is required",
            ));
        }
        let output = if maximum == 0 {
            Vec::new()
        } else if let Some(record) = state.output.front_mut() {
            let available = record.bytes.len().saturating_sub(record.offset);
            let count = maximum.min(available);
            let output = record.bytes[record.offset..record.offset + count].to_vec();
            record.offset += count;
            if record.offset == record.bytes.len() {
                let _ = state.output.pop_front();
            }
            output
        } else {
            Vec::new()
        };
        drop(state);
        self.worker.notify();
        Ok(output)
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub fn peek_output_with_provenance_handle(
        &self,
    ) -> BindingResult<Option<NativeOutputChunkData>> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        if state.output_desynchronized {
            return Err(BindingError::invalid_state(
                "native terminal output is desynchronized; full repaint recovery is required",
            ));
        }
        state.output.front().map(output_chunk_metadata).transpose()
    }

    /// Clones the next bounded output bytes across retained records without consuming them.
    ///
    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub fn preview_output_handle(&self, maximum: u32) -> BindingResult<Vec<u8>> {
        let maximum = usize::try_from(maximum)
            .map_err(|_| BindingError::invalid_input("output preview count is out of range"))?;
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        if state.output_desynchronized {
            return Err(BindingError::invalid_state(
                "native terminal output is desynchronized; full repaint recovery is required",
            ));
        }
        let mut output = Vec::with_capacity(maximum.min(state.pending_output_bytes()));
        for record in &state.output {
            let remaining = maximum.saturating_sub(output.len());
            if remaining == 0 {
                break;
            }
            let bytes = &record.bytes[record.offset..];
            output.extend_from_slice(&bytes[..remaining.min(bytes.len())]);
        }
        Ok(output)
    }

    /// Clones every pending output record with its provenance without consuming it.
    ///
    /// This is only used by the standalone native-test protocol to preflight a
    /// complete bounded acknowledgement plan. Production bindings retain the
    /// single-record peek/drain surface.
    ///
    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[cfg(feature = "standalone")]
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub fn preview_output_records_with_provenance_handle(
        &self,
        maximum: u32,
    ) -> BindingResult<Vec<NativeOutputChunkData>> {
        let maximum = usize::try_from(maximum)
            .map_err(|_| BindingError::invalid_input("output preview count is out of range"))?;
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        if state.output_desynchronized {
            return Err(BindingError::invalid_state(
                "native terminal output is desynchronized; full repaint recovery is required",
            ));
        }
        let mut used = 0_usize;
        let mut records = Vec::with_capacity(state.output.len());
        for record in &state.output {
            let bytes = &record.bytes[record.offset..];
            used = used
                .checked_add(bytes.len())
                .ok_or_else(|| BindingError::internal("native output preview size overflowed"))?;
            if used > maximum {
                return Err(BindingError::invalid_state(
                    "native output preview exceeds its byte limit",
                ));
            }
            records.push(NativeOutputChunkData {
                bytes: bytes.to_vec(),
                transaction: record.transaction.to_string(),
                frame: record.frame.clone(),
                root_epoch: record.root_epoch.to_string(),
                offset: u32::try_from(record.offset).map_err(|_| {
                    BindingError::internal("native output offset exceeds Node-API range")
                })?,
                total: u32::try_from(record.bytes.len()).map_err(|_| {
                    BindingError::internal("native output size exceeds Node-API range")
                })?,
            });
        }
        Ok(records)
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub fn drain_output_with_provenance_handle(
        &self,
        maximum: u32,
    ) -> BindingResult<Option<NativeOutputChunkData>> {
        let maximum = usize::try_from(maximum)
            .map_err(|_| BindingError::invalid_input("output drain count is out of range"))?;
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        if state.output_desynchronized {
            return Err(BindingError::invalid_state(
                "native terminal output is desynchronized; full repaint recovery is required",
            ));
        }
        if maximum == 0 {
            return Ok(None);
        }
        let Some(record) = state.output.front_mut() else { return Ok(None) };
        let available = record.bytes.len().saturating_sub(record.offset);
        let count = maximum.min(available);
        if count == 0 {
            let _ = state.output.pop_front();
            return Ok(None);
        }
        let chunk = NativeOutputChunkData {
            bytes: record.bytes[record.offset..record.offset + count].to_vec(),
            transaction: record.transaction.to_string(),
            frame: record.frame.clone(),
            root_epoch: record.root_epoch.to_string(),
            offset: u32::try_from(record.offset).map_err(|_| {
                BindingError::internal("native output offset exceeds Node-API range")
            })?,
            total: u32::try_from(record.bytes.len())
                .map_err(|_| BindingError::internal("native output size exceeds Node-API range"))?,
        };
        record.offset += count;
        if record.offset == record.bytes.len() {
            let _ = state.output.pop_front();
        }
        drop(state);
        self.worker.notify();
        Ok(Some(chunk))
    }

    /// # Errors
    ///
    /// Returns a `BindingError` when the session is disposed, its state is unavailable, or an argument is rejected.
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub fn pending_output_handle(&self) -> BindingResult<usize> {
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        Ok(state.pending_output_bytes())
    }
}
