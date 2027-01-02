//! Receipts of completed commits, and which completed events they let the host see.

use sytui_engine::BTREE_NODE_ALLOCATION_FLOOR;

use super::super::{CompletedCommit, MAX_COMPLETION_RECEIPTS, WorkerCompletionReceiptState};
use super::{BindingError, BindingResult, SessionState};

impl SessionState {
    pub(crate) fn completion_receipt_resident_bytes(&self) -> BindingResult<usize> {
        let entry = BTREE_NODE_ALLOCATION_FLOOR
            .checked_add(size_of::<(u64, WorkerCompletionReceiptState)>())
            .ok_or_else(|| BindingError::internal("native completion receipt size overflowed"))?;
        self.worker_completion_receipts.len().checked_mul(entry).ok_or_else(|| {
            BindingError::internal("native completion receipt resident-byte accounting overflowed")
        })
    }

    pub(crate) fn retained_diagnostic_bytes(&self) -> usize {
        self.completion_receipt_resident_bytes()
            .unwrap_or(usize::MAX)
            .saturating_add(self.inspection.resident_bytes())
            .saturating_add(self.frame_inspection.resident_bytes())
    }

    /// Evicts the oldest transactions past the bound.
    pub(crate) fn record_completion_receipt(
        &mut self,
        transaction: u64,
        receipt: WorkerCompletionReceiptState,
    ) {
        self.worker_completion_receipts.insert(transaction, receipt);
        while self.worker_completion_receipts.len() > MAX_COMPLETION_RECEIPTS {
            self.worker_completion_receipts.pop_first();
        }
    }

    pub(crate) fn completed_event_visible(&self, completion: &CompletedCommit) -> bool {
        match completion {
            CompletedCommit::Error(_) => true,
            CompletedCommit::Event { event, .. } => {
                if !self.worker_completion_probe_enabled {
                    return true;
                }
                event.transaction.parse::<u64>().is_ok_and(|transaction| {
                    self.worker_completion_receipts
                        .get(&transaction)
                        .is_some_and(|state| state.ready_signaled)
                })
            }
        }
    }

    pub(crate) fn completed_event_visible_len(&self) -> usize {
        self.completed
            .iter()
            .take_while(|completion| Self::completed_event_visible(self, completion))
            .count()
    }
}
