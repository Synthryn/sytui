//! Tab stops of the child screen; both screens share them.

use super::validation::as_usize;
use crate::ChildVtTab;

const TAB_WIDTH: usize = 8;

/// One flag per column; a set flag is a stop.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct TabStops(Vec<bool>);

impl TabStops {
    pub(super) fn new(columns: usize) -> Self {
        let mut stops = Self(Vec::with_capacity(columns));
        stops.resize(columns);
        stops
    }

    /// Keeps the stops of the columns that stay; new columns get the default stops.
    pub(super) fn resize(&mut self, columns: usize) {
        self.0.truncate(columns);
        self.0.extend((self.0.len()..columns).map(|column| column % TAB_WIDTH == 0));
    }

    /// The column `amount` stops right of `column`, or the last column.
    pub(super) fn forward(&self, column: usize, amount: usize) -> usize {
        let last = self.0.len().saturating_sub(1);
        if amount == 0 {
            return column.min(last);
        }
        (column.saturating_add(1)..self.0.len())
            .filter(|&column| self.0[column])
            .nth(amount - 1)
            .unwrap_or(last)
    }

    /// The column `amount` stops left of `column`, or the first column.
    pub(super) fn back(&self, column: usize, amount: usize) -> usize {
        if amount == 0 {
            return column;
        }
        (0..column.min(self.0.len()))
            .rev()
            .filter(|&column| self.0[column])
            .nth(amount - 1)
            .unwrap_or(0)
    }

    /// Applies `tab` with the cursor at `column` and returns the cursor's new column.
    pub(super) fn apply(&mut self, tab: ChildVtTab, column: usize) -> usize {
        match tab {
            ChildVtTab::Forward(amount) => return self.forward(column, as_usize(amount)),
            ChildVtTab::Back(amount) => return self.back(column, as_usize(amount)),
            ChildVtTab::Set | ChildVtTab::Clear => {
                if let Some(stop) = self.0.get_mut(column) {
                    *stop = tab == ChildVtTab::Set;
                }
            }
            ChildVtTab::ClearAll => self.0.fill(false),
        }
        column
    }
}
