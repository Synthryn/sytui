//! Layout state for editable input text, including the line that holds the cursor.

use std::sync::Arc;

use crate::{UnicodeClusterKind, UnicodeProfile};

use super::super::{
    MAX_TEXT_CELLS,
    measurement::{atom_text, atom_width},
    model::{CellSpan, CursorLocation, TextLayoutOptions},
    segmentation::TextAtom,
    validation::TextRunError,
};

pub(super) struct InputLayoutState {
    top_line: usize,
    visible_end: usize,
    left_column: usize,
    columns: usize,
    cursor_line: Option<usize>,
    options: TextLayoutOptions,
    current_line: usize,
    logical_column: usize,
    column: usize,
    cell_count: usize,
    spans: Vec<CellSpan>,
    cursor_location: Option<CursorLocation>,
    skip_line: bool,
}

impl InputLayoutState {
    pub(super) fn new(
        top_line: usize,
        visible_end: usize,
        left_column: usize,
        columns: usize,
        cursor_line: Option<usize>,
        options: TextLayoutOptions,
    ) -> Self {
        Self {
            top_line,
            visible_end,
            left_column,
            columns,
            cursor_line,
            options,
            current_line: 0,
            logical_column: 0,
            column: 0,
            cell_count: 0,
            spans: Vec::new(),
            cursor_location: None,
            skip_line: false,
        }
    }

    pub(super) fn append(
        &mut self,
        atom: &TextAtom,
        profile: UnicodeProfile,
    ) -> Result<bool, TextRunError> {
        if self.current_line >= self.visible_end {
            return Ok(false);
        }
        if atom.kind == UnicodeClusterKind::HardBreak {
            self.append_hard_break(atom);
            return Ok(true);
        }
        if self.skip_line {
            return Ok(true);
        }
        if self.current_line < self.top_line {
            self.logical_column = self.logical_column.saturating_add(1);
            return Ok(true);
        }
        if self.current_line >= self.visible_end {
            return Ok(false);
        }
        if self.logical_column < self.left_column {
            self.logical_column = self.logical_column.saturating_add(1);
            return Ok(true);
        }
        self.record_cursor_before(atom);
        self.append_atom(atom, profile)
    }

    fn append_hard_break(&mut self, atom: &TextAtom) {
        if self.current_line >= self.top_line
            && self.cursor_line == Some(self.current_line)
            && self.options.cursor.is_some_and(|cursor| cursor.offset >= atom.source_start)
            && self.logical_column >= self.left_column
            && self.column < self.columns
        {
            self.cursor_location = self.cursor_location.or_else(|| self.cursor_at(self.column));
        }
        self.current_line = self.current_line.saturating_add(1);
        self.logical_column = 0;
        self.column = 0;
        self.skip_line = false;
    }

    fn record_cursor_before(&mut self, atom: &TextAtom) {
        if self.cursor_location.is_none()
            && self.cursor_line == Some(self.current_line)
            && self.options.cursor.is_some_and(|cursor| cursor.offset <= atom.source_start)
            && self.column < self.columns
        {
            self.cursor_location = self.cursor_at(self.column);
        }
    }

    fn append_atom(
        &mut self,
        atom: &TextAtom,
        profile: UnicodeProfile,
    ) -> Result<bool, TextRunError> {
        let width = atom_width(atom, self.column, profile);
        if width > self.columns.saturating_sub(self.column) {
            self.skip_line = true;
            return Ok(true);
        }
        let text = atom_text(atom, width);
        let selected = self
            .options
            .selection
            .is_some_and(|selection| selection.intersects(atom.source_start, atom.source_end));
        let cursor = self.options.cursor.is_some_and(|requested| {
            requested.visible
                && requested.offset >= atom.source_start
                && requested.offset < atom.source_end
        });
        self.cell_count = self.cell_count.saturating_add(width);
        if self.cell_count > MAX_TEXT_CELLS {
            return Err(TextRunError::CellLimitExceeded {
                actual: self.cell_count,
                maximum: MAX_TEXT_CELLS,
            });
        }
        self.spans.push(CellSpan {
            row: self.current_line - self.top_line,
            column: self.column,
            width,
            text: Arc::from(text),
            source_start: atom.source_start,
            source_end: atom.source_end,
            source_utf16_start: atom.source_utf16_start,
            source_utf16_end: atom.source_utf16_end,
            source_tracked: atom.source_tracked,
            source_owner: atom.source_owner,
            glyph: atom.glyph,
            style: atom.style,
            selected,
            selectable: atom.selectable,
            cursor,
        });
        if self.cursor_location.is_none()
            && self.cursor_line == Some(self.current_line)
            && self.options.cursor.is_some_and(|requested| {
                requested.offset > atom.source_start && requested.offset < atom.source_end
            })
        {
            self.cursor_location = self.cursor_at(self.column);
        }
        self.column = self.column.saturating_add(width);
        self.logical_column = self.logical_column.saturating_add(1);
        Ok(true)
    }

    fn cursor_at(&self, column: usize) -> Option<CursorLocation> {
        self.options.cursor.map(|cursor| CursorLocation {
            row: self.current_line - self.top_line,
            column,
            shape: cursor.shape,
            visible: cursor.visible,
            color: cursor.color,
        })
    }

    pub(super) fn finish(
        mut self,
        source_length: usize,
    ) -> (Vec<CellSpan>, Option<CursorLocation>) {
        if self.current_line < self.visible_end
            && self.current_line >= self.top_line
            && self.cursor_line == Some(self.current_line)
            && self.options.cursor.is_some_and(|cursor| cursor.offset >= source_length)
            && self.logical_column >= self.left_column
            && self.column < self.columns
        {
            self.cursor_location = self.cursor_location.or_else(|| self.cursor_at(self.column));
        }
        (self.spans, self.cursor_location)
    }
}

pub(super) fn input_cursor_line(atoms: &[TextAtom], offset: usize) -> usize {
    let mut line = 0_usize;
    for atom in atoms {
        if atom.kind == UnicodeClusterKind::HardBreak {
            if offset < atom.source_end {
                return line;
            }
            line = line.saturating_add(1);
        }
    }
    line
}
