//! The retained cell and byte totals. They are upper bounds that each batch adds to; both screens
//! and their history are counted again only when a bound reaches its limit, so what a batch costs
//! does not depend on how much history is kept.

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
    ) -> Result<(usize, usize), ChildVtModelError> {
        let added = match error {
            ChildVtModelError::ByteLimitExceeded { actual, .. } => {
                actual.saturating_sub(self.retained_bytes)
            }
            ChildVtModelError::CellLimitExceeded { .. } => 0,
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

    /// Drops the oldest history rows until at most `target` bytes are retained, and after them
    /// the marks of the screens' cells.
    fn shed_bytes(&mut self, target: usize) {
        for screen in [&mut self.primary, &mut self.alternate] {
            while self.retained_bytes > target && !screen.scrollback.is_empty() {
                let Some(row) = Arc::make_mut(&mut screen.scrollback).pop_front() else { break };
                self.retained_cells = self.retained_cells.saturating_sub(row.len());
                self.retained_bytes = self.retained_bytes.saturating_sub(cells_bytes(&row));
            }
        }
        if self.retained_bytes <= target {
            return;
        }
        for screen in [&mut self.primary, &mut self.alternate] {
            for cell in Arc::make_mut(&mut screen.cells) {
                if let Some(text) = &mut cell.text {
                    text.truncate(text.chars().next().map_or(0, char::len_utf8));
                }
            }
        }
        self.recount();
    }

    pub(super) fn recount(&mut self) {
        #[cfg(test)]
        RECOUNTS.set(RECOUNTS.get() + 1);
        (self.retained_cells, self.retained_bytes) = screens_totals(&self.primary, &self.alternate);
    }

    pub(super) fn admit_totals(&self) -> Result<(), ChildVtModelError> {
        if self.retained_cells > self.limits.max_cells {
            return Err(ChildVtModelError::CellLimitExceeded {
                actual: self.retained_cells,
                maximum: self.limits.max_cells,
            });
        }
        if self.retained_bytes > self.limits.max_bytes {
            return Err(ChildVtModelError::ByteLimitExceeded {
                actual: self.retained_bytes,
                maximum: self.limits.max_bytes,
            });
        }
        Ok(())
    }
}

fn cells_bytes(cells: &[ChildVtCell]) -> usize {
    cells.iter().filter_map(ChildVtCell::text).map(str::len).fold(0, usize::saturating_add)
}

pub(super) fn screens_totals(primary: &ChildVtScreen, alternate: &ChildVtScreen) -> (usize, usize) {
    let mut cells: usize = 0;
    let mut bytes: usize = 0;
    for screen in [primary, alternate] {
        cells = cells.saturating_add(screen.cells.len());
        bytes = bytes.saturating_add(cells_bytes(&screen.cells));
        for row in screen.scrollback.iter() {
            cells = cells.saturating_add(row.len());
            bytes = bytes.saturating_add(cells_bytes(row));
        }
    }
    (cells, bytes)
}
