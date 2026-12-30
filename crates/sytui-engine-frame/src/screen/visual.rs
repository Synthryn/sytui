//! Rows as a terminal has to be sent them that shows right-to-left text in the order it is written.
//!
//! Rows are laid out for a terminal that turns such text itself. For one that does not, the cells
//! are put where the other terminal would show them. Everything but the output keeps the order of
//! the text: selecting, copying and hit testing.

use std::sync::Arc;

use sytui_engine_layout::{holds_right_to_left, mirrored_mark, turned_row};

use super::{CellRole, ScreenBuffer, ScreenCell, ScreenGlyph};
use crate::CompositeFrame;

/// Text without a gap: its glyphs with the bytes, the first column and the columns of each.
#[derive(Default)]
struct Stretch {
    text: String,
    starts: Vec<usize>,
    glyphs: Vec<(usize, usize)>,
}

impl Stretch {
    /// Adds the columns of the text to `order`, from left to right, and begins the next.
    fn close(&mut self, order: &mut Vec<(usize, bool)>) {
        let columns = |(column, width): (usize, usize), turned| {
            (column..column + width).map(move |column| (column, turned))
        };
        if holds_right_to_left(&self.text) {
            for (glyph, turned) in turned_row(&self.text, &self.starts) {
                order.extend(columns(self.glyphs[glyph], turned));
            }
        } else {
            order.extend(self.glyphs.iter().flat_map(|glyph| columns(*glyph, false)));
        }
        self.text.clear();
        self.starts.clear();
        self.glyphs.clear();
    }
}

impl CompositeFrame {
    /// The frame in visual order; `None` when that is the order of its text.
    pub(crate) fn in_visual_order(&self) -> Option<Self> {
        let screen = self.screen.in_visual_order()?;
        let cursor = self.cursor.map(|cursor| {
            let column = self.screen.visual_column(cursor.row(), cursor.column());
            cursor.translated(cursor.row(), column)
        });
        let mut shown = self.clone();
        shown.screen = screen;
        shown.cursor = cursor;
        Some(shown)
    }
}

impl ScreenBuffer {
    /// The column whose text is shown at `column` of a screen sent in visual order.
    #[must_use]
    pub fn logical_column(&self, row: usize, column: usize) -> usize {
        if row >= self.rows || !self.holds_right_to_left() {
            return column;
        }
        self.visual_row(row).get(column).map_or(column, |(source, _)| *source)
    }

    /// The column that shows the text of `column` on a screen sent in visual order.
    pub(crate) fn visual_column(&self, row: usize, column: usize) -> usize {
        if row >= self.rows {
            return column;
        }
        self.visual_row(row).iter().position(|(source, _)| *source == column).unwrap_or(column)
    }

    /// The screen in visual order; `None` when that is the order of its text.
    #[must_use]
    pub(crate) fn in_visual_order(&self) -> Option<Self> {
        if !self.holds_right_to_left() {
            return None;
        }
        let mut shown = self.clone();
        for row in 0..self.rows {
            let mut head = 0;
            for (column, (source, turned)) in self.visual_row(row).into_iter().enumerate() {
                let mut cell = self.storage.cells[row * self.columns + source];
                match &mut cell.role {
                    CellRole::Head => head = column,
                    CellRole::Continuation { head_column } => *head_column = head,
                    CellRole::Empty => {}
                }
                if turned {
                    shown.mirror(&mut cell);
                }
                shown.storage.cells[row * self.columns + column] = cell;
            }
        }
        Some(shown)
    }

    /// Whether the screen shows text of a right-to-left script.
    #[must_use]
    pub fn holds_right_to_left(&self) -> bool {
        self.storage.glyphs.iter().flatten().any(|glyph| holds_right_to_left(&glyph.text))
    }

    /// The column each place of `row` takes its cell from, and whether its text is turned. Empty
    /// cells and drawn lines stay where they are, and so do the columns of a table between them.
    fn visual_row(&self, row: usize) -> Vec<(usize, bool)> {
        let mut order = Vec::with_capacity(self.columns);
        let mut stretch = Stretch::default();
        let cells = &self.storage.cells[row * self.columns..(row + 1) * self.columns];
        for (column, cell) in cells.iter().enumerate() {
            match (cell.role, self.cell_text(*cell)) {
                (CellRole::Continuation { head_column }, _)
                    if stretch.glyphs.last().is_some_and(|(head, _)| *head == head_column) =>
                {
                    if let Some((_, width)) = stretch.glyphs.last_mut() {
                        *width += 1;
                    }
                }
                (CellRole::Head, Some(text)) if !crate::render::draws_shapes(text) => {
                    stretch.starts.push(stretch.text.len());
                    stretch.glyphs.push((column, 1));
                    stretch.text.push_str(text);
                }
                _ => {
                    stretch.close(&mut order);
                    order.push((column, false));
                }
            }
        }
        stretch.close(&mut order);
        order
    }

    /// Shows the other side of a pair in `cell`: a bracket opens towards the text that follows.
    fn mirror(&mut self, cell: &mut ScreenCell) {
        let Some(glyph) = cell.glyph.and_then(|id| self.glyph(id)) else { return };
        let mut characters = glyph.text.chars();
        let (Some(mark), None) = (characters.next().and_then(mirrored_mark), characters.next())
        else {
            return;
        };
        let text = mark.to_string();
        let id = glyph.id.showing(&text);
        cell.glyph = Some(id);
        if self.storage.glyph_indexes.contains_key(&id) {
            return;
        }
        let glyph = ScreenGlyph { id, text: Arc::from(text), ..glyph.clone() };
        self.glyph_bytes = self.glyph_bytes.saturating_add(glyph.text.len());
        let index = self.storage.glyphs.len();
        self.storage.glyphs.push(Some(glyph));
        self.storage.glyph_indexes.insert(id, index);
    }
}
