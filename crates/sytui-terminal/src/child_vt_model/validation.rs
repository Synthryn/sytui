//! Validation of child VT model limits and the operations applied to it.

use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

use crate::{
    ChildVtControl, ChildVtCursor, ChildVtErase, ChildVtMode, ChildVtOperation, ChildVtStyle,
};

use super::{
    ChildVtCell, ChildVtModel, ChildVtModelError, ChildVtModelLimits, ChildVtScreen,
    ChildVtScreenKind, ChildVtStyleId, MAX_CHILD_VT_BYTES, MAX_CHILD_VT_CELLS,
    MAX_CHILD_VT_COLUMNS, MAX_CHILD_VT_MODES, MAX_CHILD_VT_ROWS, MAX_CHILD_VT_SCROLLBACK,
    MAX_CHILD_VT_STYLE_PARAMS, MAX_CHILD_VT_STYLES, MAX_CHILD_VT_TEXT_BYTES,
    model::AdmissionCursor, parsing::merge_style,
};

impl ChildVtModelLimits {
    /// Validate limits against non-zero values and implementation caps.
    ///
    /// # Errors
    ///
    /// Returns [`ChildVtModelError::InvalidConfiguration`] when a limit is
    /// zero or exceeds its hard cap.
    pub fn validate(self) -> Result<(), ChildVtModelError> {
        if self.max_columns == 0
            || self.max_columns > MAX_CHILD_VT_COLUMNS
            || self.max_rows == 0
            || self.max_rows > MAX_CHILD_VT_ROWS
            || self.max_cells == 0
            || self.max_cells > MAX_CHILD_VT_CELLS
            || self.max_styles == 0
            || self.max_styles > MAX_CHILD_VT_STYLES
            || self.max_scrollback > MAX_CHILD_VT_SCROLLBACK
            || self.max_bytes == 0
            || self.max_bytes > MAX_CHILD_VT_BYTES
        {
            return Err(ChildVtModelError::InvalidConfiguration);
        }
        Ok(())
    }
}

