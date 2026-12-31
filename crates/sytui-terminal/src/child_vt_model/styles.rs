//! The bounded table of styles the cells refer to.

use std::collections::HashMap;
use std::hash::{BuildHasher, RandomState};
use std::sync::Arc;

use super::{ChildVtCell, ChildVtModel, ChildVtStyleId};
use crate::ChildVtStyle;

/// Styles the table holds before unused ones are first looked for.
const FIRST_COMPACTION: usize = 4_096;
/// Up to this many styles, comparing each is faster than hashing one. Most programs use fewer.
const COMPARED_STYLES: usize = 16;

#[cfg(test)]
thread_local! {
    /// How often this thread went through every cell for the styles in use.
    pub(super) static COMPACTIONS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// Finds a style in the table without going through it.
#[derive(Clone, Debug)]
pub(super) struct StyleIndex {
    hasher: RandomState,
    /// The place in the table by the hash of the style's parameters.
    places: HashMap<u64, usize>,
    /// The table length at which unused styles are dropped. Twice what was in use the last time,
    /// so looking at every cell stays rare, and a snapshot never shares a much longer table.
    compact_at: usize,
}

impl StyleIndex {
    pub(super) fn of(styles: &[ChildVtStyle]) -> Self {
        let hasher = RandomState::new();
        let keys = styles.iter().map(|style| hasher.hash_one(&style.params));
        let places = keys.zip(0..).collect();
        Self { hasher, places, compact_at: FIRST_COMPACTION.max(styles.len().saturating_mul(2)) }
    }
}

/// The index follows from the table, which the models compare already.
impl PartialEq for StyleIndex {
    fn eq(&self, _: &Self) -> bool {
        true
    }
}

impl Eq for StyleIndex {}

impl ChildVtModel {
    /// The id of `style`, reclaiming styles no cell shows any more when the table is full.
    ///
    /// `None` means every slot is on screen or in use, so the previous style stays. The default
    /// limit has more slots than there are cells, so only a smaller one can get there.
    pub(super) fn intern_style(&mut self, style: ChildVtStyle) -> Option<ChildVtStyleId> {
        if self.styles.len() <= COMPARED_STYLES
            && let Some(place) = self.styles.iter().rposition(|known| *known == style)
        {
            return Some(ChildVtStyleId(place));
        }
        let hash = self.style_index.hasher.hash_one(&style.params);
        if let Some(&place) = self.style_index.places.get(&hash)
            && self.styles[place] == style
        {
            return Some(ChildVtStyleId(place));
        }
        let maximum = self.limits.max_styles;
        if self.styles.len() >= maximum.min(self.style_index.compact_at) {
            self.compact_styles();
        }
        // Scrollback gives up its colours before the visible screens stop taking new ones.
        if self.styles.len() >= maximum {
            for screen in [&mut self.primary, &mut self.alternate] {
                Arc::make_mut(&mut screen.scrollback).clear();
            }
            self.compact_styles();
        }
        if self.styles.len() >= maximum {
            return None;
        }
        let place = self.styles.len();
        Arc::make_mut(&mut self.styles).push(style);
        self.style_index.places.insert(hash, place);
        Some(ChildVtStyleId(place))
    }

    /// Drop unused styles and renumber every reference; the default style stays first.
    fn compact_styles(&mut self) {
        #[cfg(test)]
        COMPACTIONS.set(COMPACTIONS.get() + 1);
        let mut used = vec![false; self.styles.len()];
        used[0] = true;
        for screen in [&self.primary, &self.alternate] {
            used[screen.style.0] = true;
            if let Some(saved) = &screen.saved_cursor {
                used[saved.style.0] = true;
            }
            let cells = screen.cells.iter().chain(screen.scrollback.iter().flatten());
            cells.for_each(|cell: &ChildVtCell| used[cell.style().0] = true);
        }
        if used.iter().all(|used| *used) {
            self.style_index.compact_at = used.len().saturating_mul(2);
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
        self.style_index = StyleIndex::of(styles);
        for screen in [&mut self.primary, &mut self.alternate] {
            screen.style = renumbered[screen.style.0];
            if let Some(saved) = &mut screen.saved_cursor {
                saved.style = renumbered[saved.style.0];
            }
            let scrollback = Arc::make_mut(&mut screen.scrollback).iter_mut().flatten();
            for cell in screen.cells.iter_mut().chain(scrollback) {
                cell.set_style(renumbered[cell.style().0]);
            }
        }
    }
}
