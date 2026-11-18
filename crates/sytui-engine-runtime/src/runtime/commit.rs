//! Commit path of the runtime: apply one validated mutation batch and render the result.

use sytui_protocol::{MutationBatch, TransactionId};

use crate::LayoutViewport;

use super::{
    model::{
        MAX_RUNTIME_OUTPUT_BYTES, QueuedCellFrame, QueuedOutput, RuntimeCommitReceipt,
        RuntimeError, RuntimeEvent, RuntimeFrame, RuntimeResult, SessionHandle,
    },
    scheduling::Runtime,
    validation::{batch_transaction, is_commit_only, runtime_frame, validate_batch_session},
};

impl Runtime {
    /// Apply and render one validated semantic mutation batch.
    ///
    /// The candidate engine and output are built before any session state is
    /// replaced, so protocol, engine, frame, and output-queue failures leave
    /// the previous scene and queues unchanged.
    ///
    /// # Errors
    ///
    /// Returns a structured error when the session is stale, the batch is
    /// foreign or invalid, the frame cannot be built, or a bounded queue is
    /// full.
    pub fn submit_batch(
        &mut self,
        session: SessionHandle,
        batch: &MutationBatch,
    ) -> RuntimeResult<RuntimeCommitReceipt> {
        let state = self.session_mut(session)?;
        batch.encode_with_limits(state.options.limits).map_err(RuntimeError::Protocol)?;
        validate_batch_session(batch, state.session_id)?;
        let transaction = batch_transaction(batch)?;
        if state.last_transaction.is_some_and(|last| last >= transaction) {
            return Err(RuntimeError::InvalidInput("commit transaction must increase"));
        }
        let maximum_events = usize::from(state.options.limits.max_pending_commits());
        if state.events.len() >= maximum_events {
            return Err(RuntimeError::EventQueueFull { maximum: maximum_events });
        }

        // A validated commit-only batch changes only transaction metadata.
        if is_commit_only(batch) {
            let previous = state.last_frame.unwrap_or(RuntimeFrame {
                revision: 0,
                columns: state.options.frame.columns,
                rows: state.options.rows,
                output_bytes: 0,
                noop: true,
            });
            let frame = RuntimeFrame {
                revision: state.engine.revision(),
                columns: previous.columns,
                rows: previous.rows,
                output_bytes: 0,
                noop: true,
            };
            let actual = state.output_bytes;
            if actual > state.options.maximum_output_bytes {
                return Err(RuntimeError::OutputQueueFull {
                    actual,
                    maximum: state.options.maximum_output_bytes,
                });
            }

            let woke = state.events.is_empty();
            let node_count = state.engine.node_count();
            state.engine.apply_commit_only(transaction);
            state.last_transaction = Some(transaction);
            state.events.push_back(RuntimeEvent { transaction, node_count, frame });
            state.last_frame = Some(frame);
            return Ok(RuntimeCommitReceipt {
                accepted: true,
                transaction,
                queued: state.events.len(),
                woke,
            });
        }

        let mut candidate = state.engine.fork_for_commit();
        let built = (|| {
            candidate.apply_batch(batch).map_err(RuntimeError::Engine)?;
            candidate
                .layout(LayoutViewport {
                    columns: u32::from(state.options.frame.columns),
                    rows: u32::from(state.options.rows),
                })
                .map_err(RuntimeError::Layout)?;
            let frame = candidate
                .commit_frame_with_options(state.options.frame.clone())
                .map_err(RuntimeError::Frame)?;
            let bytes = frame.ansi().bytes().to_vec();
            let frame = runtime_frame(&frame, bytes.len());
            let actual = state.output_bytes.saturating_add(bytes.len());
            if actual > state.options.maximum_output_bytes {
                return Err(RuntimeError::OutputQueueFull {
                    actual,
                    maximum: state.options.maximum_output_bytes,
                });
            }
            Ok((frame, bytes, actual))
        })();
        let (frame, bytes, actual) = match built {
            Ok(built) => built,
            Err(error) => {
                state.engine.clear_layout_cache();
                return Err(error);
            }
        };

        let woke = state.events.is_empty();
        let node_count = candidate.node_count();
        state.engine = candidate;
        state.last_transaction = Some(transaction);
        state.events.push_back(RuntimeEvent { transaction, node_count, frame });
        state.last_frame = Some(frame);
        if !bytes.is_empty() {
            state.output_bytes = actual;
            state.output.push_back(QueuedOutput { bytes, transaction, offset: 0 });
        }
        Ok(RuntimeCommitReceipt { accepted: true, transaction, queued: state.events.len(), woke })
    }

    /// Decode and submit one bounded semantic mutation batch.
    ///
    /// # Errors
    ///
    /// Returns [`RuntimeError::Protocol`] before engine state changes when
    /// `bytes` is malformed or over the session's configured protocol bounds.
    pub fn submit_bytes(
        &mut self,
        session: SessionHandle,
        bytes: &[u8],
    ) -> RuntimeResult<RuntimeCommitReceipt> {
        let limits = self.session(session)?.options.limits;
        let batch =
            MutationBatch::decode_with_limits(bytes, limits).map_err(RuntimeError::Protocol)?;
        self.submit_batch(session, &batch)
    }

    /// Admit one complete external cell-panel frame without applying it to
    /// the retained semantic scene.
    ///
    /// The caller validates the frame wire before this method is reached. The
    /// runtime still owns bounded queue admission, transaction ordering, and
    /// completion metadata so external panels observe the same commit
    /// boundary as semantic mutation batches.
    ///
    /// # Errors
    ///
    /// Returns a structured error when the session is stale, the transaction
    /// is not increasing, the event queue is full, or retained frame bytes
    /// exceed the output-memory bound.
    pub fn submit_cell_frame(
        &mut self,
        session: SessionHandle,
        transaction: TransactionId,
        revision: u64,
        columns: u16,
        rows: u16,
        bytes: &[u8],
    ) -> RuntimeResult<RuntimeCommitReceipt> {
        if columns == 0 || rows == 0 {
            return Err(RuntimeError::InvalidInput("cell frame dimensions must be positive"));
        }
        if bytes.is_empty() || bytes.len() > MAX_RUNTIME_OUTPUT_BYTES {
            return Err(RuntimeError::InvalidInput(
                "cell frame bytes are outside the runtime bound",
            ));
        }
        let state = self.session_mut(session)?;
        if state.last_transaction.is_some_and(|last| last >= transaction) {
            return Err(RuntimeError::InvalidInput("commit transaction must increase"));
        }
        let maximum_events = usize::from(state.options.limits.max_pending_commits());
        if state.events.len() >= maximum_events {
            return Err(RuntimeError::EventQueueFull { maximum: maximum_events });
        }
        let actual = state.cell_frame_bytes.saturating_add(bytes.len());
        if actual > MAX_RUNTIME_OUTPUT_BYTES {
            return Err(RuntimeError::OutputQueueFull {
                actual,
                maximum: MAX_RUNTIME_OUTPUT_BYTES,
            });
        }
        let frame_bytes = bytes.to_vec();
        let woke = state.events.is_empty();
        let frame = RuntimeFrame { revision, columns, rows, output_bytes: 0, noop: false };
        state.cell_frame_bytes = actual;
        state.cell_frames.push_back(QueuedCellFrame { bytes: frame_bytes, transaction });
        state.last_transaction = Some(transaction);
        state.events.push_back(RuntimeEvent {
            transaction,
            node_count: state.engine.node_count(),
            frame,
        });
        Ok(RuntimeCommitReceipt { accepted: true, transaction, queued: state.events.len(), woke })
    }
}
