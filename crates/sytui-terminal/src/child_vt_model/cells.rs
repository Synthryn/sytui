// Scroll arithmetic runs on child-controlled counts: no unchecked operators here.
#![deny(clippy::arithmetic_side_effects)]

//! The visible cells of one screen: a row-major window into a buffer with room to scroll.
//!
//! Scrolling a screen by moving every cell costs a screen per line. Here the window moves down the
//! buffer instead, and only the rows outside the scroll region are moved along with it. The window
//! returns to the front once the spare room is used, so the cells stay one slice.

use std::{
    fmt,
    ops::{Deref, DerefMut},
    sync::Arc,
};

use super::{ChildVtCell, ChildVtStyleId};

/// Copy-on-write cells of a screen or a frame; dereferences to the `rows * columns` of them.
#[derive(Clone)]
pub(super) struct Cells {
    buffer: Arc<Vec<ChildVtCell>>,
    start: usize,
    len: usize,
}

impl Cells {
    pub(super) fn new(cells: Vec<ChildVtCell>) -> Self {
        Self { len: cells.len(), buffer: Arc::new(cells), start: 0 }
    }

    fn end(&self) -> usize {
        self.start.saturating_add(self.len)
    }

    /// The whole buffer, not shared with any frame.
    fn unshared(&mut self) -> &mut Vec<ChildVtCell> {
        if Arc::get_mut(&mut self.buffer).is_none() {
            // Copy the window only: the spare room is made again when it is needed.
            self.buffer = Arc::new(self.to_vec());
            self.start = 0;
        }
        Arc::make_mut(&mut self.buffer)
    }

    /// Scrolls the rows `from..to` up by `amount`, which is at most their number; blank cells
    /// of `style` fill the rows that enter at the bottom.
    pub(super) fn scroll_up(
        &mut self,
        columns: usize,
        from: usize,
        to: usize,
        amount: usize,
        style: ChildVtStyleId,
    ) {
        let step = amount.saturating_mul(columns);
        let above = from.saturating_mul(columns);
        let end = to.saturating_mul(columns);
        let moving = end.saturating_sub(above).saturating_sub(step);
        let outside = above.saturating_add(self.len.saturating_sub(end));
        if outside < moving {
            self.move_window(step, above, end);
        } else {
            self[above..end].rotate_left(step);
        }
        blank(&mut self[end.saturating_sub(step)..end], style);
    }

    /// Moves the window `step` cells on, taking the first `above` cells and those from `end`
    /// along, so that only the cells between them have scrolled.
    fn move_window(&mut self, step: usize, above: usize, end: usize) {
        let len = self.len;
        // Unsharing may move the window to the front, so read where it is after.
        self.unshared();
        let mut start = self.start;
        let buffer = Arc::make_mut(&mut self.buffer);
        let room = len.saturating_mul(2);
        if buffer.len() < room {
            buffer.resize(room, ChildVtCell::empty());
        }
        if start.saturating_add(len).saturating_add(step) > buffer.len() {
            buffer[..start.saturating_add(len)].rotate_left(start);
            start = 0;
        }
        buffer[start..start.saturating_add(above).saturating_add(step)].rotate_right(step);
        let below = start.saturating_add(end)..start.saturating_add(len).saturating_add(step);
        buffer[below].rotate_right(step);
        self.start = start.saturating_add(step);
    }
}

/// Blanks `cells` in `style`. Faster than cloning one blank cell into each.
pub(super) fn blank(cells: &mut [ChildVtCell], style: ChildVtStyleId) {
    cells.fill_with(|| ChildVtCell::blank(style));
}

impl Deref for Cells {
    type Target = [ChildVtCell];

    fn deref(&self) -> &[ChildVtCell] {
        &self.buffer[self.start..self.end()]
    }
}

impl DerefMut for Cells {
    fn deref_mut(&mut self) -> &mut [ChildVtCell] {
        self.unshared();
        let window = self.start..self.end();
        &mut Arc::make_mut(&mut self.buffer)[window]
    }
}

impl PartialEq for Cells {
    fn eq(&self, other: &Self) -> bool {
        **self == **other
    }
}

impl Eq for Cells {}

impl fmt::Debug for Cells {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        (**self).fmt(f)
    }
}
