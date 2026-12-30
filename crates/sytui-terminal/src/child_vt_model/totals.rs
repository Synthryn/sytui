//! The retained byte total. It is an upper bound that each batch adds to; both screens and their
//! history are counted again only when it reaches the limit, so what a batch costs does not
//! depend on how much history is kept.

use std::sync::Arc;

use super::{ChildVtCell, ChildVtModel, ChildVtModelError, ChildVtScreen};
use crate::ChildVtOperation;

#[cfg(test)]
thread_local! {
    /// How often this thread counted every retained cell again.
    pub(crate) static RECOUNTS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

impl ChildVtModel {
    /// Admits a batch whose estimate passed a limit: counts again, and near the byte limit
    /// gives up the oldest history rather than refusing the child's output.
    pub(super) fn admit_recounted(
        &mut self,
        operations: &[ChildVtOperation],
        error: ChildVtModelError,
    ) -> Result<usize, ChildVtModelError> {
        let added = match error {
            ChildVtModelError::ByteLimitExceeded { actual, .. } => {
                actual.saturating_sub(self.retained_bytes)
            }
            error => return Err(error),
        };
        self.recount();
        let maximum = self.limits.max_bytes;
        if added <= maximum {
            // A quarter is left free, so a child that stays at the limit is not counted on
            // every batch.
            self.shed_bytes((maximum - maximum / 4).min(maximum - added));
        }
        self.preflight(operations)
    }

    /// Counts after a batch with an alignment pattern, whose bytes the estimate leaves out.
    pub(super) fn shed_after_alignment(&mut self) {
        self.recount();
        let maximum = self.limits.max_bytes;
        if self.retained_bytes > maximum {
            self.shed_bytes(maximum - maximum / 4);
        }
    }

    /// Drops the oldest history rows until at most `target` bytes are retained, and after them
    /// the marks of the screens' cells.
    pub(super) fn shed_bytes(&mut self, target: usize) {
        for screen in [&mut self.primary, &mut self.alternate] {
            while self.retained_bytes > target && !screen.scrollback.is_empty() {
                let Some(row) = Arc::make_mut(&mut screen.scrollback).pop_front() else { break };
                self.retained_bytes = self.retained_bytes.saturating_sub(cells_bytes(&row));
            }
        }
        if self.retained_bytes <= target {
            return;
        }
        for screen in [&mut self.primary, &mut self.alternate] {
            for cell in screen.cells.iter_mut() {
                cell.drop_marks();
            }
        }
        self.recount();
    }

    pub(super) fn recount(&mut self) {
        #[cfg(test)]
        RECOUNTS.set(RECOUNTS.get() + 1);
        self.retained_bytes = screens_bytes(&self.primary, &self.alternate);
    }
}

fn cells_bytes(cells: &[ChildVtCell]) -> usize {
    cells.iter().filter_map(ChildVtCell::text).map(str::len).fold(0, usize::saturating_add)
}

pub(super) fn screens_bytes(primary: &ChildVtScreen, alternate: &ChildVtScreen) -> usize {
    let mut bytes: usize = 0;
    for screen in [primary, alternate] {
        bytes = bytes.saturating_add(cells_bytes(&screen.cells));
        for row in screen.scrollback.iter() {
            bytes = bytes.saturating_add(cells_bytes(row));
        }
    }
    bytes
}
