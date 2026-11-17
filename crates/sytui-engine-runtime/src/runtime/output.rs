use sytui_protocol::TransactionId;

#[expect(unused_imports, reason = "preserve the existing RuntimeError intra-doc links")]
use super::model::RuntimeError;

use super::{
    model::{RuntimeEvent, RuntimeOutputChunk, RuntimeResult, SessionHandle},
    scheduling::Runtime,
};

impl Runtime {
    /// Drain at most `maximum` completed commit events in submission order.
    ///
    /// A zero maximum is a non-consuming empty drain, matching the native
    /// session boundary.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::InvalidSession`] for a stale or unknown handle.
    pub fn drain_events(
        &mut self,
        session: SessionHandle,
        maximum: usize,
    ) -> RuntimeResult<Vec<RuntimeEvent>> {
        let state = self.session_mut(session)?;
        Ok(state.events.drain(..maximum.min(state.events.len())).collect())
    }

    /// Drain one complete external cell-panel frame in submission order.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::InvalidSession`] for a stale or unknown handle.
    pub fn drain_cell_frame(
        &mut self,
        session: SessionHandle,
    ) -> RuntimeResult<Option<RuntimeOutputChunk>> {
        let state = self.session_mut(session)?;
        let Some(frame) = state.cell_frames.pop_front() else { return Ok(None) };
        state.cell_frame_bytes = state.cell_frame_bytes.saturating_sub(frame.bytes.len());
        let total = frame.bytes.len();
        Ok(Some(RuntimeOutputChunk {
            bytes: frame.bytes,
            transaction: frame.transaction,
            offset: 0,
            total,
        }))
    }

    /// Drain at most `maximum` output bytes in transaction order.
    ///
    /// A zero maximum is a non-consuming empty drain.  Use
    /// [`Self::drain_output_with_provenance`] when transaction and offset
    /// metadata are needed.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::InvalidSession`] for a stale or unknown handle.
    pub fn drain_output(
        &mut self,
        session: SessionHandle,
        maximum: usize,
    ) -> RuntimeResult<Vec<u8>> {
        let state = self.session_mut(session)?;
        if maximum == 0 {
            return Ok(Vec::new());
        }
        let mut output = Vec::new();
        while output.len() < maximum {
            let Some(record) = state.output.front_mut() else { break };
            let available = record.bytes.len().saturating_sub(record.offset);
            if available == 0 {
                let _ = state.output.pop_front();
                continue;
            }
            let count = (maximum - output.len()).min(available);
            output.extend_from_slice(&record.bytes[record.offset..record.offset + count]);
            record.offset += count;
            state.output_bytes = state.output_bytes.saturating_sub(count);
            if record.offset == record.bytes.len() {
                let _ = state.output.pop_front();
            }
        }
        Ok(output)
    }

    /// Drain one bounded output chunk while retaining transaction provenance.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::InvalidSession`] for a stale or unknown handle.
    pub fn drain_output_with_provenance(
        &mut self,
        session: SessionHandle,
        maximum: usize,
    ) -> RuntimeResult<Option<RuntimeOutputChunk>> {
        let state = self.session_mut(session)?;
        if maximum == 0 {
            return Ok(None);
        }
        let Some(record) = state.output.front_mut() else { return Ok(None) };
        let available = record.bytes.len().saturating_sub(record.offset);
        if available == 0 {
            let _ = state.output.pop_front();
            return Ok(None);
        }
        let count = maximum.min(available);
        let chunk = RuntimeOutputChunk {
            bytes: record.bytes[record.offset..record.offset + count].to_vec(),
            transaction: record.transaction,
            offset: record.offset,
            total: record.bytes.len(),
        };
        record.offset += count;
        state.output_bytes = state.output_bytes.saturating_sub(count);
        if record.offset == record.bytes.len() {
            let _ = state.output.pop_front();
        }
        Ok(Some(chunk))
    }

    /// Return the number of completed events waiting for the caller.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::InvalidSession`] for a stale or unknown handle.
    pub fn pending_events(&self, session: SessionHandle) -> RuntimeResult<usize> {
        Ok(self.session(session)?.events.len())
    }

    /// Return the number of output bytes waiting for the caller.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::InvalidSession`] for a stale or unknown handle.
    pub fn pending_output(&self, session: SessionHandle) -> RuntimeResult<usize> {
        Ok(self.session(session)?.output_bytes)
    }

    /// Return the most recently accepted mutation transaction, if any.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::InvalidSession`] for a stale or unknown handle.
    pub fn last_transaction(&self, session: SessionHandle) -> RuntimeResult<Option<TransactionId>> {
        Ok(self.session(session)?.last_transaction)
    }
}