impl ChildVtModel {
    #[expect(
        clippy::too_many_lines,
        reason = "The admission pass keeps every bounded operation case explicit before mutation."
    )]
    pub(super) fn preflight(
        &self,
        operations: &[ChildVtOperation],
    ) -> Result<(), ChildVtModelError> {
        let mut styles = self.styles.as_ref().clone();
        let mut active = self.active;
        let mut primary_style = self.primary.style;
        let mut alternate_style = self.alternate.style;
        let mut modes = self.modes.clone();
        let mut cursors = [
            AdmissionCursor {
                row: self.primary.cursor_row,
                column: self.primary.cursor_column,
                wrap_pending: self.primary.wrap_pending,
            },
            AdmissionCursor {
                row: self.alternate.cursor_row,
                column: self.alternate.cursor_column,
                wrap_pending: self.alternate.wrap_pending,
            },
        ];
        let mut saved_cursors = [
            self.primary.saved_cursor.as_ref().map(|saved| (saved.row, saved.column)),
            self.alternate.saved_cursor.as_ref().map(|saved| (saved.row, saved.column)),
        ];
        let mut additional_bytes = 0usize;
        let mut potential_scroll_rows =
            [self.primary.scrollback.len(), self.alternate.scrollback.len()];
        let mut potential_cells = self.retained_cells;
        let mut potential_scroll_bytes = 0usize;
        let mut newline_mode = self.mode(false, 20);
        for operation in operations {
            match operation {
                ChildVtOperation::Text(text) => {
                    if text.len() > MAX_CHILD_VT_TEXT_BYTES {
                        return Err(ChildVtModelError::TextLimitExceeded {
                            actual: text.len(),
                            maximum: MAX_CHILD_VT_TEXT_BYTES,
                        });
                    }
                    for grapheme in text.graphemes(true) {
                        if grapheme.len() > MAX_GRAPHEME_BYTES {
                            return Err(ChildVtModelError::ByteLimitExceeded {
                                actual: grapheme.len(),
                                maximum: MAX_GRAPHEME_BYTES,
                            });
                        }
                    }
                    additional_bytes = additional_bytes.saturating_add(text_payload_bytes(text));
                    let (cells, bytes) = self.potential_text(
                        text,
                        active,
                        &mut cursors[screen_index(active)],
                        &mut potential_scroll_rows,
                        newline_mode,
                    );
                    potential_cells = potential_cells.saturating_add(cells);
                    potential_scroll_bytes = potential_scroll_bytes.saturating_add(bytes);
                }
                ChildVtOperation::Control(control) => {
                    if matches!(
                        control,
                        ChildVtControl::LineFeed
                            | ChildVtControl::VerticalTab
                            | ChildVtControl::FormFeed
                    ) {
                        let (cells, bytes) = self.potential_control(
                            *control,
                            active,
                            &mut cursors[screen_index(active)],
                            &mut potential_scroll_rows,
                            newline_mode,
                        );
                        potential_cells = potential_cells.saturating_add(cells);
                        potential_scroll_bytes = potential_scroll_bytes.saturating_add(bytes);
                    } else {
                        self.potential_control(
                            *control,
                            active,
                            &mut cursors[screen_index(active)],
                            &mut potential_scroll_rows,
                            newline_mode,
                        );
                    }
                }
                ChildVtOperation::Style(style) => {
                    if style.params.len() > MAX_CHILD_VT_STYLE_PARAMS {
                        return Err(ChildVtModelError::StyleParametersExceeded {
                            actual: style.params.len(),
                            maximum: MAX_CHILD_VT_STYLE_PARAMS,
                        });
                    }
                    let current = if matches!(active, ChildVtScreenKind::Primary) {
                        styles[primary_style.0].clone()
                    } else {
                        styles[alternate_style.0].clone()
                    };
                    let next = merge_style(&current, &style.params);
                    if next.params.len() > MAX_CHILD_VT_STYLE_PARAMS {
                        return Err(ChildVtModelError::StyleParametersExceeded {
                            actual: next.params.len(),
                            maximum: MAX_CHILD_VT_STYLE_PARAMS,
                        });
                    }
                    let id = intern_style(&mut styles, next, self.limits.max_styles)?;
                    if matches!(active, ChildVtScreenKind::Primary) {
                        primary_style = id;
                    } else {
                        alternate_style = id;
                    }
                }
                ChildVtOperation::Mode(mode) => {
                    validate_mode(*mode)?;
                    if !modes
                        .iter()
                        .any(|entry| entry.private == mode.private && entry.mode == mode.mode)
                    {
                        modes.push(*mode);
                        if modes.len() > MAX_CHILD_VT_MODES {
                            return Err(ChildVtModelError::ModeLimitExceeded {
                                actual: modes.len(),
                                maximum: MAX_CHILD_VT_MODES,
                            });
                        }
                    }
                }
                ChildVtOperation::AlternateScreen { enabled } => {
                    active = if *enabled {
                        ChildVtScreenKind::Alternate
                    } else {
                        ChildVtScreenKind::Primary
                    };
                    if *enabled {
                        alternate_style = ChildVtStyleId(0);
                        potential_scroll_rows[1] = 0;
                        cursors[1] = AdmissionCursor { row: 0, column: 0, wrap_pending: false };
                        saved_cursors[1] = None;
                    }
                }
                ChildVtOperation::Cursor(cursor) => {
                    let index = screen_index(active);
                    let (cells, bytes) = self.potential_cursor(
                        *cursor,
                        &mut cursors[index],
                        &mut saved_cursors[index],
                        active,
                        &mut potential_scroll_rows,
                    );
                    potential_cells = potential_cells.saturating_add(cells);
                    potential_scroll_bytes = potential_scroll_bytes.saturating_add(bytes);
                }
                ChildVtOperation::Erase(ChildVtErase::Display(3)) => {
                    potential_scroll_rows[screen_index(active)] = 0;
                }
                ChildVtOperation::Erase(_) => {}
                ChildVtOperation::Reset => {
                    styles.clear();
                    styles.push(default_style());
                    primary_style = ChildVtStyleId(0);
                    alternate_style = ChildVtStyleId(0);
                    potential_scroll_rows = [0, 0];
                    potential_cells = self.columns().saturating_mul(self.rows()).saturating_mul(2);
                    modes.clear();
                    active = ChildVtScreenKind::Primary;
                    cursors = [
                        AdmissionCursor { row: 0, column: 0, wrap_pending: false },
                        AdmissionCursor { row: 0, column: 0, wrap_pending: false },
                    ];
                    saved_cursors = [None, None];
                    newline_mode = false;
                }
            }
            if let ChildVtOperation::Mode(mode) = operation
                && !mode.private
                && mode.mode == 20
            {
                newline_mode = mode.enabled;
            }
        }
        if potential_cells > self.limits.max_cells {
            return Err(ChildVtModelError::CellLimitExceeded {
                actual: potential_cells,
                maximum: self.limits.max_cells,
            });
        }
        let actual = self
            .retained_bytes
            .saturating_add(additional_bytes)
            .saturating_add(potential_scroll_bytes);
        if actual > self.limits.max_bytes {
            return Err(ChildVtModelError::ByteLimitExceeded {
                actual,
                maximum: self.limits.max_bytes,
            });
        }
        Ok(())
    }

    fn potential_text(
        &self,
        text: &str,
        active: ChildVtScreenKind,
        cursor: &mut AdmissionCursor,
        scrollback_rows: &mut [usize; 2],
        newline_mode: bool,
    ) -> (usize, usize) {
        let mut printable = String::new();
        let mut cells: usize = 0;
        let mut bytes: usize = 0;
        for character in text.chars() {
            if matches!(character, '\n' | '\r' | '\t' | '\u{8}') || character.is_control() {
                let (added_cells, added_bytes) =
                    self.potential_graphemes(&printable, active, cursor, scrollback_rows);
                cells = cells.saturating_add(added_cells);
                bytes = bytes.saturating_add(added_bytes);
                printable.clear();
                let (added_cells, added_bytes) = self.potential_control(
                    match character {
                        '\n' => ChildVtControl::LineFeed,
                        '\r' => ChildVtControl::CarriageReturn,
                        '\t' => ChildVtControl::HorizontalTab,
                        '\u{8}' => ChildVtControl::Backspace,
                        _ => ChildVtControl::Bell,
                    },
                    active,
                    cursor,
                    scrollback_rows,
                    newline_mode,
                );
                cells = cells.saturating_add(added_cells);
                bytes = bytes.saturating_add(added_bytes);
            } else {
                printable.push(character);
            }
        }
        let (added_cells, added_bytes) =
            self.potential_graphemes(&printable, active, cursor, scrollback_rows);
        (cells.saturating_add(added_cells), bytes.saturating_add(added_bytes))
    }

    fn potential_graphemes(
        &self,
        text: &str,
        active: ChildVtScreenKind,
        cursor: &mut AdmissionCursor,
        scrollback_rows: &mut [usize; 2],
    ) -> (usize, usize) {
        let mut cells: usize = 0;
        let mut bytes: usize = 0;
        for grapheme in text.graphemes(true) {
            let width = grapheme.width();
            if width == 0 || width > self.columns() {
                continue;
            }
            if cursor.wrap_pending || cursor.column.saturating_add(width) > self.columns() {
                let (added_cells, added_bytes) =
                    self.potential_line_feed(active, cursor, scrollback_rows, true);
                cells = cells.saturating_add(added_cells);
                bytes = bytes.saturating_add(added_bytes);
            }
            cursor.column = if cursor.column + width == self.columns() {
                self.columns() - 1
            } else {
                cursor.column + width
            };
            cursor.wrap_pending = cursor.column + 1 == self.columns();
        }
        (cells, bytes)
    }

    fn potential_control(
        &self,
        control: ChildVtControl,
        active: ChildVtScreenKind,
        cursor: &mut AdmissionCursor,
        scrollback_rows: &mut [usize; 2],
        newline_mode: bool,
    ) -> (usize, usize) {
        match control {
            ChildVtControl::LineFeed | ChildVtControl::VerticalTab | ChildVtControl::FormFeed => {
                let result = self.potential_line_feed(active, cursor, scrollback_rows, false);
                if newline_mode {
                    cursor.column = 0;
                }
                result
            }
            ChildVtControl::CarriageReturn => {
                cursor.column = 0;
                cursor.wrap_pending = false;
                (0, 0)
            }
            ChildVtControl::Backspace => {
                cursor.column = cursor.column.saturating_sub(1);
                cursor.wrap_pending = false;
                (0, 0)
            }
            ChildVtControl::HorizontalTab => {
                cursor.column = (((cursor.column / 8) + 1) * 8).min(self.columns() - 1);
                cursor.wrap_pending = false;
                (0, 0)
            }
            ChildVtControl::Bell => (0, 0),
        }
    }

    fn potential_cursor(
        &self,
        cursor_operation: ChildVtCursor,
        cursor: &mut AdmissionCursor,
        saved: &mut Option<(usize, usize)>,
        active: ChildVtScreenKind,
        scrollback_rows: &mut [usize; 2],
    ) -> (usize, usize) {
        let mut result = (0, 0);
        match cursor_operation {
            ChildVtCursor::Up(amount) => {
                cursor.row = cursor.row.saturating_sub(as_usize(amount));
            }
            ChildVtCursor::Down(amount) => {
                cursor.row = cursor.row.saturating_add(as_usize(amount)).min(self.rows() - 1);
            }
            ChildVtCursor::Left(amount) => {
                cursor.column = cursor.column.saturating_sub(as_usize(amount));
            }
            ChildVtCursor::Right(amount) => {
                cursor.column =
                    cursor.column.saturating_add(as_usize(amount)).min(self.columns() - 1);
            }
            ChildVtCursor::NextLine(amount) => {
                cursor.row = cursor.row.saturating_add(as_usize(amount)).min(self.rows() - 1);
                cursor.column = 0;
            }
            ChildVtCursor::PreviousLine(amount) => {
                cursor.row = cursor.row.saturating_sub(as_usize(amount));
                cursor.column = 0;
            }
            ChildVtCursor::Column(column) => cursor.column = one_based(column, self.columns()),
            ChildVtCursor::Row(row) => cursor.row = one_based(row, self.rows()),
            ChildVtCursor::Position { row, column } => {
                cursor.row = one_based(row, self.rows());
                cursor.column = one_based(column, self.columns());
            }
            ChildVtCursor::Save => *saved = Some((cursor.row, cursor.column)),
            ChildVtCursor::Restore => {
                if let Some((row, column)) = *saved {
                    cursor.row = row.min(self.rows() - 1);
                    cursor.column = column.min(self.columns() - 1);
                }
            }
            ChildVtCursor::Index => {
                result = self.potential_line_feed(active, cursor, scrollback_rows, false);
            }
            ChildVtCursor::ReverseIndex => {
                if cursor.row == 0 {
                    cursor.wrap_pending = false;
                } else {
                    cursor.row -= 1;
                }
            }
        }
        cursor.wrap_pending = false;
        result
    }

    fn potential_line_feed(
        &self,
        active: ChildVtScreenKind,
        cursor: &mut AdmissionCursor,
        scrollback_rows: &mut [usize; 2],
        wrapped: bool,
    ) -> (usize, usize) {
        if cursor.row + 1 < self.rows() {
            cursor.row += 1;
            if wrapped {
                cursor.column = 0;
            }
            cursor.wrap_pending = false;
            return (0, 0);
        }
        if wrapped {
            cursor.column = 0;
        }
        cursor.wrap_pending = false;
        self.potential_scroll(scrollback_rows, active)
    }

    fn potential_scroll(
        &self,
        scrollback_rows: &mut [usize; 2],
        active: ChildVtScreenKind,
    ) -> (usize, usize) {
        if self.limits.max_scrollback == 0 {
            return (0, 0);
        }
        let index = screen_index(active);
        let rows = 1;
        let available = self.limits.max_scrollback.saturating_sub(scrollback_rows[index]);
        let added = rows.min(available).saturating_mul(self.columns());
        scrollback_rows[index] =
            scrollback_rows[index].saturating_add(rows).min(self.limits.max_scrollback);
        let row_bytes = self.max_row_bytes(active);
        (added, rows.saturating_mul(row_bytes))
    }

    fn max_row_bytes(&self, active: ChildVtScreenKind) -> usize {
        self.screen_for(active)
            .cells
            .chunks(self.columns())
            .map(cells_bytes)
            .max()
            .unwrap_or_default()
    }

    fn screen_for(&self, screen: ChildVtScreenKind) -> &ChildVtScreen {
        match screen {
            ChildVtScreenKind::Primary => &self.primary,
            ChildVtScreenKind::Alternate => &self.alternate,
        }
    }
}

