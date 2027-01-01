//! The renderer-wide selection of a screen: what it marks, and the cells it reads.

use std::collections::HashSet;

use super::{CellRole, ScreenBuffer, ScreenSelection};

impl ScreenBuffer {
    /// Apply one renderer-wide selection without reparsing retained text.
    ///
    /// A hit on any cell of a wide grapheme selects all of it. Source selections
    /// (an input's own selection) stay selected.
    pub fn apply_selection(&mut self, selection: Option<ScreenSelection>) {
        for cell in &mut self.storage.cells {
            cell.selected = cell.source_selected;
            cell.renderer_selected = false;
        }
        let Some(selection) = selection else { return };
        // Glyph ids are shared by equal graphemes, so select by screen position.
        let mut selected_heads = HashSet::new();
        for row in 0..self.rows {
            for column in 0..self.columns {
                if !selection.contains(row, column) {
                    continue;
                }
                let Some(cell) = self.cell(row, column) else { continue };
                if !cell.selectable {
                    continue;
                }
                if cell.glyph.is_some() {
                    let head_column = match cell.role {
                        CellRole::Head => column,
                        CellRole::Continuation { head_column } => head_column,
                        CellRole::Empty => continue,
                    };
                    selected_heads.insert((row, head_column));
                }
            }
        }
        for (row, head_column) in selected_heads {
            let mut column = head_column;
            while column < self.columns {
                let Some(index) = self.index(row, column) else { break };
                let cell = self.storage.cells[index];
                let belongs_to_head = match cell.role {
                    CellRole::Head => column == head_column,
                    CellRole::Continuation { head_column: owner } => owner == head_column,
                    CellRole::Empty => false,
                };
                if !belongs_to_head {
                    break;
                }
                if cell.selectable {
                    self.storage.cells[index].renderer_selected = true;
                    self.storage.cells[index].selected = true;
                }
                column = column.saturating_add(1);
            }
        }
    }

    /// Return the selected text, one line per row, trimmed on the right only.
    #[must_use]
    pub fn copy_selection(&self, selection: ScreenSelection) -> String {
        let start = selection.start();
        let end = selection.end();
        let start_row = start.row.min(self.rows.saturating_sub(1));
        let end_row = end.row.min(self.rows.saturating_sub(1));
        let mut output = String::new();
        for row in start_row..=end_row {
            let left =
                if row == start.row { start.column.min(self.columns.saturating_sub(1)) } else { 0 };
            let right = if row == end.row {
                end.column.min(self.columns.saturating_sub(1))
            } else {
                self.columns.saturating_sub(1)
            };
            let mut line = String::new();
            let mut cursor = left;
            for column in 0..self.columns {
                let Some(cell) = self.cell(row, column) else { continue };
                if !cell.renderer_selected || !cell.selectable || cell.role != CellRole::Head {
                    continue;
                }
                let Some(glyph) = cell.glyph.and_then(|id| self.glyph(id)) else { continue };
                if column.saturating_add(glyph.width()) <= left || column > right {
                    continue;
                }
                if column > cursor {
                    line.push_str(&" ".repeat(column - cursor));
                }
                line.push_str(glyph.text());
                cursor = cursor.max(column.saturating_add(glyph.width()));
            }
            let trimmed = line.trim_end_matches(' ');
            if row > start_row {
                output.push('\n');
            }
            output.push_str(trimmed);
        }
        output
    }
}
