//! Validation of child VT model limits and the operations applied to it.

use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

use crate::{
    ChildVtControl, ChildVtCursor, ChildVtEdit, ChildVtErase, ChildVtMode, ChildVtOperation,
    ChildVtStyle,
};

use super::{
    ChildVtModel, ChildVtModelError, ChildVtModelLimits, ChildVtScreenKind, MAX_CHILD_VT_BYTES,
    MAX_CHILD_VT_CELLS, MAX_CHILD_VT_COLUMNS, MAX_CHILD_VT_MODES, MAX_CHILD_VT_ROWS,
    MAX_CHILD_VT_SCROLLBACK, MAX_CHILD_VT_STYLE_PARAMS, MAX_CHILD_VT_STYLES,
    MAX_CHILD_VT_TEXT_BYTES,
    model::{AUTOWRAP_MODE, AdmissionCursor, ORIGIN_MODE},
    parsing::merge_style,
    tabs::TabStops,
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
    pub(super) fn preflight(
        &self,
        operations: &[ChildVtOperation],
    ) -> Result<(usize, usize), ChildVtModelError> {
        let mut state = Admission::new(self);
        let primary = &self.primary;
        if primary.scroll_top == 0 && primary.scroll_bottom.saturating_add(1) < primary.rows {
            self.fill_history(&mut state);
        }
        for operation in operations {
            self.admit_operation(&mut state, operation)?;
            if let ChildVtOperation::Mode(mode) = operation {
                match (mode.private, mode.mode) {
                    (false, 20) => state.line.newline = mode.enabled,
                    (true, AUTOWRAP_MODE) => state.line.autowrap = mode.enabled,
                    (true, ORIGIN_MODE) => {
                        state.cursors[screen_index(state.active)] = AdmissionCursor::HOME;
                    }
                    _ => {}
                }
            }
        }
        if state.potential_cells > self.limits.max_cells {
            return Err(ChildVtModelError::CellLimitExceeded {
                actual: state.potential_cells,
                maximum: self.limits.max_cells,
            });
        }
        // A scroll moves a row into history, so only the batch's own text can add bytes.
        let actual = self.retained_bytes.saturating_add(state.additional_bytes);
        if actual > self.limits.max_bytes {
            return Err(ChildVtModelError::ByteLimitExceeded {
                actual,
                maximum: self.limits.max_bytes,
            });
        }
        Ok((state.potential_cells, actual))
    }

    fn admit_operation(
        &self,
        state: &mut Admission,
        operation: &ChildVtOperation,
    ) -> Result<(), ChildVtModelError> {
        match operation {
            ChildVtOperation::Text(text) => self.admit_text(state, text)?,
            ChildVtOperation::Control(control) => self.admit_control(state, *control),
            ChildVtOperation::Style(style) => Self::admit_style(state, style)?,
            ChildVtOperation::Mode(mode) => admit_mode(state, *mode)?,
            ChildVtOperation::AlternateScreen { enabled } => {
                state.active = if *enabled {
                    ChildVtScreenKind::Alternate
                } else {
                    ChildVtScreenKind::Primary
                };
                if *enabled {
                    state.alternate_style = ChildVtStyle::default();
                    state.scroll.rows[1] = 0;
                    state.cursors[1] = AdmissionCursor::HOME;
                    state.saved_cursors[1] = None;
                }
            }
            ChildVtOperation::Cursor(cursor) => {
                let index = screen_index(state.active);
                state.potential_cells =
                    state.potential_cells.saturating_add(self.potential_cursor(
                        *cursor,
                        &mut state.cursors[index],
                        &mut state.saved_cursors[index],
                        state.active,
                        &mut state.scroll,
                    ));
            }
            ChildVtOperation::Tab(tab) => {
                let cursor = &mut state.cursors[screen_index(state.active)];
                cursor.column = state.line.tabs.apply(*tab, cursor.column);
                cursor.wrap_pending = false;
            }
            ChildVtOperation::Erase(ChildVtErase::Display(3)) => {
                state.scroll.rows[screen_index(state.active)] = 0;
            }
            // A region from the first row, and a scroll of it, can add history that the cursor
            // simulation does not see: count the history as full.
            ChildVtOperation::Edit(ChildVtEdit::ScrollUp(_))
            | ChildVtOperation::ScrollRegion { top: 0 | 1, .. } => self.fill_history(state),
            ChildVtOperation::Erase(_)
            | ChildVtOperation::Edit(_)
            | ChildVtOperation::Report(_)
            | ChildVtOperation::ScrollRegion { .. } => {}
            ChildVtOperation::Reset => self.admit_reset(state),
            ChildVtOperation::SoftReset => {
                if matches!(state.active, ChildVtScreenKind::Primary) {
                    state.primary_style = ChildVtStyle::default();
                } else {
                    state.alternate_style = ChildVtStyle::default();
                }
                state.saved_cursors[screen_index(state.active)] = None;
                state.line.autowrap = true;
            }
            ChildVtOperation::AlignmentTest => {
                state.additional_bytes = state
                    .additional_bytes
                    .saturating_add(self.columns().saturating_mul(self.rows()));
                state.cursors[screen_index(state.active)] = AdmissionCursor::HOME;
            }
        }
        Ok(())
    }

    fn admit_text(&self, state: &mut Admission, text: &str) -> Result<(), ChildVtModelError> {
        if text.len() > MAX_CHILD_VT_TEXT_BYTES {
            return Err(ChildVtModelError::TextLimitExceeded {
                actual: text.len(),
                maximum: MAX_CHILD_VT_TEXT_BYTES,
            });
        }
        // Only a text this long can hold a grapheme past the bound.
        for grapheme in text.graphemes(true).take_while(|_| text.len() > MAX_GRAPHEME_BYTES) {
            if grapheme.len() > MAX_GRAPHEME_BYTES {
                return Err(ChildVtModelError::ByteLimitExceeded {
                    actual: grapheme.len(),
                    maximum: MAX_GRAPHEME_BYTES,
                });
            }
        }
        state.additional_bytes = state.additional_bytes.saturating_add(text_payload_bytes(text));
        state.potential_cells = state.potential_cells.saturating_add(self.potential_text(
            text,
            state.active,
            &mut state.cursors[screen_index(state.active)],
            &mut state.scroll,
            &state.line,
        ));
        Ok(())
    }

    fn admit_control(&self, state: &mut Admission, control: ChildVtControl) {
        state.potential_cells = state.potential_cells.saturating_add(self.potential_control(
            control,
            state.active,
            &mut state.cursors[screen_index(state.active)],
            &mut state.scroll,
            &state.line,
        ));
    }

    fn admit_style(state: &mut Admission, style: &ChildVtStyle) -> Result<(), ChildVtModelError> {
        if style.params.len() > MAX_CHILD_VT_STYLE_PARAMS {
            return Err(ChildVtModelError::StyleParametersExceeded {
                actual: style.params.len(),
                maximum: MAX_CHILD_VT_STYLE_PARAMS,
            });
        }
        let primary = matches!(state.active, ChildVtScreenKind::Primary);
        let current = if primary { &mut state.primary_style } else { &mut state.alternate_style };
        let next = merge_style(current, &style.params);
        if next.params.len() > MAX_CHILD_VT_STYLE_PARAMS {
            return Err(ChildVtModelError::StyleParametersExceeded {
                actual: next.params.len(),
                maximum: MAX_CHILD_VT_STYLE_PARAMS,
            });
        }
        *current = next;
        Ok(())
    }

    fn fill_history(&self, state: &mut Admission) {
        if !matches!(state.active, ChildVtScreenKind::Primary) {
            return;
        }
        let maximum = self.scrollback_rows(self.columns(), self.rows());
        let added = maximum.saturating_sub(state.scroll.rows[0]);
        state.potential_cells =
            state.potential_cells.saturating_add(added.saturating_mul(self.columns()));
        state.scroll.rows[0] = state.scroll.rows[0].max(maximum);
    }

    fn admit_reset(&self, state: &mut Admission) {
        state.primary_style = ChildVtStyle::default();
        state.alternate_style = ChildVtStyle::default();
        state.scroll.rows = [0, 0];
        state.potential_cells = self.columns().saturating_mul(self.rows()).saturating_mul(2);
        state.modes.clear();
        state.active = ChildVtScreenKind::Primary;
        state.cursors = [AdmissionCursor::HOME, AdmissionCursor::HOME];
        state.saved_cursors = [None, None];
        state.line =
            LineRules { newline: false, autowrap: true, tabs: TabStops::new(self.columns()) };
    }

    /// The cells `text` may add, moving `cursor` as writing it would.
    fn potential_text(
        &self,
        text: &str,
        active: ChildVtScreenKind,
        cursor: &mut AdmissionCursor,
        scroll: &mut Scroll,
        line: &LineRules,
    ) -> usize {
        let mut printable = String::new();
        let mut cells: usize = 0;
        for character in text.chars() {
            if character.is_control() {
                cells = cells.saturating_add(self.potential_graphemes(
                    &printable,
                    active,
                    cursor,
                    scroll,
                    line.autowrap,
                ));
                printable.clear();
                cells = cells.saturating_add(self.potential_control(
                    match character {
                        '\n' => ChildVtControl::LineFeed,
                        '\r' => ChildVtControl::CarriageReturn,
                        '\t' => ChildVtControl::HorizontalTab,
                        '\u{8}' => ChildVtControl::Backspace,
                        _ => ChildVtControl::Bell,
                    },
                    active,
                    cursor,
                    scroll,
                    line,
                ));
            } else {
                printable.push(character);
            }
        }
        cells.saturating_add(self.potential_graphemes(
            &printable,
            active,
            cursor,
            scroll,
            line.autowrap,
        ))
    }

    fn potential_graphemes(
        &self,
        text: &str,
        active: ChildVtScreenKind,
        cursor: &mut AdmissionCursor,
        scroll: &mut Scroll,
        autowrap: bool,
    ) -> usize {
        let mut cells: usize = 0;
        // ASCII is one cell a byte, as when it is written.
        let ascii = text.is_ascii();
        let graphemes = (!ascii).then(|| text.graphemes(true));
        let widths = std::iter::repeat_n(1, if ascii { text.len() } else { 0 })
            .chain(graphemes.into_iter().flatten().map(UnicodeWidthStr::width));
        for width in widths {
            if width == 0 || width > self.columns() {
                continue;
            }
            if !autowrap {
                cursor.column = cursor.column.saturating_add(width).min(self.columns() - 1);
                continue;
            }
            if cursor.wrap_pending || cursor.column.saturating_add(width) > self.columns() {
                cells =
                    cells.saturating_add(self.potential_line_feed(active, cursor, scroll, true));
            }
            cursor.column = if cursor.column + width == self.columns() {
                self.columns() - 1
            } else {
                cursor.column + width
            };
            cursor.wrap_pending = cursor.column + 1 == self.columns();
        }
        cells
    }

    fn potential_control(
        &self,
        control: ChildVtControl,
        active: ChildVtScreenKind,
        cursor: &mut AdmissionCursor,
        scroll: &mut Scroll,
        line: &LineRules,
    ) -> usize {
        match control {
            ChildVtControl::LineFeed | ChildVtControl::VerticalTab | ChildVtControl::FormFeed => {
                let result = self.potential_line_feed(active, cursor, scroll, false);
                if line.newline {
                    cursor.column = 0;
                }
                result
            }
            ChildVtControl::CarriageReturn => {
                cursor.column = 0;
                cursor.wrap_pending = false;
                0
            }
            ChildVtControl::Backspace => {
                cursor.column = cursor.column.saturating_sub(1);
                cursor.wrap_pending = false;
                0
            }
            ChildVtControl::HorizontalTab if cursor.wrap_pending => 0,
            ChildVtControl::HorizontalTab => {
                cursor.column = line.tabs.forward(cursor.column, 1);
                cursor.wrap_pending = false;
                0
            }
            ChildVtControl::Bell => 0,
        }
    }

    fn potential_cursor(
        &self,
        cursor_operation: ChildVtCursor,
        cursor: &mut AdmissionCursor,
        saved: &mut Option<(usize, usize)>,
        active: ChildVtScreenKind,
        scroll: &mut Scroll,
    ) -> usize {
        let mut result = 0;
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
                let (row, column) = saved.unwrap_or_default();
                cursor.row = row.min(self.rows() - 1);
                cursor.column = column.min(self.columns() - 1);
            }
            ChildVtCursor::Index => {
                result = self.potential_line_feed(active, cursor, scroll, false);
            }
            ChildVtCursor::ReverseIndex => cursor.row = cursor.row.saturating_sub(1),
        }
        cursor.wrap_pending = false;
        result
    }

    fn potential_line_feed(
        &self,
        active: ChildVtScreenKind,
        cursor: &mut AdmissionCursor,
        scroll: &mut Scroll,
        wrapped: bool,
    ) -> usize {
        if cursor.row + 1 < self.rows() {
            cursor.row += 1;
            if wrapped {
                cursor.column = 0;
            }
            cursor.wrap_pending = false;
            return 0;
        }
        if wrapped {
            cursor.column = 0;
        }
        cursor.wrap_pending = false;
        self.potential_scroll(scroll, active)
    }

    fn potential_scroll(&self, scroll: &mut Scroll, active: ChildVtScreenKind) -> usize {
        if self.limits.max_scrollback == 0 || matches!(active, ChildVtScreenKind::Alternate) {
            return 0;
        }
        let index = screen_index(active);
        let maximum = self.scrollback_rows(self.columns(), self.rows());
        let available = maximum.saturating_sub(scroll.rows[index]);
        let added = available.min(1).saturating_mul(self.columns());
        scroll.rows[index] = scroll.rows[index].saturating_add(1).min(maximum);
        added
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

pub(super) fn as_usize(value: u32) -> usize {
    usize::try_from(value).unwrap_or(usize::MAX)
}

pub(super) fn one_based(value: u32, bound: usize) -> usize {
    as_usize(value).saturating_sub(1).min(bound - 1)
}

pub(super) fn text_payload_bytes(text: &str) -> usize {
    text.chars().filter(|character| !character.is_control()).map(char::len_utf8).sum()
}

fn validate_mode(mode: ChildVtMode) -> Result<(), ChildVtModelError> {
    let supported = (mode.private
        && matches!(
            mode.mode,
            1 | ORIGIN_MODE | AUTOWRAP_MODE | 25 | 1000 | 1002 | 1003 | 1006 | 1015 | 1016 | 2004
        ))
        || (!mode.private && matches!(mode.mode, 4 | 20));
    if supported {
        Ok(())
    } else {
        Err(ChildVtModelError::UnsupportedMode { private: mode.private, mode: mode.mode })
    }
}

/// Scrollback rows per screen as the batch fills them.
struct Scroll {
    rows: [usize; 2],
}

/// What decides where a control or a full row moves the cursor.
struct LineRules {
    newline: bool,
    autowrap: bool,
    tabs: TabStops,
}

/// Mutable shadow state the admission pass advances while it simulates the operations.
struct Admission {
    active: ChildVtScreenKind,
    primary_style: ChildVtStyle,
    alternate_style: ChildVtStyle,
    modes: Vec<ChildVtMode>,
    cursors: [AdmissionCursor; 2],
    saved_cursors: [Option<(usize, usize)>; 2],
    additional_bytes: usize,
    scroll: Scroll,
    potential_cells: usize,
    line: LineRules,
}

impl Admission {
    fn new(model: &ChildVtModel) -> Self {
        Self {
            active: model.active,
            primary_style: model.styles[model.primary.style.0].clone(),
            alternate_style: model.styles[model.alternate.style.0].clone(),
            modes: model.modes.clone(),
            cursors: [
                AdmissionCursor {
                    row: model.primary.cursor_row,
                    column: model.primary.cursor_column,
                    wrap_pending: model.primary.wrap_pending,
                },
                AdmissionCursor {
                    row: model.alternate.cursor_row,
                    column: model.alternate.cursor_column,
                    wrap_pending: model.alternate.wrap_pending,
                },
            ],
            saved_cursors: [
                model.primary.saved_cursor.as_ref().map(|saved| (saved.row, saved.column)),
                model.alternate.saved_cursor.as_ref().map(|saved| (saved.row, saved.column)),
            ],
            additional_bytes: 0,
            scroll: Scroll {
                rows: [model.primary.scrollback.len(), model.alternate.scrollback.len()],
            },
            potential_cells: model.retained_cells,
            line: LineRules {
                newline: model.mode(false, 20),
                autowrap: model.autowrap(),
                tabs: model.tabs.clone(),
            },
        }
    }
}

fn admit_mode(state: &mut Admission, mode: ChildVtMode) -> Result<(), ChildVtModelError> {
    validate_mode(mode)?;
    if !state.modes.iter().any(|entry| entry.private == mode.private && entry.mode == mode.mode) {
        state.modes.push(mode);
        if state.modes.len() > MAX_CHILD_VT_MODES {
            return Err(ChildVtModelError::ModeLimitExceeded {
                actual: state.modes.len(),
                maximum: MAX_CHILD_VT_MODES,
            });
        }
    }
    Ok(())
}