const MAX_GRAPHEME_BYTES: usize = 4 * 1024;

fn screen_index(screen: ChildVtScreenKind) -> usize {
    match screen {
        ChildVtScreenKind::Primary => 0,
        ChildVtScreenKind::Alternate => 1,
    }
}

pub(super) fn checked_dimensions(
    columns: usize,
    rows: usize,
    limits: ChildVtModelLimits,
) -> Result<(), ChildVtModelError> {
    if columns == 0 || rows == 0 || columns > limits.max_columns || rows > limits.max_rows {
        return Err(ChildVtModelError::InvalidDimensions { columns, rows });
    }
    let visible = columns.checked_mul(rows).and_then(|count| count.checked_mul(2)).ok_or(
        ChildVtModelError::CellLimitExceeded { actual: usize::MAX, maximum: limits.max_cells },
    )?;
    if visible > limits.max_cells {
        return Err(ChildVtModelError::CellLimitExceeded {
            actual: visible,
            maximum: limits.max_cells,
        });
    }
    Ok(())
}

pub(super) fn default_style() -> ChildVtStyle {
    ChildVtStyle::default()
}

pub(super) fn as_usize(value: u32) -> usize {
    usize::try_from(value).unwrap_or(usize::MAX)
}

pub(super) fn one_based(value: u32, bound: usize) -> usize {
    as_usize(value).saturating_sub(1).min(bound - 1)
}

