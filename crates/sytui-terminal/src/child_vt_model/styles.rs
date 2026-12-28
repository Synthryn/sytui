//! The bounded table of styles the cells refer to.

use std::sync::Arc;

use super::{ChildVtCell, ChildVtModel, ChildVtStyleId};
use crate::ChildVtStyle;

impl ChildVtModel {
    /// The id of `style`, reclaiming styles no cell shows any more when the table is full.
    ///
    /// `None` means every slot is on screen or in use, so the previous style stays.
    pub(super) fn intern_style(&mut self, style: ChildVtStyle) -> Option<ChildVtStyleId> {
        if let Some(index) = self.styles.iter().rposition(|candidate| *candidate == style) {
            return Some(ChildVtStyleId(index));
        }
        if self.styles.len() >= self.limits.max_styles {
            self.compact_styles();
        }
        // Scrollback gives up its colours before the visible screens stop taking new ones.
        if self.styles.len() >= self.limits.max_styles {
            for screen in [&mut self.primary, &mut self.alternate] {
                Arc::make_mut(&mut screen.scrollback).clear();
            }
            self.compact_styles();
        }
        if self.styles.len() >= self.limits.max_styles {
            return None;
        }
        Arc::make_mut(&mut self.styles).push(style);
        Some(ChildVtStyleId(self.styles.len() - 1))
    }

    /// Drop unused styles and renumber every reference; the default style stays first.
    fn compact_styles(&mut self) {
        let mut used = vec![false; self.styles.len()];
        used[0] = true;
        for screen in [&self.primary, &self.alternate] {
            used[screen.style.0] = true;
            if let Some(saved) = &screen.saved_cursor {
                used[saved.style.0] = true;
            }
            let cells = screen.cells.iter().chain(screen.scrollback.iter().flatten());
            cells.for_each(|cell: &ChildVtCell| used[cell.style.0] = true);
        }
        if used.iter().all(|used| *used) {
            return;
        }
        let mut renumbered = vec![ChildVtStyleId(0); used.len()];
        let styles = Arc::make_mut(&mut self.styles);
        let mut kept = 0;
        for (index, used) in used.iter().enumerate() {
            if *used {
                styles.swap(kept, index);
                renumbered[index] = ChildVtStyleId(kept);
                kept += 1;
            }
        }
        styles.truncate(kept);
        for screen in [&mut self.primary, &mut self.alternate] {
            screen.style = renumbered[screen.style.0];
            if let Some(saved) = &mut screen.saved_cursor {
                saved.style = renumbered[saved.style.0];
            }
            let scrollback = Arc::make_mut(&mut screen.scrollback).iter_mut().flatten();
            for cell in Arc::make_mut(&mut screen.cells).iter_mut().chain(scrollback) {
                cell.style = renumbered[cell.style.0];
            }
        }
    }
}