fn cells_bytes(cells: &[ChildVtCell]) -> usize {
    cells.iter().filter_map(ChildVtCell::text).map(str::len).fold(0, usize::saturating_add)
}

pub(super) fn text_payload_bytes(text: &str) -> usize {
    text.chars().filter(|character| !character.is_control()).map(char::len_utf8).sum()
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

fn validate_mode(mode: ChildVtMode) -> Result<(), ChildVtModelError> {
    let supported = (mode.private
        && matches!(mode.mode, 1 | 25 | 1000 | 1002 | 1003 | 1006 | 1015 | 1016 | 2004))
        || (!mode.private && matches!(mode.mode, 4 | 20));
    if supported {
        Ok(())
    } else {
        Err(ChildVtModelError::UnsupportedMode { private: mode.private, mode: mode.mode })
    }
}

pub(super) fn intern_style(
    styles: &mut Vec<ChildVtStyle>,
    style: ChildVtStyle,
    maximum: usize,
) -> Result<ChildVtStyleId, ChildVtModelError> {
    if let Some((index, _)) = styles.iter().enumerate().find(|(_, candidate)| **candidate == style)
    {
        return Ok(ChildVtStyleId(index));
    }
    let actual = styles.len() + 1;
    if actual > maximum {
        return Err(ChildVtModelError::StyleLimitExceeded { actual, maximum });
    }
    styles.push(style);
    Ok(ChildVtStyleId(styles.len() - 1))
}
